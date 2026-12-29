import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AutomationStep, AutomationTrigger } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inProject, localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import { needsTrust, type Definition, type StepDefinition } from "../automation/domain/rule.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { status } from "../automation/domain/run.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { InboxAnswer, NewNotice } from "../server/presentation/services.js";
import { untouchedServer } from "./helpers/server-control.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { createSessions } from "../server/composition/sessions.js";
import { TerminalError } from "../terminal/domain/session.js";

const day = 86400000;
let home: string, clock: number, project: string, checkout: string;
let notices: Map<string,NewNotice>, answer: (reply: InboxAnswer) => Promise<void> | void;
let writes: string[], write: ReturnType<typeof vi.fn<AutomationStep["execute"]>>, reconcile: ReturnType<typeof vi.fn<NonNullable<AutomationStep["reconcile"]>>>;
let context: FeatureContext, emit: Parameters<AutomationTrigger["watch"]>[1] | undefined, stopped: AbortSignal | undefined;
const report = vi.fn(), servers: ReturnType<typeof createAutomations>[] = [];

beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("CCC_PROFILE","");
    mkdirSync(join(home,"app"));
    const projects = nativeProjects();
    ({project:{id:project},checkout:{id:checkout}} = projects.open(join(home,"app")));
    projects.trust(project,true);
    clock = Date.parse("2026-12-21T00:00:00Z");
    notices = new Map(); writes = []; emit = undefined;
    // Stand-in for a plugin that writes to an outside service and can look its writes up.
    write = vi.fn<AutomationStep["execute"]>(async (_input,{requestId}) => { writes.push(requestId); return {output:{url:"https://example.invalid/" + writes.length}}; });
    reconcile = vi.fn<NonNullable<AutomationStep["reconcile"]>>(async (_input,{requestId}) => writes.includes(requestId) ? {output:{url:"found"}} : "not-done");
    const plugins = {...localRegistry()};
    plugins.registerBuiltin("fake","1",{
        steps:[{id:"fake/write",title:"쓰기",effect:"write",input:{type:"object",properties:{text:{type:"string"},checkout:{type:"string"}}},output:{type:"object",properties:{url:{type:"string"}}},
            preview:async input => ({would:input}),execute:(i,c) => write(i,c),reconcile:(i,c) => reconcile(i,c)},
        {id:"fake/blind",title:"확인 불가",effect:"write",input:{type:"object"},output:{type:"object"},execute:(i,c) => write(i,c)},
        {id:"fake/read",title:"읽기",effect:"read",input:{type:"object"},output:{type:"object",properties:{n:{type:"integer"}}},preview:async () => ({n:1}),execute:async () => ({output:{n:1}})}],
        triggers:[{id:"fake/issues",title:"이슈",settings:[{key:"token",title:"",type:"secret"}],output:{type:"object",properties:{key:{type:"string"}}},watch(_s,e,signal,told) { emit = e; stopped = signal; told!(); }}]});
    context = {projects,server:untouchedServer(),owner:undefined as never,sessions:{list:async () => ({sessions:[]}),start:vi.fn()} as never,events:createEvents(() => clock,report),operations:undefined as never,
        services:{contributions:plugins as never,inbox:{raise(n) { notices.set(n.key,n); return n.key; },close(key) { notices.delete(key); },onAnswer(_f,handle) { answer = reply => handle(reply,() => undefined); }}},origin:() => "http://127.0.0.1:1",report};
});
afterEach(async () => {
    for (const s of servers.splice(0)) s.stop();
    vi.unstubAllEnvs();
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
    rmSync(home,{recursive:true,force:true});
});
/** Another server over the same saved state. */
async function serve() {
    const s = createAutomations(context,() => clock);
    servers.push(s);
    await s.open();
    await s.engine.idle();
    return s;
}
type Server = Awaited<ReturnType<typeof serve>>;
const step = (id: string, type: string, input: StepDefinition["input"] = {}, more: Partial<StepDefinition> = {}): StepDefinition => ({id,type,input,...more});
const define = (steps: StepDefinition[], more: Partial<Definition> = {}): Definition => ({trigger:{type:"event",settings:{event:"issue.found"}},steps,limit:3,...more});
function enable(s: Server, d: Definition) {
    const rule = s.rules.create(randomUUID(),{name:"규칙",project,draft:d});
    s.rules.review(rule.id,s.rules.unread(rule,d).map(u => u.hash));
    s.rules.activate(rule.id,rule.revision);
    s.publishRules();
    return rule.id;
}
const issue = (key: string) => ({id:"jira:" + key,type:"issue.found",project,data:{issue:{key}}});
async function send(s: Server, key = "A-1") { const {runs:[run]} = await s.receive(issue(key)); await s.engine.idle(); return run; }
const state = (s: Server, run: string) => status(s.run(run)).status;

