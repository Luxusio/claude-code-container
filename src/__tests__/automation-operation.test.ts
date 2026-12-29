import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AutomationStep, AutomationTrigger, StepResult } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { Definition, StepDefinition } from "../automation/domain/rule.js";
import { status } from "../automation/domain/run.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { projectsFile } from "../project/adapters/store.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { sessionApi } from "../server/presentation/api.js";
import type { InboxAnswer, InboxService, NewNotice } from "../server/presentation/services.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real engine, storage and rules. Stand-ins: sessions, Inbox, Git and the plugin `fake`. */
type Session = {id: string; project: string; state: string; completed: boolean; requestId?: string; parent?: string; refs: {runtime: string; cwdRef: string; checkouts: string[]}};
let home: string, clock: number, project: string, checkout: string, other: string;
let context: FeatureContext, sessions: Session[], notices: Map<string,NewNotice>, raised: NewNotice[];
let answer: Parameters<InboxService["onAnswer"]>[1], reconcile: NonNullable<Parameters<InboxService["onAnswer"]>[2]>;
let execute: ReturnType<typeof vi.fn<AutomationStep["execute"]>>, lookup: ReturnType<typeof vi.fn<NonNullable<AutomationStep["reconcile"]>>>, cancel: ReturnType<typeof vi.fn<NonNullable<AutomationStep["cancel"]>>>;
let emit: Parameters<AutomationTrigger["watch"]>[1], watched = 0;
const report = vi.fn(), servers: ReturnType<typeof createAutomations>[] = [];

/** Publishes its start before it returns, as the real server does. */
function open(requestId?: string, parent?: string, at = checkout) {
    if (sessions.length >= 30) throw Object.assign(new Error("Stop an open terminal first."),{code:"limit"});
    const s: Session = {id:randomUUID(),project,state:"running",completed:false,requestId,parent,refs:{runtime:"shell",cwdRef:at,checkouts:[at]}};
    sessions.push(s);
    context.events.publish({type:"session.started",project,session:s.id,data:{runtime:"shell",checkouts:[at],...(requestId ? {requestId} : {}),...(parent ? {parent} : {})}});
    return s;
}
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    for (const name of ["app","other"]) mkdirSync(join(home,name));
    const projects = nativeProjects();
    ({project:{id:project},checkout:{id:checkout}} = projects.open(join(home,"app")));
    projects.trust(project,true);
    other = projects.connect(project,join(home,"other")).checkouts[1].id;
    clock = Date.parse("2026-12-21T00:00:00Z");
    sessions = []; notices = new Map(); raised = []; watched = 0;
    execute = vi.fn<AutomationStep["execute"]>(async () => ({output:{}}));
    lookup = vi.fn<NonNullable<AutomationStep["reconcile"]>>(async () => "not-done");
    cancel = vi.fn<NonNullable<AutomationStep["cancel"]>>(async () => undefined);
    const plugins = localRegistry(), object = {type:"object"};
    plugins.registerBuiltin("fake","1",{
        steps:[{id:"fake/write",title:"",effect:"write",input:object,output:object,execute:(i,c) => execute(i,c),reconcile:(i,c) => lookup(i,c),cancel:(i,c) => cancel(i,c)}],
        triggers:[{id:"fake/issues",title:"",settings:[],output:object,watch(_s,e,_signal,told) { emit = e; watched++; told!(); }}]});
    context = {projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,events:createEvents(() => clock,report),origin:() => "",report,
        sessions:{list:async (p: string) => ({sessions:sessions.filter(s => s.project === p)}),start:async ({requestId,checkout:at}: {requestId: string; checkout?: string}) => open(requestId,undefined,at)} as never,
        services:{contributions:plugins as never,inbox:{raise(n) { notices.set(n.key,n); raised.push(n); return n.key; },close(key) { notices.delete(key); },
            onAnswer(_f,handle,look) { answer = handle; reconcile = look!; }}}};
});
afterEach(async () => {
    for (const s of servers.splice(0)) { s.stop(); await s.engine.idle(); }
    vi.unstubAllEnvs();
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
    rmSync(home,{recursive:true,force:true});
});
async function serve(options?: Parameters<typeof createAutomations>[2]) {
    const s = createAutomations(context,() => clock,options);
    servers.push(s);
    await s.open();
    await s.engine.idle();
    return s;
}
type Server = Awaited<ReturnType<typeof serve>>;
const step = (id: string, type: string, input: StepDefinition["input"] = {}, more: Partial<StepDefinition> = {}): StepDefinition => ({id,type,input,...more});
const shell = (id = "go", input: StepDefinition["input"] = {}) => step(id,"session.start",{runtime:"shell",environment:"local",...input});
const on = (event: string, steps: StepDefinition[], more: Partial<Definition> = {}): Definition => ({trigger:{type:"event",settings:{event}},steps,limit:3,...more});
const manual = (steps: StepDefinition[], more: Partial<Definition> = {}): Definition => ({trigger:{type:"manual",settings:{}},steps,limit:3,...more});
function enable(s: Server, draft: Definition, name = "규칙", within: string | undefined = project) {
    const rule = s.rules.create(randomUUID(),{name,...(within ? {project:within} : {}),draft});
    s.rules.review(rule.id,s.rules.unread(rule,draft).map(u => u.hash));
    s.rules.activate(rule.id,rule.revision);
    s.publishRules();
    return rule.id;
}
async function start(s: Server, rule: string, input = {}) { const {run} = s.start(rule,randomUUID(),input); await s.engine.idle(); clock++; return run; }
const state = (s: Server, run: string) => status(s.run(run)).status;
const runsOf = (s: Server, rule: string) => s.runs.list().filter(r => r.rule === rule);
const later = async (s: Server, ms: number) => { clock += ms; await s.engine.tick(); await s.engine.idle(); };
const settled = async (s: Server) => { for (let i = 0; i < 5; i++) { await new Promise(setImmediate); await s.engine.idle(); } };

it("does not let rules start each other forever through the start, the completion or the children of a session",async () => {
    const s = await serve();
    const own = enable(s,on("session.started",[shell()]));
    open();
    await s.engine.idle();
    expect([sessions.length,runsOf(s,own).length]).toEqual([2,1]);
    const second = enable(s,on("session.started",[shell()]),"둘째");
    open();
    await s.engine.idle();
    // Each rule reacts to the user, and once to the other rule.
    expect(sessions.length).toBeLessThanOrEqual(2 + 5);
    const before = [runsOf(s,own).length,runsOf(s,second).length];
    // A session that delegates: its children belong to the same rules, also after a restart.
    s.stop();
    const next = await serve();
    const [mine] = sessions.filter(x => next.run(runsOf(next,second).at(-1)!.id).activities.go.output && x.id === (runsOf(next,second).at(-1)!.activities.go.output as {session: string}).session);
    const chain = runsOf(next,second).at(-1)!.chain;
    open(undefined,mine.id);
    await next.engine.idle();
    expect(runsOf(next,second)).toHaveLength(before[1]);
    if (chain.includes(own)) expect(runsOf(next,own)).toHaveLength(before[0]);
});

