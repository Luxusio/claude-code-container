import { execFile, spawn as spawnProcess, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { isatty } from "node:tty";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { TerminalError, type SessionRecord } from "../domain/session.js";
import type { Command, Shell, TerminalHost, TerminalSize } from "../ports/host.js";
import { helperFile, preparePrivateDirectory } from "./state.js";

const graceMs = 1000;
/** One loader, so that the helper is changed in the same library that opens the terminals. */
const load = createRequire(import.meta.url);
const windows = process.platform === "win32";

interface Native { fork(...args: unknown[]): {fd: number; pid: number; pty: string} }
/** The open terminal devices of this process. */
const terminals = () => new Set(readdirSync("/dev/fd").map(Number).filter(fd => isatty(fd)));
/** On macOS the fork of node-pty 1.1 leaves devices open: one more terminal in every call, its own side of the new one, and
 *  after a failure all of them. The owner lives for weeks and the computer has only 511 terminals, so they are closed here.
 *  The call does not return before it is done and nothing else in the owner opens terminals, so every new one is its own. */
function withoutLeftovers(fork: Native["fork"]): Native["fork"] {
    return (...args) => {
        const before = terminals(), exited = args.pop() as (...ending: unknown[]) => void;
        const added = () => [...terminals()].filter(fd => !before.has(fd));
        let near: number | undefined;
        try {
            const opened = fork(...args,(...ending: unknown[]) => {
                if (near !== undefined) closeSync(near);
                exited(...ending);
            });
            const device = statSync(opened.pty).rdev;
            for (const fd of added()) {
                if (fd === opened.fd) continue;
                // The library keeps this side until the program ends. Closing it earlier could change how the output ends.
                if (fstatSync(fd).rdev === device) near = fd;
                else closeSync(fd);
            }
            return opened;
        } catch (error) {
            added().forEach(fd => closeSync(fd));
            throw error;
        }
    };
}
/** How many terminals one start of the library opens at the same time. */
const terminalsPerStart = process.platform === "darwin" ? 2 : 1;
/** Whether the computer has the terminals that a start needs. The library reports every failure with the same words. */
function terminalsLeft() {
    if (windows) return true;
    const opened: number[] = [];
    try {
        while (opened.length < terminalsPerStart) opened.push(openSync("/dev/ptmx",constants.O_RDWR | constants.O_NOCTTY));
        return true;
    } catch { return false; }
    finally { opened.forEach(fd => closeSync(fd)); }
}

/** On macOS node-pty starts every terminal through a program in its own folder. An update replaces or moves that folder
 *  while the owner still runs, and npm may unpack the program without its executable bit. So the owner keeps the program
 *  that belongs to its loaded library and runs a private copy. */
function keepDarwinHelper(directory: string) {
    if (process.platform !== "darwin") return;
    const utils = load.resolve("node-pty/lib/utils.js");
    const {dir,module} = (load(utils) as {loadNativeModule(name: string): {dir: string; module: Native}}).loadNativeModule("pty");
    const original = resolve(dirname(utils),dir,"spawn-helper"), program = readFileSync(original), copy = helperFile(directory);
    const fork = withoutLeftovers(module.fork);
    const runnable = () => {
        try {
            const stat = lstatSync(copy);
            if (stat.isFile() && (stat.mode & 0o7777) === 0o700 && readFileSync(copy).equals(program)) return copy;
        } catch { /* The user may have deleted the state. */ }
        preparePrivateDirectory(directory);
        rmSync(copy,{force:true});
        writeFileSync(copy,program,{mode:0o700,flag:"wx"});
        // macOS examines a new program when it runs first. If the owner died in that moment, the first session would wait
        // forever for its terminal.
        if (spawnSync(copy,["/","/usr/bin/true"],{stdio:"ignore",timeout:20000}).status !== 0) throw new Error("The terminal helper does not run.");
        return copy;
    };
    runnable(); // A problem is noticed here and not when a terminal opens.
    module.fork = (...args) => fork(...args.map(value => value === original ? runnable() : value));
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

/** Loads the native PTY library, so only the terminal owner calls this. `directory` is private to the caller. */
export function nativeTerminalHost(changed: () => void, directory: string): TerminalHost {
    keepDarwinHelper(directory);
    const {spawn} = load("node-pty") as typeof import("node-pty");
    function start({file,args,cwd,env}: Command, size: TerminalSize) {
        try { return spawn(file,args,{name:"xterm-256color",cwd,env,...size}); }
        catch (error) {
            if (terminalsLeft()) throw error;
            throw new TerminalError("terminals-exhausted","This computer has no free terminal left. Close terminals of other programs or end sessions.");
        }
    }
    return {
        id:randomUUID,
        now:Date.now,
        changed,
        open(command: Command, {cols,rows}: TerminalSize, data, exit) {
            // The folder was checked by the server. It may have been swapped since.
            if (!isAbsolute(command.cwd) || realpathSync(command.cwd) !== command.cwd || !statSync(command.cwd).isDirectory())
                throw new TerminalError("invalid","The working folder has moved. Reconnect it to the project.");
            if (command.mode === "pipe") return pipe(command,data,exit);
            const pty = start(command,{cols,rows});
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
