import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, statSync } from "node:fs";
import { request as send } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileStamp } from "../../file-identity.js";
import { turnLog } from "../../failure/adapters/log-file.js";
import { closingAgent } from "../../closing-agent.js";
import { Hold, type Fate } from "../application/hold.js";
import {
    earlierReferences, mayHaveHappened, recovered, TerminalError, UnansweredRequest,
    type LaterReferences, type SessionRecord, type TerminalErrorCode, type TerminalState,
} from "../domain/session.js";
import type { TerminalSummary } from "../application/sessions.js";
import type { Picture, TerminalSize } from "../domain/screen.js";
import type { OwnerRequests } from "./protocol.js";
import { survivor } from "./node-pty.js";
import { assertPrivateDirectory, ownerDirectory, ownerProcess, preparePrivateDirectory, protocol, readDescriptor, readJournal, showsLife, socketAnswers, type OwnerDescriptor } from "./state.js";

export interface OwnerReplies {
    /** `release` is missing in owners of earlier versions. */
    hello: {id:string; protocol:number; pid:number; release?:string};
    retire: object;
    list: {sessions:TerminalSummary[]};
    start: TerminalSummary;
    opened: {owner:string; opened:boolean; session?:TerminalSummary};
    read: {data:string; cursor:number; gap:boolean; missing?:{from:number;to:number}; owner:boolean; exited:boolean; state:TerminalState;
        cols:number; rows:number; lease?:number; sequence?:number;
        picture?:Picture; sizes?:(TerminalSize & {at:number})[]; end?:number; console?:number};
    settled: {state:TerminalState; exitCode?:number};
    claim: {lease:number};
    fence: {lease?:number; arrived?:boolean};
    input: {duplicate?:boolean};
    resize: object;
    stop: object;
    forget: object;
    seen: object;
    say: {free: boolean};
    interrupt: object;
    hold: {owner:string; port:number};
    complete: TerminalSummary;
}

/** How to start the owner. Tests that run from TypeScript sources add a loader. */
export interface OwnerLauncher { command: string; args: string[] }
/** Output is garbage as soon as it was read. Node would keep tens of megabytes for it, also while nothing happens. */
const littleGarbage = ["--max-semi-space-size=2","--optimize-for-size"];
const defaultLauncher = (): OwnerLauncher => ({command:process.execPath,
    args:[...littleGarbage,fileURLToPath(new URL("../composition/owner-process.js",import.meta.url))]});
/** The owner ends with it if its terminal library cannot be loaded. */
export const libraryMissing = 3;
/** Whether an owner of this version loads and can open a terminal. A process of its own tries it and keeps nothing. */
export const ownerWorks = ({command,args}: OwnerLauncher = defaultLauncher()) => new Promise<boolean>(done => {
    execFile(command,[...args,"check"],{cwd:homedir(),timeout:30000,killSignal:"SIGKILL",windowsHide:true},error => done(!error));
});

const restartNeeded = () => new TerminalError("restart-needed","Restart the CCC server to use the installed version.");

function exchange(target: OwnerDescriptor, method: string, params: unknown, timeout: number, signal?: AbortSignal) {
    return new Promise<unknown>((done,fail) => {
        const body = JSON.stringify(params);
        let connected = false;
        const req = send({socketPath:target.socket,path:"/" + method,method:"POST",agent:closingAgent,signal,timeout,
            headers:{Authorization:"Bearer " + target.key,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}},res => {
            const chunks: Buffer[] = [];
            res.on("data",(chunk:Buffer) => chunks.push(chunk));
            res.on("error",lost);
            res.on("end",() => {
                try {
                    if (!res.complete) return lost();
                    if (res.statusCode === 403) return fail(new TerminalError("undelivered","The terminal owner has changed."));
                    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {code:TerminalErrorCode;message:string;incident?:string};
                    if (res.statusCode === 200) done(value);
                    else fail(new TerminalError(value.code,value.message,value.incident));
                } catch { lost(); }
            });
        });
        // Once connected the request may have taken effect. It is never repeated here.
        const lost = () => fail(connected ? new UnansweredRequest(target.id)
            : new TerminalError("undelivered","The terminal owner is not reachable."));
        req.on("socket",socket => { if (socket.connecting) socket.once("connect",() => { connected = true; }); else connected = true; });
        req.on("timeout",() => req.destroy());
        req.on("error",lost);
        req.end(body);
    });
}