it("takes back what a waiting step queued when the run is cancelled or paused",async () => {
    const s = await serve();
    const rule = enable(s,manual([step("start","fake/write",{issue:"A-1"}),step("after","ask",{question:"?"})]));
    execute.mockResolvedValue({wait:{reason:"limit",key:"issues",question:"자리가 없습니다",cause:"places"}});
    const first = await start(s,rule);
    expect(state(s,first)).toBe("limit");
    s.engine.cancel(first);
    await vi.waitFor(() => expect(s.run(first).activities.start.withdrawn).toBe(true));
    expect(cancel.mock.calls.map(([input,c]) => [input,c.run])).toEqual([[{issue:"A-1"},first]]);

    const second = await start(s,rule);
    s.engine.pause(second);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
    const asked = execute.mock.calls.length;
    await later(s,86400000);
    expect([state(s,second),execute.mock.calls.length]).toEqual(["paused",asked]);
    execute.mockResolvedValueOnce({output:{}});
    s.engine.resume(second);
    await s.engine.idle();
    expect([state(s,second),execute.mock.calls.length]).toEqual(["answer",asked + 1]);
    // A question stays open during a pause.
    s.engine.pause(second); s.engine.resume(second);
    await s.engine.idle();
    expect(state(s,second)).toBe("answer");

    // Cancelled while the step was still queueing.
    let finish = (_: StepResult) => { /* set below */ };
    execute.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const {run:third} = s.start(rule,randomUUID(),{});
    await vi.waitFor(() => expect(s.run(third).activities.start?.state).toBe("started"));
    s.engine.cancel(third);
    await s.engine.idle();
    // At once, and again when nothing more can be queued.
    expect([cancel.mock.calls.length,s.run(third).activities.start.withdrawn]).toEqual([3,undefined]);
    finish({wait:{reason:"limit",key:"issues"}});
    await vi.waitFor(() => expect(s.run(third).activities.start.withdrawn).toBe(true));
    expect(cancel).toHaveBeenCalledTimes(4);

    // The server ends before it could take it back.
    const fourth = await start(s,rule);
    cancel.mockRejectedValueOnce(new Error("offline"));
    s.engine.cancel(fourth);
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    report.mockReset();
    s.stop();
    const next = await serve();
    await vi.waitFor(() => expect(next.run(fourth).activities.start.withdrawn).toBe(true));
    expect(cancel).toHaveBeenCalledTimes(6);
});

it("gives the place of a run away while only a setting is missing, and queues again afterwards",async () => {
    const s = await serve();
    const rule = enable(s,manual([step("start","fake/write",{issue:"{{key}}"}),step("work","ask",{question:"?"})],{limit:1}));
    const mapped = new Set(["B-1"]);
    execute.mockImplementation(async input => mapped.has((input as {issue: string}).issue) ? {output:{}} : {wait:{reason:"time",cause:"setup",key:"m",question:"매핑이 없습니다",until:clock + 300000}});
    const missing = [await start(s,rule,{key:"A-1"}),await start(s,rule,{key:"A-2"})], ready = await start(s,rule,{key:"B-1"});
    expect([...missing,ready].map(r => state(s,r))).toEqual(["time","time","answer"]);
    // Its setting is there now, but the only place is taken.
    mapped.add("A-1");
    await later(s,300000);
    expect([...missing,ready].map(r => state(s,r))).toEqual(["queued","queued","answer"]);
    s.engine.answer(ready,"work#1",{text:"끝"});
    await s.engine.idle();
    expect([...missing,ready].map(r => state(s,r))).toEqual(["answer","queued","done"]);

    // A run that already changed something keeps its place.
    execute.mockImplementation(async (_i,{step}) => step === "one" ? {output:{}} : {wait:{reason:"time",cause:"setup",key:"m",until:clock + 300000}});
    const busy = enable(s,manual([step("one","fake/write"),step("two","fake/write")],{limit:1}));
    expect([state(s,await start(s,busy)),state(s,await start(s,busy))]).toEqual(["time","queued"]);
});

it("offers its rules and runs to the dashboard",async () => {
    const feature = createAutomationFeature(context);
    const run = (name: string, input: object) => feature.actions![name].run(input as never) as Promise<{id: string; revision: number; run: string}>;
    await feature.start!();
    const make = async (name: string, draft: Definition) => { const {id,revision} = await run("automationCreate",{requestId:randomUUID(),name,project,draft}); await run("automationActivate",{rule:id,revision}); return id; };
    const hand = await make("직접",manual([step("ask","ask",{question:"?"})]));
    const event = await make("이벤트",on("session.ended",[step("ask","ask",{question:"?"})]));
    const {automations} = context.services;
    expect(automations!.rules!()).toEqual([{id:hand,title:"직접",enabled:true,project},{id:event,title:"이벤트",enabled:true,project}]);
    const first = (await run("automationStart",{rule:hand,requestId:randomUUID()})).run;
    await new Promise(done => setTimeout(done,5));
    const second = (await run("automationStart",{rule:hand,requestId:randomUUID()})).run;
    await vi.waitFor(() => expect(automations!.runs!(10).map(r => [r.id,r.title,r.state])).toEqual([[second,"직접","answer"],[first,"직접","answer"]]));
    expect(automations!.runs!(1,project)).toMatchObject([{id:second,rule:hand,project}]);
    expect(automations!.runs!(10,randomUUID())).toEqual([]);
    feature.stop!();
});

it("tells the Inbox after a crash whether an answer arrived, and refuses one that nobody receives",async () => {
    const s = await serve();
    const rule = enable(s,manual([step("a","ask",{question:"?"}),step("b","ask",{question:"?"})]));
    const run = await start(s,rule), [question] = notices.values();
    const reply: InboxAnswer = {notice:"n",id:question.source.id,text:"네"};
    expect(await reconcile(reply)).toBe("not-done");
    await answer(reply,() => undefined);
    await s.engine.idle();
    s.stop();
    const next = await serve();
    expect(await reconcile(reply)).toBe("done");
    // The run was answered in the panel, or is over: another answer must not count as delivered.
    expect(await reconcile({...reply,text:"아니요"})).toBe("not-done");
    await expect((async () => answer({...reply,text:"아니요"},() => undefined))()).rejects.toMatchObject({code:"gone"});
    const open = [...notices.values()].at(-1)!;
    next.engine.cancel(run);
    await expect((async () => answer({notice:"n",id:open.source.id,text:"늦음"},() => undefined))()).rejects.toMatchObject({code:"gone"});
    await expect((async () => answer({notice:"n",id:randomUUID() + "|a#1",text:"없음"},() => undefined))()).rejects.toMatchObject({code:"gone"});
});

it("shows one notice for a limit, says what kind it is, and announces a finished run only if asked",async () => {
    let room: {available: true} | {available: false; reason: "login" | "limit"} = {available:false,reason:"login"};
    context.services.accounts = {capacity:async () => room} as never;
    const s = await serve();
    const rule = enable(s,manual([step("go","session.start",{runtime:"claude",environment:"docker"})],{notify:true}));
    const ids = [await start(s,rule),await start(s,rule)];
    expect(status(s.run(ids[0]))).toMatchObject({status:"limit",wait:{cause:"login",account:"login",question:expect.stringContaining("다시 로그인하세요")}});
    expect([...notices.values()]).toMatchObject([{kind:"limit",title:"규칙",text:expect.stringContaining("다시 로그인하세요"),project}]);
    // Looking again neither repeats the notice nor lets the record grow.
    const facts = s.runs.facts(ids[0]).length;
    for (let i = 0; i < 5; i++) await later(s,900000);
    expect([raised.length,s.runs.facts(ids[0]).length]).toEqual([1,facts]);
    room = {available:false,reason:"limit"};
    await later(s,900000);
    expect([...notices.values()].map(n => n.text)).toEqual([expect.stringContaining("한도를 모두 사용했습니다")]);
    s.engine.cancel(ids[1]);
    expect(notices.size).toBe(1);
    room = {available:true};
    context.events.publish({type:"account.changed"});
    await s.engine.idle();
    expect(state(s,ids[0])).toBe("done");
    expect([...notices.values()]).toMatchObject([{kind:"completed",about:{run:ids[0]}}]);
    // The result of the next run takes the place of the one before.
    const again = await start(s,rule);
    expect([...notices.values()]).toMatchObject([{kind:"completed",about:{run:again}}]);
    const quiet = enable(s,manual([step("t","transform",{a:1})]));
    expect(state(s,await start(s,quiet))).toBe("done");
    expect(notices.size).toBe(1);
});