it("starts one run per rule and event and keeps version, input, request ID, target and result", async () => {
    const s = await serve();
    const rule = enable(s,define([step("make","fake/write",{text:"이슈 {{issue.key}}"}),step("show","transform",{link:"{{steps.make.url}}"})],{when:[{value:"{{issue.key}}",is:"contains",to:"A-"}]}));
    const run = await send(s);
    expect(await send(s)).toBe(run);
    expect((await s.receive(issue("B-1"))).runs).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
    const saved = s.run(run);
    expect(saved).toMatchObject({rule,version:1,event:{id:"jira:A-1"},ended:{outcome:"done"},activities:{
        make:{input:{text:"이슈 A-1"},requestId:writes[0],operationVersion:"1",target:{checkout},output:{url:"https://example.invalid/1"},how:"executed"},show:{output:{link:"https://example.invalid/1"}}}});
    // A later version neither changes the old run nor starts the old event again.
    const next = s.rules.save(rule,s.rules.read(rule).revision,{name:"규칙",project,draft:define([step("other","fake/write")])});
    s.rules.activate(rule,next.revision);
    expect(await send(s)).toBe(run);
    expect(s.rules.read(rule).versions.map(v => [v.version,v.definition.steps[0].id])).toEqual([[1,"make"],[2,"other"]]);
    expect(() => s.rules.save(rule,1,{name:"x",draft:define([])})).toThrow(expect.objectContaining({code:"changed"}));
});

it("fails a step of a plugin that gives nothing back, and looks a write up before it says so", async () => {
    const s = await serve(), nothing = async () => undefined as never;
    write.mockImplementation(async (_input,{requestId}) => { writes.push(requestId); return undefined as never; });
    enable(s,define([step("make","fake/blind"),step("show","transform",{a:"b"})]));
    const found = enable(s,define([step("make","fake/write")]));
    const {runs:both} = await s.receive(issue("A-1"));
    await s.engine.idle();
    const [blind,known] = both.map(id => s.run(id)).sort((a,b) => Number(a.rule === found) - Number(b.rule === found));
    expect(blind.activities.make).toMatchObject({state:"failed",error:{code:"output"}});
    expect(blind.activities.show).toBeUndefined();
    expect(known).toMatchObject({ended:{outcome:"done"},activities:{make:{how:"reconciled",output:{url:"found"}}}});
    // Its answer about what happened may be nothing as well.
    reconcile.mockImplementation(nothing);
    const {runs:later} = await s.receive(issue("A-2"));
    await s.engine.idle();
    expect(later.map(id => s.run(id).activities.make.state)).toEqual(["failed","failed"]);
    expect(writes).toHaveLength(4);
});

it("fills in the account of the rule for code as well, in the preview and in the run", async () => {
    const s = await serve(), seen: unknown[] = [];
    context.services.contributions!.registerBuiltin("who","1",{steps:[{id:"who/am",title:"누구",effect:"read",input:{type:"object",properties:{environment:{type:"string"},profile:{type:"string"}}},output:{type:"object"},
        preview:async input => { seen.push(input); return {}; },execute:async input => { seen.push(input); return {output:{}}; }}]});
    const d = define([step("code","code",{},{code:"export default async (ccc) => { await ccc.call('who/am',{environment:'docker'}); return 1; }",grants:["who/am"]})],{profile:"team"});
    const rule = enable(s,d);
    await s.preview(d,project,{type:"issue.found",data:{}},rule);
    await send(s);
    expect(seen).toEqual([{environment:"docker",profile:"team"},{environment:"docker",profile:"team"}]);
});