/** `hidden`: an owner lives, but its address is missing or damaged. It repairs that by itself.
 *  `incompatible`: it speaks another protocol. */
type Status = {kind:"live" | "incompatible"; owner:OwnerDescriptor} | {kind:"absent"} | {kind:"unresponsive"} | {kind:"hidden"};

export async function ownerStatus(directory: string): Promise<Status> {
    let owner: OwnerDescriptor | undefined;
    // An unsafe folder is refused. A damaged address is not: its owner may still live and repair it.
    if (existsSync(directory)) assertPrivateDirectory(directory);
    try { owner = readDescriptor(directory); } catch { /* It counts as missing. */ }
    if (!owner) return {kind:showsLife("terminals") || await socketAnswers(directory) ? "hidden" : "absent"};
    try {
        const hello = await exchange(owner,"hello",{},3000) as OwnerReplies["hello"];
        if (hello.protocol !== protocol) return {kind:"incompatible",owner};
        if (hello.id === owner.id) return {kind:"live",owner};
    } catch { /* Decide from the process below. */ }
    // A silent owner may still hold running shells. Only a dead one is replaced.
    const status = await ownerProcess(owner);
    if (status === "exited" || status === "mismatch") return {kind:"absent"};
    return {kind:process.platform !== "win32" && !existsSync(owner.socket) ? "hidden" : "unresponsive"};
}

