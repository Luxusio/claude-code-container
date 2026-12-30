import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { untilEnded } from "../environment/application/keeper.js";
import { operationStore } from "../environment/adapters/state.js";
import { affected, changedFiles, record, unseen, type Operation } from "../environment/domain/environment.js";
import { createEnvironments } from "../environment/application/environments.js";
import { environmentFeature } from "../environment/presentation/feature.js";
import { drives } from "../project/adapters/drives.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { askBeforeDisconnect, type Feature, type FeatureContext } from "../server/presentation/feature.js";
import { sessionApi } from "../server/presentation/api.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { startsManyProcesses } from "./helpers/limits.js";

startsManyProcesses();

const id = "a".repeat(64), other = "b".repeat(64);
let home: string, project: string, features: Feature[] = [], pageSessions: object[];
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("CCC_DOCKER_SOCKET","");
    pageSessions = [];
    mkdirSync(join(home,"app"));
    // Stands in for the separate process. The real one is measured by scripts/real-tests/environment-container.mjs.
    writeFileSync(join(home,"worker.mjs"),`
import {appendFileSync,existsSync,readFileSync} from "node:fs";
const [mode,value]=process.argv.slice(2);
if(mode==="run") appendFileSync(${JSON.stringify(join(home,"jobs"))},value+"\\n");
else if(mode==="files") console.log(value==="${other}" ? JSON.stringify({total:0,moved:false,groups:[]}) : JSON.stringify({total:1,moved:false,groups:[{path:"/tmp",count:1}]}));
else console.log(readFileSync(${JSON.stringify(join(home,"container.json"))},"utf8"));`);
    container({state:"none",claims:[]});
    project = nativeProjects().open(join(home,"app")).project.id;
});
afterEach(() => {
    for (const feature of features.splice(0)) void feature.stop?.();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const container = (value: object) => writeFileSync(join(home,"container.json"),JSON.stringify(value));
const jobs = () => { try { return readFileSync(join(home,"jobs"),"utf8").trim().split("\n").map(line => JSON.parse(line)); } catch { return []; } };
function server(services: object = {}) {
    const projects = nativeProjects(), events = createEvents(Date.now,vi.fn()), published = vi.fn();
    events.subscribe(published);
    const start = vi.fn(async (_request: Record<string,unknown>) => ({id:"opened"}));
    const sessions = {list:async () => ({sessions:pageSessions}),checkUnused:async () => undefined,start};
    const context = {projects,sessions,events,operations:nativeOperations(),services,origin:() => "",report:vi.fn()} as unknown as FeatureContext;
    const feature = environmentFeature({command:process.execPath,args:[join(home,"worker.mjs")]})(context);
    features.push(feature);
    void feature.start?.();
    const api = sessionApi({projects,sessions,events,features:[feature],changed:async () => undefined} as unknown as Parameters<typeof sessionApi>[0]);
    return {published,start,async ask(action: string, params: object = {}) {
        const {status,body} = await api({action,...params});
        return status === 200 ? body as Record<string,any> : {refused:(body as {code: string}).code,...(body as object)} as Record<string,any>;
    }};
}

it("combines claims with page sessions and says what stays of each", () => {
    const rows = affected([{key:"1",session:"s1"},{key:"2",pid:7,tool:"codex"},{key:"2s",session:"s2",pid:7},{key:"3",tool:"command"},{key:"4"}],
        [{id:"s1",title:"Shell",runtime:"shell"},{id:"s2",title:"Codex",runtime:"codex",pid:7},{id:"s3",title:"Shell",runtime:"shell",pid:9}]);
    expect(rows.map(r => [r.key,r.session,r.from,r.conversation])).toEqual([["s1","s1","page","lost"],["s2","s2","page","kept"],["s3","s3","page","lost"],
        ["3",undefined,"terminal","lost"],["4",undefined,"terminal","unknown"]]);
    // A session of the page stays one row, even with a claim that an earlier server added to that of its process.
    expect(rows.map(r => r.claims)).toEqual([["1"],["2","2s"],[],["3"],["4"]]);
    expect(unseen(rows,["s1","s2","3","4"]).map(r => r.key)).toEqual(["s3"]);
    expect(unseen(rows.slice(0,1),["s1","gone"])).toEqual([]);
});

it("says that every CLI keeps its conversation on this computer, whatever happens to the container", () => {
    const rows = affected([{key:"1",tool:"agy"},{key:"2",tool:"claude"},{key:"3",tool:"opencode"},{key:"4",tool:"command"}],["antigravity","codex","claude","shell"].map(runtime => ({id:runtime,title:runtime,runtime})));
    expect(rows.filter(r => r.conversation === "lost").map(r => r.key)).toEqual(["shell","4"]);
    expect(rows.filter(r => r.conversation === "unknown")).toEqual([]);
});

it("counts files that a replacement loses, without folders, mounts and files CCC writes again", () => {
    const diff = ["C /tmp","A /tmp/a","A /tmp/dir","A /tmp/dir/b","D /etc/gone","C /home","C /home/ccc","A /home/ccc/.cache","A /home/ccc/.cache/x/y",
        "A /home/ccc/.claude","A /home/ccc/.claude/token","A /project","A /project/app-1","C /usr/local/bin/xclip","A /usr/local/bin/mine","A /usr/local/bin/ccc-open-url","C /opt/ccc/dist/x11-mcp","C /opt/ccc/dist/x11-mcp/server.mjs",""].join("\n");
    expect(changedFiles(diff,["/home/ccc/.claude","/project/app-1"])).toEqual({total:4,moved:false,groups:[
        {path:"/tmp",count:1},{path:"/tmp/dir",count:1},{path:"/home/ccc/.cache",count:1},{path:"/usr/local",count:1}].sort((a,b) => a.path < b.path ? -1 : 1)});
});

it("tells that work of a connected account moves, however many other files changed", () => {
    const many = Array.from({length:13},(_,folder) => Array.from({length:9},(_,file) => `A /opt/${folder}/x${file}`)).flat();
    const account = ["","/conversations","/conversations/1"].map(name => "A /home/ccc/.ccc-mac-x" + name);
    const found = changedFiles([...many,...account].join("\n"),[]);
    expect([found.total,found.groups.length,found.moved]).toEqual([117,12,true]);
    expect(JSON.stringify(found.groups)).not.toContain("ccc-mac-");
});

it("hides ~/.gitconfig from the files to lose only where CCC writes it again", () => {
    const diff = "C /home/ccc/.gitconfig\nA /tmp/x";
    expect(changedFiles(diff,[]).total).toBe(2);
    expect(changedFiles(diff,[],["/home/ccc/.gitconfig"])).toEqual({total:1,moved:false,groups:[{path:"/tmp",count:1}]});
});

it("does not list the links that CCC makes for mise", () => {
    expect(changedFiles(["C /home","A /home/ccc/.cache/mise","A /home/ccc/.local/state/mise/incomplete-installs","A /home/ccc/.cache/other"].join("\n"),[]).total).toBe(1);
});

it("keeps one operation per container and never forgets a running one", () => {
    const all: Operation[] = [];
    const make = (container: string, state: Operation["state"]): Operation => ({id:container + state,container,project:"p",checkout:"c",profile:"default",action:"stop",state,phase:"waiting",at:1,updated:1});
    record(all,make("first","running"));
    for (let i = 0; i < 300; i++) record(all,make("c" + i,"done"));
    record(all,make("c299","failed"));
    expect(all).toHaveLength(200);
    expect(all[0].id).toBe("firstrunning");
    expect(all.filter(o => o.container === "c299").map(o => o.state)).toEqual(["failed"]);
});

it("offers a global default and a choice per project, and refuses a promise Local cannot keep", async () => {
    const {ask} = server();
    expect(await ask("environmentList",{project})).toMatchObject({environments:[{id:"docker",prepares:true},{id:"local",prepares:false}],
        project:null,effective:{environment:"docker",profile:"default"}});
    await ask("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    await ask("environmentChoose",{choice:{environment:"docker",profile:"default"}});
    expect((await ask("environmentList",{project})).effective).toEqual({environment:"local",profile:"default"});
    mkdirSync(join(home,".ccc/profiles/work"),{recursive:true});
    expect((await ask("environmentChoose",{project,choice:{environment:"local",profile:"work"}})).refused).toBe("unsupported");
    expect((await ask("environmentChoose",{project,choice:{environment:"docker",profile:"nobody"}})).refused).toBe("unknown-profile");
    expect((await ask("environmentChoose",{project,choice:{environment:"podman",profile:"default"}})).refused).toBe("invalid");
    expect((await ask("environmentChoose",{choice:null})).refused).toBe("invalid");
    expect((await ask("environmentChoose",{project,choice:null})).effective).toEqual({environment:"docker",profile:"default"});
    // The choice belongs to the user, not to one server.
    await ask("environmentChoose",{project,choice:{environment:"docker",profile:"work"}});
    expect((await server().ask("environmentList",{project})).project).toEqual({environment:"docker",profile:"work"});
});

it("stores a profile only when the user picked one, and keeps that one", async () => {
    const {ask} = server(), effective = async () => (await ask("environmentList",{project})).effective;
    const choose = (choice: object | null, own = true) => ask("environmentChoose",{...(own ? {project} : {}),choice});
    mkdirSync(join(home,".ccc/profiles/work"),{recursive:true});
    await choose({environment:"docker",profile:"work"},false);
    await choose({environment:"docker"});
    expect(await effective()).toEqual({environment:"docker",profile:"work"});
    await choose({environment:"local"},false);
    // Local uses no profile. The one for Docker is still known, so that choosing Docker once does not end in another login.
    expect((await ask("environmentList",{project})).effective).toEqual({environment:"docker",profile:"work"});
    expect(await ask("environmentList")).toMatchObject({standard:{environment:"local",profile:"work"},effective:{environment:"local",profile:"work"}});
    await choose({environment:"docker"},false);
    expect((await ask("environmentList")).standard).toEqual({environment:"docker",profile:"work"});
    // "default" is a choice too, once the user picked it.
    await choose({environment:"docker",profile:"default"});
    await choose({environment:"local"});
    await choose({environment:"docker"});
    expect(await effective()).toEqual({environment:"docker",profile:"default"});
    await choose({environment:"docker",profile:null});
    expect(await effective()).toEqual({environment:"docker",profile:"work"});
    // The page can tell a picked profile from one that only applies, also when both have the same name.
    expect((await ask("environmentList",{project})).project).toEqual({environment:"docker"});
    await choose({environment:"docker",profile:"work"});
    expect((await ask("environmentList",{project})).project).toEqual({environment:"docker",profile:"work"});
    await choose({environment:"docker",profile:"default"},false);
    expect(await effective()).toEqual({environment:"docker",profile:"work"});
    await choose({environment:"local"});
    expect(await effective()).toEqual({environment:"local",profile:"work"});
    await choose(null);
    expect(await effective()).toEqual({environment:"docker",profile:"default"});
});

it("reads choices of the first version, where this computer had a profile that nobody picked", async () => {
    const {ask} = server(), file = join(home,".ccc/server/environment/settings.json");
    mkdirSync(join(home,".ccc/profiles/work"),{recursive:true});
    await ask("environmentChoose",{choice:{environment:"docker"}});
    const first = (content: object) => writeFileSync(file,JSON.stringify({version:1,content}),{mode:0o600});
    const work = {environment:"docker",profile:"work"}, local = {environment:"local",profile:"default"};
    first({standard:work,projects:{[project]:local}});
    expect(await ask("environmentList",{project})).toMatchObject({standard:work,project:{environment:"local"},effective:{environment:"local",profile:"work"}});
    await ask("environmentChoose",{project,choice:{environment:"docker"}});
    expect((await ask("environmentList",{project})).effective).toEqual(work);
    first({standard:{environment:"docker"},projects:{}});
    expect((await ask("environmentList",{project})).refused).toBe("state-unreadable");
});

it("shows the container and an existing mise.toml without touching either", async () => {
    const {ask} = server();
    expect(await ask("environmentState",{project})).toMatchObject({container:{state:"none"},sessions:[],mise:null,newSocket:false,operation:null});
    writeFileSync(join(home,"app/mise.toml"),"");
    container({state:"running",id,outdated:true,socket:true,kept:false,claims:[{key:"k",tool:"claude"}]});
    vi.stubEnv("CCC_DOCKER_SOCKET","1");
    expect(await ask("environmentState",{project})).toMatchObject({container:{state:"running",outdated:true,socket:true,kept:false},sessions:[{key:"k",tool:"claude",from:"terminal"}],mise:"mise.toml",newSocket:true});
    expect(jobs()).toEqual([]);
    expect((await ask("environmentState",{project:randomUUID()})).refused).toBe("unknown-project");
    expect((await ask("environmentState",{project,path:"/"})).refused).toBe("bad-request");
});

it("lets an agent on this computer repair Docker, and only that", async () => {
    const {ask,start} = server(), bin = join(home,"bin"), repair = () => ask("environmentRepair",{project,requestId:randomUUID()});
    mkdirSync(bin);
    vi.stubEnv("PATH",bin);
    expect((await repair()).refused).toBe("changed");
    container({state:"unavailable",reason:"engine-unsupported",claims:[]});
    expect((await repair()).refused).toBe("changed");
    container({state:"unavailable",reason:"engine-missing",claims:[]});
    expect((await repair()).refused).toBe("no-agent");
    writeFileSync(join(bin,"codex"),"#!/bin/sh\n");
    chmodSync(join(bin,"codex"),0o755);
    expect(start).not.toHaveBeenCalled();
    expect(await repair()).toEqual({session:"opened"});
    expect(start.mock.lastCall![0]).toMatchObject({project,environment:"local",runtime:"codex",origin:"user",prompt:{mode:"terminal",text:expect.stringContaining("찾지 못했습니다")}});
    container({state:"unavailable",reason:"engine-unavailable",claims:[]});
    await repair();
    expect((start.mock.lastCall![0].prompt as {text: string}).text).toContain("응답하지 않습니다");
    container({state:"unavailable",reason:"engine-forbidden",claims:[]});
    await repair();
    expect((start.mock.lastCall![0].prompt as {text: string}).text).toContain("권한이 없습니다");

    // Pass 6 projects #4: environmentRepair respects an explicit ready checkout even when checkout 0 is missing!
    const extraDir = join(home,"app-wt");
    mkdirSync(extraDir);
    const connected = nativeProjects().connect(project,extraDir);
    const wt = connected.checkouts.find(c => c.path === extraDir)!.id;
    rmSync(join(home,"app"),{recursive:true,force:true});
    expect((await repair()).refused).toBe("folder-missing");
    expect(await ask("environmentRepair",{project,checkout:wt,requestId:randomUUID()})).toEqual({session:"opened"});
    expect(start.mock.lastCall![0]).toMatchObject({project,checkout:wt,environment:"local",runtime:"codex"});
});

it("starts one preparation per request, blocks a second one and follows it across servers", async () => {
    const {ask} = server(), requestId = randomUUID();
    const [a,b] = await Promise.all([ask("environmentPrepare",{project,requestId}),ask("environmentPrepare",{project,requestId})]);
    expect([a.operation,b.operation]).toEqual([requestId,requestId]);
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    expect(jobs()[0]).toMatchObject({id:requestId,action:"prepare",root:join(home,"app"),profile:"default",accepted:[]});
    expect((await ask("environmentPrepare",{project,requestId:randomUUID()})).refused).toBe("busy");
    expect((await ask("environmentStop",{project,requestId,container:id,accepted:[]})).refused).toBe("conflict");
    const next = server();
    expect((await next.ask("environmentPrepare",{project,requestId})).operation).toBe(requestId);
    operationStore().update(all => { Object.assign(all[0],{state:"done",phase:"setup"}); });
    await vi.waitFor(() => expect(next.published).toHaveBeenCalledWith(expect.objectContaining({type:"environment.changed",project,data:expect.objectContaining({action:"prepare",state:"done"})})),5000);
    expect((await next.ask("environmentOperation",{project})).operation).toMatchObject({id:requestId,state:"done"});
    expect(jobs()).toHaveLength(1);
});

it("reports a process that died as unknown instead of repeating its work", async () => {
    const {ask} = server(), requestId = randomUUID();
    await ask("environmentPrepare",{project,requestId});
    operationStore().update(all => { all[0].process = {pid:2 ** 22 + 1,startToken:"gone",commandHash:"gone"}; });
    await vi.waitFor(async () => expect((await ask("environmentOperation",{project})).operation).toMatchObject({state:"unconfirmed",code:"interrupted"}),6000);
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    // A new request may start new work.
    expect((await ask("environmentPrepare",{project,requestId:randomUUID()})).operation).toBeDefined();
});

it("stops and replaces only what the user has seen", async () => {
    const {ask,published} = server(), {id:checkout,path:cwd} = nativeProjects().list()[0].checkouts[0], session = randomUUID();
    const refs = {environment:"docker",cwdRef:checkout,profile:"default",runtime:"shell"};
    pageSessions = [{id:session,source:"ccc",state:"running",title:"Shell",pid:5,cwd,refs},{id:randomUUID(),source:"ccc",state:"running",title:"Shell",pid:6,cwd,refs:{...refs,environment:"local"}},
        {id:randomUUID(),source:"ccc",state:"running",title:"Shell",pid:7,cwd,refs:{...refs,profile:"work"}}];
    container({state:"running",id,kept:true,claims:[{key:"web",session}]});
    const stop = await ask("environmentReview",{project,purpose:"stop"});
    expect(stop).toEqual({container:{state:"running",id,kept:true},sessions:[{key:session,claims:["web"],session,title:"Shell",tool:"shell",from:"page",conversation:"lost"}]});
    expect((await ask("environmentReview",{project,purpose:"replace"})).files).toEqual({total:1,moved:false,groups:[{path:"/tmp",count:1}]});
    // The files are read before CCC knows whether it is still the same container.
    container({state:"running",id:other,kept:true,claims:[]});
    expect((await ask("environmentReview",{project,purpose:"replace"})).files.total).toBe(0);

    container({state:"running",id,kept:true,claims:[{key:"web",session},{key:"own",pid:5,tool:"claude"},{key:"late",tool:"claude"}]});
    const late = await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:[session]});
    expect(late.refused).toBe("changed");
    expect(late.details.sessions.map((s: {key: string}) => s.key)).toEqual([session,"late"]);
    expect((await ask("environmentReplace",{project,requestId:randomUUID(),container:other,accepted:[session,"late"]})).refused).toBe("changed");
    expect(jobs()).toEqual([]);
    expect(operationStore().read()).toEqual([]);

    const requestId = randomUUID();
    expect((await ask("environmentReplace",{project,requestId,container:id,accepted:[session,"late","ended"]})).operation).toBe(requestId);
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    expect(jobs()[0]).toMatchObject({action:"replace",expected:id,accepted:["web","own","late"]});
    // Said once, before the process starts, and not for a request that was refused.
    expect(published.mock.calls.map(([e]) => e).filter(e => e.type === "environment.ending")).toEqual([expect.objectContaining({project,data:{sessions:[session]}})]);

    container({state:"unavailable",reason:"engine-missing",claims:[]});
    expect((await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:[]})).refused).toBe("engine-missing");
});

