import { kindOf } from "../../src/failure/domain/index.js";
import { meansFiles } from "../app/pasted";

/** Problems the user has to know about. Input is never sent a second time. `unknown`: it is being checked. `undecided`: nobody can tell. */
export type InputProblem = "undelivered" | "unknown" | "undecided" | "too-large" | "offline" | "image";
export interface InputPorts {
    send(data: string, lease: number, sequence: number): Promise<{duplicate?: boolean}>;
    /** Stores an image where the program can read it, and returns what to paste for it. */
    image(image: Blob): Promise<string>;
    /** Time for the program to take one image before the next one arrives. */
    settle(ms?: number): Promise<void>;
    problem(kind: InputProblem, error?: unknown): void;
    /** Nothing is typed until the terminal was asked: about `doubt`, if there is one, and then who has the input right. */
    ask(): void;
}
/** The last request may or may not have arrived. `typed`: it has input of the user. `dropped`: something typed after it was not sent. */
export interface Doubt { sequence: number; lease: number; typed: boolean; dropped: boolean }
/** `typed` is false for what the terminal sends by itself. The user never hears about its loss. */
interface Item { data: string | Blob; typed: boolean }
/** A person pastes whole logs, as into any terminal. What waits for a server that is away has an end all the same. */
const maxPending = 2 * 1024 * 1024, chunk = 4096, apart = 200;

/** Keeps typed text, pasted text and pasted images of one terminal in the order of the user. */
export function createInput(ports: InputPorts) {
    let items: Item[] = [];
    let lease: number | undefined, sequence = 0, running = false, disposed = false, clock = 0, since = 0;
    let doubt: Doubt | undefined;
    let ready = true, offline = false;
    /** The last text was put together from several keys, and when it was delivered. */
    let together = false, burst = -apart;
    /** The newest claim that this window knows of. */
    let newest = 0;

    const typedWaits = () => items.some(item => item.typed);
    function next(): Item {
        if (typeof items[0].data !== "string") return items.shift()!;
        together = false;
        let text = "", typed = false;
        while (typeof items[0]?.data === "string" && text.length < chunk) {
            // Programs take keys that arrive together for a paste, and an Enter among them for a new line of it.
            if (text === "\r" || text && items[0].data === "\r") break;
            const item = items.shift()!;
            if (text) together = true;
            text += item.data as string;
            typed ||= item.typed;
        }
        if (text.length > chunk) {
            // Never cut a character in half.
            const end = /[\uD800-\uDBFF]/.test(text.charAt(chunk - 1)) ? chunk - 1 : chunk;
            items.unshift({data:text.slice(end),typed});
            text = text.slice(0,end);
        }
        return {data:text,typed};
    }
    function add(item: Item) {
        items.push(item);
        void flush();
    }
    const fits = (text: string) => items.reduce((n,{data}) => n + (typeof data === "string" ? data.length : 0),text.length) <= maxPending;
    /** Nobody will answer about this request any more. */
    function giveUp(about: Doubt) {
        if (about.typed) ports.problem("undecided");
        else if (about.dropped) ports.problem("undelivered");
    }
    async function deliver(data: string, typed: boolean) {
        if (disposed || lease === undefined) return false;
        const now = {lease,sequence:++sequence}, atSince = since;
        let isOffline = false;
        try {
            const answer = await ports.send(data,now.lease,now.sequence);
            if (disposed) return false;
            if (!answer.duplicate) return since === atSince;
            // An earlier request that looked lost arrived first and used this number.
            if (since !== atSince) {
                if (typed) ports.problem("undelivered");
                return false;
            }
            if (typed || typedWaits()) ports.problem("undelivered");
        } catch (error) {
            if (disposed) return false;
            const {code = "",uncertain} = error as {code?: string; uncertain?: boolean};
            const unsure = uncertain || kindOf(code) === "unsure";
            if (since !== atSince) {
                if (typed) ports.problem(unsure ? "undecided" : "undelivered",error);
                return false;
            }
            const dropped = typedWaits(), concerned = typed || dropped;
            if (unsure) {
                doubt = {...now,typed,dropped};
                if (concerned) ports.problem("unknown");
            } else {
                isOffline = code === "offline";
                if (concerned) ports.problem(isOffline ? "offline" : "undelivered",error);
            }
        }
        items = [];
        lease = undefined;
        ready = false; // nothing typed now may surprise the user later
        offline = isOffline;
        since = ++clock;
        ports.ask();
        return false;
    }
    async function flush() {
        if (running || disposed) return;
        running = true;
        try {
            while (!disposed && lease !== undefined && items.length) {
                const early = items[0].data === "\r" ? burst + apart - performance.now() : 0;
                if (early > 0) {
                    burst = -apart;
                    await ports.settle(early);
                    if (disposed || lease === undefined) break;
                    continue;
                }
                const {data,typed} = next();
                if (typeof data === "string") {
                    if (!await deliver(data,typed)) break;
                    if (together) burst = performance.now();
                    continue;
                }
                const atLease = lease, atSince = since;
                let text: string;
                try { text = await ports.image(data); }
                catch (error) {
                    if (disposed) break;
                    if (lease !== atLease || since !== atSince) {
                        if (typed) ports.problem("undelivered");
                        break;
                    }
                    ports.problem("image",error);
                    continue;
                }
                if (disposed) break;
                if (lease === undefined || lease !== atLease || since !== atSince) {
                    if (typed) ports.problem("undelivered");
                    break;
                }
                if (!await deliver(text,typed)) break;
                await ports.settle();
                if (disposed) break;
            }
        } finally { running = false; }
        if (!disposed && lease !== undefined && items.length) void flush();
    }
    function claimed(current: number) {
        // A read was faster and input may have been counted since, or a later claim is known.
        if (disposed || current <= newest) return;
        newest = current;
        since = ++clock;
        lease = current;
        sequence = 0;
        const lost = doubt;
        doubt = undefined;
        ready = true;
        offline = false;
        if (lost) giveUp(lost);
        void flush();
    }
    return {
        /** Input of the user. Returns true when accepted/queued, false when rejected. */
        push(data: string | Blob): boolean {
            if (disposed) return false;
            if (!ready) {
                if (doubt) { doubt.dropped = true; ports.problem("unknown"); return false; }
                ports.problem(offline ? "offline" : "undelivered");
                return false;
            }
            if (typeof data === "string" && !fits(data)) { ports.problem("too-large"); return false; }
            add({data,typed:true});
            return true;
        },
        /** What the terminal sends by itself. If it cannot be sent, it is dropped without a word. */
        report(data: string) {
            if (!disposed && ready && fits(data)) add({data,typed:false});
        },
        /** Call before a read, and pass the result to `accept`, so an answer from before a failure is not believed. */
        mark: () => clock,
        /** The server's view of the input right. */
        accept(mark: number, current: number, seen: number) {
            // A read cannot settle a doubt: the request may still arrive after it.
            if (disposed || mark < since || running || doubt || lease === current) return;
            ready = true;
            offline = false;
            lease = current;
            newest = Math.max(newest,current);
            sequence = seen;
            void flush();
        },
        /** Another window took the input right, or the program ended. */
        revoke(mark: number) {
            if (disposed || mark < since) return;
            if (doubt) giveUp(doubt);
            else if (typedWaits()) ports.problem("undelivered");
            lease = undefined;
            items = [];
            doubt = undefined;
            ready = false;
            offline = false;
            since = ++clock;
        },
        claimed,
        doubt: () => doubt,
        /** What the terminal says about a doubt. With a lease it has begun a new claim, so the doubted request can no longer arrive.
         *  True: everything typed has arrived. */
        settle(about: Doubt, {lease:next,arrived}: {lease?: number; arrived?: boolean}) {
            if (disposed || doubt !== about) return false;
            doubt = undefined;
            if (next === undefined) {
                giveUp(about);
                return false;
            }
            const all = (arrived === true || !about.typed) && !about.dropped;
            if (!all) ports.problem("undelivered");
            claimed(next);
            return all;
        },
        lease: () => lease,
        busy: () => running || items.length > 0,
        /** Allows early queuing again while still waiting for the first read answer. */
        awaiting() { if (!disposed && !doubt && lease === undefined) { ready = true; offline = false; } },
        dispose() {
            disposed = true;
            lease = undefined;
            items = [];
            doubt = undefined;
            ready = false;
            offline = false;
            since = ++clock;
        },
    };
}
export type Input = ReturnType<typeof createInput>;