it("waits for room when no further session can be kept or opened, and then starts exactly one",async () => {
    const s = await serve(), rule = enable(s,manual([shell()])), {start:begin} = context.sessions;
    for (const code of ["history-full","limit","restart-needed","busy","owner-not-started","owner-library-missing","undelivered","older-server","owner-unresponsive"]) {
        const before = sessions.length;
        context.sessions.start = async () => { throw Object.assign(new Error("Remove sessions first."),{code}); };
        const run = await start(s,rule);
        expect(status(s.run(run))).toMatchObject({status:"limit",wait:{question:expect.stringContaining("이어서 진행합니다")}});
        expect([...notices.values()]).toMatchObject([{kind:"limit"}]);
        await later(s,60000);
        expect(state(s,run)).toBe("limit");
        context.sessions.start = begin;
        await later(s,60000);
        expect([state(s,run),sessions.length - before,notices.size]).toEqual(["done",1,0]);
    }
});

it("raises a question again that the Inbox could not store",async () => {
    const s = await serve(), inbox = context.services.inbox!, raise = inbox.raise;
    const rule = enable(s,manual([step("a","ask",{question:"?"})]));
    inbox.raise = () => { throw new Error("full"); };
    const run = await start(s,rule);
    expect([state(s,run),s.run(run).activities.a.raised,report.mock.calls.length]).toEqual(["answer",false,1]);
    report.mockReset();
    inbox.raise = raise;
    await later(s,60000);
    expect([...notices.values()]).toMatchObject([{kind:"question",source:{id:run + "|a#1"}}]);
    expect(s.run(run).activities.a.raised).toBe(true);
    await later(s,60000);
    expect(raised).toHaveLength(1);
});

it("records only folders that a step really names, before it starts or from its result",async () => {
    const summary = vi.fn(async (_p: string, c: string) => ({head:c === other ? "0ther" : "app",branch:"b",dirty:false}));
    context.services.git = {summary};
    context.services.repositories = {list:() => [],prepare:async () => ({checkouts:[{repository:"r",checkout:other,path:"",branch:"b",base:""}]})};
    const s = await serve();
    execute.mockResolvedValue({output:{url:"x"}});
    const rule = enable(s,manual([step("prepare","repository.prepare",{repositories:[{repository:"r",mode:"fork"}]}),step("write","fake/write"),shell("go",{checkout:"{{steps.prepare.folders.0}}"}),shell("plain"),
        step("wait","session.wait",{session:"{{steps.go.session}}"})]));
    const run = await start(s,rule), [there] = sessions;
    there.state = "exited";
    context.events.publish({type:"session.ended",project,session:there.id,data:{runtime:"shell"}});
    await s.engine.idle();
    const {prepare,write,go,plain,wait} = s.run(run).activities, at = {checkout:other,head:"0ther",branch:"b"};
    expect([prepare.target,prepare.targets,write.target,write.targets,go.target,plain.target,wait.target,wait.targets]).toEqual([undefined,[at],undefined,undefined,at,{checkout,head:"app",branch:"b"},undefined,[at]]);
});

it("refuses a rule for every project whose step needs one, unless its start names it",async () => {
    const s = await serve(), all = undefined;
    const problems = (type: string, settings = {}, within: string | undefined = all) => s.rules.check({trigger:{type,settings},limit:1,steps:[shell()]},within).map(p => p.step);
    expect(problems("webhook")).toEqual(["go"]);
    expect(problems("schedule",{zone:"UTC",every:5})).toEqual(["go"]);
    expect(problems("fake/issues")).toEqual(["go"]);
    expect([problems("webhook",{},project),problems("manual"),problems("event",{event:"session.ended"})]).toEqual([[],[],[]]);
    const rule = s.rules.create(randomUUID(),{name:"전체",draft:manual([shell()])});
    s.rules.activate(rule.id,1);
    expect(() => s.start(rule.id,randomUUID(),{})).toThrow(expect.objectContaining({code:"project-needed"}));
    const {run} = s.start(rule.id,randomUUID(),{},project);
    await s.engine.idle();
    expect(state(s,run)).toBe("done");
    // A rule that lost its project cannot simply be turned on again.
    const hooked = enable(s,{trigger:{type:"webhook",settings:{}},limit:1,steps:[shell()]}), saved = s.rules.save(hooked,s.rules.read(hooked).revision,{name:"x",draft:s.rules.read(hooked).versions[0].definition});
    expect(saved.enabled).toBe(false);
    expect(() => s.rules.enable(hooked,true)).toThrow(/프로젝트/);
});

it("starts rules and ends a wait when the user marks the work of a session as completed",async () => {
    const s = await serve(), it = open();
    const rule = enable(s,on("session.completed",[step("t","transform",{id:"{{session}}"})]));
    const waiting = enable(s,manual([step("wait","session.wait",{session:it.id,until:"completed"}),step("t","transform",{state:"{{steps.wait.state}}"})]));
    const run = await start(s,waiting);
    expect(state(s,run)).toBe("event");
    const owner = {leftovers:() => [],call:async (_m: string, {completed}: {completed: boolean}) => { it.completed = completed; return it; }};
    const api = sessionApi({projects:context.projects,owner:owner as never,sessions:context.sessions,events:context.events,changed:async () => undefined});
    const mark = async (completed: boolean) => { expect((await api({action:"sessionComplete",project,id:it.id,completed})).status).toBe(200); await s.engine.idle(); };
    await mark(true); await mark(true);
    expect(runsOf(s,rule).map(r => r.event.data)).toEqual([{runtime:"shell",session:it.id}]);
    expect(s.run(run).activities.t.output).toEqual({state:"completed"});
    await mark(false); clock++; await mark(true);
    expect(runsOf(s,rule)).toHaveLength(2);
});

it("keeps other rules going when one of them has too many waiting runs, and tells the user",async () => {
    const s = await serve({maxQueued:2});
    const slow = enable(s,on("session.ended",[step("a","ask",{question:"?"})],{limit:1}),"느린 규칙"), quick = enable(s,on("session.ended",[step("t","transform",{})]),"빠른 규칙");
    for (let i = 0; i < 5; i++) context.events.publish({type:"session.ended",project,session:randomUUID(),data:{}});
    await s.engine.idle();
    expect([runsOf(s,slow).length,runsOf(s,quick).length]).toEqual([3,5]);
    expect([...notices.values()].filter(n => n.kind === "failed")).toMatchObject([{title:"느린 규칙"}]);
    // A single addressed rule says that it is full. A trigger is asked again when there is room.
    const issues = enable(s,{trigger:{type:"fake/issues",settings:{}},limit:1,steps:[step("a","ask",{question:"?"})]});
    const all = ["1","2","3","4"];
    for (const id of all) emit({id,data:{}});
    await settled(s);
    expect(() => s.begin({id:"x",type:"manual",data:{}},undefined,issues)).toThrow(expect.objectContaining({code:"busy"}));
    await s.engine.idle();
    expect([runsOf(s,issues).length,watched]).toEqual([3,1]);
    s.round();
    expect(watched).toBe(1);
    for (const run of runsOf(s,issues).slice(0,2)) s.engine.cancel(run.id);
    s.round();
    expect(watched).toBe(2);
    for (const id of all) emit({id,data:{}});
    await settled(s);
    expect(runsOf(s,issues).map(r => r.event.id.slice(-1)).sort()).toEqual(all);
});

it("offers events that something publishes, and warns about others without forbidding them",async () => {
    const s = await serve(), types = () => s.describe().events.map(e => e.type);
    expect(types()).toEqual(["session.ended","session.completed","session.started"]);
    context.services.git = {summary:async () => ({head:"1",dirty:false})};
    context.services.repositories = {list:() => [],prepare:async () => ({checkouts:[]})};
    expect(types()).toEqual(expect.arrayContaining(["git.changed","repository.changed"]));
    const check = (event: string) => s.rules.check(on(event,[step("t","transform",{})]),project);
    expect(check("git.changed")).toEqual([]);
    expect(check("session.endd")).toMatchObject([{warning:true,text:expect.stringContaining("session.endd")}]);
    expect(check("inbox.changed")).toMatchObject([{text:expect.stringContaining("시작 조건")}]);
    enable(s,on("session.endd",[step("t","transform",{})]));
});

