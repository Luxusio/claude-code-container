import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator } from "../agent/adapters/server.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { createTasks } from "../task/application/index.js";
import { limits, type Task } from "../task/domain/index.js";
import { createTaskFeature, workText } from "../task/presentation/feature.js";
import { mayGive } from "../../web/tasks/words.js";
import { fileSymlinkIfAllowed } from "./helpers/file-symlink-fixture.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The real store and a real coordinator over HTTP. Only the list of terminals is made up.
interface Row { id: string; title: string; state: string; revision: number; steps: {id: string; title: string; done: boolean}[]; session?: string; parent?: string; why?: string; shown?: {state: string; why?: string; unsure?: true}; log?: {what: string; text?: string}[] }
interface Listed { id: string; state: string; refs?: {cwdRef: string; folder?: string}; parent?: string; restored?: string; activity?: {state: string} }
const project = randomUUID();
let home: string, hosts: Coordinator[] = [];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => {
    for (const host of hosts.splice(0)) host.shutdown();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function server(folder = "/nowhere") {
    const starts: {requestId: string; prompt: {text: string}}[] = [], ended: object[] = [];
    const sessions: Listed[] = [], services: FeatureContext["services"] = {}, events = createEvents(Date.now,e => { throw e; }), report = vi.fn();
    let readable = true;
    /** What happens elsewhere while a new session starts. */
    const meanwhile: {act?: () => Promise<unknown>} = {};
    const host = coordinator(() => () => {},20000,undefined,{tasks:{tools:(server,session) => services.tasks!.tools(server,project,session),
        briefing:(session,first) => services.tasks!.briefing(project,session,first)}});
    hosts.push(host);
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
    const feature = createTaskFeature({events,services,report,projects:{list:() => [{id:project,checkouts:[{id:"c1",path:folder}]}]},agents:() => [{project,registry:host.registry}],
        owner:{call:async (method: string, input: object) => { ended.push({method,...input}); return {}; }},
        sessions:{list:async () => { if (!readable) throw new Error("no owner"); return {sessions}; },
            start:async (request: typeof starts[number]) => {
                starts.push(request);
                await meanwhile.act?.();
                const id = "given-" + request.requestId;
                if (!sessions.some(s => s.id === id)) sessions.push({id,state:"running"});
                return {id};
            }}} as unknown as FeatureContext);
    const call = async <T>(name: string, input: object) => { const a = feature.actions![name]; return await a.run(a.input.parse(input) as never) as T; };
    const post = async (key: string, path: string, body: object) => (await fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)})).json();
    return {host,sessions,starts,ended,meanwhile,report,events,call,unreadable() { readable = false; },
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

it.each(["/clear 화면 고치기","  /help","!rm x","# 정리"])("gives the CLI the task %s as words, not as an order to itself", title => {
    const text = workText({id:"t",title,steps:[]});
    expect(text).toContain(title); expect(text).toMatch(/^Task: /); expect(workText({id:"t",title:"로그인 고치기",steps:[]})).toMatch(/^로그인 고치기\n/);
});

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

const png = Buffer.concat([Buffer.from([0x89]),Buffer.from("PNG\r\n\x1a\n","latin1"),Buffer.from("rest")]);
it("shows what an agent puts on the page of its task, with pictures copied from its own folder only", async () => {
    const folder = join(home,"work"), s = await server(folder), a = await s.agent(), other = await s.agent();
    mkdirSync(join(folder,"app"),{recursive:true});
    writeFileSync(join(folder,"app","after.png"),png);
    writeFileSync(join(home,"secret.png"),png);
    writeFileSync(join(folder,"app","notes.png"),"no picture");
    const links = fileSymlinkIfAllowed(join(home,"secret.png"),join(folder,"app","link.png"));
    s.sessions[0].refs = {cwdRef:"c1",folder:"app"};
    const {id,revision} = await a.use("task_add",{title:"버튼 고치기"});
    const show = (file: string) => a.use("task_show",{id,revision,pieces:[{type:"images",images:[{file,caption:"고친 후"}]}]});
    for (const file of ["../../secret.png",...(links ? ["link.png"] : []),join(home,"secret.png"),"notes.png","missing.png","."]) await expect(show(file)).rejects.toThrow();
    await expect(other.use("task_show",{id,revision,pieces:[]})).rejects.toThrow(/Another session/);
    const shown = await show("after.png");
    expect(shown.revision).toBe(revision + 1);
    const read = async () => (await s.call<{task: {pieces: {images: {image: string}[]}[]}}>("taskRead",{project,id})).task.pieces;
    const [{images:[{image}]}] = await read();
    rmSync(folder,{recursive:true});
    expect(await s.call("taskImage",{project,image})).toEqual({type:"image/png",data:png.toString("base64")});
    expect((await s.list())[0]).not.toHaveProperty("pieces");
    await a.use("task_show",{id,revision:shown.revision,pieces:[{type:"checks",items:[{text:"실제 기기에서는 확인하지 못함",ok:false}]}]});
    await expect(s.call("taskImage",{project,image})).rejects.toMatchObject({code:"not-found"});
    await expect(s.call("taskImage",{project,image:"../../secret.png"})).rejects.toMatchObject({code:"not-found"});
});

it("gives a task to the tool the user usually works with", async () => {
    const s = await server(), {task} = await s.call<{task: Row}>("taskAdd",{project,title:"사진 정리",requestId:randomUUID()});
    writeFileSync(join(home,".ccc/config.json"),JSON.stringify({defaultTool:"codex"}));
    await s.call("taskGive",{project,id:task.id,revision:task.revision});
    expect(s.starts).toMatchObject([{runtime:"codex"}]);
});

it("offers a task that was opened again to a new session, once the earlier one has ended", () => {
    const at = (state: "todo" | "doing", session?: string) => ({shown:{state},session});
    expect([mayGive(at("todo"),false),mayGive(at("todo","s1"),false),mayGive(at("todo","s1"),true),mayGive(at("doing","s1"),false),
        mayGive({shown:{state:"attention",why:"ended"},session:"s1"},false),mayGive({shown:{state:"attention",why:"blocked"},session:"s1"},false),
        mayGive({shown:{state:"attention",why:"blocked"},session:"s1"},true)]).toEqual([true,true,false,false,true,true,false]);
});

it("gives a task to one session, however often it is pressed, and to another one after that has ended", async () => {
    const s = await server();
    const {task} = await s.call<{task: Row}>("taskAdd",{project,title:"사진 정리",steps:[{title:"이름 바꾸기"}],requestId:randomUUID()});
    const give = (revision: number) => s.call<{task: Row}>("taskGive",{project,id:task.id,revision});
    const [first,second] = await Promise.all([give(task.revision),give(task.revision)]);
    expect(first.task.session).toBe(second.task.session);
    expect(new Set(s.starts.map(r => r.requestId)).size).toBe(1);
    expect(s.starts[0].prompt.text).toContain(task.id);
    const now = (await s.list())[0];
    expect(now).toMatchObject({state:"doing",shown:{state:"doing"},session:first.task.session});
    await give(now.revision);
    expect(new Set(s.starts.map(r => r.requestId)).size).toBe(1);
    s.sessions.length = 0;
    expect((await give(now.revision)).task.session).not.toBe(first.task.session);
});

it("keeps what the user or another session did with a task while its new session was starting", async () => {
    const s = await server(), other = await s.agent();
    for (const act of [(t: Row) => s.call("taskChange",{project,id:t.id,revision:t.revision,state:"done"}),
        (t: Row) => other.use("task_update",{id:t.id,revision:t.revision,state:"doing"})]) {
        const {task} = await s.call<{task: Row}>("taskAdd",{project,title:"정리",requestId:randomUUID()});
        s.meanwhile.act = () => act(task);
        await expect(s.call("taskGive",{project,id:task.id,revision:task.revision})).rejects.toMatchObject({code:"changed"});
        delete s.meanwhile.act;
        // The new one would report on it as well, and so open it again.
        const {requestId} = s.starts.at(-1)!;
        expect(s.ended.splice(0)).toEqual([{method:"claim",project,id:"given-" + requestId,client:expect.any(String),open:[]},{method:"stop",project,id:"given-" + requestId,client:expect.any(String)}]);
        const now = (await s.list()).find(t => t.id === task.id)!;
        expect(now.session?.startsWith("given-") ?? false).toBe(false);
        expect(now.state).not.toBe("todo");
    }
});

it("keeps the reason of a task that waits while something else of it changes", async () => {
    const s = await server(), a = await s.agent(), {id} = await a.use("task_add",{title:"배포",steps:["준비"]});
    await a.use("task_update",{id,revision:1,state:"blocked",reason:"암호가 필요합니다"});
    await s.call("taskChange",{project,id,revision:2,title:"배포하기"});
    expect((await s.list())[0]).toMatchObject({title:"배포하기",reason:"암호가 필요합니다",shown:{state:"attention",why:"blocked"}});
    await expect(a.use("task_update",{id,revision:3,state:"blocked"})).rejects.toThrow("reason");
});

it("keeps a picture that is being copied while other pictures are cleaned up", async () => {
    let stored: Task[] = [], arrive: () => void = () => undefined, files = new Set<string>(), count = 0;
    const tasks = createTasks({store:() => ({read:() => structuredClone(stored),update:change => { const next = structuredClone(stored), result = change(next); stored = next; return result; }}),
        look:async () => undefined,now:() => 1,id:randomUUID,changed() {},begin:async () => "",end:async () => {},
        images:{copy:async (_p,_s,file) => { files.add(file); if (file === "slow") await new Promise<void>(done => { arrive = done; }); return file; },keep(_p,used) { count++; files = new Set([...files].filter(f => used.has(f))); }}});
    const by = {kind:"agent",session:"s"} as const, one = await tasks.add(project,by,{title:"하나"}), two = await tasks.add(project,by,{title:"둘"});
    const picture = (file: string) => [{type:"images" as const,images:[{file}]}], shown = await tasks.show(project,"s",one.id,one.revision,picture("old"));
    const slow = tasks.show(project,"s",two.id,two.revision,picture("slow"));
    await vi.waitFor(() => { expect(files.has("slow")).toBe(true); });
    const removed = tasks.remove(project,one.id,shown.revision); await new Promise(done => setTimeout(done,10)); arrive();
    await Promise.all([slow,removed]); expect([count,[...files]]).toEqual([3,["slow"]]);
});

it("isolates corrupt project task files in taskList({}) while still rejecting single-project or all-corrupt reads (Batch 5)", async () => {
    const broken = randomUUID();
    const s = await server();
    await s.call("taskAdd",{project,title:"정상 작업",requestId:randomUUID()});
    const dir = join(home,".ccc","server","tasks");
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,broken + ".json"),"{corrupt json");
    const report = vi.fn();
    const makeFeat = (projectIds: string[]) => createTaskFeature({
        events:createEvents(Date.now,e => { throw e; }),
        services:{},
        report,
        projects:{list:() => projectIds.map(id => ({id,checkouts:[{id:"c1",path:"/nowhere"}]}))},
        agents:() => [],
        owner:{call:async () => ({})},
        sessions:{list:async () => ({sessions:[]}),start:async () => ({id:"s"})},
    } as unknown as FeatureContext);
    const mixed = makeFeat([project,broken]);
    const listAll = mixed.actions!.taskList;
    const {tasks,unread} = await listAll.run(listAll.input.parse({}) as never) as {tasks: Row[]; unread?: string[]};
    expect(tasks.map(t => t.title)).toEqual(["정상 작업"]);
    expect(unread).toEqual([broken]);
    expect(report).toHaveBeenCalledOnce();
    const healthyOnly = makeFeat([project]).actions!.taskList;
    const healthyRes = await healthyOnly.run(healthyOnly.input.parse({}) as never) as {tasks: Row[]; unread?: string[]};
    expect(healthyRes.tasks.map(t => t.title)).toEqual(["정상 작업"]);
    expect(healthyRes.unread).toBeUndefined();
    await expect(listAll.run(listAll.input.parse({project:broken}) as never)).rejects.toMatchObject({code:"state-unreadable"});
    const onlyBroken = makeFeat([broken]).actions!.taskList;
    await expect(onlyBroken.run(onlyBroken.input.parse({}) as never)).rejects.toMatchObject({code:"state-unreadable"});
});