it("an archived project gets no new container but can still be stopped", async () => {
    nativeProjects().archive(project,true);
    container({state:"running",id,claims:[]});
    const {ask} = server();
    expect((await ask("environmentPrepare",{project,requestId:randomUUID()})).refused).toBe("archived");
    expect((await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:[]})).operation).toBeDefined();
});

/** A folder that no project has any more and that was never moved. */
const only = (path: string) => ({path,connections:[],earlier:[]});
it("does not disconnect a folder under its running container, and lists the container if the folder is gone", async () => {
    const {ask,published} = server(), projects = nativeProjects();
    mkdirSync(join(home,"api"));
    const api = projects.connect(project,join(home,"api")).checkouts[1].id;
    await ask("environmentPrepare",{project,checkout:api,requestId:randomUUID()});
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    operationStore().update(all => { all[0].state = "done"; });
    container({state:"running",id,kept:true,claims:[]});
    expect((await ask("checkoutDisconnect",{project,checkout:api})).refused).toBe("environment-running");
    expect(projects.list()[0].checkouts).toHaveLength(2);
    expect(await ask("environmentLeft")).toEqual({containers:[]});
    // Its drive does not answer, so the folder is still connected and its container not left over.
    const away = vi.spyOn(drives,"isAway").mockImplementation(path => path === join(home,"api"));
    expect(await ask("environmentLeft")).toEqual({containers:[]});
    away.mockRestore();

    rmSync(join(home,"api"),{recursive:true});
    expect((await ask("environmentStop",{project,checkout:api,requestId:randomUUID(),container:id,accepted:[]})).refused).toBe("folder-missing");
    const {containers:[found]} = await ask("environmentLeft");
    expect(found).toMatchObject({path:join(home,"api"),profile:"default",container:{state:"running",id},sessions:[]});
    expect((await ask("environmentStopLeft",{name:found.name,requestId:randomUUID(),container:other,accepted:[]})).refused).toBe("changed");
    expect((await ask("environmentStopLeft",{name:"ccc-unknown",requestId:randomUUID(),container:id,accepted:[]})).refused).toBe("changed");
    const requestId = randomUUID();
    expect((await ask("environmentStopLeft",{name:found.name,requestId,container:id,accepted:[]})).operation).toBe(requestId);
    await vi.waitFor(() => expect(jobs()).toHaveLength(2),5000);
    expect(jobs()[1]).toMatchObject({action:"stop",root:join(home,"api"),left:true,expected:id});
    operationStore().update(all => { all[0].state = "done"; });
    container({state:"stopped",id,kept:false,claims:[]});
    await vi.waitFor(() => expect(published).toHaveBeenCalledWith(expect.objectContaining({type:"environment.changed",data:expect.objectContaining({action:"stop",state:"done"})})),5000);
    expect(await ask("environmentLeft")).toEqual({containers:[]});
    expect(operationStore().read()).toEqual([]);
    expect((await ask("checkoutDisconnect",{project,checkout:api})).refused).toBeUndefined();
});