it("notices commits of a terminal without an open Git page, but not those of its own session",async () => {
    const heads = new Map([[checkout,"1"],[other,"1"]]);
    context.services.git = {summary:async (_p,c) => ({head:heads.get(c)!,branch:"main",dirty:false})};
    const s = await serve();
    const rule = enable(s,on("git.changed",[shell("go",{checkout:"{{checkout}}"})]));
    await settled(s);
    const look = async () => { clock += 30000; s.round(); await settled(s); };
    await look();
    expect(runsOf(s,rule)).toHaveLength(0);
    heads.set(checkout,"2");
    await look(); await look();
    expect(runsOf(s,rule).map(r => r.event.data)).toEqual([{checkout,outside:true,head:"2",branch:"main",dirty:false}]);
    // The session it started commits in the same folder. The other folder still counts.
    heads.set(checkout,"3");
    await look();
    expect(runsOf(s,rule)).toHaveLength(1);
    heads.set(other,"2");
    await look();
    expect(runsOf(s,rule)).toHaveLength(2);
    // The Git page saw the change first, and CCC's own commit: one run each.
    for (const x of sessions) { x.state = "exited"; context.events.publish({type:"session.ended",project,session:x.id,data:{}}); }
    clock += 300000;
    await look();
    heads.set(checkout,"4");
    context.events.publish({type:"git.changed",project,data:{checkout,repository:"r",outside:true}});
    await settled(s);
    await look();
    expect(runsOf(s,rule)).toHaveLength(3);
    for (const x of sessions) x.state = "exited";
    heads.set(checkout,"5");
    context.events.publish({type:"git.changed",project,data:{checkout,repository:"r",action:"commit"}});
    await settled(s);
    await look();
    expect(runsOf(s,rule).slice(3).map(r => r.event.data)).toEqual([{checkout,repository:"r",action:"commit",outside:false,head:"5",branch:"main",dirty:false}]);
});

it("looks once more when the plugin ended during the look, before it asks the user",async () => {
    const s = await serve(), crashed = () => Object.assign(new Error("crashed"),{code:"crashed"});
    const rule = enable(s,manual([step("a","fake/write")]));
    execute.mockRejectedValue(Object.assign(new Error("lost"),{code:"unconfirmed"}));
    lookup.mockRejectedValueOnce(crashed()).mockResolvedValueOnce({output:{found:true}});
    expect([state(s,await start(s,rule)),execute.mock.calls.length,lookup.mock.calls.length]).toEqual(["done",1,2]);
    lookup.mockRejectedValue(crashed());
    expect([state(s,await start(s,rule)),execute.mock.calls.length]).toEqual(["unconfirmed",2]);
    expect(report).toHaveBeenCalledTimes(1);
    report.mockReset();
});

it("asks about a step by its title, and says it if the plugin of the step is gone",async () => {
    let s = await serve();
    const rule = enable(s,manual([step("a","fake/write",{},{title:"주문 보내기"})]));
    execute.mockRejectedValue(Object.assign(new Error("lost"),{code:"unconfirmed"}));
    lookup.mockResolvedValue(undefined);
    const run = await start(s,rule), asked = () => s.run(run).activities.a.wait!;
    expect(asked().question).toMatch(/선택하세요: 주문 보내기/);
    s.stop();
    context.services.contributions = localRegistry() as never;
    s = await serve();
    s.engine.answer(run,asked().id,{choice:"recheck"});
    await s.engine.idle();
    expect(asked().question).toMatch(/선택하세요: 주문 보내기\. .*플러그인이 켜져 있는지 확인하세요: fake\/write/);
});

it("does not start a rule again through a commit of its own step, and shows that commit to other rules",async () => {
    let head = 1;
    context.services.git = {summary:async (_p,c) => ({head:c === checkout ? String(head) : "other",branch:"main",dirty:false})};
    const s = await serve();
    const own = enable(s,on("git.changed",[step("format","fake/write")]),"정리"), other = enable(s,on("git.changed",[step("t","transform",{})]),"다른 규칙");
    execute.mockImplementation(async () => { head++; return {output:{}}; });
    await settled(s);
    const look = async () => { clock += 30000; s.round(); await settled(s); };
    await look();
    head++;
    for (let i = 0; i < 10; i++) await look();
    expect([runsOf(s,own).length,runsOf(s,other).length,execute.mock.calls.length]).toEqual([1,2,1]);
    // The next commit of the user counts again, also after a step that failed half way.
    execute.mockImplementation(async () => { head++; throw Object.assign(new Error("거절됨"),{code:"refused"}); });
    head++;
    for (let i = 0; i < 5; i++) await look();
    expect([runsOf(s,own).length,runsOf(s,other).length,execute.mock.calls.length]).toEqual([2,4,2]);
});

it("starts a rule for every commit of the user that was not made while its step worked",async () => {
    let head = 1, readable = true, works = () => { /* set below */ };
    context.services.git = {summary:async (_p,c) => { if (!readable) throw new Error("busy"); return {head:c === checkout ? String(head) : "other",branch:"main",dirty:false}; }};
    const s = await serve(), rule = enable(s,on("git.changed",[step("tell","fake/write",{head:"{{head}}"})]));
    await settled(s);
    const heads = () => runsOf(s,rule).map(r => (r.event.data as {head: string}).head).sort();
    const look = async () => { clock += 30000; s.round(); await settled(s); };
    await look();
    head = 2; await look();
    clock += 10000; head = 3; await look(); await look();
    expect(heads()).toEqual(["2","3"]);
    // A commit in the page of CCC, and one right before a step whose run had to wait.
    clock += 1000; head = 4;
    context.events.publish({type:"git.changed",project,data:{checkout,repository:"r",action:"commit"}});
    await settled(s);
    expect(heads()).toEqual(["2","3","4"]);
    const late = enable(s,manual([step("sleep","delay",{minutes:1}),step("tell","fake/write")]));
    await look();
    await start(s,late);
    clock += 60000; head = 5;
    await s.engine.tick(); await settled(s);
    expect(heads()).toEqual(["2","3","4","5"]);
    // The step commits, and at first nobody can read the folder afterwards.
    execute.mockImplementationOnce(async () => { head = 7; readable = false; works(); return {output:{}}; });
    const worked = new Promise<void>(done => { works = done; });
    head = 6; await look(); await worked;
    await look();
    readable = true;
    for (let i = 0; i < 3; i++) await look();
    expect(heads()).toEqual(["2","3","4","5","6"]);
    head = 8; await look();
    expect(heads().at(-1)).toBe("8");
});

it("starts no session for a run that is cancelled during the check of the account",async () => {
    let check = () => { /* set below */ };
    context.services.accounts = {capacity:() => new Promise(done => { check = () => done({available:true}); })} as never;
    const s = await serve(), rule = enable(s,manual([step("go","session.start",{runtime:"claude",environment:"docker",prompt:"안녕"})]));
    const {run} = s.start(rule,randomUUID(),{});
    await vi.waitFor(() => expect(s.run(run).activities.go?.state).toBe("started"));
    await new Promise(setImmediate);
    s.engine.cancel(run);
    check();
    await settled(s);
    expect([state(s,run),sessions]).toEqual(["cancelled",[]]);
});

