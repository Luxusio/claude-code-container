import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator } from "../agent/adapters/server.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { limits } from "../task/domain/index.js";
import { createTaskFeature } from "../task/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The real store and a real coordinator over HTTP. Only the list of terminals is made up.
interface Row { id: string; title: string; state: string; revision: number; steps: {id: string; title: string; done: boolean}[]; session?: string; parent?: string; why?: string; shown?: {state: string; why?: string; unsure?: true}; log?: {what: string; text?: string}[] }
interface Listed { id: string; state: string; parent?: string; restored?: string; activity?: {state: string} }
const project = randomUUID();
let home: string, hosts: Coordinator[] = [];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => {
    for (const host of hosts.splice(0)) host.shutdown();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function server() {
    const sessions: Listed[] = [], services: FeatureContext["services"] = {}, events = createEvents(Date.now,e => { throw e; }), report = vi.fn();
    let readable = true;
    const host = coordinator(() => () => {},20000,undefined,{tasks:{tools:(server,session) => services.tasks!.tools(server,project,session),
        briefing:(session,first) => services.tasks!.briefing(project,session,first)}});
    hosts.push(host);
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
    const feature = createTaskFeature({events,services,report,projects:{list:() => [{id:project}]},agents:() => [{project,registry:host.registry}],
        sessions:{list:async () => { if (!readable) throw new Error("no owner"); return {sessions}; }}} as unknown as FeatureContext);
    const call = async <T>(name: string, input: object) => { const a = feature.actions![name]; return await a.run(a.input.parse(input) as never) as T; };
    const post = async (key: string, path: string, body: object) => (await fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)})).json();
    return {host,sessions,report,events,call,unreadable() { readable = false; },
        list:async () => (await call<{tasks: Row[]}>("taskList",{project})).tasks,
        async agent(provider: "claude" | "codex" = "claude", parent?: string) {
            const {id,key} = host.open(provider);
            sessions.push({id,state:"running",...(parent ? {parent} : {})});
            const use = async (name: string, args: object = {}) => {
                const client = new Client({name:"test",version:"1"});
                await client.connect(new StreamableHTTPClientTransport(new URL(url + "/mcp"),{requestInit:{headers:{Authorization:"Bearer " + key}}}));
                const {content,isError} = await client.callTool({name,arguments:{...args}}) as {content: {text: string}[]; isError?: boolean};
                await client.close();
                if (isError) throw new Error(content[0].text);
                return JSON.parse(content[0].text) as Row & {tasks: Row[]};
            };
            return {id,key,use,prompt:() => post(key,"/activity",{event:"UserPromptSubmit",type:""}),
                context:async () => (await post(key,"/inbox",{confirm:true}) as {context: string}).context};
        }};
}
const reported = {state:"done",result:"고쳤습니다",evidence:["commit abc1234"]};

it("shows what an agent registers, finishes step by step and reports as done, and the user reopens it", async () => {
    const s = await server(), a = await s.agent();
    const added = await a.use("task_add",{title:"로그인 고치기",steps:["원인 찾기","고치기"]});
    expect(added).toMatchObject({state:"doing",session:"this session",revision:1});
    const one = await a.use("task_update",{id:added.id,revision:1,finished_steps:["s1"]});
    await expect(a.use("task_update",{id:added.id,revision:one.revision,...reported})).rejects.toThrow("Not finished: s2");
    await expect(a.use("task_update",{id:added.id,revision:one.revision,finished_steps:["s2"],state:"done"})).rejects.toThrow("result");
    // A refused report leaves nothing behind.
    expect((await s.list())[0].steps.map(x => x.done)).toEqual([true,false]);
    await a.use("task_update",{id:added.id,revision:one.revision,finished_steps:["s2"],...reported});
    const [done] = await s.list();
    expect(done).toMatchObject({shown:{state:"done"},session:a.id,result:"고쳤습니다",evidence:["commit abc1234"]});
    const {task} = await s.call<{task: Row}>("taskRead",{project,id:added.id});
    expect(task.log!.map(e => e.what)).toEqual(["added","step","step","done"]);
    await s.call("taskChange",{project,id:done.id,revision:done.revision,state:"todo"});
    const [again] = await s.list();
    expect(again).toMatchObject({shown:{state:"todo"}});
    expect(again).not.toHaveProperty("result");
});

it("says that the user has to look when a session ends without a report, and lets another one go on", async () => {
    const s = await server(), a = await s.agent(), b = await s.agent("codex");
    const {id} = await a.use("task_add",{title:"정리"});
    await expect(b.use("task_update",{id,revision:1,...reported})).rejects.toThrow("Another session");
    s.sessions[0].state = "exited";
    expect((await s.list())[0].shown).toEqual({state:"attention",why:"ended"});
    expect(await b.use("task_update",{id,revision:1,state:"doing"})).toMatchObject({state:"doing",session:"this session"});
    // A session that nobody can see now is not called ended.
    s.sessions[1].state = "unknown";
    expect((await s.list())[0].shown).toEqual({state:"doing",unsure:true});
    s.unreadable();
    expect((await s.list())[0].shown).toEqual({state:"doing",unsure:true});
});

