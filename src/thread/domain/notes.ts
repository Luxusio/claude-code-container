import { meaningOf, type Standing } from "../../board/domain/index.js";

/** Work that the main session gave to a thread. */
export interface Work {
    /** The session that has it now. */
    session: string;
    at: number;
    /** The message that carried it, if it was one. */
    order?: string;
    /** What the thread said about its tasks before it got this. That is no answer to it. */
    before?: string;
    /** What the main session heard of it last. Only what its CLI took counts. */
    told?: string;
    /** On its way to this main session. */
    news?: {id: string; to: string; meaning: string};
    /** Another session goes on with it since then. Nobody has told that one to do anything. */
    moved?: number;
    /** CCC ended its idle program to make room. That is no news. */
    rested?: true;
    /** From version 1, which never forgot work. Only what is still open as a thread counts. */
    old?: true;
}
/** What cannot be computed about a thread. Known by its conversation, or by its session until its CLI has told which one that is. */
export interface Note {
    key: string;
    /** The main session started it. */
    byMain?: true;
    /** Its name in CCC. Its sessions are forgotten after a while, and its tool knows only the first words. */
    title?: string;
    /** The session in which it began. The main session knows it by that one, for as long as it likes. */
    began?: string;
    /** The request that started it. */
    request?: string;
    work?: Work;
    /** The user or the main session says that it is finished, or that it is not. */
    done?: {is: boolean; at: number};
}
interface Notes { notes: Note[] }
/** `reached`: the state of the message, undefined if nobody knows it any more. */
export type Reach = "queued" | "received" | "processed" | "failed" | "undeliverable" | "unconfirmed" | undefined;

/** The one place that changes notes. Everything here runs on the state inside one update of its file. */

/** `keys`: the conversation first, then its sessions. */
export const noteOf = ({notes}: Notes, keys: readonly string[]) => notes.find(n => keys.includes(n.key)) ?? notes.find(n => n.work !== undefined && keys.includes(n.work.session));
/** Only what stands under one of these names. The work of a session stays with its conversation when the CLI goes on with another one there. */
export const ownNote = ({notes}: Notes, keys: readonly string[]) => notes.find(n => keys.includes(n.key));
/** The conversation outlives its sessions, so what was noted for one of these belongs to it. */
export function note(state: Notes, keys: readonly string[]): Note {
    const known = noteOf(state,keys);
    if (!known) { const made: Note = {key:keys[0]}; state.notes.push(made); return made; }
    for (const other of state.notes.filter(n => n !== known && keys.includes(n.key))) {
        for (const [name,value] of Object.entries(other)) if (known[name as keyof Note] === undefined) Object.assign(known,{[name]:value});
        state.notes.splice(state.notes.indexOf(other),1);
    }
    known.key = keys[0];
    return known;
}
export function give(state: Notes, keys: readonly string[], work: Work, {byMain,request,began}: Pick<Note,"byMain" | "request" | "began"> = {}) {
    const own = note(state,keys);
    own.work = work;
    delete own.done;
    if (byMain) own.byMain = byMain;
    if (began !== undefined) own.began = began;
    if (request !== undefined) own.request = request;
}
/** What only its session tells, for the time after CCC has forgotten that one. */
export function keep(state: Notes, keys: readonly string[], {title,done}: {title: string; done?: Note["done"]}) {
    const own = ownNote(state,keys);
    if (!own) return;
    own.title = title;
    if (done) own.done = done;
}
/** It never got there: what was before counts again. */
export function takeBack(state: Notes, keys: readonly string[], order: string, earlier: Pick<Note,"work" | "done">) {
    const own = noteOf(state,keys);
    if (own?.work?.order !== order) return;
    if (earlier.work) own.work = earlier.work; else delete own.work;
    if (earlier.done) own.done = earlier.done;
}
export const mark = (state: Notes, keys: readonly string[], done: NonNullable<Note["done"]>) => { note(state,keys).done = done; };