it("lists the kept container of an archived project until it is stopped", async () => {
    const {ask} = server(), projects = nativeProjects();
    await ask("environmentPrepare",{project,requestId:randomUUID()});
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    operationStore().update(all => { all[0].state = "done"; });
    container({state:"running",id,kept:true,claims:[]});
    expect(await ask("environmentLeft")).toEqual({containers:[]});
    projects.archive(project,true);
    const {containers:[found]} = await ask("environmentLeft"), requestId = randomUUID();
    expect(found).toMatchObject({container:{state:"running",id},sessions:[]});
    expect((await ask("environmentStopLeft",{name:found.name,requestId,container:id,accepted:[]})).operation).toBe(requestId);
    operationStore().update(all => { for (const operation of all) operation.state = "done"; });
    container({state:"stopped",id,kept:false,claims:[]});
    expect(await ask("environmentLeft")).toEqual({containers:[]});
    projects.archive(project,false);
    expect((await ask("environmentState",{project})).container).toMatchObject({state:"stopped"});
});

it("disconnects a folder although nobody can look at its container, and lists that once it can be seen", async () => {
    const {ask} = server(), projects = nativeProjects(), path = join(home,"api");
    mkdirSync(path);
    const api = projects.connect(project,path).checkouts[1].id;
    await ask("environmentPrepare",{project,checkout:api,requestId:randomUUID()});
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    operationStore().update(all => { all[0].state = "done"; });
    rmSync(join(home,"container.json"));
    // Whoever deletes the folder needs the answer.
    await expect(askBeforeDisconnect(features,only(path))).rejects.toMatchObject({code:"environment-unknown"});
    expect((await ask("checkoutDisconnect",{project,checkout:api})).refused).toBeUndefined();
    expect(projects.list()[0].checkouts).toHaveLength(1);
    container({state:"running",id,kept:true,claims:[]});
    expect((await ask("environmentLeft")).containers).toMatchObject([{path,container:{state:"running",id}}]);
});