it("refuses taskGive when look fails, blocked task has running session, or task is done (Batch 5)", async () => {
    const s = await server(), a = await s.agent();
    const {id} = await a.use("task_add",{title:"확인",steps:["하나"]});
    const blocked = await a.use("task_update",{id,revision:1,state:"blocked",reason:"도움 필요"});
    // Blocked task whose session is still running -> rejects with changed, starts no new session!
    await expect(s.call("taskGive",{project,id,revision:blocked.revision})).rejects.toMatchObject({code:"changed"});
    expect(s.starts).toHaveLength(0);
    // Session ended, but look() fails -> rejects with owner-unresponsive, starts no new session!
    s.sessions.length = 0;
    s.unreadable();
    await expect(s.call("taskGive",{project,id,revision:blocked.revision})).rejects.toMatchObject({code:"owner-unresponsive"});
    expect(s.starts).toHaveLength(0);
    // Done task -> rejects with invalid even while its session is still running or look() fails!
    const s2 = await server(), a2 = await s2.agent();
    const added = await a2.use("task_add",{title:"끝난 일"});
    const done = await a2.use("task_update",{id:added.id,revision:added.revision,state:"done",result:"완료"});
    await expect(s2.call("taskGive",{project,id:added.id,revision:done.revision})).rejects.toMatchObject({code:"invalid"});
    s2.unreadable();
    await expect(s2.call("taskGive",{project,id:added.id,revision:done.revision})).rejects.toMatchObject({code:"invalid"});
    expect(s2.starts).toHaveLength(0);
});

it("rejects unknown fields in task_update and task_show instead of silently stripping them (Batch 5)", async () => {
    const s = await server(), a = await s.agent();
    const {id,revision} = await a.use("task_add",{title:"엄격 검사",steps:["하나"]});
    await expect(a.use("task_update",{id,revision,finished:["s1"]})).rejects.toThrow();
    await expect(a.use("task_update",{id,revision,steps:[{id:"s1",title:"하나",done:true}]})).rejects.toThrow();
    await expect(a.use("task_show",{id,revision,pieces:[{type:"text",text:"hi",extra:1}]})).rejects.toThrow();
    await expect(a.use("task_show",{id,revision,pieces:[{type:"checks",items:[{text:"ok",ok:true,extra:1}]}]})).rejects.toThrow();
    await expect(a.use("task_show",{id,revision,pieces:[],extra:1})).rejects.toThrow();
    const now = (await s.list())[0];
    expect(now.revision).toBe(revision);
    expect(now.steps[0].done).toBe(false);
});
