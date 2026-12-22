import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { kinds, permissions, type State } from "../domain/index.js";
import { storedContributions } from "./protocol.js";

const text = z.string().min(1), value = z.union([z.string(),z.number(),z.boolean()]);
const manifest = z.object({id:text,name:text,description:z.string(),version:text,sdk:text,main:text,capabilities:z.array(z.enum(kinds)),
    permissions:z.array(z.enum(permissions)),queries:z.array(z.string())});
const source = z.discriminatedUnion("type",[z.object({type:z.literal("folder"),path:text}),z.object({type:z.literal("git"),url:text,ref:text.optional(),commit:text}),z.object({type:z.literal("file"),name:text})]);
export const stateStore = () => jsonStore<State>({file:"extensions/state.json",version:1,initial:() => ({extensions:[],holds:[],settings:{}}),schema:z.object({
    extensions:z.array(z.object({id:text,source,enabled:z.boolean(),follow:z.boolean(),active:text.optional(),waiting:text.optional(),wanted:text.optional(),declined:text.optional(),
        versions:z.array(z.object({revision:z.string().regex(/^[a-f0-9]{64}$/),manifest,at:z.number(),approved:z.boolean(),ran:z.boolean(),contributions:storedContributions,source:source.optional(),omitted:z.array(z.string()).optional(),
            doubtful:z.array(z.string()).optional()})),
        problem:z.object({code:text,message:z.string(),at:z.number(),revision:text.optional()}).optional()})),
    holds:z.array(z.object({holder:text,extension:text,revision:text})),
    settings:z.record(z.string(),z.record(z.string(),value)),
})});

/** Apart from the state, so that nothing that shows or exports the state can include a secret. */
export function secretStore() {
    const store = jsonStore<Record<string,Record<string,string>>>({file:"extensions/secrets.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.record(z.string(),z.string()))});
    return {
        read:(extension: string) => store.read()[extension] ?? {},
        update(extension: string, change: Record<string,string | null>) {
            store.update(all => {
                const own = all[extension] ??= {};
                for (const [key,secret] of Object.entries(change)) if (secret === null) delete own[key]; else own[key] = secret;
            });
        },
        remove(extension: string) { if (store.read()[extension]) store.update(all => { delete all[extension]; }); },
    };
}
