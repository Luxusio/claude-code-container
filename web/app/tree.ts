export interface TreeSession { id: string; parent?: string; state: string; source: "ccc" | "external"; completed?: boolean }
export interface Row<S> { session: S | undefined; id: string; depth: number }

/** Archived by the user, or an external session that has ended and cannot be opened any more. */
export const archived = (s: TreeSession) => s.completed === true || (s.source === "external" && s.state === "exited");

/** Children below the session that created them, at any depth, every session exactly once.
 *  A creator that is gone keeps its place as a row without a session. */
export function treeRows<S extends TreeSession>(sessions: S[]): {active: Row<S>[]; archived: Row<S>[]} {
    const known = new Map(sessions.map(s => [s.id,s]));
    const children = new Map<string | undefined,string[]>();
    const place = (parent: string | undefined, id: string) => { const list = children.get(parent); if (list) list.push(id); else children.set(parent,[id]); };
    const gone = new Set<string>();
    for (const s of known.values()) {
        const parent = s.parent === s.id ? undefined : s.parent;
        if (parent !== undefined && !known.has(parent) && !gone.has(parent)) { gone.add(parent); place(undefined,parent); }
        place(parent,s.id);
    }
    const result = {active:[] as Row<S>[],archived:[] as Row<S>[]};
    const seen = new Set<string>();
    function visit(id: string, depth: number): {rows: Row<S>[]; live: boolean} {
        if (seen.has(id)) return {rows:[],live:false};
        seen.add(id);
        const session = known.get(id), below: Row<S>[] = [];
        let live = !!session && !archived(session);
        for (const child of children.get(id) ?? []) {
            const part = visit(child,depth + 1);
            // Ended branches below something that still works are listed with the archived ones.
            if (part.live) { below.push(...part.rows); live = true; } else result.archived.push(...part.rows);
        }
        return {rows:[{session,id,depth},...below],live};
    }
    const add = (id: string) => { const {rows,live} = visit(id,0); (live ? result.active : result.archived).push(...rows); };
    for (const id of children.get(undefined) ?? []) add(id);
    for (const id of known.keys()) if (!seen.has(id)) add(id); // a damaged relation must not hide a session
    result.archived = result.archived.filter(row => row.session).map(row => ({...row,depth:0}));
    return result;
}
