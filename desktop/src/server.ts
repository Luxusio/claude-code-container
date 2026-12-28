import { execFile, spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as http } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { cccHome } from "../../packages/device-lab/providers/state/ccc-home.mjs";
import { setTimeout as pause } from "node:timers/promises";
import type { Environment } from "./environment.js";
import type { Programs } from "./program.js";

export interface Address { id: string; port: number; key: string; url: string; release: string; /** From its answer. Missing if no app brought it, or an app of before. */ build?: string; /** The same: where it serves pages, also those that an earlier server had elsewhere. */ origins?: string[]; identity: {pid: number} }
export interface Session { project: string; id: string; title: string; projectName: string }
export interface State { sessions: Session[]; login: string; owner?: {state: string} }
/** What is known of the sessions. Without an answer of the program that has their terminals an empty list says nothing. */
export const sessionsOf = (state: State | undefined) => state?.sessions.length ? "running"
    : state && ["running","absent"].includes(state.owner?.state ?? "") ? "none" : "unknown";
export interface Options {
    programs(): Promise<Programs>;
    /** Version of this app. */
    release: string;
    /** Which copy of that version it brings. */
    build?: string;
    /** Asked before a server of an earlier version is replaced that this app did not start. */
    mayReplace(running: string): Promise<boolean>;
    /** The one that runs has to go on. "newer": it keeps data that this version cannot read. */
    kept(running: string, why: "newer" | "sessions" | "failed"): void;
    /** Errors of the server that this app starts. */
    log: string;
    /** Remembers which server an earlier run of this app started and left running. */
    note: string;
}