it("knows the rule behind a session that CCC opened again", async () => {
    const id = randomUUID(), again = randomUUID();
    context.sessions = {list:async () => ({sessions:[]}),start:vi.fn(async () => ({id,project,refs:{cwdRef:checkout}}))} as never;
    const s = await serve(), rule = enable(s,define([step("go","session.start",{runtime:"shell",environment:"local"})]));
    const loop = enable(s,define([step("go","fake/read")],{trigger:{type:"event",settings:{event:"session.ended"}}}));
    await send(s);
    // The session ended with the computer. Its successor names it as the request.
    context.events.publish({type:"session.started",project,session:id,data:{runtime:"shell",checkouts:[checkout]}});
    context.events.publish({type:"session.ended",project,session:id,data:{runtime:"shell"}});
    context.events.publish({type:"session.started",project,session:again,data:{runtime:"shell",checkouts:[checkout],requestId:id}});
    context.events.publish({type:"session.ended",project,session:again,data:{runtime:"shell"}});
    await s.engine.idle();
    expect(s.runs.list().filter(r => r.rule === loop).map(r => r.chain)).toEqual([[rule,loop],[rule,loop]]);
});

it("delivers an answer of the next day once, also after a restart", async () => {
    const s = await serve();
    enable(s,define([step("make","fake/write"),step("ask","ask",{question:"기준 브랜치?",choices:[{id:"main",label:"main"}]}),step("ok","approve",{question:"{{steps.ask.choice}} 진행?"}),step("last","fake/write",{text:"{{steps.ask.choice}}"})]));
    const run = await send(s);
    expect(state(s,run)).toBe("answer");
    const [question] = notices.values();
    expect(question).toMatchObject({kind:"question",choices:[{id:"main"}],project,source:{feature:"automation"},about:{run}});
    s.stop();
    clock += day;
    const later = await serve();
    expect(write).toHaveBeenCalledTimes(1);
    const reply = {notice:question.key,id:question.source.id,choice:"main"};
    await Promise.all([answer(reply),answer(reply)]);
    await later.engine.idle();
    expect(state(later,run)).toBe("approval");
    await answer(reply); // late duplicate, while a different question is open
    await later.engine.idle();
    expect(state(later,run)).toBe("approval");
    const [approval] = notices.values();
    await answer({notice:approval.key,id:approval.source.id,text:"free text"});
    expect(state(later,run)).toBe("approval");
    await answer({notice:approval.key,id:approval.source.id,choice:"approve"});
    await later.engine.idle();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0]).toEqual({text:"main"});
    expect(later.run(run).ended).toMatchObject({outcome:"done",at:clock});
    expect(notices.size).toBe(0);
    expect(() => later.engine.answer(run,"ask#1",{choice:"other"})).toThrow(expect.objectContaining({code:"changed"}));
});

it("asks also with a very long answer of an agent in the question, and says that a part is missing", async () => {
    const s = await serve(), long = "처음 " + "가".repeat(9000) + " 끝";
    enable(s,define([step("sum","transform",{answer:long}),step("ok","approve",{question:"{{steps.sum.answer}}\n\n올릴까요?"}),step("ask","ask",{question:"{{steps.sum.answer}}"})]));
    const run = await send(s), shown = () => s.run(run).activities[s.run(run).activities.ask ? "ask" : "ok"].wait!.question!;
    expect(state(s,run)).toBe("approval");
    expect(shown()).toMatch(/^처음 가+\n\n… \(너무 길어 가운데를 줄였습니다\. 전체 글은 이 실행의 기록에 있습니다\.\) …\n\n가+ 끝\n\n올릴까요\?$/);
    expect(shown().length).toBeLessThanOrEqual(4000);
    expect(s.run(run).activities.ok.input.question).toBe(long + "\n\n올릴까요?");
    s.engine.answer(run,"ok#1",{choice:"approve"});
    await s.engine.idle();
    expect(state(s,run)).toBe("answer");
    expect(shown()).toContain("줄였습니다");
});