it("does not touch queued runs while no place is free",async () => {
    const s = await serve();
    const rule = enable(s,manual([step("a","ask",{question:"?"})],{limit:1}));
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await start(s,rule));
    const folder = join(home,".ccc/server/automation-runs"), stamps = () => readdirSync(folder).filter(f => f.endsWith(".json")).map(f => { const x = statSync(join(folder,f)); return [f,x.ino,x.mtimeMs]; });
    const before = stamps(), admission = vi.spyOn(s.runs,"admission");
    for (let i = 0; i < 3; i++) await later(s,5000);
    expect(stamps()).toEqual(before);
    expect(admission).not.toHaveBeenCalled();
    s.engine.answer(ids[0],"a#1",{text:"끝"});
    await s.engine.idle();
    expect(ids.map(id => state(s,id))).toEqual(["done","answer","queued","queued","queued","queued"]);
});

it("removes old runs while it works, and still knows their events",async () => {
    const s = await serve({kept:{runs:4,age:0,most:2000,atOnce:50,ids:100}});
    const rare = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",every:5}},limit:1,steps:[step("t","transform",{})]});
    clock += 300000; s.round(); await s.engine.idle();
    const rule = enable(s,on("issue.found",[step("t","transform",{})]));
    const send = async (id: string) => { const {runs:[run]} = await s.receive({id,type:"issue.found",project,data:{}}); await s.engine.idle(); clock++; return run; };
    const first = await send("0");
    for (let i = 1; i < 12; i++) await send(String(i));
    s.rules.enable(rare,false);
    s.round();
    const files = readdirSync(join(home,".ccc/server/automation-runs")).filter(f => f.endsWith(".json"));
    expect(files).toHaveLength(5);
    expect(s.runs.read(first)).toBeUndefined();
    // The newest run of a rule stays, however old it is.
    expect(runsOf(s,rare)).toHaveLength(1);
    expect(await send("0")).toBe(first);
    expect(s.runs.read(first)).toBeUndefined();
    expect(files.includes(first + ".json")).toBe(false);
    expect(runsOf(s,rule).every(r => r.ended?.outcome === "done")).toBe(true);
});

it("does not repeat a scheduled run after a restart, although a start by hand came later and old runs were removed",async () => {
    const options = {kept:{runs:4,age:0,most:2000,atOnce:50,ids:100}}, s = await serve(options);
    const daily = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",time:"00:05",days:[0,1,2,3,4,5,6]}},limit:1,steps:[step("w","fake/write")]});
    clock += 300000; s.round(); await s.engine.idle();
    clock += 1000;
    await start(s,daily);
    expect(runsOf(s,daily).map(r => r.event.type)).toEqual(["schedule","manual"]);
    const rule = enable(s,on("issue.found",[step("t","transform",{})]));
    for (let i = 0; i < 12; i++) { await s.receive({id:String(i),type:"issue.found",project,data:{}}); await s.engine.idle(); clock++; }
    s.round();
    expect(runsOf(s,rule).length).toBeLessThan(12);
    s.stop();
    const next = await serve(options);
    next.round(); await next.engine.idle();
    expect([runsOf(next,daily).length,execute.mock.calls.length]).toEqual([2,2]);
});

it.each(["while it runs","before it starts"])("starts by the clock and for new events after the clock was set back %s",async when => {
    let s = await serve();
    const right = clock;
    clock += 9 * 3600000; // as after another system that keeps local time in the clock of the computer
    const timed = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",every:5}},limit:1,steps:[step("t","transform",{})]});
    const issues = enable(s,{trigger:{type:"fake/issues",settings:{}},limit:1,steps:[step("t","transform",{})]});
    const before = s.rules.list().map(r => [r.since,r.on]);
    clock = right;
    if (when === "before it starts") { s.stop(); await s.engine.idle(); s = await serve(); } else s.round();
    expect(s.rules.list().map(r => [r.since,r.on])).toEqual(before);
    clock += 300000;
    s.round();
    emit({id:"1",data:{},at:clock - 1000});
    emit({id:"old",data:{},at:right - 1000});
    await settled(s);
    expect([runsOf(s,timed).length,runsOf(s,issues).map(r => r.event.id)]).toEqual([1,["fake/issues:1"]]);
    // The clock has reached the time at which they were turned on.
    clock = right + 10 * 3600000;
    s.round();
    emit({id:"2",data:{},at:clock - 1000});
    await settled(s);
    expect([runsOf(s,timed).length,runsOf(s,issues).length]).toEqual([2,2]);
    expect(s.rules.list().map(r => r.behind)).toEqual([undefined,undefined]);
});

it.each(["while it runs","with a new start of the server while it is wrong","with a new start when it is right again"])("starts nothing from before a rule was turned on when the clock is wrong for a moment, %s",async when => {
    let s = await serve();
    const right = clock += 10 * 3600000, hour = 3600000; // 10:00
    const daily = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",time:"09:00",days:[0,1,2,3,4,5,6]}},limit:1,steps:[step("t","transform",{})]});
    const issues = enable(s,{trigger:{type:"fake/issues",settings:{}},limit:9,steps:[step("t","transform",{})]});
    const started = () => [runsOf(s,daily).length,runsOf(s,issues).map(r => r.event.id.slice(12)).sort()];
    const again = async () => { s.stop(); await s.engine.idle(); s = await serve(); };
    /** Between two events CCC lets others work. */
    const taken = async () => { await settled(s); await settled(s); };
    const old = () => { for (const ago of [1,2,5,8,30,100]) emit({id:"old" + ago,data:{},at:right - ago * hour}); };
    clock = right + hour - 9 * hour; // 02:00
    s.round();
    old();
    emit({id:"new",data:{},at:right + hour});
    await taken();
    expect(started()).toEqual([0,["new"]]);
    if (when.includes("while it is")) {
        // By then the clock has passed the dates of some.
        clock += 2 * hour;
        await again();
        old();
        await taken();
        expect(started()).toEqual([0,["new"]]);
    }
    clock = right + 3 * hour;
    if (when.includes("right again")) await again(); else s.round();
    old();
    emit({id:"newer",data:{},at:clock - 1000});
    await taken();
    expect(started()).toEqual([0,["new","newer"]]);
    clock += 20 * hour; // 09:00 of the next day
    s.round();
    await taken();
    expect(started()[0]).toBe(1);
});

it("starts nothing old when the list comes hours after a start with a wrong clock, whatever comes first in it",async () => {
    let s = await serve();
    const hour = 3600000, right = clock += 10 * hour;
    const issues = enable(s,{trigger:{type:"fake/issues",settings:{}},limit:9,steps:[step("t","transform",{})]});
    s.stop();
    clock = right - 8 * hour;
    s = await serve();
    clock += 5 * hour;
    s.round();
    for (const ago of [7,5,4,2]) emit({id:"old" + ago,data:{},at:right - ago * hour});
    emit({id:"new",data:{},at:right + hour});
    await settled(s); await settled(s);
    expect(runsOf(s,issues).map(r => r.event.id)).toEqual(["fake/issues:new"]);
});

it("counts from the same time however often the clock falls back and is right again",async () => {
    let s = await serve();
    const hour = 3600000, right = clock += 10 * hour;
    clock = right + 9 * hour;
    const issues = enable(s,{trigger:{type:"fake/issues",settings:{}},limit:9,steps:[step("t","transform",{})]}), seen: string[] = [];
    clock = right; s.round();
    for (let n = 1; n < 4; n++) {
        for (const wrong of [8,5]) {
            clock = right - wrong * hour; s.round();
            if (n === 2) { s.stop(); await s.engine.idle(); s = await serve(); }
            clock += hour; s.round();
        }
        const at = clock = right + n * hour;
        if (n !== 3) s.round();
        // The third time the news comes while the clock is wrong.
        else clock = right - 9 * hour;
        for (const ago of [1,3,6,8,30]) emit({id:"old" + ago,data:{},at:right - ago * hour});
        emit({id:"new" + n,data:{},at:at - 1000});
        seen.push("fake/issues:new" + n);
        await settled(s); await settled(s);
        expect(runsOf(s,issues).map(r => r.event.id).sort()).toEqual(seen);
    }
});

