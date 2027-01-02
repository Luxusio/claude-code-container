import { kindOf } from "../../src/failure/domain/index.js";
import { meansFiles } from "../app/pasted";

/** Problems the user has to know about. Input is never sent a second time. `unknown`: it is being checked. `undecided`: nobody can tell. */
export type InputProblem = "undelivered" | "unknown" | "undecided" | "too-large" | "offline" | "image";
export interface InputPorts {
    /** `bytes`: every character stands for one byte. */
    send(data: string, lease: number, sequence: number, bytes?: boolean): Promise<{duplicate?: boolean}>;
    /** Stores an image where the program can read it, and returns what to paste for it. */
    image(image: Blob): Promise<string>;
    /** Time for the program to take one image before the next one arrives. */
    settle(ms?: number): Promise<void>;
    /** `behind`: what was typed after it was dropped with it. */
    problem(kind: InputProblem, error?: unknown, behind?: boolean): void;
    /** Nothing is typed until the terminal was asked: about `doubt`, if there is one, and then who has the input right. */
    ask(): void;
}
/** The last request may or may not have arrived. `typed`: it has input of the user. `dropped`: something typed after it was not sent. */
export interface Doubt { sequence: number; lease: number; typed: boolean; dropped: boolean }
/** Pictures that the browser is still asked for. Undefined: it does not give them. */
type Awaited = Promise<Blob[] | undefined>;
/** `typed` is false for what the terminal sends by itself. The user never hears about its loss. */
interface Item { data: string | Blob | Awaited; typed: boolean; bytes?: boolean }
/** A person pastes whole logs, as into any terminal. What waits for a server that is away has an end all the same. */
const maxPending = 2 * 1024 * 1024, chunk = 4096, apart = 200;
/** Whoever types on faster than this has not looked at the screen. */
const look = 1000;

/** What the terminal of macOS sends for Option with an arrow, one word back or on. Its shells know no other form and would print the rest of it. */
const words = new Map([["\x1b[1;3D","\x1bb"],["\x1b[1;3C","\x1bf"]]);
export const byWord = (key: string) => words.get(key) ?? key;