it("ends on a rejected approval and on a failed condition", async () => {
    const s = await serve();
    enable(s,define([step("ok","approve",{question:"?"}),step("make","fake/write")]));
    const run = await send(s);
    s.engine.answer(run,"ok#1",{choice:"reject"});
    await s.engine.idle();
    expect(s.run(run).ended).toMatchObject({outcome:"stopped"});
    enable(s,define([step("only","condition",{},{when:[{value:"{{issue.key}}",is:"equals",to:"no"}]}),step("make","fake/write")]));
    await send(s,"A-2");
    expect(write).not.toHaveBeenCalled();
});

it("holds the fourth run at the limit and starts it when a place is free", async () => {
    const s = await serve();
    enable(s,define([step("ask","ask",{question:"?"}),step("make","fake/write")]));
    const ids = [];
    for (const key of ["A-1","A-2","A-3","A-4","A-5"]) { ids.push(await send(s,key)); clock++; }
    expect(ids.map(id => state(s,id))).toEqual(["answer","answer","answer","queued","queued"]);
    s.stop();
    const later = await serve();
    expect(ids.map(id => state(later,id))).toEqual(["answer","answer","answer","queued","queued"]);
    later.engine.answer(ids[1],"ask#1",{text:"끝"});
    await later.engine.idle();
    expect(ids.map(id => state(later,id))).toEqual(["answer","done","answer","answer","queued"]);
    later.engine.cancel(ids[0]);
    await later.engine.idle();
    expect(ids.map(id => state(later,id))).toEqual(["cancelled","done","answer","answer","answer"]);
});

it("looks a lost write up instead of writing again, and asks when nobody can tell", async () => {
    const s = await serve();
    write.mockImplementationOnce(async (_i,{requestId}) => { writes.push(requestId); throw Object.assign(new Error("lost"),{code:"unconfirmed"}); });
    enable(s,define([step("make","fake/write")]));
    const run = await send(s);
    expect(s.run(run).activities.make).toMatchObject({state:"done",how:"reconciled",output:{url:"found"}});
    expect(write).toHaveBeenCalledTimes(1);

    write.mockImplementation(async (_i,{requestId}) => { writes.push(requestId); throw Object.assign(new Error("lost"),{code:"unconfirmed"}); });
    const rule = enable(s,define([step("make","fake/blind"),step("after","fake/read")],{trigger:{type:"manual",settings:{}}}));
    const start = async () => { const {run} = s.start(rule,randomUUID(),{}); await s.engine.idle(); return run; };
    const blind = await start();
    expect(state(s,blind)).toBe("unconfirmed");
    expect(write).toHaveBeenCalledTimes(2);
    // Operations without reconcile omit the dead "recheck" choice and show human-readable title ("확인 불가").
    const blindNotice = [...notices.values()].at(-1)!;
    expect(blindNotice.choices?.map(c => c.id)).toEqual(["done","retry","stop"]);
    expect(blindNotice.text).toContain("확인 불가");
    expect(() => s.engine.answer(blind,"make#1",{choice:"recheck"})).toThrow(expect.objectContaining({code:"invalid"}));
    s.engine.answer(blind,"make#1",{choice:"done"});
    await s.engine.idle();
    expect(s.run(blind)).toMatchObject({ended:{outcome:"done"},activities:{make:{how:"confirmed"}}});
    // Operations WITH reconcile returning undefined still include "recheck", and step title overrides op title.
    reconcile.mockImplementation(async () => { throw Object.assign(new Error("still unclear"),{code:"unconfirmed"}); });
    const namedRule = enable(s,define([step("make","fake/write",{},{title:"내 쓰기 단계"})],{trigger:{type:"manual",settings:{}}}));
    const {run:recheckable} = s.start(namedRule,randomUUID(),{});
    await s.engine.idle();
    expect([...notices.values()].at(-1)?.choices?.map(c => c.id)).toEqual(["recheck","done","retry","stop"]);
    expect([...notices.values()].at(-1)?.text).toContain("내 쓰기 단계");
    s.engine.answer(recheckable,"make#1",{choice:"recheck"});
    await s.engine.idle();
    expect(state(s,recheckable)).toBe("unconfirmed");
    s.engine.answer(recheckable,"make#2",{choice:"done"});
    await s.engine.idle();
    // Nested code/0 unconfirmed shows operation title, not raw "code/0".
    const codeRule = enable(s,define([step("c","code",{},{code:"export default async (ccc) => ccc.call('fake/blind',{})",grants:["fake/blind"]})],{trigger:{type:"manual",settings:{}}}));
    const {run:nested} = s.start(codeRule,randomUUID(),{});
    await s.engine.idle();
    expect([...notices.values()].at(-1)?.text).toContain("확인 불가");
    expect([...notices.values()].at(-1)?.text).not.toContain("c/0");
    s.engine.answer(nested,"c/0#1",{choice:"stop"});
    await s.engine.idle();
    const again = await start();
    write.mockResolvedValue({output:{}});
    s.engine.answer(again,"make#1",{choice:"retry"});
    await s.engine.idle();
    expect(s.run(again).activities.make).toMatchObject({state:"done",group:2});
    expect(s.run(again).activities.make.requestId).not.toBe(s.run(again).activities.make.earlier);
});

