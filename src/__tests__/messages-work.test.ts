import { systemFolders } from "./helpers/programs.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preparedContainerVariable } from "../environment/domain/environment.js";
import { nativeProjects } from "../project/composition/native.js";
import { busySessions } from "../repository/composition/working-copies.js";
import { delegatedJobs, sessionEnd } from "../server/adapters/jobs.js";
import { readCoordinator, saveCoordinator, serverDirectory } from "../server/adapters/state.js";
import { createEvents, type ServerEvent } from "../server/application/events.js";
import { delegation } from "../server/composition/delegation.js";
import { createSessions, type HostedProject } from "../server/composition/sessions.js";
import type { AccountService, Work } from "../server/presentation/services.js";
import { ownerClient, type OwnerClient, type OwnerReplies } from "../terminal/adapters/owner-client.js";
import { preparePrivateDirectory } from "../terminal/adapters/state.js";
import { TerminalError, UnansweredRequest } from "../terminal/domain/session.js";
import { alive, gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";

// Where a container reaches this computer depends on the engine, which these tests do without.
vi.mock("../docker.js",async original => ({...await original<object>(),isDockerDesktop:() => false}));

// A real terminal owner, real processes and the real coordinator. The CLI is a stand-in, and so are the container and the accounts.
let home: string, project: string, checkout: string, more: string;
const servers: {stop(): void}[] = [];
/** Without an app server, like an earlier Codex, so it starts as it always did. A single word comes with an empty line before it, which keeps it from being a command. */
const standIn = `const fs=require("node:fs"),args=process.argv.slice(2),text=args.at(-1).trim();
if(args[0]==="app-server")process.exit(2);
fs.appendFileSync(process.env.HOME+"/runs",JSON.stringify({args,cwd:process.cwd(),pid:process.pid,env:process.env})+"\\n");
const end=()=>{if(args.includes("-p"))return console.log(JSON.stringify({result:"answer: "+text}));console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"answer: "+text}}));};
if(text.includes("fail"))process.exit(3);
if(text.includes("hold")){const t=setInterval(()=>{if(fs.existsSync(process.env.HOME+"/go")){clearInterval(t);end();}},20);}else end();`;
const runs = () => existsSync(join(home,"runs")) ? readFileSync(join(home,"runs"),"utf8").trim().split("\n").map(line => JSON.parse(line) as {args: string[]; cwd: string; pid: number; env: Record<string,string>}) : [];
const install = () => { for (const name of ["codex","agy"]) writeFileSync(join(home,"bin",name),"#!" + process.execPath + "\n" + standIn,{mode:0o755}); };

beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    for (const folder of ["bin","app/sub","lib"]) mkdirSync(join(home,folder),{recursive:true});
    install();
    writeFileSync(join(home,"entry.cjs"),standIn);
    preparePrivateDirectory(serverDirectory());
    const projects = nativeProjects(), {project:opened} = projects.open(join(home,"app"));
    projects.trust(opened.id,true);
    project = opened.id; checkout = opened.checkouts[0].id;
    more = projects.connect(project,join(home,"lib")).checkouts[1].id;
});
afterEach(async () => {
    for (const s of servers.splice(0)) s.stop();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

/** One server lifetime, joined like in user-server.ts. */
async function server(accounts?: Pick<AccountService,"assign">, change: (owner: OwnerConnection) => OwnerClient = o => o) {
    const owner = ownerClient({launcher}), client = randomUUID(), events = createEvents(Date.now,e => { throw e; }), seen: ServerEvent[] = [], projects = nativeProjects(), used = change(owner);
    events.subscribe(e => { seen.push(e); });
    const claim = vi.fn(async () => undefined), container = vi.fn((_root: string, cwd: string) => ({invocation:{} as never,containerId:"c".repeat(64),cwd}));
    let host: HostedProject | undefined;
    const hosting = async () => host!;
    const published = ({id,requestId,refs:{runtime,checkouts,parent}}: OwnerReplies["start"]) =>
        events.publish({type:"session.started",project,session:id,data:{runtime,checkouts,...(requestId ? {requestId} : {}),...(parent ? {parent} : {})}});
    const sessions = createSessions({projects,owner:used,entry:join(home,"entry.cjs"),hosted:() => host,host:hosting,container,claim,started:published});
    const jobs = delegatedJobs(used,project,client);
    const work = delegation({projects,events,entry:join(home,"entry.cjs"),client,sessions:() => sessions,accounts:() => accounts as AccountService | undefined,container,usualProfile:() => "usual",
        started(session) {
            published(session);
            void sessionEnd(used,project,session.id).then(end => { if (end) events.publish({type:"session.ended",project,session:session.id}); });
        },report:e => { throw e; }});
    let port = 0;
    const coordinator = work.coordinate(project,jobs,readCoordinator(project),() => port);
    coordinator.server.listen(0,"127.0.0.1");
    await once(coordinator.server,"listening");
    port = (coordinator.server.address() as {port: number}).port;
    host = {coordinator,port,watch:session => void sessionEnd(used,project,session).then(end => { if (end) coordinator.close(session,end.known ? "closed" : "unknown"); })};
    coordinator.save();
    const own = {stop() { coordinator.detach(); owner.close(); }};
    servers.push(own);
    return {service:work.service(() => host,hosting),sessions,coordinator,owner:used,seen,claim,container,client,stop() { servers.splice(servers.indexOf(own),1); own.stop(); }};
}
/** Work without a terminal: Antigravity has no tool to report with. agent-task.test.ts has the other CLIs. */
const work = (extra: Partial<Work> = {}): Work => ({requestId:randomUUID(),project,environment:"local",runtime:"antigravity",prompt:"/do AB-1; $(x)",...extra});

it.skipIf(process.platform === "win32")("runs work without a parent once, in its folders, and returns the final answer", async () => {
    const s = await server(), request = work({folder:"sub",checkouts:[more]});
    const [first,again] = await Promise.all([s.service.start(request),s.service.start(request)]);
    expect(again).toEqual(first);
    expect(await s.service.wait(project,first.session)).toEqual({state:"completed",answer:"answer: " + request.prompt});
    await expect(s.service.start({...request,prompt:"other"})).rejects.toMatchObject({code:"conflict"});
    await expect(s.service.start({...request,checkouts:[]})).rejects.toMatchObject({code:"conflict"});
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({cwd:join(home,"app/sub"),args:expect.arrayContaining(["-p","--add-dir=" + join(home,"lib")])});
    expect(runs()[0].args.at(-1)).toBe(request.prompt);
    // Rules find by these fields what they started themselves.
    expect(s.seen.filter(e => e.type === "session.started")).toMatchObject([{project,session:first.session,data:{runtime:"antigravity",checkouts:[checkout,more],requestId:request.requestId}}]);
    expect(await s.service.find(project,request.requestId)).toBe(first.session);
    expect(await s.service.find(project,randomUUID())).toBeUndefined();
    await s.service.cancel(project,first.session); // over: nothing to do
    const failed = await s.service.start(work({prompt:"fail"}));
    expect(await s.service.wait(project,failed.session)).toEqual({state:"failed",reason:expect.any(String)});
    for (const prompt of ["-x"," ","a\0b","x".repeat(32769)]) await expect(s.service.start(work({prompt}))).rejects.toMatchObject({code:"invalid"});
    expect(JSON.stringify(readCoordinator(project))).not.toContain("AB-1");
    await expect(s.service.outcome(project,randomUUID())).rejects.toMatchObject({code:"not-found"});
});

it.skipIf(process.platform === "win32")("names work after its title, which does not make another request of it", async () => {
    const s = await server(), request = work({title:"규칙 AB-1\n"}), first = await s.service.start(request);
    expect(await s.service.start({...request,title:"later"})).toEqual(first);
    await s.service.wait(project,first.session);
    await s.service.wait(project,(await s.service.start(work())).session);
    expect((await s.sessions.list(project)).sessions.map(x => x.title)).toEqual(["규칙 AB-1 · Antigravity 1","Task 2"]);
});

it.skipIf(process.platform === "win32")("keeps following and reading work across server changes, and can cancel it there", async () => {
    const first = await server(), request = work({prompt:"hold"});
    const {session} = await first.service.start(request), other = await first.service.start(work({prompt:"hold on"}));
    const stop = new AbortController(), waiting = first.service.wait(project,session,stop.signal);
    stop.abort(new Error("enough"));
    await expect(waiting).rejects.toThrow("enough");
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    first.stop();

    const second = await server();
    expect(await second.service.find(project,request.requestId)).toBe(session);
    expect(await second.service.start(request)).toEqual({session});
    expect(await second.service.outcome(project,session)).toEqual({state:"running"});
    const cancelled = second.service.wait(project,other.session), {pid} = runs().find(r => r.args.at(-1) === "hold on")!;
    await second.service.cancel(project,other.session);
    expect(await cancelled).toMatchObject({state:"cancelled"});
    expect(await gone(pid)).toBe(true);
    const answer = second.service.wait(project,session);
    writeFileSync(join(home,"go"),"");
    expect(await answer).toEqual({state:"completed",answer:"answer: hold"});
    second.stop();

    const third = await server();
    expect(await third.service.wait(project,session)).toEqual({state:"completed",answer:"answer: hold"});
    expect(await third.service.start(request)).toEqual({session});
    expect(runs()).toHaveLength(2);
    // The owner kept nothing more to read: the outcome stays, and no other text stands in for the answer.
    third.stop();
    await stopOwner(home);
    const fourth = await server();
    expect(await fourth.service.wait(project,session)).toEqual({state:"completed"});
});

it.skipIf(process.platform === "win32")("records nothing when nothing was started, so the same request may try again", async () => {
    const s = await server(), request = work();
    rmSync(join(home,"bin/agy"));
    const [a,b] = await Promise.allSettled([s.service.start(request),s.service.start(request)]);
    expect([a,b]).toMatchObject([{status:"rejected",reason:{code:"runtime-missing"}},{status:"rejected",reason:{code:"runtime-missing"}}]);
    expect(s.coordinator.registry.list()).toEqual([]);
    expect(s.coordinator.registry.notifications()).toEqual([]);
    install();
    const {session} = await s.service.start(request);
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    await expect(s.service.start(work({checkout:randomUUID()}))).rejects.toMatchObject({code:"unknown-checkout"});
    await expect(s.service.start(work({account:randomUUID()}))).rejects.toMatchObject({code:"unsupported"});
    await expect(s.service.start(work({profile:"work"}))).rejects.toMatchObject({code:"unsupported"});
    await expect(s.service.start(work({environment:"docker",checkouts:[more]}))).rejects.toMatchObject({code:"unsupported"});
    expect(s.coordinator.registry.list()).toHaveLength(1);
    nativeProjects().archive(project,true);
    await expect(s.service.start(work())).rejects.toMatchObject({code:"archived"});
    // Neither does a session that still runs there start anything.
    const parent = s.coordinator.registry.open("claude",undefined,"local"), before = runs().length;
    s.coordinator.registry.placed(parent,{checkout});
    // A terminal and a job are refused alike, for the user and for the agent itself, and nothing stays in the lists.
    const known = s.coordinator.registry.list().length, notices = s.coordinator.registry.notifications().length;
    for (const mode of ["job","terminal"] as const) {
        const child = () => ({provider:"codex",task:"/do more",mode,environment:"local",request:randomUUID()});
        await expect(s.coordinator.registry.adopt(parent,child()),mode).rejects.toMatchObject({code:"archived"});
        await expect(s.coordinator.registry.delegate(parent,child()),mode).rejects.toMatchObject({code:"archived"});
    }
    // `ccc agent spawn` prints the reason as well.
    const refused = await fetch("http://127.0.0.1:" + (s.coordinator.server.address() as {port: number}).port + "/spawn",{method:"POST",
        headers:{Authorization:"Bearer " + s.coordinator.admin},body:JSON.stringify({provider:"codex",text:"/do more"})});
    expect([refused.status,await refused.text()]).toEqual([400,"Restore the project before starting a session."]);
    expect(s.coordinator.registry.list()).toHaveLength(known);
    expect(s.coordinator.registry.notifications()).toHaveLength(notices);
    // What was started before is still found by its request.
    expect(await s.service.start(request)).toEqual({session});
    expect(runs()).toHaveLength(before);
});

it.skipIf(process.platform === "win32")("settles the account of delegated work in every outcome", async () => {
    const given: {session: string; account?: string; failed: ReturnType<typeof vi.fn>}[] = [];
    const accounts = {async assign({session,account}: {session: string; account?: string}) {
        const row = {session,account,failed:vi.fn()};
        given.push(row);
        return {account:"a",label:"office",env:{CCC_PROFILE:"work"},failed:row.failed};
    }};
    let confirm = true;
    const s = await server(accounts,owner => ({...owner,call:async (method: string, params: never, launch?: boolean) => {
        const value = await owner.call(method as "start",params,launch);
        if (method === "start" && !confirm) throw Object.assign(new (await import("../terminal/domain/session.js")).TerminalError("unconfirmed","no answer"));
        return value;
    }}) as unknown as OwnerClient);
    const account = randomUUID(), docker = {environment:"docker" as const,profile:"work",account};
    // Ended.
    const {session} = await s.service.start(work(docker));
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    expect(given[0]).toMatchObject({session,account});
    expect(given[0].failed).not.toHaveBeenCalled();
    // It joins the container that the user prepared. The ccc command in it claims that itself.
    expect(runs()[0].env).toMatchObject({[preparedContainerVariable]:"c".repeat(64),CCC_PROFILE:"work"});
    expect(s.claim).not.toHaveBeenCalled();
    // A subfolder has no container of its own, so nothing is started.
    await expect(s.service.start(work({...docker,folder:"sub"}))).rejects.toMatchObject({code:"unsupported"});
    expect(given).toHaveLength(1);
    // Not started.
    await expect(s.service.start(work({...docker,checkouts:[more]}))).rejects.toMatchObject({code:"unsupported"});
    expect(given[1].failed).toHaveBeenCalledOnce();
    // Unknown at first.
    confirm = false;
    const unclear = await s.service.start(work({...docker,prompt:"unclear"}));
    expect(await s.service.wait(project,unclear.session)).toEqual({state:"completed",answer:"answer: unclear"});
    expect(given[2].failed).not.toHaveBeenCalled();
    confirm = true;
    // Without a prepared container nothing is chosen or started.
    s.container.mockImplementationOnce(() => { throw Object.assign(new Error("not running"),{code:"environment-not-ready"}); });
    await expect(s.service.start(work(docker))).rejects.toMatchObject({code:"environment-not-ready"});
    expect(given).toHaveLength(3);
});

it.skipIf(process.platform === "win32")("starts a child where its parent works, with its folders, container and profile", async () => {
    const s = await server(), open = (extra: object) => s.sessions.start({project,environment:"local",runtime:"codex",client:s.client,cols:80,rows:24,requestId:randomUUID(),...extra} as never);
    const registry = s.coordinator.registry, count = runs().length;
    const parent = await open({folder:"sub",checkouts:[more],prompt:{text:"hold",mode:"terminal"}});
    const job = await registry.delegate(parent.id,{provider:"codex",task:"one",request:randomUUID()});
    const seat = await registry.delegate(parent.id,{provider:"codex",task:"hold two",mode:"terminal"});
    await vi.waitFor(() => expect(runs()).toHaveLength(count + 3));
    const by = (text: string) => runs().find(r => r.args.at(-1) === "Delegated task:\n" + text)!;
    for (const run of [by("one"),by("hold two")]) expect(run).toMatchObject({cwd:join(home,"app/sub"),args:expect.arrayContaining(["--add-dir=" + join(home,"lib")])});
    const refs = {checkouts:[checkout,more],cwdRef:checkout,folder:"sub",environment:"local",profile:"default",parent:parent.id};
    const listed = async (id: string) => (await s.sessions.list(project)).sessions.find(x => x.id === id);
    for (const id of [job,seat]) expect(await listed(id)).toMatchObject({parent:parent.id,refs});
    expect(s.seen.find(e => e.type === "session.started" && e.session === job)!.data).toMatchObject({parent:parent.id,checkouts:[checkout,more],requestId:expect.any(String)});
    await vi.waitFor(() => expect(s.seen.some(e => e.type === "session.ended" && e.session === job)).toBe(true));

    // Docker has no container for that subfolder. Another folder instead would be a surprise.
    await registry.adopt(parent.id,{provider:"codex",task:"other place",environment:"docker"}).then(id => vi.waitFor(() => expect(registry.outcome(id)).toMatchObject({state:"failed",reason:expect.stringContaining("하위 폴더")})));
    expect(by("other place")).toBeUndefined();

    const box = await open({environment:"docker",profile:"work",prompt:{text:"hold box",mode:"terminal"}});
    const inside = await registry.delegate(box.id,{provider:"codex",task:"three"});
    await vi.waitFor(() => expect(by("three")).toBeDefined());
    expect(by("three").env).toMatchObject({[preparedContainerVariable]:"c".repeat(64),CCC_PROFILE:"work"});
    expect(await listed(inside)).toMatchObject({refs:{environment:"docker",profile:"work",parent:box.id}});

    // A parent on this computer has no Docker profile to pass on, so the child uses the one that the user chose.
    const local = await open({prompt:{text:"hold local",mode:"terminal"}});
    for (const mode of [undefined,"terminal"] as const) {
        const child = await registry.adopt(local.id,{provider:"codex",task:"hold " + (mode ?? "job"),environment:"docker",...(mode ? {mode} : {})});
        await vi.waitFor(async () => expect(await listed(child)).toMatchObject({refs:{environment:"docker",profile:"usual",parent:local.id}}));
    }
    expect(alive(parent.pid)).toBe(true);
    writeFileSync(join(home,"go"),"");
});

it.skipIf(process.platform === "win32")("no longer lists an agent whose session was removed, also in the next server", async () => {
    let s = await server();
    const listed = async () => (await s.sessions.list(project)).sessions.map(x => [x.id,x.source,x.state]);
    const open = () => s.sessions.start({project,environment:"local",runtime:"codex",origin:"user",client:s.client,cols:80,rows:24,
        requestId:randomUUID(),prompt:{text:"hold",mode:"terminal"}});
    const phase = (id: string) => s.coordinator.registry.list().find(a => a.id === id)?.phase;
    const stop = async (id: string) => {
        await s.owner.call("claim",{project,id,client:s.client});
        await s.owner.call("stop",{project,id,client:s.client});
        await vi.waitFor(() => expect(phase(id)).toBe("completed"));
    };
    // Opened with `ccc agent open` in the user's own terminal: CCC never lists it any other way.
    const own = s.coordinator.registry.open("codex",undefined,"docker",undefined,{});
    s.coordinator.close(own);
    const removed = await open(), dropped = await open();
    await stop(removed.id);
    await stop(dropped.id);
    const job = (await s.service.start(work())).session, kept = (await s.service.start(work())).session;
    for (const id of [job,kept]) await s.service.wait(project,id);
    for (const id of [removed.id,job]) await s.sessions.remove({project,id});
    // As if the owner had made room for other sessions.
    for (const id of [dropped.id,kept]) await s.owner.call("forget",{project,id});
    const rest = [[own,"external","exited"],[kept,"external","exited"]];
    expect(await listed()).toEqual(rest);
    expect(await s.service.outcome(project,job)).toMatchObject({state:"completed"});
    s.stop();
    s = await server();
    expect(await listed()).toEqual(rest);
});

it.skipIf(process.platform === "win32")("forgets agents that were lost with the terminal owner once the list is full", async () => {
    let s = await server();
    const start = (extra: object) => s.sessions.start({project,environment:"local",runtime:"shell",origin:"user",client:s.client,cols:80,rows:24,
        requestId:randomUUID(),...extra});
    const listed = async () => (await s.sessions.list(project)).sessions;
    const busy = async () => (await busySessions({projects:nativeProjects(),sessions:s.sessions} as never)(project)).length;
    const lost = await start({runtime:"codex",prompt:{text:"hold terminal",mode:"terminal"}});
    const job = (await s.service.start(work({prompt:"hold job"}))).session;
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    // A crash of the owner, as after a restart of the computer.
    process.kill(ownerPid(home)!,"SIGKILL");
    for (const {pid} of runs()) {
        if (alive(pid)) process.kill(pid,"SIGKILL");
        expect(await gone(pid)).toBe(true);
    }
    await vi.waitFor(() => expect(s.coordinator.registry.list().map(a => a.phase)).toEqual(["unknown","unknown"]));
    // Only jobs start now, and no page asks for the list.
    for (let i = 0; i < 16; i++) await s.service.wait(project,(await s.service.start(work({prompt:"job " + i}))).session);
    for (let i = 0; i < 16; i++) {
        const {id} = await start({});
        await s.owner.call("stop",{project,id,client:s.client});
    }
    const outside = async () => (await listed()).filter(x => x.source === "external").map(x => [x.id,x.state,x.agent?.phase]);
    expect((await listed()).some(x => x.id === lost.id)).toBe(false);
    // Nobody knows what the job did, but it does not run.
    expect(await outside()).toEqual([[job,"exited","unknown"]]);
    expect(await busy()).toBe(0);
    s.stop();
    s = await server();
    expect(await outside()).toEqual([[job,"exited","unknown"]]);
    expect(await busy()).toBe(0);
    await s.sessions.remove({project,id:job});
    expect(await outside()).toEqual([]);
    expect(await s.service.outcome(project,job)).toMatchObject({state:"unknown"});
});

it.skipIf(process.platform === "win32")("keeps an agent of unknown fate until the user removes it, and no start that never happened", async () => {
    let unanswered = false, readable = false;
    const s = await server(undefined,owner => ({...owner,call:async (method: string, params: never, launch?: boolean) => {
        if (method === "opened" && !readable) throw new TerminalError("owner-unresponsive","no answer");
        if (method === "start" && unanswered) throw new TerminalError("unconfirmed","no answer");
        return owner.call(method as "start",params,launch);
    }}) as unknown as OwnerClient);
    const {registry} = s.coordinator, listed = async () => (await s.sessions.list(project)).sessions.map(x => [x.id,x.state]);
    // The owner began an empty list because it could not read the earlier one.
    const id = registry.open("codex",undefined,"docker",undefined,{checkout,checkouts:[checkout],profile:"default"});
    await expect(s.sessions.remove({project,id})).rejects.toBeInstanceOf(TerminalError);
    registry.close(id,"unknown");
    expect(await listed()).toEqual([[id,"unknown"]]);
    await s.sessions.remove({project,id});
    expect(await listed()).toEqual([]);

    unanswered = true;
    const start = s.sessions.start({project,environment:"local",runtime:"codex",origin:"user",client:s.client,cols:80,rows:24,requestId:randomUUID()});
    await expect(start).rejects.toMatchObject({code:"unconfirmed"});
    expect(await listed()).toEqual([[expect.any(String),"unknown"]]);
    readable = true;
    await vi.waitFor(async () => expect(await listed()).toEqual([]),{interval:200});
    const {session} = await s.service.start(work());
    expect(await s.service.wait(project,session)).toMatchObject({state:"unknown"});
    expect(await listed()).toEqual([[session,"exited"]]);
});

it.skipIf(process.platform === "win32")("starts a child where its parent worked, also after the terminal owner forgot that one", async () => {
    let s = await server();
    const open = (extra: object) => s.sessions.start({project,environment:"local",runtime:"codex",client:s.client,cols:80,rows:24,requestId:randomUUID(),prompt:{text:"hold",mode:"terminal"},...extra} as never);
    const end = async (id: string) => {
        await s.owner.call("claim",{project,id,client:s.client}); await s.owner.call("stop",{project,id,client:s.client});
        await s.owner.call("forget",{project,id});
        await vi.waitFor(async () => expect((await s.sessions.list(project)).sessions.some(x => x.id === id)).toBe(false));
    };
    const by = (text: string) => vi.waitFor(() => { const run = runs().find(r => r.args.at(-1) === "Delegated task:\n" + text); expect(run).toBeDefined(); return run!; });
    const adopt = (parent: string, task: string, mode: "job" | "terminal" = "job") => s.coordinator.registry.adopt(parent,{provider:"codex",task,mode});
    const local = await open({checkout:more,checkouts:[checkout]}), box = await open({checkout:more,environment:"docker",profile:"work"});
    await end(local.id); await end(box.id);
    for (const round of ["first","next"]) {
        s.container.mockClear();
        await adopt(local.id,round + " job"); await adopt(local.id,round + " hold","terminal");
        const boxed = await adopt(box.id,round + " box");
        for (const text of [round + " job",round + " hold"]) expect(await by(text)).toMatchObject({cwd:join(home,"lib"),args:expect.arrayContaining(["--add-dir=" + join(home,"app")])});
        expect(await by(round + " box")).toMatchObject({cwd:join(home,"lib"),env:{CCC_PROFILE:"work",[preparedContainerVariable]:"c".repeat(64)}});
        expect(s.container).toHaveBeenCalledWith(join(home,"lib"),join(home,"lib"),"work");
        // The place of a job is kept as well.
        expect(s.coordinator.registry.place(boxed)).toEqual({checkout:more,checkouts:[more],profile:"work",environment:"docker"});
        s.stop(); s = await server();
    }
    // An agent in the user's own terminal: the ordinary command in the first folder, as before.
    const own = s.coordinator.registry.open("codex",undefined,"docker",undefined,{});
    s.container.mockClear();
    await adopt(own,"own");
    expect(await by("own")).toMatchObject({cwd:join(home,"app")});
    expect((await by("own")).env).not.toHaveProperty(preparedContainerVariable);
    expect(s.container).not.toHaveBeenCalled();
    // An earlier version did not keep the place.
    s.stop();
    const saved = readCoordinator(project)!;
    saveCoordinator(project,{...saved,sessions:saved.sessions.map(({place:_place,...x}) => x)});
    s = await server();
    const known = s.coordinator.registry.list().length, count = runs().length;
    for (const mode of ["job","terminal"] as const) await expect(adopt(local.id,"lost",mode)).rejects.toMatchObject({code:"place-unknown"});
    await expect(s.coordinator.registry.adopt(local.id,{provider:"codex",task:"lost",environment:"local"})).rejects.toMatchObject({code:"place-unknown"});
    expect([s.coordinator.registry.list().length,runs().length]).toEqual([known,count]);
    writeFileSync(join(home,"go"),"");
});

it.skipIf(process.platform === "win32")("follows and cancels work whose start was not confirmed", async () => {
    let lost = true;
    const s = await server(undefined,owner => ({...owner,call:async (method: string, params: never, launch?: boolean) => {
        const value = await owner.call(method as "start",params,launch);
        if (method === "start" && lost) throw new TerminalError("unconfirmed","no answer");
        return value;
    }}) as unknown as OwnerClient);
    const first = await s.service.start(work({prompt:"hold a"})), second = await s.service.start(work({prompt:"hold b"}));
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(await s.service.outcome(project,first.session)).toEqual({state:"running"});
    const pid = (text: string) => runs().find(r => r.args.at(-1) === text)!.pid;
    await s.service.cancel(project,first.session);
    expect(await s.service.wait(project,first.session)).toMatchObject({state:"cancelled"});
    expect(await gone(pid("hold a"))).toBe(true);
    // Work that an earlier server gave up although it runs.
    lost = false;
    const third = await s.service.start(work({prompt:"hold c"}));
    await vi.waitFor(() => expect(runs()).toHaveLength(3));
    s.stop();
    const saved = readCoordinator(project)!, given = new Set([second.session,third.session]);
    saveCoordinator(project,{...saved,sessions:saved.sessions.map(x => given.has(x.id) ? {...x,phase:"unknown" as const} : x)});
    const next = await server();
    expect(await next.service.outcome(project,second.session)).toEqual({state:"unknown"});
    await next.service.cancel(project,second.session);
    expect(await gone(pid("hold b"))).toBe(true);
    writeFileSync(join(home,"go"),"");
    await vi.waitFor(async () => expect(await next.service.outcome(project,third.session)).toEqual({state:"completed",answer:"answer: hold c"}));
    await next.service.cancel(project,third.session); // over: its answer stays readable
    next.stop();
    expect(await (await server()).service.wait(project,third.session)).toEqual({state:"completed",answer:"answer: hold c"});
});

it.skipIf(process.platform === "win32")("claims no success for a delegated terminal until it is certain that it opened", async () => {
    let answer: "before" | "after" | "given" = "before", readable = true;
    const s = await server(undefined,owner => ({...owner,call:async (method: string, params: never, launch?: boolean) => {
        if ((method === "list" && answer === "after" || method === "opened") && !readable) throw new TerminalError("unconfirmed","no answer");
        if (method === "start" && answer === "before") {
            await owner.call("list",{project},true);
            readable = false;
            throw new UnansweredRequest((await owner.current())!.id);
        }
        const value = await owner.call(method as "start",params,launch);
        if (method === "start" && answer === "after") {
            readable = false;
            throw new TerminalError("unconfirmed","no answer");
        }
        return value;
    }}) as unknown as OwnerClient);
    const {registry} = s.coordinator, parent = registry.open("claude",undefined,"local");
    registry.placed(parent,{checkout});
    const child = () => registry.list().find(x => x.parent === parent);
    const ask = (task: string, request: string = randomUUID()) => ({provider:"codex",task,mode:"terminal" as const,request});
    // Nothing was opened, and only the terminal owner can tell.
    const first = ask("hold a");
    await expect(registry.delegate(parent,first)).rejects.toMatchObject({code:"unconfirmed"});
    await expect(registry.delegate(parent,first)).rejects.toMatchObject({code:"uncertain"});
    expect(child()).toMatchObject({unconfirmed:true});
    expect((await s.sessions.list(project)).sessions.find(x => x.id === child()!.id)).toMatchObject({source:"external",state:"unknown"});
    readable = true;
    // Certain now, so the same request may try again.
    await vi.waitFor(() => expect(child()).toBeUndefined());
    expect(runs()).toHaveLength(0);
    answer = "given";
    const opened = await registry.delegate(parent,first);
    expect(await registry.delegate(parent,first)).toBe(opened);
    // It was opened, but from then on the list cannot be read for a while.
    answer = "after";
    const second = ask("hold b"), late = () => registry.list().find(x => x.parent === parent && x.id !== opened)!;
    await expect(registry.delegate(parent,second)).rejects.toMatchObject({code:"unconfirmed"});
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    await expect(registry.delegate(parent,second)).rejects.toMatchObject({code:"uncertain"});
    // It runs already, so what it does meanwhile counts.
    expect(registry.send(late().id,parent,"hello").state).toBe("queued");
    readable = true;
    await vi.waitFor(() => expect(late()).not.toHaveProperty("unconfirmed"));
    expect(await registry.delegate(parent,second)).toBe(late().id);
    expect(runs()).toHaveLength(2);
    writeFileSync(join(home,"go"),"");
});

it.skipIf(process.platform === "win32")("uses the login of this computer for local agents without a profile, whatever profile the server has", async () => {
    vi.stubEnv("CCC_PROFILE","work");
    const s = await server(), request = {project,environment:"local" as const,runtime:"codex" as const,origin:"user" as const,client:s.client,cols:80,rows:24,requestId:randomUUID()};
    const {session} = await s.service.start(work());
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    const opened = await s.sessions.start(request);
    expect(opened.refs.profile).toBe("default");
    expect((await s.sessions.start(request)).id).toBe(opened.id);
    // One that the caller named is still refused, and a container still uses the profile of the server.
    await expect(s.service.start(work({profile:"work"}))).rejects.toMatchObject({code:"unsupported"});
    await s.service.start(work({environment:"docker",prompt:"in docker"}));
    expect(s.container).toHaveBeenLastCalledWith(join(home,"app"),join(home,"app"),"work");
});
