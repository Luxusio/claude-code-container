import { rmSync } from "node:fs";
import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Json } from "../domain/json.js";

/** An event that reached a rule while it was on, whether or not it started a run. */
export interface PastEvent { id: string; type: string; at: number; project?: string; /** Missing if it was too large to keep. */ data?: Json }
const most = 300, longest = 4096, together = 512 * 1024, oldest = 30 * 86400000;
const schema = z.array(z.strictObject({id:z.string(),type:z.string(),at:z.number(),project:z.uuid().optional(),data:z.json().optional()}));
const store = (rule: string) => jsonStore<PastEvent[]>({file:"automation-events/" + z.uuid().parse(rule) + ".json",version:1,schema,initial:() => [],crowded:true});

/** A short memory of each rule: for steps that count events, and for a trial of the rule. It has a limit in number, size and age, and the user can clear it. */
export const pastEvents = {
    read: (rule: string) => store(rule).read(),
    /** A trigger may offer the same event again, for example after a restart. The first time counts. */
    keep(rule: string, event: PastEvent) {
        if (store(rule).read().some(e => e.id === event.id)) return;
        const {data,...known} = event, text = JSON.stringify(data ?? null);
        store(rule).update(events => {
            if (events.some(e => e.id === event.id)) return;
            events.push({...known,...(data !== undefined && text.length <= longest ? {data} : {})});
            let size = 0;
            const kept = events.filter(e => e.at > event.at - oldest).slice(-most).reverse().filter(e => (size += JSON.stringify(e).length) <= together).reverse();
            events.splice(0,events.length,...kept);
        });
    },
    clear(rule: string) { rmSync(store(rule).path(),{force:true}); },
};