it("does not start for an event that an earlier condition refused when the clock is set back",async () => {
    const plugins = localRegistry(), object = {type:"object"}, {get,list} = plugins;
    let send!: typeof emit;
    plugins.registerBuiltin("own","1",{triggers:[{id:"own/news",title:"",settings:[],output:object,watch(_s,e) { send = e; }}]});
    // As a trigger of an installed plugin.
    const installed = <T extends {plugin: object}>(found: T) => ({...found,plugin:{...found.plugin,revision:"r"}});
    plugins.list = kind => list(kind).map(installed);
    plugins.get = (kind,id,revision) => { const found = get(kind,id,revision); return found && installed(found); };
    context.services.contributions = plugins as never;
    const s = await serve(), wanted = (to: string): Definition => ({trigger:{type:"own/news",settings:{}},when:[{value:"{{kind}}",is:"equals",to}],limit:9,steps:[step("t","transform",{})]});
    clock += 10 * 3600000;
    const rule = enable(s,wanted("a"));
    clock += 60000;
    const event = {id:"1",data:{kind:"b"},at:clock - 1000};
    send(event);
    await settled(s);
    clock += 60000;
    s.rules.save(rule,s.rules.read(rule).revision,{name:"규칙",project,draft:wanted("b")});
    s.rules.activate(rule,s.rules.read(rule).revision);
    s.publishRules();
    clock -= 90000; s.round();
    send(event);
    await settled(s);
    expect(runsOf(s,rule)).toEqual([]);
});

it("counts again from when a rule was made, if an earlier CCC had moved that back",async () => {
    let s = await serve();
    clock += 10 * 3600000;
    const daily = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",time:"09:00",days:[0,1,2,3,4,5,6]}},limit:1,steps:[step("t","transform",{})]}), made = clock;
    s.stop();
    const file = join(home,".ccc/server/automation/rules.json"), kept = JSON.parse(readFileSync(file,"utf8")) as {version: number; content: {since: number; on: number}[]};
    kept.version = 3;
    Object.assign(kept.content[0],{since:made - 9 * 3600000,on:made - 9 * 3600000});
    writeFileSync(file,JSON.stringify(kept));
    clock += 60000;
    s = await serve();
    expect([s.rules.read(daily).since,s.rules.read(daily).on,runsOf(s,daily).length]).toEqual([made,made,0]);
});

it("keeps a run that waited for days after its end, before runs that ended earlier",async () => {
    const kept = {runs:4,age:0,most:2000,atOnce:50,ids:100}, s = await serve({kept});
    const slow = enable(s,manual([step("a","ask",{question:"?"})])), waiting = await start(s,slow);
    await start(s,slow).then(run => s.engine.answer(run,"a#1",{text:"끝"}));
    const rule = enable(s,on("issue.found",[step("t","transform",{})]));
    const send = async (from: number) => { for (let i = from; i < from + 6; i++) { await s.receive({id:String(i),type:"issue.found",project,data:{}}); await s.engine.idle(); clock++; } };
    await send(0);
    clock += 86400000;
    s.engine.answer(waiting,"a#1",{text:"끝"});
    await s.engine.idle();
    s.round();
    expect(s.runs.read(waiting)?.ended).toMatchObject({at:clock,outcome:"done"});
    expect(runsOf(s,rule)).toHaveLength(3);
    // Even a flood of newer ones leaves the user some time to look at it.
    s.stop();
    const next = await serve({kept:{...kept,age:3600000}});
    for (let i = 20; i < 28; i++) await next.receive({id:String(i),type:"issue.found",project,data:{}});
    await next.engine.idle(); clock += 3500000; next.round();
    expect(next.runs.read(waiting)).toBeDefined();
    clock += 200000; next.round();
    expect(runsOf(next,rule)).toHaveLength(4);
});

it("a rule remembers the automation of a plugin that it was copied from, also after it was changed",async () => {
    const feature = createAutomationFeature(context), run = (name: string, input: object) => feature.actions![name].run(input as never) as Promise<{id: string; revision: number; rules: {id: string}[]}>;
    const origin = {plugin:"alerts",automation:"cause",version:"1.0.0"}, draft = manual([step("a","ask",{question:"?"})]);
    const {id,revision} = await run("automationCreate",{requestId:randomUUID(),name:"사본",project,draft,origin});
    await run("automationSave",{rule:id,revision,name:"내 이름",project,draft});
    expect(await run("automationRead",{rule:id})).toMatchObject({name:"내 이름",enabled:false,origin});
    expect((await run("automationList",{})).rules.find(r => r.id === id)).toMatchObject({origin});
});
it("lists a run that ended just now first, however long it waited",async () => {
    const feature = createAutomationFeature(context), run = (name: string, input: object) => feature.actions![name].run(input as never) as Promise<{id: string; run: string; runs: {id: string}[]}>;
    await feature.start!();
    const {id} = await run("automationCreate",{requestId:randomUUID(),name:"질문",project,draft:manual([step("a","ask",{question:"?"})])});
    await run("automationActivate",{rule:id,revision:1});
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) { ids.push((await run("automationStart",{rule:id,requestId:randomUUID()})).run); await new Promise(done => setTimeout(done,5)); }
    await vi.waitFor(() => expect(notices.size).toBe(3));
    await run("automationAnswer",{run:ids[0],wait:"a#1",text:"끝"});
    await vi.waitFor(async () => expect((await run("automationRuns",{})).runs.map(r => r.id)).toEqual([ids[0],ids[2],ids[1]]));
    feature.stop!();
});

it("keeps the webhook address in view, and says when the server had to change it",async () => {
    let origin = "http://127.0.0.1:1000";
    const server = async () => {
        const feature = createAutomationFeature({...context,origin:() => origin});
        await feature.start!();
        return {feature,run:(name: string, input: object) => feature.actions![name].run(input as never) as Promise<{id: string; revision: number; webhook?: object}>};
    };
    let {feature,run} = await server();
    const {id} = await run("automationCreate",{requestId:randomUUID(),name:"외부",project,draft:{trigger:{type:"webhook",settings:{}},limit:1,steps:[step("t","transform",{})]}});
    await run("automationActivate",{rule:id,revision:1});
    const at = (port: number) => "http://127.0.0.1:" + port + "/hooks/automation/" + id;
    expect((await run("automationRead",{rule:id})).webhook).toEqual({url:at(1000),ready:false});
    await run("automationWebhook",{rule:id});
    feature.stop!();
    ({feature,run} = await server());
    expect((await run("automationRead",{rule:id})).webhook).toEqual({url:at(1000),ready:true});
    expect(notices.size).toBe(0);
    feature.stop!();
    origin = "http://127.0.0.1:2000";
    ({feature,run} = await server());
    expect((await run("automationRead",{rule:id})).webhook).toEqual({url:at(2000),ready:true,before:at(1000)});
    expect([...notices.values()]).toMatchObject([{title:"외부",project,text:expect.stringContaining(at(2000))}]);
    expect((await run("automationWebhookMoved",{rule:id})).webhook).toEqual({url:at(2000),ready:true});
    expect(notices.size).toBe(0);
    feature.stop!();
});

it("does not miss an event that comes while a step is still looking",async () => {
    const s = await serve(), it = open(), list = context.sessions.list;
    context.sessions.list = (async (p: string) => {
        const {sessions:[seen]} = structuredClone(await list(p));
        if (it.state === "running") { it.state = "exited"; context.events.publish({type:"session.ended",project,session:it.id,data:{}}); }
        return {sessions:[seen]};
    }) as never;
    const run = await start(s,enable(s,manual([step("wait","session.wait",{session:it.id})])));
    expect(state(s,run)).toBe("done");
    // A step that causes its own event looks once more, not forever.
    execute.mockImplementation(async () => { context.events.publish({type:"project.changed",project}); return {wait:{reason:"event",key:"project.changed"}}; });
    const loop = await start(s,enable(s,manual([step("a","fake/write")])));
    expect([state(s,loop),execute.mock.calls.length]).toEqual(["event",2]);
    // Nothing is left to an event alone.
    execute.mockResolvedValue({output:{}});
    await later(s,900000);
    expect(state(s,loop)).toBe("done");
});

