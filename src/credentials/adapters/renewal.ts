import { spawn } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";
import { sameProcess } from "./process-start.js";

/** One run of an official CLI that renews a login. The file about it belongs to the run, not to the CCC process that wanted it. */
export interface Renewal {
    file: string;
    pid: number;
    /** Expiry of the login that this run tried to replace. */
    expiresAt: number;
    /** Set once the CLI ended by itself. */
    endedAt?: number;
    startedAt: number;
}
/** A CLI that takes longer hangs. Before that, stopping it could lose a used refresh token. */
const hangs = 5 * 60_000;

// The run announces itself before it starts the CLI, so a CCC that is killed in between leaves no unknown run.
// The hard link makes the claim exclusive: of two runs started for one login only one goes on.
const script = `umask 077; claim=$1; draft=$1.$$; printf '%s\\n%s\\n' "$$" "$2" > "$draft"; shift 2
if ln "$draft" "$claim" 2>/dev/null; then rm -f "$draft"; else rm -f "$draft"; exit 75; fi
"$@"; echo ended >> "$claim"`;

export function readRenewal(file: string): Renewal | undefined {
    try {
        const [pid,expiresAt,ended] = readFileSync(file,"utf8").split("\n"), {mtimeMs,birthtimeMs} = statSync(file);
        if (!/^[1-9]\d*$/.test(pid) || !/^\d+$/.test(expiresAt)) return undefined;
        return {file,pid:Number(pid),expiresAt:Number(expiresAt),startedAt:birthtimeMs || mtimeMs,...(ended === "ended" ? {endedAt:mtimeMs} : {})};
    } catch { return undefined; }
}
export function isRunning(run: Renewal): boolean {
    if (run.endedAt !== undefined || !sameProcess(run.pid,run.startedAt)) return false;
    if (Date.now() - run.startedAt < hangs) return true;
    try { process.kill(-run.pid,"SIGKILL"); } catch { /* It just ended. */ }
    return false;
}
const pause = (ms: number) => new Promise(done => setTimeout(done,ms));

/** Starts the CLI in its own session. Signals of a terminal and the end of CCC do not reach it. Call this only while holding the lock of the login. */
export async function startRenewal(file: string, expiresAt: number, command: string[], options: {cwd: string; env: Record<string, string>; input?: string}): Promise<Renewal | undefined> {
    rmSync(file,{force:true});
    const child = spawn("/bin/sh",["-c",script,"ccc-renew",file,String(expiresAt),...command],{cwd:options.cwd,env:options.env,detached:true,stdio:["pipe","ignore","ignore"]});
    let over = false;
    child.once("error",() => { over = true; });
    child.once("exit",() => { over = true; });
    child.stdin!.on("error",() => { /* The program ended first. */ });
    child.stdin!.end(options.input ?? "");
    child.unref();
    for (const end = Date.now() + 10_000; Date.now() < end;) {
        const run = readRenewal(file);
        if (run || over) return run;
        await pause(10);
    }
    return undefined;
}
/** Waits for the end of a run, but not longer than `patience`. The run itself goes on. */
export async function renewalEnd(run: Renewal, patience: number): Promise<void> {
    for (const end = Date.now() + patience; Date.now() < end; await pause(50)) {
        if (readRenewal(run.file)?.endedAt !== undefined) return;
        try { process.kill(run.pid,0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return; }
    }
}
