import { ExtensionError, restartDelay, type Described } from "../domain/index.js";
import type { Host, HostEvents, Invocation } from "../ports/index.js";
import { AnsweredError, extensionProcess, type ExtensionProcess, type Launcher, type Limits } from "./process.js";

export interface HostOptions {
    directory: string;
    main: string;
    id: string;
    version: string;
    settings: Record<string,unknown>;
    /** Values that must not appear in messages. */
    secrets(): string[];
    /** Checks the copy before each start. */
    verify(): Promise<void>;
    admit(items: Described[]): Described[];
    call(operation: string, input: unknown): Promise<unknown>;
    events: HostEvents;
    launcher?: Launcher;
    limits: Limits;
}
const queued = 200, printedLimit = 8000, eventTimeout = 10000;
interface Watch { trigger: string; settings: unknown; emit(event: {id: string; data: unknown}): void; off?: () => void }

/** Signals cannot cross a process boundary. The other side puts its own in the same place. */
const portable = (value: unknown): unknown => {
    if (value instanceof AbortSignal) return {$signal:true};
    if (value && typeof value === "object" && (value as {signal?: unknown}).signal instanceof AbortSignal) {
        const {signal:_signal,call:_call,...rest} = value as Record<string,unknown>;
        return {$context:rest};
    }
    return value;
};

export function extensionHost(options: HostOptions): Host {
    const {events} = options;
    const watches = new Set<Watch>();
    let settings = options.settings, current: ExtensionProcess | undefined, launching: Promise<ExtensionProcess> | undefined, items: Described[] = [];
    let crashes: number[] = [], open = 0, resident = false, stopped = false, output = "", dropped = 0, wake: (() => void) | undefined;
    const queue: {listener: string; event: unknown}[] = [];
    let delivering = false;
    const clean = (text: string) => {
        let result = text;
        for (const secret of options.secrets()) if (secret.length >= 4) result = result.replaceAll(secret,"***");
        return result.slice(0,1000);
    };
    const idle = () => open === 0 && !queue.length && !delivering && !launching;
    const settle = () => { if (idle() && !resident && !stopped) events.idle(); };

    async function launch(delay = 0): Promise<ExtensionProcess> {
        if (delay) await new Promise<void>(done => { const timer = setTimeout(done,delay); timer.unref(); wake = () => { clearTimeout(timer); done(); }; });
        await options.verify();
        if (stopped) throw new ExtensionError("extension-stopped","Extension이 꺼졌습니다.");
        let ready = false;
        const process = extensionProcess({...options,settings,
            problem:message => events.problem("extension-error",clean(message)),
            contributions(list) { items = list; events.contributions(list); },
            printed(text) { output = (output + text).slice(-printedLimit); },
            exited(why) { if (ready) crashed(why.code,clean(why.message)); },
        });
        current = process;
        try { items = await process.started; }
        catch (error) {
            current = undefined;
            await process.exited;
            throw new ExtensionError((error as ExtensionError).code,clean((error as Error).message));
        }
        ready = true;
        for (const watch of watches) watch.off = process.watch(watch.trigger,watch.settings,watch.emit);
        return process;
    }
    const running = (delay = 0): Promise<ExtensionProcess> => launching ?? (current ? Promise.resolve(current)
        : launching = launch(delay).finally(() => { launching = undefined; }));
    function crashed(code: string, message: string) {
        current = undefined;
        if (stopped) return;
        const now = Date.now();
        crashes = [...crashes.filter(at => now - at < 600000),now];
        const delay = restartDelay(crashes,now,options.limits.restart);
        if (delay === undefined) return events.gaveUp(code,message + " 여러 번 반복되어 다시 시작하지 않습니다.");
        events.problem(code,message + " 다시 시작합니다 (" + crashes.length + "번째).");
        // A failing restart counts like another crash.
        if (resident || watches.size) running(delay).catch(error => { if (!stopped) crashed((error as ExtensionError).code,(error as Error).message); });
    }
    async function invoke({kind,id,method,args,signal,timeout = 30000,write}: Invocation) {
        const lost = (error: ExtensionError) => write ? new ExtensionError("unconfirmed","Extension의 응답을 받지 못했습니다. 실제 결과를 확인한 뒤 다시 시도하세요. " + error.message) : error;
        const own = new AbortController();
        const timer = setTimeout(() => own.abort(new ExtensionError("timeout",Math.round(timeout / 1000) + "초 안에 끝나지 않았습니다.")),timeout);
        const cancel = () => own.abort(new ExtensionError("cancelled","취소했습니다."));
        if (signal?.aborted) cancel(); else signal?.addEventListener("abort",cancel,{once:true});
        open++;
        let sent = false;
        try {
            own.signal.throwIfAborted();
            const process = await running();
            own.signal.throwIfAborted();
            sent = true;
            return await process.invoke(kind,id,method,args.map(portable),own.signal);
        } catch (error) {
            // An error the code itself answered is an outcome. Losing the process, or the wait for it, is not.
            const unknown = sent && !(error instanceof AnsweredError) && !["busy","extension-stopped"].includes((error as ExtensionError).code);
            const known = error instanceof ExtensionError ? new ExtensionError(error.code,clean(error.message)) : new ExtensionError("extension-error",clean((error as Error).message));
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
        for (let next; !stopped && (next = queue.shift());)
            await invoke({kind:"sessionListeners",id:next.listener,method:"handle",args:[next.event],timeout:eventTimeout}).catch((error: ExtensionError) => { if (!stopped) events.problem(error.code,error.message); });
        delivering = false;
        settle();
    }
    return {
        async start() {
            // Asked for by the user or by the server start, so earlier crashes no longer count.
            if (!current && !launching) crashes = [];
            wake?.();
            await running();
            return items;
        },
        invoke,
        deliver(listener,event) {
            if (stopped) return;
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
        configure(values) { settings = values; current?.configure(values); },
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
        output:() => { let text = output; for (const secret of options.secrets()) if (secret.length >= 4) text = text.replaceAll(secret,"***"); return text; },
    };
}
