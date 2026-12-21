import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, parseCoordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import type { Finish } from "../agent/ports/host.js";
import { dockerTerminal } from "../execution/adapters/docker-terminal.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRegistry } from "../agent/application/registry.js";
import { createEvents } from "../server/application/events.js";
import { agentCommand, createSessions, type HostedProject } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { terminalEnvironment } from "../terminal/adapters/shell.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

let home: string, owner: OwnerClient;
const running: Coordinator[] = [];
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("CCC_PROFILE","");
    owner = ownerClient({launcher});
});
afterEach(async () => {
    for (const host of running.splice(0)) host.shutdown();
    owner.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function listen(host: Coordinator, port = 0) {
    running.push(host);
    host.server.listen(port,"127.0.0.1");
    await once(host.server,"listening");
    return (host.server.address() as {port: number}).port;
}
const post = async (port: number, path: string, key: string, body: object = {}) => {
    const send = () => fetch("http://127.0.0.1:" + port + "/" + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)});
    // fetch may pick a pooled connection of the coordinator that just ended.
    const response = await send().catch(send);
    return {status:response.status,value:response.ok ? await response.json() : undefined};
};

it("the next coordinator continues keys, relations and jobs without storing any text", async () => {
    let saved: SavedCoordinator | undefined;
    const finish: Finish[] = [], resumed: {id: string; finish: Finish}[] = [], cancel = vi.fn();
    const continuity = () => ({saved,save:(value: SavedCoordinator) => { saved = parseCoordinator(JSON.parse(JSON.stringify(value))); },
        resume:(id: string, _provider: string, done: Finish) => { resumed.push({id,finish:done}); return cancel; }});
    const make = () => coordinator((_key,_provider,_task,done) => { finish.push(done); return cancel; },20000,continuity());
    const first = make();
    const port = await listen(first);
    const a = first.open("claude"), b = (await post(port,"open",first.admin,{provider:"codex",process:{pid:process.pid,started:"now"}})).value as {id: string; key: string};
    const running1 = (await post(port,"spawn",first.admin,{provider:"codex",text:"secret task"})).value as {id: string};
    const done = (await post(port,"spawn",first.admin,{provider:"claude",text:"secret task"})).value as {id: string};
    finish[1](true,"secret result");
    await post(port,"link",first.admin,{id:a.id,peer:b.id});
    first.registry.send(undefined,a.id,"secret message");
    first.detach();
    expect(cancel).not.toHaveBeenCalled();
    const text = JSON.stringify(saved);
    for (const secret of ["secret",a.key,b.key,first.admin]) expect(text).not.toContain(secret);

    const second = make();
    expect(await listen(second,port)).toBe(port);
    expect((await post(port,"list",first.admin)).status).toBe(403);
    expect((await post(port,"inbox",a.key)).value).toEqual([]);
    const list = second.registry.list();
    expect(list.find(s => s.id === a.id)).toMatchObject({phase:"open",peers:[b.id],lost:1});
    expect(second.external()).toEqual([[b.id,{pid:process.pid,started:"now"}]]);
    expect(resumed.map(r => r.id).sort()).toEqual([running1.id,done.id].sort());
    resumed.find(r => r.id === done.id)!.finish(true,"again");
    expect(second.registry.result(undefined,done.id)).toMatchObject({phase:"completed",result:"again"});
    expect(second.registry.notifications()).toEqual([]);
    // Nobody can tell how this one ended. Do not call it a failure or repeat it.
    resumed.find(r => r.id === running1.id)!.finish(undefined,"");
    expect(second.registry.result(undefined,running1.id)).toMatchObject({phase:"unknown"});
    expect(finish).toHaveLength(2);
    expect((await post(port,"close",second.admin,{key:a.key})).status).toBe(200);
    expect((await post(port,"inbox",a.key)).status).toBe(403);
});

it("makes room for new agent sessions and does not call finished work lost", () => {
    const registry = createRegistry({id:randomUUID,now:() => 1,notify:vi.fn(),launch:() => vi.fn()});
    const parent = registry.open("claude");
    const child = registry.spawn(parent,"codex","work");
    registry.close(parent);
    for (let i=0;i<300;i++) registry.close(registry.open("claude"));
    // The finished parent of running work is kept, so the tree stays whole.
    expect(registry.list().map(s => s.id)).toEqual(expect.arrayContaining([parent,child]));
    expect(registry.list()).toHaveLength(256);

    const saved = {id:randomUUID(),provider:"codex" as const,phase:"completed" as const,retrieved:0,peers:[],job:true};
    const next = createRegistry({id:randomUUID,now:() => 1,notify:vi.fn(),launch:() => vi.fn(),
        resume:(_id,_provider,finish) => { finish(undefined,"CCC lost track"); return vi.fn(); }},[saved]);
    expect(next.result(undefined,saved.id)).toMatchObject({phase:"completed",result:"The result text is no longer available."});
});

