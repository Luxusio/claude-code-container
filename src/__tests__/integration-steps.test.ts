import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { github, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { roomStore } from "../integration/adapters/store.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { NewNotice } from "../server/presentation/services.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Real automation and integration features. Stand-ins: Jira, the sessions and the Inbox. */
const token = "tok-1", report = vi.fn();
let home: string, notices: Map<string,NewNotice>, trackers: {close(): void}[], features: Feature[];
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    notices = new Map();
    trackers = [];
    const context = {projects:nativeProjects(),owner:{},events:createEvents(Date.now,report),operations:nativeOperations(),report,origin:() => "",
        sessions:{list:async () => ({sessions:[]})},services:{contributions:localRegistry(),inbox:{onAnswer() { /* nobody answers */ },
            raise(n: NewNotice) { notices.set(n.key,n); return n.key; },close(key: string) { notices.delete(key); }}}} as unknown as FeatureContext;
    features = [createAutomationFeature(context),createIntegrationFeature(context,{watchUnitMs:2,timeoutMs:20000,tickMs:50})];
    for (const f of features) await f.start?.();
});
afterEach(async () => {
    for (const f of features.reverse()) await f.stop?.();
    for (const t of trackers) t.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
async function call(name: string, input: object = {}) {
    const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!;
    return await run(schema.parse(input) as never) as any;
}
async function connect(kind: string, name: string, baseUrl: string) {
    const {id} = await call("integrationConnectionSave",{kind,name,baseUrl});
    await call("integrationTokenSet",{id,token,baseUrl});
    return id as string;
}
async function tracker(issues: Parameters<typeof jira>[1]) { const made = await jira(token,issues); trackers.push(made); await connect("jira-server","Jira",made.url); return made; }
async function hub() { const made = await github(token); trackers.push(made); await connect("github","GitHub",made.url); return made; }
async function rule(steps: object[], trigger: object = {type:"issue.created",settings:{connection:"Jira",place:"AB",everySeconds:30}}, limit = 20) {
    const {id,revision} = await call("automationCreate",{requestId:randomUUID(),name:"새 이슈",draft:{trigger,limit,steps}});
    await call("automationActivate",{rule:id,revision});
    return id as string;
}
const step = (id: string, type: string, input: object) => ({id,type,input});
const later = () => new Date(Date.now() + 60000).toISOString();
const runs = async () => await Promise.all(((await call("automationRuns")).runs as {id: string}[]).map(r => call("automationRun",{run:r.id}))) as {id: string; status: string; subject: {key: string}; wait?: {question: string}; steps: {id: string; activity?: {output?: any; error?: {message: string}}}[]}[];
const eventually = (check: () => Promise<void> | void) => vi.waitFor(check,{interval:15,timeout:8000});

it("starts at issues that were made after it was turned on, first the oldest", async () => {
    const t = await tracker([{key:"AB-1",created:"2020-01-01T00:00:00Z"}]);
    t.page = 100;
    await rule([step("note","transform",{by:"{{issue.fields.reporter.0}}"})]);
    await eventually(() => expect(t.requests.filter(r => r.path.endsWith("/search")).length).toBeGreaterThan(1));
    expect(t.requests.find(r => r.path.endsWith("/search"))!.body.jql).toBe('project = "AB" AND created >= -7d ORDER BY created DESC');
    expect(await runs()).toEqual([]);
    t.issues.unshift({key:"AB-3",created:later()},{key:"AB-2",created:later()});
    await eventually(async () => expect((await runs()).map(r => [r.subject.key,r.status])).toEqual([["AB-3","done"],["AB-2","done"]]));
    expect((await runs())[0].steps[0].activity!.output).toEqual({by:"boss"});
});

it("takes an issue on: status, person and one comment, also when the answer to the comment is lost", async () => {
    const t = await tracker([]);
    await rule([step("status","issue.status",{issue:"{{issue.key}}",status:"progress"}),step("who","issue.assign",{issue:"{{issue.key}}"}),step("say","issue.comment",{issue:"{{issue.key}}",text:"시작합니다"})]);
    t.faults.push({match:"/issue/AB-1/comment",lose:true});
    t.issues.push({key:"AB-1",created:later(),assignee:null});
    await eventually(async () => expect((await runs()).map(r => r.status)).toEqual(["done"]));
    expect(t.issues[0]).toMatchObject({status:"개발 중",assignee:"me",comments:[{body:"시작합니다"}]});
    // The service got nothing this time. CCC cannot know that, so it asks and sends nothing by itself.
    t.faults.push({match:"/issue/AB-2/comment",until:new Promise(done => { setTimeout(done,50); }),status:502});
    t.issues.push({key:"AB-2",created:later()});
    await eventually(async () => expect((await runs()).find(r => r.subject.key === "AB-2")?.status).toBe("unconfirmed"));
    expect(t.requests.filter(r => r.method === "POST" && r.path.endsWith("AB-2/comment"))).toHaveLength(1);
});

it("waits with a merge request while the service gives no answer, and creates it afterwards", async () => {
    const t = await tracker([]), g = await hub();
    await rule([step("mr","merge-request.create",{repository:"team/app",source:"work/{{issue.key}}",target:"main",title:"{{issue.key}}",connection:"GitHub"})]);
    g.faults.push({match:"GET /api/v3/repos/team/app/pulls",status:503});
    t.issues.push({key:"AB-1",created:later()});
    await eventually(async () => expect((await runs())[0]).toMatchObject({wait:{question:expect.stringContaining("503")}}));
    const [{id}] = await runs();
    await call("automationPause",{run:id}); await call("automationResume",{run:id});
    await eventually(async () => expect((await runs())[0].status).toBe("done"));
    expect(g.merges).toMatchObject([{source:"work/AB-1"}]);
});

it("shortens a title and a text that are too long for a merge request instead of failing", async () => {
    const t = await tracker([]), g = await hub(), title = "긴 제목 ".repeat(60), text = "가".repeat(30000);
    await rule([step("mr","merge-request.create",{repository:"team/app",source:"work/{{issue.key}}",target:"main",title:"{{issue.key}} " + title,body:"처음" + text + "끝",connection:"GitHub"}),
        step("say","issue.comment",{issue:"{{issue.key}}",text,connection:"Jira"})]);
    t.issues.push({key:"AB-1",created:later()});
    await eventually(async () => expect((await runs())[0]?.status).toBe("done"));
    const {title:made,body} = g.requests.find(r => r.method === "POST" && r.path.endsWith("/pulls"))!.body as {title: string; body: string};
    expect(made).toMatch(/^AB-1 긴 제목.*…$/);
    expect(made).toHaveLength(255);
    expect(body).toMatch(/^처음가+\n\n… \(너무 길어 가운데를 줄였습니다\.\) …\n\n가+끝$/);
    expect(body.length).toBeLessThanOrEqual(20000);
});

it("waits to read and change an issue while its service gives no answer", async () => {
    const t = await tracker([]);
    await rule([step("status","issue.status",{issue:"{{issue.key}}",status:"progress"})]);
    t.faults.push({match:"GET /rest/api/2/issue/AB-1",status:503});
    t.issues.push({key:"AB-1",created:later()});
    await eventually(async () => expect((await runs())[0]).toMatchObject({wait:{question:expect.stringContaining("503")}}));
    const [{id}] = await runs();
    await call("automationPause",{run:id}); await call("automationResume",{run:id});
    await eventually(async () => expect((await runs())[0].status).toBe("done"));
});

it("stops waiting after an hour of answers that nobody can use, and says what is wrong", async () => {
    const t = await tracker([]), start = Date.now(), at = (minutes: number) => vi.useFakeTimers({toFake:["Date"],now:start + minutes * 60000});
    await rule([step("status","issue.status",{issue:"{{issue.key}}",status:"progress"})]);
    for (let i = 0; i < 9; i++) t.faults.push({match:"GET /rest/api/2/issue/AB-1",status:500});
    t.issues.push({key:"AB-1",created:later()});
    const asked = () => t.requests.filter(r => r.method === "GET" && r.path.includes("/issue/AB-1")).length;
    await eventually(async () => expect((await runs())[0]).toMatchObject({wait:{question:expect.any(String)}}));
    const [{id}] = await runs();
    try {
        for (const [minutes,status] of [[40,"time"],[80,"failed"]] as const) {
            const before = asked();
            at(minutes);
            await call("automationPause",{run:id}); await call("automationResume",{run:id});
            await eventually(() => expect(asked()).toBeGreaterThan(before));
            await eventually(async () => expect((await runs())[0].status).toBe(status));
        }
        expect((await runs())[0].steps[0].activity!.error!.message).toContain("500");
    } finally { vi.useRealTimers(); }
});

it.each([true,false])("does not count merge requests of a connection that was removed (another one leads there: %s)", async heir => {
    const t = await tracker([]), g = await hub(), old = (await call("integrationState")).connections.find((c: {name: string}) => c.name === "GitHub").id;
    const next = heir ? await connect("github","둘째",g.url) : undefined;
    await rule([step("room","merge-request.room",{most:1}),step("mr","merge-request.create",{repository:"team/app",source:"work/{{issue.key}}",target:"main",title:"{{issue.key}}",connection:next ?? "GitHub"})]);
    const rooms = roomStore();
    t.issues.push({key:"AB-1",created:later()});
    await eventually(async () => expect((await runs()).map(r => r.status)).toEqual(["done"]));
    rooms.update(places => { places[0].made[0].connection = old; });
    await call("integrationConnectionRemove",{id:old});
    expect(rooms.read()[0].made[0].connection).toBe(next ?? old);
    if (!next) await connect("github","GitHub",g.url);
    t.issues.push({key:"AB-2",created:later()});
    const second = async () => (await runs()).find(r => r.subject.key === "AB-2");
    if (next) await eventually(async () => expect(await second()).toMatchObject({wait:{question:expect.stringContaining("1개")}}));
    else await eventually(async () => expect((await second())?.status).toBe("done"));
});

it("lets the next one go on only when a merge request was closed, and tells when nobody could be asked for a review", async () => {
    const t = await tracker([]), g = await hub();
    await rule([step("room","merge-request.room",{most:1}),step("mr","merge-request.create",{repository:"team/app",source:"work/{{issue.key}}",target:"main",title:"{{issue.key}}",connection:"GitHub",reviewers:["kim"]})]);
    t.issues.push({key:"AB-1",created:later()});
    await eventually(async () => expect((await runs()).map(r => r.status)).toEqual(["done"]));
    expect(g.merges).toMatchObject([{source:"work/AB-1",reviewers:["kim"]}]);
    t.issues.push({key:"AB-2",created:later()});
    const second = async () => (await runs()).find(r => r.subject.key === "AB-2")!;
    await eventually(async () => expect(await second()).toMatchObject({wait:{question:expect.stringContaining("1개")}}));
    expect(g.merges).toHaveLength(1);
    // Looks again at once instead of in five minutes.
    const {id} = await second(), again = async () => { await call("automationPause",{run:id}); await call("automationResume",{run:id}); };
    // It still waits for a review after somebody chose another target.
    g.merges[0].target = "release";
    const before = g.requests.length;
    await again();
    await eventually(() => expect(g.requests.length).toBeGreaterThan(before));
    await eventually(async () => expect(await second()).toMatchObject({wait:{question:expect.stringContaining("1개")}}));
    expect(g.merges).toHaveLength(1);
    Object.assign(g.merges[0],{state:"closed",merged:true});
    await again();
    await eventually(async () => expect((await second()).status).toBe("done"));
    expect(g.merges).toHaveLength(2);
    await rule([step("mr","merge-request.create",{repository:"team/app",source:"other",target:"main",title:"x",connection:"GitHub",reviewers:["stranger"]})],{type:"manual",settings:{}});
    const own = (await call("automationList")).rules.find((r: {trigger: string}) => r.trigger === "manual");
    await call("automationStart",{rule:own.id,requestId:randomUUID()});
    await eventually(async () => expect((await runs())[0]).toMatchObject({status:"done",steps:[{activity:{output:{state:"open",note:expect.stringContaining("collaborators")}}}]}));
});
