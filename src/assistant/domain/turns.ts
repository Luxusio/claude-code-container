import { automaticTurns } from "./conversation.js";

/** What the main agent may do by itself, what it works on, and what came to nothing. Changed only by `nextTurns`. */
export interface Turns {
    /** Automatic turns that are left. */
    turns: number;
    /** Nothing goes on by itself until the user writes again. */
    stopped?: boolean;
    /** The entries that the present turn began with. Still here without a CLI: its answer never came. */
    turn?: string[];
    /** Entries that got no answer. "다시 시도" gives them to the CLI again. */
    lost?: string[];
    /** The note in the conversation that the user can still act on. */
    notice?: string;
}
export type TurnEvent =
    /** The user wrote, answered or let it go on. */
    | {type: "said"}
    | {type: "given"; ids: string[]; asUser: boolean}
    | {type: "answered"}
    /** The turn ended because the user wanted that. `answer`: something was said before. */
    | {type: "aborted"; answer: boolean}
    /** No answer comes. `lost`: what has to be given again for one. `stop`: the same would happen again with the next report. */
    | {type: "failed"; lost: string[]; stop: boolean; notice: string}
    /** The CLI never got to it, and it waits again by itself. */
    | {type: "returned"}
    /** The CLI did not start. Everything waits. */
    | {type: "unopened"; notice: string}
    | {type: "opened"}
    | {type: "exhausted"; notice: string}
    | {type: "halted"; notice: string};

const joined = (a: string[] = [], b: string[] = []) => [...new Set([...a,...b])];
/** The only place that changes it. Whether something may be given to the CLI is asked before. */
export function nextTurns({turns,stopped,turn,lost,notice}: Turns, event: TurnEvent): Turns {
    const after = (next: Partial<Turns>): Turns => {
        const all = {turns,stopped,turn,lost,notice,...next};
        return {turns:all.turns,...(all.stopped ? {stopped:true} : {}),...(all.turn?.length ? {turn:all.turn} : {}),...(all.lost?.length ? {lost:all.lost} : {}),...(all.notice === undefined ? {} : {notice:all.notice})};
    };
    switch (event.type) {
        case "said": return after({turns:automaticTurns,stopped:false,lost:[],notice:undefined});
        case "given": return after({turn:event.ids,...(event.asUser ? {} : {turns:Math.max(0,turns - 1)})});
        case "answered": case "returned": return after({turn:[]});
        // The user stopped it before it said anything, so going on begins with the same again.
        case "aborted": return after({turn:[],...(stopped && !event.answer ? {lost:joined(lost,turn)} : {})});
        case "failed": return after({turn:[],lost:joined(lost,event.lost),notice:event.notice,...(event.stop ? {stopped:true} : {})});
        case "unopened": return after({notice:event.notice});
        case "opened": return stopped || lost?.length || turns <= 0 ? after({}) : after({notice:undefined});
        case "exhausted": return after({notice:event.notice});
        case "halted": return after({stopped:true,notice:event.notice});
    }
}
