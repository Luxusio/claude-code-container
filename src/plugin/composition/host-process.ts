import { Socket } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { methods, settingValues, type Kind, type SettingDefinition } from "../domain/index.js";
import { describeError, errorPlace } from "./error-place.js";
import { eventIdLimit, lineLimit, lines, nameLimit, type FromExtension, type ToExtension } from "../adapters/protocol.js";

// Entry of the process that runs one version of one extension. It is separate from the server,
// so that a crash or an endless loop stays here. It does not limit what the code can access.

const pipe = new Socket({fd:3,readable:true,writable:true});
const ended = new AbortController();
const end = (code: number) => {
    // Also end programs the extension left behind in this process group.
    if (process.platform !== "win32") try { process.kill(-process.pid,"SIGKILL"); } catch { /* not a group leader */ }
    process.exit(code);
};
pipe.on("error",() => end(1));
pipe.on("close",() => end(0));
// An endless loop never sees the closed pipe. A second thread notices that the server is gone.
const guard = new Worker(`const parent=process.ppid;setInterval(()=>{if(process.ppid!==parent)try{process.kill(-process.pid,"SIGKILL")}catch{process.kill(process.pid,"SIGKILL")}},1000)`,{eval:true});
guard.unref();

function send(message: FromExtension) {
    const line = JSON.stringify(message);
    if (Buffer.byteLength(line) > lineLimit) throw new Error("값이 너무 큽니다. 1MB까지 보낼 수 있습니다.");
    pipe.write(line + "\n");
}
let placeOf: (error: unknown) => string | undefined = () => undefined;
/** For the author: with the file and line in the extension. */
function located(error: unknown): string {
    let place: string | undefined;
    try { place = placeOf(error); } catch { /* the message alone still helps */ }
    return (place ? place + " " : "") + describeError(error).message;
}
const fatal = (error: unknown) => {
    try { send({t:"fatal",message:located(error)}); } catch { /* the exit is visible */ }
    setTimeout(() => end(1),50);
};
process.on("uncaughtException",fatal);
process.on("unhandledRejection",fatal);

interface Item { kind: Kind; id: string; value: Record<string,unknown> }
const items = new Map<string,Item>();
const calls = new Map<number,{resolve(value: unknown): void; reject(error: Error): void}>();
const active = new Map<number,AbortController>();
/** Watched triggers by request. A trigger may be registered later than it is asked for, or again. */
const watching = new Map<number,{id: string; begin(): void}>();
const listeners = new Set<(settings: object) => void>();
let settings: Readonly<Record<string,unknown>> = {}, stored: Extract<ToExtension,{t: "settings"}>["settings"] = {values:{},secrets:{}}, module: {activate?: unknown; deactivate?: unknown} = {}, ready = false, announced = false, announcedAt = 0, next = 0;

const contributions = () => [...items.values()].map(({kind,id,value}) => ({kind,id,
    data:Object.fromEntries(Object.entries(value).filter(([key,v]) => (key !== "id" || kind === "settings") && typeof v !== "function" && v !== undefined)),
    methods:methods[kind].flat().filter(name => typeof value[name] === "function")}))
    .map(item => { if (item.kind === "settings") delete item.data.id; return item; });