/** Keeps typed text, pasted text and pasted images of one terminal in the order of the user. */
export function createInput(ports: InputPorts) {
    let items: Item[] = [];
    let lease: number | undefined, sequence = 0, running = false, clock = 0, since = 0;
    let doubt: Doubt | undefined;
    let ready = true;
    /** The last text was put together from several keys, and when it was delivered. */
    let together = false, burst = -apart;
    /** The owner of this terminal is of an earlier version and refuses bytes. It stays the owner as long as the terminal lives. */
    let refusesBytes = false;
    /** Something typed was dropped, and the user types on without having seen it. Behind the gap it would be another command. */
    let unseen = false, pressed = -look;
    /** When the user was last told of something that did not arrive. It can come long after the key. */
    let told = -look;
    /** The newest claim that this window knows of. */
    let newest = 0;

    function problem(...what: Parameters<InputPorts["problem"]>) {
        told = performance.now();
        // While it is being checked, nobody knows yet whether something is missing.
        if (what[0] !== "unknown") unseen = true;
        ports.problem(...what);
    }
    const typedWaits = () => items.some(item => item.typed);
    function next(): Item {
        if (typeof items[0].data !== "string") return items.shift()!;
        together = false;
        const {bytes} = items[0];
        let text = "", typed = false;
        while (typeof items[0]?.data === "string" && items[0].bytes === bytes && text.length < chunk) {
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
            items.unshift({data:text.slice(end),typed,bytes});
            text = text.slice(0,end);
        }
        return {data:text,typed,bytes};
    }
    function add(item: Item) {
        if (item.bytes && refusesBytes) return;
        items.push(item);
        void flush();
    }
    const fits = (text: string) => items.reduce((n,{data}) => n + (typeof data === "string" ? data.length : 0),text.length) <= maxPending;
    /** What was typed behind something that cannot be sent would mean something else without it. */
    function dropBehind() {
        const behind = typedWaits();
        unseen ||= behind;
        items = items.filter(item => !item.typed);
        return behind;
    }
    /** Nobody will answer about this request any more. */
    function giveUp(about: Doubt) {
        if (about.typed) problem("undecided");
        else if (about.dropped) problem("undelivered");
    }
    async function deliver(data: string, typed: boolean, bytes?: boolean) {
        const now = {lease:lease!,sequence:++sequence};
        try {
            if (!(await ports.send(data,now.lease,now.sequence,...(bytes ? [true] : []))).duplicate) return true;
            // An earlier request that looked lost arrived first and used this number.
            if (typed || typedWaits()) problem("undelivered");
        } catch (error) {
            const {code = "",uncertain} = error as {code?: string; uncertain?: boolean};
            // It was refused before it was counted. What was typed after such a report of the mouse does not depend on it.
            if (bytes && (code === "bad-request" || code === "page-other")) {
                refusesBytes = true;
                // A claim meanwhile counts from its own beginning.
                if (lease === now.lease) sequence = now.sequence - 1;
                items = items.filter(item => !item.bytes);
                return true;
            }
            const dropped = typedWaits(), concerned = typed || dropped;
            unseen ||= dropped;
            if (uncertain || kindOf(code) === "unsure") {
                doubt = {...now,typed,dropped};
                if (concerned) problem("unknown");
            } else if (concerned) {
                unseen = true;
                problem(code === "offline" ? "offline" : "undelivered",error);
            }
        }
        items = [];
        lease = undefined;
        ready = false; // nothing typed now may surprise the user later
        since = ++clock;
        ports.ask();
        return false;
    }
    async function flush() {
        if (running) return;
        running = true;
        try {
            while (lease !== undefined && items.length) {
                const early = items[0].data === "\r" ? burst + apart - performance.now() : 0;
                if (early > 0) {
                    burst = -apart;
                    await ports.settle(early);
                    continue;
                }
                const {data,typed,bytes} = next();
                if (typeof data === "string") {
                    if (!await deliver(data,typed,bytes)) break;
                    if (together) burst = performance.now();
                    continue;
                }
                if (data instanceof Promise) {
                    const images = await data;
                    if (!images) { if (dropBehind()) problem("undelivered"); }
                    else if (lease !== undefined) items.unshift(...images.map(image => ({data:image,typed})));
                    else if (images.length) problem("undelivered");
                    continue;
                }
                let text: string;
                try { text = await ports.image(data); }
                catch (error) { problem("image",error,dropBehind()); continue; }
                if (lease === undefined) {
                    problem("undelivered");
                    break;
                }
                if (!await deliver(text,typed)) break;
                await ports.settle();
            }
        } finally { running = false; }
        if (lease !== undefined && items.length) void flush();
    }
    /** `asked`: the user has pressed the button for it, so they know what is on the screen. */
    function claimed(current: number, asked = true) {
        // A read was faster and input may have been counted since, or a later claim is known.
        if (current <= newest) return;
        newest = current;
        since = ++clock;
        lease = current;
        sequence = 0;
        doubt = undefined;
        ready = true;
        if (asked) unseen = false;
        void flush();
    }
    return {
        /** Input of the user. */
        push(data: string | Blob | Awaited, bytes?: boolean) {
            const now = performance.now();
            // Ctrl+C and Ctrl+U take the line back, whatever is on it.
            if (now - Math.max(pressed,told) >= look || data === "\x03" || data === "\x15") unseen = false;
            pressed = now;
            if (!ready || unseen) {
                unseen = true;
                if (doubt) doubt.dropped = true;
                // The terminal may be there again. Then only the gap is the reason.
                return problem(ready ? "undelivered" : "offline");
            }
            if (typeof data === "string" && !fits(data)) return problem("too-large");
            add({data,typed:true,bytes});
        },
        /** What the terminal sends by itself. If it cannot be sent, it is dropped without a word. */
        report(data: string, bytes?: boolean) {
            if (ready && fits(data)) add({data,typed:false,bytes});
        },
        /** Call before a read, and pass the result to `accept`, so an answer from before a failure is not believed. */
        mark: () => clock,
        /** The server's view of the input right. */
        accept(mark: number, current: number, seen: number) {
            // A read cannot settle a doubt: the request may still arrive after it.
            if (mark < since || running || doubt || lease === current) return;
            ready = true;
            lease = current;
            newest = Math.max(newest,current);
            sequence = seen;
            void flush();
        },
        /** Another window took the input right, or the program ended. */
        revoke(mark: number) {
            if (mark < since) return;
            if (doubt) giveUp(doubt);
            else if (typedWaits()) problem("undelivered");
            unseen ||= typedWaits();
            lease = undefined;
            items = [];
            doubt = undefined;
            ready = false;
            since = ++clock;
        },
        claimed,
        doubt: () => doubt,
        /** What the terminal says about a doubt. With a lease it has begun a new claim, so the doubted request can no longer arrive.
         *  True: everything typed has arrived. */
        settle(about: Doubt, {lease:next,arrived}: {lease?: number; arrived?: boolean}) {
            if (doubt !== about) return false;
            doubt = undefined;
            if (next === undefined) {
                giveUp(about);
                return false;
            }
            const all = (arrived === true || !about.typed) && !about.dropped;
            if (!all) problem("undelivered");
            unseen ||= !all;
            claimed(next,false);
            return all;
        },
        lease: () => lease,
        busy: () => running || items.length > 0,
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
const automatic = /^\x1b(?:\[[IO]|\[<(?:35|39|43|47|51|55|59|63);\d+;\d+M|\[[?>]?[\d;]*c|\[0n|\[\??\d+;\d+\$y|\[[468];\d+;\d+t|\]\d[\d;]*;rgb:.*|P[01]\$r.*)$/s;
export const automaticAnswer = (data: string) => automatic.test(data);
/** The same of a mouse for a program that takes its place as bytes, as older ones do. */
// eslint-disable-next-line no-control-regex
export const movedMouse = (data: string) => /^\x1b\[M[CGKOSW[_]/.test(data);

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
