import { randomUUID } from "node:crypto";
import { failureIn, finalText } from "../../agent/adapters/native.js";
import type { Provider } from "../../agent/domain/session.js";
import type { Finish } from "../../agent/ports/host.js";
import { callAboutListed, fateOfStart, openTerminal, type OwnerClient } from "../../terminal/adapters/owner-client.js";
import { Hold } from "../../terminal/application/hold.js";
import { TerminalError, type LaterReferences } from "../../terminal/domain/session.js";
import type { OwnerRequests } from "../../terminal/adapters/protocol.js";

/** How often a reading of finished output may fail in a row. */
const rereads = 20;
const silent = "It ended without an answer.";
const crashed = (exitCode?: number) => "Its program ended with an error" + (exitCode === undefined ? "" : " (exit code " + exitCode + ")") + " before it had answered. Ask it again. If that happens again, the user should open it in a terminal and look what it says.";
/** Antigravity then waits for ever, although nobody can sign in where there is no terminal. */
const signIn = "It is not signed in, so it did not answer. The user has to sign in to it once: open a session or terminal in CCC, start it there and follow its sign-in.";
const asksToSignIn = (output: string) => /https:\/\/accounts\.google\.com\//.test(output.split(/^\s*\{/m)[0]);
class Uncertain extends Error {
    constructor() { super("CCC cannot tell whether this job was started. Check for changes before you run it again."); }
}
const pause = (ms: number) => new Promise(next => setTimeout(next,ms));
const code = (error: unknown) => error instanceof TerminalError ? error.code : undefined;

/** Waits until the process of a session or job ends. Undefined: this server is closing and the next one takes over.
 *  `runs` hears as soon as the owner answers, and then again and again, that it has it. */
export async function sessionEnd(owner: OwnerClient, project: string, id: string,
    runs?: () => void): Promise<{exitCode?: number; known: boolean} | undefined> {
    for (let wait = runs ? 0 : 20000;;) {
        try {
            const {state,exitCode} = await owner.call("settled",{project,id,wait});
            if (state !== "running") return {exitCode,known:state === "exited"};
            runs?.();
            wait = 20000;
        } catch (error) {
            if (code(error) === "closing") return undefined;
            if (code(error) === "owner-absent") return {known:false};
            // Its start may still be on the way, sent by an earlier server. Once asked, the owner lets it happen no more.
            if (code(error) === "not-found") {
                const fate = await fateOfStart(owner,{project,id}).catch(() => "nobody answered" as const);
                if (fate === undefined || fate !== "nobody answered" && fate.kind !== "opened") return {known:false};
            }
            await pause(1000); // still there, only this question failed
        }
    }
}

/** How long a program that reads keys is silent before it waits for them. Both CLIs draw their first questions at once and move while they work. */
const silence = 10000;
/** A program turns this on when it reads keys itself. What runs before a CLI, such as the installation of tools, does not. */
const readsKeys = /\x1b\[\?(?:\d+;)*2004(?:;\d+)*([hl])/g;
/** Control sequences, the last one possibly not whole yet. */
const controls = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\|\x1b?$)|\[[0-?]*[ -\/]*(?:[@-~]|$)|[ -\/]*(?:[^\[\] -\/]|$))/g;
/** Whether something was written that can be read. The sign-in screen of Codex moves a picture of symbols for as long as it is open. */
export const saysSomething = (output: string) => /[\p{L}\p{N}]/u.test(output.replace(controls,""));
/** Follows a CLI that has its first prompt until it begins. True: it reads keys, says nothing more and has not begun, so it asks the user something. */
export async function firstQuestion(owner: OwnerClient, session: {project: string; id: string}, isStarting: () => boolean, quiet = silence): Promise<boolean> {
    // It is no window. Under the name of whoever started the session it would keep the input from the user.
    const client = randomUUID();
    let after = 0, reads = false, rest = "", part = "", since = Date.now();
    while (isStarting()) {
        try {
            const {data,cursor,exited} = await owner.call("read",{...session,client,after,wait:Math.max(0,Math.min(1000,quiet - (Date.now() - since)))});
            if (exited) return false;
            if (cursor !== after) {
                const text = rest + data, last = [...text.matchAll(readsKeys)].at(-1);
                if (last) reads = last[1] === "h";
                // A sequence can come in two parts.
                rest = text.slice(-32);
                after = cursor;
                const written = part + data;
                part = /\x1b(?:[ -\/]*|\[[0-?]*[ -\/]*|\][^\x07\x1b]*\x1b?)$/.exec(written)?.[0].slice(-4096) ?? "";
                if (saysSomething(written)) since = Date.now();
            }
            if (Date.now() - since >= quiet) {
                if (reads) return isStarting();
                await pause(1000);
            }
        } catch (error) {
            if (code(error) === "closing" || code(error) === "owner-absent" || code(error) === "not-found") return false;
            await pause(1000);
        }
    }
    return false;
}

/** Ends the process of a session that CCC opened, unless a window that is open holds the terminal. */
export async function endUnlessHeld(owner: OwnerClient, session: {project: string; id: string; client: string}): Promise<boolean> {
    try { await callAboutListed(owner,"claim",{...session,open:[]}); }
    catch (error) { if (["not-found","owner-absent","not-owner"].includes(String(code(error)))) return false; throw error; }
    await callAboutListed(owner,"stop",session);
    return true;
}