function announce() {
    if (!ready || announced) return;
    announced = true;
    // Each announcement is stored and shown by the server, so frequent changes are sent together.
    setTimeout(() => { announced = false; announcedAt = Date.now(); send({t:"contributions",contributions:contributions()}); },Math.max(0,announcedAt + 250 - Date.now()));
}
function call(operation: string, input?: unknown) {
    return new Promise<unknown>((resolve,reject) => {
        if (typeof operation !== "string" || operation.length > nameLimit) throw new Error("요청 이름은 " + nameLimit + "자까지 쓸 수 있습니다.");
        const n = ++next;
        send({t:"call",n,operation,input});
        calls.set(n,{resolve,reject});
    });
}
/** Checked here, because only this process knows what the running code declares, also while it starts. */
function applySettings() {
    settings = Object.freeze(settingValues([...items.values()].filter(i => i.kind === "settings").map(i => i.value as unknown as SettingDefinition),stored.values,stored.secrets));
}
const context = (id: string, version: string) => ({
    extension:Object.freeze({id,version}),
    get settings() { return settings; },
    onSettings(listener: (settings: object) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    register(kind: Kind, value: Record<string,unknown>) {
        if (!Object.hasOwn(methods,kind)) throw new Error("모르는 기능 종류입니다: " + String(kind));
        const id = String(kind === "settings" ? value.key : value.id), key = kind + "\n" + id, item = {kind,id,value};
        if (items.has(key)) throw new Error("같은 ID를 두 번 등록했습니다: " + kind + " " + id);
        const changed = () => { if (kind === "settings") applySettings(); announce(); };
        items.set(key,item);
        changed();
        if (kind === "triggers") for (const watch of watching.values()) if (watch.id === id) watch.begin();
        return () => { if (items.get(key) === item) { items.delete(key); changed(); } };
    },
    call,signal:ended.signal,
});
/** The server marks where a signal or a step context belongs. */
function received(value: unknown, signal: AbortSignal): unknown {
    const marked = value as {$signal?: unknown; $context?: object} | null;
    if (marked && typeof marked === "object") {
        if (marked.$signal) return signal;
        if (marked.$context) return {...marked.$context,signal,call};
    }
    return value;
}
async function invoke({n,kind,id,method,args}: Extract<ToExtension,{t: "invoke"}>) {
    const controller = new AbortController();
    active.set(n,controller);
    let finished = false;
    try {
        const item = items.get(kind + "\n" + id)?.value;
        if (!item || typeof item[method] !== "function") throw new Error("등록이 해제된 기능입니다: " + kind + " " + id);
        const value = await (item[method] as (...args: unknown[]) => unknown)(...args.map(a => received(a,controller.signal)));
        finished = true;
        send({t:"done",n,ok:true,...(value === undefined ? {} : {value})});
    } catch (error) {
        const known = describeError(error);
        // The caller gets the message. The output keeps the place of an error that nobody intended.
        if (!known.code && !controller.signal.aborted) console.error(error);
        send({t:"done",n,ok:false,error:known,...(finished ? {finished} : {})});
    }
    finally { active.delete(n); }
}
async function start({directory,main,id,version,settings:initial}: Extract<ToExtension,{t: "start"}>) {
    stored = initial;
    try {
        placeOf = errorPlace(directory,main);
        const loaded = await import(pathToFileURL(join(directory,main)).href) as {default?: object; activate?: unknown; deactivate?: unknown};
        module = {...loaded.default,...loaded};
        if (typeof module.activate !== "function") throw new Error("activate 함수를 내보내야 합니다.");
        await (module.activate as (value: unknown) => unknown)(context(id,version));
    } catch (error) {
        send({t:"failed",message:located(error)});
        return;
    }
    ready = true;
    send({t:"ready",contributions:contributions()});
}
async function stop() {
    ended.abort();
    for (const controller of active.values()) controller.abort();
    try { if (typeof module.deactivate === "function") await (module.deactivate as () => unknown)(); }
    finally { end(0); }
}
lines(pipe,value => {
    const message = value as ToExtension;
    switch (message.t) {
        case "start": void start(message); break;
        case "ping": send({t:"pong"}); break;
        case "stop": void stop(); break;
        case "invoke": void invoke(message); break;
        case "cancel": active.get(message.n)?.abort(); break;
        case "settings":
            stored = message.settings;
            applySettings();
            for (const listener of listeners) try { listener(settings); } catch (error) { send({t:"problem",message:located(error)}); }
            break;
        case "result": {
            const waiting = calls.get(message.n);
            calls.delete(message.n);
            if (message.ok) waiting?.resolve(message.value);
            else waiting?.reject(Object.assign(new Error(message.error?.message),{code:message.error?.code}));
            break;
        }
        case "watch": {
            const {n,id} = message, all = new AbortController();
            active.set(n,all);
            let current = new AbortController();
            all.signal.addEventListener("abort",() => {
                watching.delete(n);
                current.abort();
            });
            const told = new Set<string>();
            const problem = (error: unknown) => {
                const message = located(error);
                if (told.has(message)) return;
                told.add(message);
                send({t:"problem",message:"시작 조건 " + id + ": " + message});
            };
            type Emit = (event: {id: string; data: unknown}) => void;
            const emitUntil = (signal: AbortSignal): Emit => event => {
                if (signal.aborted) return;
                // One unusable event is skipped and reported. Throwing here would usually end the whole process.
                try {
                    const own = String(event.id ?? "");
                    if (!own || own.length > eventIdLimit) throw new Error("이벤트 ID는 1자부터 " + eventIdLimit + "자까지 쓸 수 있습니다. 이 이벤트를 건너뛰었습니다.");
                    send({t:"emit",n,event:{id:own,data:event.data}});
                } catch (error) { problem(error); }
            };
            const begin = () => {
                // The trigger that was watched before is no longer the registered one.
                current.abort();
                current = new AbortController();
                const {signal} = current;
                const trigger = items.get("triggers\n" + id)?.value as {watch(settings: unknown, emit: Emit, signal: AbortSignal): void} | undefined;
                try { trigger?.watch(message.settings,emitUntil(signal),signal); } catch (error) { problem(error); }
            };
            watching.set(n,{id,begin});
            begin();
        }
    }
},() => end(1));
