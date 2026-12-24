import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Environment } from "./environment.js";

export interface Address { id: string; port: number; key: string; url: string; release: string; identity: {pid: number} }
export interface Session { project: string; id: string; title: string; projectName: string }
export interface State { sessions: Session[]; login: string }
export interface Options {
    node: string; server: string;
    /** Errors of the server that this app starts. */
    log: string;
    /** Remembers which server an earlier run of this app started and left running. */
    note: string;
}

/** The server writes it for programs of this user, see `publishServer` in src/server/adapters/state.ts. */
const file = join(homedir(),".ccc","server","state","server.json");
export function published(): Address | undefined {
    try {
        const value = JSON.parse(readFileSync(file,"utf8")) as Address;
        return /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/.test(value.url) && Number.isSafeInteger(value.identity.pid) ? value : undefined;
    } catch { return undefined; }
}
function lives(pid: number) {
    try { process.kill(pid,0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

async function post(url: string, headers: Record<string,string>, body: object, patience: number) {
    const response = await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(patience),
        headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
    const value = await response.json() as {message?: string};
    if (!response.ok) throw new Error(value.message ?? "HTTP " + response.status);
    return value;
}
/** A file alone proves nothing: another program may have the port of a server that crashed. */
async function answers({id,port,key}: Address) {
    try { return (await post("http://127.0.0.1:" + port + "/control",{Authorization:"Bearer " + key},{action:"hello"},5000) as {id?: string}).id === id; }
    catch { return false; }
}
/** A request as the page sends it. */
export const request = <T>({url}: Address, action: string, params: object = {}) =>
    post(url + "/api",{Origin:new URL(url).origin},{...params,action},20000) as Promise<T>;

export class StartError extends Error { constructor(message: string, readonly log: string) { super(message); } }

export function userServer({node,server,log,note}: Options) {
    let child: ChildProcess | undefined, own: string | undefined;
    try { own = readFileSync(note,"utf8"); } catch { /* none */ }
    function remember(id: string | undefined) {
        if (own === id) return;
        own = id;
        if (id) writeFileSync(note,id,{mode:0o600});
        else rmSync(note,{force:true});
    }
    const running = () => child !== undefined && child.exitCode === null && child.signalCode === null;

    function start(env: Environment) {
        mkdirSync(dirname(log),{recursive:true});
        const errors = openSync(log,"a",0o600), before = statSync(log).size;
        // A group of its own: ending this app must not end the server while sessions run.
        child = spawn(node,["--optimize-for-size",server,"serve"],{cwd:homedir(),env,detached:true,windowsHide:true,stdio:["ignore","ignore",errors]});
        closeSync(errors);
        child.on("error",() => { /* no exit code follows, `find` notices it */ });
        child.unref();
        return () => readFileSync(log).subarray(before).toString("utf8").trim().slice(-4000);
    }
    return {
        /** The server of this user. Starts one if none runs. `serve` itself decides whether one runs and never replaces it. */
        async find(env: () => Promise<Environment>): Promise<Address> {
            const present = published();
            if (present && await answers(present)) {
                if (present.id !== own && !running()) remember(undefined);
                return present;
            }
            const errors = start(await env()), started = child!;
            // macOS and virus scanners examine new programs when they run first.
            for (const patience = Date.now() + 120000; Date.now() < patience; await pause(150)) {
                const ended = !running(), address = published();
                if (address && await answers(address)) {
                    // It ends at once with 0 if another server was there first.
                    remember(ended ? undefined : address.id);
                    return address;
                }
                if (started.pid === undefined || ended && started.exitCode !== 0) throw new StartError("CCC 서버를 시작하지 못했습니다.",errors());
            }
            throw new StartError("CCC 서버가 2분 안에 준비되지 않았습니다.",errors());
        },
        /** What the file says now. `gone`: no server lives and none is about to follow. */
        look(): {address?: Address; gone: boolean} {
            const address = published();
            if (address && lives(address.identity.pid)) {
                // The first server of this app stays as the parent of its successors.
                if (running()) remember(address.id);
                return {address,gone:false};
            }
            return {gone:!running()};
        },
        state:(address: Address) => request<State>(address,"systemState"),
        /** Only a server that this app started is stopped with it, unless the user wants it to run from login on. */
        mayStop:(address: Address, state: State) => address.id === own && state.login !== "on",
        async stop(address: Address) {
            await request(address,"systemStop");
            for (let waited = 0; waited < 10000 && lives(address.identity.pid); waited += 100) await pause(100);
            remember(undefined);
        },
    };
}
export type UserServer = ReturnType<typeof userServer>;