export function ownerClient(options: {launcher?: OwnerLauncher; directory?: string} = {}) {
    const directory = options.directory ?? ownerDirectory(), log = join(directory,"owner.log");
    const {command,args} = options.launcher ?? defaultLauncher();
    /** Tells the program of this server from one that an installer put in its place. */
    const program = () => { try { return fileStamp(statSync(args.at(-1)!,{bigint:true})); } catch { return undefined; } };
    const own = program();
    const closed = new AbortController();
    let launching: Promise<OwnerDescriptor> | undefined;
    let known: OwnerDescriptor | undefined;
    let replaced: string | undefined;
    /** Owners of earlier versions with a request that they do not know. They log it as a defect every time, so each is asked once. */
    const without = new Set<string>();

    /** An update replaces the files of a running server. An owner started from them may speak another protocol. */
    const mismatch = (owner: OwnerDescriptor) => owner.id === replaced ? restartNeeded()
        : new TerminalError("owner-incompatible","The open terminals belong to an incompatible version of CCC. Close them with that version, then try again.");

    async function current() {
        // Skip the handshake while the published owner is the one already verified.
        let published: OwnerDescriptor | undefined;
        try { published = readDescriptor(directory); } catch { /* ownerStatus decides */ }
        if (known && published?.id === known.id) return known;
        for (const patience = Date.now() + 6000;;) {
            const status = await ownerStatus(directory);
            if (status.kind === "live") return known = status.owner;
            if (status.kind === "absent") return known = undefined;
            if (status.kind === "incompatible") throw mismatch(status.owner);
            if (status.kind === "unresponsive" || Date.now() > patience || closed.signal.aborted)
                throw new TerminalError("owner-unresponsive","The terminal owner is not responding. Its shells may still be running.");
            await new Promise(next => setTimeout(next,150));
        }
    }
    async function launch() {
        preparePrivateDirectory(directory);
        let over = true, code: number | null = null;
        function run() {
            turnLog(log);
            const errors = openSync(log,"a",0o600);
            over = false;
            code = null;
            try {
                // A new session and no inherited terminal: closing the server's terminal must not reach it.
                const child = spawn(command,args,{cwd:homedir(),detached:true,stdio:["ignore","ignore",errors],windowsHide:true,env:process.env});
                child.once("error",() => { over = true; }).once("exit",ended => { over = true; code = ended; });
                child.unref();
            } finally { closeSync(errors); }
        }
        // If several servers launch at once, the owner's own lock lets one win and the others end.
        // A process that still lives gets time: macOS examines newly installed programs on their first start.
        for (let started = 0, deadline = Date.now() + 45000;;) {
            if (closed.signal.aborted) throw new TerminalError("closing","The server is closing.");
            const ended = over; // before the look, so that an owner it made way for is still seen
            const status = existsSync(directory) ? await ownerStatus(directory) : {kind:"absent" as const};
            if (status.kind === "live") return known = status.owner;
            if (status.kind === "incompatible") {
                // There was no owner a moment ago, so the one started here holds nothing.
                if (started) replaced = status.owner.id;
                throw mismatch(status.owner);
            }
            const missing = ended && status.kind === "absent";
            // An update removes the files of this server, or the Node.js that runs it. The next server finds the new ones.
            if (missing && (isAbsolute(command) && !existsSync(command) || program() === undefined)) throw restartNeeded();
            if (Date.now() > deadline || (missing && started === 3)) throw program() !== own ? restartNeeded()
                : code === libraryMissing ? new TerminalError("owner-library-missing","The terminal library node-pty cannot be loaded. See " + log,undefined,{file:log})
                : new TerminalError("owner-not-started","The terminal owner did not start. See " + log,undefined,{file:log});
            if (missing) { preparePrivateDirectory(directory); run(); started++; }
            await new Promise(next => setTimeout(next,40));
        }
    }
    async function call<K extends keyof OwnerReplies & keyof OwnerRequests>(method: K, params: OwnerRequests[K], start = false): Promise<OwnerReplies[K]> {
        const patience = Date.now() + 12000;
        for (let lost = 0;;) {
            if (closed.signal.aborted) throw new TerminalError("closing","The server is closing.");
            let owner = await current();
            if (!owner && start) owner = await (launching ??= launch().finally(() => { launching = undefined; }));
            if (!owner) throw new TerminalError("owner-absent","No terminal is open.");
            const unknown = () => new TerminalError("bad-request","This terminal owner cannot tell what became of a request.");
            const newer = method === "opened" || method === "fence" || method === "hold" || method === "say" || method === "interrupt", question = method + " " + owner.id;
            if (newer && without.has(question)) throw unknown();
            const wait = (params as {wait?:number}).wait ?? 0;
            try { return await exchange(owner,method,params,wait + 15000,closed.signal) as OwnerReplies[K]; }
            catch (error) {
                if (closed.signal.aborted) throw new TerminalError("closing","The server is closing.");
                // Never connected, so nothing ran. Look for the owner again once.
                const refused = error instanceof TerminalError && error.code;
                known = undefined;
                // An owner that is ending carried nothing out. Its successor can.
                if (refused === "closing" && Date.now() < patience) {
                    await new Promise(next => setTimeout(next,100));
                    continue;
                }
                if (refused === "bad-request" && newer) {
                    without.add(question);
                    throw unknown();
                }
                if (refused !== "undelivered") throw error;
                if (lost++) throw error;
            }
        }
    }
    /** What an owner that is gone left behind. Reading it starts nothing. */
    const leftovers = (project: string): SessionRecord[] => readJournal(directory).filter(r => r.project === project)
        .map(r => recovered(r,r.state === "running" || r.state === "unknown" ? survivor(r) : "gone"));
    return {call, leftovers, current, close: () => closed.abort()};
}
type Connection = ReturnType<typeof ownerClient>;
/** Without "start": only `openTerminal` below opens something. */
export type OwnerClient = Omit<Connection,"call"> & {
    call<K extends Exclude<keyof OwnerReplies & keyof OwnerRequests,"start">>(method: K, params: OwnerRequests[K], start?: boolean): Promise<OwnerReplies[K]>;
};

/** What the functions below need, so that they also work with a stand-in. */
type Listed = Pick<OwnerClient,"call" | "leftovers">;
const ownerIsAbsent = (error: unknown) => error instanceof TerminalError && error.code === "owner-absent";

/** Every session of a project, also those that an owner which is gone left behind. Starts nothing.
 *  Refuses with `state-unreadable` if nobody can tell what was left behind. */
export async function listSessions(owner: Listed, project: string): Promise<TerminalSummary[]> {
    try { return (await owner.call("list",{project})).sessions; }
    catch (error) {
        if (!ownerIsAbsent(error)) throw error;
        return owner.leftovers(project).map(({cleanup:_cleanup,started:_started,...s}) => ({...s,exited:s.state !== "running"}));
    }
}
/** Sends the start, if necessary to a new owner. An owner of an earlier version that still runs refuses what it does not know
 *  before it starts anything. It then keeps the session without that. `without` hears what was left out before the session is started that way. */
