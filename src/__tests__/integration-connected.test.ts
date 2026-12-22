import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountFeature } from "../account/presentation/feature.js";
import { nativeAccountPorts } from "../account/composition/native.js";
import { stableUuid } from "../automation/adapters/platform.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { extensionFeature } from "../extension/presentation/feature.js";
import { createInboxFeature } from "../inbox/presentation/feature.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { StartSession } from "../server/composition/sessions.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { extensionLauncher, until, writeExtension } from "./helpers/extensions.js";
import { waitLimit } from "./helpers/limits.js";
import { standinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/* The real extension, inbox, account, repository and automation features with the integration. Stand-ins: the outside
 * service behind the extension (a file), logins and quota, and the sessions. */
const secret = "s3cret-VALUE";
const kind = "test.forge/work";
/** Issues and merge requests live in one file, so the test sees what the extension was asked. */
const forge = `import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const read = file => JSON.parse(readFileSync(file,"utf8"));
const write = (file, state) => { writeFileSync(file + ".new",JSON.stringify(state)); renameSync(file + ".new",file); };
function open(settings, call) {
    const file = new URL(settings.address).searchParams.get("x") ?? decodeURIComponent(new URL(settings.address).pathname), state = read(file);
    state.calls.push([call,settings]);
    write(file,state);
    if (settings.token !== "${secret}") throw Object.assign(new Error("refused " + settings.token),{code:"login"});
    const faults = existsSync(file + ".faults") ? read(file + ".faults") : {};
    if (faults.down) throw Object.assign(new Error("down"),{code:"unreachable"});
    return {state,faults,save:() => write(file,state)};
}
const settings = [{key:"address",title:"주소",type:"text"},{key:"token",title:"토큰",type:"secret"},{key:"board",title:"보드",type:"choice",choices:["A","B"],default:"A"},{key:"size",title:"개수",type:"number",default:50}];
export function activate(context) {
    context.register("settings",{key:"size",title:"개수",type:"number",default:7});
    context.register("settings",{key:"address",title:"주소",type:"text"});
    context.register("issueTrackers",{id:"work",title:"Forge",settings,
        search:async (s,query) => { const {state,faults:{listed = {}}} = open(s,"search"); return state.issues.map(i => ({...i,key:listed[i.key] ?? i.key})).filter(i => i.key.includes(query)); },
        get:async (s,key) => { const {state,faults:{away,refused,broken,slow = 0,listed = {},moved = listed}} = open(s,"get"), found = state.issues.find(i => i.key === key || moved[i.key] === key); await new Promise(next => setTimeout(next,slow)); if (refused) throw Object.assign(new Error("token expired"),{code:"login"}); if (broken) throw new TypeError("fetch failed"); if (away) throw Object.assign(new Error("away"),{code:"unreachable"});
            if (!found) throw Object.assign(new Error("none"),{code:"not-found"}); return {...found,key:moved[found.key] ?? found.key}; }});
    context.register("repositoryProviders",{id:"work",title:"Forge",settings,
        search:async s => open(s,"repositories").state.repositories,
        findMergeRequest:async (s,repository,source) => { const {state,faults:{late = []}} = open(s,"find"); return [...state.merges,...late].filter(m => m.repository === repository && m.source === source).at(-1); },
        createMergeRequest:async (s,request) => { const {state,save,faults:{lost,denied,slowly = 0}} = open(s,"create"), hit = f => f === true || f === request.repository; if (hit(lost)) throw new TypeError("fetch failed"); if (hit(denied)) throw Object.assign(new Error("no commits"),{code:"refused"}); await new Promise(next => setTimeout(next,slowly)); const made = {id:String(state.merges.length + 1),url:"https://forge.example/m/" + (state.merges.length + 1),state:"open",...request}; state.merges.push(made); save(); if (state.crash) process.exit(1); return made; }});
}`;
let home: string, service: string, logins: Awaited<ReturnType<typeof standinLogins>>;
const cleanup: (() => unknown)[] = [];
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    writeFileSync(join(home,".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
    mkdirSync(join(home,"app"));
    git("init","-q"); git("commit","-q","--allow-empty","-m","main"); git("branch","develop");
    git("remote","add","origin","git@forge.example:team/app.git");
    service = join(home,"service.json");
    writeFileSync(service,JSON.stringify({calls:[],merges:[],repositories:[{id:"7",name:"team/app",cloneUrl:"https://forge.example/team/app.git",defaultBranch:"main"},{id:"8",name:"other/app",cloneUrl:"https://forge.example/other/app.git",defaultBranch:"main"}],
        issues:[issue(1),issue(2),issue(3),{...issue(4),key:"-rf /"}]}));
    logins = await standinLogins(home,0);
});
afterEach(async () => {
    for (const end of cleanup.splice(0).reverse()) await end();
    logins.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const git = (...args: string[]) => execFileSync("git",args,{cwd:join(home,"app"),encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const issue = (n: number) => ({key:"team/app#" + n,title:"<b>" + n,url:"https://forge.example/i/" + n + " x",status:"open",fields:{product:{name:"TMF 1"},assignee:["me"],cycle:n === 3 ? [] : ["정기"]}});
const stored = () => JSON.parse(readFileSync(service,"utf8")) as {calls: [string,Record<string,unknown>][]; merges: object[]; issues: {key: string}[]; crash?: boolean};
/** Read by the extension only, so the test may change it while the extension works. */
const faults = (value: {away?: boolean; refused?: boolean; /** An error without a code. */ broken?: boolean; /** The answer to a creation is lost, and it is not carried out yet. In every repository or in one. */ lost?: boolean | string; denied?: boolean | string; slowly?: number; /** Nothing answers. */ down?: boolean; /** Created without an answer, visible from now on. */ late?: object[]; slow?: number; /** Only an answer about the issue itself, or also a search, names the new key. */ moved?: Record<string,string>; listed?: Record<string,string>}) => { writeFileSync(service + ".next",JSON.stringify(value)); renameSync(service + ".next",service + ".faults"); };
const change = (apply: (state: ReturnType<typeof stored>) => void) => { const state = stored(); apply(state); writeFileSync(service,JSON.stringify(state)); };

const settingsFile = () => join(home,".ccc/server/integration/settings.json");
type Stored = {baseUrl: string; service?: string; place?: string; past?: object[]; settings: Record<string,unknown>; shown?: object};
/** As CCC stored them. The page gets less. */
const connections = () => JSON.parse(readFileSync(settingsFile(),"utf8")).content.connections as Stored[];
/** While CCC is stopped, for example as an earlier version wrote them. */
function changeConnections(apply: (all: Stored[]) => void) {
    const file = JSON.parse(readFileSync(settingsFile(),"utf8"));
    apply(file.content.connections);
    writeFileSync(settingsFile(),JSON.stringify(file),{mode:0o600});
}

type Session = {id: string; requestId: string; state: string; refs: {checkouts: string[]; runtime: string}};
async function serve(sessions: Session[], starts: StartSession[] = []) {
    const report = vi.fn(), events = createEvents(Date.now,report), projects = nativeProjects(), project = projects.open(join(home,"app")).project.id;
    const refusal: {code?: string} = {};
    const context = {projects,events,operations:nativeOperations(),services:{},report,origin:() => "http://127.0.0.1:1",owner:{call:async () => undefined},
        sessions:{list:async () => ({sessions}),start:async (request: StartSession) => {
            if (refusal.code) throw Object.assign(new Error(refusal.code),refusal);
            starts.push(request);
            const made = {id:randomUUID(),requestId:request.requestId,state:"running",refs:{checkouts:[request.checkout!],runtime:request.runtime}};
            sessions.push(made);
            return made;
        }}} as unknown as FeatureContext;
    const features: Feature[] = [extensionFeature({launcher:extensionLauncher,limits:{grace:1500,activate:waitLimit,event:waitLimit}}),createInboxFeature,accountFeature(changed => nativeAccountPorts(changed,logins.host,async (provider,profile) => ({provider,profile,windows:[],state:"failed"}))),
        createRepositoryFeature,createAutomationFeature,(c: FeatureContext) => createIntegrationFeature(c,{tickMs:50,watchUnitMs:2,answerMs:2 * waitLimit})].map(make => make(context));
    const actions = Object.assign({},...features.map(f => f.actions)) as NonNullable<Feature["actions"]>;
    const call = async (name: string, input: object = {}) => { const {input:schema,run} = actions[name]; return (await run(schema.parse(input) as never)) as any; };
    for (const f of features) await f.start?.();
    let open = true;
    const stop = async () => { if (!open) return; open = false; for (const f of [...features].reverse()) await f.stop?.(); };
    cleanup.push(stop);
    return {context,call,project,projects,sessions,starts,events,report,refusal,stop,end(id: string) { sessions.find(s => s.id === id)!.state = "exited"; events.publish({type:"session.ended",project,session:id}); }};
}
type World = Awaited<ReturnType<typeof serve>>;
async function install(w: World) {
    const {extensions:[{waiting}]} = await w.call("extensionConnect",{path:writeExtension(join(home,"forge"),forge,{id:"test.forge",name:"Forge",capabilities:["issueTrackers","repositoryProviders","settings"]})});
    await w.call("extensionApprove",{extension:"test.forge",revision:waiting.revision,permissions:waiting.permissions});
}
const address = () => "https://forge.example" + service;
const rule = {trigger:{type:"issue.assigned",settings:{connection:"Forge",query:"",everySeconds:30}},limit:3,steps:[
    {id:"start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"{{connection}}"}},{id:"merge",type:"issue.merge-requests",input:{issue:"{{issue.key}}",connection:"{{connection}}"}}]};
let ahead = 0;
/** Before the features keep the clock. */
function shiftable() {
    const now = Date.now.bind(Date);
    ahead = 0;
    vi.spyOn(Date,"now").mockImplementation(() => now() + ahead);
    cleanup.push(() => vi.restoreAllMocks());
}
/** The first two issues with a rule and one place: one works, one waits for it. */
async function busy() {
    shiftable();
    change(s => { s.issues.splice(2); });
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    await w.call("integrationLimitSave",{limit:1});
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft:rule});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    const runs = async () => (await w.call("automationRuns",{rule:made.id})).runs as any[], states = async () => (await runs()).map(r => r.status).sort();
    await until(async () => (await states()).join() === "done,limit","one done, one waiting");
    const second = async () => (await w.call("integrationState")).records.find((r: any) => r.session !== w.sessions[0].id);
    return {w,connection,runs,states,second,waiting:(await runs()).find(r => r.status === "limit").id as string};
}
/** The engine looks at the clock every five seconds. */
async function passing(check: () => Promise<boolean>, what: string) {
    for (const end = performance.now() + waitLimit; performance.now() < end && !await check();) { ahead += 10000; await new Promise(next => setTimeout(next,100)); }
    expect(await check(),what).toBe(true);
}
async function connect(w: World, token = secret, name = "Forge") {
    const c = await w.call("integrationConnectionSave",{kind,name,settings:{address:address(),board:"B"}});
    await w.call("integrationTokenSet",{id:c.id,secrets:{token},baseUrl:c.baseUrl});
    return c.id as string;
}
async function map(w: World, more: object = {}, revision = 0, base = "develop") {
    const [{id}] = w.context.services.repositories!.list(w.project);
    await w.call("integrationMappingSave",{revision,mapping:{solutionField:"product",cycleField:"cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}} {{issue.url}}",...more,
        solutions:[{id:"00000000-0000-4000-8000-000000000001",name:"TMF",match:["TMF *"],project:w.project,repositories:[{repository:id,mode:"fork",bases:[{cycle:"정기",branch:base}]}]}]}});
}
const record = async (w: World, n: number) => (await w.call("integrationState")).records.find((r: any) => r.key === "team/app#" + n);

it("connects a service of an extension like a built-in one, with its own settings", async () => {
    const w = await serve([]);
    expect((await w.call("integrationState")).kinds).toEqual([]);
    await expect(w.call("integrationConnectionSave",{kind,name:"Forge",settings:{}})).rejects.toMatchObject({code:"not-configured",message:expect.stringContaining("확장")});
    await install(w);
    expect((await w.call("integrationState")).kinds).toMatchObject([{kind,title:"Forge",settings:[{key:"address"},{key:"token",type:"secret"},{key:"board"},{key:"size"}]}]);
    await expect(w.call("integrationConnectionSave",{kind,name:"Forge",settings:{board:"C"}})).rejects.toMatchObject({code:"invalid",message:expect.stringContaining("보드")});
    const connection = await connect(w,"wrong-VALUE");
    // What the extension says about the refusal must not carry the secret.
    await expect(w.call("integrationConnectionTest",{id:connection})).rejects.toMatchObject({code:"login",message:"Forge: refused ***"});
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:address()});
    await expect(w.call("integrationTokenSet",{id:connection,secrets:{other:"x"},baseUrl:address()})).rejects.toMatchObject({code:"invalid"});
    await w.call("integrationConnectionTest",{id:connection});
    // Own values, then those of the extension, then the default.
    expect(stored().calls.at(-1)).toEqual(["search",{address:address(),token:secret,board:"B",size:7}]);
    const state = await w.call("integrationState");
    expect(state.connections).toMatchObject([{kind,token:true,tracks:true,saved:["token"]}]);
    expect(JSON.stringify(state)).not.toContain(secret);

    await map(w);
    const found = await w.call("integrationIssues",{connection,query:""});
    // An unusable key is left out. It could be read as an option.
    expect(found.issues.map((i: any) => [i.key,i.url,i.decision.state])).toEqual([["team/app#1","https://forge.example/i/1%20x","ready"],["team/app#2","https://forge.example/i/2%20x","ready"],["team/app#3","https://forge.example/i/3%20x","waiting"]]);
    const started = await w.call("integrationIssueStart",{connection,key:"team/app#1"});
    expect(started).toMatchObject({state:"started",checkouts:[{branch:"feature/team/app-1",base:"develop"}]});
    expect(w.starts[0].prompt).toEqual({text:"/talos:develop team/app#1 https://forge.example/i/1%20x",mode:"terminal"});
    await expect(w.call("integrationIssueStart",{connection,key:"--help"})).rejects.toMatchObject({code:"invalid"});
    await expect(w.call("integrationIssueStart",{connection,key:"team/app#99"})).rejects.toMatchObject({code:"not-found"});
    await w.call("integrationWatchSave",{connection,query:"#2",everySeconds:30,enabled:true,autoStart:true});
    await until(async () => (await record(w,2))?.state === "started","watched issue");

    // Repository search and merge requests of the same connection.
    const {providers} = await w.call("repositoryProviders"), provider = providers.find((p: any) => p.id === kind + ":" + connection);
    expect(provider.title).toBe("Forge (연동)");
    expect((await w.call("repositorySearch",{provider:provider.id,query:"app"})).repositories).toHaveLength(2);
    const {id} = started, [link] = (await w.call("integrationMergeRequests",{id})).repositories;
    expect(link).toMatchObject({connection,repository:"team/app",source:"feature/team/app-1",target:"develop",requests:[]});
    // The process of the extension dies after it created the request.
    change(s => { s.crash = true; });
    const create = {id,checkout:link.checkout,connection,repository:"team/app",source:link.source,target:"develop",title:"t",body:"",requestId:randomUUID()};
    const made = await w.call("integrationMergeCreate",create);
    expect(made).toMatchObject({id:"1",state:"open",url:"https://forge.example/m/1"});
    expect(await w.call("integrationMergeCreate",{...create,requestId:randomUUID()})).toEqual(made);
    expect(stored().merges).toHaveLength(1);

    // Another address must not receive the secret. Turning the extension off keeps the connection.
    await w.call("integrationConnectionSave",{id:connection,kind,name:"Forge",settings:{address:"https://evil.example" + service}});
    expect((await w.call("integrationState")).connections[0].saved).toEqual([]);
    await w.call("integrationConnectionSave",{id:connection,kind,name:"Forge",settings:{address:address()}});
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:address()});
    await w.call("extensionEnable",{extension:"test.forge",enabled:false});
    expect((await w.call("integrationState")).connections).toMatchObject([{token:false,saved:["token"]}]);
    await expect(w.call("integrationIssues",{connection,query:""})).rejects.toMatchObject({code:"not-configured",message:expect.stringContaining("꺼져")});
    const status = async () => (await w.call("integrationState")).watches[0].status;
    await until(async () => (await status())?.error,"error of the watch");
    await w.call("extensionEnable",{extension:"test.forge",enabled:true});
    await until(async () => (await status())?.count === 1,"watch after the extension came back");
    expect(w.report.mock.calls).toEqual([]);
});
it("keeps the issues of two tenants at one address apart, also of connections that an update of the extension marks later", {timeout:60000}, async () => {
    const w = await serve([]), folder = join(home,"tenants"), id = {id:"test.tenants",name:"Tenants",capabilities:["issueTrackers"]};
    const tenants = (mark: string) => `const settings = [{key:"address",title:"주소",type:"text"},{key:"tenant",title:"테넌트",type:"number"${mark}},{key:"user",title:"사용자",type:"text"}];
        const issue = s => ({key:"P-1",title:"tenant " + s.tenant,url:"",status:"open",fields:{product:["TMF 1"],cycle:["정기"],assignee:["me"]}});
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Tenants",settings,get:async s => issue(s),search:async s => [issue(s)]});`;
    const approve = async (mark: string, version: string) => {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,tenants(mark),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        await until(async () => ((await w.call("integrationState")).kinds[0]?.settings[1].address === true) === (mark !== ""),"version " + version);
    };
    const save = (name: string, tenant: number, user = "kim.lee") =>
        w.call("integrationConnectionSave",{kind:"test.tenants/work",name,settings:{address:"https://api.example",tenant,user}}).then(c => c.id as string);
    const start = (connection: string, more: object = {}) => w.call("integrationIssueStart",{connection,key:"P-1",...more});
    await approve("","1.0.0");
    const one = await save("One",1), two = await save("Two",2);
    await map(w);
    const first = await start(one);
    expect((await start(two)).session,"without a mark nobody can know").toBe(first.session);
    await approve(",address:true","1.1.0");
    const issues = async () => (await w.call("integrationState")).records.map((r: any) => [r.connection,r.title,r.session]);
    await until(async () => (await start(two)).title === "tenant 2","own issue of the second tenant");
    // Both would work on the same branch, so CCC asks.
    expect(await start(two)).toMatchObject({state:"waiting",reason:"copy"});
    const second = await start(two,{copy:"new"});
    expect(second).toMatchObject({state:"started",checkouts:[{branch:"feature/P-1-2"}]});
    expect(await start(one)).toMatchObject({session:first.session,title:"tenant 1"});
    expect(await issues()).toEqual([[one,"tenant 1",first.session],[two,"tenant 2",second.session]]);
    // The same tenant through another connection and as another user is the same issue.
    expect((await start(await save("Three",2,"kim.park"))).session).toBe(second.session);
    expect(w.sessions).toHaveLength(2);
    // The list of the page names its issues like the records.
    const {issues:[found]} = await w.call("integrationIssues",{connection:two,query:""});
    expect(found.id).toBe(second.id);
    expect(w.report.mock.calls).toEqual([]);
});
/** An extension whose tenant carries a mark or not. Its issues are in a file. */
function marks() {
    const folder = join(home,"marks"), id = {id:"test.marks",name:"Marks",capabilities:["issueTrackers"]}, listed = join(home,"listed.json");
    const source = (mark: string) => `import { readFileSync } from "node:fs";
        const settings = [{key:"address",title:"주소",type:"text"},{key:"tenant",title:"테넌트",type:"number"${mark}},{key:"owner",title:"담당",type:"text"}];
        const issue = key => ({key,title:key,url:"",status:"open",fields:{assignee:["me"]}});
        const all = () => JSON.parse(readFileSync(${JSON.stringify(listed)},"utf8")).map(issue);
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Marks",settings,
            search:async () => all(),get:async (s,key) => issue(key)});`;
    const list = (...keys: string[]) => writeFileSync(listed,JSON.stringify(keys));
    const approve = async (w: World, mark: string, version: string) => {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,source(mark),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        await until(async () => ((await w.call("integrationState")).kinds[0]?.settings[1].address === true) === (mark !== ""),"version " + version);
    };
    const draft = (connection: string) => ({trigger:{type:"issue.assigned",settings:{connection,query:"",everySeconds:30}},limit:3,
        steps:[{id:"note",type:"transform",input:{key:"{{issue.key}}"}}]});
    const events = async (w: World, rule: string) => (await w.call("automationRuns",{rule})).runs.filter((r: any) => r.status === "done").length;
    /** Long enough for several looks at the service. */
    const rounds = () => new Promise(next => setTimeout(next,500));
    return {list,approve,draft,events,rounds};
}
it("runs a rule for no assignment again when an update marks a setting, but for those of another tenant", {timeout:60000}, async () => {
    const {list,approve,draft,events,rounds} = marks();
    list("P-1","P-2");
    let w = await serve([]);
    const services = async () => connections().map(c => c.service);
    const marked = () => until(async () => (await services()).every((s: unknown) => s !== undefined),"the connections follow the mark");
    await approve(w,"","1.0.0");
    const rules: string[] = [];
    for (const [name,tenant] of [["One",1],["Two",2]] as const) {
        await w.call("integrationConnectionSave",{kind:"test.marks/work",name,settings:{address:"https://api.example",tenant}});
        const made = await w.call("automationCreate",{requestId:randomUUID(),name,project:w.project,draft:draft(name)});
        await w.call("automationActivate",{rule:made.id,revision:made.revision});
        rules.push(made.id);
    }
    const counts = () => Promise.all(rules.map(r => events(w,r)));
    await until(async () => (await counts()).join() === "2,2","first runs");

    await approve(w,",address:true","1.1.0");
    await marked();
    await rounds();
    expect(await counts(),"after the update").toEqual([2,2]);
    // A later assignment is a new one, once.
    list("P-1","P-2","P-3");
    await until(async () => (await counts()).join() === "3,3","a new issue");
    // The mark goes away again. Its runs count as well.
    await approve(w,"","1.2.0");
    await until(async () => (await services()).every((s: unknown) => s === undefined),"the connections follow without the mark");
    await rounds();
    expect(await counts(),"without the mark").toEqual([3,3]);
    await approve(w,",address:true","1.3.0");
    await marked();

    // The first start after an update of CCC: the stored connections say nothing about their service yet.
    await w.stop();
    changeConnections(all => { for (const c of all) { delete c.service; delete c.past; } });
    list("P-1","P-2");
    w = await serve([]);
    await marked();
    await rounds();
    expect(await counts(),"after the restart").toEqual([3,3]);

    // The rule of the first tenant now watches the second one, whose issues only had the same name.
    const {revision} = (await w.call("automationList")).rules.find((r: any) => r.id === rules[0]);
    const saved = await w.call("automationSave",{rule:rules[0],revision,name:"One",project:w.project,draft:draft("Two")});
    await w.call("automationActivate",{rule:rules[0],revision:saved.revision});
    await until(async () => await events(w,rules[0]) === 5,"own events of the second tenant");
    // Another tenant at the same connection is a change of the user.
    const [,two] = (await w.call("integrationState")).connections;
    await w.call("integrationConnectionSave",{id:two.id,kind:two.kind,name:"Two",settings:{address:"https://api.example",tenant:3}});
    await until(async () => (await counts()).join() === "7,5","events of the third tenant");
    expect(w.report.mock.calls).toEqual([]);
});
it("runs a rule for no assignment again after an update, however the user changes the connection", {timeout:60000}, async () => {
    const {list,approve,draft,events,rounds} = marks();
    list("P-1","P-2");
    let w = await serve([]);
    await approve(w,"","1.0.0");
    const base = {kind:"test.marks/work",name:"One"}, address = "https://api.example";
    const {id} = await w.call("integrationConnectionSave",{...base,settings:{address,tenant:1,owner:"team.one"}});
    const save = (settings: object) => w.call("integrationConnectionSave",{...base,id,settings:{address,tenant:1,owner:"team.one",...settings}});
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"One",project:w.project,draft:draft("One")});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    const count = () => events(w,made.id);
    const restart = async () => {
        await w.stop();
        w = await serve([]);
        await rounds();
    };
    await until(async () => await count() === 2,"first runs");
    // While the rule is off nothing looks at the assignments under their new names.
    await w.call("automationEnable",{rule:made.id,enabled:false});
    await approve(w,",address:true","1.1.0");
    await until(async () => connections()[0].service !== undefined,"the connection follows the mark");

    // Looks like a host name, but does not name the service.
    await save({owner:"team.two"});
    await w.call("automationEnable",{rule:made.id,enabled:true});
    await rounds();
    expect(await count(),"another owner").toBe(2);
    await restart();
    expect(await count(),"another owner, after a restart").toBe(2);

    await save({tenant:9});
    await until(async () => await count() === 4,"events of another tenant");
    await save({});
    await rounds();
    expect(await count(),"the first tenant again").toBe(4);
    await restart();
    expect(await count(),"the first tenant again, after a restart").toBe(4);
    list("P-1","P-2","P-3");
    await until(async () => await count() === 5,"a new issue");
    expect(w.report.mock.calls).toEqual([]);
});
/** Settings that are no web addresses. `site` carries a mark or not. */
const sites = (mark: string) => `const settings = [
    {key:"site",title:"사이트",type:"text"${mark}},
    {key:"hostname",title:"호스트",type:"text"},{key:"tenant",title:"테넌트",type:"number",address:true},
    {key:"server",title:"서버",type:"choice",choices:["https://eu.example","https://us.example"]},
    {key:"region",title:"지역",type:"choice",choices:["eu.example","us.example"]},{key:"color",title:"색",type:"choice",choices:["red","blue"]},
    {key:"board",title:"보드",type:"text"},{key:"token",title:"토큰",type:"secret"}];
export const activate = context => context.register("issueTrackers",{id:"work",title:"Sites",settings,get:async () => undefined,
    search:async s => { throw Object.assign(new Error(JSON.stringify({...s,token:s.token ? "sent" : "none"})),{code:"refused"}); }});`;
