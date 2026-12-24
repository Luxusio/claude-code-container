import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApplets, type Proposal } from "../applet/application/index.js";
import { asked, problemOf, ruleOf, summary, wrongValue, type Applet, type AppletDraft } from "../applet/domain/index.js";
import { createAppletFeature } from "../applet/presentation/feature.js";
import { localRegistry } from "../automation/adapters/steps.js";
import { subject, trackedIssue } from "../automation/domain/run.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const draft = (project: string = randomUUID()): AppletDraft => ({name:"변경 검토",icon:"review",project,runtime:"claude",work:{skill:{plugin:"team",skill:"review"}},
    inputs:[{name:"브랜치",kind:"choice",choices:["main","dev"]},{name:"중점",kind:"long",optional:true}]});

it("what the user gives reaches the agent as text with names, and only what was given", () => {
    const app = draft();
    expect(asked(app,{브랜치:"dev",중점:" "})).toBe("브랜치: dev");
    expect(asked(app,{브랜치:"dev",중점:"속도\n이름"})).toBe("브랜치: dev\n중점:\n속도\n이름");
    expect(asked({inputs:[{name:"입력",kind:"text",bare:true}]},{입력:"지난주"})).toBe("지난주");
    expect(asked({inputs:[]},{})).toBe("입력 없이 실행했습니다."); // a first message is never empty
    expect(summary(app,{브랜치:"dev",중점:"속도\n이름"})).toBe("dev, 속도 이름");
    expect(wrongValue(app,{})?.name).toBe("브랜치");
    expect(wrongValue(app,{브랜치:"other"})?.name).toBe("브랜치");
    expect(wrongValue(app,{브랜치:"main"})).toBeUndefined();
});

it("an app that could not work is refused with its reason", () => {
    const app = draft();
    expect(problemOf(app)).toBeUndefined();
    expect(problemOf({...app,inputs:[app.inputs[0],app.inputs[0]]})).toMatch("겹칩니다");
    expect(problemOf({...app,inputs:[{name:"a",kind:"choice"}]})).toMatch("하나 이상");
    expect(problemOf({...app,inputs:[{name:"a",kind:"text",bare:true},{name:"b",kind:"text"}]})).toBeTruthy();
    expect(problemOf({...app,work:{task:"{{event.data}}"}})).toBeTruthy();
});

it("a run says what it is about, and an app is never taken for an issue", () => {
    expect(subject({data:{app:{about:"dev",ask:"브랜치: dev"}}})).toEqual({key:"dev"});
    expect(subject({data:{app:{about:""}}})).toBeUndefined();
    expect(trackedIssue({app:{about:"AB-1"},connection:"c"})).toBeUndefined();
    expect(trackedIssue({issue:{key:"AB-1"},connection:"c"})).toEqual({connection:"c",key:"AB-1"});
});

function list<T>() { const kept: T[] = []; return {read:() => structuredClone(kept),update:<R>(change: (v: T[]) => R) => change(kept)}; }
function setup() {
    const rule = vi.fn(async (_id: string, _content: ReturnType<typeof ruleOf>, earlier?: string) => earlier ?? "rule"), start = vi.fn(async () => ({run:"run"})), dropRule = vi.fn(async () => {});
    const applets = createApplets({store:list<Applet>(),proposals:list<Proposal>(),now:() => 1,refuse:(code,message) => Object.assign(new Error(message),{code}),
        place:() => ({environment:"docker",profile:"work"}),rule,dropRule,start});
    return {applets,rule,start,dropRule};
}
it("an app is made once, keeps what was given last and forgets inputs that are gone", async () => {
    const {applets,rule,start,dropRule} = setup(), app = draft(), id = randomUUID();
    expect((await applets.create(id,app)).id).toBe((await applets.create(id,app)).id);
    expect(applets.list()).toHaveLength(1);
    expect(rule.mock.calls[0][1].draft.steps[0].input).toMatchObject({environment:"docker",profile:"work",skill:{plugin:"team",skill:"review"},prompt:"{{app.ask}}"});
    await expect(applets.run(id,randomUUID(),{})).rejects.toMatchObject({code:"invalid"});
    expect(start).not.toHaveBeenCalled();
    const request = randomUUID();
    expect(await applets.run(id,request,{브랜치:"dev",중점:"속도"})).toEqual({run:"run"});
    expect(start).toHaveBeenCalledWith("rule",request,{app:{ask:"브랜치: dev\n중점: 속도",about:"dev, 속도",values:{브랜치:"dev",중점:"속도"}}});
    const saved = await applets.save(id,1,{...app,inputs:[app.inputs[0]]});
    expect([saved.revision,saved.values]).toEqual([2,{브랜치:"dev"}]);
    await expect(applets.save(id,1,app)).rejects.toMatchObject({code:"changed"});
    await applets.remove(id);
    expect(dropRule).toHaveBeenCalledWith("rule");
    await expect(applets.run(id,randomUUID(),{브랜치:"dev"})).rejects.toMatchObject({code:"not-found"});
});
it("the last design of a session counts, and only the newest are kept", () => {
    const {applets} = setup(), app = draft();
    applets.propose("s",app); applets.propose("s",{...app,name:"둘째"});
    expect(applets.proposal("s")?.name).toBe("둘째");
    for (let i = 0; i < 20; i++) applets.propose("n" + i,app);
    expect(applets.proposal("s")).toBeUndefined();
});

let home: string, features: Feature[];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); features = []; });
afterEach(async () => { for (const f of features.reverse()) await f.stop?.(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
it("a project that the user has not allowed gets neither an app nor an automation", async () => {
    const projects = nativeProjects(), {project:{id:project}} = projects.open(home), report = vi.fn();
    const context = {projects,owner:{},events:createEvents(Date.now,report),operations:nativeOperations(),report,origin:() => "",
        sessions:{list:async () => ({sessions:[]})},services:{contributions:localRegistry(),environments:{standard:() => ({environment:"local"})}}} as unknown as FeatureContext;
    features = [createAutomationFeature,createAppletFeature].map(create => create(context));
    for (const f of features) await f.start?.();
    const call = async (name: string, input: object = {}) => { const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!; return await run(schema.parse(input) as never) as any; };
    const request = {requestId:randomUUID(),draft:draft(project)};
    await expect(call("appletCreate",request)).rejects.toMatchObject({code:"trust-needed"});
    expect([(await call("appletList")).applets,(await call("automationList")).rules]).toEqual([[],[]]);
    await expect(call("appletCreate",{...request,draft:draft()})).rejects.toMatchObject({code:"unknown-project"});
});
