import { CccError } from "../../failure/domain/index.js";
import { PluginError, restartDelay, type Described, type SettingDefinition } from "../domain/index.js";
import type { Host, HostEvents, Invocation, Stored } from "../ports/index.js";
import { AnsweredError, pluginProcess, type PluginProcess, type Launcher, type Limits } from "./process.js";

export interface HostOptions {
    directory: string;
    data: string;
    main: string;
    /** What the plugin declares. The process computes the values from it. */
    definitions: SettingDefinition[];
    id: string;
    version: string;
    settings: Stored;
    /** Values that must not appear in messages. */
    secrets(): string[];
    /** Before each start: checks the copy and provides the data folder. */
    prepare(): Promise<void>;
    admit(items: Described[]): Described[];
    call(operation: string, input: unknown): Promise<unknown>;
    /** How an exception is shown. One that is no CccError arose in CCC itself. */
    failure(error: unknown): {code: string; message: string};
    /** For such an exception that no caller hears about. */
    report(error: unknown): void;
    events: HostEvents;
    launcher?: Launcher;
    limits: Limits;
}
const queued = 200, printedLimit = 8000;
interface Watch { trigger: string; settings: unknown; emit(event: {id: string; data: unknown; at?: number}): void; off?: () => void }

const signalMark = {$signal:true};
/** Signals cannot cross a process boundary. The other side puts its own in the same place. */
const portable = (value: unknown): unknown => {
    if (value instanceof AbortSignal) return signalMark;
    if (value && typeof value === "object" && (value as {signal?: unknown}).signal instanceof AbortSignal) {
        const {signal:_signal,call:_call,...rest} = value as Record<string,unknown>;
        return {$context:rest};
    }
    return value;
};

