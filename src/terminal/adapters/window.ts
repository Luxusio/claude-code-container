import { StringDecoder } from "node:string_decoder";
import type { Outcome, Window } from "../application/attached.js";
import { endFinder } from "../domain/program-end.js";

/** Whether this process has a terminal of its own, for everything it reads and writes. */
export const hasWindow = () => process.stdin.isTTY === true && process.stdout.isTTY === true && process.stderr.isTTY === true;

/** What a program switches on and can no longer switch off if somebody else ended it: a part of the screen that scrolls alone, other arrow keys,
 *  lines cut at the edge, mouse, focus, paste marks, key reports, a hidden cursor. The first one would move the cursor. */
const usual = "\x1b7\x1b[r\x1b8\x1b[?1l\x1b>\x1b[4l\x1b[?7h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[<u\x1b[>4;0m\x1b[?25h\x1b[0m";
/** Makes the terminal usable again. `second`: the second screen is on. */
export const restored = (second: boolean) => (second ? "\x1b[?1049l" : "") + usual;
/** The last word about the second screen, which only a program that uses the whole window has. */
const switches = /\x1b\[\?(?:1049|1047|47)([hl])/g;

export const windowSize = () => ({cols:Math.min(500,Math.max(2,process.stdout.columns || 80)),rows:Math.min(250,Math.max(2,process.stdout.rows || 24))});

interface Followed { type(data: string): void; resized(): void; leave(): void; outcome: Promise<Outcome> }
interface Endings {
    /** The window was closed. */
    closed(): Promise<void>;
    /** Somebody told this process to end. */
    told(): Promise<void>;
}
/** Gives the terminal of this process to a session until that ends, and leaves it as it was.
 *  `word`: see `endVariable`. The keyboard is given back as soon as the program has ended, so that the system keeps what is typed for the shell of the user. */
export async function inWindow(follow: (window: Window) => Followed, endings: (followed: Followed) => Endings, word: string): Promise<Outcome & {signal?: number}> {
    const {stdin,stdout} = process, decoder = new StringDecoder("utf8"), find = endFinder(word);
    let second = false, tail = "", gone = false, over = false, signal: number | undefined;
    const followed = follow({
        size:windowSize,
        write(raw) {
            const {text:output,ended} = find(raw);
            if (ended) {
                over = true;
                release();
            }
            tail = (tail + output).slice(-32768);
            for (const [,state] of tail.matchAll(switches)) second = state === "h";
            if (gone || stdout.write(output)) return Promise.resolve();
            return new Promise(done => {
                const go = () => { stdout.off("drain",go); stdout.off("error",go); done(); };
                stdout.once("drain",go).once("error",go);
            });
        },
        pause:milliseconds => new Promise(done => { setTimeout(done,milliseconds); }),
    });
    function release() {
        stdin.off("data",typed);
        try { stdin.setRawMode(false); } catch { /* The window is gone. */ }
        stdin.pause();
    }
    const typed = (chunk: Buffer) => followed.type(decoder.write(chunk)), resized = () => followed.resized();
    // Writing to a window that is gone fails, and that is no failure of the session.
    const failed = () => { gone = true; };
    const {closed,told} = endings(followed);
    const signals = ([["SIGHUP",1,closed],["SIGTERM",15,told],["SIGINT",2,told]] as const).map(([name,number,act]) => {
        const listener = () => {
            if (signal !== undefined) return;
            signal = number;
            gone ||= name === "SIGHUP";
            // Only CCC still works there, and stops the container. That goes on without this window.
            if (over) return followed.leave();
            void act().catch(() => undefined).finally(() => followed.leave());
        };
        process.on(name,listener);
        return () => { process.off(name,listener); };
    });
    stdout.on("error",failed).on("resize",resized);
    stdin.on("error",failed).on("data",typed);
    stdin.setRawMode(true);
    stdin.resume();
    try {
        const outcome = await followed.outcome;
        if (outcome.kind !== "ended" && !gone) stdout.write(restored(second));
        return {...outcome,...(signal === undefined ? {} : {signal})};
    } finally {
        signals.forEach(stop => stop());
        stdout.off("resize",resized);
        release();
    }
}
