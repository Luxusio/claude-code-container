import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { permissions, provided, settingTypes, viewPlaces, type State } from "../domain/index.js";
import { storedContributions } from "./protocol.js";

const text = z.string().min(1), value = z.union([z.string(),z.number(),z.boolean()]);
const texts = z.record(z.string(),z.string());
/** A later CCC can know more of them. Then only the plugin that uses one does not start, see `checkApi`, and all others go on. */
const named = <T extends string>(_known: readonly T[]) => text as unknown as z.ZodType<T>;
const manifest = z.object({name:text,title:text,version:z.string(),description:z.string(),author:text.optional(),permissions:z.array(named(permissions)),
    settings:z.array(z.object({key:text,title:text,type:named(settingTypes),choices:z.array(z.string()).optional(),default:value.optional(),description:text.optional(),address:z.boolean().optional(),env:text.optional(),required:z.boolean().optional()})),
    main:text.optional(),provides:z.array(named(provided)),sessionState:text.optional(),server:text.optional(),
    views:z.array(z.object({id:text,title:text,tool:text,place:z.array(named(viewPlaces))})),state:z.array(text),domains:z.array(text),skills:z.array(text),
    // Versions that were stored before plugins could carry any have none.
    automations:z.array(z.object({id:text,title:text,description:text.optional(),definition:z.record(z.string(),z.unknown()),
        blanks:z.array(z.object({id:text,title:text,type:text,description:text.optional(),optional:z.literal(true).optional()}))})).default([]),
    needs:z.array(z.object({plugin:text,from:text.optional()})).default([]),
    servers:z.record(z.string(),z.discriminatedUnion("type",[z.object({type:z.literal("stdio"),command:text,args:z.array(z.string()),env:texts,cwd:text}),z.object({type:z.literal("streamable-http"),url:text,headers:texts})]))});
const source = z.discriminatedUnion("type",[z.object({type:z.literal("folder"),path:text}),z.object({type:z.literal("git"),url:text,ref:text.optional(),commit:text}),z.object({type:z.literal("file"),name:text})]);
export const stateStore = () => jsonStore<State>({file:"plugins/state.json",version:4,initial:() => ({plugins:[],holds:[],settings:{}}),migrate:content => content,schema:z.object({
    plugins:z.array(z.object({id:text,source,contained:z.literal(true).optional(),enabled:z.boolean(),projects:z.union([z.literal("all"),z.array(text)]),follow:z.boolean(),active:text.optional(),waiting:text.optional(),wanted:text.optional(),declined:text.optional(),
        versions:z.array(z.object({revision:z.string().regex(/^[a-f0-9]{64}$/),manifest,at:z.number(),approved:z.boolean(),ran:z.boolean(),contributions:storedContributions,source,omitted:z.array(z.string()),
            doubtful:z.array(z.string())})),
        problem:z.object({code:text,message:z.string(),at:z.number(),revision:text.optional()}).optional()})),
    holds:z.array(z.object({holder:text,plugin:text,revision:text})),
    settings:z.record(z.string(),z.record(z.string(),value)),
})});

/** Apart from the state, so that nothing that shows or exports the state can include a secret. */
export function secretStore() {
    const store = jsonStore<Record<string,Record<string,string>>>({file:"plugins/secrets.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.record(z.string(),z.string())),
        secrets:all => Object.values(all).flatMap(own => Object.values(own))});
    return {
        read:(plugin: string) => store.read()[plugin] ?? {},
        update(plugin: string, change: Record<string,string | null>) {
            store.update(all => {
                const own = all[plugin] ??= {};
                for (const [key,secret] of Object.entries(change)) if (secret === null) delete own[key]; else own[key] = secret;
            });
        },
        remove(plugin: string) { if (store.read()[plugin]) store.update(all => { delete all[plugin]; }); },
    };
}