/** Two folders whose containers the page prepared once. */
async function twoPrepared({ask}: ReturnType<typeof server>) {
    const projects = nativeProjects(), paths = ["a","b"].map(name => join(home,name));
    for (const path of paths) mkdirSync(path);
    const checkouts = paths.map(path => projects.connect(project,path).checkouts.find(c => c.path === path)!.id);
    for (const checkout of checkouts) await ask("environmentPrepare",{project,checkout,requestId:randomUUID()});
    operationStore().update(all => { for (const one of all) one.state = "done"; });
    return {paths,checkouts};
}

it("lists the other left containers although one cannot be looked at", async () => {
    const running = server(), {ask} = running, {paths:[a,b],checkouts} = await twoPrepared(running);
    writeFileSync(join(home,"worker.mjs"),`
const [mode,root]=process.argv.slice(2);
if(mode==="observe"&&root===${JSON.stringify(a)})process.exit(1);
console.log(JSON.stringify(root===${JSON.stringify(b)}?{state:"running",id:"${id}",kept:true,claims:[]}:{state:"none",claims:[]}));`);
    nativeProjects().disconnect(project,checkouts[1]);
    expect((await ask("checkoutDisconnect",{project,checkout:checkouts[0]})).refused).toBeUndefined();
    const {containers} = await ask("environmentLeft");
    expect(containers).toMatchObject([{path:a,container:{state:"unverified"},sessions:[]},{path:b,container:{state:"running",id}}]);
    // What nobody could look at is asked about again.
    expect(operationStore().read()).toHaveLength(2);
});

