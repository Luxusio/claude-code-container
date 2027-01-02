import { sameWords } from "./files.js";
import { wordsIn, type Proof } from "./wrapped.js";
/** Why a CLI could not get an answer. `resumes`: the limit too, but the CLI goes on by itself when it resets, as long as its program runs. `model`: the chosen one is not there. */
export type Why = "limit" | "resumes" | "login" | "model" | "connection" | "other";
/** Nobody goes on with the work of a program that has ended. */
export const whyNow = (why: Why, runs: boolean): Why => why === "resumes" && !runs ? "limit" : why;
/** One thing in the conversation of a session, as its CLI wrote it down. `id` stays the same while the entry changes. */
export type TalkEntry = {id: string; at: number} & (
    | {kind: "user"; text: string; files?: number}
    /** A message with tags that programs put into it. `wrapped.ts` tells what they hold. */
    | {kind: "wrapped"; raw: string; proof?: Proof; files?: number}
    /** `failed`: words of the CLI itself, because it could not get an answer. */
    | {kind: "answer"; text: string; failed?: Why}
    /** Something the agent did. `about`: the file, command or question it was about. */
    | {kind: "step"; tool: string; about: string; state: "running" | "done" | "failed"}
    /** `summary`: the CLI shortened its own memory. `stopped`: the user ended the turn. `left`: steps before this place are left out. */
    | {kind: "note"; what: "summary" | "stopped" | "left"}
    /** The next words go on from an earlier place, after a step back in the CLI or because a second program has the conversation open too. The agent knows nothing
     *  of what stands between. `to`: what the user said last before that place. Missing: it is the beginning. */
    | {kind: "note"; what: "back"; to?: string}
    /** The turn ended without an answer, because the CLI could not get one. */
    | {kind: "failed"; why: Why});

/** What one line of a file says. `ends`: the result of a step that began before. `gone`: other steps say what it did.
 *  `unsaid`: ends with what the agent wrote last, which was for itself. */
export type Told = TalkEntry | {ends: string; failed: boolean; gone?: true} | {unsaid: string} | typeof unknown;
/** A part of the conversation that this version of CCC does not understand. The user is told, and the terminal shows it. */
export const unknown = {unknown:true} as const;
/** Where a tool keeps a conversation, and what CCC can read of it. */
export interface KeptPlace { runtime: string; environment: string; profile: string }
/** `unanswered`: see `isUnanswered`. Only the words are in `entries`, but this counts what the agent did as well. */
export interface KeptTalk { entries: TalkEntry[]; more: boolean; missed: number; unanswered: boolean }
export const longest = {text:32768,about:300} as const;
export const cut = (text: string, length: number) => text.length > length ? text.slice(0,length - 1) + "…" : text;
const isRecord = (value: unknown): value is Record<string,unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const record = (value: unknown) => isRecord(value) ? value : {};
export const list = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
export const word = (value: unknown) => typeof value === "string" ? value : "";

/** What the user said in this entry. Undefined: nothing in it is from them. */
export const saidIn = (e: TalkEntry) => e.kind === "user" ? e.text : e.kind === "wrapped" ? wordsIn(e.raw,e.proof) || undefined : undefined;
/** The agent was asked or did something last, and gave no answer after it. If its program ended there, its work was cut off. */
export function isUnanswered(entries: readonly TalkEntry[]) {
    for (let i = entries.length - 1; i >= 0; i--) { const owes = owesAnswer(entries[i]); if (owes !== undefined) return owes; }
    return false;
}
/** Whether an answer is still to come if this is the last entry. Undefined: this entry says nothing about it. */
export const owesAnswer = (e: TalkEntry) => e.kind === "answer" || e.kind === "failed" || e.kind === "note" && e.what === "stopped" ? false : e.kind === "step" || saidIn(e) !== undefined ? true : undefined;
/** Finds messages of the user by their text. Each entry stands for one message. `at`: when it was sent, by the clock of the same computer.
 *  `after`: the last entry that was known then. What stands behind it came later, also if the clock was set back meanwhile. */
export function finder(entries: readonly TalkEntry[]) {
    const there = entries.flatMap((e,place) => { const text = saidIn(e); return text === undefined ? [] : [{at:e.at,text,place}]; });
    return (text: string, at: number, after?: string) => {
        const known = after === undefined ? -1 : entries.findIndex(e => e.id === after);
        const i = there.findIndex(e => (e.at >= at - 1000 || known >= 0 && e.place > known) && sameWords(e.text) === sameWords(cut(text.trim(),longest.text)));
        return i >= 0 && there.splice(i,1).length > 0;
    };
}
/** The conversation so far. It takes lines in the order of the file and forgets the oldest entries. What was said and what the agent did
 *  count apart, or a long piece of work would push out the words that it began with. */
export function talk(kept = 400) {
    interface Placed { place: number; entry: TalkEntry }
    const words = new Map<string,Placed>(), steps = new Map<string,Placed>();
    /** `left`: the place of the newest step that was forgotten. */
    let next = 0, left = -1, dropped = false, missed = 0, resumes = false;
    return {
        take(told: Told) {
            if ("unknown" in told) { missed++; return; }
            if ("ends" in told) {
                if (told.gone) return void steps.delete(told.ends);
                const step = steps.get(told.ends);
                // A CLI can tell the same end twice, and only once that it failed.
                if (step?.entry.kind === "step") step.entry = {...step.entry,state:told.failed || step.entry.state === "failed" ? "failed" : "done"};
                return;
            }
            if ("unsaid" in told) {
                const [id,{entry} = {entry:undefined}] = [...words].at(-1) ?? [];
                if (id !== undefined && entry?.kind === "answer" && told.unsaid.endsWith(entry.text)) words.delete(id);
                return;
            }
            // Claude says once that it goes on by itself, and still does so if the user says more before the limit resets.
            if (told.kind === "failed") resumes = told.why === "resumes";
            else if (told.kind === "answer" && !told.failed) resumes = false;
            else if (told.kind === "answer" && told.failed === "limit" && resumes) told = {...told,failed:"resumes"};
            const same = told.kind === "step" ? steps : words;
            same.set(told.id,{place:same.get(told.id)?.place ?? next++,entry:told});
            if (same.size <= kept) return;
            const [id,{place}] = same.entries().next().value!;
            same.delete(id);
            if (same === steps) { left = place; return; }
            dropped = true;
            // Without the words before them these steps say nothing.
            for (const [step,s] of steps) if (s.place < place) steps.delete(step); else break;
        },
        /** `more`: something came before the first entry. `missed`: parts that were not understood. */
        read() {
            const all = [...words.values(),...steps.values()].sort((a,b) => a.place - b.place), entries = all.map(p => p.entry), isBetween = left > (words.values().next().value?.place ?? Infinity);
            if (isBetween) { const i = all.findIndex(p => p.place > left); entries.splice(i,0,{id:"left",at:entries[i].at,kind:"note",what:"left"}); }
            return {entries,more:dropped || left >= 0 && !isBetween,missed};
        },
    };
}