export interface Place { keys: string[]; session: string }
/** Whether the session that has the work gave way to this one. What the main session knows the end of stays where it was. */
const isPassed = (work: Work | undefined, {keys,session}: Place, listed: ReadonlySet<string>) =>
    work !== undefined && work.session !== session && !isOver(work) && (keys.includes(work.session) || !listed.has(work.session));
/** Whether the note stands under an old name, or its work in a session that another one took the place of. `listed`: every session there is. */
export function isBehind(state: Notes, place: Place, listed: ReadonlySet<string>) {
    const {keys} = place, own = noteOf(state,keys);
    return own !== undefined && (isPassed(own.work,place,listed) || keys.includes(own.key) && (own.key !== keys[0] || state.notes.some(n => n !== own && keys.includes(n.key))));
}
export function catchUp(state: Notes, place: Place, listed: ReadonlySet<string>, now: number) {
    // A new session may not know yet which conversation it shows. The note stays under that one.
    const own = noteOf(state,place.keys), {work} = own && !place.keys.includes(own.key) ? own : note(state,place.keys);
    if (!work || !isPassed(work,place,listed)) return;
    Object.assign(work,{session:place.session,moved:now});
    delete work.rested;
}

const workOf = (state: Notes, session: string) => state.notes.find(n => n.work?.session === session)?.work;
export function sent(state: Notes, session: string, news: NonNullable<Work["news"]>) { const work = workOf(state,session); if (work) work.news = news; }
/** Only what the main session took is told. What was lost on the way is told again. */
export function settle(state: Notes, main: string, reached: (message: string) => Reach) {
    for (const {work} of state.notes) if (work?.news) {
        const {id,to,meaning} = work.news, how = reached(id);
        if (how === "queued") continue;
        delete work.news;
        // An old message that was taken is forgotten some day, one to a session that is gone never arrived.
        if (how === "received" || how === "processed" || how === "failed" || how === undefined && to === main) work.told = meaning;
        // Its program is gone, so nothing but this can tell it.
        else if (work.rested) delete work.told;
    }
}
export function know(state: Notes, session: string, meaning: string) { const work = workOf(state,session); if (work) work.told = meaning; }
export function drop(state: Notes, session: string) { for (const n of state.notes) if (n.work?.session === session) delete n.work; }
/** Its idle program ended. What the main session has not heard of its work is still to be told. */
export function rest(state: Notes, session: string) { const work = workOf(state,session); if (work && (work.news || !isOver(work))) work.rested = true; else drop(state,session); }
/** Version 1 kept all work for ever and did not say which of it is over. The schema checks the rest. */
export function fromFirst(content: unknown) {
    const {notes} = (content ?? {}) as Partial<Notes>;
    if (Array.isArray(notes)) for (const n of notes) if (n?.work) n.work.old = true;
    return content;
}
/** Decides about work of version 1 once, by the sessions that are threads now. */
export function dropGone(state: Notes, threads: ReadonlySet<string>) {
    for (const n of state.notes) if (n.work?.old) { if (threads.has(n.work.session)) delete n.work.old; else delete n.work; }
}

/** What the main session heard was an end: a report, or that the thread was seen to stop. */
const ends = (meaning = "") => /^(?:done|ended|quiet|closed|gone)\|/.test(meaning);
export const isOver = ({told}: Work) => ends(told);
/** The end of the work is told, or on its way. */
export const owesNothing = (work: Work) => ends(work.news?.meaning ?? work.told);
export const stampOf = (standing: Standing) => (meaningOf(standing) + "|" + (standing.text ?? "")).slice(0,2000);
/** What the thread has said since it got this work. */
export function sinceThen(standing: Standing, work: Work, runs: boolean): Standing {
    if (work.before === undefined || standing.state !== "done" && standing.why !== "blocked" || stampOf(standing) !== work.before) return standing;
    const {why: _why,text: _text,evidence: _evidence,...rest} = standing;
    return {...rest,state:runs ? "doing" : "ended"};
}
