import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AutomationStep } from "@ccc/plugin-sdk";
import { github, gitlab, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { describeCheckout } from "../integration/adapters/checkout.js";
import { localRegistry } from "../integration/presentation/contributions.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { ServerError } from "../server/adapters/errors.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { StartSession } from "../server/composition/sessions.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { Services } from "../server/presentation/services.js";
import { commandLimit, startsManyProcesses, waitLimit } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The thread that asks Docker is built code. This computer has none for these tests.
vi.mock("../server/adapters/containers.js",async original => ({...await original<typeof import("../server/adapters/containers.js")>(),
    containerEngine:async () => { throw new ServerError("engine-missing","Docker is not installed."); }}));

startsManyProcesses();

const token = "tok-SECRET-1";
let home: string;
const cleanup: (() => unknown)[] = [];
const git = (folder: string, ...args: string[]) => execFileSync("git",args,{cwd:join(home,folder),timeout:commandLimit,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
    writeFileSync(join(home,".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
});
afterEach(async () => {
    for (const end of cleanup.splice(0)) await end();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
/** One commit per branch, so a wrong base is visible. */
function repository(name: string, branches: string[]) {
    mkdirSync(join(home,name));
    git(name,"init","-q");
    git(name,"commit","-q","--allow-empty","-m","main");
    for (const branch of branches) {
        git(name,"switch","-q","-c",branch,"main");
        git(name,"commit","-q","--allow-empty","-m",branch);
    }
    git(name,"switch","-q","main");
    return join(home,name);
}
/** The real repository service with real Git. Trackers and sessions are stand-ins. A start answers with its end, however slow Git is. */
async function world(folders: string[], issues: {key: string; cycle?: string}[], answerMs = 2 * waitLimit) {
    const projects = nativeProjects(), project = projects.open(folders[0]).project.id;
    projects.trust(project,true);
    for (const folder of folders.slice(1)) projects.connect(project,folder);
    const list: {id: string; requestId: string; state: string; refs: {checkouts: string[]}}[] = [], starts: StartSession[] = [];
    const refusal: {code?: string} = {};
    const registry = localRegistry(), services = {contributions:registry} as unknown as Services;
    const context = {projects,owner:{},events:createEvents(Date.now,error => { throw error; }),operations:nativeOperations(),report:(error: unknown) => { throw error; },origin:() => "",services,
        sessions:{list:async () => ({sessions:list}),start:async (request: StartSession) => {
            if (refusal.code) throw Object.assign(new Error(refusal.code),refusal);
            starts.push(request);
            const made = {id:randomUUID(),requestId:request.requestId,state:"running",refs:{checkouts:[request.checkout!,...request.checkouts ?? []]}};
            list.push(made);
            return made;
        }}} as unknown as FeatureContext;
    const feature = createIntegrationFeature(context,{tickMs:50,watchUnitMs:2,answerMs});
    cleanup.push(() => feature.stop!());
    const actions = {...createRepositoryFeature(context).actions,...feature.actions};
    const call = async (name: string, input: object = {}) => { const {input:schema,run} = actions[name]; return (await run(schema.parse(input) as never)) as any; };
    const tracker = await jira(token,issues.map(i => ({versions:["TMF 1"],cycle:"정기",...i})));
    cleanup.push(tracker.close);
    const connect = async (kind: string, baseUrl: string, name = kind) => { const {id} = await call("integrationConnectionSave",{kind,name,baseUrl}); await call("integrationTokenSet",{id,token,baseUrl}); return id as string; };
    const connection = await connect("jira-server",tracker.url);
    const id = (name: string) => services.repositories!.list(project).find(r => r.name === name)!.id;
    let revision = 0;
    const map = async (repositories: object[], more: object = {}) => ({revision} = await call("integrationMappingSave",{revision,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"",...more,
        solutions:[{id:"00000000-0000-4000-8000-000000000001",name:"TMF",match:["TMF *"],project,repositories}]}}));
    const path = (checkout: string) => projects.resolve(project,checkout).cwd;
    return {project,projects,call,connect,connection,tracker,list,starts,registry,refusal,id,map,path,start:(key: string, more: object = {}) => call("integrationIssueStart",{connection,key,...more}),end() { for (const s of list) s.state = "exited"; }};
}
const cycles = [{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}];

it("starts in the connected folder and uses the base of the mapping only as the target of the merge request", async () => {
    const app = repository("app",["develop"]), w = await world([app],[{key:"AB-1"},{key:"AB-2"}]), lab = await gitlab(token);
    cleanup.push(lab.close);
    git("app","switch","-q","-c","work");
    git("app","remote","add","origin",lab.url + "/group/app.git");
    await w.map([{repository:w.id("app"),mode:"shared",bases:cycles}]);
    const {id,state} = await w.start("AB-1");
    expect(state).toBe("started");
    expect(git("app","branch","--show-current")).toBe("work");
    const hub = await w.connect("gitlab",lab.url);
    expect((await w.call("integrationMergeRequests",{id})).repositories).toMatchObject([{source:"work",target:"develop",connection:hub,repository:"group/app"}]);
    // Without a base nobody knows the target. A commit is none.
    await w.map([{repository:w.id("app"),mode:"shared",bases:[]}]);
    const other = await w.start("AB-2");
    const [link] = (await w.call("integrationMergeRequests",{id:other.id})).repositories;
    expect(link).toMatchObject({source:"work",requests:[]});
    expect(link.target).toBeUndefined();
});
it("opens the main session with every repository of the issue, and protects all of them", async () => {
    const w = await world([repository("app",["develop"]),repository("lib",["release/1"])],[{key:"AB-1"}]);
    const repositories = [{repository:w.id("app"),mode:"fork",bases:cycles},{repository:w.id("lib"),mode:"fork",bases:[{branch:"release/1"}]}];
    await w.map(repositories);
    const record = await w.start("AB-1"), [app,lib] = record.checkouts;
    expect([app,lib].map(c => [basename(w.path(c.checkout)),c.branch,c.base])).toEqual([["app--feature-AB-1","feature/AB-1","develop"],["lib--feature-AB-1","feature/AB-1","release/1"]]);
    expect(git("lib--feature-AB-1","log","-1","--format=%s")).toBe("release/1");
    expect(w.starts[0]).toMatchObject({checkout:app.checkout,checkouts:[lib.checkout]});
    expect((await w.call("repositoryList",{project:w.project})).folders.find((f: any) => f.checkout === lib.checkout).sessions).toBe(1);
    // One container sees one folder. Preview and start say so before anything is created.
    await w.map(repositories,{environment:"docker"});
    const {issues} = await w.call("integrationIssues",{connection:w.connection,query:"x"});
    expect(issues[0].decision).toMatchObject({state:"waiting",about:"environment",explanation:expect.arrayContaining([expect.stringContaining("Docker")])});
});
it("starts an issue again after its working copy was removed", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const first = await w.start("AB-1");
    w.end();
    const {folders} = await w.call("repositoryList",{project:w.project}), {copy,head} = folders.find((f: any) => f.checkout === first.checkouts[0].checkout);
    await w.call("repositoryClean",{project:w.project,copy,head,requestId:randomUUID()});
    const again = await w.start("AB-1");
    expect(again).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-1"}]});
    expect(again.checkouts[0].checkout).not.toBe(first.checkouts[0].checkout);
    expect(git("app--feature-AB-1","log","-1","--format=%s")).toBe("develop");
});
it("does not hide that a restarted issue belongs to another base, and makes a new copy on request", async () => {
    const w = await world([repository("app",["develop","hotfix"])],[{key:"AB-1"}]);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const first = await w.start("AB-1");
    w.end();
    w.tracker.issues[0].cycle = "비정기";
    expect(await w.start("AB-1")).toMatchObject({state:"waiting",reason:"copy"});
    expect(w.starts).toHaveLength(1);
    expect(await w.start("AB-1",{copy:"keep"})).toMatchObject({state:"started",checkouts:first.checkouts,plan:{repositories:[{base:"develop"}]}});
    w.end();
    expect(await w.start("AB-1",{copy:"new"})).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-1-2",base:"hotfix"}]});
    expect(git("app--feature-AB-1-2","log","-1","--format=%s")).toBe("hotfix");
});
it("offers the branches behind an ambiguous base and proposes a target that exists on the service", async () => {
    const source = repository("source",["develop"]);
    git("source","switch","-q","develop");
    execFileSync("git",["clone","-q",source,join(home,"app")]);
    git("source","commit","-q","--allow-empty","-m","newer");
    git("app","fetch","-q");
    const w = await world([join(home,"app")],[{key:"AB-1"}]), base = (branch: string) => [{repository:w.id("app"),mode:"fork",bases:[{branch}]}];
    await w.map(base("nosuch"));
    expect(await w.start("AB-1")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringContaining("nosuch")});
    await w.map(base("develop"));
    const waiting = await w.start("AB-1");
    expect(waiting).toMatchObject({state:"waiting",reason:"mapping",bases:{base:"develop",choices:["refs/heads/develop","origin/develop"],repository:w.id("app")}});
    await w.map(base("origin/develop"));
    expect(await w.start("AB-1")).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-1",base:"develop"}]});
    expect(git("app--feature-AB-1","log","-1","--format=%s")).toBe("newer");
});
it("creates a merge request only in the repository that the user saw", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]), hub = await github(token);
    cleanup.push(hub.close);
    git("app","remote","add","origin",hub.url + "/team/app.git");
    const connection = await w.connect("github",hub.url);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const {id} = await w.start("AB-1");
    const [{checkout,source,target,repository:seen}] = (await w.call("integrationMergeRequests",{id})).repositories;
    const input = {id,checkout,connection,repository:seen,source,target,title:"t",body:"",requestId:randomUUID()};
    git("app","remote","set-url","origin",hub.url + "/other/private.git");
    await expect(w.call("integrationMergeCreate",input)).rejects.toMatchObject({code:"changed",message:expect.stringContaining("other/private")});
    expect(hub.merges).toEqual([]);
    git("app","remote","set-url","origin",hub.url + "/team/app.git");
    // The refusal belongs to its request ID.
    expect(await w.call("integrationMergeCreate",{...input,requestId:randomUUID()})).toMatchObject({source:"feature/AB-1",target:"develop"});
});
it.each(["read","none"] as const)("uses the account that may write when another one at the same service comes first: %s", async right => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]), hub = await github(token);
    cleanup.push(hub.close);
    hub.others = {"tok-2":right};
    git("app","remote","add","origin",hub.url + "/team/app.git");
    const other = await w.connect("github",hub.url,"회사"), own = await w.connect("github",hub.url,"개인");
    await w.call("integrationTokenSet",{id:other,token:"tok-2",baseUrl:hub.url});
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const {id} = await w.start("AB-1");
    const [{checkout,connection,source,target,repository:seen}] = (await w.call("integrationMergeRequests",{id})).repositories;
    expect(connection).toBe(own);
    const input = {id,checkout,repository:seen,source,target,title:"t",body:"",requestId:randomUUID()};
    // What the user chose is used, also when it is refused.
    await expect(w.call("integrationMergeCreate",{...input,connection:other})).rejects.toMatchObject({code:right === "read" ? "refused" : "not-found"});
    expect(await w.call("integrationMergeCreate",{...input,connection,requestId:randomUUID()})).toMatchObject({source:"feature/AB-1"});
});
it("lets an automation go from an issue to its merge requests without naming repository or branch", async () => {
    const w = await world([repository("app",["develop"]),repository("lib",["release/1"])],[{key:"AB-1"}]), hub = await github(token);
    cleanup.push(hub.close);
    git("app","remote","add","origin",hub.url + "/team/app.git");
    await w.connect("github",hub.url);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles},{repository:w.id("lib"),mode:"fork",bases:[{branch:"release/1"}]}]);
    const step = (id: string) => w.registry.list("steps").find(s => s.id === id) as AutomationStep;
    const context = {run:"r",step:"s",requestId:"q",signal:new AbortController().signal} as never, input = {issue:"AB-1",connection:"jira-server"};
    await expect(step("issue.merge-requests").execute(input,context)).rejects.toMatchObject({code:"not-found"});
    expect(await step("issue.start").execute(input,context)).toMatchObject({output:{checkouts:[{branch:"feature/AB-1",base:"develop"},{branch:"feature/AB-1",base:"release/1"}]}});
    expect(await step("issue.merge-requests").preview!(input,context)).toMatchObject({repositories:[{repository:"team/app",source:"feature/AB-1",target:"develop"},{note:expect.stringContaining("연결")}]});
    expect(await step("issue.merge-requests").reconcile!(input,context)).toBe("not-done");
    expect(hub.merges).toEqual([]);
    // GitHub gave no answer and nobody knows. Only the user may have it sent again.
    hub.faults.push({match:"POST",status:502});
    await expect(step("issue.merge-requests").execute(input,context)).rejects.toMatchObject({code:"unconfirmed"});
    await expect(step("issue.merge-requests").reconcile!(input,context)).rejects.toMatchObject({code:"unconfirmed",message:expect.stringContaining("team/app (feature/AB-1 → develop)")});
    const made = await step("issue.merge-requests").execute(input,context);
    expect(made).toMatchObject({output:{requests:[{id:"1",source:"feature/AB-1",target:"develop",repository:"team/app"}],skipped:[{note:expect.stringContaining("연결")}]}});
    expect(await step("issue.merge-requests").execute(input,context)).toEqual(made);
    expect(await step("issue.merge-requests").reconcile!(input,context)).toEqual(made);
    expect(hub.merges).toHaveLength(1);
});
it("looks for an uncertain merge request at the corrected address of its connection, and keeps that connection working", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]), one = await github(token), two = await github(token);
    cleanup.push(one.close,two.close);
    // Both answer for the same remote, like a server that moved to another port.
    git("app","remote","add","origin","git@127.0.0.1:team/app.git");
    const connection = await w.connect("github",one.url);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const step = (id: string) => w.registry.list("steps").find(s => s.id === id) as AutomationStep;
    const context = {run:"r",step:"s",requestId:"q",signal:new AbortController().signal} as never, input = {issue:"AB-1",connection:"jira-server"};
    await step("issue.start").execute(input,context);
    one.faults.push({match:"POST",status:502});
    await expect(step("issue.merge-requests").execute(input,context)).rejects.toMatchObject({code:"unconfirmed"});
    await w.call("integrationConnectionSave",{id:connection,kind:"github",name:"github",baseUrl:two.url});
    await w.call("integrationTokenSet",{id:connection,token,baseUrl:two.url});
    // The list from the old address does not tell which ones are new here, and this one is older.
    two.merges.push({number:3,state:"closed",source:"feature/AB-1",target:"develop"} as never);
    await expect(step("issue.merge-requests").reconcile!(input,context)).rejects.toMatchObject({code:"unconfirmed",message:expect.stringContaining("team/app (feature/AB-1 → develop)")});
    two.merges.push({number:7,state:"open",source:"feature/AB-1",target:"develop"} as never);
    expect(await step("issue.merge-requests").reconcile!(input,context)).toMatchObject({output:{requests:[{id:"7",state:"open"}]}});
    await w.call("integrationConnectionTest",{id:connection});
    expect((await w.call("integrationMergeRequests",{id:(await w.call("integrationState")).records[0].id})).repositories).toMatchObject([{requests:[{id:"7"},{id:"3"}]}]);
    expect(two.requests.filter(r => r.method === "POST")).toEqual([]);
});
it("creates a merge request at the corrected address although an older one is closed there", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]), one = await github(token), two = await github(token);
    cleanup.push(one.close,two.close);
    git("app","remote","add","origin","git@127.0.0.1:team/app.git");
    const connection = await w.connect("github",one.url);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const step = (id: string) => w.registry.list("steps").find(s => s.id === id) as AutomationStep;
    const context = {run:"r",step:"s",requestId:"q",signal:new AbortController().signal} as never, input = {issue:"AB-1",connection:"jira-server"};
    await step("issue.start").execute(input,context);
    one.faults.push({match:"POST",status:502});
    await expect(step("issue.merge-requests").execute(input,context)).rejects.toMatchObject({code:"unconfirmed"});
    await w.call("integrationConnectionSave",{id:connection,kind:"github",name:"github",baseUrl:two.url});
    await w.call("integrationTokenSet",{id:connection,token,baseUrl:two.url});
    two.merges.push({number:3,state:"closed",source:"feature/AB-1",target:"develop"} as never);
    expect(await step("issue.merge-requests").execute(input,context)).toMatchObject({output:{requests:[{state:"open"}]}});
    expect(two.requests.filter(r => r.method === "POST")).toHaveLength(1);
});
it.each([422,undefined])("keeps the answer to an uncertain creation for its run while another run goes on with new work (%s)", async status => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]), hub = await github(token);
    cleanup.push(hub.close);
    git("app","remote","add","origin",hub.url + "/team/app.git");
    await w.connect("github",hub.url);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const step = (id: string) => w.registry.list("steps").find(s => s.id === id) as AutomationStep;
    const of = (run: string, requestId = run) => ({run,step:"s",requestId,signal:new AbortController().signal}) as never, input = {issue:"AB-1",connection:"jira-server"};
    await step("issue.start").execute(input,of("a"));
    hub.faults.push({match:"POST",status:502});
    await expect(step("issue.merge-requests").execute(input,of("a"))).rejects.toMatchObject({code:"unconfirmed"});
    hub.merges.push({number:1,state:"closed",source:"feature/AB-1",target:"develop"} as never);
    if (status) {
        hub.faults.push({match:"POST",status});
        await expect(step("issue.merge-requests").execute(input,of("b"))).rejects.toMatchObject({code:"refused"});
    } else expect(await step("issue.merge-requests").execute(input,of("b"))).toMatchObject({output:{requests:[{id:"2",state:"open"}]}});
    for (let i = 0; i < 2; i++) expect(await step("issue.merge-requests").reconcile!(input,of("a"))).toMatchObject({output:{requests:[{id:"1",state:"closed"}]}});
});
it("reads the folder it was asked for, also when Git variables point elsewhere or the configuration is huge", async () => {
    repository("one",[]); repository("two",[]);
    git("one","remote","add","origin","https://h/x/one");
    git("two","remote","add","origin","https://h/x/two");
    vi.stubEnv("GIT_DIR",join(home,"two/.git"));
    expect(await describeCheckout(join(home,"one"))).toEqual({remote:"https://h/x/one",branch:"main"});
    vi.stubEnv("GIT_DIR",undefined);
    git("one","config","url.https://github.com/.insteadOf","https://h/");
    expect(await describeCheckout(join(home,"one"))).toMatchObject({remote:"https://github.com/x/one"});
    appendFileSync(join(home,"two/.git/config"),"[remote \"origin\"]\n url = https://h/" + "a".repeat(200000) + "\n");
    expect(await describeCheckout(join(home,"two"))).toEqual({branch:"main"});
});
it("finds its own working copy again after automatic start was turned off and on", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}]);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    const until = async (check: (r: any) => unknown) => { for (const end = Date.now() + waitLimit; Date.now() < end; await new Promise(next => setTimeout(next,20))) { const [r] = (await w.call("integrationState")).records; if (check(r)) return r; } throw new Error("Timed out"); };
    const watch = {connection:w.connection,query:"x",everySeconds:30,enabled:true};
    w.refusal.code = "runtime-missing";
    const {id} = await w.call("integrationWatchSave",{...watch,autoStart:true});
    const {checkouts} = await until(r => r?.reason === "environment");
    await w.call("integrationWatchSave",{...watch,id,autoStart:false});
    expect((await w.call("integrationState")).records).toMatchObject([{state:"left",checkouts}]);
    delete w.refusal.code;
    await w.call("integrationWatchSave",{...watch,id,autoStart:true});
    await until(r => r?.state !== "left");
    // The reason of the first attempt still holds for a minute. A change of the settings looks again at once.
    await w.call("integrationLimitSave",{limit:4});
    expect(await until(r => r?.state === "started")).toMatchObject({origin:"auto",checkouts});
    expect(w.projects.list()[0].checkouts).toHaveLength(2);
});
it("continues a connected folder that already has the branch, and offers only a new copy for any other", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"},{key:"AB-2"}]), own = join(home,"mine"), foreign = join(home,"foreign");
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    git("app","worktree","add","-q","-b","feature/AB-1",own,"develop");
    git("app","worktree","add","-q","-b","feature/AB-2",foreign,"develop");
    const checkout = w.projects.connect(w.project,own).checkouts.find(c => c.path === own)!.id;
    const asked = await w.start("AB-1");
    expect(asked).toMatchObject({state:"waiting",reason:"copy",text:expect.stringContaining(own)});
    expect(asked).not.toHaveProperty("onlyNew");
    expect(await w.start("AB-1",{copy:"keep"})).toMatchObject({state:"started",checkouts:[{checkout,branch:"feature/AB-1",base:"develop"}]});
    expect(await w.start("AB-2")).toMatchObject({state:"waiting",reason:"copy",onlyNew:true,text:expect.stringContaining(foreign)});
    expect(await w.start("AB-2",{copy:"new"})).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-2-2"}]});
});
it("answers that a start goes on when it takes longer than a request may, and tells its end in the state", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"}],0);
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    expect(await w.start("AB-1")).toEqual({state:"starting"});
    await vi.waitFor(async () => expect((await w.call("integrationState")).records).toMatchObject([{state:"started"}]),{timeout:waitLimit,interval:50});
    expect(w.starts).toHaveLength(1);
});
it("continues in a healthy folder although another one is damaged, and names the damaged one if nobody knows", async () => {
    const w = await world([repository("app",["develop"])],[{key:"AB-1"},{key:"AB-2"}]), own = join(home,"mine"), foreign = join(home,"foreign");
    await w.map([{repository:w.id("app"),mode:"fork",bases:cycles}]);
    git("app","worktree","add","-q","-b","feature/AB-1",own,"develop");
    git("app","worktree","add","-q","-b","feature/AB-2",foreign,"develop");
    w.projects.connect(w.project,foreign);
    const checkout = w.projects.connect(w.project,own).checkouts.find(c => c.path === own)!.id;
    for (const key of ["AB-1","AB-2"]) expect(await w.start(key)).toMatchObject({state:"waiting",reason:"copy"});
    rmSync(join(home,"app/.git/worktrees/foreign"),{recursive:true});
    expect(await w.start("AB-1",{copy:"keep"})).toMatchObject({state:"started",checkouts:[{checkout,branch:"feature/AB-1",base:"develop"}]});
    await expect(w.start("AB-2",{copy:"keep"})).rejects.toMatchObject({code:"failed",message:expect.stringContaining(foreign)});
});
it("waits when the repository service needs the user first", async () => {
    const app = repository("app",["develop"]);
    writeFileSync(join(app,".gitattributes"),"*.bin filter=local\n");
    writeFileSync(join(app,"a.bin"),"x");
    git("app","add","."); git("app","commit","-q","-m","filtered");
    git("app","config","filter.local.smudge",`touch "${join(home,"ran").replaceAll("\\","/")}"; cat`);
    const w = await world([app],[{key:"AB-1"},{key:"AB-2"}]), id = w.id("app");
    await w.map([{repository:id,mode:"fork",bases:[{branch:"main"}]}]);
    expect(await w.start("AB-1")).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining("필터")});
    expect(() => git("ran")).toThrow();
    // Only a separate copy of the repository is left in the project.
    const fork = (repository: string) => w.call("repositoryFork",{project:w.project,requestId:randomUUID(),repository,base:"develop"});
    const disconnect = (path: string) => w.projects.disconnect(w.project,w.projects.list()[0].checkouts.find(c => c.path === path)!.id);
    await fork(id);
    disconnect(app);
    await w.map([{repository:id,mode:"shared",bases:[]}]);
    expect(await w.start("AB-2")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringContaining("원래 폴더")});
    // The same for a managed original whose server names no default branch any more.
    git(".","clone","-q","--bare",app,"server.git");
    await w.call("repositoryAdd",{project:w.project,requestId:randomUUID(),url:"file://" + encodeURI(join(home,"server.git").replaceAll("\\","/"))});
    const managed = w.id("server"), {path} = (await w.call("repositoryList",{project:w.project})).folders.find((f: any) => f.repository === managed);
    await fork(managed);
    disconnect(path);
    rmSync(path,{recursive:true});
    git("server.git","symbolic-ref","HEAD","refs/heads/gone"); git("server.git","branch","-m","main","next");
    await w.map([{repository:managed,mode:"shared",bases:[]}]);
    expect(await w.start("AB-2")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringContaining("기본 브랜치")});
});
