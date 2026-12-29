import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitlab, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { startStore } from "../board/adapters/store.js";
import { createStarts } from "../board/application/index.js";
import { progressOf, type RunState, type SessionWork, type Start } from "../board/domain/index.js";
import { createBoardFeature } from "../board/presentation/feature.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { createTaskFeature } from "../task/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Real board, automation and integration features. Stand-ins: Jira, the sessions, the tasks and the Inbox. */
const report = vi.fn();
const opened: {project: string; requestId: string; prompt: {text: string}}[] = [], listed: {id: string; state: string}[] = [];
let home: string, projects: ReturnType<typeof nativeProjects>, features: Feature[], tracker: Awaited<ReturnType<typeof jira>>;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    projects = nativeProjects();
    const context = {projects,owner:{},events:createEvents(Date.now,report),operations:nativeOperations(),report,origin:() => "",
        sessions:{list:async () => ({sessions:listed}),start:async (request: typeof opened[number]) => {
            const id = request.requestId;
            opened.push(request);
            if (!listed.some(l => l.id === id)) listed.push({id,state:"running"});
            return {id};
        }},services:{contributions:localRegistry()}} as unknown as FeatureContext;
    features = [createTaskFeature,createAutomationFeature,createIntegrationFeature,createBoardFeature].map(create => create(context));
    for (const f of features) await f.start?.();
    tracker = await jira("tok-1",[{key:"AB-1",versions:["TMF 1"],cycle:"정기"},{key:"AB-2",versions:["TMF 1"],cycle:"정기"}]);
});
afterEach(async () => {
    for (const f of features.reverse()) await f.stop?.();
    tracker.close();
    opened.length = listed.length = 0;
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
async function call(name: string, input: object = {}) {
    const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!;
    return await run(schema.parse(input) as never) as any;
}
async function connect(name: string) {
    const {id} = await call("integrationConnectionSave",{kind:"jira-server",name,baseUrl:tracker.url});
    await call("integrationTokenSet",{id,token:"tok-1",baseUrl:tracker.url});
}
async function rule(input: object = {key:"{{issue.key}}",title:"{{issue.title}}"}) {
    const {id,revision} = await call("automationCreate",{requestId:randomUUID(),name:"개발",draft:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"note",type:"transform",input}]}});
    await call("automationActivate",{rule:id,revision});
    return id as string;
}
const runs = async () => (await call("automationRuns")).runs as {id: string; subject?: {key: string}}[];
const rows = async (connection: string) => (await call("boardIssues",{connection,query:"x"})).issues as {key: string; progress?: {state: string; over: boolean; run: string}}[];

it("starts one run for an issue, however often and in whichever board it is pressed", async () => {
    await connect("Jira"); await connect("다른 이름");
    const automation = await rule();
    expect((await rows("Jira")).map(r => [r.key,r.progress])).toEqual([["AB-1",undefined],["AB-2",undefined]]);
    await Promise.all(["Jira","다른 이름","Jira"].map(connection => call("boardStart",{connection,key:"AB-1",automation})));
    expect(await runs()).toMatchObject([{subject:{key:"AB-1"}}]);
    await vi.waitFor(async () => expect((await rows("다른 이름"))[0].progress).toMatchObject({state:"ended",over:true}));
    expect((await rows("Jira"))[1].progress).toBeUndefined();
});

it("starts finished work again only for the user who saw that it was over", async () => {
    await connect("Jira");
    const automation = await rule();
    await call("boardStart",{connection:"Jira",key:"AB-1",automation});
    await vi.waitFor(async () => expect((await rows("Jira"))[0].progress?.over).toBe(true));
    const {run} = (await rows("Jira"))[0].progress!, again = {connection:"Jira",key:"AB-1",automation,again:run};
    await call("boardStart",{connection:"Jira",key:"AB-1",automation});
    expect(await runs()).toHaveLength(1);
    await Promise.all([call("boardStart",again),call("boardStart",again)]);
    expect(await runs()).toHaveLength(2);
});

it("tells why nothing was started and lets the user choose another automation", async () => {
    await connect("Jira");
    const first = await rule(), press = (automation: string) => call("boardStart",{connection:"Jira",key:"AB-1",automation});
    await call("automationEnable",{rule:first,enabled:false});
    await expect(press(first)).rejects.toMatchObject({code:"disabled"});
    await expect(press(randomUUID())).rejects.toMatchObject({code:"not-found"});
    await expect(call("boardStart",{connection:"Jira",key:"AB-9",automation:await rule()})).rejects.toThrow();
    expect((await rows("Jira"))[0].progress).toBeUndefined();
    await press(await rule());
    expect(await runs()).toHaveLength(1);
});