/** All that a session without a terminal has written. */
export async function outputOf(owner: OwnerClient, session: {project: string; id: string; client: string}, again = 1000) {
    let text = "";
    for (let after = 0, failed = 0;;) {
        try {
            const part = await owner.call("read",{...session,after,wait:0});
            [after,failed] = [part.cursor,0];
            text += part.data;
            if (part.exited) return text;
        } catch (error) {
            // Reading again repeats nothing. The output is still there, unless nobody has the session any more.
            if (["closing","owner-absent","not-found"].includes(String(code(error))) || ++failed === rereads) throw error;
            await pause(again);
        }
    }
}
/** Runs delegated work in the terminal owner, so it outlives the server that asked for it. */
export function delegatedJobs(owner: OwnerClient, project: string, client: string, report?: (error: unknown) => void, again = 1000) {
    /** Undefined: still open, or this server is closing. */
    interface Handle { cancelled(): Promise<boolean | undefined> | undefined; cancel(): void }
    async function follow(id: string, provider: Provider, finish: Finish, job: Handle) {
        let isOver = false, isSignedOut = false;
        if (provider === "antigravity") void signsIn(id,() => isOver).then(async asks => { if (asks && !job.cancelled()) { isSignedOut = true; await stop(id); } }).catch(() => undefined);
        const end = await sessionEnd(owner,project,id);
        isOver = true;
        if (!end) return;
        if (isSignedOut && end.exitCode !== 0) return finish(false,signIn);
        const cancelled = job.cancelled();
        if (cancelled) {
            const confirmed = await cancelled;
            if (confirmed === undefined) return;
            // An end without an error can be its own, from right before the request. Then it has an answer.
            if (confirmed && end.exitCode !== 0) return finish(false,"This job was cancelled.");
            if (!confirmed && !end.known) return finish(undefined,"CCC could not confirm that this job ended. Check its session.");
        }
        if (!end.known) return finish(undefined,"CCC lost track of this job. Check its changes before running it again.");
        if (end.exitCode !== 0) return finish(false,failureIn(provider,await outputOf(owner,{project,id,client},again).catch(() => "")) ?? crashed(end.exitCode));
        let text: string;
        try { text = await outputOf(owner,{project,id,client},again); }
        catch (error) {
            // The next server reads it.
            if (code(error) === "closing") return;
            return finish(undefined,"This job ended without an error, but CCC could not read its answer. Check its changes before running it again.");
        }
        let result: string | undefined;
        try { result = finalText(provider,text); } catch { /* it is no answer */ }
        // Nothing but spaces is no answer either.
        finish(!!result?.trim(),result?.trim() ? result : failureIn(provider,text) ?? silent);
    }
    /** Whether its program asks for a sign-in instead of working. */
    async function signsIn(id: string, isOver: () => boolean) {
        const reader = randomUUID();
        for (let after = 0, text = ""; !isOver();) try {
            const part = await owner.call("read",{project,id,client:reader,after,wait:5000});
            after = part.cursor;
            text += part.data;
            if (asksToSignIn(text)) return true;
            if (part.exited || /^\s*\{/m.test(text)) return false;
            if (!part.data) await pause(500);
        } catch (error) {
            if (["closing","owner-absent"].includes(String(code(error)))) return false;
            await pause(1000); // it may only be starting
        }
        return false;
    }
    /** Ends the process. Throws if its end is not confirmed. */
    async function stop(id: string) {
        try {
            await callAboutListed(owner,"claim",{project,id,client});
            await callAboutListed(owner,"stop",{project,id,client});
        } catch (error) {
            // Only a session whose end was confirmed is ever removed.
            if (code(error) !== "not-found" && code(error) !== "owner-absent") throw error;
        }
    }
    function handle(id: string, ready: Promise<unknown>): Handle {
        let outcome: Promise<boolean | undefined> | undefined;
        return {cancelled:() => outcome, cancel() {
            if (outcome) return;
            const own = outcome = ready.then(() => stop(id)).then(() => true,error => code(error) === "closing" ? undefined : false);
            // It still runs, so the user can ask for it again.
            void own.then(stopped => { if (stopped === false && outcome === own) outcome = undefined; });
        }};
    }
    return {
        /** `prepare` puts what it takes into the hold. The process may exist although nobody confirmed it.
         *  Then it is followed and can be stopped like any other. */
        launch(id: string, provider: Provider, finish: Finish, prepare: (hold: Hold) => Promise<Omit<OwnerRequests["start"],"project" | "client" | "id">>,
            /** Hears what a terminal owner of an earlier version does not keep. */
            without?: (left: LaterReferences) => void) {
            const started = new Promise<void>((opened,never) => {
                const uncertain = () => never(new Uncertain());
                Hold.during(async hold => {
                    hold.take({opened:() => opened(),never,gone:uncertain,unknown:uncertain});
                    await openTerminal(owner,{...await prepare(hold),project,client,id},hold,without);
                },report).catch(() => undefined); // the hold has heard the reason
            });
            const job = handle(id,started);
            void started.then(() => follow(id,provider,finish,job),error => finish(error instanceof Uncertain ? undefined : false,(error as Error).message));
            return job.cancel;
        },
        resume(id: string, provider: Provider, finish: Finish) {
            const job = handle(id,Promise.resolve());
            void follow(id,provider,finish,job);
            return job.cancel;
        },
        stop,rest:(id: string) => endUnlessHeld(owner,{project,id,client}),
    };
}
