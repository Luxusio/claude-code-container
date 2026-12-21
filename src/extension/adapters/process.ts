import { spawn } from "node:child_process";
import type { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { ExtensionError, type Described } from "../domain/index.js";
import { fromExtension, lines, readContributions, type ToExtension } from "./protocol.js";

/** The code of the extension threw it, so the outcome is known. */
export class AnsweredError extends ExtensionError {}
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
    /** Waits before the restarts that are tried within ten minutes. */
    restart:[500,3000,15000],
};
export type Limits = typeof defaultLimits;
export interface ProcessOptions {
    directory: string;
    main: string;
    id: string;
    version: string;
    settings: Record<string,unknown>;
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
/** The user's keys and CCC's own variables stay out. Network settings are needed to reach company services. */
function environment() {
    const keep = /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|SystemRoot|ComSpec|PATHEXT|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|https?_proxy|no_proxy|all_proxy)$/i;
    return Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.test(key)));
}

/** One process. It is ended for a wrong protocol, too many messages, or no sign of life. */
export function extensionProcess(options: ProcessOptions) {
    const {limits} = options, {command,args} = options.launcher ?? defaultLauncher();
    const child = spawn(command,args,{cwd:options.directory,env:environment(),stdio:["ignore","pipe","pipe","pipe"],detached:process.platform !== "win32",windowsHide:true});
    const pipe = child.stdio[3] as Socket;
    const pending = new Map<number,{resolve(value: unknown): void; reject(error: Error): void; late?: NodeJS.Timeout; given?: boolean}>();
    const emitters = new Map<number,(event: {id: string; data: unknown}) => void>();
    let next = 0, reason: {code: string; message: string} | undefined, stopping = false, closed = false, answering = 0, missed = 0, waiting = false;
    let ready!: (items: Described[]) => void, failed!: (error: Error) => void;
    const started = new Promise<Described[]>((resolve,reject) => { ready = resolve; failed = reject; });
    started.catch(() => undefined);
    let gone!: () => void;
    const exited = new Promise<void>(done => { gone = done; });

    function signal() {
        if (!child.pid) return;
        try { process.kill(process.platform === "win32" ? child.pid : -child.pid,"SIGKILL"); } catch { /* already gone */ }
    }
    function kill(code: string, message: string) {
        if (closed) return;
        reason ??= {code,message};
        mute();
        signal();
    }
    const send = (message: ToExtension) => { if (!closed && !pipe.destroyed) pipe.write(JSON.stringify(message) + "\n"); };

    // Counted for everything that comes in, before it is looked at.
    let messages = 0, bytes = 0;
    const second = setInterval(() => { messages = 0; bytes = 0; },1000);
    const count = (size: number, message = 0) => {
        messages += message; bytes += size;
        if (messages > limits.messages || bytes > limits.bytes) kill("flood","메시지를 너무 많이 보내 종료했습니다.");
    };
    const activation = setTimeout(() => kill("activation-timeout",limits.activate / 1000 + "초 안에 시작을 마치지 못했습니다."),limits.activate);
    const life = setInterval(() => {
        // Two in a row, so that waking the computer is not taken for a hanging process.
        if (waiting && ++missed >= 2) return kill("hang","응답하지 않아 종료했습니다.");
        waiting = true;
        send({t:"ping"});
    },limits.ping);
    for (const timer of [second,life]) timer.unref();

    const mute = lines(pipe,value => {
        count(0,1);
        if (reason) return;
        const parsed = fromExtension.safeParse(value);
        if (!parsed.success) return kill("protocol","알 수 없는 메시지를 보내 종료했습니다.");
        const message = parsed.data;
        switch (message.t) {
            case "pong": waiting = false; missed = 0; break;
            case "failed": reason = {code:"activation-failed",message:message.message}; signal(); break;
            // It ends itself now. Remember why.
            case "fatal": reason = {code:"crashed",message:"처리하지 않은 오류로 끝났습니다: " + message.message + "."}; break;
            case "problem": options.problem(message.message); break;
            case "ready": case "contributions": {
                let items;
                try { items = options.admit(readContributions(message.contributions)); }
                catch (error) { return kill((error as ExtensionError).code ?? "contribution-refused",(error as Error).message); }
                if (message.t === "contributions") return options.contributions(items);
                clearTimeout(activation);
                ready(items);
                break;
            }
            case "done": {
                const call = pending.get(message.n);
                if (!call) return;
                pending.delete(message.n);
                clearTimeout(call.late);
                if (message.ok) call.resolve(message.value);
                else call.reject(new AnsweredError(message.error?.code ?? "extension-error",message.error?.message ?? "알 수 없는 오류"));
                break;
            }
            case "call": {
                const {n,operation,input} = message;
                const answer = (result: {ok: true; value: unknown} | {ok: false; error: {code?: string; message: string}}) => send({t:"result",n,...result});
                if (answering >= limits.calls) return answer({ok:false,error:{code:"busy",message:"동시에 처리할 수 있는 요청 수를 넘었습니다."}});
                answering++;
                options.call(operation,input).then(value => answer({ok:true,value}),
                    (error: Error & {code?: string}) => answer({ok:false,error:{code:error.code,message:error.message}})).finally(() => { answering--; });
                break;
            }
            case "emit": emitters.get(message.n)?.({id:message.event.id,data:message.event.data});
        }
    },() => kill("protocol","잘못되었거나 너무 큰 메시지를 보내 종료했습니다."));
    pipe.on("data",(chunk: Buffer) => count(chunk.length));
    pipe.on("error",() => undefined);
    for (const stream of [child.stdout!,child.stderr!]) stream.on("data",(chunk: Buffer) => { count(chunk.length); if (!reason) options.printed(chunk.toString("utf8")); });

    function finish(exit: string) {
        if (closed) return;
        closed = true;
        clearInterval(second); clearInterval(life); clearTimeout(activation);
        // Programs it started belong to it.
        signal();
        const why = reason ?? {code:"crashed",message:"프로세스가 예기치 않게 끝났습니다" + exit + "."};
        const error = new ExtensionError(why.code,why.message);
        failed(error);
        for (const call of pending.values()) { clearTimeout(call.late); call.reject(error); }
        pending.clear();
        emitters.clear();
        pipe.destroy();
        gone();
        if (!stopping) options.exited(why);
    }
    child.on("error",error => finish(" (" + error.message + ")"));
    child.on("exit",(code,sent) => finish(" (" + (sent ?? "종료 코드 " + code) + ")"));
    send({t:"start",directory:options.directory,main:options.main,id:options.id,version:options.version,settings:options.settings});

    return {
        started,exited,pid:child.pid,
        /** Rejects as soon as it is cancelled. Code that ignores the cancellation is ended. */
        invoke(kind: string, id: string, method: string, args: unknown[], cancelled: AbortSignal) {
            return new Promise<unknown>((resolve,reject) => {
                if (closed || reason) return reject(new ExtensionError("extension-stopped","Extension이 실행 중이 아닙니다."));
                if (pending.size >= limits.calls) return reject(new ExtensionError("busy","Extension이 처리 중인 요청이 너무 많습니다."));
                const n = ++next;
                const cancel = () => {
                    const call = pending.get(n);
                    if (!call) return;
                    reject(cancelled.reason as Error);
                    send({t:"cancel",n});
                    call.late = setTimeout(() => kill("cancel-ignored","취소 요청을 따르지 않아 종료했습니다."),limits.grace);
                };
                pending.set(n,{resolve(value) { cancelled.removeEventListener("abort",cancel); resolve(value); },reject(error) { cancelled.removeEventListener("abort",cancel); reject(error); }});
                cancelled.addEventListener("abort",cancel,{once:true});
                send({t:"invoke",n,kind,id,method,args});
            });
        },
        watch(id: string, settings: unknown, emit: (event: {id: string; data: unknown}) => void) {
            const n = ++next;
            emitters.set(n,emit);
            send({t:"watch",n,id,settings});
            return () => { if (emitters.delete(n)) send({t:"cancel",n}); };
        },
        configure(settings: object) { send({t:"settings",settings}); },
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
export type ExtensionProcess = ReturnType<typeof extensionProcess>;
