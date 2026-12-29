import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { withoutLocalProxy } from "../../local-connections.js";
import { endTree } from "../../process-tree.js";
import { PluginError, type Described, type SettingDefinition } from "../domain/index.js";
import type { Stored } from "../ports/index.js";
import { fromPlugin, lineLimit, lines, readContributions, type ToPlugin } from "./protocol.js";

/** The code of the plugin threw it, so the outcome is known. */
export class AnsweredError extends PluginError {}
export interface Launcher { command: string; args: string[] }
const defaultLauncher = (): Launcher => ({command:process.execPath,args:["--max-old-space-size=512",fileURLToPath(new URL("../composition/host-process.js",import.meta.url))]});
export const defaultLimits = {
    /** Time to load and register. */
    activate:10000,
    ping:5000,
    /** After the request to end, before the process is killed. Also the time to react to a cancelled call. */
    grace:4000,
    /** Messages and printed bytes per second. */
    messages:1000, bytes:8 * 1024 * 1024,
    calls:64,
    /** Changed registrations and reported problems per minute. The server stores and shows each one. All 200 possible contributions may arrive one by one. */
    changes:220,
    /** Time a session listener has for one event. */
    event:10000,
    /** Waits before the restarts that are tried within ten minutes. */
    restart:[500,3000,15000],
};
export type Limits = typeof defaultLimits;
export interface ProcessOptions {
    directory: string;
    /** Private folder for the data of the plugin. Relative paths of its code lead there. */
    data: string;
    main: string;
    definitions: SettingDefinition[];
    id: string;
    version: string;
    settings: Stored;
    launcher?: Launcher;
    limits: Limits;
    admit(items: Described[]): Described[];
    call(operation: string, input: unknown): Promise<unknown>;
    contributions(items: Described[]): void;
    problem(message: string): void;
    printed(text: string): void;
    /** Reported once, also for a process that never became ready. */
    exited(reason: {code: string; message: string}): void;
}
/** Node.js uses a proxy of the environment only when told to, and then does not even start with an address that it cannot read. */
function nodeReadsProxy(env: Record<string,string>) {
    const addresses = Object.entries(env).filter(([name,value]) => value && /^https?_proxy$/i.test(name)).map(([,value]) => value);
    return addresses.length > 0 && addresses.every(address => {
        try {
            const {protocol,username,password,pathname,search,hash} = new URL(address);
            decodeURIComponent(username + password);
            return (protocol === "http:" || protocol === "https:") && pathname === "/" && !search && !hash;
        } catch { return false; }
    });
}
/** The user's keys and CCC's own variables stay out. Network settings are needed to reach company services.
 *  Windows names the search path `Path`. Beside another `PATH` only one of the two would count, so it has one name everywhere. */
export function environment(): Record<string,string> {
    const keep = /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|SystemRoot|ComSpec|PATHEXT|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|https?_proxy|no_proxy|all_proxy)$/i;
    const kept = Object.entries(process.env).filter((entry): entry is [string,string] => keep.test(entry[0]) && entry[1] !== undefined)
        .map(([key,value]) => [key.toUpperCase() === "PATH" ? "PATH" : key,value]);
    const env = withoutLocalProxy(Object.fromEntries(kept) as Record<string,string>);
    // Python would write what it compiled next to the code. The copy would no longer be what the user installed.
    return {...env,...(nodeReadsProxy(env) ? {NODE_USE_ENV_PROXY:"1"} : {}),PYTHONDONTWRITEBYTECODE:"1"};
}

/** It named the error itself. What it printed before that explains the error. */
const told = new Set(["activation-failed","crashed"]);

