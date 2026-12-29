import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { _setRuntimeInfoForTest } from "../container-runtime.js";
import { claimContainer } from "../server/adapters/environments.js";
import { sessionLockLiveness } from "../session-lock-liveness.js";
import { coordinator, parseCoordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import type { Finish } from "../agent/ports/host.js";
import { dockerTerminal } from "../execution/adapters/docker-terminal.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRegistry } from "../agent/application/registry.js";
import { PluginError } from "../plugin/domain/index.js";
import { CccError } from "../failure/domain/index.js";
import { createEvents } from "../server/application/events.js";
import { agentCommand } from "../server/composition/agent-start.js";
import { createSessions, type HostedProject } from "../server/composition/sessions.js";
import { ServerError } from "../server/adapters/errors.js";
import { createOperations, nobodyCanTell, type OperationRecord, type Reconcile } from "../server/application/operations.js";
import { nativeOperations, operationErrors } from "../server/composition/operations.js";
import { sessionApi } from "../server/presentation/api.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { mayHaveHappened, TerminalError } from "../terminal/domain/session.js";
import { terminalEnvironment } from "../terminal/adapters/shell.js";
import { systemFolders } from "./helpers/programs.js";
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

it("makes room for new agent sessions and does not call finished work lost", async () => {
    const registry = createRegistry({id:randomUUID,now:() => 1,notify:vi.fn(),launch:() => vi.fn()});
    const parent = registry.open("claude");
    const child = await registry.adopt(parent,{provider:"codex",task:"work"});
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

it("carries out an operation once, and never while another living process may be doing it", async () => {
    const records: OperationRecord[] = [];
    const errors = {conflict:() => Error("conflict"),forgotten:() => Error("forgotten"),unconfirmed:() => Error("unconfirmed"),repeat:({message}: {message?: string}) => Error(message),
        refusal:(error: unknown) => ({code:"failed",message:(error as Error).message,kind:"outside" as const}),unclear:(error: unknown) => error as Error};
    const alive = new Set([1,2,3]);
    const make = (pid: number) => createOperations({update:change => change(records),dropped:new Set<string>()},() => 1,errors,{pid},e => alive.has(e.pid));
    let finish = (_value: string) => {};
    const write = vi.fn(() => new Promise<string>(done => { finish = done; }));
    const first = make(1).run("a","push",write,nobodyCanTell);
    const reconcile = vi.fn(async () => "not-done" as const);
    await expect(make(2).run("a","push",write,reconcile)).rejects.toThrow("unconfirmed");
    expect(reconcile).not.toHaveBeenCalled();
    await expect(make(2).run("a","other",write,nobodyCanTell)).rejects.toThrow("conflict");
    finish("done");
    expect(await first).toBe("done");
    expect(await make(2).run("a","push",write,nobodyCanTell)).toBe("done");
    expect(write).toHaveBeenCalledTimes(1);

    // The process ended without a result. Exactly one successor may look and go on.
    void make(1).run("b","push",write,nobodyCanTell);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    alive.delete(1);
    await expect(make(2).run("b","push",write,nobodyCanTell)).rejects.toThrow("unconfirmed");
    await expect(make(3).run("b","push",write,reconcile)).rejects.toThrow("unconfirmed");
    const retry = make(2).run("b","push",async () => "again",reconcile);
    expect(await retry).toBe("again");
});

it("tries a refused request again only if its cause can pass and somebody can look what happened", async () => {
    const operations = nativeOperations(), notDone = async () => "not-done" as const;
    async function twice(code: string, reconcile: Reconcile<string> = nobodyCanTell) {
        const id = randomUUID(), write = vi.fn(async () => "done").mockRejectedValueOnce(new ServerError(code,"refused"));
        const run = () => operations.run(id,"copy",write,reconcile).catch((error: {code?: string}) => error.code);
        return [await run(),await run(),await run(),write.mock.calls.length];
    }
    expect(await twice("busy",notDone)).toEqual(["busy","done","done",2]);
    expect(await twice("folder-missing",notDone)).toEqual(["folder-missing","done","done",2]);
    expect(await twice("busy",async () => ({result:"found"}))).toEqual(["busy","found","found",1]);
    // Nobody can tell, or the same request can never work: the refusal stays the answer.
    expect(await twice("busy")).toEqual(["busy","busy","busy",1]);
    expect(await twice("busy",async () => undefined)).toEqual(["busy","busy","busy",1]);
    expect(await twice("branch-exists",notDone)).toEqual(["branch-exists","branch-exists","branch-exists",1]);
    expect(await twice("failed",notDone)).toEqual(["failed","failed","failed",1]);
});

it("counts a write as failed only if its error says for certain that nothing was done", async () => {
    const operations = nativeOperations();
    async function repeated(error: Error, reconcile: Reconcile<string>) {
        const id = randomUUID(), write = vi.fn(async () => "done").mockRejectedValueOnce(error);
        const run = () => operations.run(id,"push",write,reconcile).catch((error: {code?: string}) => error.code ?? error.constructor.name);
        return [await run(),await run(),write.mock.calls.length];
    }
    const open = [new TerminalError("closing","x"),new PluginError("unconfirmed","x"),new TypeError("x"),new CccError("internal","x"),new CccError("refused","x",{kind:"unsure"})];
    for (const error of open) {
        const first = error instanceof TypeError ? "TypeError" : (error as CccError).code;
        expect(await repeated(error,nobodyCanTell)).toEqual([first,"unconfirmed",1]);
        expect(await repeated(error,async () => ({result:"found"}))).toEqual([first,"found",1]);
        expect(await repeated(error,async () => "not-done")).toEqual([first,"done",2]);
    }
    // The request never left this server.
    expect(await repeated(new TerminalError("owner-unresponsive","x"),nobodyCanTell)).toEqual(["owner-unresponsive","owner-unresponsive",1]);
    expect([new TerminalError("owner-unresponsive","x"),new TerminalError("closing","x"),new TerminalError("unconfirmed","x"),new Error("x")].map(mayHaveHappened)).toEqual([false,true,true,false]);
});

it("answers what happened to a write also if the disk is full or nobody can look now", async () => {
    let disk = "[]", full = false;
    const noSpace = () => Object.assign(new Error("no space"),{code:"ENOSPC"});
    const store = {update<T>(change: (records: OperationRecord[]) => T): T {
        const records = JSON.parse(disk) as OperationRecord[], result = change(records), text = JSON.stringify(records);
        if (text !== disk && full) throw noSpace();
        disk = text;
        return result;
    },dropped:new Set<string>()};
    const operations = createOperations(store,() => 1,operationErrors,{pid:1},() => true);
    const write = vi.fn(async () => { full = true; return "done"; });
    expect(await operations.run("a","push",write,nobodyCanTell)).toBe("done");
    expect(await operations.run("a","push",write,nobodyCanTell)).toBe("done");
    full = false;
    expect(await operations.run("a","push",write,nobodyCanTell)).toBe("done");
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(disk)).toMatchObject([{id:"a",state:"done",result:"done"}]);

    // A full disk in the middle of the write, and a look that is refused, say nothing about the write.
    const broken = async () => { throw noSpace(); }, refusedLook = async () => { throw new ServerError("git-slow","x"); };
    await expect(operations.run("b","push",broken,refusedLook)).rejects.toMatchObject({kind:"unsure"});
    await expect(operations.run("b","push",broken,refusedLook)).rejects.toMatchObject({kind:"unsure"});
    full = true;
    await expect(createOperations(store,() => 1,operationErrors,{pid:2},() => false).run("b","push",broken,refusedLook)).rejects.toMatchObject({kind:"unsure"});
    full = false;

    // A code that only a plugin knows keeps its kind.
    const own = async () => { throw new PluginError("code-of-an-plugin","x"); };
    for (let i = 0; i < 2; i++) await expect(operations.run("c","push",own,nobodyCanTell)).rejects.toMatchObject({code:"code-of-an-plugin",kind:"outside"});
});

it("lets only one of two servers go on if the third ends while they look at it", async () => {
    const records: OperationRecord[] = [];
    let looks = 0;
    // Alive when a server reads the record, gone a moment later.
    const make = (pid: number, lives: () => boolean) => createOperations({update:change => change(records),dropped:new Set<string>()},() => 1,operationErrors,{pid},lives);
    void make(1,() => true).run("a","push",() => new Promise(() => {}),nobodyCanTell);
    const write = vi.fn(async () => "done"), notDone = async () => "not-done" as const;
    const late = make(2,() => looks++ === 0).run("a","push",write,notDone).catch((error: {code?: string}) => error.code);
    const next = make(3,() => false).run("a","push",write,notDone);
    expect([await late,await next]).toEqual(["unconfirmed","done"]);
    expect(write).toHaveBeenCalledTimes(1);
});

it("stores and repeats no text of an unexpected failure", async () => {
    const operations = nativeOperations();
    const id = randomUUID();
    const push = async () => { throw Object.assign(new Error("Command failed: git push https://user:SECRET@host"),{code:128}); };
    await expect(operations.run(id,"push",push,nobodyCanTell)).rejects.toThrow("SECRET");
    await expect(operations.run(id,"push",push,nobodyCanTell)).rejects.toMatchObject({code:"unconfirmed",message:expect.not.stringContaining("SECRET")});
    expect(readFileSync(join(home,".ccc/server/operations/records.json"),"utf8")).not.toContain("SECRET");
});

it("recognises the claim of a web shell from every locale and time zone", async () => {
    if (process.platform === "win32") return;
    vi.stubEnv("LC_ALL","ko_KR.UTF-8");
    vi.stubEnv("TZ","Asia/Seoul");
    const session = randomUUID();
    await claimContainer(home,undefined,process.pid,session);
    const claim = readFileSync(join(home,".ccc/run/locks",readdirSync(join(home,".ccc/run/locks")).find(f => f.includes(session))!),"utf8");
    vi.stubEnv("LC_ALL","C");
    vi.stubEnv("TZ","America/New_York");
    expect(sessionLockLiveness(claim)).toBe("active");
    expect(sessionLockLiveness(claim.replace(/"utc:[^"]*"/,'"utc:Mon Jan 1 00:00:00 2001"').replace(/"linux:[^"]*"/,'"linux:1"'))).toBe("stale");
});

it("builds commands from existing adapters and refuses unclear accounts and containers", () => {
    // This computer may have no container program.
    _setRuntimeInfoForTest({runtime:"docker"});
    const codex = join(home,"codex");
    const base = {provider:"codex" as const,cwd:home,profile:"default",port:4321,key:"k",entry:"/ccc/index.js",program:{file:codex,args:[]}};
    const here = agentCommand({...base,environment:"local"});
    // Codex starts through the program that also lets CCC add messages.
    expect(here).toMatchObject({file:process.execPath,args:expect.arrayContaining([expect.stringMatching(/codex-link[\\/]run\.mjs$/),codex]),cwd:home,mode:"pty",env:{CCC_AGENT_URL:"http://127.0.0.1:4321",CCC_AGENT_KEY:"k"}});
    expect(() => agentCommand({...base,environment:"local",profile:"work"})).toThrow(expect.objectContaining({code:"unsupported"}));
    const box = agentCommand({...base,environment:"docker",profile:"work",task:"go"});
    expect(box).toMatchObject({file:process.execPath,mode:"pipe",env:{CCC_PROFILE:"work",CCC_ENDS_WHEN_ASKED:"1"}});
    expect(agentCommand({...base,environment:"docker"}).env).not.toHaveProperty("CCC_ENDS_WHEN_ASKED");
    expect(box.env).not.toHaveProperty("CCC_LINKED_CODEX");
    expect(agentCommand({...base,environment:"docker",profile:"work"}).env).toMatchObject({CCC_LINKED_CODEX:expect.stringMatching(/^\/home\/ccc\/\.codex\/ccc-link\/[0-9a-f]{16}\/run\.mjs$/)});
    expect(box.args).toEqual(expect.arrayContaining(["/ccc/index.js","codex","exec","--json"]));

    const several = agentCommand({...base,environment:"local",folders:["/a b","/c"],prompt:{text:"시작",mode:"terminal"}});
    expect(several.args.slice(2,4)).toEqual(["--add-dir=/a b","--add-dir=/c"]);
    expect(several.args.at(-1)).toBe("시작");
    expect(() => agentCommand({...base,environment:"docker",folders:["/c"]})).toThrow(expect.objectContaining({code:"unsupported"}));

    // A plugin is reached through the coordinator, on this computer and from a container.
    expect(agentCommand({...base,environment:"local",plugins:["notes"]}).args).toContain('mcp_servers.notes.url="http://127.0.0.1:4321/plugin/notes"');
    expect(agentCommand({...base,environment:"docker",provider:"claude",plugins:["notes"]}).args.join(" ")).toMatch(/"notes":\{"type":"http","url":"http:\/\/[\w.]+:4321\/plugin\/notes"/);

    const selectors = {} as PreparedDocker["invocation"]["selectors"];
    const invocation = {version:1,runtime:"podman",executable:"/x",transport:{},selectors} as unknown as PreparedDocker["invocation"];
    expect(() => dockerTerminal({invocation,containerId:"a".repeat(64),cwd:"/p"},randomUUID(),{})).toThrow(/Docker/);
    expect(terminalEnvironment("/p",{CCC_AGENT_KEY:"x",TMUX:"y",A:"1"})).toMatchObject({A:"1",PWD:"/p",...(process.platform === "win32" ? {} : {LC_CTYPE:expect.stringContaining("UTF-8")})});
    expect(terminalEnvironment("/p",{CCC_AGENT_KEY:"x",TMUX:"y"})).not.toHaveProperty("CCC_AGENT_KEY");
    expect(terminalEnvironment("/p",{LANG:"ko_KR.UTF-8"})).not.toHaveProperty("LC_CTYPE");
});

it.skipIf(process.platform === "win32")("starts explicit sessions once, keeps parents, and separates ending from completing", async () => {
    const projects = nativeProjects();
    for (const name of ["a","b"]) mkdirSync(join(home,name));
    const a = projects.open(join(home,"a")).project, b = projects.open(join(home,"b")).project;
    const container = vi.fn(() => { throw new ServerError("environment-not-ready","not prepared"); });
    const sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:(): HostedProject | undefined => undefined,async host(): Promise<HostedProject> { throw new ServerError("older-server",""); },container});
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
    expect(await call("sessionStart",{...base,project:b.id,parent:parent.id,requestId:randomUUID()})).toMatchObject({status:400,code:"invalid"});
    mkdirSync(join(home,"bin"));
    writeFileSync(join(home,"bin/claude"),"",{mode:0o755});
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    expect(await call("sessionStart",{...base,project:a.id,runtime:"claude",requestId:randomUUID()})).toMatchObject({code:"older-server"});
    expect((await call("sessionStart",{...base,project:a.id,environment:"docker",requestId:randomUUID()})).status).toBe(409);
    expect(await call("sessionStart",{...base,project:a.id,argv:["sh"],requestId:randomUUID()})).toMatchObject({status:500,code:"bad-request"});
    expect(await call("sessionList",{project:randomUUID()})).toMatchObject({code:"unknown-project"});

    // One session may work in several folders of its project, never in one of another project.
    mkdirSync(join(home,"lib"));
    const lib = projects.connect(a.id,join(home,"lib")).checkouts[1].id;
    const wide = await call("sessionStart",{...base,project:a.id,checkouts:[lib],requestId:randomUUID()});
    expect(wide).toMatchObject({cwd:join(home,"a"),refs:{checkouts:[a.checkouts[0].id,lib]}});
    expect(await call("sessionStart",{...base,project:a.id,checkouts:[b.checkouts[0].id],requestId:randomUUID()})).toMatchObject({code:"unknown-checkout"});
    expect((await call("sessionStop",{project:a.id,id:wide.id,client})).status).toBe(200);

    // The label of a shell and the account that `ccc` uses inside it must agree.
    const work = await call("sessionStart",{...base,project:a.id,profile:"work",requestId:randomUUID()});
    await call("sessionInput",{project:a.id,id:work.id,client,data:"echo \"P=[$CCC_PROFILE]\"\r"});
    await vi.waitFor(async () => expect((await handle({action:"sessionRead",project:a.id,id:work.id,client,after:0})).body).toMatchObject({data:expect.stringContaining("P=[work]")}));
    await call("sessionStop",{project:a.id,id:work.id,client});

    const at = (id: string) => ({project:a.id,id,client});
    expect(await call("sessionComplete",{project:a.id,id:child.id,completed:true})).toMatchObject({completed:true,state:"running"});
    expect((await call("sessionStop",at(parent.id))).status).toBe(200);
    // Ended sessions keep their place and output until the user removes them.
    expect((await call("sessionList",{project:a.id})).sessions.find(s => s.id === parent.id)).toMatchObject({state:"exited"});
    for (const id of [wide.id,work.id,parent.id]) expect((await call("sessionForget",{project:a.id,id})).status).toBe(200);
    expect(await call("sessionForget",{project:a.id,id:child.id})).toMatchObject({code:"invalid"});
    expect((await call("sessionList",{project:a.id})).sessions).toMatchObject([{id:child.id,parent:parent.id,state:"running",completed:true}]);
    expect((await call("sessionList",{project:b.id})).sessions).toEqual([]);
    expect(await call("sessionStop",{...at(child.id),project:b.id})).toMatchObject({code:"not-found"});
});

it("sessionSeen clears terminal program.state when agent activity is absent and projectRename publishes changes", async () => {
    mkdirSync(join(home,"proj"),{recursive:true});
    const projects = nativeProjects(), {project} = projects.open(join(home,"proj"));
    const events = createEvents(Date.now,vi.fn());
    const published: string[] = [];
    const ownerCalls: {method: string; params: unknown}[] = [];
    const fakeOwner = {
        call:async (method: string, params: unknown) => {
            ownerCalls.push({method,params});
            if (method === "list") return {sessions:[
                {id:"11111111-1111-4111-8111-111111111111",state:"running",program:{state:"done",since:1}},
                {id:"22222222-2222-4222-8222-222222222222",state:"running",program:{state:"working",since:1}},
            ]};
            return {};
        },
        close() {},
    } as unknown as OwnerClient;
    let seenResult = false;
    const fakeAgents = {list:() => [{id:"11111111-1111-4111-8111-111111111111"}],seen:vi.fn(() => seenResult),typed:vi.fn()};
    const fakeSessions = {list:async () => ({sessions:[]})} as unknown as ReturnType<typeof createSessions>;
    const handle = sessionApi({projects,owner:fakeOwner,sessions:fakeSessions,events,agents:() => fakeAgents as never,changed:async () => { published.push("changed"); }});

    // projectRename publishes change.
    const renamed = await handle({action:"projectRename",project:project.id,name:"새 이름"});
    expect(renamed.status).toBe(200);
    expect(published).toEqual(["changed"]);

    // Agent exists in registry, seen() returns false (restarted without activity) + terminal program.state === "done" -> calls owner.seen & publishes session.seen.
    const seq0 = events.since(0).sequence;
    expect((await handle({action:"sessionSeen",project:project.id,session:"11111111-1111-4111-8111-111111111111"})).status).toBe(200);
    expect(ownerCalls.filter(c => c.method === "seen")).toHaveLength(1);
    expect(events.since(seq0).events.some(e => e.type === "session.seen")).toBe(true);

    // Agent seen() returns true AND terminal still has stale program.state === "done" -> clears owner too without duplicate session.seen.
    ownerCalls.length = 0;
    seenResult = true;
    const seqDup = events.since(0).sequence;
    expect((await handle({action:"sessionSeen",project:project.id,session:"11111111-1111-4111-8111-111111111111"})).status).toBe(200);
    expect(ownerCalls.filter(c => c.method === "seen")).toHaveLength(1);
    expect(events.since(seqDup).events.some(e => e.type === "session.seen")).toBe(false);

    // Shell with program.state === "working" -> does NOT call owner.seen or emit session.seen.
    ownerCalls.length = 0;
    const seq1 = events.since(0).sequence;
    expect((await handle({action:"sessionSeen",project:project.id,session:"22222222-2222-4222-8222-222222222222"})).status).toBe(200);
    expect(ownerCalls.filter(c => c.method === "seen")).toHaveLength(0);
    expect(events.since(seq1).events.some(e => e.type === "session.seen")).toBe(false);
});
