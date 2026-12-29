import { isMainAgent } from "../../src/agent/domain/index.js";
import type { Origin } from "../../src/terminal/domain/index.js";
import type { Helper, Work } from "../sessions/parts/state";
import type { Notice } from "./answers";

export interface TreeSession {
    id: string;
    parent?: string;
    /** Missing for sessions of an earlier version. Those are listed, so an update hides nothing. */
    origin?: Origin;
    forkOf?: string;
    pinned?: boolean;
    state: string;
    source: "ccc" | "external";
    completed?: boolean;
    /** The user closed it. */
    closed?: number;
    mode?: string;
    exitCode?: number;
    agent?: {job?: boolean};
    activity?: {state: string};
    refs?: {runtime: string};
    subagents?: Helper[];
}
/** Without a session: work whose creator is no longer listed follows, one step deeper. */
export interface Row<S> { session: S | undefined; id: string; depth: number; work: Work }

/** The user ended the program in its own terminal, for example with `exit`. A shell passes on the result of its last command. */
const left = (s: TreeSession) => s.state === "exited" && s.mode === "pty" && s.origin === "user" && !s.agent?.job
    && (!s.exitCode || s.exitCode === 130 || s.refs?.runtime === "shell");
/** A task of an automation is over. Its run tells what came of it, so the list on the left does not fill up with them. */
const handed = (s: TreeSession) => s.origin === "automation" && s.state === "exited" && s.agent?.job === true;
/** Nothing more to do in it: closed or archived by the user, ended by them, or a task that is over. */
export const archived = (s: TreeSession) => s.completed === true || s.closed !== undefined || left(s) || handed(s) || (s.source === "external" && s.state === "exited");
/** The user archived it. It stands with everything archived in the settings, not on the left. */
export const put = (s: TreeSession | undefined) => s?.completed === true;
/** The program of one that the user has closed goes on for a moment, but it is over for them. */
const live = (s: TreeSession) => (s.state === "running" || s.state === "unknown") && s.closed === undefined;
/** Archiving a session says that the user does not want to be asked. */
export const waits = (s: TreeSession) => s.state === "running" && !archived(s) && s.activity?.state === "waiting";
/** Waiting sessions that no attention notice already covers. Main agents are shown on their own. */
export function unnoticedWaiting<S extends TreeSession>(notices: Pick<Notice,"session" | "attention">[], sessions: S[]): S[] {
    const covered = new Set(notices.flatMap(n => n.attention && n.session !== undefined ? [n.session] : []));
    return sessions.filter(s => !isMainAgent(s) && waits(s) && !covered.has(s.id));
}
const helpers = (s: TreeSession) => s.state === "running" ? s.subagents?.filter(a => a.state === "running").length ?? 0 : 0;

/** Sessions whose list of work the user opened or closed. */
export const workShown = new Map<string,boolean>();

/** Whoever waits for the user comes first, with everything it is nested in. Otherwise the order stays. */
const waitingFirst = <P extends {waits: boolean}>(parts: P[]) => [...parts.filter(p => p.waits),...parts.filter(p => !p.waits)];

