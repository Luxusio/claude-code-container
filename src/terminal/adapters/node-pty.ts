import { execFile, spawn as spawnProcess, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { closeSync, constants, existsSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isatty } from "node:tty";
import type { IPty } from "node-pty";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart, readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { relateStartTokens } from "@ccc/device-lab/providers/domain/process-identity.mjs";
import { endTree } from "../../process-tree.js";
import { usedRequests } from "../../used-requests.js";
import { endProcess } from "../application/ending.js";
import { TerminalError, type SessionRecord } from "../domain/session.js";
import type { Command, Shell, TerminalHost, TerminalSize } from "../ports/host.js";
import { askedVariable, ending } from "../domain/asked.js";
import { heldVariable } from "../domain/held.js";
import { consoleBuild, headlessScreen } from "./screen.js";
import { helperFile, isLibraryFile, libraryFile, preparePrivateDirectory } from "./state.js";

const graceMs = 1000;
/** A new attempt to clean up starts at most this long after the first one. The request that waits for it has 15 seconds. */
const cleaningMs = 4000;
/** One loader, so that the helper is changed in the same library that opens the terminals. */
const load = createRequire(import.meta.url);
const windows = process.platform === "win32";
/** STATUS_CONTROL_C_EXIT: what Windows says of a program that Ctrl+C ended. Other systems say 130. */
const interruptedStatus = 0xC000013A;

type Fork = (...args: unknown[]) => { fd: number };
/** Every terminal device that this process has open. */
const openTerminals = () => readdirSync("/dev/fd").map(Number).filter(fd => isatty(fd));

/** node-pty 1.1.0 for macOS keeps a further terminal device and the program's side of every terminal it opens, and all of
 *  them if the start fails. macOS has 511 for the whole computer. Nothing else in the owner opens such devices, and a start
 *  is one step, so what is new and not the terminal itself is left over. A version that closes them leaves nothing to find. */
function closeLeftOver(fork: Fork): Fork {
    return (...args) => {
        const before = new Set(openTerminals());
        let kept: number | undefined;
        try {
            const started = fork(...args);
            kept = started.fd;
            return started;
        } finally {
            for (const fd of openTerminals()) {
                if (before.has(fd) || fd === kept) continue;
                try { closeSync(fd); } catch { /* The system took it back when the program ended. */ }
            }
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
    } catch (error) {
        // Without a free file handle nothing is known about the terminals.
        return ["EMFILE","ENFILE"].includes((error as NodeJS.ErrnoException).code ?? "");
    } finally { opened.forEach(fd => closeSync(fd)); }
}

/** node-pty 1.1.0 for Linux lets a program inherit the terminals of the sessions before it. They would stay open for as long
 *  as that program runs, also when the owner has ended. Node cannot mark them, so the program starts through a shell that
 *  closes them and then becomes the program, with the same number and the same start. */
const bash = process.platform === "linux" ? ["/bin/bash","/usr/bin/bash","/run/current-system/sw/bin/bash"].find(file => existsSync(file)) : undefined;
const closeInherited = 'for n in /proc/self/fd/*; do n=${n##*/}; if ((n > 2)); then exec {n}>&-; fi; done; exec -- "$@"';
const alone = (file: string, args: string[]) => bash ? {file:bash,args:["--noprofile","--norc","-p","-c",closeInherited,bash,file,...args]} : {file,args};

/** On macOS node-pty starts every terminal through a program in its own folder. An update replaces or moves that folder
 *  while the owner still runs, and npm may unpack the program without its executable bit. So the owner keeps the program
 *  that belongs to its loaded library and runs a private copy. */
function keepDarwinHelper(directory: string) {
    if (process.platform !== "darwin") return;
    const utils = load.resolve("node-pty/lib/utils.js");
    const {dir,module} = (load(utils) as {loadNativeModule(name: string): {dir: string; module: {fork: Fork}}}).loadNativeModule("pty");
    const original = resolve(dirname(utils),dir,"spawn-helper"), program = readFileSync(original), copy = helperFile(directory), fork = closeLeftOver(module.fork);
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

/** Windows lets nobody delete a native library while a process has it loaded. An owner that loaded the installed one would keep npm
 *  from updating or removing CCC for as long as a session runs. So it loads a private copy, which stays for the next owner,
 *  because this process cannot delete it either. Call this before the first terminal. */
export function keepWindowsLibrary(directory: string) {
    if (!windows) return;
    const utils = load("node-pty/lib/utils.js") as {loadNativeModule(name: string): {dir: string; module: unknown}}, installed = utils.loadNativeModule;
    // The places where the library itself looks.
    const root = dirname(dirname(load.resolve("node-pty/lib/utils.js")));
    const original = ["build/Release","build/Debug","prebuilds/win32-" + process.arch].map(place => join(root,place,"conpty.node")).find(file => existsSync(file));
    if (!original) throw new Error("This node-pty has no library for this Windows.");
    const program = readFileSync(original), copy = libraryFile(directory,createHash("sha256").update(program).digest("hex").slice(0,16));
    preparePrivateDirectory(directory);
    for (const name of readdirSync(directory)) if (isLibraryFile(name) && join(directory,name) !== copy) {
        try { rmSync(join(directory,name)); } catch { /* An owner that is ending still has it loaded. */ }
    }
    if (!existsSync(copy) || !lstatSync(copy).isFile() || !readFileSync(copy).equals(program)) {
        rmSync(copy,{force:true});
        writeFileSync(copy,program,{mode:0o600,flag:"wx"});
    }
    const kept = {dir:directory,module:load(copy) as unknown};
    utils.loadNativeModule = name => name === "conpty" ? kept : installed(name);
}

/** To end a terminal, node-pty 1.1.0 for Windows asks a further program which processes use its console. That program opens
 *  a visible console window, and if it does not answer, node-pty ends whatever has the number of the shell five seconds
 *  later. Closing the console already ends every process in it, and `hangUp` looks after the shell. So nobody asks. */
function closeWithoutHelper() {
    if (!windows) return;
    const {WindowsPtyAgent} = load("node-pty/lib/windowsPtyAgent.js") as {WindowsPtyAgent: {prototype: {_getConsoleProcessList(): Promise<number[]>}}};
    if (typeof WindowsPtyAgent.prototype._getConsoleProcessList !== "function") throw new Error("This node-pty ends its terminals in another way.");
    WindowsPtyAgent.prototype._getConsoleProcessList = () => Promise.resolve([]);
}

/** node-pty 1.1.0 for Linux and macOS writes and resizes by the number of its terminal, also after that was closed and the system gave the
 *  number to another file or terminal. It writes in a thread of its own and tries again without a pause while the program reads nothing.
 *  So input is written here, and nothing goes to a terminal that is closed. Its number is free only after `destroyed` is set. */
function whileOpen(pty: IPty): Pick<Shell,"write" | "resize"> {
    if (windows) return {write:(text,bytes) => { pty.write(bytes ? Buffer.from(text,"latin1") : text); },resize:(cols,rows) => { pty.resize(cols,rows); }};
    const {fd,_socket:socket} = pty as unknown as {fd: number; _socket: {destroyed: boolean}};
    let left: Buffer[] = [], timer: NodeJS.Timeout | undefined, pause = 1;
    /** How much the terminal took. It never waits for the program. */
    function put(data: Buffer) {
        try { return writeSync(fd,data); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EAGAIN") return 0;
            throw error;
        }
    }
    function flush() {
        timer = undefined;
        try {
            while (left.length && !socket.destroyed) {
                const taken = put(left[0]);
                if (!taken) {
                    timer = setTimeout(flush,pause);
                    pause = Math.min(pause * 2,50);
                    return;
                }
                pause = 1;
                if (taken < left[0].length) left[0] = left[0].subarray(taken);
                else left.shift();
            }
        } catch { /* The program has ended. Nobody reads the rest. */ }
        left = [];
    }
    return {
        write(text,bytes) {
            if (text) left.push(Buffer.from(text,bytes ? "latin1" : "utf8"));
            if (!timer) flush();
        },
        resize(cols,rows) { if (!socket.destroyed) pty.resize(cols,rows); },
    };
}

/** `unknown`: something is there, but it did not take the signal, for example a job that was started with sudo. */
function signal(pid: number, name: NodeJS.Signals | 0): "sent" | "gone" | "unknown" {
    try {
        process.kill(pid,name);
        return "sent";
    } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "unknown"; }
}
function ask(file: string, args: string[]) {
    return new Promise<{code: unknown; out: string}>(done => {
        execFile(file,args,{timeout:8000,killSignal:"SIGKILL",windowsHide:true},(error,stdout) => done({code:error ? error.code : 0,out:stdout.trim()}));
    });
}
async function run(file: string, args: string[]) {
    const {code,out} = await ask(file,args);
    return code === 0 ? out : undefined;
}

/** What /proc/<pid>/stat says after the name: state, parent, group, session, terminal, foreground group, … */
const statFields = (text: string) => text.slice(text.lastIndexOf(")") + 2).split(" ");
/** Whether only ended processes are left of this job. They keep their number until their parent asks for them, and in a container
 *  without an init nobody ever does. */
function onlyEnded(job: number) {
    if (process.platform !== "linux") return false;
    let found = false;
    try {
        for (const pid of readdirSync("/proc")) {
            if (!/^\d+$/.test(pid)) continue;
            let fields: string[];
            try { fields = statFields(readFileSync(`/proc/${pid}/stat`,"utf8")); } catch { continue; }
            if (Number(fields[2]) !== job) continue;
            // The first thread can end before the others do.
            if (!["Z","X"].includes(fields[0]) || Number(fields[17]) > 1) return false;
            found = true;
        }
    } catch { return false; }
    return found;
}

/** The job currently in the foreground of the terminal led by this shell. Undefined if nobody can tell. */
async function foreground(pid: number): Promise<{job?: number} | undefined> {
    // Small images have no `ps`.
    if (process.platform === "linux") {
        let text: string;
        try { text = await readFile(`/proc/${pid}/stat`,"utf8"); }
        catch (error) { return ["ENOENT","ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "") ? {} : undefined; }
        const group = Number(statFields(text)[5]);
        return Number.isSafeInteger(group) ? group > 1 && group !== pid ? {job:group} : {} : undefined;
    }
    const {code,out} = await ask("/bin/ps",["-o","tpgid=","-p",String(pid)]);
    // This is how `ps` says that there is no such process. A terminal without its shell has no foreground.
    if (code === 1 && !out) return {};
    const group = Number(out);
    if (code !== 0 || !out || !Number.isSafeInteger(group)) return undefined;
    return group > 1 && group !== pid ? {job:group} : {};
}

/** Ends the shell and its foreground job. True only if both are known to be gone.
 *  Jobs the user detached with nohup or setsid survive, as in any terminal. */
async function hangUp({pid,started}: Pick<SessionRecord,"pid" | "started">, hangup: () => void, exited: () => boolean) {
    const front = windows ? {} : await foreground(pid), job = front?.job;
    const ended = await endProcess({
        exited,
        replaced:async () => await survivorAsync({pid,started}) === "gone",
        jobGone:() => job === undefined || signal(-job,0) === "gone" || onlyEnded(job),
        hangUp:hangup,
        kill:() => { signal(pid,"SIGKILL"); },
        killJob:() => { if (job !== undefined) signal(-job,"SIGKILL"); },
        now:() => performance.now(),
        pause:milliseconds => new Promise(next => setTimeout(next,milliseconds)),
    },graceMs);
    return front !== undefined && ended;
}

async function clean(command: Pick<Command,"cleanup">) {
    const {cleanup} = command;
    if (!cleanup) return true;
    // The container may stop because this was its last session. That also ends the cleanup inside, a moment before Docker says that the container
    // is down. The cleanup finds only what belongs to this session, so it can be repeated.
    for (const end = Date.now() + cleaningMs;;) {
        if (await run(cleanup.file,cleanup.args) !== undefined) return true;
        if (cleanup.remains === undefined) return false;
        if (await run(cleanup.file,cleanup.remains) === "") return true;
        if (Date.now() > end) return false;
        await new Promise(next => setTimeout(next,200));
    }
}

/** Asking for it takes a program of its own on Windows. Meanwhile the other terminals go on. */
const startOf = (pid: number) => windows ? readStableProcessStartAsync(pid).then(started => started ?? undefined,() => undefined) : readStableProcessStart(pid) ?? undefined;

function pipe(command: Command, data: (chunk:string)=>void, exit: (code?:number)=>void): Shell {
    const {file,args} = alone(command.file,command.args), listens = windows && command.env[askedVariable] !== undefined;
    const child = spawnProcess(file,args,{cwd:command.cwd,env:command.env,shell:false,detached:!windows,
        windowsHide:true,stdio:["ignore","pipe","ignore",...(listens ? ["ipc" as const] : [])]});
    let ended = false;
    const finish = (code?: number) => { if (!ended) { ended = true; exit(code); } };
    child.once("error",() => finish());
    child.stdout!.setEncoding("utf8").on("data",data);
    child.once("close",code => finish(code ?? undefined));
    if (!child.pid) throw new TerminalError("invalid","The command could not be started.");
    const pid = child.pid;
    return {
        pid, started:startOf(pid),
        write() { throw new TerminalError("invalid","This session does not accept terminal input."); },
        resize() { /* no terminal */ },
        pause:() => { child.stdout!.pause(); },
        resume:() => { child.stdout!.resume(); },
        async kill() {
            const cleaned = await clean(command);
            // CCC releases its container claim and ends its helpers. If it does not, it ends alone below, and its guardian does that.
            if (listens) child.send(ending,() => { /* It has ended already. */ });
            // Windows ends only the program itself, and what it started cannot be found any more after that.
            else if (windows) await endTree(ended ? undefined : pid);
            else child.kill("SIGTERM");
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

/** npm compiles the library for Linux when it installs CCC. It leaves that out without permission or without a compiler. */
function library() {
    try { return load("node-pty") as typeof import("node-pty"); }
    catch (error) {
        if (process.platform !== "linux") throw error;
        throw new TerminalError("owner-library-missing","The terminal library node-pty cannot be loaded. npm must compile it when it installs CCC: "
            + "npm install -g --allow-scripts=node-pty claude-code-container\n" + (error as Error).message);
    }
}

/** Loads the native PTY library, so only the terminal owner calls this. `directory` is private to the caller. */
export function nativeTerminalHost(changed: () => void, directory: string): TerminalHost {
    keepDarwinHelper(directory);
    closeWithoutHelper();
    const {spawn} = library(), reader = join(dirname(load.resolve("node-pty")),"worker","conoutSocketWorker.js");
    function start({cwd,env,...program}: Command, size: TerminalSize) {
        const {file,args} = alone(program.file,program.args);
        // `ccc` in it finds a terminal that every window can show already.
        try { return spawn(file,args,{name:"xterm-256color",cwd,env:{...env,[heldVariable]:"1"},...size}); }
        catch (error) {
            if (terminalsLeft()) throw error;
            throw new TerminalError("terminals-exhausted","This computer has no free terminal left. Close terminals of other programs or end sessions.");
        }
    }
    return {
        id:randomUUID,
        ...(consoleBuild ? {console:consoleBuild} : {}),
        now:Date.now,
        changed,
        requests:usedRequests(() => {
            preparePrivateDirectory(directory);
            return join(directory,"used-requests");
        }),
        open(command: Command, {cols,rows}: TerminalSize, data, exit) {
            // The folder was checked by the server. It may have been swapped since.
            if (!isAbsolute(command.cwd) || realpathSync(command.cwd) !== command.cwd || !statSync(command.cwd).isDirectory())
                throw new TerminalError("invalid","The working folder has moved. Reconnect it to the project.");
            if (command.mode === "pipe") return pipe(command,data,exit);
            // Without the program that reads the console, Windows would wait for it forever, and with it this process and every terminal.
            if (windows && !existsSync(reader)) throw new TerminalError("restart-needed","The files of this terminal owner are gone.");
            const pty = start(command,{cols,rows}), started = startOf(pty.pid);
            let ended = false;
            const stream = pty.onData(data);
            pty.onExit(({exitCode,signal:ending}) => {
                ended = true;
                stream.dispose();
                exit(ending ? 128 + ending : windows && exitCode >>> 0 === interruptedStatus ? 130 : exitCode);
            });
            return {
                pid:pty.pid, started,
                ...whileOpen(pty),
                pause:() => pty.pause(),
                resume:() => pty.resume(),
                async kill() {
                    const cleaning = clean(command), record = {pid:pty.pid,started:await started};
                    const done = await hangUp(record,() => { try { pty.kill(); } catch { /* already gone */ } },
                        // Closing the console there does not always report the end of its process.
                        () => ended || windows && exitedNumber(pty.pid));
                    return await cleaning && done;
                },
            };
        },
        screen:headlessScreen,
        async reclaim(record: SessionRecord) {
            const cleaned = await clean(record);
            const state = await survivorAsync(record);
            if (state !== "alive") return cleaned && state === "gone";
            return await hangUp(record,() => signal(record.pid,"SIGHUP"),() => exitedNumber(record.pid)) && cleaned;
        },
        survivor,
        timeout(notify, milliseconds) {
            const timer = setTimeout(notify,milliseconds);
            return () => clearTimeout(timer);
        },
    };
}

/** Whether no process has this number. The opposite proves nothing. */
const exitedNumber = (pid: number) => probeDeviceRuntimeProcessLiveness(pid) === "exited";
function compared(record: Pick<SessionRecord,"started">, started: string | null) {
    // Windows tells the same start in two ways that differ in their last digit.
    const start = relateStartTokens(record.started,started);
    return start === "unknown" ? "unverifiable" : start === "same" ? "alive" : "gone";
}
/** For the owner, which must not wait: every terminal of the user goes through it. */
const survivorAsync = async (record: Pick<SessionRecord,"pid" | "started">): Promise<ReturnType<TerminalHost["survivor"]>> =>
    exitedNumber(record.pid) ? "gone" : compared(record,await readStableProcessStartAsync(record.pid).catch(() => null));
/** A matching PID alone proves nothing: it may belong to a later process. */
export function survivor(record: Pick<SessionRecord,"pid" | "started">): "alive" | "gone" | "unverifiable" {
    return exitedNumber(record.pid) ? "gone" : compared(record,readStableProcessStart(record.pid));
}