it("continues from a failed step only, and checks the earlier attempt first", async () => {
    const s = await serve();
    enable(s,define([step("first","fake/write"),step("second","fake/write",{text:"x"}),step("third","fake/write")]));
    write.mockImplementationOnce(write.getMockImplementation()!).mockRejectedValueOnce(Object.assign(new Error("거절됨"),{code:"denied"}));
    const run = await send(s);
    expect(s.run(run).activities.second).toMatchObject({state:"failed",error:{code:"denied",message:"거절됨"}});
    expect([state(s,run),[...notices.values()][0].kind]).toEqual(["failed","failed"]);
    s.engine.retry(run,"second",1);
    expect(() => s.engine.retry(run,"second",1)).toThrow(expect.objectContaining({code:"changed"}));
    await s.engine.idle();
    expect(s.run(run)).toMatchObject({retried:true,ended:{outcome:"done"},activities:{first:{group:1},second:{group:2}}});
    expect(write).toHaveBeenCalledTimes(4);
    expect(notices.size).toBe(0);
    // Its input could not be prepared: the step is prepared again.
    const rule = enable(s,define([step("a","ask",{question:"{{issue.missing}}"})],{trigger:{type:"manual",settings:{}}}));
    const broken = s.start(rule,"1".repeat(8),{issue:{}}).run;
    await s.engine.idle();
    expect(s.run(broken).activities.a).toMatchObject({unprepared:true,error:{code:"input"}});
    s.engine.retry(broken,"a",1);
    await s.engine.idle();
    expect(state(s,broken)).toBe("failed");
});

it("pauses between steps, cancels a hanging step, and waits for limits and times", async () => {
    const s = await serve();
    let finish = (_: unknown) => { /* set below */ };
    write.mockImplementationOnce(() => new Promise(done => { finish = done as typeof finish; }));
    enable(s,define([step("a","fake/write"),step("pause","delay",{minutes:60}),step("b","fake/write")]));
    const {runs:[run]} = await s.receive(issue("A-1"));
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    s.engine.pause(run);
    finish({output:{}});
    await s.engine.idle();
    expect(s.run(run).activities).toMatchObject({a:{state:"done"}});
    expect([state(s,run),Object.keys(s.run(run).activities)]).toEqual(["paused",["a"]]);
    s.engine.resume(run); await s.engine.idle();
    expect(state(s,run)).toBe("time");
    clock += 30 * 60000; s.engine.tick(); await s.engine.idle();
    expect(state(s,run)).toBe("time");
    s.stop();
    clock += 30 * 60000;
    const later = await serve();
    expect(state(later,run)).toBe("done");

    const calls = write.mock.calls.length;
    write.mockResolvedValueOnce({wait:{reason:"limit",key:"account:claude",until:clock + 1000}});
    const limited = await send(later,"A-2");
    expect(status(later.run(limited))).toMatchObject({status:"limit",wait:{until:clock + 1000}});
    // The user does not want to wait for the next look.
    write.mockResolvedValueOnce({wait:{reason:"limit",key:"account:claude",until:clock + 1000}});
    later.engine.look(limited); await later.engine.idle();
    expect([state(later,limited),write.mock.calls.length]).toEqual(["limit",calls + 2]);
    clock += 1000; later.engine.tick(); await later.engine.idle();
    expect(state(later,limited)).toBe("time");

    write.mockImplementationOnce(() => new Promise(() => { /* never */ }));
    const {runs:[hanging]} = await later.receive(issue("A-3"));
    await vi.waitFor(() => expect(later.run(hanging).activities.a?.state).toBe("started"));
    later.engine.cancel(hanging);
    await later.engine.idle();
    expect(state(later,hanging)).toBe("cancelled");
});

