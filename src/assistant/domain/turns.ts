import { forUserOnly } from "../../board/domain/index.js";
import { automaticTurns, isOfUser, type Entry } from "./conversation.js";

/** What the main agent may do by itself, what it works on, and what came to nothing. Changed only by `nextTurns`. */
export interface Turns {
    /** Automatic turns that are left. */
    turns: number;
    /** Nothing goes on by itself until the user writes again. */
    stopped?: boolean;
    /** The entries that the present turn began with. Still here without a CLI: its answer never came. */
    turn?: string[];
    /** The entry that holds the answer to the present turn, once it is written. With it a crash in between is no failure. */
    answering?: string;
    /** Entries that got no answer. "다시 시도" gives them to the CLI again. */
    lost?: string[];
    /** The note in the conversation that the user can still act on. */
    notice?: string;
}
export type TurnEvent =
    /** The user wrote, answered or let it go on. `kept`: what they can still not send again in another way. */
    | {type: "said"; kept: string[]}
    | {type: "given"; ids: string[]; asUser: boolean}
    /** The answer is there and gets this ID. */
    | {type: "answering"; id: string}
    | {type: "answered"}
    /** The CLI began with these, also if they were thought to be over: another turn ended while they were on their way. */
    | {type: "entered"; ids: string[]}
    /** The turn ended because the user wanted that. `answer`: something was said before. */
    | {type: "aborted"; answer: boolean}
    /** No answer comes. `lost`: what has to be given again for one. `stop`: the same would happen again with the next report. `over`: only these leave the turn, not all of it. */
    | {type: "failed"; lost: string[]; stop: boolean; over?: string[]; notice: string}
    /** The CLI never got to it, and it waits again by itself. */
    | {type: "returned"}
    /** The CLI did not start. Everything waits. */
    | {type: "unopened"; notice: string}
    | {type: "opened"}
    | {type: "exhausted"; notice: string}
    | {type: "halted"; notice: string}
    /** A new server begins. What it read from an earlier version is stored now. */
    | {type: "begun"};

const joined = (a: string[] = [], b: string[] = []) => [...new Set([...a,...b])];
/** The only place that changes it. Whether something may be given to the CLI is asked before. */
export function nextTurns({turns,stopped,turn,answering,lost,notice}: Turns, event: TurnEvent): Turns {
    const after = (next: Partial<Turns>): Turns => {
        const all = {turns,stopped,turn,answering,lost,notice,...next};
        return {turns:all.turns,...(all.stopped ? {stopped:true} : {}),...(all.turn?.length ? {turn:all.turn,...(all.answering === undefined ? {} : {answering:all.answering})} : {}),...(all.lost?.length ? {lost:all.lost} : {}),...(all.notice === undefined ? {} : {notice:all.notice})};
    };
    switch (event.type) {
        case "said": return after({turns:automaticTurns,stopped:false,lost:event.kept,...(event.kept.length ? {} : {notice:undefined})});
        case "given": {
            const left = lost?.filter(id => !event.ids.includes(id)) ?? [];
            return after({turn:event.ids,answering:undefined,lost:left,...(event.asUser ? {} : {turns:Math.max(0,turns - 1)}),...(stopped || left.length || turns <= 0 ? {} : {notice:undefined})});
        }
        case "entered": {
            const left = lost?.filter(id => !event.ids.includes(id)) ?? [], isNew = event.ids.some(id => !turn?.includes(id));
            return after({turn:joined(turn,event.ids),lost:left,...(isNew ? {answering:undefined} : {}),...(stopped || left.length || turns <= 0 ? {} : {notice:undefined})});
        }
        case "answering": return after({answering:event.id});
        case "answered": case "returned": return after({turn:[]});
        // The user stopped it before it said anything, so going on begins with the same again.
        case "aborted": return after({turn:[],...(stopped && !event.answer ? {lost:joined(lost,turn)} : {})});
        case "failed": return after({turn:event.over ? turn?.filter(id => !event.over!.includes(id)) : [],lost:joined(lost,event.lost),notice:event.notice,...(event.stop ? {stopped:true} : {})});
        case "unopened": return after({notice:event.notice});
        case "opened": return stopped || lost?.length || turns <= 0 ? after({}) : after({notice:undefined});
        case "exhausted": return after({notice:event.notice});
        case "begun": return after({});
        case "halted": return after({stopped:true,notice:event.notice});
    }
}

/** Version 1 of the state did not say what got no answer. This reads it from the conversation, as version 1 did when the user pressed "다시 시도". */
export function turnsBefore(entries: Entry[], stopped: boolean): Pick<Turns,"turn" | "lost" | "notice"> {
    // Always with an empty list, which `nextTurns` never leaves. So the first event stores the new version.
    const open = entries.slice(entries.map(e => e.kind).lastIndexOf("answer") + 1);
    const at = open.map(e => e.kind === "system" && e.what !== "fresh").lastIndexOf(true), note = open[at];
    const had = (list: Entry[]) => list.filter(e => "reach" in e && e.reach !== undefined && e.reach !== "waiting" && (isOfUser(e) || e.kind === "report" && !(e.state === "attention" && forUserOnly.has(e.why))));
    if (note?.kind === "system" && (stopped || !open.slice(at).some(e => e.kind === "user")))
        return {notice:note.id,turn:[],lost:note.what === "turns" ? [] : had(open).map(e => e.id)};
    return {lost:[],turn:had(open.slice(at + 1)).filter(e => "reach" in e && e.reach !== "unsure").map(e => e.id)};
}
