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
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountMaking } from "../../web/applet/make.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";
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
    expect(problemOf({...app,inputs:[{name:"a",kind:"choice"}]})).toBe("a: 고를 수 있는 값을 하나 이상 적으세요.");
    expect(problemOf({...app,inputs:[{name:"a",kind:"text",bare:true},{name:"b",kind:"text"}]})).toBeTruthy();
    expect(problemOf({...app,work:{task:"{{event.data}}"}})).toBeTruthy();
    expect(problemOf({...app,work:{task:" - 하나\n- 둘"}})).toMatch("시작할 수 없습니다");
});

it("a run says what it is about, and an app is never taken for an issue", () => {
    expect(subject({data:{app:{about:"dev",ask:"브랜치: dev"}}})).toEqual({key:"dev"});
    expect(subject({data:{app:{about:""}}})).toBeUndefined();
    expect(trackedIssue({app:{about:"AB-1"},connection:"c"})).toBeUndefined();
    expect(trackedIssue({issue:{key:"AB-1"},connection:"c"})).toEqual({connection:"c",key:"AB-1"});
});

function list<T>() { const kept: T[] = []; return {read:() => structuredClone(kept),update:<R>(change: (v: T[]) => R) => change(kept)}; }
function setup() {
    const rule = vi.fn(async (_id: string, _content: ReturnType<typeof ruleOf>, earlier?: string) => earlier ?? "rule"), start = vi.fn(async () => ({run:"run"})), dropRule = vi.fn(async () => {}), hasRule = vi.fn(() => true);
    const applets = createApplets({store:list<Applet>(),proposals:list<Proposal>(),now:() => 1,refuse:(code,message) => Object.assign(new Error(message),{code}),
        place:() => ({environment:"docker",profile:"work"}),rule,hasRule,dropRule,start});
    return {applets,rule,hasRule,start,dropRule};
}
it("an app is made once, keeps what was given last and forgets inputs that are gone", async () => {
    const {applets,rule,start,dropRule} = setup(), app = draft(), id = randomUUID();
    expect((await applets.create(id,app)).id).toBe((await applets.create(id,app)).id);
    expect(applets.list()).toHaveLength(1);
    expect(rule.mock.calls[0][1].draft.steps[0].input).toMatchObject({environment:"docker",profile:"work",skill:{plugin:"team",skill:"review"},prompt:"{{app.input}}"});
    await expect(applets.run(id,randomUUID(),{})).rejects.toMatchObject({code:"invalid"});
    expect(start).not.toHaveBeenCalled();
    const request = randomUUID();
    expect(await applets.run(id,request,{브랜치:"dev",중점:"속도"})).toEqual({run:"run"});
    expect(start).toHaveBeenCalledWith("rule",request,{app:{ask:"브랜치: dev\n중점: 속도",input:"브랜치: dev\n중점: 속도",about:"dev, 속도",values:{브랜치:"dev",중점:"속도"}}});
    const saved = await applets.save(id,1,{...app,inputs:[app.inputs[0]]});
    expect([saved.revision,saved.values]).toEqual([2,{브랜치:"dev"}]);
    await expect(applets.save(id,1,app)).rejects.toMatchObject({code:"changed"});
    await applets.remove(id);
    expect(dropRule).toHaveBeenCalledWith("rule");
    await expect(applets.run(id,randomUUID(),{브랜치:"dev"})).rejects.toMatchObject({code:"not-found"});
});
it("an app whose automation the user deleted gets a new one, and keeps it", async () => {
    const {applets,rule,hasRule,start} = setup(), app = draft(), id = randomUUID();
    await applets.create(id,app);
    hasRule.mockReturnValueOnce(false);
    rule.mockResolvedValueOnce("second");
    await applets.run(id,randomUUID(),{브랜치:"dev"});
    // Its first name is used up.
    expect(rule.mock.calls[1][0]).not.toBe(id);
    expect(start).toHaveBeenLastCalledWith("second",expect.anything(),expect.anything());
    await applets.save(id,1,app);
    expect(rule).toHaveBeenLastCalledWith(id,expect.anything(),"second");
    expect(applets.list()[0].rule).toBe("second");
});
it("says before the start which input the agent could not take", async () => {
    const {applets,start} = setup(), long = {kind:"long" as const}, id = randomUUID();
    await applets.create(id,{...draft(),work:{task:"가".repeat(16000)},inputs:["하나","둘","셋"].map(name => ({name,...long}))});
    await expect(applets.run(id,randomUUID(),{하나:"a".repeat(7000),둘:"b".repeat(8000),셋:"c".repeat(7000)})).rejects.toMatchObject({code:"invalid",message:expect.stringMatching(/^둘: /)});
    const bare = randomUUID();
    await applets.create(bare,{...draft(),inputs:[{name:"입력",kind:"text",bare:true}]});
    await expect(applets.run(bare,randomUUID(),{입력:"--all"})).rejects.toMatchObject({code:"invalid",message:expect.stringMatching(/^입력: /)});
    expect(start).not.toHaveBeenCalled();
    await applets.run(bare,randomUUID(),{입력:"a --all"});
    // Behind the instructions it is only text.
    await applets.create("c",{...draft(),work:{task:"정리"},inputs:[{name:"입력",kind:"text",bare:true}]});
    await applets.run("c",randomUUID(),{입력:"- 하나"});
    expect(start).toHaveBeenCalledTimes(2);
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

it("shows what the agent is told before an app that another agent designed is added", async () => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    try {
        setPage({store:{options:() => ({missing:[]})}} as never);
        const task = "저장소를 읽고\n보고서를 쓰세요", root = new StandInElement("div"), making = {project:"p",session:"s",text:"앱"};
        const app = {onEvents:() => () => undefined,request:async () => ({state:"completed",draft:{name:"보고",icon:"spark",project:"p",runtime:"claude",work:{task},inputs:[]}})} as unknown as App;
        const panel = mountMaking(root as never,app,making,{replace:async () => undefined,remove() { /* not pressed */ }});
        panel.setVisible(true);
        await vi.waitFor(() => { expect(root.textContent).toContain("홈에 추가"); });
        expect(root.textContent).toContain(task);
        panel.dispose();
    } finally { vi.unstubAllGlobals(); }
});