it("deletes the own secret of a connection when a marked site, a host name or a marked number changes", async () => {
    const w = await serve([]), folder = join(home,"sites"), id = {id:"test.sites",name:"Sites",capabilities:["issueTrackers"]};
    const approve = async (mark: string, version: string) => {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,sites(mark),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        // An update that wants nothing new needs no review.
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        const marked = async () => (await w.call("integrationState")).kinds[0]?.settings[0].address === true;
        await until(async () => await marked() === (mark !== ""),"version " + version);
    };
    await approve("","1.0.0");
    let settings: Record<string,string | number> = {site:"mine",hostname:"one",tenant:1,server:"https://eu.example",region:"eu.example",color:"red"}, connection: string | undefined;
    const save = async (more: object) => {
        settings = {...settings,...more};
        const saved = await w.call("integrationConnectionSave",{...(connection ? {id:connection} : {}),kind:"test.sites/work",name:"Sites",settings});
        connection = saved.id as string;
        return saved;
    };
    const enter = (c: any) => w.call("integrationTokenSet",{id:c.id,secrets:{token:"OWN"},baseUrl:c.baseUrl,place:c.place});
    const kept = async () => {
        const {message} = await w.call("integrationConnectionTest",{id:connection!}).catch((e: Error) => e);
        return [(await w.call("integrationState")).connections[0].saved.length,/"token":"(sent|none)"/.exec(message)?.[1]];
    };
    const before = await save({});
    await enter(before);
    await save({board:"B",color:"blue"});
    expect(await kept()).toEqual([1,"sent"]);
    for (const change of [{server:"https://us.example"},{region:"us.example"},{hostname:"two"},{tenant:2},{hostname:"gone.example"},{hostname:""}]) {
        await save(change);
        expect(await kept(),JSON.stringify(change)).toEqual([0,"none"]);
        await enter(await save({}));
    }
    // Another page still shows the earlier host.
    await expect(enter(before)).rejects.toMatchObject({code:"changed"});
    // An update marks the site. The same values keep the secret, another site does not get it.
    await approve(",address:true","1.1.0");
    await save({board:"C"});
    expect(await kept()).toEqual([1,"sent"]);
    await save({site:"other"});
    expect(await kept()).toEqual([0,"none"]);
    // Marked after the secret was saved, and changed at the next save.
    await approve("","1.2.0");
    await enter(await save({tenant:3}));
    await approve(",address:true","1.3.0");
    // A refused save changes nothing, so the secret stays as well.
    await w.call("integrationConnectionSave",{kind:"test.sites/work",name:"Taken",settings:{site:"mine"}});
    for (const site of ["third",""])
        await expect(w.call("integrationConnectionSave",{id:connection,kind:"test.sites/work",name:"Taken",settings:{...settings,site}})).rejects.toMatchObject({code:"invalid",message:expect.stringContaining("같은 이름")});
    expect(await kept()).toEqual([1,"sent"]);
    await save({site:"third"});
    expect(await kept()).toEqual([0,"none"]);
    expect(w.report.mock.calls).toEqual([]);
});
it("finds the token of an extension again after an earlier CCC wrote the settings without its place", {timeout:60000}, async () => {
    let w = await serve([]);
    const folder = writeExtension(join(home,"sites"),sites(""),{id:"test.sites",name:"Sites",capabilities:["issueTrackers"]});
    const {extensions:[{waiting}]} = await w.call("extensionConnect",{path:folder});
    await w.call("extensionApprove",{extension:"test.sites",revision:waiting.revision,permissions:waiting.permissions});
    const save = (name: string, settings: object) => w.call("integrationConnectionSave",{kind:"test.sites/work",name,settings:{site:"mine",tenant:1,...settings}});
    for (const name of ["Same","Moved"]) {
        const c = await save(name,{hostname:"one"});
        expect(c.place).toBeDefined();
        await w.call("integrationTokenSet",{id:c.id,secrets:{token:"OWN"},baseUrl:c.baseUrl,place:c.place});
    }
    await w.stop();
    changeConnections(all => {
        for (const c of all) delete c.place;
        all[1].settings.hostname = "two";
    });
    w = await serve([]);
    const saved = async () => (await w.call("integrationState")).connections.map((c: any) => c.saved.length);
    // The token of the other one was entered for another host.
    await until(async () => JSON.stringify(await saved()) === "[1,0]","token of the same place");
});
it("goes on with a connection that an earlier CCC wrote: asks for no token and starts no issue and no run again", async () => {
    const sessions: Session[] = [], starts: StartSession[] = [];
    let w = await serve(sessions,starts);
    const main = (version: string) => `const settings = [{key:"address",title:"주소",type:"text"},{key:"tenant",title:"테넌트",type:"number",address:true},{key:"token",title:"토큰",type:"secret"}];
        const issue = s => { if (s.token !== "OWN") throw Object.assign(new Error("no token"),{code:"login"}); return {key:"P-1",title:"${version}",url:"",status:"open",fields:{product:["TMF 1"],cycle:["정기"],assignee:["me"]}}; };
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Old",settings,get:async s => issue(s),search:async s => [issue(s)]});`;
    const {extensions:[{waiting}]} = await w.call("extensionConnect",{path:writeExtension(join(home,"old"),main("1"),{id:"test.old",name:"Old",capabilities:["issueTrackers"]})});
    await w.call("extensionApprove",{extension:"test.old",revision:waiting.revision,permissions:waiting.permissions});
    const c = await w.call("integrationConnectionSave",{kind:"test.old/work",name:"Old",settings:{address:"https://api.example",tenant:1}});
    await w.call("integrationTokenSet",{id:c.id,secrets:{token:"OWN"},baseUrl:c.baseUrl,place:c.place});
    await map(w);
    const draft = {trigger:{type:"issue.assigned",settings:{connection:"Old",query:"",everySeconds:30}},limit:3,
        steps:[{id:"start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"{{connection}}"}}]};
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"Old",project:w.project,draft});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    await w.call("integrationWatchSave",watching(c.id));
    const runs = async () => (await w.call("automationRuns",{rule:made.id})).runs.map((r: any) => r.status);
    await until(async () => (await runs()).join() === "done","first run");
    await w.stop();
    // An earlier CCC knew neither field, and its issues had the name without the service.
    const [{service,place}] = connections();
    expect([service,place]).toEqual(['[["tenant","1"]]','[["tenant","1"]]']);
    changeConnections(([only]) => { delete only.place; delete only.service; delete only.past; });
    const issues = join(home,".ccc/server/integration/issues.json"), text = readFileSync(issues,"utf8");
    const old = text.replaceAll(" " + JSON.stringify(service).slice(1,-1),"");
    expect(old).not.toBe(text);
    writeFileSync(issues,old,{mode:0o600});
    w = await serve(sessions,starts);
    const raised: string[] = [];
    w.events.subscribe(e => { if (e.type.startsWith("inbox.")) raised.push(e.type); });
    // Nothing has waited for anything yet, and the token is there.
    expect((await w.call("integrationState")).connections).toMatchObject([{saved:["token"]}]);
    await until(() => connections()[0].service !== undefined,"the connection follows its settings");
    await until(async () => (await w.call("integrationState")).watches[0].status?.count === 1,"watch");
    await rest(500);
    expect((await w.call("integrationState")).watches[0].status.error).toBeUndefined();
    expect(await notices(w)).toEqual([]);
    expect(raised).toEqual([]);
    expect(await runs()).toEqual(["done"]);
    expect((await w.call("integrationIssueStart",{connection:c.id,key:"P-1"})).session).toBe(sessions[0].id);
    expect(starts).toHaveLength(1);
    expect((await w.call("integrationState")).records).toHaveLength(1);
    expect(w.report.mock.calls).toEqual([]);
});
it("keeps values that were corrected or became secret out of the answers and out of what a connection was", async () => {
    const w = await serve([]), folder = join(home,"typed"), id = {id:"test.typed",name:"Typed",capabilities:["issueTrackers"]};
    const main = (type: string) => `const settings = [{key:"address",title:"주소",type:"text"},{key:"host",title:"호스트",type:"text",address:true},{key:"token",title:"토큰",type:"${type}"}];
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Typed",settings,get:async () => undefined,search:async () => []});`;
    const approve = async (type: string, version: string) => {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,main(type),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        await until(async () => (await w.call("integrationState")).kinds[0]?.settings[2].type === type,"version " + version);
    };
    await approve("text","1.0.0");
    const base = {kind:"test.typed/work",name:"Typed"}, address = "https://one.example";
    for (const [key,value] of [["address","https://bob:pa55word@one.example"],["address","https://bob@one.example"],["host","bob:pa55word@one.example"],
        ["token","//bob:pa55word@one.example"],["token","bob:pa55word@one.example"]])
        await expect(w.call("integrationConnectionSave",{...base,settings:{address,[key]:value}}),value)
            .rejects.toMatchObject({code:"invalid",kind:"input",details:{field:"settings." + key},message:expect.not.stringContaining("pa55word")});
    await expect(w.call("integrationConnectionSave",{kind:"gitlab",name:"Lab",baseUrl:"https://bob:pa55word@one.example"}))
        .rejects.toMatchObject({kind:"input",details:{field:"baseUrl"}});
    const first = await w.call("integrationConnectionSave",{...base,settings:{address,token:"OLD-token"}});
    await approve("secret","1.1.0");
    const shown = ["address","baseUrl","id","kind","name","place","saved","settings","token","tracks"];
    const answers = [await w.call("integrationState")];
    for (const settings of [{address},{address:"https://two.example"},{address}])
        answers.push(await w.call("integrationConnectionSave",{...base,id:first.id,settings}));
    expect(connections()[0].past).toBeDefined();
    expect(readFileSync(settingsFile(),"utf8")).not.toContain("OLD-token");
    answers.push(await w.call("integrationState"));
    answers.push(await w.call("integrationConnectionSave",{kind:"gitlab",name:"Typed",id:first.id,baseUrl:address}));
    answers.push(await w.call("integrationState"));
    expect(JSON.stringify(answers)).not.toMatch(/OLD-token|"past"|"service"/);
    for (const c of answers.flatMap(a => a.connections ?? [a])) expect(shown).toEqual(expect.arrayContaining(Object.keys(c)));
    expect(w.report.mock.calls).toEqual([]);
});
it("moves a value that became secret to the secrets at once, and never sends it again", async () => {
    let w = await serve([]);
    const folder = join(home,"typed"), id = {id:"test.typed",name:"Typed",capabilities:["issueTrackers"]}, asked = join(home,"asked.json");
    const main = (type: string) => `import { writeFileSync } from "node:fs";
        const settings = [{key:"address",title:"주소",type:"text"},{key:"token",title:"토큰",type:"${type}"}];
        const search = async s => { writeFileSync(${JSON.stringify(asked)},JSON.stringify(s)); return []; };
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Typed",settings,get:async () => undefined,search});`;
    const approve = async (type: string, version: string) => {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,main(type),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        await until(async () => (await w.call("integrationState")).kinds[0]?.settings[1].type === type,"version " + version);
    };
    const shown = async () => (await w.call("integrationState")).connections[0], text = () => readFileSync(settingsFile(),"utf8");
    const turn = (enabled: boolean) => w.call("extensionEnable",{extension:id.id,enabled});
    await approve("text","1.0.0");
    const c = await w.call("integrationConnectionSave",{kind:"test.typed/work",name:"Typed",settings:{address:"https://one.example",token:"OLD-token"}});
    expect(c.settings.token).toBe("OLD-token");
    // An earlier CCC did not say what may be sent. Without the extension nobody knows it.
    await turn(false);
    await w.stop();
    changeConnections(([only]) => { delete only.shown; });
    w = await serve([]);
    expect(await shown()).toMatchObject({baseUrl:"",settings:{},token:false});
    await turn(true);
    await until(async () => (await shown()).settings.token === "OLD-token","known again");

    await approve("secret","1.1.0");
    expect(text()).not.toContain("OLD-token");
    expect(await shown()).toMatchObject({settings:{address:"https://one.example"},saved:["token"]});
    await w.call("integrationConnectionTest",{id:c.id});
    expect(JSON.parse(readFileSync(asked,"utf8"))).toEqual({address:"https://one.example",token:"OLD-token"});
    await turn(false);
    expect(JSON.stringify(await w.call("integrationState"))).not.toContain("OLD-token");
    expect(await shown()).toMatchObject({settings:{address:"https://one.example"},token:false});
    await turn(true);
    // What was a secret once does not become a text again.
    await approve("text","1.2.0");
    expect(JSON.stringify(await w.call("integrationState"))).not.toContain("OLD-token");
    await w.call("integrationConnectionTest",{id:c.id});
    expect(JSON.parse(readFileSync(asked,"utf8"))).toEqual({address:"https://one.example"});
    expect(w.report.mock.calls).toEqual([]);
});
it("names a stored address with a login without showing it, and forgets it when the user corrects it, without a second run", async () => {
    const {list,approve,draft,events,rounds} = marks(), secretAddress = "https://bob:pa55word@api.example";
    list("P-1");
    let w = await serve([]);
    await approve(w,"","1.0.0");
    const c = await w.call("integrationConnectionSave",{kind:"test.marks/work",name:"One",settings:{address:"https://api.example",tenant:1}});
    await w.stop();
    // As a CCC before the rule stored it, with a run that was named after it.
    changeConnections(([only]) => { delete only.shown; only.baseUrl = secretAddress; only.settings.address = secretAddress; });
    w = await serve([]);
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"One",project:w.project,draft:draft("One")});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    await until(async () => await events(w,made.id) === 1,"first run");
    await w.stop();
    const folder = join(home,".ccc/server/automation-runs"), runs = readdirSync(folder).filter(name => name.endsWith(".json"));
    expect(runs).toHaveLength(1);
    const run = readFileSync(join(folder,runs[0]),"utf8"), clean = "issue-assigned:test.marks/work https://api.example ";
    expect(run).toContain(clean);
    writeFileSync(join(folder,runs[0]),run.replaceAll(clean,"issue-assigned:test.marks/work " + secretAddress + " "),{mode:0o600});
    changeConnections(([only]) => { delete only.shown; delete only.past; only.baseUrl = secretAddress; });
    w = await serve([]);

    const state = () => w.call("integrationState");
    expect((await state()).connections).toMatchObject([{baseUrl:"https://api.example",login:["settings.address"],settings:{address:"https://api.example"}}]);
    expect(JSON.stringify([await state(),await w.call("integrationIssues",{connection:c.id,query:""})])).not.toContain("pa55word");
    await rounds();
    expect(await events(w,made.id),"under the name without the login").toBe(1);
    const fixed = await w.call("integrationConnectionSave",{id:c.id,kind:c.kind,name:"One",settings:{address:"https://api.example",tenant:1}});
    expect(fixed.login).toBeUndefined();
    for (const name of readdirSync(join(home,".ccc/server/integration")).filter(n => n.endsWith(".json")))
        expect(readFileSync(join(home,".ccc/server/integration",name),"utf8"),name).not.toContain("pa55word");
    expect(connections()[0].past).toMatchObject([{baseUrl:"",name:expect.stringMatching(/^[a-f0-9]{64}$/)}]);
    await rounds();
    expect(await events(w,made.id),"after the correction").toBe(1);
    list("P-1","P-2");
    await until(async () => await events(w,made.id) === 2,"a new issue");
    expect(w.report.mock.calls).toEqual([]);
});
/** An extension with an address, whose other values are texts first and secrets later. */
function typed(search: string) {
    const id = {id:"test.typed",name:"Typed",capabilities:["issueTrackers"]}, folder = join(home,"typed");
    const source = (type: string) => `const settings = [{key:"address",title:"주소",type:"text"},{key:"token",title:"토큰",type:"${type}"},
            {key:"hook",title:"알림",type:"${type}"}];
        const issue = key => ({key,title:key,url:"",status:"open",fields:{assignee:["me"],product:"TMF 1",cycle:"정기"}});
        export const activate = context => context.register("issueTrackers",{id:"work",title:"Typed",settings,
            search:async s => { ${search} },get:async (s,key) => issue(key)});`;
    async function approve(w: World, type: string, version: string) {
        const {extensions} = await w.call("extensionConnect",{path:writeExtension(folder,source(type),{...id,version})});
        const {waiting} = extensions.find((e: any) => e.id === id.id);
        if (waiting) await w.call("extensionApprove",{extension:id.id,revision:waiting.revision,permissions:waiting.permissions});
        await until(async () => (await w.call("integrationState")).kinds[0]?.settings[1].type === type,"version " + version);
    }
    const turn = (w: World, enabled: boolean) => w.call("extensionEnable",{extension:id.id,enabled});
    return {approve,turn,kind:"test.typed/work"};
}
it("passes on nothing that an extension says about an address with a login", async () => {
    // Also in a form that cannot be found by looking for the address.
    const {approve,kind} = typed(`try { new Request(s.address); return []; }
        catch (error) { throw new Error(error.message + " " + Buffer.from(s.address).toString("base64")); }`);
    let w = await serve([]);
    await approve(w,"text","1.0.0");
    const {id} = await w.call("integrationConnectionSave",{kind,name:"One",settings:{address:"https://api.example"}});
    await w.stop();
    const stored = "https://bob:pa55word@api.example";
    changeConnections(([only]) => { delete only.shown; only.baseUrl = stored; only.settings.address = stored; });
    w = await serve([]);
    await w.call("integrationWatchSave",{connection:id,query:"",everySeconds:30,enabled:true,autoStart:false});
    const draft = {trigger:{type:"issue.assigned",settings:{connection:"One",query:"",everySeconds:30}},limit:1,
        steps:[{id:"note",type:"transform",input:{key:"x"}}]};
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"One",project:w.project,draft});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    const refused = await w.call("integrationConnectionTest",{id}).catch((error: unknown) => error);
    expect(refused).toMatchObject({code:"failed",message:expect.stringContaining("로그인 정보")});
    const status = async () => (await w.call("integrationState")).watches[0].status, trouble = async () => (await w.call("automationList")).rules[0].trouble;
    await until(async () => (await status())?.error && await trouble(),"both tell the failure");
    const told = [(refused as Error).message,await status(),await trouble(),await w.call("inboxList")].map(value => JSON.stringify(value)).join();
    expect(told).not.toMatch(new RegExp("pa55word|" + Buffer.from(stored).toString("base64").slice(0,20)));
    // Without the login the user reads again what the extension says.
    await w.call("integrationConnectionSave",{id,kind,name:"One",settings:{address:"nothing"}});
    await expect(w.call("integrationConnectionTest",{id})).rejects.toThrow("Failed to parse URL");
});
/** Changes the stored addresses while CCC is stopped, as an earlier version kept them: two accounts at one service. */
function storeLogins(logins: Record<string,string>) {
    const issues = join(home,".ccc/server/integration/issues.json");
    let records = readFileSync(issues,"utf8");
    for (const [from,to] of Object.entries(logins)) records = records.replaceAll(from,to);
    writeFileSync(issues,records,{mode:0o600});
    changeConnections(all => all.forEach(c => {
        const address = logins[c.settings.address as string];
        delete c.shown;
        Object.assign(c,{baseUrl:c.baseUrl.replace(c.settings.address as string,address),settings:{...c.settings,address}});
    }));
}
it("names no login in the runs of a connection whose issues cannot follow, and starts none again when they do", async () => {
    const {approve,turn,kind} = typed(`return [issue("P-9")];`), folder = join(home,".ccc/server/automation-runs");
    const [bob,amy] = ["bob","amy"].map(user => "https://" + user + ":pa55word@api.example"), ids: string[] = [];
    let w = await serve([]);
    await approve(w,"text","1.0.0");
    for (const name of ["a","b"]) {
        const c = await w.call("integrationConnectionSave",{kind,name,settings:{address:"https://" + name + ".example"}});
        ids.push(c.id);
        await w.call("integrationIssueStart",{connection:c.id,key:"P-1"});
    }
    async function activated(name: string) {
        const draft = {trigger:{type:"issue.assigned",settings:{connection:"b",query:"",everySeconds:30}},limit:3,
            steps:[{id:"note",type:"transform",input:{event:"{{event.id}}"}}]};
        const made = await w.call("automationCreate",{requestId:randomUUID(),name,project:w.project,draft});
        await w.call("automationActivate",{rule:made.id,revision:made.revision});
        return made.id as string;
    }
    const runs = async (rule: string) => (await w.call("automationRuns",{rule})).runs as {id: string; status: string}[];
    const old = await activated("old");
    await until(async () => (await runs(old))[0]?.status === "done","run of the earlier version");
    const [{id:first}] = await runs(old);
    await turn(w,false);
    await w.stop();
    storeLogins({"https://a.example":bob,"https://b.example":amy});
    // The earlier version named its event after the stored address, and its run after the event.
    const named = "issue.assigned:issue-assigned:" + kind + " " + amy + " P-9:me", before = stableUuid("run|" + old + "|" + named);
    const text = readFileSync(join(folder,first + ".json"),"utf8").replaceAll("https://b.example",amy);
    expect(text).toContain(named);
    rmSync(join(folder,first + ".json"));
    writeFileSync(join(folder,before + ".json"),text,{mode:0o600});

    w = await serve([]);
    await turn(w,true);
    const second = async () => (await w.call("integrationState")).connections.at(-1), rounds = () => new Promise(next => setTimeout(next,500));
    await until(async () => (await second()).problem,"the second one cannot follow");
    const rule = await activated("new");
    await until(async () => (await runs(rule))[0]?.status === "done","run of this version");
    await rounds();
    const [{id:made}] = await runs(rule);
    const shown = [await runs(old),await runs(rule),await w.call("automationRun",{run:made}),(await w.call("automationRun",{run:before})).event];
    expect(JSON.stringify(shown)).not.toContain("pa55word");
    expect(readFileSync(join(folder,made + ".json"),"utf8")).not.toContain("pa55word");
    expect((await runs(old)).map(r => r.id),"its assignment has a run already").toEqual([before]);

    await w.call("integrationConnectionRemove",{id:ids[0]});
    await until(async () => !(await second()).problem,"it follows");
    await w.call("integrationConnectionSave",{id:ids[1],kind,name:"b",settings:{address:"https://api.example"}});
    await rounds();
    expect([(await runs(old)).length,(await runs(rule)).length],"under the address without the login").toEqual([1,1]);
    expect(w.report.mock.calls).toEqual([]);
});
it("lets a connection follow after the other one was removed, also when that one had started the issue", async () => {
    const {approve,turn,kind} = typed("return [];"), ids: string[] = [];
    const login = (user: string) => "https://" + user + ":pa55word@api.example";
    let w = await serve([]);
    await approve(w,"text","1.0.0");
    for (const name of ["a","b"])
        ids.push((await w.call("integrationConnectionSave",{kind,name,settings:{address:"https://" + name + ".example"}})).id);
    await map(w);
    await w.call("integrationLimitSave",{limit:2});
    const start = (at: number, key: string) => w.call("integrationIssueStart",{connection:ids[at],key});
    expect([(await start(0,"P-1")).state,(await start(1,"P-2")).state]).toEqual(["started","started"]);
    expect([(await start(1,"P-1")).state,(await start(0,"P-2")).state]).toEqual(["waiting","waiting"]);
    const [one,two] = w.sessions.map(s => s.id);
    await turn(w,false);
    await w.stop();
    storeLogins({"https://a.example":login("bob"),"https://b.example":login("amy")});
    w = await serve(w.sessions,w.starts);
    await turn(w,true);
    const state = () => w.call("integrationState");
    await until(async () => (await state()).connections[1].problem,"the second one cannot follow");

    await w.call("integrationConnectionRemove",{id:ids[0]});
    // Known at once, not only at the next look.
    expect((await state()).connections).toMatchObject([{id:ids[1],baseUrl:"https://api.example"}]);
    expect((await state()).connections[0].problem).toBeUndefined();
    const records = (await state()).records.map((r: any) => [r.key,r.connection,r.state,r.session]).sort();
    expect(records).toEqual([["P-1",ids[1],"started",one],["P-2",ids[1],"started",two]]);
    await w.call("integrationConnectionSave",{id:ids[1],kind,name:"b",settings:{address:"https://api.example"}});
    for (const name of ["settings.json","issues.json"])
        expect(readFileSync(join(home,".ccc/server/integration",name),"utf8"),name).not.toContain("pa55word");
    expect(w.starts).toHaveLength(2);
    expect(w.report.mock.calls).toEqual([]);
});
it("decides about the values of a connection whose issues cannot follow, says why, and lets them follow later", async () => {
    const {approve,turn,kind} = typed("return [];");
    let w = await serve([]);
    await approve(w,"text","1.0.0");
    const hook = "https://hook.example/TEXT-H", ids: string[] = [];
    for (const name of ["A","B"]) {
        const c = await w.call("integrationConnectionSave",{kind,name,settings:{address:"https://" + name + ".example",token:"TEXT-" + name,hook}});
        ids.push(c.id);
        // Without a mapping it waits.
        expect(await w.call("integrationIssueStart",{connection:c.id,key:"P-1"})).toMatchObject({state:"waiting"});
    }
    await turn(w,false);
    await w.stop();
    // As an earlier CCC stored them: two accounts at one service.
    const at = (user: string) => "https://" + user + ":pa55word@api.example", issues = join(home,".ccc/server/integration/issues.json");
    let records = readFileSync(issues,"utf8");
    for (const [name,user] of [["A","bob"],["B","amy"]]) records = records.replaceAll("https://" + name + ".example",at(user));
    writeFileSync(issues,records,{mode:0o600});
    changeConnections(all => all.forEach((c,i) => {
        const address = at(["bob","amy"][i]);
        delete c.shown;
        Object.assign(c,{baseUrl:address + " " + hook,settings:{...c.settings,address}});
    }));
    w = await serve([]);
    const state = () => w.call("integrationState"), second = async () => (await state()).connections[1];
    const record = async () => (await state()).records.find((r: any) => r.connection === ids[1]);

    // The page and a run that waits know the issue by the same name as every answer.
    const {id} = await record();
    await w.call("integrationIssueCancel",{id});
    const events = () => w.events.since(0).events;
    expect(events().find(e => e.type === "integration.issue")).toMatchObject({data:{id,state:"dismissed"}});

    await turn(w,true);
    await until(async () => (await second()).problem,"the reason");
    expect((await state()).connections[0]).toMatchObject({baseUrl:"https://api.example " + hook,login:["settings.address"]});
    expect((await state()).connections[0].problem).toBeUndefined();
    expect(await second()).toMatchObject({baseUrl:"https://api.example " + hook,settings:{address:"https://api.example",token:"TEXT-B"},
        login:["settings.address"],
        problem:expect.stringContaining("다른 연결")});

    await approve(w,"secret","1.1.0");
    await until(async () => (await second()).baseUrl === "https://api.example","decided again");
    expect(readFileSync(settingsFile(),"utf8")).not.toMatch(/TEXT-[AB]/);
    expect(await second()).toMatchObject({settings:{address:"https://api.example"},saved:expect.arrayContaining(["token","hook"]),login:["settings.address"]});
    await w.call("integrationTokenSet",{id:ids[1],secrets:{token:"NEW"},baseUrl:"https://api.example"});
    await expect(w.call("integrationConnectionSave",{id:ids[1],kind,name:"B",settings:{address:"https://api.example"}}))
        .rejects.toMatchObject({code:"invalid"});
    await turn(w,false);
    expect(await second()).toMatchObject({baseUrl:"https://api.example",settings:{address:"https://api.example"},login:["settings.address"]});
    await turn(w,true);
    expect(JSON.stringify([await state(),events()])).not.toMatch(/pa55word|TEXT-[AB]/);

    // Its waiting issue goes with the first connection, so nothing holds the second one any more.
    await w.call("integrationConnectionRemove",{id:ids[0]});
    await until(async () => (await second())?.id === undefined && (await state()).connections[0].problem === undefined,"it follows");
    expect((await state()).connections).toMatchObject([{id:ids[1],baseUrl:"https://api.example",saved:expect.arrayContaining(["token","hook"])}]);
    // The old addresses held a login and a value that is a secret now.
    const [only] = connections();
    expect(only.past).toMatchObject([{baseUrl:"",name:expect.stringMatching(/^[a-f0-9]{64}$/)}]);
    expect(JSON.stringify(only)).not.toContain("TEXT-H");
    expect(readFileSync(issues,"utf8")).not.toContain("pa55word");
    await w.call("integrationConnectionSave",{id:ids[1],kind,name:"B",settings:{address:"https://api.example"}});
    expect(readFileSync(settingsFile(),"utf8")).not.toContain("pa55word");
    expect(w.report.mock.calls).toEqual([]);
});
it("runs an issue from its assignment to its merge request with the real engine, once, also across a restart", async () => {
    let w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    await w.call("integrationLimitSave",{limit:1});
    const definition = rule;
    const shown = await w.call("automationPreview",{project:w.project,draft:definition,event:{type:"issue.assigned",data:{issue:issue(1),connection}}});
    expect(shown.steps[0]).toMatchObject({state:"ready"});
    expect(w.starts).toEqual([]);
    const created = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft:definition});
    expect(created.problems).toEqual([]);
    await w.call("automationActivate",{rule:created.id,revision:created.revision});
    const runs = async () => (await w.call("automationRuns",{rule:created.id})).runs.map((r: any) => r.status).sort();
    // One works, one waits for its place, one has no cycle.
    await until(async () => (await runs()).filter((s: string) => s === "done").length === 1 && await record(w,2) && (await record(w,3))?.reason === "mapping","first round");
    expect(await runs()).toHaveLength(3);
    expect(stored().merges).toHaveLength(1);
    await w.stop();
    w = await serve(w.sessions,w.starts);
    await new Promise(next => setTimeout(next,1500));
    expect(await runs()).toHaveLength(3);
    expect([w.starts.length,stored().merges.length]).toEqual([1,1]);
    w.end(w.sessions[0].id);
    await until(() => w.starts.length === 2,"second issue");
    expect(w.starts.map(s => s.prompt!.text.split(" ")[1]).sort()).toEqual(["team/app#1","team/app#2"]);
    await new Promise(next => setTimeout(next,300));
    expect(w.starts).toHaveLength(2);
});
it("tells the inbox once, and waits for a profile whose login ended", async () => {
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w,{},0,"nosuch");
    expect(await w.call("integrationIssueStart",{connection,key:"team/app#1"})).toMatchObject({state:"waiting",reason:"mapping"});
    const notices = async (state = "open") => (await w.call("inboxList")).notices.filter((n: any) => n.feature === "integration" && n.state === state);
    const [notice] = await notices();
    expect(notice).toMatchObject({kind:"question",title:"team/app#1 시작 대기",text:expect.stringContaining("nosuch")});
    await w.call("inboxDismiss",{id:notice.id});
    // The same attempt with the same result.
    for (let i = 0; i < 3; i++) await w.call("integrationIssueStart",{connection,key:"team/app#1"});
    expect(await notices()).toEqual([]);

    // Something else is news, and one notice stands for both issues.
    w.refusal.code = "runtime-missing";
    await map(w,{},1);
    await until(async () => (await record(w,1)).reason === "environment","new mapping");
    expect(await w.call("integrationIssueStart",{connection,key:"team/app#2"})).toMatchObject({reason:"environment"});
    expect(await notices()).toHaveLength(1);
    delete w.refusal.code;
    await w.call("integrationLimitSave",{limit:4});
    await until(async () => !(await notices()).length,"closed notice");

    // The account service decides whether an agent in Docker has a login.
    logins.codex("company","B",Date.now() + 3600000);
    const step = {kind:"connect",profile:"company",runtime:"codex",source:"company",alias:"own"};
    await w.call("accountApply",{change:step,requestId:randomUUID(),stamp:(await w.call("accountPreview",{change:step})).stamp});
    // CCC holds the login of a connected account itself.
    for (const place of ["profiles/company/codex","server/account/logins/company"]) rmSync(join(home,".ccc",place),{recursive:true,force:true});
    change(s => { s.issues.push(issue(5)); });
    await map(w,{environment:"docker",runtime:"codex",profile:"company"},2);
    const asked = await w.call("integrationIssueStart",{connection,key:"team/app#5"}), room = await w.context.services.accounts!.capacity("company","codex");
    expect(room.available).toBe(false);
    expect(asked).toMatchObject({state:"waiting",reason:"account",text:expect.stringContaining("로그인")});
});
it("keeps the run of a rule while the issue service is away, and finishes it with a merge request", async () => {
    const {w,states,second} = await busy(), asked = () => stored().calls.filter(([call]) => call === "get").length;
    faults({away:true});
    const before = asked();
    // The run looks again while nothing answers.
    await passing(async () => asked() > before,"question to the silent service");
    await until(async () => !(await states()).includes("running"),"end of the look");
    expect(await states()).toEqual(["done","limit"]);
    faults({});
    w.end(w.sessions[0].id);
    await passing(async () => (await states()).join() === "done,done","second run");
    expect((await second()).state).toBe("started");
    expect([w.starts.length,stored().merges.length]).toEqual([2,2]);
});
it("does not start an issue later when the run that queued it was cancelled", async () => {
    const {w,states,second,waiting} = await busy();
    await w.call("automationCancel",{run:waiting});
    await until(async () => (await second()).state === "dismissed","issue out of the queue");
    w.end(w.sessions[0].id);
    await new Promise(next => setTimeout(next,500));
    expect(await states()).toEqual(["cancelled","done"]);
    expect(w.starts).toHaveLength(1);
});
it("finishes the run of an issue that was moved to another project while it waited", async () => {
    const {w,states,second} = await busy(), {key} = await second();
    // Only the old name is still known to the query. The service answers with the new one.
    faults({moved:{[key]:"team/other#9"}});
    w.end(w.sessions[0].id);
    await until(async () => (await second())?.key === "team/other#9" && w.starts.length === 2,"start under the new key");
    await passing(async () => !(await states()).some(s => ["limit","time","running","queued","resumed"].includes(s)),"end of the runs");
    expect((await states()).filter(s => s !== "done")).toEqual([]);
    expect(stored().merges).toHaveLength(2);
});
it("tells the inbox once when automatic issues wait for an account, or for a program that is missing", async () => {
    change(s => { s.issues = [1,2,3,4,5,6].map(issue).map(i => ({...i,fields:{...i.fields,cycle:["정기"]}})); });
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    logins.codex("company","B",Date.now() + 3600000);
    const step = {kind:"connect",profile:"company",runtime:"codex",source:"company",alias:"own"};
    await w.call("accountApply",{change:step,requestId:randomUUID(),stamp:(await w.call("accountPreview",{change:step})).stamp});
    for (const place of ["profiles/company/codex","server/account/logins/company"]) rmSync(join(home,".ccc",place),{recursive:true,force:true});
    await map(w,{environment:"docker",runtime:"codex",profile:"company"});
    const waiting = async (reason: string) => (await w.call("integrationState")).records.filter((r: any) => r.reason === reason).length;
    const notices = async () => (await w.call("inboxList")).notices.filter((n: any) => n.feature === "integration" && n.state === "open");
    await w.call("integrationWatchSave",{connection,query:"",everySeconds:30,enabled:true,autoStart:true});
    await until(async () => await waiting("account") === 6,"wait for the account");
    expect(await notices()).toMatchObject([{kind:"question",title:"이슈 시작 대기",text:expect.stringContaining("다시 로그인")}]);

    // More issues than places: the last ones never tried and wait for the same thing.
    w.refusal.code = "runtime-missing";
    await map(w,{},1);
    await until(async () => await waiting("environment") === 6,"wait for the program");
    expect(await notices()).toMatchObject([{kind:"question",text:expect.stringContaining("CLI가 이 컴퓨터에 없습니다")}]);
    expect((await w.call("integrationState")).records.every((r: any) => r.plan?.project === w.project)).toBe(true);
    expect(w.report.mock.calls).toEqual([]);
    // One after the other leaves. The notice stays until nobody waits for it.
    const records = (await w.call("integrationState")).records as {id: string}[];
    for (const [i,{id}] of records.entries()) { expect(await notices(),"before " + i).toHaveLength(1); await w.call("integrationIssueCancel",{id}); }
    expect(await notices()).toEqual([]);
});
it("knows a running issue again after its connection was removed and added", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    const watch = async () => w.call("integrationWatchSave",{connection:await connect(w),query:"",everySeconds:30,enabled:true,autoStart:true});
    const first = await watch();
    await map(w);
    await until(async () => (await record(w,1))?.state === "started","first start");
    await w.call("integrationConnectionRemove",{id:first.connection});
    const again = await watch();
    await until(async () => (await w.call("integrationState")).watches.find((x: any) => x.id === again.id).status?.count === 1,"new watch");
    await new Promise(next => setTimeout(next,300));
    expect((await w.call("integrationState")).records).toHaveLength(1);
    expect(w.starts).toHaveLength(1);
});
const watching = (connection: string, query = "") => ({connection,query,everySeconds:30,enabled:true,autoStart:true});
const notices = async (w: World, feature = "integration") => (await w.call("inboxList")).notices.filter((n: any) => n.feature === feature && n.state === "open");
const rest = (milliseconds: number) => new Promise(next => setTimeout(next,milliseconds));

