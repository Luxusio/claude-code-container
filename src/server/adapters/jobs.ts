import { finalText } from "../../agent/adapters/native.js";
import type { Provider } from "../../agent/domain/session.js";
import type { Finish } from "../../agent/ports/host.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import { TerminalError } from "../../terminal/domain/session.js";
import type { OwnerRequests } from "../../terminal/adapters/protocol.js";

const missing = "No confirmed final provider output. Check the CLI login and project setup.";
const pause = (ms: number) => new Promise(next => setTimeout(next,ms));
const code = (error: unknown) => error instanceof TerminalError ? error.code : undefined;

/** Learns what became of a start that nobody confirmed. Reports nothing if this server ends before that. */
export async function settleStart(owner: Pick<OwnerClient,"call" | "leftovers">, project: string, id: string, opened: (pid?: number) => void) {
    // A slow owner may still be busy with the start, so one look is not enough.
    for (let absent = 0; absent < 5;) {
        try {
            const found = (await owner.call("list",{project})).sessions.find(s => s.id === id);
            if (found) return opened(found.pid);
            absent++;
        } catch (error) {
            if (code(error) === "closing") return;
            if (code(error) === "owner-absent") return opened(owner.leftovers(project).find(s => s.id === id)?.pid);
        }
        await pause(1000);
    }
    opened();
}

/** Runs delegated work in the terminal owner, so it outlives the server that asked for it. */
export function delegatedJobs(owner: OwnerClient, project: string, client: string) {
    /** Waits for the process. Undefined: this server is closing and the next one takes over. */
    async function ended(id: string): Promise<{exitCode?: number; known: boolean} | undefined> {
        for (;;) {
            try {
                const {state,exitCode} = await owner.call("settled",{project,id,wait:20000});
                if (state !== "running") return {exitCode,known:state === "exited"};
            } catch (error) {
                if (code(error) === "closing") return undefined;
                if (code(error) === "not-found" || code(error) === "owner-absent") return {known:false};
                await pause(1000); // still there, only this question failed
            }
        }
    }
    async function output(id: string) {
        let text = "";
        for (let after = 0;;) {
            const part = await owner.call("read",{project,id,client,after,wait:0});
            text += part.data;
            after = part.cursor;
            if (part.exited) return text;
        }
    }
    /** Undefined: still open, or this server is closing. */
    interface Handle { cancelled(): Promise<boolean | undefined> | undefined; cancel(): void }
    async function follow(id: string, provider: Provider, finish: Finish, job: Handle) {
        const end = await ended(id);
        if (!end) return;
        const cancelled = job.cancelled();
        if (cancelled) {
            const confirmed = await cancelled;
            if (confirmed === undefined) return;
            return confirmed ? finish(false,missing) : finish(undefined,"CCC could not confirm that this job ended. Check its session.");
        }
        if (!end.known) return finish(undefined,"CCC lost track of this job. Check its changes before running it again.");
        const result = end.exitCode === 0 ? await output(id).then(text => finalText(provider,text),() => undefined) : undefined;
        finish(result !== undefined,result ?? missing);
    }
    /** Ends the process. Throws if its end is not confirmed. */
    async function stop(id: string) {
        const lost = () => owner.leftovers(project).find(s => s.id === id);
        try {
            await owner.call("claim",{project,id,client},lost()?.state === "unknown");
            await owner.call("stop",{project,id,client});
        } catch (error) {
            // Only a session whose end was confirmed is ever removed.
            if (code(error) !== "not-found" && (code(error) !== "owner-absent" || lost())) throw error;
        }
    }
    function handle(id: string, ready: Promise<unknown>): Handle {
        let outcome: Promise<boolean | undefined> | undefined;
        return {cancelled:() => outcome, cancel() {
            outcome ??= ready.then(() => stop(id)).then(() => true,error => code(error) === "closing" ? undefined : false);
        }};
    }
    return {
        launch(id: string, provider: Provider, finish: Finish, prepare: () => Promise<Omit<OwnerRequests["start"],"project" | "client" | "id">>,
            /** Gets the process, or nothing but the reason if none was started. Called later if that is unknown at first. */
            opened?: (pid?: number, error?: Error) => void) {
            const unclear = (error: unknown) => ["unconfirmed","closing"].includes(code(error) ?? "");
            const started = prepare().then(request => owner.call("start",{...request,project,client,id},true)).then(({pid}) => pid,async error => {
                if (!unclear(error)) throw error;
                // The process may exist all the same. Then it is followed and can be stopped like any other.
                let found: number | undefined;
                await settleStart(owner,project,id,pid => { found = pid; if (pid === undefined) opened?.(); });
                if (found === undefined) throw error;
                return found;
            });
            const job = handle(id,started);
            void started.then(pid => { opened?.(pid); return follow(id,provider,finish,job); },error => {
                if (!unclear(error)) opened?.(undefined,error as Error);
                finish(unclear(error) ? undefined : false,(error as Error).message);
            });
            return job.cancel;
        },
        resume(id: string, provider: Provider, finish: Finish) {
            const job = handle(id,Promise.resolve());
            void follow(id,provider,finish,job);
            return job.cancel;
        },
        stop,
        /** Resolves when a hosted terminal ends. Undefined while its fate is not known here. */
        ended,
    };
}