it("keeps the change of the user when an agent reports from an older reading", async () => {
    const s = await server(), a = await s.agent();
    const {id} = await a.use("task_add",{title:"문서",steps:["쓰기"]});
    await s.call("taskChange",{project,id,revision:1,title:"안내서",steps:[{id:"s1",title:"쓰기"},{title:"검토"}]});
    await expect(a.use("task_update",{id,revision:1,finished_steps:["s1"],...reported})).rejects.toThrow("revision 2");
    expect((await a.use("task_list")).tasks[0]).toMatchObject({title:"안내서",revision:2,steps:[{id:"s1",done:false},{id:"s2",title:"검토"}]});
    // Both at once: exactly one wins.
    const both = await Promise.allSettled([a.use("task_update",{id,revision:2,finished_steps:["s1"]}),s.call("taskChange",{project,id,revision:2,title:"새 안내서"})]);
    expect(both.map(r => r.status).sort()).toEqual(["fulfilled","rejected"]);
});

it("waits for the user while a question or a reason is open, and goes on after the answer", async () => {
    const s = await server(), a = await s.agent();
    const {id} = await a.use("task_add",{title:"배포"});
    await a.use("task_update",{id,revision:1,state:"blocked",reason:"암호가 필요합니다"});
    expect((await s.list())[0]).toMatchObject({reason:"암호가 필요합니다",shown:{state:"attention",why:"blocked"}});
    await new Promise(done => setTimeout(done,5));
    await a.prompt();
    expect((await s.list())[0].shown).toEqual({state:"doing"});
    s.sessions[0].activity = {state:"waiting"};
    expect((await s.list())[0].shown).toEqual({state:"attention",why:"waiting"});
    delete s.sessions[0].activity;
    // Done, but it asked something that is still open.
    await a.use("notify_operator",{kind:"input",text:"Which region?"});
    await a.use("task_update",{id,revision:2,...reported});
    expect((await s.list())[0].shown).toEqual({state:"attention",why:"question"});
    s.host.registry.respond(s.host.registry.notifications()[0].id,"Seoul");
    expect((await s.list())[0].shown).toEqual({state:"done"});
    // A later question is about something else.
    await a.use("notify_operator",{kind:"input",text:"Another?"});
    expect((await s.list())[0].shown).toEqual({state:"done"});
});

it("follows a session that was opened again after a restart", async () => {
    const s = await server(), a = await s.agent(), b = await s.agent();
    const {id} = await a.use("task_add",{title:"이어서"});
    s.sessions.splice(0,1);
    s.sessions[0].restored = a.id;
    expect((await s.list())[0]).toMatchObject({session:b.id,shown:{state:"doing"}});
    // Also once nothing names the earlier session any more.
    delete s.sessions[0].restored;
    expect((await s.list())[0]).toMatchObject({id,session:b.id,shown:{state:"doing"}});
});

it("puts the work of a child below the only task of its parent", async () => {
    const s = await server(), a = await s.agent(), child = await s.agent("codex",a.id);
    const above = await a.use("task_add",{title:"큰 일"});
    expect(await child.use("task_add",{title:"작은 일"})).toMatchObject({parent:above.id});
    await a.use("task_add",{title:"다른 일"});
    expect(await child.use("task_add",{title:"또 하나"})).not.toHaveProperty("parent");
});

it("tells the rule once for each conversation and then only the open tasks", async () => {
    const s = await server(), a = await s.agent();
    expect(await a.context()).toContain("task_add");
    expect(await a.context()).toBe("");
    const {id} = await a.use("task_add",{title:"긴 일",steps:["하나","둘"]});
    const context = await a.context();
    expect(context).toContain(`(id ${id}, revision 1, 0/2 steps) next: s1 "하나"`);
    expect(context).not.toContain("task_add");
    await a.use("task_update",{id,revision:1,finished_steps:["s1","s2"],...reported});
    expect(await a.context()).toBe("");
});

it("lets a long message go first and tells the rule with the next prompt", async () => {
    const s = await server(), a = await s.agent();
    const sent = ["x".repeat(8000),"y".repeat(200)].map(text => s.host.registry.send(undefined,a.id,text).id);
    const first = await a.context();
    expect(first).toContain("x".repeat(8000));
    expect(first).toContain("y".repeat(200));
    expect(first).not.toContain("task_add");
    s.host.registry.received(a.id,sent);
    expect(await a.context()).toContain("task_add");
});

it("adds a repeated request once, and refuses to fill the list", async () => {
    const s = await server(), a = await s.agent(), request_id = randomUUID();
    const first = await a.use("task_add",{title:"한 번",request_id});
    expect((await a.use("task_add",{title:"한 번",request_id})).id).toBe(first.id);
    for (let i = 1; i < limits.ofSession; i++) await a.use("task_add",{title:"일 " + i,start:false});
    await expect(a.use("task_add",{title:"너무 많음"})).rejects.toThrow("open tasks");
    await s.call("taskAdd",{project,title:"사용자의 일",requestId:randomUUID()});
    expect(await s.list()).toHaveLength(limits.ofSession + 1);
});