it("waits for a session end that happened while no server ran, and does not feed itself", async () => {
    const id = randomUUID();
    let current = "running";
    context.sessions = {list:async () => ({sessions:[{id,project,state:current,refs:{runtime:"shell",cwdRef:checkout},requestId:"r",exitCode:0}]}),
        start:vi.fn(async () => ({id,project,refs:{cwdRef:checkout}}))} as never;
    const s = await serve();
    const rule = enable(s,define([step("go","session.start",{runtime:"shell",environment:"local"}),step("wait","session.wait",{session:"{{steps.go.session}}"}),step("make","fake/write")]));
    const loop = enable(s,define([step("go","session.start",{runtime:"shell",environment:"local"})],{trigger:{type:"event",settings:{event:"session.ended"}}}));
    const run = await send(s);
    expect(status(s.run(run))).toMatchObject({status:"event",wait:{key:"session.ended:" + id}});
    expect(context.sessions.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({origin:"automation"}));
    s.stop();
    current = "exited";
    const later = await serve();
    expect(later.run(run)).toMatchObject({rule,ended:{outcome:"done"},activities:{wait:{output:{state:"exited",exitCode:0}}}});
    // The end of the session starts the other rule once. Its own session never starts it again.
    const loops = () => later.runs.list().filter(r => r.rule === loop);
    await vi.waitFor(() => expect(loops()).toHaveLength(1));
    expect(loops()[0]).toMatchObject({event:{id:"session.ended:" + id},chain:[rule,loop]});
    context.events.publish({type:"session.ended",project,session:id,data:{runtime:"shell"}});
    await later.engine.idle();
    expect(loops()).toHaveLength(1);
});

it("uses plugin triggers only while their rule is on, and schedules once per due time", async () => {
    const s = await serve();
    const rule = enable(s,define([step("make","fake/write",{text:"{{key}}"})],{trigger:{type:"fake/issues",settings:{}}}));
    emit!({id:"7",data:{key:"Z-7"}}); emit!({id:"7",data:{key:"Z-7"}});
    await s.engine.idle();
    expect(writes).toHaveLength(1);
    s.rules.enable(rule,false); s.publishRules();
    expect(stopped?.aborted).toBe(true);
    emit!({id:"8",data:{key:"Z-8"}});
    expect(s.rules.check(define([step("a","fake/read")],{trigger:{type:"fake/issues",settings:{token:"x"}}}),project)[0].text).toContain("비밀");

    const daily = enable(s,define([step("make","fake/write")],{trigger:{type:"schedule",settings:{zone:"Asia/Seoul",time:"10:00",days:[0,1,2,3,4,5,6],missed:"once"}}}));
    s.stop();
    clock += 5 * day;
    const later = await serve();
    const again = await (async () => { later.stop(); return serve(); })();
    await again.engine.idle();
    const runs = again.runs.list().filter(r => r.rule === daily);
    expect(runs.map(r => [r.event.data,r.ended?.outcome])).toEqual([[{scheduled:Date.parse("2026-12-25T01:00:00Z"),late:true},"done"]]);
    expect(writes).toHaveLength(2);
});