/** Text from the clipboard may contain the end of a bracketed paste and then a command. A paste is text, never keys. */
// eslint-disable-next-line no-control-regex
export const pastedText = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,"");

export const isImage = (file: {type: string}) => file.type.startsWith("image/");

/** What a paste means. A terminal takes text and images. */
export function pastedContent<T extends {name: string; type: string}>(text: string, files: T[]): {text: string} | {images: T[]} {
    const images = files.filter(isImage);
    return images.length && meansFiles(text,files) ? {images} : {text};
}

/** What xterm sends by itself: answers to questions of the program and reports about the focus
 *  and about a mouse that moves without a pressed button. Never a key.
 *  The answer about the cursor is missing here, because Shift+F3 looks the same. The terminal knows when it was asked. */
// eslint-disable-next-line no-control-regex
const automatic = /^\x1b(?:\[[IO]|\[<(?:35|39|43|47|51|55|59|63);\d+;\d+M|\[[?>]?[\d;]*c|\[0n|\[\??\d+;\d+\$y|\[[468];\d+;\d+t|\[\?[\d;]*u|\]\d[\d;]*;rgb:.*|P(?:[01][$+]r|[>!]\|).*)$/s;
export const automaticAnswer = (data: string) => automatic.test(data);

/** Whether a line that nobody has handed over stands in the terminal. `digit`: only one digit, which most likely answered a menu. */
export type Line = boolean | "digit";
/** The line after this input. Enter hands it over, Ctrl+C and Ctrl+U drop it. Esc, arrows and the mouse write nothing. */
export function lineAfter(before: Line, data: string): Line {
    if (["\r","\x03","\x15"].includes(data.at(-1)!)) return false;
    if (data.startsWith("\x1b") && !data.startsWith("\x1b[200~") || data.length === 1 && data < " " || data === "\x7f") return before === true;
    return before || !/^\d$/.test(data) ? true : "digit";
}

/** A path as terminals insert it for a dropped file. Programs that attach images recognise it.
 *  On Windows a backslash separates folders, and a path cannot contain the quotes that hold it together. */
export const droppedPath = (path: string, bracketed: boolean) => {
    const text = (/^(?:[a-z]:|\\)\\/i.test(path) ? (/^[\w:\\.-]+$/.test(path) ? path : '"' + path + '"') : path.replace(/[\s'"\\$`!&;()<>|*?[\]{}#~]/g,"\\$&")) + " ";
    return bracketed ? "\x1b[200~" + text + "\x1b[201~" : text;
};
