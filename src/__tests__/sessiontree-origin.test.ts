// Who asked for a session, copies of conversations and pins, from the request down to what the terminal owner is asked for.
// Real sessions, delegation, coordinator and names. The terminal owner, the CLIs and the conversations are stand-ins: no process is started.
import { systemFolders } from "./helpers/programs.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Finish } from "../agent/ports/host.js";
import { createRegistry } from "../agent/application/registry.js";
import type { SavedSession } from "../agent/domain/session.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { sessionNames } from "../server/adapters/names.js";
import { readCoordinator, serverDirectory } from "../server/adapters/state.js";
import { createEvents } from "../server/application/events.js";
import { delegation } from "../server/composition/delegation.js";
import { createSessions, type HostedProject } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import { openTerminal, type OwnerClient } from "../terminal/adapters/owner-client.js";
import type { OwnerRequests } from "../terminal/adapters/protocol.js";
import { preparePrivateDirectory } from "../terminal/adapters/state.js";
import { Hold } from "../terminal/application/hold.js";
import { TerminalError, type SessionReferences } from "../terminal/domain/session.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

type Start = OwnerRequests["start"];
interface Listed {
    id: string;
    refs: SessionReferences;
    title: string;
    state: string;
    resumable?: true;
    parent?: string;
    origin?: string;
    forkOf?: string;
    pinned?: true;
    fork?: string;
    agent?: {job: boolean};
}
let home: string, project: string, earlier: boolean, open: {id: string; state: string; refs: SessionReferences; args: string[]}[], asked: Start[];
const talks = new Map<string,string>(), servers: (() => void)[] = [];
const owner = {leftovers:() => [],call:async (method: string, params: Start) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open};
    if (method === "forget") {
        open = open.filter(o => o.id !== params.id);
        return {};
    }
    if (method !== "start") throw new Error("Unexpected " + method);
    asked.push(params);
    // What the schema of an owner of the version before origins answers, before it starts anything.
    const isLater = ["origin","forkOf","startFolder","otherFolders"].some(name => name in params.refs);
    if (earlier && isLater) throw new TerminalError("bad-request","unrecognized key");
    const {id,refs,requestId,command,label} = params;
    if (!id) throw new Error("Nobody could find a start without an ID again.");
    const session = {id,project:params.project,requestId,refs,title:label + " 1",mode:command.mode ?? "pty",state:"running",pid:process.pid,args:command.args};
    open.push(session);
    return session;
}} as unknown as OwnerClient;

