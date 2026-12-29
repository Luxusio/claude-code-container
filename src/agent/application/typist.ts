import type { ActivityEvent } from "../domain/activity.js";
import type { SaidOrder } from "./said.js";

/** What a CLI does, as it says itself. `begins`: it cannot take words yet, for example because it asks for a sign-in. */
export type Doing = "begins" | "rests" | "works" | "asks" | "failed";
/** `at`: when it said so, by its own clock, because older news can arrive later. */
export interface Told { doing: Doing; at: number; conversation?: string }
export interface TypistPorts {
    now(): number;
    pause(ms: number): Promise<void>;
    /** Its next order, like for a CLI with a link. `free`: whether something could be typed there now. */
    next(id: string, busy: boolean, signal: AbortSignal, free: () => Promise<boolean>): Promise<SaidOrder | {op: "none"}>;
    entered(id: string, ids: string[]): void;
    refused(id: string, ids: string[], isUnsure: boolean): void;
    /** Nothing was typed after all, so the words wait again. */
    back(id: string, ids: string[]): void;
    heard(id: string, event: ActivityEvent, byUser?: boolean): void;
    shows(id: string, conversation: string): void;
    /** What the CLI did when this server began, as far as it is known. */
    before(id: string): Doing | undefined;
    /** It was started with words that it has not begun with yet. */
    isStarting(id: string): boolean;
    /** The messages that wait for a CLI without the tools of CCC, as words for its prompt. */
    messages(id: string): {text: string; ids: string[]} | undefined;
    received(id: string, ids: string[]): void;
    /** What it said last, also while no server ran. */
    last(id: string): Told | undefined;
    /** Types as the user would, unless they have begun something there since then. Without a text it only looks. */
    type(id: string, text: string | undefined, since: number): Promise<boolean>;
    interrupt(id: string): Promise<void>;
    report(error: unknown): void;
}
interface One { told?: Told; doing: Doing; /** When its last turn began or its last question was answered, by the clock of this computer. What the user typed before that is no draft. */ since: number; opened: number; over: boolean; changed: Set<() => void>; own?: {asUser: boolean}; stopped: number }

/** How long a CLI may take to begin with what was typed, and how often its last words are looked at. */
const patience = 10_000, look = 3000;
/** A second key within a short time would end the program. */
const betweenStops = 5000;
const isBusy = (doing: Doing) => doing === "works" || doing === "asks";

/** Runs a CLI that has no way in but its terminal, and that says itself what it does. For everybody else it is like one with a link:
 *  it takes what the user writes in the page and the messages of others, and its turns begin and end. */
export function createTypist(ports: TypistPorts) {
    const all = new Map<string,One>();
    const change = (one: One, ms: number) => new Promise<void>(done => {
        const end = () => { one.changed.delete(end); done(); };
        one.changed.add(end);
        void ports.pause(ms).then(end);
    });
    function becomes(id: string, one: One, doing: Doing) {
        // A CLI that is started with words can rest for a moment before it begins with them.
        if (one.doing === "begins" && doing === "rests" && ports.isStarting(id) && ports.now() - one.opened < 3 * patience) return;
        const was = one.doing;
        if (was === doing) return;
        one.doing = doing;
        if (was === "asks") {
            one.since = one.told?.at ?? ports.now();
            // Told at once, because the next server does not know this time. An earlier version of the program that holds the terminals knows no drafts at all.
            void ports.type(id,undefined,one.since).catch(() => undefined);
        }
        if (isBusy(doing) && !isBusy(was)) {
            one.since = ports.now();
            ports.heard(id,"UserPromptSubmit",one.own?.asUser ?? true);
        }
        if (doing === "asks") ports.heard(id,"PermissionRequest");
        else if (doing === "works" && was === "asks") ports.heard(id,"PostToolUse");
        else if (doing === "failed") ports.heard(id,"StopFailure");
        // A turn that ends with a question was ended by the user.
        else if (!isBusy(doing) && isBusy(was)) ports.heard(id,was === "asks" || one.stopped >= one.since ? "Interrupt" : "Stop");
        for (const end of [...one.changed]) end();
    }
    function hear(id: string, told: Told) {
        const one = all.get(id);
        if (!one || one.told && told.at < one.told.at) return;
        const isNew = told.conversation !== undefined && told.conversation !== one.told?.conversation;
        one.told = {...told,conversation:told.conversation ?? one.told?.conversation};
        if (isNew) ports.shows(id,told.conversation!);
        becomes(id,one,told.doing);
    }
    async function type(id: string, one: One, {ids,text,asUser}: SaidOrder & {op: "prompt"}) {
        const more = asUser ? undefined : ports.messages(id), words = asUser ? text : more && text + "\n\n" + more.text;
        if (words === undefined) return;
        one.own = {asUser};
        try {
            let isTyped: boolean;
            try { isTyped = !isBusy(one.doing) && await ports.type(id,words,one.since); }
            catch (error) {
                // An earlier version of the program that holds the terminals does not know how. Then nothing was typed for certain.
                ports.refused(id,ids,(error as {code?: unknown}).code !== "bad-request");
                ports.report(error);
                return;
            }
            if (!isTyped) return void ports.back(id,ids);
            for (const until = ports.now() + patience; !isBusy(one.doing) && !one.over && ports.now() < until;) await change(one,until - ports.now());
            if (one.over) return;
            if (!isBusy(one.doing)) return void ports.refused(id,ids,true);
            ports.entered(id,ids);
            if (more) ports.received(id,more.ids);
        } finally { one.own = undefined; }
    }
    async function drive(id: string, one: One) {
        while (!one.over) {
            if (one.doing === "begins") { await change(one,look); continue; }
            const again = new AbortController(), busy = isBusy(one.doing), end = () => { if (isBusy(one.doing) !== busy || one.over) again.abort(); };
            one.changed.add(end);
            const order = await ports.next(id,busy,again.signal,() => ports.type(id,undefined,one.since)).finally(() => { one.changed.delete(end); });
            if (one.over) return;
            if (order.op === "prompt") await type(id,one,order);
            if (order.op === "stop" && isBusy(one.doing) && ports.now() - one.stopped > betweenStops) {
                one.stopped = ports.now();
                await ports.interrupt(id);
            }
        }
    }
    async function run(id: string, one: One) {
        while (!one.over) try { await drive(id,one); } catch (error) { ports.report(error); await change(one,look); }
    }
    /** Also what was said while nobody listened. */
    async function watch(id: string, one: One) {
        while (!one.over) {
            try { const told = ports.last(id); if (told) hear(id,told); } catch (error) { ports.report(error); }
            await ports.pause(look);
        }
    }
    return {
        begin(id: string) {
            if (all.has(id)) return;
            const one: One = {doing:ports.before(id) ?? "begins",since:0,opened:ports.now(),over:false,changed:new Set(),stopped:-Infinity};
            all.set(id,one);
            void watch(id,one);
            void run(id,one);
        },
        hear,
        end(id: string) {
            const one = all.get(id);
            if (!one) return;
            all.delete(id);
            one.over = true;
            for (const end of [...one.changed]) end();
        },
        close() { for (const id of [...all.keys()]) this.end(id); },
    };
}
export type Typist = ReturnType<typeof createTypist>;