it("builds commands from existing adapters and refuses unclear accounts and containers", () => {
    mkdirSync(join(home,"bin"));
    writeFileSync(join(home,"bin/codex"),"",{mode:0o755});
    vi.stubEnv("PATH",join(home,"bin"));
    const base = {provider:"codex" as const,cwd:home,profile:"default",port:4321,key:"k",entry:"/ccc/index.js"};
    const here = agentCommand({...base,environment:"local"});
    expect(here).toMatchObject({file:join(home,"bin/codex"),cwd:home,mode:"pty",env:{CCC_AGENT_URL:"http://127.0.0.1:4321",CCC_AGENT_KEY:"k"}});
    expect(() => agentCommand({...base,environment:"local",profile:"work"})).toThrow(expect.objectContaining({code:"unsupported"}));
    expect(() => agentCommand({...base,environment:"local",provider:"claude"})).toThrow(expect.objectContaining({code:"runtime-missing"}));
    const box = agentCommand({...base,environment:"docker",profile:"work",task:"go"});
    expect(box).toMatchObject({file:process.execPath,mode:"pipe",env:{CCC_PROFILE:"work"}});
    expect(box.args).toEqual(expect.arrayContaining(["/ccc/index.js","codex","exec","--json"]));

    const several = agentCommand({...base,environment:"local",folders:["/a b","/c"],prompt:"시작"});
    expect(several.args.slice(0,2)).toEqual(["--add-dir=/a b","--add-dir=/c"]);
    expect(several.args.at(-1)).toBe("시작");
    expect(() => agentCommand({...base,environment:"docker",folders:["/c"]})).toThrow(expect.objectContaining({code:"unsupported"}));

    const selectors = {} as PreparedDocker["invocation"]["selectors"];
    const invocation = {version:1,runtime:"podman",executable:"/x",transport:{},selectors} as unknown as PreparedDocker["invocation"];
    expect(() => dockerTerminal({invocation,containerId:"a".repeat(64),cwd:"/p"},randomUUID(),{})).toThrow(/Docker/);
    expect(terminalEnvironment("/p",{CCC_AGENT_KEY:"x",TMUX:"y",A:"1"})).toMatchObject({A:"1",PWD:"/p",LC_CTYPE:expect.stringContaining("UTF-8")});
    expect(terminalEnvironment("/p",{CCC_AGENT_KEY:"x",TMUX:"y"})).not.toHaveProperty("CCC_AGENT_KEY");
    expect(terminalEnvironment("/p",{LANG:"ko_KR.UTF-8"})).not.toHaveProperty("LC_CTYPE");
});

it.skipIf(process.platform === "win32")("starts explicit sessions once, keeps parents, and separates ending from completing", async () => {
    const projects = nativeProjects();
    for (const name of ["a","b"]) mkdirSync(join(home,name));
    const a = projects.open(join(home,"a")).project, b = projects.open(join(home,"b")).project;
    const container = vi.fn(() => { throw Error("not prepared"); });
    const sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:(): HostedProject | undefined => undefined,container});
    const handle = sessionApi({projects,owner,sessions,events:createEvents(Date.now,vi.fn()),changed:async () => undefined});
    const call = async (action: string, params: object) => { const {status,body} = await handle({action,...params}); return {status,...body as Record<string,unknown> & {id: string; code?: string; sessions: {id: string}[]}}; };
    const client = randomUUID();
    const base = {environment:"local",runtime:"shell",client,cols:80,rows:24};

    const requestId = randomUUID();
    const parent = await call("sessionStart",{...base,project:a.id,requestId});
    expect(parent).toMatchObject({status:200,project:a.id,refs:{checkouts:[a.checkouts[0].id],environment:"local",profile:"default",runtime:"shell"}});
    expect((await call("sessionStart",{...base,project:a.id,requestId})).id).toBe(parent.id);
    expect(await call("sessionStart",{...base,project:a.id,requestId,runtime:"codex"})).toMatchObject({status:409,code:"conflict"});
    expect(await call("sessionStart",{...base,project:a.id,requestId,profile:"work"})).toMatchObject({code:"conflict"});
    expect(await call("sessionStart",{...base,project:a.id,requestId,folder:"."})).toMatchObject({code:"conflict"});
    const child = await call("sessionStart",{...base,project:a.id,parent:parent.id,requestId:randomUUID()});
    expect(await call("sessionStart",{...base,project:b.id,parent:parent.id,requestId:randomUUID()})).toMatchObject({status:409,code:"invalid"});
    expect(await call("sessionStart",{...base,project:a.id,runtime:"claude",requestId:randomUUID()})).toMatchObject({code:"older-server"});
    expect((await call("sessionStart",{...base,project:a.id,environment:"docker",requestId:randomUUID()})).status).toBe(409);
    expect(await call("sessionStart",{...base,project:a.id,argv:["sh"],requestId:randomUUID()})).toMatchObject({code:"invalid"});
    expect(await call("sessionList",{project:randomUUID()})).toMatchObject({code:"unknown-project"});

    // One session may work in several folders of its project, never in one of another project.
    mkdirSync(join(home,"lib"));
    const lib = projects.connect(a.id,join(home,"lib")).checkouts[1].id;
    const wide = await call("sessionStart",{...base,project:a.id,checkouts:[lib],requestId:randomUUID()});
    expect(wide).toMatchObject({cwd:join(home,"a"),refs:{checkouts:[a.checkouts[0].id,lib]}});
    expect(await call("sessionStart",{...base,project:a.id,checkouts:[b.checkouts[0].id],requestId:randomUUID()})).toMatchObject({code:"unknown-checkout"});
    expect((await call("sessionStop",{project:a.id,id:wide.id,client})).status).toBe(200);

    const at = (id: string) => ({project:a.id,id,client});
    expect(await call("sessionComplete",{project:a.id,id:child.id,completed:true})).toMatchObject({completed:true,state:"running"});
    expect((await call("sessionStop",at(parent.id))).status).toBe(200);
    expect((await call("sessionList",{project:a.id})).sessions).toMatchObject([{id:child.id,parent:parent.id,state:"running",completed:true}]);
    expect((await call("sessionList",{project:b.id})).sessions).toEqual([]);
    expect(await call("sessionStop",{...at(child.id),project:b.id})).toMatchObject({code:"not-found"});
});