beforeEach(() => {
    home = temporaryHome(); open = []; asked = []; earlier = false; talks.clear();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    for (const folder of ["bin","app"]) mkdirSync(join(home,folder));
    for (const name of ["claude","codex","agy"]) {
        writeFileSync(join(home,"bin",name),"#!/bin/sh\n");
        chmodSync(join(home,"bin",name),0o755);
    }
    preparePrivateDirectory(serverDirectory());
    project = nativeProjects().open(join(home,"app")).project.id;
});
afterEach(() => {
    for (const stop of servers.splice(0)) stop();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

/** One server lifetime, joined like in user-server.ts. */
async function serve() {
    const report = (error: unknown) => { throw error; }, projects = nativeProjects(), events = createEvents(Date.now,report), client = randomUUID();
    const names = sessionNames({enabled:() => false,report});
    let host: HostedProject | undefined, port = 0;
    const accounts = {conversationsOf:(ids: string[]) => new Map([...talks].filter(([id]) => ids.includes(id)))} as never;
    const sessions = createSessions({projects,owner,entry:"/ccc.js",names,hosted:() => host,host:async () => host!,accounts:() => accounts});
    const work = delegation({projects,events,entry:"/ccc.js",client,sessions:() => sessions,accounts:() => accounts,started:() => undefined,report,names});
    const coordinator = work.coordinate(project,delegatedJobs(owner,project,client),readCoordinator(project),() => port);
    coordinator.server.listen(0,"127.0.0.1");
    await once(coordinator.server,"listening");
    ({port} = coordinator.server.address() as {port: number});
    host = {coordinator,port,watch:() => undefined};
    const stop = () => { coordinator.save(); coordinator.detach(); };
    servers.push(stop);
    const handle = sessionApi({projects,owner,sessions,events,changed:async () => undefined});
    /** A request of the page. */
    async function page(action: string, params: object = {}) {
        return (await handle({action,project,...params})).body as {id: string; code?: string; sessions: Listed[]};
    }
    const start = (runtime: string, more: object = {}) =>
        page("sessionStart",{environment:"local",runtime,client,requestId:randomUUID(),cols:80,rows:24,...more});
    const listed = async (id: string) => (await page("sessionList")).sessions.find(s => s.id === id)!;
    /** A tool call of an agent, with the key that its process got. */
    async function tool(key: string, name: string, args: object) {
        const response = await fetch("http://127.0.0.1:" + port + "/mcp",{method:"POST",
            headers:{Authorization:"Bearer " + key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
            body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
        const {result} = await response.json() as {result: {content: {text: string}[]; isError?: boolean}};
        expect(result.isError,result.content[0].text).toBeFalsy();
        return JSON.parse(result.content[0].text) as {id: string};
    }
    return {page,start,listed,tool,work:work.service(() => host,async () => host!),
        end() { servers.splice(servers.indexOf(stop),1); stop(); }};
}
const keyOf = (id: string) => asked.findLast(r => r.id === id)!.command.env.CCC_AGENT_KEY!;

it("records the user, the agent or a rule as the one who asked, by the way the request came in", async () => {
    const s = await serve(), shell = await s.start("shell"), parent = await s.start("claude");
    const terminal = await s.tool(keyOf(parent.id),"spawn_agent",{provider:"codex",task:"review",mode:"terminal"});
    const job = await s.tool(keyOf(parent.id),"spawn_agent",{provider:"codex",task:"review"});
    const rule = await s.work.start({requestId:randomUUID(),project,environment:"local",runtime:"codex",prompt:"go"});
    await vi.waitFor(() => expect(open).toHaveLength(5));
    const origins = [[shell.id,"user"],[parent.id,"user"],[terminal.id,"agent"],[job.id,"agent"],[rule.session,"automation"]];
    for (const [id,origin] of origins) {
        expect(open.find(o => o.id === id)!.refs.origin,origin).toBe(origin);
        expect(await s.listed(id)).toMatchObject({origin});
    }
    for (const id of [terminal.id,job.id]) expect(await s.listed(id)).toMatchObject({parent:parent.id});
    // Without the owner's record the page still knows which of them are tasks with a result.
    open = [];
    expect((await s.listed(job.id)).agent).toMatchObject({job:true});
    expect((await s.listed(terminal.id)).agent).toMatchObject({job:false});
});

it("copies a conversation with the documented command of each CLI, also from a copy, once per request", async () => {
    const s = await serve();
    for (const [runtime,command] of [["claude",(id: string) => ["--resume",id,"--fork-session"]],["codex",(id: string) => ["fork",id]]] as const) {
        const original = await s.start(runtime);
        expect(await s.listed(original.id)).toMatchObject({fork:"unknown"});
        expect(await s.start(runtime,{forkOf:original.id})).toMatchObject({code:"conversation-unknown"});
        talks.set(original.id,randomUUID());
        expect(await s.listed(original.id)).toMatchObject({fork:"ready"});
        const requestId = randomUUID(), copy = await s.start(runtime,{forkOf:original.id,requestId});
        expect(open.at(-1)!.args.slice(-command("").length)).toEqual(command(talks.get(original.id)!));
        expect(await s.listed(copy.id)).toMatchObject({origin:"user",forkOf:original.id});
        const count = open.length;
        expect((await s.start(runtime,{forkOf:original.id,requestId})).id).toBe(copy.id);
        // The copy has a conversation of its own.
        talks.set(copy.id,randomUUID());
        expect(await s.start(runtime,{forkOf:copy.id,requestId})).toMatchObject({code:"conflict"});
        expect(open).toHaveLength(count);
        const second = await s.start(runtime,{forkOf:copy.id});
        expect(open.at(-1)!.args.slice(-command("").length)).toEqual(command(talks.get(copy.id)!));
        expect(await s.listed(second.id)).toMatchObject({forkOf:copy.id});
    }
});

it("refuses to copy what no CLI command can copy, and starts nothing for it", async () => {
    const s = await serve(), other = await s.start("antigravity"), shell = await s.start("shell"), claude = await s.start("claude");
    for (const {id} of [other,claude]) talks.set(id,randomUUID());
    expect(await s.listed(other.id)).toMatchObject({fork:"unsupported"});
    expect(await s.listed(shell.id)).not.toHaveProperty("fork");
    for (const [runtime,more] of [["antigravity",{forkOf:other.id}],["shell",{forkOf:shell.id}],["codex",{forkOf:claude.id}],
        ["claude",{forkOf:claude.id,resumeOf:claude.id}]] as const)
        expect(await s.start(runtime,more),runtime).toMatchObject({code:"unsupported"});
    expect(await s.start("claude",{forkOf:randomUUID()})).toMatchObject({code:"conversation-unknown"});
    expect(open).toHaveLength(3);
});

it("keeps origin, copy and pin over a server change", async () => {
    const first = await serve(), parent = await first.start("claude");
    talks.set(parent.id,randomUUID());
    const copy = await first.start("claude",{forkOf:parent.id});
    const child = await first.tool(keyOf(parent.id),"spawn_agent",{provider:"codex",task:"review",mode:"terminal"});
    await first.page("sessionPin",{session:child.id,pinned:true});
    first.end();
    const second = await serve();
    expect(await second.listed(copy.id)).toMatchObject({origin:"user",forkOf:parent.id});
    expect(await second.listed(child.id)).toMatchObject({origin:"agent",pinned:true});
    await second.page("sessionPin",{session:child.id,pinned:false});
    expect(await second.listed(child.id)).not.toHaveProperty("pinned");
    expect(await second.page("sessionPin",{session:randomUUID(),pinned:true})).toMatchObject({code:"not-found"});
});

it("keeps copies, children and their names when the session that they came from ended and was removed", async () => {
    const first = await serve(), parent = await first.start("claude");
    talks.set(parent.id,randomUUID());
    await first.page("sessionRename",{session:parent.id,title:"결제 오류"});
    const child = await first.tool(keyOf(parent.id),"spawn_agent",{provider:"codex",task:"review",mode:"terminal"});
    await first.page("sessionRename",{session:child.id,title:"검토"});
    open.find(o => o.id === parent.id)!.state = "exited";
    // An ended session can be continued and copied until it is removed.
    expect(await first.listed(parent.id)).toMatchObject({state:"exited",title:"결제 오류",resumable:true,fork:"ready"});
    const copy = await first.start("claude",{forkOf:parent.id});
    const count = open.length;
    await first.page("sessionForget",{id:parent.id});
    expect(await first.start("claude",{forkOf:parent.id})).toMatchObject({code:"conversation-unknown"});
    expect(open).toHaveLength(count - 1);
    first.end();
    for (const s of [first,await serve()]) {
        expect(await s.listed(parent.id)).toBeUndefined();
        expect(await s.listed(copy.id)).toMatchObject({state:"running",origin:"user",forkOf:parent.id});
        expect(await s.listed(child.id)).toMatchObject({state:"running",title:"검토",origin:"agent",parent:parent.id});
    }
});

it("keeps what a terminal owner of an earlier version refuses, also for a shell and over a server change", async () => {
    earlier = true;
    const first = await serve(), parent = await first.start("claude");
    talks.set(parent.id,randomUUID());
    mkdirSync(join(home,"lib"));
    const lib = nativeProjects().connect(project,join(home,"lib")).checkouts[1].id;
    const shell = await first.start("shell",{parent:parent.id,checkouts:[lib]}), copy = await first.start("claude",{forkOf:parent.id});
    expect(open.map(o => o.id)).toEqual([parent.id,shell.id,copy.id]);
    for (const {refs} of open) expect(Object.keys(refs)).not.toEqual(expect.arrayContaining(["origin"]));
    // Also for a job, which starts in another way.
    const job = await first.tool(keyOf(parent.id),"spawn_agent",{provider:"codex",task:"review"});
    await vi.waitFor(() => expect(open).toHaveLength(4));
    first.end();
    const second = await serve();
    const app = nativeProjects().resolve(project).startFolder;
    for (const {id} of [parent,shell,job]) expect((await second.listed(id)).refs.startFolder).toEqual(app);
    expect((await second.listed(shell.id)).refs.otherFolders).toEqual([nativeProjects().resolve(project,lib).startFolder]);
    expect(await second.listed(shell.id)).toMatchObject({origin:"user",parent:parent.id});
    expect(await second.listed(copy.id)).toMatchObject({origin:"user",forkOf:parent.id});
});

it("repeats a start only for an earlier owner that refused the new fields, and leaves every other failure as it is", async () => {
    const refs = {checkouts:[],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"}, without = vi.fn();
    const request = (more: object = {}) => ({project,id:"s",client:"c",refs:{...refs,...more}}) as unknown as Start;
    const opened = vi.fn(), never = vi.fn();
    const send = (used: unknown, params: Start) => Hold.during(async hold => {
        hold.take({opened,never});
        return openTerminal({call:used,leftovers:() => []} as never,params as never,hold,without);
    });
    const failing = (error: Error) => vi.fn(async (method: string) => {
        // Whether it was opened after all is not the question here.
        if (method === "opened") throw new TerminalError("closing","");
        throw error;
    });
    const refused = new TerminalError("bad-request","unrecognized key");
    const call = vi.fn().mockRejectedValueOnce(refused).mockResolvedValueOnce({id:"s"});
    expect(await send(call,request({origin:"user",forkOf:"f"}))).toEqual({id:"s"});
    // The refusal of the first attempt settles nothing.
    expect(opened).toHaveBeenCalledExactlyOnceWith({id:"s"});
    expect(never).not.toHaveBeenCalled();
    expect(call.mock.calls.map(([,params]) => params.refs)).toEqual([{...refs,origin:"user",forkOf:"f"},refs]);
    expect(without).toHaveBeenCalledOnce();
    // Nothing was left out, so the owner means something else.
    for (const [error,params] of [[refused,request()],[new TerminalError("unconfirmed","lost"),request({origin:"user"})],
        [new TypeError("defect"),request({origin:"user"})],[new TerminalError("unconfirmed","lost"),{project} as unknown as Start]] as const) {
        const once = failing(error);
        await expect(send(once,params)).rejects.toBe(error);
        expect(once.mock.calls.filter(([method]) => method === "start")).toHaveLength(1);
    }
    expect(without.mock.calls).toEqual([[{origin:"user",forkOf:"f"}]]);
});

it("says that the text of a finished task is still being read, until it is there", () => {
    let read: Finish | undefined;
    const job: SavedSession = {id:"j",provider:"codex",phase:"completed",retrieved:0,peers:[],job:true}, fact = vi.fn();
    const registry = createRegistry({id:randomUUID,now:Date.now,launch:() => () => undefined,notify:() => undefined,fact,
        resume:(_id: string, _provider: string, finish: Finish) => { read = finish; return () => undefined; }} as never,[job]);
    expect(registry.result(undefined,"j")).toEqual({id:"j",provider:"codex",phase:"completed",result:undefined,reading:true});
    read!(true,"THE ANSWER");
    expect(registry.result(undefined,"j")).toEqual({id:"j",provider:"codex",phase:"completed",result:"THE ANSWER"});
    expect(fact).toHaveBeenCalledWith({kind:"session",id:"j"});
});