/** The server writes it for programs of this user, see `publishServer` in src/server/adapters/state.ts. */
const file = join(cccHome(),"server","state","server.json");
export function published(): Address | undefined {
    try {
        const value = JSON.parse(readFileSync(file,"utf8")) as Address;
        return /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/.test(value.url) && Number.isSafeInteger(value.identity.pid) ? value : undefined;
    } catch { return undefined; }
}
export function lives(pid: number) {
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
async function answers(address: Address) {
    const {id,port,key} = address;
    try {
        const answer = await post("http://127.0.0.1:" + port + "/control",{Authorization:"Bearer " + key},{action:"hello"},5000) as {id?: string; build?: string; origins?: string[]};
        address.build = answer.build;
        address.origins = answer.origins;
        return answer.id === id;
    } catch { return false; }
}
/** A request as the page sends it. */
export const request = <T>({url}: Address, action: string, params: object = {}) =>
    post(url + "/api",{Origin:new URL(url).origin},{...params,action},20000) as Promise<T>;

/** Lets the owner of the terminals end. Without a session it would stay for half an hour, so that the last output can be read,
 *  and it refuses while one runs. It publishes its place itself, see src/terminal/adapters/state.ts. */
export async function retireTerminals() {
    let owner: {socket: string; key: string};
    try { owner = JSON.parse(readFileSync(join(cccHome(),"server","pty","owner.json"),"utf8")) as typeof owner; } catch { return; }
    await new Promise<void>(done => {
        const sent = http({socketPath:owner.socket,path:"/retire",method:"POST",timeout:5000,headers:{Authorization:"Bearer " + owner.key,"Content-Type":"application/json"}},answer => { answer.resume().on("end",done); });
        // It may have ended before.
        sent.on("timeout",() => sent.destroy()).on("error",() => done()).end("{}");
    });
}

export class StartError extends Error { constructor(message: string, readonly log: string) { super(message); } }

/** Whether version `a` is later than `b`, by the rules of semver.org. A trial version such as 1.2.0-rc.1 comes before 1.2.0. */
export function later(a: string, b: string) {
    const [left,right] = [a,b].map(version => {
        const [,numbers,trial] = /^([^-+]*)(?:-([^+]*))?/.exec(version)!;
        return {numbers:numbers.split("."),trial:trial ? trial.split(".") : undefined};
    });
    const order = (x: string[], y: string[]) => {
        for (let i = 0; i < Math.max(x.length,y.length); i++) {
            const [p,q] = [x[i],y[i]];
            if (p === q) continue;
            if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
            const [m,n] = [p,q].map(part => /^\d+$/.test(part));
            // Numbers come before words.
            return m && n ? Number(p) - Number(q) : m !== n ? (m ? -1 : 1) : p < q ? -1 : 1;
        }
        return 0;
    };
    const numbers = order(left.numbers,right.numbers);
    if (numbers || !left.trial || !right.trial) return numbers ? numbers > 0 : !left.trial && right.trial !== undefined;
    return order(left.trial,right.trial) > 0;
}

/** Whether this app brings something else than what runs. Versions have an order. Of two copies of one version the one that the user opens now counts. */
export const brings = (app: {release: string; build?: string}, present: Pick<Address,"release" | "build">, isOwn: boolean) => later(app.release,present.release)
    || app.release === present.release && app.build !== undefined && app.build !== present.build && (isOwn || present.build !== undefined);

export function userServer({programs,release,build,mayReplace,kept,log,note}: Options) {
    let child: ChildProcess | undefined, own: string | undefined;
    /** `child` has not answered yet. Later it may be the parent of the server that everybody uses. */
    let starting = false;
    /** The server that stays although this app brings another one. Nobody is asked twice. */
    let refused: string | undefined;
    try { own = readFileSync(note,"utf8"); } catch { /* none */ }
    function remember(id: string | undefined) {
        if (own === id) return;
        own = id;
        if (id) writeFileSync(note,id,{mode:0o600});
        else rmSync(note,{force:true});
    }
    const running = () => child !== undefined && child.exitCode === null && child.signalCode === null;

    /** Whether this version can go on with the terminals and the data of the one that runs. It answers with its own code. */
    async function fits(env: Environment) {
        const {node,server} = await programs();
        const answer = await new Promise<{owner?: string; state?: string}>(done => {
            execFile(node,[server,"check"],{cwd:homedir(),env,timeout:60000,windowsHide:true},(error,out) => {
                try { done(error ? {} : JSON.parse(out.trim().split("\n").pop() ?? "") as object); } catch { done({}); }
            });
        });
        // Before the sessions: ending them would not help.
        if (answer.state === "newer") return "newer";
        if (answer.owner === "incompatible") return "sessions";
        return answer.state === "readable" && ["reachable","absent"].includes(answer.owner ?? "") ? undefined : "failed";
    }
    /** True once the server of an earlier version has ended. Its terminals belong to a process of their own and go on. */
    async function replaced(present: Address, env: () => Promise<Environment>) {
        if (!brings({release,build},present,present.id === own) || refused === present.id) return false;
        refused = present.id;
        if (present.id !== own && !await mayReplace(present.release)) return false;
        const why = await fits(await env());
        if (why) { kept(present.release,why); return false; }
        await stop(present);
        return !lives(present.identity.pid);
    }
    async function stop(address: Address) {
        await request(address,"systemStop");
        for (let waited = 0; waited < 10000 && lives(address.identity.pid); waited += 100) await pause(100);
        remember(undefined);
    }
    async function start(env: Environment) {
        const {node,server} = await programs();
        mkdirSync(dirname(log),{recursive:true});
        // Only a start makes it shorter. The one before stays for whoever looks for an error.
        try { if (statSync(log).size > 1024 * 1024) renameSync(log,log + ".old"); } catch { /* none yet, or the server before has it open */ }
        const errors = openSync(log,"a",0o600), before = statSync(log).size;
        // A group of its own: ending this app must not end the server while sessions run.
        child = spawn(node,["--optimize-for-size",server,"serve"],{cwd:homedir(),env,detached:true,windowsHide:true,stdio:["ignore","ignore",errors]});
        starting = true;
        closeSync(errors);
        child.on("error",() => { /* no exit code follows, `find` notices it */ });
        child.unref();
        return () => readFileSync(log).subarray(before).toString("utf8").trim().slice(-4000);
    }
    return {
        /** The server of this user. Starts one if none runs. `serve` itself decides whether one runs and never replaces it. */
        async find(env: () => Promise<Environment>): Promise<Address> {
            const present = published();
            if (present && await answers(present) && !await replaced(present,env)) {
                if (present.id !== own && !running()) remember(undefined);
                return present;
            }
            const errors = await start(await env()), started = child!;
            // macOS and virus scanners examine new programs when they run first.
            for (const patience = Date.now() + 120000; Date.now() < patience; await pause(150)) {
                const ended = !running(), address = published();
                if (address && await answers(address)) {
                    starting = false;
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
                // While it starts, the number in the file of a crashed server may belong to any program by now.
                if (running() && (!starting || address.identity.pid === child!.pid)) { starting = false; remember(address.id); }
                return {address,gone:false};
            }
            return {gone:!running()};
        },
        state:(address: Address) => request<State>(address,"systemState"),
        /** Only a server that this app started is stopped with it, unless the user wants it to run from login on. */
        mayStop:(address: Address, state: State) => address.id === own && state.login !== "on" && state.login !== "outdated",
        stop,
        /** Ends a server that is still starting. Nobody uses it yet, and later nobody would know that it is of this app. */
        giveUp() { if (starting && running()) child!.kill(); },
    };
}
export type UserServer = ReturnType<typeof userServer>;
