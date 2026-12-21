import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { nativeArguments } from "../agent/adapters/native.js";
import { createInboxFeature } from "../inbox/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { InboxService } from "../server/presentation/services.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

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
async function server(setup?: (inbox: InboxService) => void, agents?: Coordinator) {
    const reported: unknown[] = [], events = createEvents(Date.now,e => reported.push(e)), services: {inbox?: InboxService} = {};
    const context = {events,services,report:(e: unknown) => reported.push(e),agents:() => agents ? [{project,registry:agents.registry}] : []} as unknown as FeatureContext;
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
    await vi.waitFor(async () => expect((await second.list()).map(r => r.state).sort()).toEqual(["delivered","undelivered"]),{timeout:3000});
    expect(file()).not.toMatch(/SECRET|keep it|mine/);
});

it("finished jobs and lost sessions become one notice each, and a helper is shown only when its CLI reports it", async () => {
    let done: ((ok: boolean, text: string) => void) | undefined;
    const host = coordinator((_k,_p,_t,finish) => { done = finish; return () => {}; });
    const s = await server(undefined,host);
    const job = host.registry.spawn(undefined,"codex","task");
    done!(false,"SECRET result");
    s.events.publish({type:"session.ended",project,session:job,data:{known:false}});
    await vi.waitFor(async () => expect(await s.list()).toHaveLength(1),{timeout:3000});
    const other = randomUUID();
    s.events.publish({type:"session.ended",project,session:other,data:{known:false}});
    s.events.publish({type:"session.ended",project,session:randomUUID(),data:{known:true,exitCode:1}});
    await new Promise(next => setTimeout(next,1200));
    const rows = await s.list();
    expect(rows.map(r => r.kind)).toEqual(["failed","failed"]);
    expect(file()).not.toContain("SECRET");
    const agent = host.registry.open("claude");
    expect(host.registry.list().find(x => x.id === agent)).not.toHaveProperty("subagents");
    host.registry.subagent(agent,"h1","Explore","running");
    expect(host.registry.list().find(x => x.id === agent)).toMatchObject({subagents:[{id:"h1",type:"Explore",state:"running"}]});
    host.registry.subagent(agent,"h1","Explore","ended");
    expect(host.registry.list().find(x => x.id === agent)).toMatchObject({subagents:[{state:"ended"}]});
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
