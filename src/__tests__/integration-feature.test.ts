import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AutomationStep, AutomationTrigger } from "@ccc/plugin-sdk";
import { github, gitlab, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { roomStore } from "../integration/adapters/store.js";
import { createIntegrationFeature, type IntegrationFeatureOptions } from "../integration/presentation/feature.js";
import { localRegistry } from "../integration/presentation/contributions.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { StartSession } from "../server/composition/sessions.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { Services } from "../server/presentation/services.js";
import { waitLimit } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const token = "tok-SECRET-1";
let home: string, project: string, checkout: string;
const cleanup: (() => unknown)[] = [];
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    mkdirSync(join(home,"app"));
    const opened = nativeProjects().open(join(home,"app"));
    project = opened.project.id;
    nativeProjects().trust(project,true);
    checkout = opened.checkout.id;
});
afterEach(async () => {
    for (const end of cleanup.splice(0)) await end();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const until = async <T>(check: () => Promise<T | undefined | false> | T | undefined | false): Promise<T> => {
    for (const end = Date.now() + waitLimit; Date.now() < end; await new Promise(next => setTimeout(next,15))) { const value = await check(); if (value) return value; }
    throw new Error("Timed out");
};
type Fake = {id: string; requestId: string; state: string; completed: boolean};
/** Sessions are a stand-in here. The real server is covered by scripts/real-tests/integration-server.mjs. */
function world(services: Services = {}) {
    const list: Fake[] = [], starts: StartSession[] = [];
    const events = createEvents(Date.now,vi.fn()), report = vi.fn(), registry = localRegistry();
    const start = vi.fn(async (request: StartSession) => {
        starts.push(request);
        const known = list.find(s => s.requestId === request.requestId);
        if (known) return known;
        const made = {id:randomUUID(),requestId:request.requestId,state:"running",completed:false};
        list.push(made);
        return made;
    });
    const context = {projects:nativeProjects(),owner:{},sessions:{list:async () => ({sessions:list}),start},events,operations:nativeOperations(),report,origin:() => "",
        services:{contributions:registry,...services}} as unknown as FeatureContext;
    const create = (more: IntegrationFeatureOptions = {}) => {
        const feature: Feature = createIntegrationFeature(context,{watchUnitMs:2,timeoutMs:waitLimit,tickMs:50,answerMs:2 * waitLimit,...more});
        cleanup.push(() => feature.stop!());
        const call = async (name: string, input: object = {}) => { const {input:schema,run} = feature.actions!["integration" + name]; return (await run(schema.parse(input) as never)) as any; };
        return {feature,call};
    };
    return {...create(),create,list,starts,start,events,report,registry};
}
const mapping = (match = ["TMF *"]) => ({solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
    solutions:[{id:"00000000-0000-4000-8000-000000000001",name:"TMF",match,project,repositories:[{repository:checkout,mode:"shared",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]}]}]});
async function tracker(issues: Parameters<typeof jira>[1]) {
    const s = await jira(token,issues);
    cleanup.push(s.close);
    return s;
}
async function connected(w: ReturnType<typeof world>, url: string, map: object | undefined = mapping()) {
    const {id} = await w.call("ConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:url});
    await w.call("TokenSet",{id,token,baseUrl:url});
    if (map) await w.call("MappingSave",{mapping:map,revision:0});
    return id as string;
}
const tmf = (n: number, cycle = "정기") => ({key:"AB-" + n,title:"t" + n,versions:["TMF 1"],cycle});

it("does nothing without a configuration, and keeps tokens out of every answer and shared file", async () => {
    const w = world();
    await w.feature.start!();
    expect(await w.call("State")).toMatchObject({connections:[],watches:[],records:[],limit:3});
    expect(w.report).not.toHaveBeenCalled();
    const s = await tracker([tmf(1)]);
    const id = await connected(w,s.url);
    expect(await w.call("ConnectionTest",{id})).toEqual({account:"Me"});
    expect(JSON.stringify(await w.call("State"))).not.toContain(token);
    const dir = join(home,".ccc/server/integration");
    for (const file of readdirSync(dir).filter(f => f.endsWith(".json"))) {
        if (process.platform !== "win32") expect(statSync(join(dir,file)).mode & 0o077).toBe(0);
        expect(readFileSync(join(dir,file),"utf8").includes(token),file).toBe(file === "secrets.json");
    }
    // Another address must not receive the token of the first one.
    await w.call("ConnectionSave",{id,kind:"jira-server",name:"Jira",baseUrl:"http://127.0.0.1:1"});
    expect((await w.call("State")).connections[0].token).toBe(false);
    await expect(w.call("ConnectionTest",{id})).rejects.toMatchObject({code:"not-configured"});
});
it("tells what the user typed wrongly in the mapping, and marks the requests that change nothing", () => {
    const {feature} = world(), {integrationMappingSave:save} = feature.actions!;
    const wrong = (change: (m: any) => void) => {
        const value = structuredClone(mapping());
        change(value);
        const {error} = save.input.safeParse({mapping:value,revision:0});
        return error?.issues.map(i => [i.message,(i as {params?: object}).params]);
    };
    const typed = {typed:true};
    expect(wrong(() => undefined)).toBeUndefined();
    expect(wrong(m => { m.solutions[0].repositories[0].bases[0].branch = "a b"; })).toEqual([[expect.stringContaining("브랜치 이름"),typed]]);
    expect(wrong(m => { m.profile = "Kim"; })).toEqual([[expect.stringContaining("프로필 이름"),typed]]);
    expect(wrong(m => { m.solutions[0].match = ["x".repeat(201)]; })).toEqual([[expect.stringContaining("200자"),typed]]);
    expect(wrong(m => { m.runtime = "other"; })?.[0][1]).toBeUndefined();
    const reads = Object.entries(feature.actions!).filter(([,a]) => a.reads).map(([name]) => name.slice("integration".length));
    expect(reads.sort()).toEqual(["ConnectionTest","Issues","MergeRequests","Preview","Repositories","State"]);
});
it("starts one main session per issue and lets the fourth wait for a place", async () => {
    const w = world(), s = await tracker([1,2,3,4,5].map(n => tmf(n)));
    const connection = await connected(w,s.url);
    const [a,b] = await Promise.all([w.call("IssueStart",{connection,key:"ab-1"}),w.call("IssueStart",{connection,key:"AB-1"})]);
    expect(a).toMatchObject({state:"started",session:b.session,checkouts:[{checkout,base:"develop"}]});
    expect(w.starts).toHaveLength(1);
    expect(w.starts[0]).toMatchObject({project,checkout,runtime:"claude",environment:"local",prompt:{text:"/talos:develop AB-1",mode:"terminal"}});
    await Promise.all([2,3].map(n => w.call("IssueStart",{connection,key:"AB-" + n})));
    expect(await w.call("IssueStart",{connection,key:"AB-4"})).toMatchObject({state:"waiting",reason:"limit"});
    expect(await w.call("IssueStart",{connection,key:"AB-5"})).toMatchObject({state:"waiting",reason:"limit"});
    expect(w.list).toHaveLength(3);
    w.list[0].state = "exited";
    w.events.publish({type:"session.ended",project,session:w.list[0].id});
    await until(() => w.list.length === 4);
    const states = async () => Object.fromEntries((await w.call("State")).records.map((r: any) => [r.key,r.state]));
    await until(async () => (await states())["AB-4"] === "started");
    expect((await states())["AB-5"]).toBe("waiting");
    await w.call("LimitSave",{limit:4});
    await until(async () => (await states())["AB-5"] === "started");
    // Ended main session: the user may continue in the same folder, but the limit counts again.
    await w.call("LimitSave",{limit:5});
    const again = await w.call("IssueStart",{connection,key:"AB-1"});
    expect(again).toMatchObject({state:"started",checkouts:a.checkouts});
    expect(again.session).not.toBe(a.session);
    expect(readFileSync(join(home,".ccc/server/integration/issues.json"),"utf8")).not.toContain("talos");
});
it("waits for a missing or ambiguous mapping, tells the user once, and starts after the settings change", async () => {
    const raised: any[] = [], closed: string[] = [];
    const w = world({inbox:{raise:n => { raised.push(n); return "1"; },close:key => { closed.push(key); },onAnswer() {}}});
    const s = await tracker([tmf(1),{key:"AB-2",versions:["TMF 1","QMS 1"],cycle:"정기"}]);
    const connection = await connected(w,s.url,mapping(["Other"]));
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"waiting",reason:"mapping"});
    expect(raised).toMatchObject([{kind:"question",text:expect.stringContaining("설정의 연동")}]);
    const both = mapping();
    both.solutions.push({...both.solutions[0],id:"00000000-0000-4000-8000-000000000002",name:"QMS",match:["QMS*"]});
    await expect(w.call("MappingSave",{mapping:both,revision:0})).rejects.toMatchObject({code:"changed"});
    await w.call("MappingSave",{mapping:both,revision:1});
    await until(() => w.list.length === 1 && closed.includes(raised[0].key));
    expect(await w.call("IssueStart",{connection,key:"AB-2"})).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringContaining("여러 개")});
    expect(w.list).toHaveLength(1);
});
it("gives manual start, watch, automation step and preview the same result", async () => {
    const s = await tracker([tmf(1,"비정기")]);
    const runs: any[] = [];
    for (const how of ["manual","watch","step"]) {
        rmSync(join(home,".ccc/server"),{recursive:true,force:true});
        nativeProjects();
        const opened = nativeProjects().open(join(home,"app"));
        project = opened.project.id; checkout = opened.checkout.id;
        nativeProjects().trust(project,true);
        const w = world(), connection = await connected(w,s.url);
        if (how === "manual") await w.call("IssueStart",{connection,key:"AB-1"});
        if (how === "watch") await w.call("WatchSave",{connection,query:"x",everySeconds:30,enabled:true,autoStart:true});
        if (how === "step") {
            const step = w.registry.list("steps").find(x => x.id === "issue.start") as AutomationStep;
            const input = {issue:"AB-1"}, context = {run:"r",step:"s",requestId:"q"} as never;
            expect(await step.preview!(input,context)).toMatchObject({state:"ready",plan:{repositories:[{base:"hotfix"}]}});
            expect(w.starts).toEqual([]);
            expect(await step.reconcile!(input,context)).toBe("not-done");
            const first = await step.execute(input,context);
            expect(await step.execute(input,context)).toEqual(first);
            expect(await step.reconcile!(input,context)).toEqual(first);
        }
        await until(() => w.starts.length);
        const record = await until(async () => (await w.call("State")).records.find((r: any) => r.state === "started"));
        const preview = await w.call("Preview",{mapping:mapping(),issues:{connection,query:"x"},samples:[{solution:["TMF 1"],cycle:["비정기"]}]});
        expect(preview.issues[0].decision.plan).toEqual(record.plan);
        expect(preview.samples[0].decision.plan).toEqual(record.plan);
        const {client:_c,requestId:_r,project:_p,checkout:_k,...start} = w.starts[0];
        runs.push({start,base:record.checkouts[0].base});
        w.feature.stop!();
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
});
it("a watch starts an assignment once across polls and restarts, and the trigger repeats the same event ID", async () => {
    const w = world(), s = await tracker([tmf(1)]);
    const connection = await connected(w,s.url);
    await w.call("WatchSave",{connection,query:"x",everySeconds:30,enabled:true,autoStart:true});
    const polls = () => s.requests.filter((r: any) => r.path.endsWith("/search")).length;
    await until(() => w.list.length === 1 && polls() > 3);
    w.feature.stop!();
    const count = polls();
    await new Promise(next => setTimeout(next,150));
    // One request may already have been on its way. None may follow it.
    expect(polls()).toBeLessThanOrEqual(count + 1);
    w.list[0].state = "exited";
    const next = w.create();
    await next.feature.start!();
    await until(() => polls() > count + 3);
    expect(w.list).toHaveLength(1);

    const ids: string[][] = [];
    for (let run = 0; run < 2; run++) {
        const seen: string[] = [], end = new AbortController();
        (w.registry.list("triggers")[0] as AutomationTrigger).watch({query:"x",everySeconds:30},e => { seen.push(e.id); expect(e.data).toMatchObject({connection,issue:{key:"AB-1"}}); },end.signal);
        const from = polls();
        await until(() => polls() > from + 3);
        end.abort();
        ids.push(seen);
    }
    expect(ids[0]).toHaveLength(1);
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[0][0]).toMatch(/AB-1:me$/);
    // A preview tells by the ID which ones came already.
    expect((await (w.registry.list("triggers")[0] as AutomationTrigger).past!({query:"x",everySeconds:30},10,new AbortController().signal)).map(e => e.id)).toEqual(ids[0]);
});
it("removes an automatic issue from the queue when it is no longer assigned, and keeps a cancelled one cancelled", async () => {
    const w = world(), s = await tracker([1,2,3].map(n => tmf(n)));
    const connection = await connected(w,s.url);
    await w.call("LimitSave",{limit:1});
    await w.call("WatchSave",{connection,query:"x",everySeconds:30,enabled:true,autoStart:true});
    const records = async () => (await w.call("State")).records as any[];
    await until(async () => (await records()).length === 3);
    s.issues = s.issues.filter((i: any) => i.key !== "AB-2");
    await until(async () => (await records()).length === 2);
    const waiting = (await records()).find(r => r.key === "AB-3");
    await w.call("IssueCancel",{id:waiting.id});
    await w.call("LimitSave",{limit:3});
    const from = s.requests.length;
    await until(() => s.requests.length > from + 4 && w.list.length > 0);
    expect(w.list).toHaveLength(1);
    await expect(w.call("IssueCancel",{id:(await records()).find(r => r.key === "AB-1").id})).rejects.toMatchObject({code:"in-use"});
    expect(await w.call("IssueStart",{connection,key:"AB-3"})).toMatchObject({state:"started"});
});
it("continues an interrupted start with the same IDs", async () => {
    const prepare = vi.fn(async (r: any) => ({checkouts:r.repositories.map((x: any) => ({repository:x.repository,checkout,path:"",branch:x.branch ?? "main",base:x.base}))}));
    const w = world({repositories:{prepare,list:() => []}}), s = await tracker([tmf(1)]);
    const map = mapping();
    map.solutions[0].repositories[0].mode = "fork";
    const connection = await connected(w,s.url,map);
    w.start.mockImplementationOnce(async request => { w.list.push({id:"11111111-1111-4111-8111-111111111111",requestId:request.requestId,state:"running",completed:false}); throw Object.assign(new Error("?"),{code:"unconfirmed"}); });
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"starting",reason:"unconfirmed"});
    w.feature.stop!();
    const next = w.create();
    await next.feature.start!();
    const record = await until(async () => (await next.call("State")).records.find((r: any) => r.state === "started"));
    expect(record).toMatchObject({session:"11111111-1111-4111-8111-111111111111",checkouts:[{branch:"feature/AB-1",base:"develop"}]});
    expect(w.list).toHaveLength(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0][0].repositories).toEqual([{repository:checkout,mode:"fork",base:"develop",branch:"feature/AB-1"}]);
});
it("answers with the state alone when a start takes long, and goes on with it", async () => {
    const w = world(), s = await tracker([tmf(1)]), connection = await connected(w,s.url), begin = w.start.getMockImplementation()!;
    let go = () => {};
    const held = new Promise<void>(done => { go = done; });
    w.start.mockImplementationOnce(async request => { await held; return begin(request); });
    const early = w.create({answerMs:1});
    expect(await early.call("IssueStart",{connection,key:"AB-1"})).toEqual({state:"starting"});
    go();
    await until(async () => (await early.call("State")).records.some((r: any) => r.state === "started"));
    expect(w.list).toHaveLength(1);
});
it("waits for the account and for a container without repeating the start at once", async () => {
    let room: any = {available:false,reason:"limit"};
    const w = world({accounts:{profiles:() => [],accountOf:() => undefined,assign:async () => undefined,capacity:async () => room}}), s = await tracker([tmf(1),tmf(2)]);
    const connection = await connected(w,s.url,{...mapping(),environment:"docker"});
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"waiting",reason:"account"});
    room = {available:true};
    w.start.mockRejectedValueOnce(Object.assign(new Error("Start this project's container first."),{code:"environment-not-ready"}));
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining(join(home,"app") + " 폴더에서 ccc를 실행해")});
    await new Promise(next => setTimeout(next,150));
    expect(w.start).toHaveBeenCalledTimes(1);
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"started"});
    expect(w.start).toHaveBeenLastCalledWith(expect.objectContaining({origin:"automation"}));
});
it("links and creates a merge request for the branch of the connected folder", async () => {
    const w = world(), s = await tracker([tmf(1)]), hub = await github(token);
    cleanup.push(hub.close);
    const git = (...args: string[]) => execFileSync("git",args,{cwd:join(home,"app"),env:{PATH:process.env.PATH,HOME:home}});
    git("init","-q","-b","feature/AB-1");
    git("remote","add","origin",hub.url + "/team/app.git");
    const connection = await connected(w,s.url);
    const {id} = await w.call("IssueStart",{connection,key:"AB-1"});
    expect((await w.call("MergeRequests",{id})).repositories).toMatchObject([{checkout,note:expect.stringContaining("연결이 없습니다")}]);
    const c = await w.call("ConnectionSave",{kind:"github",name:"Hub",baseUrl:hub.url});
    await w.call("TokenSet",{id:c.id,token,baseUrl:hub.url});
    expect((await w.call("MergeRequests",{id})).repositories).toMatchObject([{repository:"team/app",source:"feature/AB-1",target:"develop",requests:[]}]);
    const input = {id,checkout,connection:c.id,repository:"team/app",source:"feature/AB-1",target:"develop",title:"AB-1 <b>",body:"",requestId:randomUUID()};
    hub.faults.push({match:"POST",lose:true});
    const made = await w.call("MergeCreate",input);
    expect(await w.call("MergeCreate",input)).toEqual(made);
    expect(await w.call("MergeCreate",{...input,requestId:randomUUID()})).toEqual(made);
    expect(hub.merges).toHaveLength(1);
    expect((await w.call("MergeRequests",{id})).repositories[0].requests).toEqual([made]);
    await expect(w.call("MergeCreate",{...input,source:"other",requestId:randomUUID()})).rejects.toMatchObject({code:"changed"});
});
it("uses the connection that is named, although another one leads to the same service", async () => {
    const w = world(), hub = await github(token);
    cleanup.push(hub.close);
    const git = (...args: string[]) => execFileSync("git",args,{cwd:join(home,"app"),env:{PATH:process.env.PATH,HOME:home}});
    git("init","-q","-b","feature/AB-1");
    git("remote","add","origin",hub.url + "/team/app.git");
    const connect = async (kind: string, name: string, baseUrl: string, saved = true) => {
        const {id} = await w.call("ConnectionSave",{kind,name,baseUrl});
        if (saved) await w.call("TokenSet",{id,token,baseUrl});
        return id as string;
    };
    const s = await tracker([tmf(1)]), jira = await connected(w,s.url), first = await connect("github","회사",hub.url), second = await connect("github","개인",hub.url);
    await connect("gitlab","다른 곳","https://gitlab.example");
    await connect("github","빈 연결",hub.url,false);
    const merge = w.registry.list("steps").find(x => x.id === "merge-request.create") as AutomationStep;
    const used = async (connection?: string) => {
        hub.merges.length = 0;
        const rooms = roomStore(), run = randomUUID();
        rooms.update(places => { places.push({rule:randomUUID(),run,made:[]}); });
        const input = {checkout,target:"main",title:"t",...(connection === undefined ? {} : {connection})};
        await merge.execute(input,{run,step:"mr",requestId:randomUUID(),project,signal:new AbortController().signal} as never);
        return rooms.read().find(p => p.run === run)!.made[0].connection;
    };
    expect([await used("개인"),await used(second),await used("회사"),await used()]).toEqual([second,second,first,first]);
    // A connection for issues only cannot be meant for the repository.
    expect(await used(jira)).toBe(first);
    await expect(used("다른 곳")).rejects.toMatchObject({code:"refused",message:expect.stringContaining("다른 곳")});
    hub.issues.push({number:3,title:"t",repository:"team/app"});
    const map = {...mapping(["*"]),solutionField:"repository"};
    await w.call("MappingSave",{mapping:{...map,solutions:[{...map.solutions[0],repositories:[{repository:checkout,mode:"shared",bases:[{branch:"develop"}]}]}]},revision:1});
    const {id} = await w.call("IssueStart",{connection:second,key:"team/app#3"});
    expect((await w.call("MergeRequests",{id})).repositories).toMatchObject([{repository:"team/app",connection:second}]);
});
it("never sends a token to another address than the one it was entered for", async () => {
    const w = world(), old = await gitlab("OLD"), next = await gitlab("NEW");
    cleanup.push(old.close,next.close);
    const seen: string[] = [];
    old.server.prependListener("request",(req: IncomingMessage) => { seen.push(req.headers["private-token"] as string); });
    old.issues.push(...[1,2,3,4,5,6].map(iid => ({iid,title:"t",state:"opened",references:{full:"a/b#" + iid}})));
    const {id} = await w.call("ConnectionSave",{kind:"gitlab",name:"Lab",baseUrl:old.url});
    await w.call("TokenSet",{id,token:"OLD",baseUrl:old.url});
    let answer!: () => void;
    old.faults.push({match:"/issues",until:new Promise<void>(done => { answer = done; })});
    const search = w.call("Issues",{connection:id,query:""}).catch(e => e);
    await until(() => seen.length === 1);
    await w.call("ConnectionSave",{id,kind:"gitlab",name:"Lab",baseUrl:next.url});
    // A second page of the browser still shows the old address.
    await expect(w.call("TokenSet",{id,token:"OLD-2",baseUrl:old.url})).rejects.toMatchObject({code:"changed"});
    await w.call("TokenSet",{id,token:"NEW",baseUrl:next.url + "/"});
    answer();
    expect(await search).toMatchObject({code:"changed"});
    await new Promise(done => setTimeout(done,150));
    expect(seen).toEqual(["OLD"]);
    expect(await w.call("ConnectionTest",{id})).toEqual({account:"Me"});
    // A refused change keeps the working token.
    await w.call("ConnectionSave",{kind:"gitlab",name:"Other",baseUrl:old.url});
    await expect(w.call("ConnectionSave",{id,kind:"gitlab",name:"Other",baseUrl:old.url})).rejects.toMatchObject({code:"invalid"});
    expect(await w.call("ConnectionTest",{id})).toEqual({account:"Me"});
});
it("uses a new token at once, although the watch would pause for long after its failures", async () => {
    const w = world(), s = await tracker([tmf(1)]);
    const connection = await connected(w,s.url);
    await w.call("TokenSet",{id:connection,token:"expired",baseUrl:s.url});
    // About two minutes in this test.
    await w.call("WatchSave",{connection,query:"x",everySeconds:60000,enabled:true,autoStart:false});
    const status = async () => (await w.call("State")).watches[0].status;
    await until(async () => (await status())?.error);
    await w.call("TokenSet",{id:connection,token,baseUrl:s.url});
    expect(await until(async () => { const now = await status(); return now?.count === 1 && now; })).not.toHaveProperty("error");
});
it("closes the notice of an issue that leaves the queue, and raises one for all that wait for the same thing", async () => {
    const open = new Map<string,string>(), raised: string[] = [];
    const w = world({inbox:{raise:n => { open.set(n.key,n.text!); raised.push(n.key); return "1"; },close:key => { open.delete(key); },onAnswer() {}}});
    await w.feature.start!();
    const s = await tracker([{key:"AB-1",versions:["Unknown"]}]), connection = await connected(w,s.url);
    const {id} = await w.call("WatchSave",{connection,query:"x",everySeconds:30,enabled:true,autoStart:true});
    await until(() => open.size === 1);
    const polls = () => s.requests.filter((r: any) => r.path.endsWith("/search")).length, from = polls();
    await until(() => polls() > from + 5);
    expect(raised).toHaveLength(1);
    const events = w.events.since(0).sequence;
    s.issues = [];
    await until(() => open.size === 0);
    expect(w.events.since(events).events.map(e => e.type)).toContain("integration.changed");
    w.start.mockRejectedValue(Object.assign(new Error("Start this project's container first."),{code:"environment-not-ready"}));
    s.issues = [1,2,3,4,5].map(n => tmf(n));
    await until(async () => (await w.call("State")).records.filter((r: any) => r.reason === "environment").length === 5);
    expect([...open]).toEqual([[expect.stringContaining("integration:environment:" + project),expect.stringContaining("컨테이너")]]);
    await w.call("WatchRemove",{id});
    expect((await w.call("State")).records).toEqual([]);
    expect(open.size).toBe(0);
});
it("publishes its address without waiting for a silent service", async () => {
    const w = world(), s = await tracker([1,2,3,4].map(n => tmf(n))), connection = await connected(w,s.url);
    await w.call("LimitSave",{limit:1});
    for (const n of [1,2,3,4]) await w.call("IssueStart",{connection,key:"AB-" + n});
    w.feature.stop!();
    w.list[0].state = "exited";
    let answer!: () => void;
    const until = new Promise<void>(done => { answer = done; });
    s.faults.push(...[2,3,4].map(n => ({match:"AB-" + n,until})));
    const next = w.create();
    // Ends although nothing was answered yet.
    await next.feature.start!();
    answer();
});
it("reads other fields for a connection that names them differently", async () => {
    const w = world(), s = await tracker([tmf(1)]), hub = await github(token);
    cleanup.push(hub.close);
    hub.issues.push({number:1,title:"t",repository:"team/app",milestone:{title:"TMF 9"},labels:[{name:"정기"}]});
    const connection = await connected(w,s.url);
    const {id} = await w.call("ConnectionSave",{kind:"github",name:"Hub",baseUrl:hub.url});
    await w.call("TokenSet",{id,token,baseUrl:hub.url});
    const decided = async (c: string) => (await w.call("Issues",{connection:c,query:"x"})).issues[0].decision;
    expect(await decided(id)).toMatchObject({state:"waiting",about:"solution"});
    await w.call("MappingSave",{mapping:{...mapping(),fields:[{connection:id,solutionField:"milestone",cycleField:"labels"}]},revision:1});
    expect(await decided(id)).toMatchObject({state:"ready",plan:{repositories:[{base:"develop"}]}});
    expect(await decided(connection)).toMatchObject({state:"ready"});
    expect(await w.call("IssueStart",{connection:id,key:"team/app#1"})).toMatchObject({state:"started"});
});
it("offers one repository search per connection and says why one is not possible", async () => {
    const w = world(), lab = await gitlab(token), hub = await gitlab(token);
    cleanup.push(lab.close,hub.close);
    const all = () => w.registry.list("repositoryProviders").filter(p => p.id.startsWith("gitlab")), signal = new AbortController().signal;
    expect(all().map(p => p.id)).toEqual(["gitlab"]);
    await expect(all()[0].search({},"",signal)).rejects.toMatchObject({name:"ServerError",code:"not-configured",message:expect.stringContaining("먼저 연결")});
    const ids = [];
    for (const [name,url] of [["하나",lab.url],["둘",hub.url]]) {
        const {id} = await w.call("ConnectionSave",{kind:"gitlab",name,baseUrl:url});
        await w.call("TokenSet",{id,token,baseUrl:url});
        ids.push(id);
    }
    expect(all().map(p => p.title)).toEqual(["GitLab (하나)","GitLab (둘)"]);
    expect((await Promise.all(all().map(p => p.search({},"",signal)))).map(r => r[0].cloneUrl)).toEqual([lab.url,hub.url].map(url => url + "/group/sub/app.git"));
    await w.call("ConnectionRemove",{id:ids[0]});
    expect(all().map(p => p.id)).toEqual(["gitlab"]);
    expect(await all()[0].search({},"",signal)).toHaveLength(1);
});
it("starts no second session under the new key of an issue while Jira answers with a server error", async () => {
    const s = await tracker([tmf(1)]), w = world();
    const connection = await connected(w,s.url);
    expect(await w.call("IssueStart",{connection,key:"AB-1"})).toMatchObject({state:"started"});
    expect(w.starts[0].title).toBe("AB-1 t1");
    const [moved] = s.issues;
    s.issues.push({...moved,key:"XY-9"});
    s.faults.push({match:"/issue/AB-1",status:500});
    await expect(w.call("IssueStart",{connection,key:"XY-9"})).rejects.toMatchObject({code:"failed",message:expect.stringContaining("AB-1")});
    expect([w.list.length,(await w.call("State")).records.length]).toEqual([1,1]);
});
it.each([400,403,404,500])("opens no second session for a moved GitLab issue whose new place cannot be searched for: %s", async status => {
    const w = world(), lab = await gitlab(token), raw = (id: number, full: string): Awaited<ReturnType<typeof gitlab>>["issues"][number] => ({id,iid:Number(full.split("#")[1]),title:"제목 " + id,state:"opened",references:{full},labels:["TMF 1"]});
    cleanup.push(lab.close);
    lab.issues.push(raw(100,"group/app#1"));
    const {id:connection} = await w.call("ConnectionSave",{kind:"gitlab",name:"Lab",baseUrl:lab.url});
    await w.call("TokenSet",{id:connection,token,baseUrl:lab.url});
    const all = mapping();
    await w.call("MappingSave",{revision:0,mapping:{...all,solutionField:"labels",solutions:[{...all.solutions[0],repositories:[{repository:checkout,mode:"shared",bases:[{branch:"develop"}]}]}]}});
    const first = await w.call("IssueStart",{connection,key:"group/app#1"});
    expect(first).toMatchObject({state:"started"});
    lab.issues[0].moved_to_id = 101;
    lab.issues.push(raw(101,"group/other#5"));
    lab.faults.push({match:"GET /api/v4/issues",status});
    const second = w.call("IssueStart",{connection,key:"group/other#5"});
    if (status === 500) await expect(second).rejects.toMatchObject({code:"failed"});
    else expect(await second).toMatchObject({state:"started",key:"group/other#5",session:first.session,earlier:["group/app#1"]});
    expect(w.starts).toHaveLength(1);
});

it("marks plugin secret validation issues in integrationTokenSet as typed input (Batch 5)", () => {
    const w = world();
    const schema = w.feature.actions!.integrationTokenSet.input;
    const empty = schema.safeParse({id:randomUUID(),secrets:{apiKey:""}});
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]).toMatchObject({message:expect.stringContaining("비밀값"),params:{typed:true}});
    const long = schema.safeParse({id:randomUUID(),secrets:{apiKey:"x".repeat(8001)}});
    expect(long.success).toBe(false);
    if (!long.success) expect(long.error.issues[0]).toMatchObject({message:expect.stringContaining("비밀값"),params:{typed:true}});
    const nonString = schema.safeParse({id:randomUUID(),secrets:{apiKey:123}});
    expect(nonString.success).toBe(false);
    if (!nonString.success) expect((nonString.error.issues[0] as {params?: unknown}).params).toBeUndefined();
});
