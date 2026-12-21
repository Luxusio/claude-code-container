import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { operationStore } from "../environment/adapters/state.js";
import { affected, changedFiles, record, unseen, type Operation } from "../environment/domain/environment.js";
import { environmentFeature } from "../environment/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { sessionApi } from "../server/presentation/api.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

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
else if(mode==="files") console.log(JSON.stringify({total:1,groups:[{path:"/tmp",count:1}]}));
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
function server() {
    const projects = nativeProjects(), events = createEvents(Date.now,vi.fn()), published = vi.fn();
    events.subscribe(published);
    const sessions = {list:async () => ({sessions:pageSessions})};
    const context = {projects,sessions,events,operations:nativeOperations(),services:{},origin:() => "",report:vi.fn()} as unknown as FeatureContext;
    const feature = environmentFeature({command:process.execPath,args:[join(home,"worker.mjs")]})(context);
    features.push(feature);
    void feature.start?.();
    const api = sessionApi({projects,sessions,events,features:[feature],changed:async () => undefined} as unknown as Parameters<typeof sessionApi>[0]);
    return {published,async ask(action: string, params: object = {}) {
        const {status,body} = await api({action,...params});
        return status === 200 ? body as Record<string,any> : {refused:(body as {code: string}).code,...(body as object)} as Record<string,any>;
    }};
}

it("combines claims with page sessions and says what stays of each", () => {
    const rows = affected([{key:"1",session:"s1"},{key:"2",pid:7,tool:"claude"},{key:"3",tool:"command"},{key:"4"}],
        [{id:"s1",title:"Shell",runtime:"shell"},{id:"s2",title:"Codex",runtime:"codex",pid:7},{id:"s3",title:"Shell",runtime:"shell",pid:9}]);
    expect(rows.map(r => [r.key,r.session,r.from,r.conversation])).toEqual([["1","s1","page","lost"],["2","s2","page","kept"],
        ["3",undefined,"terminal","lost"],["4",undefined,"terminal","unknown"],["s3","s3","page","lost"]]);
    expect(unseen(rows,["1","2","3","4"]).map(r => r.key)).toEqual(["s3"]);
    expect(unseen(rows.slice(0,1),["1","gone"])).toEqual([]);
});

it("counts files that a replacement loses, without folders, mounts and files CCC writes again", () => {
    const diff = ["C /tmp","A /tmp/a","A /tmp/dir","A /tmp/dir/b","D /etc/gone","C /home","C /home/ccc","A /home/ccc/.cache","A /home/ccc/.cache/x/y",
        "A /home/ccc/.claude","A /home/ccc/.claude/token","A /project","A /project/app-1","C /usr/local/bin/xclip","A /usr/local/bin/mine","A /usr/local/bin/ccc-open-url",""].join("\n");
    expect(changedFiles(diff,["/home/ccc/.claude","/project/app-1"])).toEqual({total:4,groups:[
        {path:"/tmp",count:1},{path:"/tmp/dir",count:1},{path:"/home/ccc/.cache",count:1},{path:"/usr/local",count:1}].sort((a,b) => a.path < b.path ? -1 : 1)});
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
    expect((await ask("environmentChoose",{project,choice:{environment:"docker",profile:"nobody"}})).refused).toBe("invalid");
    expect((await ask("environmentChoose",{project,choice:{environment:"podman",profile:"default"}})).refused).toBe("invalid");
    expect((await ask("environmentChoose",{choice:null})).refused).toBe("invalid");
    expect((await ask("environmentChoose",{project,choice:null})).effective).toEqual({environment:"docker",profile:"default"});
    // The choice belongs to the user, not to one server.
    await ask("environmentChoose",{project,choice:{environment:"docker",profile:"work"}});
    expect((await server().ask("environmentList",{project})).project).toEqual({environment:"docker",profile:"work"});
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
    expect((await ask("environmentState",{project,path:"/"})).refused).toBe("invalid");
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
},15000);

it("stops and replaces only what the user has seen", async () => {
    const {ask} = server(), checkout = nativeProjects().list()[0].checkouts[0].id, session = randomUUID();
    const refs = {environment:"docker",cwdRef:checkout,profile:"default",runtime:"shell"};
    pageSessions = [{id:session,source:"ccc",state:"running",title:"Shell",pid:5,refs},{id:randomUUID(),source:"ccc",state:"running",title:"Shell",pid:6,refs:{...refs,environment:"local"}},
        {id:randomUUID(),source:"ccc",state:"running",title:"Shell",pid:7,refs:{...refs,profile:"work"}}];
    container({state:"running",id,kept:true,claims:[{key:"web",session}]});
    const stop = await ask("environmentReview",{project,purpose:"stop"});
    expect(stop).toEqual({container:{state:"running",id,kept:true},sessions:[{key:"web",session,title:"Shell",tool:"shell",from:"page",conversation:"lost"}]});
    expect((await ask("environmentReview",{project,purpose:"replace"})).files).toEqual({total:1,groups:[{path:"/tmp",count:1}]});

    container({state:"running",id,kept:true,claims:[{key:"web",session},{key:"late",tool:"claude"}]});
    const late = await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:["web"]});
    expect(late.refused).toBe("changed");
    expect(late.details.sessions.map((s: {key: string}) => s.key)).toEqual(["web","late"]);
    expect((await ask("environmentReplace",{project,requestId:randomUUID(),container:other,accepted:["web","late"]})).refused).toBe("changed");
    expect(jobs()).toEqual([]);
    expect(operationStore().read()).toEqual([]);

    const requestId = randomUUID();
    expect((await ask("environmentReplace",{project,requestId,container:id,accepted:["web","late","ended"]})).operation).toBe(requestId);
    await vi.waitFor(() => expect(jobs()).toHaveLength(1),5000);
    expect(jobs()[0]).toMatchObject({action:"replace",expected:id,accepted:["web","late","ended"]});

    container({state:"unavailable",reason:"engine",claims:[]});
    expect((await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:[]})).refused).toBe("engine-unavailable");
});

it("an archived project gets no new container but can still be stopped", async () => {
    nativeProjects().archive(project,true);
    container({state:"running",id,claims:[]});
    const {ask} = server();
    expect((await ask("environmentPrepare",{project,requestId:randomUUID()})).refused).toBe("archived");
    expect((await ask("environmentStop",{project,requestId:randomUUID(),container:id,accepted:[]})).operation).toBeDefined();
});
