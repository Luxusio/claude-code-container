import { blockedReasons } from "../../account/domain/index.js";
import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { emptyMapping, type Connection, type IssueRecord, type Mapping, type Watch } from "../domain/index.js";

const short = z.string().trim().min(1).max(200);
const runtime = z.enum(["shell","claude","codex","antigravity"]), environment = z.enum(["local","docker"]);
const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), prompt = z.string().max(2000);
/** A name git accepts and never reads as an option. */
export const branch = z.string().max(200).regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{|\.lock$|[/.]$))[^\s~^:?*[\\\u0000-\u001f\u007f]+$/);
const fields = {solutionField:short,cycleField:short};
export const mapping = z.strictObject({...fields,fields:z.array(z.strictObject({connection:z.uuid(),...fields})).max(100).optional(),runtime,profile,environment,prompt,
    solutions:z.array(z.strictObject({id:z.uuid(),name:short,match:z.array(short).max(50),project:z.uuid(),
        runtime:runtime.optional(),profile:profile.optional(),environment:environment.optional(),prompt:prompt.optional(),
        repositories:z.array(z.strictObject({repository:short,mode:z.enum(["shared","fork"]),
            bases:z.array(z.strictObject({cycle:short.optional(),branch})).max(50)})).max(50)})).max(200)}) satisfies z.ZodType<Mapping>;
const part = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
export const kinds = z.union([z.enum(["jira-cloud","jira-server","github","gitlab"]),z.templateLiteral([part,"/",part])]);
export const connectionInput = {kind:kinds,name:short,baseUrl:z.string().max(8000),email:z.string().trim().max(200).optional(),
    settings:z.record(z.string().max(100),z.union([z.string().max(8000),z.number(),z.boolean()])).optional()};
const connection = z.object({id:z.uuid(),...connectionInput,place:z.string().optional(),repositories:z.boolean().optional()}) satisfies z.ZodType<Connection>;
export const watchInput = {connection:z.uuid(),query:z.string().max(4000),everySeconds:z.int().min(30).max(86400),enabled:z.boolean(),autoStart:z.boolean()};
const watch = z.object({id:z.uuid(),...watchInput}) satisfies z.ZodType<Watch>;
export const limit = z.int().min(1).max(50);

export interface Settings { connections: Connection[]; watches: Watch[]; limit: number; mapping: Mapping; revision: number }
export const settingsStore = () => jsonStore<Settings>({file:"integration/settings.json",version:1,
    initial:() => ({connections:[],watches:[],limit:3,mapping:emptyMapping(),revision:0}),
    schema:z.object({connections:z.array(connection),watches:z.array(watch),limit,mapping,revision:z.int().nonnegative()})});

const record = z.object({id:z.string(),connection:z.uuid(),key:z.string(),title:z.string().optional(),earlier:z.array(z.string()).optional(),origin:z.enum(["manual","auto"]),watch:z.uuid().optional(),
    state:z.enum(["waiting","starting","started","failed","dismissed","left"]),url:z.string().optional(),at:z.number(),
    reason:z.enum(["mapping","copy","limit","account","environment","service","unconfirmed"]).optional(),text:z.string().optional(),until:z.number().optional(),repair:z.enum(["login","setup"]).optional(),
    account:z.enum(blockedReasons).optional(),
    copy:z.int().positive().optional(),choice:z.enum(["keep","new"]).optional(),existing:z.array(z.string()).optional(),bases:z.object({base:z.string(),choices:z.array(z.string())}).optional(),onlyNew:z.boolean().optional(),
    prepareId:z.uuid().optional(),startId:z.uuid().optional(),session:z.uuid().optional(),withdrawn:z.boolean().optional(),
    plan:z.object({solution:z.string(),project:z.uuid(),runtime,profile,environment,
        repositories:z.array(z.object({repository:z.string(),mode:z.enum(["shared","fork"]),base:z.string().optional()}))}).optional(),
    checkouts:z.array(z.object({repository:z.string(),checkout:z.string(),branch:z.string().optional(),base:z.string().optional()})).optional(),
}) satisfies z.ZodType<IssueRecord>;
export const recordStore = () => jsonStore<IssueRecord[]>({file:"integration/issues.json",version:1,initial:() => [],schema:z.array(record)});

/** Tokens stay in their own private file, so nothing that shows the settings can show them.
 *  Each one is stored with the service it was entered for and is never given out for another one. */
export function secretStore() {
    const store = jsonStore<Record<string,{token: string; service: string}>>({file:"integration/secrets.json",version:2,initial:() => ({}),
        schema:z.record(z.uuid(),z.object({token:z.string().min(1),service:z.string()})),migrate:() => ({})});
    const service = ({kind,baseUrl,place}: Connection) => kind + " " + baseUrl + (place ? " " + place : "");
    const read = (c: Connection) => { const found = store.read()[c.id]; return found?.service === service(c) ? found.token : undefined; };
    return {
        read,has:(c: Connection) => read(c) !== undefined,
        set:(c: Connection, token: string) => store.update(all => { all[c.id] = {token,service:service(c)}; }),
        remove:(id: string) => store.update(all => { delete all[id]; }),
    };
}
