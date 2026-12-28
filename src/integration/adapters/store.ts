import { blockedReasons } from "../../account/domain/index.js";
import { z } from "zod";
import type { Place } from "../application/index.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import { emptyMapping, type Connection, type IssueRecord, type Mapping, type Watch } from "../domain/index.js";

const short = z.string().trim().min(1).max(200);
const runtime = z.enum(["shell","claude","codex","antigravity"]), environment = z.enum(["local","docker"]);
const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), prompt = z.string().max(2000);
/** A name git accepts and never reads as an option. */
export const branch = z.string().max(200).regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{|\.lock$|[/.]$))[^\s~^:?*[\\\u0000-\u001f\u007f]+$/);
export const branchRule = "브랜치 이름을 확인하세요. 공백과 ~ ^ : ? * [ \\ 는 쓸 수 없습니다.";
/** `entered` marks what the user types, with the rule that is told when it does not fit. */
export function mappingOf(entered: (schema: z.ZodType<string>, rule: string) => z.ZodType<string>) {
    const field = entered(short,"필드 이름은 200자까지 쓸 수 있습니다."), fields = {solutionField:field,cycleField:field};
    const own = entered(profile,"프로필 이름은 영문 소문자, 숫자와 . _ -로 64자까지 쓸 수 있습니다."), first = entered(prompt,"시작 명령은 2,000자까지 쓸 수 있습니다.");
    const base = z.strictObject({cycle:entered(short,"기준 브랜치의 값은 200자까지 쓸 수 있습니다.").optional(),branch:entered(branch,branchRule)});
    const repository = z.strictObject({repository:short,mode:z.enum(["shared","fork"]),bases:z.array(base).max(50)});
    const solution = z.strictObject({id:z.uuid(),name:entered(short,"솔루션 이름은 200자까지 쓸 수 있습니다."),
        match:z.array(entered(short,"솔루션의 값은 하나에 200자까지 쓸 수 있습니다.")).max(50),project:z.uuid(),
        runtime:runtime.optional(),profile:own.optional(),environment:environment.optional(),prompt:first.optional(),repositories:z.array(repository).max(50)});
    return z.strictObject({...fields,fields:z.array(z.strictObject({connection:z.uuid(),...fields})).max(100).optional(),
        runtime,profile:own,environment,prompt:first,solutions:z.array(solution).max(200)}) satisfies z.ZodType<Mapping>;
}
const mapping = mappingOf(schema => schema);
const part = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
export const kinds = z.union([z.enum(["jira-cloud","jira-server","github","gitlab"]),z.templateLiteral([part,"/",part])]);
export const connectionInput = {kind:kinds,name:short,baseUrl:z.string().max(8000),email:z.string().trim().max(200).optional(),
    settings:z.record(z.string().max(100),z.union([z.string().max(8000),z.number(),z.boolean()])).optional()};
const connection = z.object({id:z.uuid(),...connectionInput,place:z.string().optional(),service:z.string().optional(),source:z.string().optional(),
    past:z.array(z.object({source:z.string(),settings:connectionInput.settings.unwrap()})).optional(),
    repositories:z.boolean().optional()}) satisfies z.ZodType<Connection>;
export const watchInput = {connection:z.uuid(),query:z.string().max(4000),everySeconds:z.int().min(30).max(86400),enabled:z.boolean(),autoStart:z.boolean()};
const watch = z.object({id:z.uuid(),...watchInput}) satisfies z.ZodType<Watch>;
export const limit = z.int().min(1).max(50);

export interface Settings { connections: Connection[]; watches: Watch[]; limit: number; mapping: Mapping; revision: number }
export const settingsStore = () => jsonStore<Settings>({file:"integration/settings.json",version:1,
    initial:() => ({connections:[],watches:[],limit:3,mapping:emptyMapping(),revision:0}),
    schema:z.object({connections:z.array(connection),watches:z.array(watch),limit,mapping,revision:z.int().nonnegative()})});

const record = z.object({id:z.string(),connection:z.uuid(),service:z.string().optional(),key:z.string(),title:z.string().optional(),earlier:z.array(z.string()).optional(),origin:z.enum(["manual","auto"]),watch:z.uuid().optional(),
    state:z.enum(["waiting","starting","started","failed","dismissed","left"]),url:z.string().optional(),at:z.number(),
    reason:z.enum(["mapping","copy","trust","limit","account","environment","service","unconfirmed"]).optional(),text:z.string().optional(),until:z.number().optional(),repair:z.enum(["login","setup"]).optional(),
    // An earlier CCC knew more reasons.
    account:z.enum(blockedReasons).optional().catch(undefined),
    copy:z.int().positive().optional(),choice:z.enum(["keep","new"]).optional(),existing:z.array(z.string()).optional(),bases:z.object({base:z.string(),choices:z.array(z.string()),repository:z.string().optional()}).optional(),onlyNew:z.boolean().optional(),
    prepareId:z.uuid().optional(),startId:z.uuid().optional(),session:z.uuid().optional(),withdrawn:z.boolean().optional(),
    plan:z.object({solution:z.string(),project:z.uuid(),runtime,profile,environment,
        repositories:z.array(z.object({repository:z.string(),mode:z.enum(["shared","fork"]),base:z.string().optional()}))}).optional(),
    checkouts:z.array(z.object({repository:z.string(),checkout:z.string(),branch:z.string().optional(),base:z.string().optional()})).optional(),
}) satisfies z.ZodType<IssueRecord>;
const text = z.string().max(500);
export const roomStore = () => jsonStore<Place[]>({file:"integration/rooms.json",version:1,initial:() => [],crowded:true,
    schema:z.array(z.strictObject({rule:z.uuid(),run:z.string(),made:z.array(z.strictObject({connection:z.uuid(),repository:text,id:text,source:text,target:text}))}))});
export const recordStore = () => jsonStore<IssueRecord[]>({file:"integration/issues.json",version:2,initial:() => [],schema:z.array(record),
    // Version 1 did not say for which repository a base is asked.
    migrate:content => content});

/** Tokens stay in their own private file, so nothing that shows the settings can show them.
 *  Each one is stored with the service it was entered for and is never given out for another one. */
export function secretStore() {
    const store = jsonStore<Record<string,{token: string; service: string}>>({file:"integration/secrets.json",version:2,initial:() => ({}),
        schema:z.record(z.uuid(),z.object({token:z.string().min(1),service:z.string()})),secrets:all => Object.values(all).map(({token}) => token)});
    const service = ({kind,baseUrl,place}: Connection) => kind + " " + baseUrl + (place ? " " + place : "");
    const read = (c: Connection) => { const found = store.read()[c.id]; return found?.service === service(c) ? found.token : undefined; };
    return {
        read,has:(c: Connection) => read(c) !== undefined,
        set:(c: Connection, token: string) => store.update(all => { all[c.id] = {token,service:service(c)}; }),
        remove:(id: string) => store.update(all => { delete all[id]; }),
    };
}