it("runs code with the same history, permissions and waits as visual steps", async () => {
    const s = await serve();
    const code = `export default async function (ccc: any) {
        const made = await ccc.call("fake/write",{text:ccc.event.data.issue.key});
        const reply = await ccc.call("ask",{question:"계속?"});
        const [one,two] = await Promise.all([ccc.call("fake/write",{text:reply.text as string}),ccc.call("fake/read",{})]);
        return {made:made.url,one:one.url,n:two.n};
    }`;
    const draft = define([step("code","code",{},{code,grants:["fake/write","fake/read","ask"],output:{type:"object",properties:{n:{type:"integer"},made:{type:"string"}}}}),step("after","fake/write",{text:"{{steps.code.made}}"})]);
    const rule = s.rules.create(randomUUID(),{name:"코드",project,draft});
    expect(() => s.rules.activate(rule.id,1)).toThrow(expect.objectContaining({code:"review-needed"}));
    s.rules.review(rule.id,s.rules.unread(rule,draft).map(u => u.hash));
    s.rules.activate(rule.id,1);
    // Wider permissions count as different code.
    const wider = define([{...draft.steps[0],grants:["fake/write","fake/read","ask","fake/blind"]}]);
    expect(s.rules.unread(s.rules.read(rule.id),wider)).toHaveLength(1);

    const run = await send(s);
    expect(status(s.run(run))).toMatchObject({status:"answer",step:"code/1"});
    s.stop();
    clock += day;
    const later = await serve();
    later.engine.answer(run,"code/1#1",{text:"네"});
    await later.engine.idle();
    expect(later.run(run)).toMatchObject({ended:{outcome:"done"},activities:{"code/0":{input:{text:"A-1"},group:1},code:{output:{made:"https://example.invalid/1",one:"https://example.invalid/2",n:1}}}});
    expect(write.mock.calls.map(c => c[0])).toEqual([{text:"A-1"},{text:"네"},{text:"https://example.invalid/1"}]);

    const bad = async (source: string, grants: string[] = []) => {
        const id = enable(later,define([step("code","code",{},{code:source,grants})],{trigger:{type:"manual",settings:{}}}));
        const {run} = later.start(id,randomUUID(),{});
        await later.engine.idle();
        return later.run(run).activities.code.error;
    };
    expect(await bad(`export default async (ccc: any) => { try { await ccc.call("fake/write",{}) } catch {} return 1 }`)).toMatchObject({code:"not-allowed"});
    expect(write).toHaveBeenCalledTimes(3);
});

it("previews without a single write", async () => {
    const s = await serve();
    context.sessions.start = vi.fn();
    const d = define([step("git","fake/read"),step("make","fake/write",{text:"{{issue.key}}"}),step("go","session.start",{runtime:"claude",environment:"local",prompt:"/talos:develop {{issue.key}}"}),
        step("wait","session.wait",{session:"{{steps.go.session}}"}),step("no","fake/write",{},{when:[{value:"{{steps.git.n}}",is:"equals",to:2}]}),step("code","code",{},{code:"export default async (ccc) => ccc.call('fake/write',{text:'z'})",grants:["fake/write"]})]);
    const before = s.runs.list().length;
    const rule = s.rules.create(randomUUID(),{name:"p",draft:d});
    const show = (id?: string) => s.preview(d,project,{type:"issue.found",data:{issue:{key:"A-9"}}},id);
    const {steps} = await show(rule.id);
    expect(steps.map(x => [x.step,x.state])).toEqual([["git","ready"],["make","ready"],["go","ready"],["wait","later"],["no","skipped"],["code","unavailable"]]);
    expect(steps[2].shows).toMatchObject({folder:join(home,"app"),runtime:"claude",arguments:["/talos:develop A-9"]});
    s.rules.review(rule.id,s.rules.unread(rule,d).map(u => u.hash));
    expect((await show()).steps.at(-1)).toMatchObject({state:"unavailable"});
    const {steps:reviewed} = await show(rule.id);
    expect(reviewed.at(-1)).toMatchObject({state:"later",calls:[{operation:"fake/write",effect:"write",input:{text:"z"},shows:{would:{text:"z"}}}]});
    await delay(50);
    expect([write.mock.calls.length,vi.mocked(context.sessions.start).mock.calls.length,notices.size,s.runs.list().length - before]).toEqual([0,0,0,0]);
});