export function pluginHost(options: HostOptions): Host {
    const {events} = options;
    const watches = new Set<Watch>();
    let settings = options.settings, current: PluginProcess | undefined, launching: Promise<PluginProcess> | undefined, items: Described[] = [];
    let crashes: number[] = [], open = 0, resident = false, stopped = false, given = false, output = "", dropped = 0, wake: (() => void) | undefined;
    const queue: {listener: string; event: unknown}[] = [];
    let delivering = false;
    // Also earlier values: the code may still print a secret that was replaced meanwhile.
    const secrets = new Set<string>();
    const remember = () => { for (const secret of options.secrets()) if (secret.length >= 4) secrets.add(secret); };
    remember();
    const mask = (text: string) => [...secrets].sort((a,b) => b.length - a.length).reduce((result,secret) => result.replaceAll(secret,"***"),text);
    const clean = (text: string) => mask(text).slice(0,1000);
    const idle = () => open === 0 && !queue.length && !delivering && !launching;
    const settle = () => { if (idle() && !resident && !stopped) events.idle(); };

    async function launch(delay = 0): Promise<PluginProcess> {
        if (delay) await new Promise<void>(done => { const timer = setTimeout(done,delay); timer.unref(); wake = () => { clearTimeout(timer); done(); }; });
        await options.prepare();
        if (stopped) throw new PluginError("plugin-stopped","플러그인이 꺼졌습니다.");
        let ready = false, latest: Described[] | undefined;
        const process = pluginProcess({...options,settings,
            problem:message => events.problem("plugin-error",clean(message)),
            contributions(list) { items = latest = list; events.contributions(list); },
            printed(text) { output = mask(output + text).slice(-printedLimit); },
            exited({code,message}) { if (ready) crashed({code,message:clean(message)}); },
        });
        current = process;
        // Something registered right after the start may have arrived before this continues.
        try { const first = await process.started; items = latest ?? first; }
        catch (error) {
            current = undefined;
            await process.drained;
            // The process did not even begin.
            if (!(error instanceof CccError)) throw error;
            throw new PluginError(error.code,clean(error.message));
        }
        ready = true;
        for (const watch of watches) watch.off = process.watch(watch.trigger,watch.settings,watch.emit);
        return process;
    }
    const running = (delay = 0): Promise<PluginProcess> => given ? Promise.reject(new PluginError("plugin-stopped","여러 번 실패해 실행을 멈췄습니다. 플러그인을 껐다가 다시 켜세요."))
        : launching ?? (current ? Promise.resolve(current) : launching = launch(delay).finally(() => { launching = undefined; }));
    const unheard = (error: unknown) => { if (!(error instanceof CccError)) options.report(error); };
    function crashed({code,message}: {code: string; message: string}) {
        current = undefined;
        if (stopped) return;
        // Trying again helps only after the server was restarted.
        if (code === "restart-needed") return events.problem(code,message);
        const now = Date.now();
        crashes = [...crashes.filter(at => now - at < 600000),now];
        const delay = restartDelay(crashes,now,options.limits.restart);
        if (delay === undefined) {
            given = true;
            queue.length = 0;
            return events.gaveUp(code,message + " 여러 번 반복되어 다시 시작하지 않습니다.");
        }
        const again = resident || watches.size > 0;
        events.problem(code,message + (again ? " 다시 시작합니다 (" + crashes.length + "번째)." : ""));
        // What the crashed process offered may not be there yet, or never again. A failing restart counts like another crash.
        if (!again) return;
        running(delay).then(() => events.contributions(items)).catch(error => {
            if (stopped) return;
            unheard(error);
            crashed(options.failure(error));
        });
    }
    /** A start that only this use asked for. Failing counts like a crash, so that a queue of events cannot repeat it forever. */
    const used = () => given || launching || current ? running() : running().catch((error: unknown) => { crashed(options.failure(error)); throw error; });
    async function invoke({kind,id,method,args,signal,timeout = 30000,write}: Invocation, lenient = false) {
        const lost = (error: PluginError) => write ? new PluginError("unconfirmed","플러그인의 응답을 받지 못했습니다. 실제 결과를 확인한 뒤 다시 시도하세요. " + error.message) : error;
        const own = new AbortController();
        const timer = setTimeout(() => own.abort(new PluginError("timeout",Math.round(timeout / 1000) + "초 안에 끝나지 않았습니다.")),timeout);
        const cancel = () => own.abort(new PluginError("cancelled","취소했습니다."));
        if (signal?.aborted) cancel(); else signal?.addEventListener("abort",cancel,{once:true});
        open++;
        let sent = false;
        try {
            own.signal.throwIfAborted();
            const process = await used();
            own.signal.throwIfAborted();
            sent = true;
            return await process.invoke(kind,id,method,args.map(portable),own.signal,lenient);
        } catch (error) {
            // Nothing reached the plugin, so this is no failure of its code.
            if (!sent && !(error instanceof PluginError)) throw error;
            // An error the code itself answered is an outcome. Losing the process, or the wait for it, is not.
            const unknown = sent && !(error instanceof AnsweredError) && !["busy","plugin-stopped","too-large"].includes((error as PluginError).code);
            const known = error instanceof PluginError ? new PluginError(error.code,clean(error.message)) : new PluginError("plugin-error",clean((error as Error).message));
            throw unknown ? lost(known) : known;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort",cancel);
            open--;
            settle();
        }
    }
    async function deliver() {
        if (delivering) return;
        delivering = true;
        // Nobody waits for a listener, so a slow one must not end other work of the same process. A real hang is noticed by the ping.
        try {
            for (let next; !stopped && (next = queue.shift());)
                await invoke({kind:"sessionListeners",id:next.listener,method:"handle",args:[next.event,signalMark],timeout:options.limits.event},true)
                    .catch((error: unknown) => {
                        if (stopped) return;
                        unheard(error);
                        const {code,message} = options.failure(error);
                        if (!given) events.problem(code,"세션 이벤트를 처리하지 못했습니다. " + message);
                    });
        } finally { delivering = false; }
        settle();
    }
    return {
        async start() {
            // Asked for by the user or by the server start, so earlier crashes no longer count.
            if (!current && !launching) { crashes = []; given = false; }
            wake?.();
            await running();
            return items;
        },
        invoke,
        deliver(listener,event) {
            if (stopped || given) return;
            if (queue.length >= queued) {
                if (dropped++ % queued === 0) events.problem("events-dropped","이벤트가 너무 많이 밀려 일부를 건너뛰었습니다.");
                return;
            }
            queue.push({listener,event});
            void deliver();
        },
        watch(trigger,values,emit) {
            const watch: Watch = {trigger,settings:values,emit};
            watches.add(watch);
            if (current && !launching) watch.off = current.watch(trigger,values,emit);
            return () => { watches.delete(watch); watch.off?.(); };
        },
        configure(values) { remember(); settings = values; current?.configure(values); },
        resident(value) { resident = value; },
        idle,
        async stop() {
            stopped = true;
            queue.length = 0;
            wake?.();
            await Promise.all([current?.stop(),launching?.catch(() => undefined)]);
            current = undefined;
        },
        pid:() => current?.pid,
        output:() => mask(output),
    };
}

/** For a version without code for CCC. It offers nothing and never runs. */
export function emptyHost(prepare: () => Promise<void>): Host {
    const none = async () => { throw new PluginError("not-found","이 플러그인에는 main이 없습니다."); };
    return {async start() { await prepare(); return []; },invoke:none,deliver:() => undefined,watch:() => () => undefined,configure:() => undefined,resident:() => undefined,
        idle:() => true,stop:async () => undefined,pid:() => undefined,output:() => ""};
}
