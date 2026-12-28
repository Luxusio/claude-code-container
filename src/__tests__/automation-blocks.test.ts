import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AutomationStep, AutomationTrigger } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { Definition, StepDefinition } from "../automation/domain/rule.js";
import { pastEvents } from "../automation/adapters/past-events.js";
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

const fails = (text = "연결 실패") => write.mockImplementationOnce(async () => { throw Object.assign(new Error(text),{code:"offline"}); });
const outputs = (s: Server, run: string) => Object.fromEntries(Object.values(s.run(run).activities).map(a => [a.path,a.state === "done" ? a.output : a.state]));

it("runs the steps for a failure once, with the failed step and its reason, and the run stays failed", async () => {
    const s = await serve();
    enable(s,define([step("make","fake/write"),step("never","fake/write")],{failed:[step("tell","transform",{text:"{{failure.title}}: {{failure.message}}"}),step("send","fake/write",{text:"{{steps.tell.text}}"})]}));
    fails();
    const run = await send(s);
    expect(outputs(s,run)).toMatchObject({make:"failed",tell:{text:expect.stringMatching(/연결 실패/)}});
    expect(outputs(s,run)).not.toHaveProperty("never");
    expect(write).toHaveBeenCalledTimes(2);
    expect(state(s,run)).toBe("failed");
    // A restart does not run them again.
    s.stop();
    const later = await serve();
    expect(write).toHaveBeenCalledTimes(2);
    // The user goes on after the cause is gone. The run ends well and the failure steps are not repeated.
    const made = later.run(run).activities.make;
    later.engine.retry(run,"make",made.group);
    await later.engine.idle();
    expect(state(later,run)).toBe("done");
    expect(outputs(later,run)).toHaveProperty("never");
    expect(write).toHaveBeenCalledTimes(4);
});

it("starts nothing more when a step for a failure fails itself, and says both reasons", async () => {
    const s = await serve();
    enable(s,define([step("make","fake/write")],{failed:[step("send","fake/write"),step("more","fake/write")]}));
    fails("첫 이유"); fails("둘째 이유");
    const run = await send(s);
    expect(write).toHaveBeenCalledTimes(2);
    expect(state(s,run)).toBe("failed");
    expect(notices.size).toBe(1);
    const [notice] = notices.values();
    expect(notice.text).toContain("첫 이유");
    expect(notice.text).toContain("둘째 이유");
});

it("runs a group or its other branch, by tests within tests", async () => {
    const s = await serve(), urgent = [{any:[{value:"{{issue.key}}",is:"equals" as const,to:"A-1"},{all:[{value:"{{issue.key}}",is:"contains" as const,to:"B"},{value:"{{issue.key}}",is:"contains" as const,to:"2"}]}]}];
    enable(s,define([step("yes","transform",{a:1},{when:urgent,group:{id:"g1",title:"급하면"}}),step("no","transform",{b:1},{when:[{not:urgent}],group:{id:"g2",title:"아니면"}})]));
    for (const [key,taken] of [["A-1","yes"],["B-2","yes"],["B-3","no"]]) {
        const done = outputs(s,await send(s,key));
        expect([key,...["yes","no"].filter(id => done[id] !== "skipped")]).toEqual([key,taken]);
    }
});

it("uses the named settings of the rule, and refuses two with one name", async () => {
    const s = await serve(), settings = [{name:"channel",title:"알릴 곳",value:"#ops"}];
    const d = define([step("make","fake/write",{text:"{{settings.channel}}"})],{settings});
    const rule = enable(s,d);
    await send(s);
    expect(write.mock.calls[0][0]).toMatchObject({text:"#ops"});
    expect(s.rules.check({...d,settings:[...settings,...settings]},project).some(p => !p.warning)).toBe(true);
    expect(s.rules.check(define([step("make","fake/write",{text:"{{settings.nothing}}"})],{settings}),project).some(p => !p.warning)).toBe(true);
    expect(s.rules.read(rule).versions[0].definition.settings).toEqual(settings);
});

it("counts what reached the rule, by the time of the event, and forgets it when the user says so", async () => {
    const s = await serve(), same = {field:"issue.service",value:"결제"};
    const d = define([step("many","events.count",{minutes:10,...same}),step("last","events.since",same),step("late","delay",{minutes:60}),step("still","events.count",{minutes:10,...same})],{limit:20});

    const rule = enable(s,d);
    const found = async (n: number, service: string) => { const {runs:[run]} = await s.receive({id:"e" + n,type:"issue.found",project,data:{issue:{key:"A-" + n,service}}}); await s.engine.idle(); return run; };
    const first = await found(1,"결제");
    expect(outputs(s,first)).toMatchObject({many:{count:1},last:{found:false}});
    clock += 4 * 60000; await found(2,"검색");
    clock += 60000; const third = await found(3,"결제");
    expect(outputs(s,third)).toMatchObject({many:{count:2},last:{found:true,minutes:5}});
    // The same event again counts once.
    await found(3,"결제");
    expect(pastEvents.read(rule).map(e => e.id)).toEqual(["e1","e2","e3"]);
    clock += 60 * 60000; await found(4,"결제"); s.round(); await s.engine.idle();
    // A step that ran an hour later still counts from its own event.
    expect(outputs(s,first)).toMatchObject({still:{count:1}});
    pastEvents.clear(rule);
    expect(pastEvents.read(rule)).toEqual([]);
    const fifth = await found(5,"결제");
    expect(outputs(s,fifth)).toMatchObject({many:{count:1}});
    s.remove(rule);
    expect(pastEvents.read(rule)).toEqual([]);
});

