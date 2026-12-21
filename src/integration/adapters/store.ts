import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { emptyMapping, type Connection, type IssueRecord, type Mapping, type Watch } from "../domain/index.js";

const short = z.string().trim().min(1).max(200);
const runtime = z.enum(["shell","claude","codex","antigravity"]), environment = z.enum(["local","docker"]);
const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), prompt = z.string().max(2000);
/** A name git accepts and never reads as an option. */
export const branch = z.string().max(200).regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{|\.lock$|[/.]$))[^\s~^:?*[\\\u0000-\u001f\u007f]+$/);
export const mapping = z.strictObject({solutionField:short,cycleField:short,runtime,profile,environment,prompt,
    solutions:z.array(z.strictObject({id:z.uuid(),name:short,match:z.array(short).max(50),project:z.uuid(),
        runtime:runtime.optional(),profile:profile.optional(),environment:environment.optional(),prompt:prompt.optional(),
        repositories:z.array(z.strictObject({repository:short,mode:z.enum(["shared","fork"]),
            bases:z.array(z.strictObject({cycle:short.optional(),branch})).max(50)})).max(50)})).max(200)}) satisfies z.ZodType<Mapping>;
export const kinds = z.enum(["jira-cloud","jira-server","github","gitlab"]);
export const connectionInput = {kind:kinds,name:short,baseUrl:z.string().min(1).max(500),email:z.string().trim().max(200).optional()};
const connection = z.object({id:z.uuid(),...connectionInput}) satisfies z.ZodType<Connection>;
export const watchInput = {connection:z.uuid(),query:z.string().max(4000),everySeconds:z.int().min(30).max(86400),enabled:z.boolean(),autoStart:z.boolean()};
const watch = z.object({id:z.uuid(),...watchInput}) satisfies z.ZodType<Watch>;
export const limit = z.int().min(1).max(50);

export interface Settings { connections: Connection[]; watches: Watch[]; limit: number; mapping: Mapping; revision: number }
export const settingsStore = () => jsonStore<Settings>({file:"integration/settings.json",version:1,
    initial:() => ({connections:[],watches:[],limit:3,mapping:emptyMapping(),revision:0}),
    schema:z.object({connections:z.array(connection),watches:z.array(watch),limit,mapping,revision:z.int().nonnegative()})});

const record = z.object({id:z.string(),connection:z.uuid(),key:z.string(),origin:z.enum(["manual","auto"]),watch:z.uuid().optional(),
    state:z.enum(["waiting","starting","started","failed","dismissed"]),at:z.number(),
    reason:z.enum(["mapping","limit","account","service","unconfirmed"]).optional(),text:z.string().optional(),until:z.number().optional(),
    prepareId:z.uuid().optional(),startId:z.uuid().optional(),session:z.uuid().optional(),
    plan:z.object({solution:z.string(),project:z.uuid(),runtime,profile,environment,
        repositories:z.array(z.object({repository:z.string(),mode:z.enum(["shared","fork"]),base:z.string().optional()}))}).optional(),
    checkouts:z.array(z.object({repository:z.string(),checkout:z.string(),branch:z.string().optional(),base:z.string().optional()})).optional(),
}) satisfies z.ZodType<IssueRecord>;
export const recordStore = () => jsonStore<IssueRecord[]>({file:"integration/issues.json",version:1,initial:() => [],schema:z.array(record)});

/** Tokens stay in their own private file, so nothing that shows the settings can show them. */
export function secretStore() {
    const store = jsonStore<Record<string,string>>({file:"integration/secrets.json",version:1,initial:() => ({}),schema:z.record(z.uuid(),z.string().min(1))});
    return {
        has: (id: string) => store.read()[id] !== undefined,
        read: (id: string) => store.read()[id],
        set: (id: string, value: string | undefined) => store.update(all => { if (value === undefined) delete all[id]; else all[id] = value; }),
    };
}
