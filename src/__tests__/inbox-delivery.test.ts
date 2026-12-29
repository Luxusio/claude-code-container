import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jobWords } from "../agent/domain/job-words.js";
import { coordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { nativeArguments } from "../agent/adapters/native.js";
import { agentNotices } from "../inbox/adapters/agents.js";
import { conflictNotices, maybeUnfinished } from "../inbox/adapters/conflicts.js";
import { createInbox, type InboxPorts } from "../inbox/application/index.js";
import { coreOperations } from "../plugin/adapters/core-operations.js";
import { maximumAnswer, prune, type Notice } from "../inbox/domain/index.js";
import { createInboxFeature } from "../inbox/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { InboxService } from "../server/presentation/services.js";
import { gitSandbox } from "./helpers/git-repository.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The last look at the folders for conflicts. It ends when Git has answered, however long that takes. */
let looked: Promise<void> | undefined;
vi.mock("../inbox/adapters/conflicts.js",async original => {
    const real = await original<typeof import("../inbox/adapters/conflicts.js")>();
    return {...real,conflictNotices:(...given: Parameters<typeof real.conflictNotices>) => {
        const check = real.conflictNotices(...given);
        return () => looked = check();
    }};
});

let home: string;
const open: {feature: Feature; coordinator?: Coordinator}[] = [];
const file = () => readFileSync(join(home,".ccc/server/inbox/notices.json"),"utf8");
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(async () => {
    for (const s of open.splice(0)) { await s.feature.stop?.(); s.coordinator?.shutdown(); }
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const project = randomUUID();
type Row = {id: string; revision: number; state: string; text?: string; title: string; kind: string; read: boolean; attention: boolean; answerable: boolean};
/** One server lifetime: the inbox feature and optionally a real coordinator. */
async function server(setup?: (inbox: InboxService) => void, agents?: Coordinator, more: object = {}) {
    const reported: unknown[] = [], events = createEvents(Date.now,e => reported.push(e)), services: {inbox?: InboxService} = {};
    const context = {events,services,report:(e: unknown) => reported.push(e),agents:() => agents ? [{project,registry:agents.registry}] : [],
        projects:{list:() => []},sessions:{list:async () => { throw new Error("unknown project"); }},...more} as unknown as FeatureContext;
    const feature = createInboxFeature(context);
    setup?.(services.inbox!);
    await feature.start!();
    open.push({feature,coordinator:agents});
    const call = async (name: string, input: object = {}) => { const a = feature.actions![name]; return await a.run(a.input.parse(input) as never) as never; };
    const list = async () => (await call("inboxList") as {notices: Row[]}).notices;
    return {feature,inbox:services.inbox!,events,reported,call,list,
        reply:async (row: Row, answer: object, requestId = randomUUID()) => call("inboxAnswer",{id:row.id,revision:row.revision,requestId,...answer})};
}
const question = (key = "q") => ({key,kind:"question" as const,title:"Branch",text:"Which branch? SECRET-TEXT",choices:[{id:"a",label:"main"},{id:"b",label:"dev"}],reply:true,source:{feature:"automation",id:"run-1"}});

it("says what a notice is about, also after a restart, and a new place is no news", async () => {
    const s = await server(), about = {run:"run-1"}, first = question();
    const id = s.inbox.raise(first);
    await s.call("inboxRead",{ids:[id]});
    s.inbox.raise({...first,about});
    expect(await s.list()).toMatchObject([{id,revision:1,read:true,about}]);
    expect(await (await server()).list()).toMatchObject([{id,about}]);
});

it("one key updates one notice, an outdated answer is refused and a repeated answer is delivered once", async () => {
    const handle = vi.fn();
    const s = await server(inbox => inbox.onAnswer("automation",handle));
    const id = s.inbox.raise(question());
    expect(s.inbox.raise(question())).toBe(id);
    const [before] = await s.list();
    s.inbox.raise({...question(),text:"Which release?"});
    const rows = await s.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id,revision:2,text:"Which release?"});
    await expect(s.reply(before,{choice:"a"})).rejects.toMatchObject({code:"changed"});
    await expect(s.reply(rows[0],{choice:"zzz"})).rejects.toMatchObject({code:"invalid"});
    const request = randomUUID();
    await s.reply(rows[0],{choice:"b",text:"now"},request);
    await s.reply(rows[0],{choice:"b",text:"now"},request);
    await expect(s.reply(rows[0],{choice:"a"})).rejects.toMatchObject({code:"changed"});
    await vi.waitFor(async () => expect((await s.list())[0].state).toBe("delivered"));
    expect(handle.mock.calls.map(c => c[0])).toEqual([{notice:id,id:"run-1",choice:"b",text:"now"}]);
    expect(file()).not.toMatch(/SECRET|Which release|"now"/);
    expect(JSON.stringify(s.events.since(0))).not.toMatch(/SECRET|Branch|Which|now"/);
});

it("an answer that was stored before the server ended is delivered once by the next server", async () => {
    const first = await server(); // the feature that asked is not there
    first.inbox.raise(question());
    const [row] = await first.list();
    await first.reply(row,{text:"use main"});
    expect((await first.list())[0].state).toBe("answered");
    await first.feature.stop!();
    const handle = vi.fn();
    const second = await server(inbox => inbox.onAnswer("automation",handle));
    await vi.waitFor(async () => expect((await second.list())[0]).toMatchObject({state:"delivered",read:true}));
    await second.feature.stop!();
    await server(inbox => inbox.onAnswer("automation",handle));
    await new Promise(next => setTimeout(next,30));
    expect(handle).toHaveBeenCalledTimes(1);
});

it.each([["done","delivered",0],["not-done","delivered",1],[undefined,"unconfirmed",0]] as const)("a server lost in the middle of a delivery: reconcile %s ends as %s", async (known,state,calls) => {
    const first = await server(inbox => inbox.onAnswer("automation",() => new Promise(() => {})));
    first.inbox.raise(question());
    await first.reply((await first.list())[0],{choice:"a"});
    expect((await first.list())[0].state).toBe("delivering");
    const handle = vi.fn();
    const second = await server(inbox => inbox.onAnswer("automation",handle,() => known));
    await vi.waitFor(async () => expect((await second.list())[0].state).toBe(state));
    expect(handle).toHaveBeenCalledTimes(calls);
    if (state !== "unconfirmed") return;
    expect((await second.list())[0].attention).toBe(true);
    await second.call("inboxRedeliver",{id:(await second.list())[0].id});
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
});

it("a failed delivery is tried again, a missing receiver is reported", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval"]});
    try {
        const handle = vi.fn().mockRejectedValueOnce(new Error("busy"));
        const s = await server(inbox => { inbox.onAnswer("automation",handle); inbox.onAnswer("gone",() => { throw Object.assign(new Error("x"),{code:"gone"}); }); });
        s.inbox.raise(question()); s.inbox.raise({...question("other"),source:{feature:"gone",id:"2"}});
        for (const row of await s.list()) await s.reply(row,{choice:"a"});
        await vi.advanceTimersByTimeAsync(6000);
        expect(handle).toHaveBeenCalledTimes(2);
        expect((await s.list()).map(r => r.state)).toEqual(["undelivered","delivered"]);
    } finally { vi.useRealTimers(); }
});

it("the result of an automation waits to be read, and a repeated notice leads to the newest run without being news", async () => {
    const s = await server(), raise = (feature: string, run: string) => s.inbox.raise({key:feature,kind:"completed",title:"요약",text:"세 가지가 바뀌었습니다.",source:{feature,id:"r"},about:{run}});
    raise("agent","1"); const id = raise("automation","1");
    expect((await s.list()).map(n => [n.title,n.attention]).sort()).toEqual([["요약",false],["요약",true]]);
    await s.call("inboxRead",{ids:[id]});
    raise("automation","2");
    expect((await s.list()).find(n => n.id === id)).toMatchObject({read:true,attention:false,about:{run:"2"}});
    await s.feature.stop!();
    expect((await (await server()).list()).find(n => n.id === id)).toMatchObject({about:{run:"2"}});
});

it("closing removes the text, read state survives and old finished notices are dropped", async () => {
    const s = await server();
    s.inbox.raise(question());
    s.inbox.close("q");
    expect(file()).not.toContain("SECRET");
    const id = s.inbox.raise({key:"f",kind:"failed",title:"Failed",source:{feature:"x",id:"1"}});
    await s.call("inboxRead",{ids:[id]});
    await s.feature.stop!();
    const next = await server();
    expect((await next.list()).map(r => [r.state,r.read])).toEqual([["open",true],["closed",false]]);
    for (let i = 0; i < 320; i++) { next.inbox.raise({key:"n" + i,kind:"completed",title:"x",source:{feature:"x",id:"1"}}); next.inbox.close("n" + i); }
    next.inbox.raise(question("kept"));
    expect((await next.list()).length).toBeLessThanOrEqual(302);
});

it("agent question: answered before a restart, picked up once after it", async () => {
    let saved: SavedCoordinator | undefined;
    const make = async () => {
        const host = coordinator(() => () => {},20000,{saved,save:value => { saved = JSON.parse(JSON.stringify(value)); },resume:() => () => {}});
        host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
        return host;
    };
    const one = await make(), agent = one.open("claude");
    one.registry.attention(agent.id,"input","Delete the SECRET-FILE?");
    one.registry.attention(agent.id,"conflict","Two edits in SECRET-FILE");
    const first = await server(undefined,one);
    const asked = (await first.list()).find(r => r.kind === "question")!;
    expect(asked).toMatchObject({text:"Delete the SECRET-FILE?",answerable:true,title:"Claude에서 답변을 기다립니다"});
    await first.reply(asked,{text:"keep it"});
    expect((await first.list()).find(r => r.id === asked.id)!.state).toBe("delivering"); // queued, not read by the agent
    await first.feature.stop!(); one.detach();

    const two = await make();
    expect(two.registry.notifications()).toEqual([]);
    const second = await server(undefined,two);
    // The other question can still be answered, and asking again does not add a second one.
    two.registry.attention(agent.id,"conflict","Two edits in SECRET-FILE");
    const pickup = async () => (await (await fetch("http://127.0.0.1:" + (two.server.address() as {port: number}).port + "/inbox",{method:"POST",headers:{Authorization:"Bearer " + agent.key},body:"{}"})).json()) as {text: string}[];
    await vi.waitFor(() => expect(two.registry.preview(agent.id)).toHaveLength(1));
    expect((await pickup()).map(m => m.text)).toEqual(["keep it"]);
    expect((await second.list()).find(r => r.id === asked.id)!.state).toBe("delivered");
    expect(await pickup()).toEqual([]);
    const rows = await second.list();
    expect(rows).toHaveLength(2);
    await second.reply(rows.find(r => r.kind === "conflict")!,{text:"mine"});
    two.close(agent.id); // ends without reading it
    await vi.waitFor(async () => expect((await second.list()).map(r => r.state).sort()).toEqual(["delivered","undelivered"]));
    expect(file()).not.toMatch(/SECRET|keep it|mine/);
});

it("keeps the question of a running session whose coordinator lost its records, until that session ended", async () => {
    const one = coordinator(() => () => {}), agent = one.open("claude");
    one.registry.attention(agent.id,"input","Which branch?");
    const first = await server(undefined,one);
    expect(await first.list()).toHaveLength(1);
    await first.feature.stop!(); one.detach();
    let state = "running", answers = false;
    const sessions = {list:async () => { if (!answers) throw new Error("no answer"); return {sessions:[{id:agent.id,source:"ccc",state,refs:{}}]}; }};
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    try {
        const second = await server(undefined,coordinator(() => () => {}),{sessions});
        const row = async () => { await vi.advanceTimersByTimeAsync(20000); await new Promise(next => setTimeout(next,20)); return (await second.list())[0]; };
        expect(await row()).toMatchObject({state:"open",text:"Which branch?"});
        answers = true;
        expect(await row()).toMatchObject({state:"open"});
        // The same server sees the end, which can be any time later.
        expect(await row()).toMatchObject({state:"open"});
        state = "exited";
        expect(await row()).toMatchObject({state:"closed"});
    } finally { vi.useRealTimers(); }
});

it("finished jobs and lost sessions become one notice each, and a helper is shown only when its CLI reports it", async () => {
    let done: ((ok: boolean, text: string) => void) | undefined;
    const host = coordinator((_k,_p,_t,finish) => { done = finish; return () => {}; });
    const s = await server(undefined,host);
    const job = await host.registry.adopt(undefined,{provider:"codex",task:"task"});
    done!(false,"SECRET result");
    s.events.publish({type:"session.ended",project,session:job,data:{known:false}});
    await vi.waitFor(async () => expect(await s.list()).toHaveLength(1));
    const other = randomUUID();
    s.events.publish({type:"session.ended",project,session:other,data:{known:false}});
    s.events.publish({type:"session.ended",project,session:randomUUID(),data:{known:true,exitCode:1}});
    await vi.waitFor(async () => expect((await s.list()).map(r => r.kind)).toEqual(["unknown","failed"]));
    // The next look at the jobs, one second later, adds nothing.
    await new Promise(next => setTimeout(next,1200));
    expect((await s.list()).map(r => r.kind)).toEqual(["unknown","failed"]);
    expect(file()).not.toContain("SECRET");
    const agent = host.registry.open("claude");
    expect(host.registry.list().find(x => x.id === agent)).not.toHaveProperty("subagents");
    host.registry.subagent(agent,"h1","Explore","running");
    expect(host.registry.list().find(x => x.id === agent)).toMatchObject({subagents:[{id:"h1",type:"Explore",state:"running"}]});
    host.registry.subagent(agent,"h1","Explore","ended");
    expect(host.registry.list().find(x => x.id === agent)).toMatchObject({subagents:[{state:"ended"}]});
});

it("a job whose end nobody saw is not told as a failure", async () => {
    let done: ((ok: boolean | undefined, text: string) => void) | undefined;
    const host = coordinator((_k,_p,_t,finish) => { done = finish; return () => {}; }), s = await server(undefined,host);
    await host.registry.adopt(undefined,{provider:"claude",task:"task"});
    done!(undefined,jobWords.lost);
    expect(await s.list()).toMatchObject([{kind:"unknown",title:"Claude 작업 · 상태 미확인",attention:true}]);
    expect(await s.call("inboxResult",{id:(await s.list())[0].id})).toEqual({result:"작업이 어떻게 됐는지 알 수 없습니다. 다시 맡기기 전에 바뀐 파일을 확인하세요."});
    await s.feature.stop!();
    expect(await (await server()).list()).toMatchObject([{kind:"unknown"}]);
});

it("the integration's own notices: one per issue, told again only when the reason changes, closed without an answer", async () => {
    const s = await server(), notice = (text: string) => ({key:"integration:r1",kind:"question" as const,title:"AB-1 시작 대기",text,source:{feature:"integration",id:"r1"},project});
    const id = s.inbox.raise(notice("매핑이 없습니다."));
    s.inbox.raise(notice("매핑이 없습니다."));
    expect(await s.list()).toMatchObject([{id,revision:1,answerable:false,attention:true}]);
    await expect(s.reply((await s.list())[0],{text:"x"})).rejects.toMatchObject({code:"invalid"});
    await s.call("inboxRead",{ids:[id]});
    s.inbox.raise(notice("매핑이 없습니다."));
    expect((await s.list())[0].attention).toBe(false);
    s.inbox.raise(notice("매핑이 여러 개입니다."));
    expect(await s.list()).toMatchObject([{id,revision:2,read:false,attention:true}]);
    s.inbox.close("integration:r1"); s.inbox.close("integration:r1");
    expect(await s.list()).toMatchObject([{state:"closed"}]);
    expect(file()).not.toContain("매핑이");
});

it.runIf(process.platform !== "win32")("the helper hook of Claude reports only what the CLI announced", async () => {
    const host = coordinator(() => () => {});
    await server(undefined,host);
    host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
    const agent = host.open("claude"), url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
    const args = nativeArguments("claude",url), hooks = JSON.parse(args[args.indexOf("--settings") + 1]).hooks;
    const run = (event: string, payload: object) => new Promise<string>((done,fail) => {
        const child = execFile("/bin/sh",["-c",hooks[event][0].hooks[0].command],{env:{CCC_AGENT_KEY:agent.key,CCC_AGENT_URL:url}},(error,out) => error ? fail(error) : done(out));
        child.stdin!.end(JSON.stringify({hook_event_name:event,...payload}));
    });
    // Without output the hook cannot influence the conversation.
    expect(await run("SubagentStart",{agent_id:"a1",agent_type:"Explore",prompt:"SECRET"})).toBe("");
    expect(host.registry.list()[0].subagents).toEqual([{id:"a1",type:"Explore",state:"running"}]);
    await run("SubagentStop",{agent_id:"a1",agent_type:"Explore",last_assistant_message:"SECRET"});
    expect(await run("SubagentStop",{unexpected:true})).toBe("");
    expect(host.registry.list()[0].subagents).toEqual([{id:"a1",type:"Explore",state:"ended"}]);
});

it("a question and the end of a job are stored before anyone hears about them", async () => {
    let done: ((ok: boolean, text: string) => void) | undefined;
    const saves: string[] = [], host = coordinator((_k,_p,_t,finish) => { done = finish; return () => {}; },20000,{save:v => { saves.push(v.sessions.map(s => s.phase).join() + ":" + stored()); },resume:() => () => {}});
    const stored = () => { try { return (file().match(/"kind"/g) ?? []).length; } catch { return 0; } };
    const s = await server(undefined,host);
    host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
    const agent = host.registry.open("claude");
    host.registry.attention(agent,"input","Which branch?");
    expect(stored()).toBe(1); // no time passed: the server may end right here
    await host.registry.adopt(undefined,{provider:"codex",task:"task"});
    done!(true,"ok");
    expect(stored()).toBe(2);
    expect(saves.filter(x => x.includes("completed"))[0]).toBe("open,completed:2");
    await s.feature.stop!(); host.detach();
    const next = await server();
    expect((await next.list()).map(r => r.kind).sort()).toEqual(["completed","question"]);
});

it("an agent hears that its question could not be stored, and may ask again", async () => {
    const host = coordinator(() => () => {}), s = await server(undefined,host), agent = host.registry.open("claude"), path = join(home,".ccc/server/inbox/notices.json");
    s.inbox.raise(question());
    const before = file();
    writeFileSync(path,"{");
    expect(() => host.registry.attention(agent,"input","Now?")).toThrow();
    expect(host.registry.notifications()).toEqual([]);
    writeFileSync(path,before);
    host.registry.attention(agent,"input","Now?");
    expect((await s.list()).map(r => r.text)).toContain("Now?");
});

/** The real rules over a list in memory, so that thousands of notices take no time. */
function memory(more: Partial<InboxPorts> = {}) {
    let notices: Notice[] = [], writes = 0, id = 0;
    const later: (() => void)[] = [], marked: number[] = [];
    const update = <T>(change: (list: Notice[]) => T): T => { const next = structuredClone(notices), result = change(next); if (JSON.stringify(next) !== JSON.stringify(notices)) writes++; notices = next; return result; };
    const inbox = createInbox({store:{read:() => structuredClone(notices),update},now:() => 1,id:() => "n" + ++id,changed() {},marked:(_p,count) => { marked.push(count); },
        later:(_ms,task) => { later.push(task); },refuse:(code,message) => Object.assign(new Error(message),{code}),report() {},...more});
    return {inbox,later,marked,update,writes:() => writes};
}

it("marking a thousand notices is one write and one event for each project", () => {
    const {inbox,marked,update,writes} = memory();
    update(list => { for (let i = 0; i < 1000; i++) list.push({id:"x" + i,key:"k" + i,kind:"question",reply:true,title:"t",source:{feature:"f",id:""},at:0,revision:1,read:false,state:"open",project:"p" + i % 2}); });
    const before = writes();
    inbox.markRead(inbox.list().map(n => n.id));
    expect(writes() - before).toBe(1);
    expect(marked).toEqual([500,500]);
    expect(inbox.list().every(n => n.read)).toBe(true);
});

it("notices that nobody touched stay bounded, and one session cannot push out what others say", () => {
    const {inbox} = memory(), raise = (key: string, kind: Notice["kind"], origin?: string) => inbox.raise({key,kind,title:"x",source:{feature:"agent",id:key},...(origin ? {origin} : {})});
    raise("early","failed"); inbox.raise({key:"asked",kind:"question",reply:true,title:"?",source:{feature:"agent",id:"q"}});
    for (let i = 0; i < 1200; i++) raise("c" + i,"completed");
    expect(inbox.list().filter(n => n.kind === "completed")).toHaveLength(300);
    for (let i = 0; i < 900; i++) raise("f" + i,"failed","flood");
    const failed = inbox.list().filter(n => n.kind === "failed").map(n => n.key);
    expect(failed).toHaveLength(21);
    expect([failed[0],failed.at(-1)]).toEqual(["early","f899"]);
    const list = Array.from({length:3000},(_,i) => ({id:"" + i,key:"" + i,kind:"failed",title:"",source:{feature:"",id:""},at:i,revision:1,read:false,state:"open"}) as Notice);
    prune(list);
    expect(list).toHaveLength(700);
    expect(inbox.list().some(n => n.key === "asked")).toBe(true);
});

it("a plugin cannot push out what other features say", async () => {
    const {inbox} = memory(), from = (key: string, kind: Notice["kind"]) => inbox.raise({key,kind,title:"x",source:{feature:"session",id:key}});
    from("broken","failed");
    from("done","completed");
    const run = coreOperations({projects:{},sessions:{},services:{inbox}} as never,async () => undefined), plugin = {name:"test.loud",permissions:["notice.write"]} as never;
    for (let i = 0; i < 750; i++) for (const kind of ["failed","completed"]) await run(plugin,"notices.raise",{key:kind + i,kind,title:"x"});
    const keys = inbox.list().map(n => n.key);
    expect(keys).toEqual(expect.arrayContaining(["broken","done","plugin:test.loud:failed749","plugin:test.loud:completed749"]));
    expect(keys).toHaveLength(2 + 20 + 100);
});

it("an answer that was taken is not handed over again when only its record failed", async () => {
    let fail = true;
    const base = memory(), handle = vi.fn();
    const {inbox} = base, broken = memory({store:{read:() => inbox.list(),update<T>(change: (list: Notice[]) => T) {
        return base.update(list => { const result = change(list); if (fail && list.some(n => n.state === "delivered")) { fail = false; throw Object.assign(new Error("full"),{code:"ENOSPC"}); } return result; });
    }}});
    broken.inbox.onAnswer("automation",handle); broken.inbox.start();
    const id = broken.inbox.raise(question());
    broken.inbox.answer({id,request:"r",revision:1,choice:"a"});
    await vi.waitFor(() => expect(broken.later).toHaveLength(1));
    expect(inbox.list()[0].state).toBe("delivering");
    broken.later[0]();
    await vi.waitFor(() => expect(inbox.list()[0].state).toBe("delivered"));
    expect(handle).toHaveBeenCalledTimes(1);
});

it("a session that broke down or got lost is told once, also after a restart, and one the user ended is not", async () => {
    type S = {id: string; source: "ccc"; title: string; state: string; mode: string; completed: boolean; exitCode?: number; refs: {runtime: string}};
    const make = (title: string, more: Partial<S> = {}): S => ({id:randomUUID(),source:"ccc",title,state:"running",mode:"pty",completed:false,refs:{runtime:"claude"},...more});
    const crashed = make("Claude 1"), stopped = make("Claude 2"), shell = make("Shell 3",{refs:{runtime:"shell"}}), job = make("Task 4",{mode:"pipe"}), left = make("Codex 5"), quit = make("Claude 6");
    const listed = [crashed,stopped,shell,job,left,quit], more = {projects:{list:() => [{id:project,checkouts:[]}]},sessions:{list:async () => ({sessions:structuredClone(listed)})}};
    const first = await server(undefined,undefined,more), end = (s: S, exitCode: number, known = true) => { Object.assign(s,{state:"exited",exitCode}); first.events.publish({type:"session.ended",project,session:s.id,data:{known,exitCode}}); };
    listed.splice(listed.indexOf(stopped),1); end(stopped,143);
    // Ended together with its container, as the user agreed.
    const agreed = make("Codex 8"); listed.push(agreed);
    first.events.publish({type:"environment.ending",project,data:{sessions:[agreed.id]}}); end(agreed,137);
    // The container could not be stopped after all, and the session broke down later.
    const spared = make("Codex 9"); listed.push(spared);
    first.events.publish({type:"environment.ending",project,data:{sessions:[spared.id]}});
    first.events.publish({type:"environment.changed",project,data:{state:"failed"}}); end(spared,4);
    const more9 = "Codex 9 · 오류로 종료됨 (코드 4)";
    await vi.waitFor(async () => expect((await first.list()).map(r => r.title)).toEqual([more9]));
    end(crashed,3); end(shell,1); end(job,1); end(quit,130);
    const removed = randomUUID(); first.events.publish({type:"session.ended",project,session:removed,data:{known:false}});
    await vi.waitFor(async () => expect((await first.list()).map(r => r.title)).toEqual(expect.arrayContaining(["Claude 1 · 오류로 종료됨 (코드 3)",more9])));
    expect(await first.list()).toHaveLength(2);
    const late = make("Claude 7"); listed.push(late);
    first.events.publish({type:"session.started",project,session:late.id});
    await first.feature.stop!();
    // The computer was restarted: no server saw this.
    Object.assign(left,{state:"lost"}); Object.assign(late,{state:"exited",exitCode:9});
    const second = await server(undefined,undefined,more), titles = async () => (await second.list()).map(r => r.title).sort();
    const all = ["Claude 1 · 오류로 종료됨 (코드 3)","Claude 7 · 오류로 종료됨 (코드 9)","Codex 5 · 연결 유실",more9];
    expect(await titles()).toEqual(all);
    await second.feature.stop!();
    const third = await server(undefined,undefined,more);
    expect((await third.list()).map(r => r.title).sort()).toEqual(all);
});

it("what happened in a project goes with it when it is archived, and is back with it", async () => {
    const other = randomUUID(), projects = [{id:project,archived:false,checkouts:[]},{id:other,archived:false,checkouts:[]}];
    const s = await server(undefined,undefined,{projects:{list:(all = false) => projects.filter(p => all || !p.archived)}});
    const heard: unknown[] = [], put = (archived: boolean) => { projects[0].archived = archived; s.events.publish({type:"project.changed",project}); };
    const waiting = async () => { const {notices,attention} = await s.call("inboxList") as {notices: Row[]; attention: number}; return [notices.filter(n => n.attention).map(n => n.title).sort(),attention]; };
    const raise = (key: string, of: string) => s.inbox.raise({key,kind:"unknown",project:of,title:key,source:{feature:"session",id:key}});
    raise("lost",project); raise("lost elsewhere",other);
    s.inbox.raise({...question(),project});
    s.events.subscribe(e => { if (e.type === "inbox.changed") heard.push(e.project); });
    expect(await waiting()).toEqual([["Branch","lost","lost elsewhere"],3]);
    put(true);
    // An agent that still runs there waits for the answer.
    expect(await waiting()).toEqual([["Branch","lost elsewhere"],2]);
    expect(await s.list()).toHaveLength(3);
    s.events.publish({type:"project.changed",project});
    expect(heard).toEqual([project]);
    put(false);
    expect(await waiting()).toEqual([["Branch","lost","lost elsewhere"],3]);
    expect(heard).toEqual([project,project]);
});

it("a crash is told by this server or the next one if the list of sessions could not be read", async () => {
    const crashed = {id:randomUUID(),source:"ccc",title:"Claude 1",state:"running",mode:"pty",completed:false,refs:{runtime:"claude"}} as Record<string,unknown>;
    let read = async () => ({sessions:[structuredClone(crashed)]});
    const list = read, more = {projects:{list:() => [{id:project,checkouts:[]}]},sessions:{list:() => read()}}, saved = () => readFileSync(join(home,".ccc/server/inbox/sessions.json"),"utf8");
    const crash = (s: {events: ReturnType<typeof createEvents>}) => { Object.assign(crashed,{state:"exited",exitCode:3}); s.events.publish({type:"session.ended",project,session:crashed.id as string,data:{known:true,exitCode:3}}); };
    const told = [{kind:"failed",title:"Claude 1 · 오류로 종료됨 (코드 3)"}];
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    try {
        const first = await server(undefined,undefined,more);
        read = async () => { throw new Error("busy"); };
        crash(first);
        await vi.waitFor(() => expect(first.reported).toHaveLength(1));
        expect([await first.list(),saved().includes(crashed.id as string)]).toEqual([[],true]);
        read = list; vi.advanceTimersByTime(20000);
        await vi.waitFor(async () => expect(await first.list()).toMatchObject(told));
        await vi.waitFor(() => expect(saved()).not.toContain(crashed.id));
        await first.feature.stop!();
        // The server ends while the list is being read.
        Object.assign(crashed,{id:randomUUID(),state:"running",exitCode:undefined});
        const second = await server(undefined,undefined,more);
        read = () => new Promise(() => {}); crash(second); await second.feature.stop!();
        read = list;
        const third = await server(undefined,undefined,more);
        expect(await third.list()).toMatchObject([...told,...told]);
        expect(saved()).not.toContain(crashed.id);
    } finally { vi.useRealTimers(); }
});

it("the next conflict of the same rebase is told again, also if nobody saw the step between", async () => {
    const box = gitSandbox();
    try {
        const f = box.feature(), commit = (text: string) => { box.put("f",text); box.git("add","-A"); box.git("commit","-qm",text.trim()); };
        commit("base\n"); box.git("switch","-qc","side"); commit("side 1\n"); commit("side 2\n"); box.git("switch","-q","main"); commit("main\n"); box.git("switch","-q","side");
        const s = await server(undefined,undefined,{projects:f.projects,services:f.services,sessions:{list:async () => ({sessions:[]})}}), look = () => { s.events.publish({type:"git.changed"}); return looked; };
        const conflicts = async () => (await s.list()).map(n => [n.state,n.attention]), next = (text: string) => { box.put("f",text); box.git("add","f"); expect(() => box.git("-c","core.editor=true","rebase","--continue")).toThrow(); };
        expect(() => box.git("rebase","main")).toThrow(); await look();
        expect(await conflicts()).toEqual([["open",true]]);
        await s.call("inboxRead",{ids:[(await s.list())[0].id]});
        await look(); expect(await conflicts()).toEqual([["open",false]]);
        next("both\n"); await look();
        expect(await conflicts()).toEqual([["open",true],["closed",false]]);
        // Resolved and not continued yet: there is nothing left to do about this conflict.
        box.put("f","done\n"); box.git("add","f"); await look();
        expect(await conflicts()).toEqual([["closed",false],["closed",false]]);
        await s.feature.stop!();
    } finally { box.close(); }
});

it("the next conflict is told also when the resolved commit became empty and HEAD stayed", async () => {
    const box = gitSandbox();
    try {
        const f = box.feature(), commit = (file: string, text: string) => { box.put(file,text); box.git("add","-A"); box.git("commit","-qm",text.trim()); };
        commit("f","base\n"); commit("g","base g\n"); box.git("switch","-qc","side"); commit("f","side f\n"); commit("g","side g\n");
        box.git("switch","-q","main"); commit("f","main f\n"); commit("g","main g\n"); box.git("switch","-q","side");
        const s = await server(undefined,undefined,{projects:f.projects,services:f.services,sessions:{list:async () => ({sessions:[]})}}), look = () => { s.events.publish({type:"git.changed"}); return looked; };
        const conflicts = async () => (await s.list()).map(n => [n.state,n.attention]);
        expect(() => box.git("rebase","main")).toThrow(); await look();
        expect(await conflicts()).toEqual([["open",true]]);
        await s.call("inboxRead",{ids:[(await s.list())[0].id]});
        await look(); expect(await conflicts()).toEqual([["open",false]]);
        const head = box.git("rev-parse","HEAD");
        box.put("f","main f\n"); box.git("add","f"); expect(() => box.git("-c","core.editor=true","rebase","--continue")).toThrow();
        expect([box.git("rev-parse","HEAD"),box.git("diff","--name-only","--diff-filter=U")]).toEqual([head,"g"]);
        await look();
        expect(await conflicts()).toEqual([["open",true],["closed",false]]);
        await s.feature.stop!();
    } finally { box.close(); }
});

it("a merge that stops at a conflict is one notice until the merge is over, whoever runs it", async () => {
    const box = gitSandbox();
    try {
        const f = box.feature(), commit = (text: string) => { box.put("f",text); box.git("add","-A"); box.git("commit","-qm",text.trim()); };
        commit("base\n"); box.git("switch","-qc","side"); commit("side\n"); box.git("switch","-q","main"); commit("main\n");
        const s = await server(undefined,undefined,{projects:f.projects,services:f.services,sessions:{list:async () => ({sessions:[]})}});
        const inbox = f.services.inbox!, list = s.list, look = () => { s.events.publish({type:"git.changed"}); return looked; };
        expect(inbox).toBeDefined();
        await looked; expect(await list()).toEqual([]);
        expect(() => box.git("merge","side")).toThrow(); // another program
        await look();
        expect(await list()).toMatchObject([{kind:"conflict",state:"open",title:"app: 병합 중 충돌이 생겼습니다",checkout:f.base.checkout,attention:true,answerable:false}]);
        await look(); expect(await list()).toHaveLength(1);
        box.git("merge","--abort"); await look();
        expect((await list())[0].state).toBe("closed");
        await s.feature.stop!();
    } finally { box.close(); }
});

it("reports of helpers are bounded, and only messages of agents count as an exchange", () => {
    const {registry} = coordinator(() => () => {}), agent = registry.open("claude"), other = registry.open("codex");
    for (let i = 0; i < 5000; i++) registry.subagent(agent,"h" + i,"Explore","running");
    const helpers = registry.list().find(s => s.id === agent)!.subagents!;
    expect(helpers).toHaveLength(64);
    expect(helpers.at(-1)!.id).toBe("h4999");
    registry.link(agent,other,true);
    registry.send(undefined,agent,"from the user");
    expect(registry.exchanges()).toEqual([]);
    registry.send(agent,other,"hello"); registry.send(other,agent,"hi");
    const [from,to] = [agent,other].sort();
    expect(registry.exchanges()).toEqual([{from,to}]);
});

it("reads the stored notices only when a coordinator has something new to say", async () => {
    const {inbox} = memory(), list = vi.spyOn(inbox,"list");
    const hosts = ["one","two","three"].map(project => ({project,registry:coordinator(() => () => {}).registry}));
    const asking = hosts[0].registry.open("claude"), notices = agentNotices(inbox,() => hosts,async () => true);
    notices.poll();
    const id = hosts[0].registry.attention(asking,"input","Which?");
    notices.poll();
    expect(inbox.list().map(n => n.state)).toEqual(["open"]);
    list.mockClear();
    for (let i = 0; i < 5; i++) notices.poll();
    expect(list).not.toHaveBeenCalled();
    // Answered through another view.
    hosts[0].registry.respond(id,"main");
    notices.poll();
    expect(list).toHaveBeenCalledTimes(1);
    expect(inbox.list().map(n => n.state)).toEqual(["closed"]);
    list.mockClear();
    notices.poll();
    expect(list).not.toHaveBeenCalled();
    notices.stop();
});

it("starts Git for a folder only while something in it may be unfinished", async () => {
    const box = gitSandbox();
    try {
        const f = box.feature(), commit = (text: string) => { box.put("f",text); box.git("add","-A"); box.git("commit","-qm",text.trim()); };
        commit("base\n"); box.git("switch","-qc","side"); commit("side\n"); box.git("switch","-q","main"); commit("main\n");
        const {inbox} = memory(), asked = vi.fn(f.services.git!.unfinished!);
        const context = {projects:f.projects,services:{git:{...f.services.git!,unfinished:asked}}} as unknown as FeatureContext;
        const check = conflictNotices(inbox,context,() => true);
        await check();
        expect(asked).not.toHaveBeenCalled();
        expect(() => box.git("merge","side")).toThrow();
        await check();
        expect([asked.mock.calls.length,inbox.list().map(n => n.state)]).toEqual([1,["open"]]);
        box.git("merge","--abort");
        await check();
        expect([asked.mock.calls.length,inbox.list().map(n => n.state)]).toEqual([1,["closed"]]);
        // A further worktree has a file instead of the Git folder, and its own state.
        const root = f.projects.resolve(f.base.project).checkout.path, tree = join(home,"tree");
        box.git("worktree","add","-q",tree,"side");
        mkdirSync(join(tree,"sub"));
        expect([tree,join(tree,"sub"),root,home].map(maybeUnfinished)).toEqual([false,false,false,undefined]);
        expect(() => box.git("-C",tree,"cherry-pick","main")).toThrow();
        expect([join(tree,"sub"),root].map(maybeUnfinished)).toEqual([true,false]);
        rmSync(join(tree,".git")); // Git hides it on Windows, and there no hidden file is created anew.
        writeFileSync(join(tree,".git"),"unclear");
        expect(maybeUnfinished(tree)).toBe(true);
        // Windows CRLF .git file pointing to a clean gitdir must NOT be treated as unfinished.
        const cleanDir = join(home,"crlf-clean-gitdir");
        mkdirSync(cleanDir,{recursive:true});
        writeFileSync(join(tree,".git"),`gitdir: ${cleanDir}\r\n`);
        expect(maybeUnfinished(tree)).toBe(false);
    } finally { box.close(); }
});

it.each(["gone","invalid","conflict","no-channel","unknown-session"])("does not repeat an answer that its receiver refuses as %s, and says so", async code => {
    const {inbox,later} = memory(), handle = vi.fn(() => { throw Object.assign(new Error("x"),{code}); });
    inbox.onAnswer("automation",handle); inbox.start();
    inbox.answer({id:inbox.raise(question()),request:"r",revision:1,choice:"a"});
    await vi.waitFor(() => { expect(inbox.list()[0]).toMatchObject({state:"undelivered",read:false}); });
    expect([handle.mock.calls.length,later.length]).toEqual([1,0]);
});

it("refuses a choice with more text than one answer can carry before it is stored", () => {
    const {inbox} = memory(), id = inbox.raise(question()), answer = (length: number) => inbox.answer({id,request:"r",revision:1,choice:"a",text:"x".repeat(length)});
    expect(() => answer(maximumAnswer - 1)).toThrow("1자 깁니다"); expect(inbox.list()[0].state).toBe("open");
    expect(answer(maximumAnswer - 2)).toBe("answered");
});

it("tells the end of sessions that outlived the end of their container, and of no others", async () => {
    const make = (title: string, profile: string) => ({id:randomUUID(),source:"ccc",title,state:"running",mode:"pty",completed:false,refs:{runtime:"claude",cwdRef:"c1",profile}} as Record<string,unknown> & {id: string});
    const ended = make("Claude 1","default"), spared = make("Claude 2","work"), listed = [ended,spared];
    const s = await server(undefined,undefined,{projects:{list:() => [{id:project,checkouts:[]}]},sessions:{list:async () => ({sessions:structuredClone(listed)})}});
    const end = (one: typeof ended) => { Object.assign(one,{state:"exited",exitCode:4,endedAt:Date.now()}); s.events.publish({type:"session.ended",project,session:one.id,data:{known:true,exitCode:4}}); };
    s.events.publish({type:"environment.ending",project,data:{sessions:listed.map(l => l.id)}});
    // Nobody knows whether the container of this profile ended. Its session goes on, and breaks down at once.
    s.events.publish({type:"environment.changed",project,data:{state:"unconfirmed",checkout:"c1",profile:"work"}});
    end(ended); end(spared);
    await vi.waitFor(async () => expect(await s.list()).toMatchObject([{title:"Claude 2 · 오류로 종료됨 (코드 4)"}]));
    await new Promise(done => setTimeout(done,50)); expect(await s.list()).toHaveLength(1);
});