it.each([
    ["unverified",{state:"unverified",kept:true}],
    ["unavailable",{state:"unavailable",reason:"engine-unavailable",kept:true}],
])("deletes no folder while CCC still holds its container and Docker is %s, but disconnects it",async (state,answer) => {
    const running = server(), {ask} = running, {paths:[a,b],checkouts:[checkout]} = await twoPrepared(running);
    container({...answer,claims:[]});
    await expect(askBeforeDisconnect(features,only(a))).rejects.toMatchObject({code:"environment-unknown"});
    expect((await ask("checkoutDisconnect",{project,checkout})).refused).toBeUndefined();
    expect((await ask("environmentLeft")).containers).toMatchObject([{path:a,container:{state}}]);
    // No process of CCC holds it, so nothing keeps it running: for example after a restart of the computer, with Docker off.
    container({...answer,kept:false,claims:[]});
    expect((await ask("environmentLeft")).containers).toEqual([]);
    await askBeforeDisconnect(features,only(b));
});

it("counts a running container as left while a claim on it cannot be read", async () => {
    const running = server(), {ask} = running, {paths:[a],checkouts:[checkout]} = await twoPrepared(running);
    // The claim that cannot be read may be the one that keeps it.
    container({state:"running",id,claims:[{key:"unread",pid:5}]});
    await expect(askBeforeDisconnect(features,only(a))).rejects.toMatchObject({code:"environment-unknown"});
    expect((await ask("checkoutDisconnect",{project,checkout})).refused).toBeUndefined();
    expect((await ask("environmentLeft")).containers).toMatchObject([{path:a,container:{state:"running"}}]);
    expect(operationStore().read()).toHaveLength(2);
    container({state:"running",id,kept:false,claims:[{key:"read",pid:5,tool:"codex"}]});
    await askBeforeDisconnect(features,only(a));
});

