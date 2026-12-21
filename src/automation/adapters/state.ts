import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { jsonStore, persistentDirectory } from "../../server/adapters/json-store.js";
import type { Json } from "../domain/json.js";
import type { Definition, Rule } from "../domain/rule.js";
import { comparisons } from "../domain/template.js";

const json: z.ZodType<Json> = z.json();
const object = z.record(z.string().max(200),json);
const test = z.strictObject({value:json,is:z.enum(comparisons),to:json.optional()});
const step = z.strictObject({
    id:z.string().regex(/^[a-z][a-z0-9-]{0,39}$/,"단계 ID는 영문 소문자로 시작합니다."),type:z.string().min(1).max(200),title:z.string().max(200).optional(),
    input:object,when:z.array(test).max(20).optional(),code:z.string().max(65536).optional(),grants:z.array(z.string().min(1).max(200)).max(50).optional(),
    output:z.record(z.string(),z.unknown()).optional(),
});
export const definition: z.ZodType<Definition> = z.strictObject({
    trigger:z.strictObject({type:z.string().min(1).max(200),settings:object}),when:z.array(test).max(20).optional(),
    steps:z.array(step).max(50),limit:z.int().min(1).max(20),notify:z.boolean().optional(),
});
export const name = z.string().trim().min(1).max(200);
const rule: z.ZodType<Rule> = z.strictObject({
    id:z.uuid(),name,project:z.uuid().optional(),enabled:z.boolean(),revision:z.int(),draft:definition.optional(),active:z.int().optional(),
    versions:z.array(z.strictObject({version:z.int(),at:z.number(),definition})),reviewed:z.array(z.string()),since:z.number(),deleted:z.boolean().optional(),
});
export function ruleStore() {
    const file = "automation/rules.json", store = jsonStore<Rule[]>({file,version:1,schema:z.array(rule),initial:() => []});
    let known: {stamp: string; rules: Rule[]} | undefined;
    return {
        /** Read for every event, so an unchanged file is not parsed again. Do not change what it returns. */
        read() {
            let stamp = "";
            try { const s = statSync(join(persistentDirectory(),file),{bigint:true}); stamp = [s.ino,s.mtimeNs,s.size,s.mode].join(":"); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            if (known?.stamp !== stamp) known = {stamp,rules:store.read()};
            return known.rules;
        },
        update:store.update,
    };
}
/** `chain`: rules that led to it. `parent`: the session that started it. */
export interface OpenSession { project: string; id: string; runtime: string; chain?: string[]; parent?: string; checkouts?: string[] }
/** Sessions that were open, to notice the ones that end while no server runs. */
export const sessionStore = () => jsonStore<OpenSession[]>({file:"automation/sessions.json",version:1,
    schema:z.array(z.strictObject({project:z.uuid(),id:z.uuid(),runtime:z.string(),chain:z.array(z.uuid()).optional(),parent:z.uuid().optional(),checkouts:z.array(z.uuid()).optional()})),initial:() => []});