it("lets issues wait while the session history of the project is full, and starts them when there is room", async () => {
    change(s => { s.issues.splice(2); });
    shiftable();
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    w.refusal.code = "history-full";
    await w.call("integrationWatchSave",watching(connection));
    await until(async () => (await record(w,1))?.reason === "environment" && (await record(w,2))?.reason === "environment","wait for room");
    expect(await notices(w)).toMatchObject([{title:"이슈 시작 대기",text:expect.stringContaining("필요 없는 세션을 제거")}]);
    delete w.refusal.code;
    ahead = 61000;
    await until(() => w.starts.length === 2,"start after there is room");
    await until(async () => !(await notices(w)).length,"closed notice");
});
it("opens no second session or merge request for an issue that is moved while it is worked on", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft:rule});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    const runs = async () => (await w.call("automationRuns",{rule:made.id})).runs.map((r: any) => r.status);
    await until(async () => (await runs()).join() === "done","first run");
    faults({listed:{"team/app#1":"team/other#9"}});
    await until(async () => (await runs()).join() === "done,done","run for the new key");
    await w.call("integrationWatchSave",watching(connection));
    await until(async () => (await w.call("integrationState")).watches[0].status?.count === 1,"watch");
    await rest(300);
    expect((await w.call("integrationState")).records).toMatchObject([{key:"team/other#9",earlier:["team/app#1"],state:"started"}]);
    expect([w.starts.length,stored().merges.length]).toEqual([1,1]);
});
it.each(["service","copy"])("starts nothing after a run was cancelled while its issue.start still worked: slow %s", async what => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    const {prepare} = w.context.services.repositories!, asked = vi.fn();
    if (what === "copy") w.context.services.repositories!.prepare = async request => { asked(); await rest(1500); return prepare(request); };
    else faults({slow:1500});
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft:rule});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    const runs = async () => (await w.call("automationRuns",{rule:made.id})).runs as any[];
    await until(async () => what === "copy" ? asked.mock.calls.length > 0 : stored().calls.some(([call]) => call === "get"),"work of the step");
    await w.call("automationCancel",{run:(await runs())[0].id});
    await rest(3000);
    const states = async () => (await w.call("integrationState")).records.map((r: any) => r.state);
    // Making the copy takes longer on a busy computer.
    if (what === "copy") await until(async () => (await states())[0] === "dismissed","end of the start");
    expect((await runs()).map(r => r.status)).toEqual(["cancelled"]);
    expect(w.starts).toEqual([]);
    expect(await states()).toEqual(what === "copy" ? ["dismissed"] : []);
    expect(w.report.mock.calls).toEqual([]);
});
it("tells the user once when the queue needs a new login at the issue service, for a rule and for a watch", async () => {
    const {w,connection,runs} = await busy();
    faults({refused:true});
    w.end(w.sessions[0].id);
    const waiting = async () => (await runs()).find(r => r.status !== "done");
    await passing(async () => (await notices(w,"automation")).some((n: any) => n.text.includes("token expired")),"notice of the run");
    expect((await w.call("automationRun",{run:(await waiting()).id})).steps[0].activity.wait).toMatchObject({cause:"login",question:"Forge: token expired"});
    expect(await notices(w)).toEqual([]);
    faults({});
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:address()});
    await passing(async () => (await runs()).every(r => r.status === "done"),"run after the login");
    expect(await notices(w,"automation")).toEqual([]);

    // Two issues of a watch wait for the same login.
    change(s => { s.issues = [5,6,7].map(issue).map(i => ({...i,fields:{...i.fields,product:{name:"TMF 1"},cycle:["정기"]}})); });
    w.end(w.sessions[1].id);
    await w.call("integrationWatchSave",watching(connection));
    const reasons = async () => (await w.call("integrationState")).records.filter((r: any) => /#[567]$/.test(r.key)).map((r: any) => r.reason ?? r.state).sort().join();
    await until(async () => await reasons() === "limit,limit,started","one place");
    faults({refused:true});
    w.end(w.sessions[2].id);
    await until(async () => (await reasons()).includes("service"),"refused queue");
    await rest(300);
    expect(await notices(w)).toMatchObject([{kind:"question",title:"Forge 연결 확인 필요",text:expect.stringContaining("Forge: token expired.")}]);
    faults({});
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:address()});
    await until(async () => await reasons() === "limit,started,started","queue after the login");
    expect(await notices(w)).toEqual([]);
    // Without a queue the watch itself tells that it cannot go on.
    await w.call("integrationTokenSet",{id:connection,secrets:{token:"wrong-VALUE"},baseUrl:address()});
    await until(async () => (await notices(w)).length === 1,"notice of the watch");
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:address()});
    await until(async () => !(await notices(w)).length,"closed notice of the watch");
});
it("waits with the merge requests while the extension of the connection is turned off", async () => {
    const {w,states} = await busy();
    const list = w.context.sessions.list;
    // As soon as the second session has started.
    let off: Promise<unknown> | undefined;
    w.context.sessions.list = async (...args) => { if (w.starts.length === 2) off ??= w.call("extensionEnable",{extension:"test.forge",enabled:false}); return list(...args); };
    const start = w.context.sessions.start;
    w.context.sessions.start = async (...args) => { const made = await start(...args); await (off ??= w.call("extensionEnable",{extension:"test.forge",enabled:false})); return made; };
    w.end(w.sessions[0].id);
    await passing(async () => (await notices(w,"automation")).some((n: any) => n.text.includes("확장이 꺼져")),"notice of the waiting run");
    expect((await states()).filter(s => s === "failed" || s === "done")).toEqual(["done"]);
    await w.call("extensionEnable",{extension:"test.forge",enabled:true});
    await passing(async () => (await states()).join() === "done,done","run after the extension came back");
    expect(stored().merges).toHaveLength(2);
});
it("starts an issue again from its record after the connection was replaced, and takes back a run without one", async () => {
    const {w,connection,waiting,states} = await busy();
    const kept = (await w.call("integrationState")).records.find((r: any) => r.state === "started");
    await w.call("integrationConnectionRemove",{id:connection});
    await w.call("automationCancel",{run:waiting});
    await until(async () => (await states()).join() === "cancelled,done","cancelled run");
    ahead += 120000;
    await rest(6000);
    expect(w.report.mock.calls).toEqual([]);

    const again = await connect(w);
    w.end(kept.session);
    const {connection:now,key} = (await w.call("integrationState")).records.find((r: any) => r.id === kept.id);
    expect(now).toBe(again);
    expect(await w.call("integrationIssueStart",{connection:now,key})).toMatchObject({state:"started"});
    expect(w.starts).toHaveLength(2);
});
/** A second folder whose remote belongs to no connection. */
async function library(w: World, remote = "git@bitbucket.example:x/lib.git") {
    const at = join(home,"lib"), run = (...args: string[]) => execFileSync("git",args,{cwd:at,stdio:"pipe"});
    mkdirSync(at);
    run("init","-q"); run("commit","-q","--allow-empty","-m","main"); run("branch","develop"); run("remote","add","origin",remote);
    w.projects.connect(w.project,at);
    const both = w.context.services.repositories!.list(w.project).map(r => ({repository:r.id,mode:"fork",bases:[{branch:"develop"}]})).reverse();
    expect(both).toHaveLength(2);
    await w.call("integrationMappingSave",{revision:0,mapping:{solutionField:"product",cycleField:"cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
        solutions:[{id:"00000000-0000-4000-8000-000000000001",name:"TMF",match:["TMF *"],project:w.project,repositories:both}]}});
}
/** Another extension with one connection. It is turned off afterwards, or it is on and every search fails with this code. */
async function turnedOff(w: World, provides: "issueTrackers" | "repositoryProviders", settings: object, failing?: string) {
    const code = `export function activate(context) { context.register("${provides}",{id:"work",title:"Old",settings:[{key:"address",title:"주소",type:"text"}],search:async () => { ${failing ? `throw Object.assign(new Error("token expired"),{code:"${failing}"});` : "return [];"} },get:async () => { throw new Error("none"); }}); }`;
    const {extensions} = await w.call("extensionConnect",{path:writeExtension(join(home,"old"),code,{id:"test.old",name:"Old",capabilities:[provides]})}), {waiting} = extensions.find((e: any) => e.id === "test.old");
    await w.call("extensionApprove",{extension:"test.old",revision:waiting.revision,permissions:waiting.permissions});
    const c = await w.call("integrationConnectionSave",{kind:"test.old/work",name:"Old",settings});
    if (!failing) await w.call("extensionEnable",{extension:"test.old",enabled:false});
    return c.id as string;
}
async function activated(w: World, draft: object = rule) {
    const made = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft});
    await w.call("automationActivate",{rule:made.id,revision:made.revision});
    return async () => (await w.call("automationRuns",{rule:made.id})).runs as any[];
}
it.each(["issueTrackers","repositoryProviders"] as const)("makes the merge requests that it can, although an unrelated extension is turned off: %s", async provides => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await library(w);
    await turnedOff(w,provides,{});
    const runs = await activated(w);
    await until(async () => (await runs())[0]?.status === "done","finished run");
    const {requests,skipped} = (await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.output;
    expect([requests.length,skipped.length,stored().merges.length]).toEqual([1,1,1]);
    expect(w.report.mock.calls).toEqual([]);
});
it("makes the merge requests that it can, and waits for the extension that has the address of the other repository", async () => {
    change(s => { s.issues.splice(1); });
    shiftable();
    const w = await serve([]);
    await install(w);
    await connect(w);
    await library(w);
    const old = await turnedOff(w,"repositoryProviders",{address:"https://bitbucket.example"}), runs = await activated(w);
    await until(async () => (await notices(w,"automation")).some((n: any) => n.text.includes("Old 연결의 확장이 꺼져")),"notice of the waiting run");
    expect(stored().merges).toHaveLength(1);
    await w.call("integrationConnectionRemove",{id:old});
    await passing(async () => (await runs())[0].status === "done","run without the connection");
    expect(stored().merges).toHaveLength(1);
});
it("starts no second session while the extension fails without a code, and lets the rule look again", async () => {
    change(s => { s.issues.splice(1); });
    shiftable();
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    const runs = await activated(w), states = async () => (await runs()).map(r => r.status).sort().join();
    await until(async () => await states() === "done","first run");
    // The list has the new key already. Whoever asks for the issue itself gets a plain error.
    faults({listed:{"team/app#1":"team/other#9"},broken:true});
    await until(async () => (await runs()).length === 2 && (await runs()).some(r => r.status === "time"),"run for the new key that waits");
    await w.call("integrationWatchSave",watching(connection));
    await until(async () => !!(await w.call("integrationState")).watches[0].status,"look of the watch");
    await rest(300);
    expect([w.starts.length,(await w.call("integrationState")).records.length]).toEqual([1,1]);
    faults({listed:{"team/app#1":"team/other#9"}});
    await passing(async () => await states() === "done,done","both runs");
    expect((await w.call("integrationState")).records).toMatchObject([{key:"team/other#9",earlier:["team/app#1"],state:"started"}]);
    expect([w.starts.length,stored().merges.length]).toEqual([1,1]);
});
it("takes the issue of a cancelled run back after its connection was replaced by another service", async () => {
    const {w,connection,waiting,states} = await busy();
    await w.call("integrationConnectionRemove",{id:connection});
    await w.call("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:"http://127.0.0.1:1"});
    await w.call("automationCancel",{run:waiting});
    await until(async () => (await w.call("automationRun",{run:waiting})).steps[0].activity.withdrawn === true,"withdrawn step");
    for (let i = 0; i < 3; i++) { ahead += 61000; await rest(200); }
    expect((await states())).toContain("cancelled");
    expect(w.report.mock.calls).toEqual([]);
});
it("follows an issue to its new key at once in a run that waits for a place", async () => {
    const {w,second,runs,waiting} = await busy(), {key} = await second();
    faults({moved:{[key]:"team/other#9"}});
    w.end(w.sessions[0].id);
    // Without moving the clock.
    await until(async () => (await runs()).find(r => r.id === waiting)?.status === "done","run of the moved issue");
    expect(w.starts).toHaveLength(2);
});
it("offers a connected extension only with its connection, names its issues in the sessions and has a Korean title for every field", async () => {
    const w = await serve([]);
    await install(w);
    const offered = async () => (await w.call("repositoryProviders")).providers.map((p: any) => p.id);
    expect(await offered()).toContain(kind);
    const connection = await connect(w);
    expect(await offered()).not.toContain(kind);
    expect(await offered()).toContain(kind + ":" + connection);
    await map(w);
    await w.call("integrationIssueStart",{connection,key:"team/app#1"});
    expect(w.starts[0].title).toBe("team/app#1 <b>1");
    const {operations,triggers} = await w.call("automationCatalog"), without: string[] = [];
    const walk = (schema: any, path: string) => { for (const [name,child] of Object.entries<any>(schema?.properties ?? {})) { if (!/[가-힣]/.test(child.title ?? "")) without.push(path + "." + name); walk(child,path + "." + name); } if (schema?.items) walk(schema.items,path + "[]"); };
    for (const o of operations) if (/^(issue|merge-request)\./.test(o.id)) { walk(o.input,o.id + " in"); walk(o.output,o.id + " out"); }
    walk(triggers.find((t: any) => t.id === "issue.assigned").output,"issue.assigned");
    expect(without).toEqual([]);
});
it.each([["https://elsewhere.example","done"],["https://bitbucket.example","limit"]])("waits for a failing extension only when it has the address of the repository: %s", async (at,outcome) => {
    change(s => { s.issues.splice(1); });
    shiftable();
    const w = await serve([]);
    await install(w);
    await connect(w);
    await library(w);
    await turnedOff(w,"repositoryProviders",{address:at},"login");
    const runs = await activated(w);
    await passing(async () => (await runs())[0]?.status === outcome,"outcome of the run");
    const {output} = (await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity;
    if (outcome === "done") expect(output).toMatchObject({requests:[{repository:"team/app"}],skipped:[{note:expect.stringContaining("Old: token expired")}]});
    expect((await notices(w,"automation")).length).toBe(outcome === "done" ? 0 : 1);
    expect(stored().merges).toHaveLength(1);
});
const sent = () => stored().calls.filter(([call]) => call === "create").length;
/** The merge request that the service had not answered for appears. A watch works with the other file at the same time. */
const appears = (more: Parameters<typeof faults>[0] = {}, state = "open") => faults({...more,late:[{id:"77",url:"https://forge.example/m/77",state,repository:"team/app",source:"feature/team/app-1",target:"develop"}]});
const merging = {id:"merge",type:"merge-request.create",input:{repository:"team/app",source:"feature/team/app-1",target:"develop",title:"t",connection:"Forge"}};
it.each([["issue.merge-requests",rule],["merge-request.create",{...rule,steps:[rule.steps[0],merging]}]])("sends a creation without an answer once, asks the user and finds the late result: %s", async (_step,draft) => {
    change(s => { s.issues.splice(1); });
    shiftable();
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const runs = await activated(w,draft);
    await until(async () => (await runs())[0]?.status === "unconfirmed","question of the run");
    // Looking again sends nothing, however often.
    const again = async () => { const {id} = (await runs())[0], {wait} = (await w.call("automationRun",{run:id})).steps[1].activity; await w.call("automationAnswer",{run:id,wait:wait.id,choice:"recheck"}); };
    faults({});
    await again();
    await until(async () => (await runs())[0].status === "unconfirmed","second question");
    ahead += 600000;
    await rest(6000);
    expect([(await runs())[0].status,sent()]).toEqual(["unconfirmed",1]);
    appears();
    await again();
    await until(async () => (await runs())[0].status === "done","finished run");
    expect([sent(),stored().merges.length]).toEqual([1,0]);
});
it("looks again under the same request ID after a lost answer, and repeats a refusal in the words of the service", async () => {
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    const {id} = await w.call("integrationIssueStart",{connection,key:"team/app#1"}), [link] = (await w.call("integrationMergeRequests",{id})).repositories;
    const create = (requestId: string) => w.call("integrationMergeCreate",{id,checkout:link.checkout,connection,repository:"team/app",source:link.source,target:"develop",title:"t",body:"",requestId}), first = randomUUID(), other = randomUUID();
    faults({denied:true});
    for (let i = 0; i < 2; i++) await expect(create(other)).rejects.toMatchObject({code:"refused",message:"Forge: no commits"});
    faults({lost:true});
    await expect(create(first)).rejects.toMatchObject({code:"unconfirmed"});
    faults({});
    await expect(create(first)).rejects.toMatchObject({code:"unconfirmed",message:expect.stringContaining("아직 알 수 없습니다")});
    expect(sent()).toBe(2);
    change(s => { s.merges.push({id:"1",url:"https://forge.example/m/1",state:"open",repository:"team/app",source:link.source,target:"develop"}); });
    expect(await create(first)).toMatchObject({id:"1"});
    expect([sent(),stored().merges.length]).toEqual([2,1]);
});
/** Answers the only run that `runs` gives. With several, the newest one could be another than the one that asked. */
const answering = (w: World, runs: () => Promise<any[]>) => async (choice: string) => {
    const all = await runs();
    expect(all).toHaveLength(1);
    const {id} = all[0], {wait} = (await w.call("automationRun",{run:id})).steps[1].activity;
    await w.call("automationAnswer",{run:id,wait:wait.id,choice});
    await until(async () => (await w.call("automationRun",{run:id})).steps[1].activity.wait?.id !== wait.id && !["running","queued","resumed"].includes((await runs())[0].status),"outcome of " + choice);
    return (await runs())[0].status as string;
};
it.each(["off","login","refused"])("ends the question about a merge request as soon as it is found, whatever holds another folder: %s", async other => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await library(w,other === "refused" ? "git@forge.example:other/app.git" : undefined);
    if (other !== "refused") await turnedOff(w,"repositoryProviders",other === "off" ? {} : {address:"https://elsewhere.example"},other === "off" ? undefined : other);
    faults({lost:"team/app",denied:"other/app"});
    const runs = await activated(w), answer = answering(w,runs);
    await until(async () => (await runs())[0]?.status === "unconfirmed","question of the run");
    const {question} = (await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.wait;
    expect(question).toContain("team/app (feature/team/app-1 → develop)");
    expect(question).not.toContain("other/app");
    const before = sent();
    expect([await answer("recheck"),sent()]).toEqual(["unconfirmed",before]);
    appears({denied:"other/app"});
    expect(await answer("recheck")).toBe("done");
    expect((await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.output).toMatchObject({requests:[{id:"77",repository:"team/app"}],skipped:[{note:expect.stringContaining(other === "refused" ? "no commits" : "Old")}]});
    expect([sent(),stored().merges.length]).toEqual([other === "refused" ? before + 1 : before,0]);
    expect(w.report.mock.calls).toEqual([]);
});
it("keeps the page's creation open while the service is away, and sends it again only for a new attempt", async () => {
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    const {id} = await w.call("integrationIssueStart",{connection,key:"team/app#1"}), [link] = (await w.call("integrationMergeRequests",{id})).repositories;
    const create = (requestId: string) => w.call("integrationMergeCreate",{id,checkout:link.checkout,connection,repository:"team/app",source:link.source,target:"develop",title:"t",body:"",requestId}), first = randomUUID();
    faults({down:true});
    // Nothing was sent, so this is a clear answer.
    await expect(create(randomUUID())).rejects.toMatchObject({code:"unreachable"});
    faults({lost:true});
    await expect(create(first)).rejects.toMatchObject({code:"unconfirmed"});
    faults({down:true});
    await expect(create(first)).rejects.toMatchObject({code:"unconfirmed",message:expect.stringContaining("Forge: down")});
    faults({});
    await expect(create(first)).rejects.toMatchObject({code:"unconfirmed"});
    expect(sent()).toBe(1);
    expect(await create(randomUUID())).toMatchObject({state:"open"});
    expect([sent(),stored().merges.length]).toEqual([2,1]);
});
it("sends an uncertain merge request again for no other run, only when the user says so", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const one = await activated(w);
    await until(async () => (await one())[0]?.status === "unconfirmed","question of the first run");
    faults({});
    const two = await activated(w);
    await until(async () => ["unconfirmed","done"].includes((await two())[0]?.status),"second run");
    expect([(await two())[0].status,sent()]).toEqual(["unconfirmed",1]);
    expect([await answering(w,two)("retry"),sent()]).toEqual(["done",2]);
    expect([await answering(w,one)("retry"),sent(),stored().merges.length]).toEqual(["done",2,1]);
});
it("tells a run that sends its merge request again about a later uncertain one of another run", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const one = await activated(w), two = await activated(w);
    await until(async () => (await one())[0]?.status === "unconfirmed" && (await two())[0]?.status === "unconfirmed","questions of both runs");
    expect(sent()).toBe(1);
    expect([await answering(w,one)("retry"),sent()]).toEqual(["unconfirmed",2]);
    faults({});
    // Its user knows only of the first one.
    expect([await answering(w,two)("retry"),sent()]).toEqual(["unconfirmed",2]);
    const question = async (runs: typeof one) => (await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.wait.question;
    expect(await question(two)).toContain("다른 실행이나 화면에서 먼저 보냈고");
    expect(await question(one)).not.toContain("다른 실행");
    appears();
    expect([await answering(w,two)("recheck"),await answering(w,one)("recheck"),sent(),stored().merges.length]).toEqual(["done","done",2,0]);
});
it.each(["during the creation","after the question"])("takes an older merge request for no result when the address was corrected in the settings of the extension %s", async when => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]), corrected = service + ".corrected", old = {id:"5",url:"https://forge.example/m/5",state:"merged",repository:"team/app",source:"feature/team/app-1",target:"develop"};
    writeFileSync(corrected,JSON.stringify({...stored(),merges:[old]}));
    await install(w);
    const lead = (to: string) => w.call("extensionSettings",{extension:"test.forge",values:{address:to},secrets:{}});
    await lead(address());
    const {id} = await w.call("integrationConnectionSave",{kind,name:"Forge",settings:{}});
    await w.call("integrationTokenSet",{id,secrets:{token:secret},baseUrl:""});
    await map(w);
    faults({lost:true});
    const runs = await activated(w), answer = answering(w,runs);
    if (when === "during the creation") { await until(() => sent() === 1,"creation"); await lead(address() + ".corrected"); }
    await until(async () => ["unconfirmed","done"].includes((await runs())[0]?.status),"end of the creation");
    expect((await runs())[0].status).toBe("unconfirmed");
    if (when === "after the question") await lead(address() + ".corrected");
    expect(await answer("recheck")).toBe("unconfirmed");
    expect(await answer("retry")).toBe("done");
    expect((await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.output.requests).toMatchObject([{id:"2",state:"open"}]);
    expect([sent(),JSON.parse(readFileSync(corrected,"utf8")).merges.length]).toEqual([1,2]);
});
it("finds the merged request of a run although a setting that names no place was changed meanwhile", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const runs = await activated(w);
    await until(async () => (await runs())[0]?.status === "unconfirmed","question of the run");
    await w.call("extensionSettings",{extension:"test.forge",values:{size:3},secrets:{}});
    faults({});
    appears({},"merged");
    expect([await answering(w,runs)("recheck"),sent()]).toEqual(["done",1]);
});
it("ends the question about a merge request after the address of its connection was corrected", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    faults({lost:true});
    const runs = await activated(w);
    await until(async () => (await runs())[0]?.status === "unconfirmed","question of the run");
    const [{id:first}] = await runs(), moved = "https://forge.example/new?x=" + service;
    await w.call("integrationConnectionSave",{id:connection,kind,name:"Forge",settings:{address:moved}});
    await w.call("integrationTokenSet",{id:connection,secrets:{token:secret},baseUrl:moved});
    faults({});
    // The same uncertain creation, also for others: nothing is sent to the new address without asking.
    const two = await activated(w);
    await until(async () => (await two())[0]?.status === "unconfirmed","question of the second run");
    // The issues of another address are new ones for the watch, so the first rule begins a second run too.
    await until(async () => (await runs()).map(r => r.status).join() === "unconfirmed,unconfirmed","question of the new run of the first rule");
    appears();
    expect([await answering(w,async () => (await runs()).filter(r => r.id === first))("recheck"),sent()]).toEqual(["done",1]);
});
it.each(["merged","closed"] as const)("takes a merge request that is %s by now as the end of the question, and creates another one for later work", async now => {
    change(s => { s.issues.splice(1); s.merges.push({id:"5",url:"https://forge.example/m/5",state:"merged",repository:"team/app",source:"feature/team/app-1",target:"develop"}); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const one = await activated(w), other = await activated(w);
    await until(async () => (await one())[0]?.status === "unconfirmed" && (await other())[0]?.status === "unconfirmed","questions of both runs");
    // An older one says nothing about this creation.
    faults({});
    expect(await answering(w,one)("recheck")).toBe("unconfirmed");
    expect(await answering(w,other)("done")).toBe("done");
    appears({},now);
    const later = await activated(w);
    await until(async () => (await later())[0]?.status === "done","later run");
    expect(sent()).toBe(2);
    expect((await w.call("automationRun",{run:(await later())[0].id})).steps[1].activity.output.requests).toMatchObject([{state:"open"}]);
});
it("ends the question of a run whose merge request was merged before the user looked again", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({lost:true});
    const runs = await activated(w);
    await until(async () => (await runs())[0]?.status === "unconfirmed","question of the run");
    appears({},"merged");
    expect([await answering(w,runs)("recheck"),sent()]).toEqual(["done",1]);
    expect((await w.call("automationRun",{run:(await runs())[0].id})).steps[1].activity.output.requests).toMatchObject([{id:"77",state:"merged"}]);
});
it("creates one merge request when two rules reach the same issue at once", async () => {
    change(s => { s.issues.splice(1); });
    const w = await serve([]);
    await install(w);
    await connect(w);
    await map(w);
    faults({slowly:1000});
    const [one,two] = await Promise.all([activated(w),activated(w)]);
    await until(async () => (await one())[0]?.status === "done" && (await two())[0]?.status === "done","both runs");
    expect([sent(),stored().merges.length]).toEqual([1,1]);
});
