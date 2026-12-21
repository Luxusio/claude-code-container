import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountFeature } from "../account/presentation/feature.js";
import { nativeAccountPorts } from "../account/composition/native.js";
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
import { standinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/* The real extension, inbox, account, repository and automation features with the integration. Stand-ins: the outside
 * service behind the extension (a file), logins and quota, and the sessions. */
const secret = "s3cret-VALUE";
const kind = "test.forge/work";
/** Issues and merge requests live in one file, so the test sees what the extension was asked. */
const forge = `import { readFileSync, writeFileSync } from "node:fs";
const read = file => JSON.parse(readFileSync(file,"utf8"));
function open(settings, call) {
    const file = new URL(settings.address).searchParams.get("x") ?? decodeURIComponent(new URL(settings.address).pathname), state = read(file);
    state.calls.push([call,settings]);
    writeFileSync(file,JSON.stringify(state));
    if (settings.token !== "${secret}") throw Object.assign(new Error("refused " + settings.token),{code:"login"});
    return {state,save:() => writeFileSync(file,JSON.stringify(state))};
}
const settings = [{key:"address",title:"주소",type:"text"},{key:"token",title:"토큰",type:"secret"},{key:"board",title:"보드",type:"choice",choices:["A","B"],default:"A"},{key:"size",title:"개수",type:"number",default:50}];
export function activate(context) {
    context.register("settings",{key:"size",title:"개수",type:"number",default:7});
    context.register("issueTrackers",{id:"work",title:"Forge",settings,
        search:async (s,query) => open(s,"search").state.issues.filter(i => i.key.includes(query)),
        get:async (s,key) => { const found = open(s,"get").state.issues.find(i => i.key === key); if (!found) throw Object.assign(new Error("none"),{code:"not-found"}); return found; }});
    context.register("repositoryProviders",{id:"work",title:"Forge",settings,
        search:async s => open(s,"repositories").state.repositories,
        findMergeRequest:async (s,repository,source) => open(s,"find").state.merges.filter(m => m.repository === repository && m.source === source).at(-1),
        createMergeRequest:async (s,request) => { const {state,save} = open(s,"create"); const made = {id:String(state.merges.length + 1),url:"https://forge.example/m/" + (state.merges.length + 1),state:"open",...request}; state.merges.push(made); save(); if (state.crash) process.exit(1); return made; }});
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
const change = (apply: (state: ReturnType<typeof stored>) => void) => { const state = stored(); apply(state); writeFileSync(service,JSON.stringify(state)); };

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
    const features: Feature[] = [extensionFeature({launcher:extensionLauncher,limits:{grace:1500}}),createInboxFeature,accountFeature(changed => nativeAccountPorts(changed,logins.host,async (provider,profile) => ({provider,profile,windows:[],state:"failed"}))),
        createRepositoryFeature,createAutomationFeature,(c: FeatureContext) => createIntegrationFeature(c,{tickMs:50,watchUnitMs:2})].map(make => make(context));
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

it("connects a service of an extension like a built-in one, with its own settings", {timeout:60000}, async () => {
    const w = await serve([]);
    expect((await w.call("integrationState")).kinds).toEqual([]);
    await expect(w.call("integrationConnectionSave",{kind,name:"Forge",settings:{}})).rejects.toMatchObject({code:"not-configured",message:expect.stringContaining("Extension")});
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
    expect(w.starts[0].prompt).toBe("/talos:develop team/app#1 https://forge.example/i/1%20x");
    await expect(w.call("integrationIssueStart",{connection,key:"--help"})).rejects.toMatchObject({code:"invalid"});
    await expect(w.call("integrationIssueStart",{connection,key:"team/app#99"})).rejects.toMatchObject({code:"not-found"});
    await w.call("integrationWatchSave",{connection,query:"#2",everySeconds:30,enabled:true,autoStart:true});
    await until(async () => (await record(w,2))?.state === "started","watched issue");

    // Repository search and merge requests of the same connection.
    const provider = (await w.call("repositoryProviders")).providers.find((p: any) => p.id === kind + ":" + connection);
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
it("runs an issue from its assignment to its merge request with the real engine, once, also across a restart", {timeout:60000}, async () => {
    let w = await serve([]);
    await install(w);
    const connection = await connect(w);
    await map(w);
    await w.call("integrationLimitSave",{limit:1});
    const definition = {trigger:{type:"issue.assigned",settings:{connection:"Forge",query:"",everySeconds:30}},limit:3,steps:[
        {id:"start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"{{connection}}"}},{id:"merge",type:"issue.merge-requests",input:{issue:"{{issue.key}}",connection:"{{connection}}"}}]};
    const shown = await w.call("automationPreview",{project:w.project,draft:definition,event:{type:"issue.assigned",data:{issue:issue(1),connection}}});
    expect(shown.steps[0]).toMatchObject({state:"ready"});
    expect(w.starts).toEqual([]);
    const rule = await w.call("automationCreate",{requestId:randomUUID(),name:"이슈",project:w.project,draft:definition});
    expect(rule.problems).toEqual([]);
    await w.call("automationActivate",{rule:rule.id,revision:rule.revision});
    const runs = async () => (await w.call("automationRuns",{rule:rule.id})).runs.map((r: any) => r.status).sort();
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
    expect(w.starts.map(s => s.prompt!.split(" ")[1]).sort()).toEqual(["team/app#1","team/app#2"]);
    await new Promise(next => setTimeout(next,300));
    expect(w.starts).toHaveLength(2);
});
it("tells the inbox once, and waits for a profile whose login ended", {timeout:60000}, async () => {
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