it("marks git.push as project-scoped and trust-gated, keeps undefined preview unavailable, passes fresh rule to watcher, and publishes automation.rules on review/webhook", async () => {
    expect(inProject.has("git.push")).toBe(true);
    expect(needsTrust(define([step("p","git.push",{checkout})]))).toBe(true);
    expect(needsTrust(define([step("c","code",{},{grants:["git.push"]})]))).toBe(true);

    // Operation preview returning undefined stays unavailable (never shows: null).
    const plugins = context.services.contributions as unknown as ReturnType<typeof localRegistry>;
    plugins.registerBuiltin("undef","1",{steps:[{id:"undef/noop",title:"빈 미리보기",effect:"read",input:{type:"object"},output:{type:"object"},
        preview:async () => undefined as never,execute:async () => ({output:{}})}]});
    const s = await serve();
    const previewRes = await s.preview(define([step("u","undef/noop")]),project,{type:"issue.found",data:{}});
    expect(previewRes.steps[0]).toMatchObject({step:"u",state:"unavailable"});
    expect("shows" in previewRes.steps[0]).toBe(false);

    // Watcher offer() receives updated rule after rule edit (e.g., adding opensWork step triggers board.automatic).
    const automatic = vi.fn(async (_r,_i,_m,start: () => unknown) => start());
    context.services.board = {automatic} as never;
    const watchedId = enable(s,define([step("r","fake/read")],{trigger:{type:"fake/issues",settings:{}}}));
    const edited = s.rules.save(watchedId,s.rules.read(watchedId).revision,{name:"수정됨",project,
        draft:define([step("s","session.start",{runtime:"claude",environment:"local"})],{trigger:{type:"fake/issues",settings:{}}})});
    s.rules.activate(watchedId,edited.revision);
    emit!({id:"ev-1",data:{connection:"c",issue:{key:"K-1",title:"t"}}});
    await delay(30);
    await s.engine.idle();
    expect(automatic).toHaveBeenCalledTimes(1);

    // Feature actions automationReview, automationWebhook, automationWebhookMoved publish automation.rules.
    const published: string[] = [];
    const origPublish = context.events.publish.bind(context.events);
    context.events.publish = e => { published.push(e.type); return origPublish(e); };
    const feature = createAutomationFeature(context);
    await feature.start?.();
    try {
        const created = await feature.actions!.automationCreate.run({requestId:randomUUID(),name:"웹훅",project,
            draft:define([step("c","code",{},{code:"export default () => 1"})],{trigger:{type:"webhook",settings:{}}})} as never) as {id: string; unread: {hash: string}[]};
        published.length = 0;
        await feature.actions!.automationReview.run({rule:created.id,hashes:created.unread.map(u => u.hash)} as never);
        expect(published).toContain("automation.rules");
        published.length = 0;
        await feature.actions!.automationWebhook.run({rule:created.id} as never);
        expect(published).toContain("automation.rules");
        published.length = 0;
        await feature.actions!.automationWebhookMoved.run({rule:created.id} as never);
        expect(published).toContain("automation.rules");
    } finally { feature.stop?.(); }
});

it.skipIf(process.platform === "win32")("finds a real shell again after its start answer was lost", async () => {
    const owner = ownerClient({launcher});
    try {
        let lose = true;
        const real = createSessions({projects:context.projects,owner:{...owner,call:(async (method: "start", ...rest: [never, boolean?]) => {
            const value = await owner.call(method,...rest);
            if (method === "start" && lose) { lose = false; throw new TerminalError("unconfirmed","The terminal did not confirm this request."); }
            return value;
        }) as typeof owner.call},entry:"/ccc/index.js",hosted:() => undefined,host:async () => { throw new Error("no agents here"); }});
        context.sessions = real;
        const s = await serve();
        enable(s,define([step("go","session.start",{runtime:"shell",environment:"local"})]));
        const run = await send(s);
        const {sessions} = await real.list(project);
        expect(lose).toBe(false);
        expect(sessions).toHaveLength(1);
        expect(s.run(run)).toMatchObject({ended:{outcome:"done"},activities:{go:{how:"reconciled",output:{session:sessions[0].id}}}});
    } finally { owner.close(); await stopOwner(home); }
});