it("keeps an environment while Docker does not answer and leaves only after a proven end", async () => {
    const answers = [true,undefined,undefined,undefined,undefined,undefined,undefined,true,undefined,false], pauses: number[] = [];
    await untilEnded({waited:async () => undefined,running:() => answers.shift(),pause:async ms => { pauses.push(ms); }});
    expect(answers).toEqual([]);
    expect(pauses).toEqual([1000,2000,4000,8000,16000,30000,30000,1000,2000]);
});

it.each([["environments/panel","env"],["environments/parts/container","container-"],["accounts/panel","acct"],["accounts/parts/usage","usage-"]])(
    "styles only class names of its own in %s",(file, own) => {
        const css = readFileSync(join(import.meta.dirname,"../../web",file + ".css"),"utf8");
        const rules = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => m[1]);
        expect(rules.length).toBeGreaterThan(0);
        // Shared parts may be placed, but only inside of the own ones.
        expect(rules.flatMap(rule => rule.split(/,(?![^(]*\))/)).filter(part => !part.trim().startsWith("." + own))).toEqual([]);
    });

it("starts no session in a running container without the project folder of today, but lists it as running", async () => {
    const {ask} = server(), at = {project,environment:"docker"};
    container({state:"running",empty:true,id,kept:true,claims:[]});
    expect(await ask("environmentReady",at)).toMatchObject({ready:false,reason:"stopped"});
    expect((await ask("environmentState",{project})).container).toMatchObject({state:"running",empty:true});
    container({state:"running",id,kept:true,claims:[]});
    expect(await ask("environmentReady",at)).toMatchObject({ready:true});
});