it("stores the small values of a result that is too large, and never repeats the write",async () => {
    const s = await serve(), value = {output:{url:"https://example.invalid/1",log:"x".repeat(300000)}};
    execute.mockResolvedValue(value); lookup.mockResolvedValue(value);
    const run = await start(s,enable(s,manual([step("a","fake/write"),step("b","transform",{link:"{{steps.a.url}}"})])));
    expect(s.run(run)).toMatchObject({ended:{outcome:"done"},activities:{a:{output:{url:"https://example.invalid/1"},note:expect.stringContaining("너무 커서")},b:{output:{link:"https://example.invalid/1"}}}});
    expect([execute.mock.calls.length,lookup.mock.calls.length]).toEqual([1,0]);
});

it("waits for requests that the code did not wait for",async () => {
    const s = await serve();
    const code = `export default async (ccc: any) => { ccc.call("fake/write",{}); return {ok:true}; }`;
    const rule = enable(s,manual([step("a","code",{},{code,grants:["fake/write"]}),step("b","ask",{question:"?"})]));
    execute.mockImplementationOnce(async () => { await new Promise(done => setTimeout(done,100)); throw Object.assign(new Error("거절됨"),{code:"refused"}); });
    const run = await start(s,rule);
    expect(status(s.run(run))).toEqual({status:"failed",step:"a/0"});
    expect(s.run(run).activities.b).toBeUndefined();
    s.engine.retry(run,"a/0",1);
    await s.engine.idle();
    expect(status(s.run(run))).toMatchObject({status:"answer",step:"b"});
    expect(execute).toHaveBeenCalledTimes(2);
});

it("counts only existing rules, and keeps nothing but the ID of a deleted one",async () => {
    const s = await serve(), request = randomUUID(), value = {name:"x",project,draft:manual([step("t","transform",{big:"x".repeat(1000)})])};
    const first = s.rules.create(request,value);
    s.rules.remove(first.id);
    expect(() => s.rules.create(request,value)).toThrow(expect.objectContaining({code:"changed"}));
    for (let i = 0; i < 505; i++) s.rules.remove(s.rules.create(randomUUID(),value).id);
    expect(s.rules.list()).toEqual([]);
    expect(s.rules.create(randomUUID(),value).name).toBe("x");
    const saved = readFileSync(join(home,".ccc/server/automation/rules.json"),"utf8");
    expect(saved.split("xxxxxxxxxx").length).toBeLessThan(150);
    expect(JSON.parse(saved).content).toHaveLength(501);
});

it("applies a new limit to runs that already wait",async () => {
    const s = await serve(), steps = [step("a","ask",{question:"?"})];
    const rule = enable(s,manual(steps,{limit:1}));
    const ids = [await start(s,rule),await start(s,rule),await start(s,rule),await start(s,rule)];
    const limit = async (n: number) => { const {revision} = s.rules.save(rule,s.rules.read(rule).revision,{name:"x",project,draft:manual(steps,{limit:n})}); s.rules.activate(rule,revision); s.publishRules(); await s.engine.idle(); };
    await limit(3);
    expect(ids.map(id => state(s,id))).toEqual(["answer","answer","answer","queued"]);
    await limit(1);
    s.engine.answer(ids[0],"a#1",{text:"끝"});
    await s.engine.idle();
    expect(state(s,ids[3])).toBe("queued");
    // A deleted rule still finishes what it began.
    s.remove(rule);
    s.engine.answer(ids[1],"a#1",{text:"끝"}); s.engine.answer(ids[2],"a#1",{text:"끝"});
    await s.engine.idle();
    expect(state(s,ids[3])).toBe("answer");
});

it("ends the oldest failed runs when a rule fails all the time",async () => {
    const s = await serve();
    execute.mockRejectedValue(Object.assign(new Error("거절됨"),{code:"refused"}));
    const rule = enable(s,manual([step("a","fake/write")],{limit:20}));
    for (let i = 0; i < 103; i++) s.start(rule,randomUUID(),{});
    await s.engine.idle();
    await later(s,5000);
    expect(runsOf(s,rule).filter(r => !r.ended)).toHaveLength(100);
    expect(notices.size).toBe(100);
});

it("does not end a failed run that the user has just continued",async () => {
    const s = await serve();
    execute.mockRejectedValue(Object.assign(new Error("거절됨"),{code:"refused"}));
    const rule = enable(s,manual([step("a","fake/write")],{limit:20,failed:[step("after","fake/write")]})), pause = enable(s,manual([step("wait","delay",{minutes:1})]));
    const ids: string[] = [];
    for (let i = 0; i < 102; i++) { ids.push(s.start(rule,randomUUID(),{}).run); clock++; }
    await start(s,pause);
    await s.engine.idle();
    execute.mockResolvedValue({wait:{reason:"event",key:"later"}});
    // One goes on already, though what followed its failure stays failed. The other one is continued during the round.
    s.engine.retry(ids[0],"a",1);
    await s.engine.idle();
    clock += 60000;
    const round = s.engine.tick();
    s.engine.retry(ids[1],"a",1);
    await round; await s.engine.idle();
    expect(ids.slice(0,2).map(id => state(s,id))).toEqual(["event","event"]);
});
it("does not start a rule again through its commit in a later folder while an older look at that folder is on its way",async () => {
    const heads: Record<string,number> = {[checkout]:1,[other]:1};
    let blocked: (() => void) | undefined, block = false;
    context.services.git = {async summary(_p,c) {
        const head = String(heads[c]);
        // Reads before the commit and answers after the step.
        if (block && c === other) { block = false; await new Promise<void>(done => { blocked = done; }); }
        return {head,branch:"main",dirty:false};
    }};
    const s = await serve(), rule = enable(s,on("git.changed",[step("format","fake/write")]));
    await settled(s);
    const look = async () => { clock += 30000; s.round(); await settled(s); };
    await look();
    execute.mockImplementation(async () => {
        if (execute.mock.calls.length > 3) return {output:{}};
        block = true; clock += 30000; s.round();
        await vi.waitFor(() => expect(blocked).toBeDefined());
        heads[other]++;
        return {output:{}};
    });
    heads[checkout]++;
    s.round(); clock += 30000; s.round();
    await vi.waitFor(() => expect(execute).toHaveBeenCalled());
    // The look after the step is still busy with the first folder when the older one answers.
    const slow = context.services.git.summary.bind(context.services.git);
    let first: (() => void) | undefined;
    context.services.git.summary = async (p,c) => { if (c === checkout && !first) await new Promise<void>(done => { first = done; }); return slow(p,c); };
    await vi.waitFor(() => expect(blocked).toBeDefined());
    await vi.waitFor(() => expect(first).toBeDefined());
    blocked!();
    await new Promise(done => setTimeout(done,20));
    first!();
    await settled(s);
    for (let i = 0; i < 5; i++) await look();
    expect([runsOf(s,rule).length,execute.mock.calls.length]).toEqual([1,1]);
});

it("names a session after the rule that starts it, and a run after its issue",async () => {
    const s = await serve(), begun = vi.spyOn(context.sessions,"start"), rule = enable(s,manual([shell()]),"매일 정리");
    await start(s,rule);
    await start(s,rule,{issue:{key:"AB-1",title:"제목"}});
    expect(begun.mock.calls.map(([r]) => r.title)).toEqual(["매일 정리","매일 정리 AB-1"]);
    const {actions} = createAutomationFeature(context), {input,run} = actions!.automationRuns;
    expect((await run(input.parse({rule}) as never) as {runs: {subject?: object}[]}).runs.map(r => r.subject)).toEqual([{key:"AB-1",title:"제목"},undefined]);
});

