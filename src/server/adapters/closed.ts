import { existsSync } from "node:fs";
import { z } from "zod";
import { jsonStore } from "./json-store.js";

const closed = z.record(z.uuid(),z.object({project:z.uuid(),at:z.number()}));
const restored = z.record(z.uuid(),z.object({project:z.uuid(),at:z.number(),/** The session that goes on with it. */ by:z.uuid().optional()}));
/** A session that just started may be missing in a list that was read before. */
const settled = 60000;

/** Sessions that the user closed. They stay in this file until the terminal owner forgets them. */
export function closedSessions() {
    const store = jsonStore<z.infer<typeof closed>>({file:"sessions/closed.json",version:1,schema:closed,initial:() => ({})});
    return {
        all:store.read,
        add(project: string, session: string, at: number) { store.update(list => { list[session] = {project,at}; }); },
        remove(session: string) { store.update(list => { delete list[session]; }); },
        /** `listed`: every session of the project, if that is known for certain. */
        of(project: string, listed?: Set<string>): Map<string,number> {
            const own = Object.entries(store.read()).filter(([,c]) => c.project === project), gone = own.filter(([id]) => listed && !listed.has(id));
            if (gone.length) store.update(list => { for (const [id] of gone) delete list[id]; });
            return new Map(own.filter(one => !gone.includes(one)).map(([id,{at}]) => [id,at]));
        },
    };
}
export type ClosedSessions = ReturnType<typeof closedSessions>;

/** Which sessions that ended with the computer were opened again. Each one gets a single attempt, noted before it is made. */
export function restoredSessions() {
    const store = jsonStore<z.infer<typeof restored>>({file:"sessions/restored.json",version:1,schema:restored,initial:() => ({})});
    return {
        /** No server of this version was here before. */
        fresh:() => !existsSync(store.path()),
        all:store.read,
        note(entries: {id: string; project: string}[], at: number) { store.update(list => { for (const {id,project} of entries) list[id] ??= {project,at}; }); },
        by(session: string, next: string) { store.update(list => { if (list[session]) list[session].by = next; }); },
        /** Drops what no list shows any more. */
        prune(project: string, listed: Set<string>, now: number) {
            const old = ([id,r]: [string,{project: string; at: number; by?: string}]) => r.project === project && now - r.at > settled && !listed.has(id) && !(r.by && listed.has(r.by));
            if (Object.entries(store.read()).some(old)) store.update(list => { for (const one of Object.entries(list)) if (old(one)) delete list[one[0]]; });
        },
        /** The session that goes on with each one, by the earlier session. */
        followed(project: string): Map<string,string> {
            return new Map(Object.entries(store.read()).flatMap(([id,r]) => r.project === project && r.by ? [[id,r.by] as const] : []));
        },
    };
}
export type RestoredSessions = ReturnType<typeof restoredSessions>;