it("keeps no title of an issue", async () => {
    await connect("Jira");
    await call("boardStart",{connection:"Jira",key:"AB-1",automation:await rule()});
    const saved = readFileSync(join(home,".ccc/server/board/starts.json"),"utf8");
    expect(saved).toContain("AB-1");
    expect(Object.keys(JSON.parse(saved).content[0]).sort()).toEqual(["at","attempt","item","link","rule","run","seed","sessions"]);
});

const at: Start = {item:"i",attempt:1,rule:"r",run:"run",sessions:[],at:0};
const running: RunState = {status:"running",ended:false,asks:false,sessions:[]}, done: RunState = {status:"done",ended:true,asks:false,sessions:[]};
const session = (more: Partial<SessionWork> = {}): SessionWork => ({session:"s",project:"p",runs:true,asks:false,tasks:[],...more});
const task = (state: "doing" | "attention" | "done", finished: boolean[], more = {}) => ({id:"t",title:"일",steps:finished.map(done => ({done})),shown:{state},...more});

it.each([
    ["a step that failed",{...running,status:"failed",text:"없음"},[],{state:"attention",why:"failed",text:"없음",over:false}],
    ["a question of the run",{...running,status:"approval",asks:true},[session()],{state:"attention",why:"asks"}],
    ["a session that waits",done,[session({asks:true})],{state:"attention",why:"waiting"}],
    ["steps that an agent reported",done,[session({tasks:[task("doing",[true,true,false,false])]})],{state:"doing",steps:{done:2,all:4},task:"t",over:false}],
    ["work that an agent is blocked with",done,[session({tasks:[task("attention",[false])]})],{state:"attention",why:"blocked"}],
    ["work that is reported as done",done,[session({runs:false,tasks:[task("done",[true],{result:"고침"})]})],{state:"done",text:"고침",over:true}],
    ["done work while a later step runs",running,[session({tasks:[task("done",[true])]})],{state:"doing"}],
    ["an end without a report",done,[session({runs:false})],{state:"ended",over:true}],
    ["a session that nobody can ask about",undefined,[session({runs:undefined})],{state:"doing",over:false}],
] as [string,RunState | undefined,SessionWork[],object][])("shows %s",(_,run,work,expected) => {
    expect(progressOf(at,run,work)).toMatchObject(expected);
});

it("finds the run of a start that CCC did not live to write down, whichever automation is chosen then", async () => {
    const made = new Map<string,string>(), start = vi.fn(async (rule: string, request: string) => { made.set(rule + request,"run-" + rule); return {run:"run-" + rule}; });
    const starts = () => createStarts({store:startStore(),start,made:(rule,request) => made.get(rule + request),run:() => running,work:async () => [],request:t => t,now:() => 1});
    await starts().begin("i","a",{});
    // As it was before the answer.
    startStore().update(all => { delete all[0].run; });
    expect(await starts().begin("i","b",{})).toMatchObject({run:"run-a"});
    expect(start).toHaveBeenCalledOnce();
});

it("remembers the sessions of a run that is forgotten", async () => {
    let known: RunState | undefined = {...running,sessions:[{project:"p",session:"s"}]};
    const starts = createStarts({store:startStore(),start:async () => ({run:"r"}),made:() => undefined,run:() => known,
        work:async o => o.map(x => session({...x,tasks:[task("done",[true])]})),request:t => t,now:() => 1});
    await starts.begin("i","a",{});
    known = undefined;
    expect((await starts.look(["i","other"])).get("i")).toMatchObject({state:"done",session:{project:"p",session:"s"}});
});