/** `work` meets a file that cannot be read. Nobody waits for that work, so an unhandled failure would end the server. */
async function whileDamaged(file: string, work: () => Promise<void>) {
    const saved = readFileSync(file), lost = vi.fn();
    process.on("unhandledRejection",lost);
    writeFileSync(file,"{");
    try { await work(); } finally {
        process.off("unhandledRejection",lost);
        writeFileSync(file,saved);
    }
    expect(lost).not.toHaveBeenCalled();
}

it("goes on when the project list cannot be read while a rule follows a folder, and says so once",async () => {
    context.services.git = {summary:async () => ({head:"1",branch:"main",dirty:false})};
    const s = await serve();
    enable(s,on("git.changed",[step("t","transform",{})]));
    await settled(s);
    await whileDamaged(projectsFile(),async () => {
        for (let i = 0; i < 3; i++) {
            clock += 30000;
            s.round();
            await settled(s);
        }
    });
    expect(report.mock.calls).toEqual([[expect.objectContaining({code:"state-unreadable"})]]);
    report.mockReset();
});

it("goes on when the record of a cancelled run cannot be read, and takes its work back later",async () => {
    const s = await serve(), rule = enable(s,manual([step("a","fake/write")]));
    let finish: (() => void) | undefined;
    execute.mockImplementation(() => new Promise(done => { finish = () => done({output:{}}); }));
    const {run} = s.start(rule,randomUUID(),{});
    await vi.waitFor(() => expect(finish).toBeDefined());
    s.engine.cancel(run);
    await s.engine.idle();
    await whileDamaged(join(home,".ccc/server/automation-runs",run + ".json"),async () => {
        finish!();
        await settled(s);
    });
    expect(report.mock.calls).toEqual([[expect.objectContaining({code:"state-unreadable"})]]);
    report.mockReset();
    expect(s.run(run).activities.a.withdrawn).toBeUndefined();
    await later(s,60000);
    expect(s.run(run).activities.a.withdrawn).toBe(true);
});

it("keeps the locks of runs out of their folder, removes files of crashed writers and bounds the runs of one hour",async () => {
    const s = await serve({kept:{runs:4,age:3600000,most:8,atOnce:50,ids:100}});
    const folder = join(home,".ccc/server/automation-runs"), rule = enable(s,on("issue.found",[step("t","transform",{})]));
    const send = async (id: string) => { const {runs:[run]} = await s.receive({id,type:"issue.found",project,data:{}}); await s.engine.idle(); clock++; return run; };
    const first = await send("0"), old = join(folder,first + ".json.1.tmp"), fresh = join(folder,first + ".json.2.tmp");
    for (const file of [old,fresh]) writeFileSync(file,"{");
    utimesSync(old,new Date(0),new Date(0));
    for (let i = 1; i < 12; i++) await send(String(i));
    s.round();
    const names = readdirSync(folder);
    expect(names.filter(name => !name.endsWith(".json")).sort()).toEqual([basename(fresh),"locks"]);
    expect(runsOf(s,rule)).toHaveLength(8);
    expect(await send("0")).toBe(first);
    expect(runsOf(s,rule)).toHaveLength(8);
});

it("keeps only the newest time of a schedule behind a run that goes on",async () => {
    const s = await serve(), clocked = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",every:5}},limit:1,steps:[step("a","ask",{question:"?"})]});
    const tick = async () => { clock += 300000; s.round(); await s.engine.idle(); clock += 1000; };
    await tick();
    const byHand = await start(s,clocked);
    for (let i = 0; i < 3; i++) await tick();
    const own = () => runsOf(s,clocked).sort((a,b) => a.createdAt - b.createdAt), first = own()[0].id;
    expect(own().map(r => state(s,r.id))).toEqual(["answer","queued","cancelled","cancelled","queued"]);
    expect(own()[2].ended?.message).toContain("건너뛰었습니다");
    // The user started the second one, and paused the last one. No clock takes their place.
    s.engine.pause(own()[4].id);
    await tick(); await tick();
    expect(own().map(r => state(s,r.id))).toEqual(["answer","queued","cancelled","cancelled","paused","cancelled","queued"]);
    s.engine.answer(first,"a#1",{text:"끝"});
    await s.engine.idle();
    expect([state(s,first),state(s,byHand)]).toEqual(["done","answer"]);
});

it("leaves a scheduled run in the line that the user let go on after a pause",async () => {
    const s = await serve(), clocked = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",every:5}},limit:1,steps:[step("a","ask",{question:"?"})]});
    const tick = async () => { clock += 300000; s.round(); await s.engine.idle(); clock += 1000; };
    await tick(); await tick();
    const own = () => runsOf(s,clocked).sort((a,b) => a.createdAt - b.createdAt), second = own()[1].id;
    s.engine.pause(second); s.engine.resume(second);
    await tick();
    expect(own().map(r => state(s,r.id))).toEqual(["answer","queued","queued"]);
});

it.each(["retry","wait"] as const)("leaves a scheduled run that has worked in the line when the next time comes (%s)",async kind => {
    const s = await serve(), clocked = enable(s,{trigger:{type:"schedule",settings:{zone:"UTC",every:5}},limit:1,steps:[step("w","fake/write"),step("a","ask",{question:"?"})]});
    const tick = async () => { clock += 300000; s.round(); await s.engine.idle(); clock += 1000; };
    if (kind === "retry") execute.mockRejectedValueOnce(Object.assign(new Error("no"),{code:"failed"}));
    else execute.mockResolvedValueOnce({wait:{reason:"time",cause:"setup",key:"m",question:"매핑이 없습니다",until:clock + 900000}});
    await tick(); await tick();
    const own = () => runsOf(s,clocked).sort((a,b) => a.createdAt - b.createdAt), [first,second] = own().map(r => r.id);
    // The second one has the place now, so the first one has to wait for it again.
    if (kind === "retry") s.engine.retry(first,"w",1);
    await tick(); await tick();
    expect(own().map(r => [r.ended?.outcome,r.admitted])).toEqual([[undefined,false],[undefined,true],["cancelled",false],[undefined,false]]);
    s.engine.answer(second,"a#1",{text:"끝"});
    await s.engine.idle();
    expect([state(s,first),state(s,own()[3].id)]).toEqual(["answer","queued"]);
});

it.each([["soon"],[{reason:"later",key:"x"}],[{reason:"time",key:"x",until:1e300}],[{reason:"time",key:"x",until:"tomorrow"}],[{reason:"answer",key:"x",choices:"yes"}]])("fails a step whose wait nothing can end, so the user can go on (%j)",async wait => {
    const s = await serve(), rule = enable(s,manual([step("w","fake/write")]));
    lookup.mockResolvedValue("not-done");
    execute.mockResolvedValueOnce({wait} as never);
    const run = await start(s,rule);
    expect(state(s,run)).toBe("failed");
    s.engine.retry(run,"w",1);
    await s.engine.idle();
    expect(state(s,run)).toBe("done");
});

it("offers the usual choices for an approval of a step that names none",async () => {
    const s = await serve(), rule = enable(s,manual([step("w","fake/write")]));
    execute.mockResolvedValueOnce({wait:{reason:"approval",key:"x",question:"?"}} as never);
    const run = await start(s,rule), {wait} = s.run(run).activities.w;
    expect(wait?.choices?.map(c => c.id)).toEqual(["approve","reject"]);
    s.engine.answer(run,wait!.id,{choice:"approve"});
    await s.engine.idle();
    expect(execute.mock.lastCall![1].answer).toEqual({choice:"approve"});
    expect(state(s,run)).toBe("done");
});

it("looks again when a step waits for a time that it did not name",async () => {
    const s = await serve(), rule = enable(s,manual([step("w","fake/write")]));
    execute.mockResolvedValueOnce({wait:{reason:"time",key:"x",until:null}} as never);
    const run = await start(s,rule);
    expect(state(s,run)).toBe("time");
    await later(s,900001);
    expect(state(s,run)).toBe("done");
});
