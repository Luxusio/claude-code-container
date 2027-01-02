import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Look } from "../domain/index.js";

const asks = ["input","conflict","limit"];
/** What the list of sessions and the agents of a project say now. */
export async function lookAt({sessions,agents}: Pick<FeatureContext,"sessions" | "agents">, project: string): Promise<Look> {
    const list = (await sessions.list(project)).sessions, listed = new Map(list.map(s => [s.id,s]));
    const registry = agents?.().find(a => a.project === project)?.registry;
    /** The session that goes on with another one: opened again after a restart, or by the user who went on with its conversation. */
    const next = new Map([...list.flatMap(s => "goesOnIn" in s && s.goesOnIn ? [[s.id,s.goesOnIn] as const] : []),...list.flatMap(s => "restored" in s && s.restored ? [[s.restored,s.id] as const] : [])]);
    const open = new Map<string,string[]>();
    for (const n of registry?.notifications() ?? []) if (n.status === "new" && asks.includes(n.kind)) open.set(n.session,[...open.get(n.session) ?? [],n.id]);
    return {
        runs(id) {
            const state = listed.get(id)?.state;
            return state === "running" ? true : state === "unknown" ? undefined : false;
        },
        waits(id) {
            const s = listed.get(id);
            return s?.state === "running" && s.activity?.state === "waiting";
        },
        wrote:id => registry?.wrote(id),
        questions:id => open.get(id) ?? [],
        now(id) {
            const passed = new Set<string>();
            for (let at = id;; at = next.get(at)!) {
                if (!next.has(at) || passed.has(at)) return at;
                passed.add(at);
            }
        },
        parent:id => listed.get(id)?.parent,
    };
}
