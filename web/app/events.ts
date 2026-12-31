import type { ServerEvent } from "./contract";
import type { Connection } from "./connection";

type Handler = (events: ServerEvent[], gap: boolean) => void;
const wanted = (types: string[], type: string) => types.some(t => t === type || t === "*" || (t.endsWith(".*") && type.startsWith(t.slice(0,-1))));

/** One long poll for the whole page, and none while nobody looks at it. */
export function createEvents(connection: Connection) {
    const handlers = new Set<{types: string[]; handle: Handler}>();
    let after: number | undefined, abort: AbortController | undefined;
    /** Something may have happened, or a panel may have asked in vain, since the last answer. */
    let missed = false, wake: (() => void) | undefined;

    function publish(events: ServerEvent[], gap: boolean) {
        for (const {types,handle} of [...handlers]) {
            const own = events.filter(e => wanted(types,e.type));
            // One failing panel must not hide the event from the others.
            if (gap || own.length) try { handle(own,gap); } catch (error) { console.error(error); }
        }
    }
    const pause = (ms?: number) => new Promise<void>(done => {
        const timer = ms === undefined ? undefined : setTimeout(done,ms);
        wake = () => { clearTimeout(timer); done(); };
    });
    async function run() {
        for (;;) {
            if (document.hidden || !connection.online()) { await pause(); continue; }
            const mine = abort = new AbortController();
            // A browser allows six requests per server at once. Windows in the background do not hold one.
            const waits = document.hasFocus();
            try {
                const first = after === undefined;
                // What was missed is told now, not after the next event.
                const from = {after:after ?? 0,...(waits && !first && !missed ? {wait:25000} : {})};
                const answer = await connection.request("eventList",from,mine.signal);
                if (mine.signal.aborted) continue;
                after = answer.sequence;
                const gap = missed || (answer.gap && !first);
                missed = false;
                if (first) { if (gap) publish([],true); }
                else if (gap || answer.events.length) publish(gap ? [] : answer.events,gap);
                if (!waits && !first) await pause(2000);
            } catch { if (!mine.signal.aborted) await pause(1000); }
        }
    }
    const interrupt = () => { abort?.abort(); wake?.(); };
    document.addEventListener("visibilitychange",interrupt);
    window.addEventListener("focus",() => wake?.());
    connection.onChange(({online,replaced}) => {
        if (replaced) after = undefined;
        if (replaced || !online) { missed = true; abort?.abort(); }
        // An answer that is still on its way would tell the panels to read before they can.
        if (online) wake?.();
    });
    return {
        start() {
            if (!connection.online()) missed = true;
            // The panels began to read when the server was found. What happened since then comes with the first answer.
            else after = connection.happened();
            void run();
        },
        on(types: string[], handle: Handler) {
            const entry = {types,handle};
            handlers.add(entry);
            return () => { handlers.delete(entry); };
        },
    };
}
export type Events = ReturnType<typeof createEvents>;
