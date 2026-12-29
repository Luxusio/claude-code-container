import { existsSync } from "node:fs";
import { z } from "zod";
import { jsonStore } from "./json-store.js";

const closed = z.record(z.uuid(),z.object({project:z.uuid(),at:z.number()}));
const restored = z.record(z.uuid(),z.object({project:z.uuid(),at:z.number(),/** The session that goes on with it. */ by:z.uuid().optional(),
    /** A running server saw that it was lost, so the computer had not stopped by then. */ seen:z.boolean().optional()}));
/** A session that just started may be missing in a list that was read before. */
const settled = 60000;
/** So long a computer can take to stop after the first terminals are gone. */
const stopping = 5 * 60000;

/** Sessions that the user closed. They stay in this file until the terminal owner forgets them. */
export function closedSessions() {
    const store = jsonStore<z.infer<typeof closed>>({file:"sessions/closed.json",version:1,schema:closed,initial:() => ({})});
    return {
        all:store.look,
        add(project: string, session: string, at: number) { store.update(list => { list[session] = {project,at}; }); },
        remove(session: string) { store.update(list => { delete list[session]; }); },
        /** `listed`: every session of the project, if that is known for certain. */
        of(project: string, listed?: Set<string>): Map<string,number> {
            const own = Object.entries(store.look()).filter(([,c]) => c.project === project), gone = own.filter(([id]) => listed && !listed.has(id));
            if (gone.length) store.update(list => { for (const [id] of gone) delete list[id]; });
            return new Map(own.filter(one => !gone.includes(one)).map(([id,{at}]) => [id,at]));
        },
    };
}
export type ClosedSessions = ReturnType<typeof closedSessions>;

/** Sessions that the user archived while they ran. Their own CLI hears of it after their end, whichever server runs by then. */
export function laterArchives() {
    const store = jsonStore<z.infer<typeof closed>>({file:"sessions/archive-later.json",version:1,schema:closed,initial:() => ({})});
    return {
        all:store.look,
        add(project: string, session: string, at: number) { store.update(list => { list[session] = {project,at}; }); },
        remove(session: string) { if (store.look()[session]) store.update(list => { delete list[session]; }); },
    };
}
export type LaterArchives = ReturnType<typeof laterArchives>;

/** Which sessions that ended with the computer were opened again. Each one gets a single attempt, noted before it is made. */
export function restoredSessions() {
    const store = jsonStore<z.infer<typeof restored>>({file:"sessions/restored.json",version:1,schema:restored,initial:() => ({})});
    return {
        /** Which of them get no attempt (any more). One that a running server saw as lost still gets it after a restart of the computer:
         *  a server can outlive the terminals for a moment while the computer stops. */
        settled(booted: number): Set<string> {
            return new Set(Object.entries(store.look()).filter(([,r]) => !r.seen || r.at > booted).map(([id]) => id));
        },
        /** No server of this version was here before. */
        fresh:() => !existsSync(store.path()),
        all:store.look,
        note(entries: {id: string; project: string}[], at: number) { store.update(list => { for (const {id,project} of entries) if (!list[id] || list[id].seen) list[id] = {project,at}; }); },
        /** Another session went on with their conversation, so they do not come back by themselves.
         *  Before the first note the start of the server decides about all of them. */
        continued(entries: {id: string; project: string}[], at: number) { if (entries.length && existsSync(store.path())) this.note(entries,at); },
        /** Lost while this server runs: a fault. Opening these again by itself could repeat its cause. */
        lost(project: string, sessions: string[], at: number) {
            const known = store.look(), added = sessions.filter(id => !Object.hasOwn(known,id));
            if (added.length) store.update(list => { for (const id of added) list[id] ??= {project,at,seen:true}; });
        },
        /** This server still runs some minutes after such a loss, so the computer did not stop. A restart much later brings nothing back.
         *  What was lost before the computer started did end with it, and waits for its attempt if that could not be made yet. */
        stayed(at: number, booted: number) {
            const old = (r: {seen?: boolean; at: number}) => r.seen === true && r.at > booted && at - r.at > stopping;
            if (Object.values(store.look()).some(old)) store.update(list => { for (const r of Object.values(list)) if (old(r)) delete r.seen; });
        },
        /** Its attempt was not made. The next server makes it. */
        untried(session: string) { store.update(list => { if (list[session] && !list[session].by) delete list[session]; }); },
        by(session: string, next: string) { store.update(list => { if (list[session]) list[session].by = next; }); },
        /** The user goes on in another session, because this one ended before it had a conversation. */
        replaced(project: string, session: string, by: string, at: number) { store.update(list => { list[session] = {project,at,by}; }); },
        /** Drops what no list shows any more. */
        prune(project: string, listed: Set<string>, now: number) {
            const old = ([id,r]: [string,{project: string; at: number; by?: string}]) => r.project === project && now - r.at > settled && !listed.has(id) && !(r.by && listed.has(r.by));
            if (Object.entries(store.look()).some(old)) store.update(list => { for (const one of Object.entries(list)) if (old(one)) delete list[one[0]]; });
        },
        /** The session that goes on with each one, by the earlier session. */
        followed(project: string): Map<string,string> {
            return new Map(Object.entries(store.look()).flatMap(([id,r]) => r.project === project && r.by ? [[id,r.by] as const] : []));
        },
    };
}
export type RestoredSessions = ReturnType<typeof restoredSessions>;
