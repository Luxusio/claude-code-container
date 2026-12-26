import { z } from "zod";
import type { PastConversation } from "../../agent/adapters/past.js";
import { jsonStore } from "./json-store.js";

/** What CCC did about a conversation. `inTool`: its own CLI did it as well, and from then on only that CLI tells. */
const entry = z.object({archived:z.boolean(),at:z.number(),inTool:z.boolean()});
const content = z.record(z.string(),entry);
export type Noted = z.infer<typeof entry>;
type State = Pick<PastConversation,"at" | "archivedAt">;

/** Whether the lists show it as archived. A CLI without a command for this knows nothing of what the user did here. */
export function isArchived({at,archivedAt}: State, noted: Noted | undefined) {
    if (!noted || noted.inTool) return archivedAt !== undefined;
    // Whoever writes in it again wants to see it, as with the CLIs themselves.
    if (noted.archived) return archivedAt !== undefined || at <= noted.at;
    return archivedAt !== undefined && archivedAt > noted.at;
}
/** The conversations that were archived or brought back here. Neither their names nor what is in them. */
export function archivedTalks() {
    const store = jsonStore<z.infer<typeof content>>({file:"sessions/archived-talks.json",version:1,schema:content,initial:() => ({})});
    const key = (runtime: string, id: string) => runtime + " " + id;
    return {
        /** What it holds now, for one look at many conversations. */
        read() {
            const all = store.read();
            return (runtime: string, id: string): Noted | undefined => all[key(runtime,id)];
        },
        note(runtime: string, id: string, noted: Noted) { store.update(all => { all[key(runtime,id)] = noted; }); },
        drop(runtime: string, id: string) { if (store.read()[key(runtime,id)]) store.update(all => { delete all[key(runtime,id)]; }); },
    };
}
export type ArchivedTalks = ReturnType<typeof archivedTalks>;