/** One process. It is ended for a wrong protocol, too many messages, or no sign of life. */
export function pluginProcess(options: ProcessOptions) {
    const {limits} = options, {command,args} = options.launcher ?? defaultLauncher();
    const child = spawn(command,args,{cwd:options.data,env:environment(),
        // With a usual pipe a Windows program that waits for the next message cannot send one of its own until that arrives.
        stdio:["ignore","pipe","pipe","overlapped"],detached:process.platform !== "win32",windowsHide:true});
    // Without a free file descriptor Node.js returns a process without streams. Its "error" event follows and says why.
    const streams = (child.stdio ?? []) as (Socket | null)[];
    const pipe = streams[3] ?? new Socket().destroy();
    const pending = new Map<number,{resolve(value: unknown): void; reject(error: Error): void; late?: NodeJS.Timeout; given?: boolean}>();
    const emitters = new Map<number,(event: {id: string; data: unknown; at?: number}) => void>();
    let next = 0, reason: {code: string; message: string} | undefined, stopping = false, closed = false, answering = 0, missed = 0, waiting = false;
    let ready!: (items: Described[]) => void, failed!: (error: Error) => void;
    const started = new Promise<Described[]>((resolve,reject) => { ready = resolve; failed = reject; });
    started.catch(() => undefined);
    let gone!: () => void;
    const exited = new Promise<void>(done => { gone = done; });

    function signal() {
        // Once it has ended, Windows may give its number to any other program.
        if (process.platform !== "win32" || (child.exitCode === null && child.signalCode === null)) void endTree(child.pid);
    }
    function kill(code: string, message: string) {
        if (closed) return;
        reason ??= {code,message};
        mute();
        signal();
    }
    /** The other side ends itself at a line that is too long, so such a line is never sent. */
    const send = (message: ToPlugin) => {
        const line = JSON.stringify(message);
        if (Buffer.byteLength(line) > lineLimit) throw new PluginError("too-large","보낼 값이 너무 큽니다. 1MB까지 보낼 수 있습니다.");
        if (!closed && !pipe.destroyed) pipe.write(line + "\n");
    };

    // Counted for everything that comes in, before it is looked at.
    let messages = 0, bytes = 0, second = 0, changes = 0, minute = 0;
    const count = (size: number, message = 0) => {
        const now = Date.now();
        if (Math.abs(now - second) >= 1000) { second = now; messages = bytes = 0; }
        messages += message; bytes += size;
        if (messages > limits.messages || bytes > limits.bytes) kill("flood","메시지를 너무 많이 보내 종료했습니다.");
    };
    const tooManyChanges = () => {
        const now = Date.now();
        if (Math.abs(now - minute) >= 60000) { minute = now; changes = 0; }
        if (++changes <= limits.changes) return false;
        kill("flood","등록 정보나 오류를 너무 자주 바꿔 종료했습니다.");
        return true;
    };
    const activation = setTimeout(() => kill("activation-timeout",limits.activate / 1000 + "초 안에 시작을 마치지 못했습니다."),limits.activate);
    let life: NodeJS.Timeout | undefined;
    /** From the end of the start on. Until then a process that still loads cannot answer, and `limits.activate` alone decides. */
    function watchLife() {
        life = setInterval(() => {
            // Two in a row, so that waking the computer is not taken for a hanging process.
            if (waiting && ++missed >= 2) return kill("hang","응답하지 않아 종료했습니다.");
            waiting = true;
            send({t:"ping"});
        },limits.ping);
        life.unref();
    }

    const mute = lines(pipe,value => {
        count(0,1);
        if (reason) return;
        const parsed = fromPlugin.safeParse(value);
        if (!parsed.success) return kill("protocol","알 수 없는 메시지를 보내 종료했습니다.");
        const message = parsed.data;
        switch (message.t) {
            case "pong": waiting = false; missed = 0; break;
            case "failed": reason = {code:"activation-failed",message:message.message}; signal(); break;
            // It ends itself now. Remember why.
            case "fatal": reason = {code:"crashed",message:"처리하지 않은 오류로 끝났습니다: " + message.message + "."}; break;
            case "problem": if (!tooManyChanges()) options.problem(message.message); break;
            case "ready": case "contributions": {
                if (message.t === "contributions" && tooManyChanges()) return;
                let items;
                try { items = options.admit(readContributions(message.contributions)); }
                catch (error) { return kill((error as PluginError).code ?? "contribution-refused",(error as Error).message); }
                if (message.t === "contributions") return options.contributions(items);
                clearTimeout(activation);
                if (!life) watchLife();
                ready(items);
                break;
            }
            case "done": {
                const call = pending.get(message.n);
                if (!call) return;
                pending.delete(message.n);
                clearTimeout(call.late);
                if (message.ok) call.resolve(message.value);
                else call.reject(new (message.finished ? PluginError : AnsweredError)(message.error?.code ?? "plugin-error",message.error?.message ?? "알 수 없는 오류"));
                break;
            }
            case "call": {
                const {n,operation,input} = message;
                const refuse = ({code,message}: {code?: string; message: string}) => send({t:"result",n,ok:false,error:{code,message}});
                if (answering >= limits.calls) return refuse({code:"busy",message:"동시에 처리할 수 있는 요청 수를 넘었습니다."});
                answering++;
                options.call(operation,input).then(value => send({t:"result",n,ok:true,value})).catch(refuse).finally(() => { answering--; });
                break;
            }
            case "emit": emitters.get(message.n)?.({id:message.event.id,data:message.event.data,...(message.event.at === undefined ? {} : {at:message.event.at})});
        }
    },() => kill("protocol","잘못되었거나 너무 큰 메시지를 보내 종료했습니다."));
    pipe.on("data",(chunk: Buffer) => count(chunk.length));
    pipe.on("error",() => undefined);
    for (const stream of streams.slice(1,3)) stream?.on("data",(chunk: Buffer) => {
        count(chunk.length);
        if (!reason || told.has(reason.code)) options.printed(chunk.toString("utf8"));
    });
    /** Everything that it printed has arrived. A program it left behind may keep the pipe open, so this does not wait long. */
    const streamsClosed = new Promise<void>(done => { child.on("close",() => done()); });
    const drained = Promise.race([streamsClosed,exited.then(() => new Promise<void>(done => { setTimeout(done,500).unref(); }))]);

    /** `unstarted`: the system could not begin the process, which is no failure of the plugin. */
    function finish(exit: string, unstarted?: Error) {
        if (closed) return;
        closed = true;
        clearInterval(life); clearTimeout(activation);
        // Programs it started belong to it.
        signal();
        const why = reason ?? {code:"crashed",message:"프로세스가 예기치 않게 끝났습니다" + exit + "."};
        const error = new PluginError(why.code,why.message);
        failed(unstarted ?? error);
        for (const call of pending.values()) { clearTimeout(call.late); call.reject(error); }
        pending.clear();
        emitters.clear();
        pipe.destroy();
        gone();
        if (!stopping) options.exited(why);
    }
    child.on("error",error => finish(" (" + error.message + ")",child.pid === undefined ? error : undefined));
    child.on("exit",(code,sent) => finish(" (" + (sent ?? "종료 코드 " + code) + ")"));
    send({t:"start",directory:options.directory,main:options.main,id:options.id,version:options.version,definitions:options.definitions,settings:options.settings});

    return {
        started,exited,drained,pid:child.pid,
        /** Rejects as soon as it is cancelled. Code that ignores the cancellation is ended, or with `lenient` only its late answer is dropped. */
        invoke(kind: string, id: string, method: string, args: unknown[], cancelled: AbortSignal, lenient = false) {
            return new Promise<unknown>((resolve,reject) => {
                if (closed || reason) return reject(new PluginError("plugin-stopped","플러그인이 실행 중이 아닙니다."));
                if (pending.size >= limits.calls) return reject(new PluginError("busy","플러그인이 처리 중인 요청이 너무 많습니다."));
                const n = ++next;
                send({t:"invoke",n,kind,id,method,args}); // Nothing is pending yet if this refuses the size.
                const cancel = () => {
                    const call = pending.get(n);
                    if (!call) return;
                    reject(cancelled.reason as Error);
                    send({t:"cancel",n});
                    call.late = setTimeout(() => { if (lenient) pending.delete(n); else kill("cancel-ignored","취소 요청을 따르지 않아 종료했습니다."); },limits.grace);
                };
                pending.set(n,{resolve(value) { cancelled.removeEventListener("abort",cancel); resolve(value); },reject(error) { cancelled.removeEventListener("abort",cancel); reject(error); }});
                cancelled.addEventListener("abort",cancel,{once:true});
            });
        },
        watch(id: string, settings: unknown, emit: (event: {id: string; data: unknown; at?: number}) => void) {
            const n = ++next;
            try { send({t:"watch",n,id,settings}); }
            catch (error) { options.problem("시작 조건 " + id + ": " + (error as Error).message); return () => undefined; }
            emitters.set(n,emit);
            return () => { if (emitters.delete(n)) send({t:"cancel",n}); };
        },
        configure(settings: Stored) { send({t:"settings",settings}); },
        busy:() => pending.size > 0 || answering > 0,
        async stop() {
            stopping = true;
            send({t:"stop"});
            const timer = setTimeout(() => kill("stopped","종료했습니다."),limits.grace);
            await exited;
            clearTimeout(timer);
        },
    };
}
export type PluginProcess = ReturnType<typeof pluginProcess>;
