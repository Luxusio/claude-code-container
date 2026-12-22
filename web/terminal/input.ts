import { kindOf } from "../../src/failure/domain/index.js";

/** Problems the user has to know about. Input is never sent a second time. `unknown`: it is being checked. `undecided`: nobody can tell. */
export type InputProblem = "undelivered" | "unknown" | "undecided" | "too-large" | "offline" | "image";
export interface InputPorts {
    send(data: string, lease: number, sequence: number): Promise<{duplicate?: boolean}>;
    /** Stores an image where the program can read it, and returns what to paste for it. */
    image(image: Blob): Promise<string>;
    /** Time for the program to take one image before the next one arrives. */
    settle(): Promise<void>;
    problem(kind: InputProblem, error?: unknown): void;
    /** Nothing is typed until the terminal was asked: about `doubt`, if there is one, and then who has the input right. */
    ask(): void;
}
/** The last request may or may not have arrived. `dropped`: something typed after it was not sent. */
export interface Doubt { sequence: number; lease: number; dropped: boolean }
const maxPending = 131072, chunk = 4096;

/** Keeps typed text, pasted text and pasted images of one terminal in the order of the user. */
export function createInput(ports: InputPorts) {
    let items: (string | Blob)[] = [];
    let lease: number | undefined, sequence = 0, running = false, clock = 0, since = 0;
    let doubt: Doubt | undefined;
    let ready = true;
    /** The newest claim that this window knows of. */
    let newest = 0;

    function next(): string | Blob | undefined {
        const first = items[0];
        if (typeof first !== "string") return items.shift();
        let text = "";
        while (typeof items[0] === "string" && text.length < chunk) text += items.shift() as string;
        if (text.length > chunk) {
            // Never cut a character in half.
            const end = /[\uD800-\uDBFF]/.test(text.charAt(chunk - 1)) ? chunk - 1 : chunk;
            items.unshift(text.slice(end));
            text = text.slice(0,end);
        }
        return text;
    }
    async function deliver(data: string) {
        const now = {lease:lease!,sequence:++sequence};
        try {
            if (!(await ports.send(data,now.lease,now.sequence)).duplicate) return true;
            // An earlier request that looked lost arrived first and used this number.
            ports.problem("undelivered");
        } catch (error) {
            const {code = "",uncertain} = error as {code?: string; uncertain?: boolean};
            if (uncertain || kindOf(code) === "unsure") {
                doubt = {...now,dropped:items.length > 0};
                ports.problem("unknown");
            } else ports.problem(code === "offline" ? "offline" : "undelivered",error);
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
                const item = next()!;
                if (typeof item === "string") { if (!await deliver(item)) break; continue; }
                let text: string;
                try { text = await ports.image(item); }
                catch (error) { ports.problem("image",error); continue; }
                if (lease === undefined) {
                    ports.problem("undelivered");
                    break;
                }
                if (!await deliver(text)) break;
                await ports.settle();
            }
        } finally { running = false; }
        if (lease !== undefined && items.length) void flush();
    }
    function claimed(current: number) {
        // A read was faster and input may have been counted since, or a later claim is known.
        if (current <= newest) return;
        newest = current;
        since = ++clock;
        lease = current;
        sequence = 0;
        doubt = undefined;
        ready = true;
        void flush();
    }
    return {
        push(item: string | Blob) {
            if (!ready) {
                if (doubt) doubt.dropped = true;
                return ports.problem("offline");
            }
            const size = items.reduce((n,i) => n + (typeof i === "string" ? i.length : 0),0);
            if (typeof item === "string" && size + item.length > maxPending) return ports.problem("too-large");
            items.push(item);
            void flush();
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
            if (doubt) ports.problem("undecided"); // nobody will answer it any more
            else if (items.length) ports.problem("undelivered");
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
                ports.problem("undecided");
                return false;
            }
            const all = arrived === true && !about.dropped;
            if (!all) ports.problem("undelivered");
            claimed(next);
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

/** What a paste means. Office programs add a picture of the copied text, and the text is what the user wants then.
 *  A copied image file comes with its own name as text. */
export function pastedContent<T extends {name: string; type: string}>(text: string, files: T[]): {text: string} | {images: T[]} {
    const images = files.filter(f => f.type.startsWith("image/")), names = new Set(files.map(f => f.name));
    const lines = text.split(/[\r\n]+/).filter(line => line.trim());
    const onlyNames = lines.every(line => names.has(line.split("/").at(-1)!));
    return images.length && onlyNames ? {images} : {text};
}

/** What xterm sends by itself: answers to questions of the program and reports about the focus. Never a key.
 *  The answer about the cursor is missing here, because Shift+F3 looks the same. */
// eslint-disable-next-line no-control-regex
const automatic = /^\x1b(?:\[[IO]|\[[?>]?[\d;]*c|\[0n|\[\??\d+;\d+\$y|\[[468];\d+;\d+t|\]\d[\d;]*;rgb:.*|P[01]\$r.*)$/s;
export const automaticAnswer = (data: string) => automatic.test(data);

/** A path as terminals insert it for a dropped file. Programs that attach images recognise it. */
export const droppedPath = (path: string, bracketed: boolean) => {
    const text = path.replace(/[\s'"\\$`!&;()<>|*?[\]{}#~]/g,"\\$&") + " ";
    return bracketed ? "\x1b[200~" + text + "\x1b[201~" : text;
};