async function sendStart(owner: Pick<Connection,"call">, request: OwnerRequests["start"],
    without?: (left: LaterReferences) => void): Promise<TerminalSummary> {
    try { return await owner.call("start",request,true); }
    catch (error) {
        if (!(error instanceof TerminalError) || error.code !== "bad-request") throw error;
        const {refs} = request, {origin,forkOf,startFolder,otherFolders} = refs;
        if (origin === undefined && forkOf === undefined && startFolder === undefined && otherFolders === undefined) throw error;
        without?.({origin,forkOf,startFolder,otherFolders});
        return owner.call("start",{...request,refs:earlierReferences(refs)},true);
    }
}
/** Without an owner, only a request about a session that was left behind may start a new one. */
export async function callAboutListed<K extends "claim" | "stop" | "forget" | "complete">(
    owner: Listed, method: K, params: OwnerRequests[K]): Promise<OwnerReplies[K]> {
    try { return await owner.call(method,params); }
    catch (error) {
        const {project,id} = params;
        // Nobody received the request, so sending it to a new owner repeats nothing.
        if (!ownerIsAbsent(error) || !owner.leftovers(project).some(s => s.id === id)) throw error;
        return owner.call(method,params,true);
    }
}

/** What became of an input without an answer. An owner of an earlier version cannot tell, and then nobody can. */
export async function fenceInput(owner: Pick<OwnerClient,"call">, request: OwnerRequests["fence"]): Promise<OwnerReplies["fence"]> {
    try { return await owner.call("fence",request); }
    catch (error) {
        if (error instanceof TerminalError && error.code === "bad-request") return {};
        throw error;
    }
}

/** Asks once what became of a start. `asked`: the owner that may have received it. Undefined: the present owner is of an earlier version
 *  and does not list the session, so it could still open it. Fails if nobody can be asked now. */
export async function fateOfStart(owner: Listed, {project,id}: {project: string; id: string}, asked?: string): Promise<Fate | undefined> {
    const listed = async () => {
        const session = (await listSessions(owner,project)).find(s => s.id === id);
        return session && {kind:"opened" as const,session};
    };
    try {
        const {owner:answering,opened,session} = await owner.call("opened",{project,id});
        if (session) return {kind:"opened",session};
        // An owner that ended may have opened it and left no record, so its successor can only speak for itself.
        return {kind:opened || answering !== asked ? "gone" : "never"};
    } catch (error) {
        const code = error instanceof TerminalError ? error.code : undefined;
        if (code === "owner-absent") return await listed() ?? {kind:"gone"};
        if (code === "bad-request") return listed();
        throw error;
    }
}
/** The same until it is certain. Stays open if this server ends before that. */
async function settled(owner: Listed, target: {project: string; id: string}, failure: unknown, unknown: () => void): Promise<Fate> {
    const asked = failure instanceof UnansweredRequest ? failure.owner : undefined;
    for (let told = false;;) {
        try {
            const fate = await fateOfStart(owner,target,asked);
            if (fate) return fate;
            if (!told) unknown();
            told = true;
        } catch (error) {
            if (error instanceof TerminalError && error.code === "closing") return new Promise(() => {});
        }
        // Rare enough for an owner without sessions to end by itself. That settles it as well.
        await new Promise(next => setTimeout(next,told ? 8000 : 1000));
    }
}
/** The only way to open a terminal. What the start has taken is settled here, whatever happens to the answer.
 *  `without`: see `sendStart`. */
export function openTerminal(owner: Listed, request: OwnerRequests["start"] & {id: string}, hold: Hold,
    without?: (left: LaterReferences) => void): Promise<TerminalSummary> {
    return Hold.hand(hold,{
        id:request.id,
        open:() => sendStart(owner as Pick<Connection,"call">,request,without),
        unclear:mayHaveHappened,
        settle:(error,unknown) => settled(owner,request,error,unknown),
    });
}
/** Removes an ended session and its output for good. Never ends a program. */
export async function removeSession(owner: Listed, {project,id}: OwnerRequests["forget"]) {
    try { return await callAboutListed(owner,"forget",{project,id}); }
    catch (error) {
        if (!(error instanceof TerminalError) || error.code !== "invalid") throw error;
        // An owner of an earlier version removes an ended session only when it is stopped. This one refuses only running sessions.
        const found = (await listSessions(owner,project)).find(s => s.id === id);
        if (found?.state !== "exited" && found?.state !== "lost") throw error;
        const client = randomUUID();
        await owner.call("claim",{project,id,client});
        return owner.call("stop",{project,id,client});
    }
}