/** The rules for starts alone. `ended`: runs that are over. */
function alone() {
    const made = new Map<string,string>(), ended = new Set<string>(), asked: string[] = [];
    let refuses = false, clock = 0;
    const starts = createStarts({store:startStore(),made:(rule,request) => made.get(rule + request),run:id => ended.has(id) ? done : running,request:t => t,now:() => ++clock,
        work:async o => o.map(x => session({...x,runs:!ended.has(x.session)})),
        async start(rule,request) {
            asked.push(request);
            if (refuses) throw new Error("untrusted");
            if (!made.has(rule + request)) made.set(rule + request,"run" + (made.size + 1));
            return {run:made.get(rule + request)!};
        }});
    const own = vi.fn((rule: string) => "auto-" + rule), comes = (rule: string, there = false, id = "e", since?: number) => starts.automatic("i",rule,() => own(rule),{id,there,...(since === undefined ? {} : {since})});
    return {starts,asked,ended,own,comes,refuse:(on: boolean) => { refuses = on; },row:async () => (await starts.look(["i"])).get("i")};
}

it("lets an automation begin what the user could not start", async () => {
    const {starts,own,comes,refuse,row} = alone();
    refuse(true);
    await expect(starts.begin("i","a",{})).rejects.toThrow("untrusted");
    expect(await row()).toBeUndefined();
    expect(await comes("b",true)).toBe(true);
    expect(own).toHaveBeenCalledOnce(); expect(await row()).toMatchObject({run:"auto-b"});
});

it("lets another automation begin after the work of the user is over, but not with what was there before", async () => {
    const {starts,own,comes,ended,row} = alone();
    await starts.begin("i","a",{});
    // Beside the work of the user nothing begins, and the same event is no news later.
    expect(await comes("early")).toBe(false);
    ended.add("run1");
    for (const [rule,there] of [["early",false],["a",false],["old",true],["old",false]] as const) expect(await comes(rule,there,"e",0),rule).toBe(false);
    expect(own).not.toHaveBeenCalled();
    expect(await comes("new")).toBe(true);
    expect(await row()).toMatchObject({run:"auto-new"});
    // None of the earlier ones begins beside it after a restart.
    for (const rule of ["early","a","old"]) expect(await comes(rule),rule).toBe(false);
    expect(own).toHaveBeenCalledOnce();
    // The user starts it again, and then it is theirs.
    ended.add("auto-new");
    expect(await starts.begin("i","a",{},"auto-new")).toMatchObject({run:"run2"});
    ended.add("run2");
    expect(await comes("new")).toBe(false);
});

it("begins for each event of an automation, and never twice for the same one", async () => {
    const {starts,own,comes,ended} = alone();
    expect(await comes("a",false,"1")).toBe(true);
    // Another automation begins beside it, for each of its events.
    for (const id of ["1","2","3","2","1"]) expect(await comes("b",false,id)).toBe(false);
    expect(own.mock.calls.map(([rule]) => rule)).toEqual(["a","b","b","b"]);
    // The user goes on with it. After that only what is new begins.
    ended.add("auto-a");
    await starts.begin("i","a",{},"auto-a"); ended.add("run1");
    for (const [rule,id] of [["a","1"],["b","3"]]) expect(await comes(rule,false,id)).toBe(false);
    expect(await comes("a",false,"2")).toBe(true);
    expect(own).toHaveBeenCalledTimes(5);
});

it("begins after the user's work with the same automation what is new or what they agreed to", async () => {
    // A trigger of an installed plugin never tells when it has looked. Its event may be new, and nothing is left out without a word.
    for (const since of [0,1e9,undefined]) {
        startStore().update(all => { all.length = 0; });
        const {starts,own,comes,ended} = alone();
        await starts.begin("i","a",{});
        ended.add("run1");
        // Found by the first look after the press: nobody can tell whether the user pressed the button because of this very event.
        expect(await comes("a",false,"1",since)).toBe(since !== 0);
        expect(own).toHaveBeenCalledTimes(since === 0 ? 0 : 1);
        // The same event does not come back as news.
        expect(await comes("a",false,"1",since)).toBe(false);
    }
});

it("shows the newest work of the automations once the first is over", async () => {
    const {own,comes,ended,row} = alone();
    await comes("a",false,"1");
    own.mockReturnValueOnce("second");
    expect(await comes("a",false,"2")).toBe(false); expect(await row()).toMatchObject({run:"auto-a"});
    ended.add("auto-a"); own.mockReturnValueOnce("third");
    expect(await comes("a",false,"3")).toBe(true); expect(await row()).toMatchObject({run:"third"});
    expect(await comes("a",false,"1")).toBe(false); expect(own).toHaveBeenCalledTimes(3);
});

