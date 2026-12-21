import { execFile, spawn as spawnProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, openSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { TerminalError, type SessionRecord } from "../domain/session.js";
import type { Command, Shell, TerminalHost, TerminalSize } from "../ports/host.js";

const graceMs = 1000;
const windows = process.platform === "win32";

// npm may unpack the Darwin prebuilt helper without its executable bit.
// Never chmod an arbitrary path, a linked helper or a file owned by another user.
function ensureDarwinHelper() {
    if (process.platform !== "darwin") return;
    const entry = createRequire(import.meta.url).resolve("node-pty");
    const helper = resolve(dirname(entry), "..", "prebuilds", "darwin-" + process.arch, "spawn-helper");
    try {
        if (realpathSync(helper) !== helper) throw new Error("Unsafe PTY helper path.");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return; // native build
        throw error;
    }
    const fd = openSync(helper,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const file = fstatSync(fd);
        if (!file.isFile() || file.nlink !== 1) throw new Error("Unsafe PTY helper.");
        if (file.mode & 0o100) return;
        if (file.uid !== process.getuid?.() || (file.mode & 0o7022)) throw new Error("Reinstall node-pty for this user.");
        fchmodSync(fd,(file.mode & 0o777) | 0o100);
    } finally { closeSync(fd); }
}

function signal(pid: number, name: NodeJS.Signals) {
    try { process.kill(pid,name); return true; }
    catch { return false; }
}
function run(file: string, args: string[]) {
    return new Promise<string | undefined>(done => {
        execFile(file,args,{timeout:8000,killSignal:"SIGKILL",windowsHide:true},(error,stdout) => done(error ? undefined : stdout.trim()));
    });
}

/** The job currently in the foreground of the terminal led by this shell. */
async function foreground(pid: number) {
    const group = Number(await run("/bin/ps",["-o","tpgid=","-p",String(pid)]));
    return Number.isSafeInteger(group) && group > 1 && group !== pid ? group : undefined;
}

/** Hang up, allow a moment to save, then end the shell and its foreground job.
 *  Jobs the user detached with nohup or setsid survive, as in any terminal. */
async function hangUp(pid: number, hangup: () => void, exited: () => boolean) {
    const job = windows ? undefined : await foreground(pid);
    hangup();
    if (windows) return true;
    const jobAlive = () => job !== undefined && signal(-job,0 as unknown as NodeJS.Signals);
    for (let waited = 0; waited < graceMs && (!exited() || jobAlive()); waited += 50) await new Promise(next => setTimeout(next,50));
    if (!exited()) signal(pid,"SIGKILL");
    if (job !== undefined && jobAlive()) signal(-job,"SIGKILL");
    for (let waited = 0; waited < graceMs && (!exited() || jobAlive()); waited += 20) await new Promise(next => setTimeout(next,20));
    return exited() && !jobAlive();
}

async function clean(command: Pick<Command,"cleanup">) {
    const {cleanup} = command;
    if (!cleanup || await run(cleanup.file,cleanup.args) !== undefined) return true;
    return cleanup.remains !== undefined && await run(cleanup.file,cleanup.remains) === "";
}

function pipe(command: Command, data: (chunk:string)=>void, exit: (code?:number)=>void): Shell {
    const child = spawnProcess(command.file,command.args,{cwd:command.cwd,env:command.env,shell:false,detached:!windows,
        windowsHide:true,stdio:["ignore","pipe","ignore"]});
    let ended = false;
    const finish = (code?: number) => { if (!ended) { ended = true; exit(code); } };
    child.once("error",() => finish());
    child.stdout.setEncoding("utf8").on("data",data);
    child.once("close",code => finish(code ?? undefined));
    if (!child.pid) throw new TerminalError("invalid","The command could not be started.");
    const pid = child.pid;
    return {
        pid, started:readStableProcessStart(pid) ?? undefined,
        write() { throw new TerminalError("invalid","This session does not accept terminal input."); },
        resize() { /* no terminal */ },
        async kill() {
            const cleaned = await clean(command);
            // Let CCC release its container claim. Its helpers end with it.
            child.kill("SIGTERM");
            for (let waited = 0; waited < 5000 && !ended; waited += 50) await new Promise(next => setTimeout(next,50));
            if (!ended) {
                if (windows) child.kill("SIGKILL");
                else signal(-pid,"SIGKILL");
                for (let waited = 0; waited < graceMs && !ended; waited += 20) await new Promise(next => setTimeout(next,20));
            }
            return cleaned && ended;
        },
    };
}

/** Loads the native PTY library, so only the terminal owner calls this. */
export async function nativeTerminalHost(changed: () => void): Promise<TerminalHost> {
    ensureDarwinHelper();
    const {spawn} = await import("node-pty");
    return {
        id:randomUUID,
        now:Date.now,
        changed,
        open(command: Command, {cols,rows}: TerminalSize, data, exit) {
            // The folder was checked by the server. It may have been swapped since.
            if (!isAbsolute(command.cwd) || realpathSync(command.cwd) !== command.cwd || !statSync(command.cwd).isDirectory())
                throw new TerminalError("invalid","The working folder has moved. Reconnect it to the project.");
            if (command.mode === "pipe") return pipe(command,data,exit);
            const pty = spawn(command.file,command.args,{name:"xterm-256color",cwd:command.cwd,cols,rows,env:command.env});
            let ended = false;
            const stream = pty.onData(data);
            pty.onExit(({exitCode,signal:ending}) => {
                ended = true;
                stream.dispose();
                exit(ending ? 128 + ending : exitCode);
            });
            return {
                pid:pty.pid, started:readStableProcessStart(pty.pid) ?? undefined,
                write:text => pty.write(text),
                resize:(width,height) => pty.resize(width,height),
                async kill() {
                    const cleaning = clean(command);
                    const done = await hangUp(pty.pid,() => { try { pty.kill(); } catch { /* already gone */ } },() => ended);
                    return await cleaning && done;
                },
            };
        },
        async reclaim(record: SessionRecord) {
            const cleaned = await clean(record);
            const state = survivor(record);
            if (state !== "alive") return cleaned && state === "gone";
            return await hangUp(record.pid,() => signal(record.pid,"SIGHUP"),() => survivor(record) === "gone") && cleaned;
        },
        survivor,
        timeout(notify, milliseconds) {
            const timer = setTimeout(notify,milliseconds);
            return () => clearTimeout(timer);
        },
    };
}

/** A matching PID alone proves nothing: it may belong to a later process. */
export function survivor(record: Pick<SessionRecord,"pid" | "started">): "alive" | "gone" | "unverifiable" {
    const liveness = probeDeviceRuntimeProcessLiveness(record.pid);
    if (liveness === "exited") return "gone";
    const started = readStableProcessStart(record.pid);
    if (!record.started || !started) return "unverifiable";
    return started === record.started ? "alive" : "gone";
}