/** Who started whom, and what of it stands in the list on the left. */
export function relations<S extends TreeSession>(sessions: S[]) {
    const known = new Map(sessions.map(s => [s.id,s])), children = new Map<string,S[]>();
    for (const s of known.values()) if (s.parent !== undefined && s.parent !== s.id) children.set(s.parent,[...children.get(s.parent) ?? [],s]);
    /** An extra shell of the user is in the terminal tool of its session. One that has sessions below it would hide them there. */
    const inTool = (s: S) => s.origin === "user" && s.refs?.runtime === "shell" && !archived(s) && !children.has(s.id)
        && s.parent !== undefined && s.parent !== s.id && known.has(s.parent);
    const listed = (s: S) => s.pinned === true || s.origin !== "agent" && !inTool(s);
    /** Everything below, each once, also if a damaged relation leads back. */
    function below(s: S): S[] {
        const found = new Set<S>([s]);
        for (const one of found) for (const child of children.get(one.id) ?? []) found.add(child);
        found.delete(s);
        return [...found];
    }
    /** Those it came from, the outermost first. */
    function above(s: S): S[] {
        const path = [s];
        for (;;) {
            const next = path[0].parent === undefined ? undefined : known.get(path[0].parent);
            if (!next || path.includes(next)) return path.slice(0,-1);
            path.unshift(next);
        }
    }
    function work(s: S): Work {
        const all = below(s).filter(c => !inTool(c));
        return {running:all.filter(live).length + helpers(s),waiting:all.filter(waits).length};
    }
    return {known,listed,below,above,work,
        /** What only its terminal tool shows. */
        shells:(id: string) => (children.get(id) ?? []).filter(c => inTool(c) && !listed(c) && live(c)),
        /** The cards of a session. */
        cards:(s: S) => waitingFirst((children.get(s.id) ?? []).filter(c => !inTool(c)).map(c => ({c,waits:waits(c) || work(c).waiting > 0}))).map(p => p.c),
        /** Whether other sessions belong to it, or its agent has helpers. */
        related:(s: S) => above(s).length > 0 || helpers(s) > 0 || below(s).some(c => !inTool(c)) || [...known.values()].some(o => o.forkOf === s.id || s.forkOf === o.id),
        busy:(s: S) => below(s).some(live),
        /** The row on the left that leads to a session. */
        row(id: string) {
            const s = known.get(id);
            if (!s || listed(s)) return id;
            const path = above(s);
            return ([...path].reverse().find(listed) ?? path[0] ?? s).id;
        }};
}

/** The list on the left: sessions of the user and of rules, with the user's forks below their original. What agents started
 *  is only counted, but every session that runs can be reached from some row. */
export function treeRows<S extends TreeSession>(sessions: S[]): {active: Row<S>[]; archived: Row<S>[]} {
    const {known,listed,below,above,work,busy} = relations(sessions.filter(s => !isMainAgent(s)));
    const all = [...known.values()], shown = all.filter(listed), forks = new Map<string | undefined,S[]>();
    for (const s of shown) {
        const original = s.forkOf === undefined || s.forkOf === s.id ? undefined : known.get(s.forkOf);
        const place = original && listed(original) ? original.id : undefined;
        forks.set(place,[...forks.get(place) ?? [],s]);
    }
    const result = {active:[] as Row<S>[],archived:[] as Row<S>[]}, seen = new Set<S>();
    function visit(session: S, depth: number): {rows: Row<S>[]; live: boolean; waits: boolean} {
        if (seen.has(session)) return {rows:[],live:false,waits:false};
        seen.add(session);
        const own = work(session), rows: Row<S>[] = [{session,id:session.id,depth,work:own}];
        const parts = waitingFirst((forks.get(session.id) ?? []).map(fork => visit(fork,depth + 1)));
        let stays = !archived(session) || busy(session);
        for (const part of parts) {
            // Ended branches below something that still works are listed with the archived ones.
            if (part.live) { rows.push(...part.rows); stays = true; } else result.archived.push(...part.rows);
        }
        return {rows,live:stays,waits:waits(session) || own.waiting > 0 || parts.some(p => p.waits)};
    }
    const roots = (forks.get(undefined) ?? []).map(s => visit(s,0));
    for (const s of shown) if (!seen.has(s)) roots.push(visit(s,0)); // a damaged relation must not hide a session
    const reached = new Set(shown.flatMap(s => [s,...below(s)])), lost = new Map<string,Row<S>[]>();
    for (const s of all) if (!reached.has(s)) {
        const top = above(s)[0] ?? s, row = {session:top,id:top.id,depth:1,work:work(top)};
        for (const one of [top,...below(top)]) reached.add(one);
        if (live(top) || busy(top)) lost.set(top.parent ?? "",[...lost.get(top.parent ?? "") ?? [],row]);
        else result.archived.push(row);
    }
    for (const [id,rows] of lost) {
        const sum = {running:0,waiting:0};
        for (const {session,work:own} of rows) {
            sum.running += own.running + Number(live(session!));
            sum.waiting += own.waiting + Number(waits(session!));
        }
        roots.push({rows:[{session:undefined,id,depth:0,work:sum},...rows],live:true,waits:sum.waiting > 0});
    }
    for (const {rows,live:stays} of waitingFirst(roots)) (stays ? result.active : result.archived).push(...rows);
    result.archived = result.archived.map(row => ({...row,depth:0}));
    return result;
}