it("starts an item anew that was forgotten", async () => {
    const {starts,asked,ended} = alone();
    await starts.begin("i","a",{});
    ended.add("run1");
    startStore().update(all => { all.length = 0; });
    expect(await starts.begin("i","a",{})).toMatchObject({run:"run2"});
    expect(new Set(asked).size).toBe(2);
});

it("finds the session of a review that CCC did not live to write down", async () => {
    const {starts,ended} = alone(), sessions = new Map<string,string>(), asked: string[] = [];
    let ends = true;
    const open = (again?: string) => starts.open("i",async request => {
        asked.push(request);
        if (!sessions.has(request)) sessions.set(request,"s" + (sessions.size + 1));
        if (ends) throw new Error("ended");
        return {project:"p",session:sessions.get(request)!};
    },again);
    await expect(open()).rejects.toThrow("ended");
    ends = false;
    expect(await open()).toMatchObject({session:{session:"s1"}});
    ended.add("s1"); ends = true;
    await expect(open("s1")).rejects.toThrow("ended");
    // The row still shows the one before, and the next press finds what began.
    expect((await starts.look(["i"])).get("i")).toMatchObject({over:true,session:{session:"s1"}});
    ends = false;
    expect(await open("s1")).toMatchObject({session:{session:"s2"}});
    expect(asked[2]).toBe(asked[3]);
});