it("compares the values of events that are too large to keep, and does not guess", async () => {
    const s = await serve(), text = "가".repeat(5000);
    const d = define([step("last","events.since",{field:"issue.service",value:"결제"}),step("long","events.count",{minutes:60,field:"issue.text",value:text})],{limit:20});
    const rule = enable(s,d);
    const found = async (n: number, issue: object, more = {}) => { clock += 60000; const {runs:[run]} = await s.receive({id:"e" + n,type:"issue.found",project,data:{rows:Array(50).fill({a:"b"}),...more,issue:{key:"A-" + n,...issue}} as never}); await s.engine.idle(); return run; };
    expect(outputs(s,await found(1,{service:"결제",text}))).toMatchObject({last:{found:false},long:{count:1}});
    expect(outputs(s,await found(2,{service:"결제",text}))).toMatchObject({last:{found:true,minutes:1},long:{count:2}});
    // Kept without its content, so a trial does not take a part for the whole.
    expect(pastEvents.read(rule).map(e => [e.data,e.fields!["issue.key"],e.partial])).toEqual([[undefined,"A-1",undefined],[undefined,"A-2",undefined]]);
    // Something without the value has not had it. If there was no room, nobody knows.
    expect(outputs(s,await found(3,{text}))).toMatchObject({last:{found:true,minutes:1}});
    const many = Object.fromEntries(Array.from({length:400},(_,n) => ["n" + n,"x".repeat(20)]));
    await found(4,{service:"결제"},many);
    expect(outputs(s,await found(5,{service:"결제"}))).toMatchObject({last:{found:true,minutes:1},long:{count:4}});
    // The user compares something else now, for which there was no room.
    s.rules.save(rule,s.rules.read(rule).revision,{name:"규칙",project,draft:define([step("last","events.since",{field:"issue.key",value:"A-1"})],{limit:20})});
    s.rules.activate(rule,s.rules.read(rule).revision);
    const unclear = await found(6,{service:"결제"});
    expect(s.run(unclear).activities.last).toMatchObject({state:"failed",error:{message:expect.stringContaining("비교할 값을 다른 것으로")}});
});

it("does not take a large event of an earlier CCC for one without the value", async () => {
    const s = await serve(), same = {field:"issue.service",value:"결제"}, rule = enable(s,define([step("many","events.count",{minutes:10,...same})],{limit:20}));
    const found = async (n: number) => { const {runs:[run]} = await s.receive({id:"e" + n,type:"issue.found",project,data:{issue:{key:"A-" + n,service:"결제"}}}); await s.engine.idle(); return s.run(run).activities.many; };
    pastEvents.keep(rule,{id:"old",type:"issue.found",at:clock});
    expect(await found(1)).toMatchObject({state:"failed",error:{message:expect.stringContaining("비교할 값을 다른 것으로")}});
    // Outside the asked time it says nothing.
    clock += 11 * 60000;
    expect(await found(2)).toMatchObject({state:"done",output:{count:1}});
});

it("knows the hours and days of a place, also past midnight", async () => {
    const s = await serve();
    // 2026-12-21 is a Monday.
    const night = {zone:"Asia/Seoul",days:[1],from:"22:00",to:"06:00"}, day = {zone:"Asia/Seoul",days:[1,2,3,4,5],from:"09:00",to:"18:00"};
    enable(s,define([step("night","time.check",night),step("day","time.check",day)],{limit:20}));
    const at = async (time: string) => { clock = Date.parse(time + "+09:00"); const o = outputs(s,await send(s,"T-" + clock)) as Record<string,{within: boolean; weekday: string}>; return [o.night.within,o.day.within,o.day.weekday]; };
    expect(await at("2026-12-21T09:00:00")).toEqual([false,true,"월"]);
    expect(await at("2026-12-21T18:00:00")).toEqual([false,false,"월"]);
    expect(await at("2026-12-21T23:00:00")).toEqual([true,false,"월"]);
    // The night of Monday lasts until Tuesday morning. The night that began on Sunday does not count.
    expect(await at("2026-12-22T05:59:00")).toEqual([true,false,"화"]);
    expect(await at("2026-12-22T06:00:00")).toEqual([false,false,"화"]);
    expect(await at("2026-12-28T05:00:00")).toEqual([false,false,"월"]);
});

it("takes the same time twice for that minute only", async () => {
    const s = await serve();
    enable(s,define([step("noon","time.check",{zone:"Asia/Seoul",from:"12:00",to:"12:00"})],{limit:20}));
    const at = async (time: string) => { clock = Date.parse(time + "+09:00"); return (outputs(s,await send(s,"T-" + clock)) as Record<string,{within: boolean}>).noon.within; };
    expect([await at("2026-12-21T11:59:00"),await at("2026-12-21T12:00:30"),await at("2026-12-21T12:01:00"),await at("2026-12-22T00:00:00")]).toEqual([false,true,false,false]);
});
