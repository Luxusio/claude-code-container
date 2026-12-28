import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Json } from "../domain/json.js";
import { pick } from "../domain/template.js";
import { hash } from "./platform.js";

type Scalar = string | number | boolean;
/** An event that reached a rule while it was on, whether or not it started a run. */
export interface PastEvent { id: string; type: string; at: number; project?: string; /** Missing if it was too large to keep. */ data?: Json;
    /** Of a large event: its single values by their path, null for one that it does not have. `partial`: not all of them had room. */
    fields?: Record<string,Scalar | null>; partial?: true }
const most = 300, longest = 4096, together = 512 * 1024, oldest = 30 * 86400000;
/** A longer text is kept as its hash, which is enough to compare it. The same limit holds for the path that a step may name. */
const longestText = 200;
const brief = (value: Scalar) => { const text = String(value); return text.length > longestText ? "sha256:" + hash(text) : text; };
const schema = z.array(z.strictObject({id:z.string(),type:z.string(),at:z.number(),project:z.uuid().optional(),data:z.json().optional(),
    fields:z.record(z.string(),z.union([z.string(),z.number(),z.boolean(),z.null()])).optional(),partial:z.literal(true).optional()}));
const store = (rule: string) => jsonStore<PastEvent[]>({file:"automation-events/" + z.uuid().parse(rule) + ".json",version:2,schema,initial:() => [],crowded:true,migrate:content => content});

const single = (value: Json | undefined) => value === undefined || typeof value === "object" ? null : typeof value === "string" ? brief(value) : value;
/** What the rule compares comes first, then the values nearest to the top, and those in lists last. */
function fieldsOf(data: Json, compared: string[]): Pick<PastEvent,"fields" | "partial"> {
    const fields: Record<string,Scalar | null> = Object.fromEntries(compared.map(path => [path,single(pick(data,path.split(".")))])), named: [string,Json][] = [["",data]], listed: [string,Json][] = [];
    let size = 0, n = 0, l = 0;
    while (n < named.length || l < listed.length) {
        const [path,value] = n < named.length ? named[n++] : listed[l++];
        if (path.length > longestText || value === null) continue;
        if (typeof value === "object") {
            // A step cannot name a value whose own name has a point in it.
            for (const [key,inner] of Object.entries(value)) if (!key.includes(".")) (Array.isArray(value) ? listed : named).push([path ? path + "." + key : key,inner]);
            continue;
        }
        if (Object.hasOwn(fields,path)) continue;
        const kept = single(value);
        if ((size += JSON.stringify([path,kept]).length) > longest) return {fields,partial:true};
        fields[path] = kept;
    }
    return {fields};
}
/** Whether an event had this value. Undefined: that was not kept. */
export function had({data,fields,partial}: PastEvent, field: string, wanted: Scalar): boolean | undefined {
    // Version 1 kept nothing of a large event.
    if (data === undefined && !fields) return undefined;
    if (data === undefined && fields && !Object.hasOwn(fields,field)) return partial ? undefined : false;
    const found = data === undefined ? fields?.[field] : pick(data,field.split("."));
    return found !== undefined && found !== null && typeof found !== "object" && brief(found) === brief(wanted);
}

/** A short memory of each rule: for steps that count events, and for a trial of the rule. It has a limit in number, size and age, and the user can clear it. */
export const pastEvents = {
    read: (rule: string) => store(rule).read(),
    /** A trigger may offer the same event again, for example after a restart. The first time counts. `compared`: the values by which the rule counts. */
    keep(rule: string, event: PastEvent, compared: string[] = []) {
        if (store(rule).read().some(e => e.id === event.id)) return;
        const {data,...known} = event, text = JSON.stringify(data ?? null);
        const kept = data === undefined ? {} : text.length <= longest ? {data} : fieldsOf(data,compared);
        store(rule).update(events => {
            if (events.some(e => e.id === event.id)) return;
            events.push({...known,...kept});
            let size = 0;
            const left = events.filter(e => e.at > event.at - oldest).slice(-most).reverse().filter(e => (size += JSON.stringify(e).length) <= together).reverse();
            events.splice(0,events.length,...left);
        });
    },
    clear(rule: string) { store(rule).remove(); },
};