it("only looks where nothing changes", () => {
    server();
    const looks = Object.entries(features.at(-1)!.actions!).filter(([,action]) => action.reads).map(([name]) => name);
    // `environmentLeft` forgets containers that no longer run.
    expect(looks).toEqual(["environmentList","environmentReady","environmentState","environmentOperation","environmentReview"]);
});

it("does not coalesce concurrent environmentState and environmentLeft observations for the same container (Batch 10A)", async () => {
    const calls: (boolean | undefined)[] = [];
    let resolveLeft!: (v: {state: "running"; id: string; claims: []}) => void;
    let resolveOwn!: (v: {state: "running"; id: string; kept: boolean; claims: []}) => void;
    const ports = {
        profiles:() => ["default"],
        place:(_p: string, _c?: string, profile = "default") => ({project:"p",checkout:"c",profile,root:"/p",identity:"id",container:"ccc-same"}),
        observe:(at: {left?: true}) => {
            calls.push(at.left);
            return new Promise<any>(ok => { if (at.left) resolveLeft = ok; else resolveOwn = ok; });
        },
        files:async () => null,
        sessions:async () => [],
        roots:() => [],
        operations:{
            read:() => [{id:"op1",container:"ccc-same",project:"p",checkout:"c",profile:"default",root:"/gone",identity:"id",action:"prepare" as const,state:"done" as const,phase:"ready" as const,at:1,updated:1}],
            update:<T>(fn: (all: any[]) => T) => fn([]),
        },
        now:() => 1000,
        later:() => () => undefined,
        ended:async () => true,
        changed:vi.fn(),
        report:vi.fn(),
        once:async <T>(_id: string, _m: string, fn: () => Promise<T>) => fn(),
        refuse:(code: string, message: string) => Object.assign(new Error(message),{code}),
        choice:() => ({standard:{environment:"docker"},project:null}),
        choose:vi.fn(),
        mise:() => null,
        socket:() => ({newSocket:false,socketAlways:false}),
        folders:() => [],
        start:vi.fn(),
    };
    const env = createEnvironments(ports as never);
    const leftP = env.left();
    const stateP = env.state({project:"p"});
    await vi.waitFor(() => expect(calls).toEqual([true,undefined]));
    resolveLeft({state:"running",id:"cid",claims:[]});
    resolveOwn({state:"running",id:"cid",kept:true,claims:[]});
    const [leftRes,stateRes] = await Promise.all([leftP,stateP]);
    expect(leftRes.containers).toHaveLength(1);
    expect(stateRes.container.kept).toBe(true);
});