/** Starts by itself for every assigned issue. Nothing is mapped, so each run waits for the settings. */
async function byItself() {
    const {id,revision} = await call("automationCreate",{requestId:randomUUID(),name:"자동",draft:{trigger:{type:"issue.assigned",settings:{connection:"Jira",query:"x"}},limit:3,
        steps:[{id:"start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"{{connection}}"}}]}});
    await call("automationActivate",{rule:id,revision});
    return id as string;
}
it("shows work that an automation began, and its button starts no second one", async () => {
    await connect("Jira");
    await byItself();
    await vi.waitFor(async () => expect((await rows("Jira")).map(r => r.progress?.state)).toEqual(["doing","doing"]),{timeout:5000});
    const before = (await rows("Jira"))[0].progress!.run;
    const {progress} = await call("boardStart",{connection:"Jira",key:"AB-1",automation:await rule()});
    expect(progress.run).toBe(before);
    expect(await runs()).toHaveLength(2);
});

it("lets no automation begin what the user has started", async () => {
    await connect("Jira");
    await call("boardStart",{connection:"Jira",key:"AB-1",automation:await rule()});
    await byItself();
    await vi.waitFor(async () => expect((await runs()).map(r => r.subject?.key)).toContain("AB-2"),{timeout:5000});
    expect((await runs()).filter(r => r.subject?.key === "AB-1")).toHaveLength(1);
});

it("opens one session for a review, in the project that has the repository", async () => {
    const lab = await gitlab("tok-2");
    try {
        const {id} = await call("integrationConnectionSave",{kind:"gitlab",name:"GitLab",baseUrl:lab.url});
        await call("integrationTokenSet",{id,token:"tok-2",baseUrl:lab.url});
        lab.reviews.push({number:318,title:"배송지 저장",repository:"team/shop-api",author:"kim",files:9},{number:5,title:"다른 곳",repository:"team/unknown",author:"lee"});
        const folder = join(home,"shop-api");
        mkdirSync(folder);
        execFileSync("git",["init","-q"],{cwd:folder});
        execFileSync("git",["remote","add","origin",lab.url + "/team/shop-api.git"],{cwd:folder});
        const {project} = projects.open(folder);
        const reviews = async () => (await call("boardReviews")).services[0].reviews;
        const [first,unknown] = await reviews();
        expect(first).toMatchObject({mark:"!318",title:"배송지 저장",files:9,project:project.id});
        expect(first.progress).toBeUndefined();
        await expect(call("boardReviewStart",{item:unknown.item})).rejects.toMatchObject({code:"not-found"});
        await Promise.all([call("boardReviewStart",{item:first.item}),call("boardReviewStart",{item:first.item})]);
        expect(opened).toHaveLength(1);
        expect(opened[0]).toMatchObject({project:project.id});
        expect(opened[0].prompt.text).toContain("refs/merge-requests/318/head");
        const {progress} = (await reviews())[0];
        expect(progress).toMatchObject({state:"doing",over:false});
        listed.length = 0;
        expect((await reviews())[0].progress).toMatchObject({state:"ended",over:true});
        await call("boardReviewStart",{item:first.item,again:progress.session.session});
        expect(new Set(opened.map(o => o.requestId)).size).toBe(2);
        // No answer of the service is no news about the review.
        lab.faults.push({match:"/merge_requests",status:503});
        await expect(call("boardReviewStart",{item:first.item})).rejects.toMatchObject({code:"unavailable",message:expect.stringContaining("확인하지 못했습니다")});
        lab.reviews.length = 0;
        await expect(call("boardReviewStart",{item:first.item})).rejects.toMatchObject({code:"not-found"});
    } finally { lab.close(); }
});

/** Every issue of the tracker is worked on in one folder. */
async function mapped() {
    const folder = join(home,"app");
    mkdirSync(folder);
    const {project,checkout} = projects.open(folder);
    projects.trust(project.id,true);
    await call("integrationMappingSave",{revision:0,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"{{issue.key}}",
        solutions:[{id:randomUUID(),name:"TMF",match:["TMF *"],project:project.id,repositories:[{repository:checkout.id,mode:"shared",bases:[{cycle:"정기",branch:"develop"}]}]}]}});
    return {project:project.id,connection:(await call("integrationState")).connections[0].id as string};
}
it("shows a session of the integration in the list, whose button starts no second one before that is over", async () => {
    await connect("Jira");
    const {project,connection} = await mapped(), automation = await rule(), press = (again?: string) => call("boardStart",{connection:"Jira",key:"AB-1",automation,again});
    const {session} = await call("integrationIssueStart",{connection,key:"AB-1"});
    // Pressed before the list was read again.
    expect(await press()).toMatchObject({progress:{state:"doing",over:false,session:{project,session}}});
    expect((await rows("Jira")).map(r => r.progress?.state)).toEqual(["doing",undefined]);
    await call("integrationIssueStart",{connection,key:"AB-2"});
    expect((await call("boardProgress",{connection:"Jira",keys:["AB-2"]})).progress["AB-2"]).toMatchObject({state:"doing"});
    expect(await runs()).toEqual([]);
    listed.length = 0;
    expect((await rows("Jira"))[0].progress).toMatchObject({over:true});
    // The page that does not know this yet gets to see it first.
    expect((await press()).progress).toMatchObject({over:true,session:{session}});
    expect(await runs()).toEqual([]);
    await press("");
    expect(await runs()).toHaveLength(1);
});

it("shows the issues although nobody can read what the other side works on, but starts nothing then", async () => {
    await connect("Jira");
    const {connection} = await mapped(), automation = await rule();
    const damage = (name: string) => { mkdirSync(join(home,".ccc/server",name,".."),{recursive:true,mode:0o700}); writeFileSync(join(home,".ccc/server",name),"{",{mode:0o600}); };
    damage("board/starts.json");
    expect((await call("integrationIssues",{connection,query:"x"})).issues).toHaveLength(2);
    await expect(call("integrationIssueStart",{connection,key:"AB-1"})).rejects.toMatchObject({code:"state-unreadable"});
    rmSync(join(home,".ccc/server/board/starts.json"));
    damage("integration/issues.json");
    expect(await rows("Jira")).toHaveLength(2);
    await expect(call("boardStart",{connection:"Jira",key:"AB-1",automation})).rejects.toMatchObject({code:"state-unreadable"});
    expect(opened).toEqual([]);
});

it("opens no session of the integration beside the work of a list, but beside work that is over", async () => {
    await connect("Jira");
    const {project,connection} = await mapped(), start = () => call("integrationIssueStart",{connection,key:"AB-1"});
    expect((await call("integrationIssues",{connection,query:"x"})).issues[0]).not.toHaveProperty("elsewhere");
    const automation = await rule();
    await call("boardStart",{connection:"Jira",key:"AB-1",automation});
    await vi.waitFor(async () => expect((await rows("Jira"))[0].progress?.over).toBe(true));
    // Its session goes on.
    listed.push({id:"s-own",state:"running"});
    startStore().update(all => { all[0].sessions.push({project,session:"s-own"}); });
    expect(await start()).toEqual({elsewhere:{session:{project,session:"s-own"}}});
    expect((await call("integrationIssues",{connection,query:"x"})).issues[0]).toMatchObject({key:"AB-1",elsewhere:{session:{session:"s-own"}}});
    expect(opened).toEqual([]);
    listed.length = 0;
    expect(await start()).toMatchObject({state:"started"});
    expect(opened).toHaveLength(1);
});
