import { z } from "zod";
import { jsonStore } from "./json-store.js";

const maximum = 256;
const store = jsonStore<{session: string; place: string; container: string}[]>({file:"sessions/containers.json",version:1,initial:() => [],
    schema:z.array(z.object({session:z.uuid(),place:z.string().min(1).max(200),container:z.string().min(1).max(200)}))});

/** The containers of CLIs that keep their conversations only there. The list has the newest session of each place last. */
export const sessionContainers = {
    /** `place`: what decides which container a session gets. */
    remember(session: string, place: string, container: string) {
        store.update(all => {
            all.push({session,place,container});
            all.splice(0,all.length - maximum);
        });
    },
    /** Sessions whose container was replaced, as far as a later session or attempt has shown. */
    replaced(): Set<string> {
        const all = store.read(), current = new Map(all.map(s => [s.place,s.container]));
        return new Set(all.filter(s => s.container !== current.get(s.place)).map(s => s.session));
    },
    /** Undefined if nobody recorded it. */
    of: (session: string) => store.read().find(s => s.session === session)?.container,
};
