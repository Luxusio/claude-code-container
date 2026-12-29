import { statSync } from "node:fs";
import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Before } from "../domain/first-look.js";
import type { Json } from "../domain/json.js";
import type { Definition, Origin, Rule } from "../domain/rule.js";
import { comparisons, type Test } from "../domain/template.js";

const json: z.ZodType<Json> = z.json();
const object = z.record(z.string().max(200),json);
const comparison = z.strictObject({value:json,is:z.enum(comparisons),to:json.optional()});
/** Tests within tests, as deep as anybody can still read them. */
const nested = (depth: number): z.ZodType<Test> => {
    if (!depth) return comparison;
    const inner = z.array(nested(depth - 1)).min(1).max(20), forms = {all:z.strictObject({all:inner}),any:z.strictObject({any:inner}),not:z.strictObject({not:inner})};
    // Chosen by its name, so that a mistake is told where it is.
    return z.unknown().transform((value,context) => {
        const name = (["all","any","not"] as const).find(n => typeof value === "object" && value !== null && Object.hasOwn(value,n)), result = (name ? forms[name] : comparison).safeParse(value);
        if (result.success) return result.data as Test;
        for (const issue of result.error.issues) context.addIssue({...issue,code:"custom"} as never);
        return z.NEVER;
    // The function hides them from whoever describes the format, see the test `state-formats`.
    }).meta({forms:z.union([...Object.values(forms),comparison])});
};
const test = nested(4);
const step = z.strictObject({
    id:z.string().regex(/^[a-z][a-z0-9-]{0,39}$/,"단계 ID는 영문 소문자로 시작합니다."),type:z.string().min(1).max(200),title:z.string().max(200).optional(),
    input:object,when:z.array(test).max(20).optional(),group:z.strictObject({id:z.string().min(1).max(60),title:z.string().min(1).max(300)}).optional(),code:z.string().max(65536).optional(),grants:z.array(z.string().min(1).max(200)).max(50).optional(),
    output:z.record(z.string(),z.unknown()).optional(),
});
export const definition: z.ZodType<Definition> = z.strictObject({
    trigger:z.strictObject({type:z.string().min(1).max(200),settings:object}),when:z.array(test).max(20).optional(),
    steps:z.array(step).max(50),failed:z.array(step).max(20).optional(),
    settings:z.array(z.strictObject({name:z.string().regex(/^[a-z][A-Za-z0-9_]{0,39}$/),title:z.string().min(1).max(200),value:z.union([z.string().max(4000),z.number(),z.boolean()])})).max(50).optional(),
    profile:z.string().min(1).max(64).optional(),limit:z.int().min(1).max(20),notify:z.boolean().optional(),
});
export const name = z.string().trim().min(1).max(200);
export const origin: z.ZodType<Origin> = z.strictObject({plugin:z.string().min(1).max(64),automation:z.string().min(1).max(64),version:z.string().max(60)});
const rule: z.ZodType<Rule> = z.strictObject({
    id:z.uuid(),name,project:z.uuid().optional(),enabled:z.boolean(),revision:z.int(),draft:definition.optional(),active:z.int().optional(),
    versions:z.array(z.strictObject({version:z.int(),at:z.number(),definition})),reviewed:z.array(z.string()),since:z.number(),on:z.number().optional(),behind:z.strictObject({at:z.array(z.number()),told:z.number().optional()}).optional(),
    by:z.strictObject({session:z.uuid(),words:z.string().max(1000),at:z.number(),before:z.strictObject({active:z.int().optional(),enabled:z.boolean(),name,draft:definition.optional()}).optional(),wrote:z.literal(true).optional()}).optional(),
    stopped:z.string().max(1000).optional(),resting:z.literal(true).optional(),origin:origin.optional(),deleted:z.boolean().optional(),
});
/** Version 1 did not say whether a draft came from the agent. One that nobody can tell is the user's, so it is kept. */
const fromFirst = (content: unknown) => !Array.isArray(content) ? content : (content as Rule[]).map(r => {
    const before = r.by?.before;
    if (!before) return r;
    return {...r,by:{...r.by,...(before.active !== r.active ? {wrote:true} : r.draft ? {before:{...before,draft:r.draft}} : {})}};
});
/** Version 3 moved both times back for good when the clock was behind them. No rule is on before it has a version, so such a one is known by that. */
const fromThird = (content: unknown) => !Array.isArray(content) ? content : (content as Rule[]).map(r => {
    const first = r.versions?.[0]?.at;
    return r.enabled && r.on !== undefined && r.on < first ? {...r,since:Math.max(r.since,first),on:first} : r;
});
/** Version 4 kept one time only. */
const fromFourth = (content: unknown) => !Array.isArray(content) ? content : (content as (Omit<Rule,"behind"> & {behind?: {at: number; wrong?: true}})[]).map(({behind,...r}) =>
    behind ? {...r,behind:{at:behind.wrong ? [] : [behind.at]}} : r);
export function ruleStore() {
    const store = jsonStore<Rule[]>({file:"automation/rules.json",version:5,schema:z.array(rule),initial:() => [],migrate:(content,version) => version > 3 ? fromFourth(content) : fromThird(version < 2 ? fromFirst(content) : content)});
    let known: {stamp: string; rules: Rule[]} | undefined;
    return {
        /** Read for every event, so an unchanged file is not parsed again. Do not change what it returns. */
        read() {
            let stamp = "";
            try { const s = statSync(store.path(),{bigint:true}); stamp = [s.ino,s.mtimeNs,s.size,s.mode].join(":"); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            if (known?.stamp !== stamp) known = {stamp,rules:store.read()};
            return known.rules;
        },
        update:store.update,
    };
}
const ids = z.array(z.string());
/** What was there before CCC began to watch, by rule. */
export const beforeStore = () => jsonStore<Record<string,Before>>({file:"automation/before.json",version:1,schema:z.record(z.uuid(),z.strictObject({asked:ids,declined:ids,agreed:ids})),initial:() => ({})});
/** `chain`: rules that led to it. `parent`: the session that started it. */
export interface OpenSession { project: string; id: string; runtime: string; chain?: string[]; parent?: string; checkouts?: string[] }
/** Sessions that were open, to notice the ones that end while no server runs. */
export const sessionStore = () => jsonStore<OpenSession[]>({file:"automation/sessions.json",version:1,
    schema:z.array(z.strictObject({project:z.uuid(),id:z.uuid(),runtime:z.string(),chain:z.array(z.uuid()).optional(),parent:z.uuid().optional(),checkouts:z.array(z.uuid()).optional()})),initial:() => []});
