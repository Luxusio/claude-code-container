import { execFile, spawn as spawnProcess, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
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
import { askedVariable, ending, errorsVariable } from "../domain/asked.js";
import { heldVariable } from "../domain/held.js";
import { headlessScreen } from "./screen.js";
import { helperFile, preparePrivateDirectory } from "./state.js";
import { answerConsole, consoleBuild, endLikeOtherTerminals, hasOwnConsole, refusesOwnConsole } from "./windows-console.js";

/** What a program has to save and to end what it started. Claude Code takes 1.5 s if one of its servers does not listen. */
const graceMs = 5000;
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

/** node-pty 1.1.0 for Linux and macOS writes and resizes by the number of its terminal, also after that was closed and the system gave the
 *  number to another file or terminal. It writes in a thread of its own and tries again without a pause while the program reads nothing.
 *  So input is written here, and nothing goes to a terminal that is closed. Its number is free only after `destroyed` is set. */
function whileOpen(pty: IPty): Pick<Shell,"write" | "resize"> {
    if (windows) return {write:(text,bytes) => { pty.write(bytes ? Buffer.from(text,"latin1") : text); },resize:(cols,rows) => {
        // A shell that has ended is told a moment later. Meanwhile its window can still get another size.
        if ((pty as unknown as {_agent: {exitCode?: number}})._agent.exitCode === undefined) pty.resize(cols,rows);
    }};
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

/** The programs of this job and what they started, also in groups of its own. Only while they live can anybody tell. */
async function familyOf(job: number) {
    const all: {pid: number; parent: number; group: number}[] = [];
    // Small images have no `ps`.
    if (process.platform === "linux") for (const name of readdirSync("/proc")) {
        if (!/^\d+$/.test(name)) continue;
        try {
            const [,parent,group] = statFields(readFileSync(`/proc/${name}/stat`,"utf8")).map(Number);
            all.push({pid:Number(name),parent,group});
        } catch { /* It ended meanwhile. */ }
    }
    else for (const line of (await run("/bin/ps",["-axo","pid=,ppid=,pgid="]) ?? "").split("\n")) {
        const [pid,parent,group] = line.trim().split(/\s+/).map(Number);
        all.push({pid,parent,group});
    }
    const family = new Set(all.filter(p => p.group === job).map(p => p.pid));
    // A set also goes through what is added on the way.
    for (const pid of family) for (const child of all) if (child.parent === pid) family.add(child.pid);
    return [...family];
}

/** Ends the shell and its foreground job. A job that has to be killed cannot end what it started, so that goes with it. True only if both are known to be gone.
 *  Jobs the user detached with nohup or setsid survive, as in any terminal. */
async function hangUp({pid,started}: Pick<SessionRecord,"pid" | "started">, hangup: () => void, exited: () => boolean) {
    const front = windows ? {} : await foreground(pid), job = front?.job;
    const ended = await endProcess({
        exited,
        replaced:async () => await survivorAsync({pid,started}) === "gone",
        // Asked again, because an ended process that is still there for the first question can be gone before the second one looks for it.
        jobGone:() => job === undefined || signal(-job,0) === "gone" || onlyEnded(job) || signal(-job,0) === "gone",
        hangUp:hangup,
        kill:() => { signal(pid,"SIGKILL"); },
        async killJob() {
            if (job === undefined) return;
            const family = await familyOf(job);
            signal(-job,"SIGKILL");
            for (const pid of family) signal(pid,"SIGKILL");
        },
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

/** How long the errors of a program that has ended are still read. */
const errorsMs = 200;
function pipe(command: Command, data: (chunk:string)=>void, exit: (code?:number)=>void): Shell {
    const {file,args} = alone(command.file,command.args), listens = windows && command.env[askedVariable] !== undefined;
    const {[errorsVariable]:errors,...env} = command.env, shows = errors !== undefined;
    const child = spawnProcess(file,args,{cwd:command.cwd,env,shell:false,detached:!windows,
        windowsHide:true,stdio:["ignore","pipe",shows ? "pipe" : "ignore",...(listens ? ["ipc" as const] : [])]});
    let ended = false;
    const finish = (code?: number) => { if (!ended) { ended = true; exit(code); } };
    child.once("error",() => finish());
    let speaks = false;
    child.stdout!.setEncoding("utf8").on("data",(chunk: string) => { speaks = true; data(chunk); });
    // Read to the end, so that the program is never held up by it.
    child.stderr?.setEncoding("utf8").on("data",(chunk: string) => { if (!speaks) data(chunk); });
    // Something that the program left behind can hold its errors open for as long as it runs. What was written until then is read first.
    if (child.stderr) void Promise.all([once(child,"exit"),once(child.stdout!,"close")]).then(() => setTimeout(() => child.stderr!.destroy(),errorsMs),() => undefined);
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

/** Loads the native PTY library, so only the terminal owner calls this. `directory` is private to the caller.
 *  `umask`: which rights new files of the programs do not get, if the one of the caller is stricter than that of the user. */
export function nativeTerminalHost(changed: () => void, directory: string, umask?: number): TerminalHost {
    keepDarwinHelper(directory);
    if (windows) endLikeOtherTerminals();
    const {spawn} = library(), reader = join(dirname(load.resolve("node-pty")),"worker","conoutSocketWorker.js");
    /** A program takes over the umask that this process has at its start, which is one step. */
    function asUser<T>(open: () => T): T {
        if (umask === undefined) return open();
        const own = process.umask(umask);
        try { return open(); } finally { process.umask(own); }
    }
    function start({cwd,env,...program}: Command, size: TerminalSize) {
        const {file,args} = alone(program.file,program.args);
        // `ccc` in it finds a terminal that every window can show already.
        const open = () => spawn(file,args,{name:"xterm-256color",cwd,env:{...env,[heldVariable]:"1"},...size,...(windows ? {useConptyDll:hasOwnConsole()} : {})});
        try { return open(); }
        catch (error) {
            if (refusesOwnConsole(error)) return open();
            if (terminalsLeft()) throw error;
            throw new TerminalError("terminals-exhausted","This computer has no free terminal left. Close terminals of other programs or end sessions.");
        }
    }
    return {
        id:randomUUID,
        get console() { return consoleBuild(); },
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
            if (command.mode === "pipe") return asUser(() => pipe(command,data,exit));
            // Without the program that reads the console, Windows would wait for it forever, and with it this process and every terminal.
            if (windows && !existsSync(reader)) throw new TerminalError("restart-needed","The files of this terminal owner are gone.");
            const pty = asUser(() => start(command,{cols,rows})), started = startOf(pty.pid);
            let ended = false;
            const stream = pty.onData(windows ? answerConsole(text => pty.write(text),data) : data);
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
