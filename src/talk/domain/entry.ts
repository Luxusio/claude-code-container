import { sameWords } from "./files.js";
import { wordsIn, type Proof } from "./wrapped.js";
/** One thing in the conversation of a session, as its CLI wrote it down. `id` stays the same while the entry changes. */
export type TalkEntry = {id: string; at: number} & (
    | {kind: "user"; text: string; files?: number}
    /** A message with tags that programs put into it. `wrapped.ts` tells what they hold. */
    | {kind: "wrapped"; raw: string; proof?: Proof; files?: number}
    | {kind: "answer"; text: string}
    /** Something the agent did. `about`: the file, command or question it was about. */
    | {kind: "step"; tool: string; about: string; state: "running" | "done" | "failed" | /** It was not allowed. */ "refused"}
    /** `summary`: the CLI shortened its own memory. `stopped`: the user ended the turn. `left`: steps before this place are left out. */
    | {kind: "note"; what: "summary" | "stopped" | "left"});

/** What one line of a file says. `ends`: the result of a step that began before. `gone`: other steps say what it did. */
export type Told = TalkEntry | {ends: string; failed: boolean; refused?: boolean; gone?: true} | typeof unknown;
/** A part of the conversation that this version of CCC does not understand. The user is told, and the terminal shows it. */
export const unknown = {unknown:true} as const;
/** Where a tool keeps a conversation, and what CCC can read of it. */
export interface KeptPlace { runtime: string; environment: string; profile: string }
/** `unanswered`: see `isUnanswered`. Only the words are in `entries`, but this counts what the agent did as well. */
export interface KeptTalk { entries: TalkEntry[]; more: boolean; unanswered: boolean }
export const longest = {text:32768,about:300} as const;
export function cut(text: string, length: number) {
    if (text.length <= length) return text;
    let end = Math.max(0,length - 1);
    if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
    return text.slice(0,end) + "…";
}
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
export const owesAnswer = (e: TalkEntry) => e.kind === "answer" || e.kind === "note" && e.what === "stopped" ? false : e.kind === "step" || saidIn(e) !== undefined ? true : undefined;
/** The conversation with the stops that its CLI did not write down. A session can show several, one after the other. `stops`: when, by the clock of the same computer. */
export function withStops(entries: readonly TalkEntry[], stops: readonly {at: number; conversation?: string}[], shown?: string) {
    const out = [...entries], isStop = (e: TalkEntry | undefined) => e?.kind === "note" && e.what === "stopped";
    for (const {at,conversation = shown} of stops) {
        if (conversation !== shown) continue;
        const next = out.findIndex(e => e.at > at), to = next < 0 ? out.length : next;
        // Nothing before it is known, or it stands there already.
        if (to > 0 && !isStop(out[to - 1]) && !isStop(out[to])) out.splice(to,0,{id:"stop:" + at,at,kind:"note",what:"stopped"});
    }
    return out;
}
/** Finds messages of the user by their text. Each entry stands for one message. `at`: when it was sent, by the clock of the same computer. */
export function finder(entries: readonly TalkEntry[]) {
    const there = entries.flatMap(e => { const text = saidIn(e); return text === undefined ? [] : [{at:e.at,text}]; });
    return (text: string, at: number) => {
        const i = there.findIndex(e => e.at >= at - 1000 && sameWords(e.text) === sameWords(cut(text.trim(),longest.text)));
        return i >= 0 && there.splice(i,1).length > 0;
    };
}
/** The conversation so far. It takes lines in the order of the file and forgets the oldest entries. What was said and what the agent did
 *  count apart, or a long piece of work would push out the words that it began with. */
export function talk(kept = 400) {
    interface Placed { place: number; entry: TalkEntry }
    const words = new Map<string,Placed>(), steps = new Map<string,Placed>();
    /** `left`: the place of the newest step that was forgotten. */
    let next = 0, left = -1, dropped = false, missed = 0;
    return {
        take(told: Told) {
            if ("unknown" in told) { missed++; return; }
            if ("ends" in told) {
                if (told.gone) return void steps.delete(told.ends);
                const step = steps.get(told.ends);
                if (step?.entry.kind !== "step") return;
                // Two lines can tell the end. What one of them knows of a failure stays.
                const {state} = step.entry;
                step.entry = {...step.entry,state:told.refused || state === "refused" ? "refused" : told.failed || state === "failed" ? "failed" : "done"};
                return;
            }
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
            if (isBetween && entries.length) {
                const i = all.findIndex(p => p.place > left), at = i < 0 ? entries.at(-1)!.at : entries[i].at;
                entries.splice(i < 0 ? entries.length : i,0,{id:"left",at,kind:"note",what:"left"});
            }
            return {entries,more:dropped || left >= 0 && !isBetween,missed};
        },
    };
}
