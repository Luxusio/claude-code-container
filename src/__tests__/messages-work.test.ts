import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preparedContainerVariable } from "../environment/domain/environment.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { readCoordinator, serverDirectory } from "../server/adapters/state.js";
import { createEvents, type ServerEvent } from "../server/application/events.js";
import { delegation } from "../server/composition/delegation.js";
import { createSessions, type HostedProject } from "../server/composition/sessions.js";
import type { AccountService, Work } from "../server/presentation/services.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { preparePrivateDirectory } from "../terminal/adapters/state.js";
import { alive, gone, launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

// A real terminal owner, real processes and the real coordinator. The CLI is a stand-in, and so are the container and the accounts.
let home: string, project: string, checkout: string, more: string;
const servers: {stop(): void}[] = [];
const standIn = `const fs=require("node:fs"),args=process.argv.slice(2),text=args.at(-1);
fs.appendFileSync(process.env.HOME+"/runs",JSON.stringify({args,cwd:process.cwd(),pid:process.pid,env:process.env})+"\\n");
const end=()=>{console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"answer: "+text}}));};
if(text.includes("fail"))process.exit(3);
if(text.includes("hold")){const t=setInterval(()=>{if(fs.existsSync(process.env.HOME+"/go")){clearInterval(t);end();}},20);}else end();`;
const runs = () => existsSync(join(home,"runs")) ? readFileSync(join(home,"runs"),"utf8").trim().split("\n").map(line => JSON.parse(line) as {args: string[]; cwd: string; pid: number; env: Record<string,string>}) : [];
const install = () => writeFileSync(join(home,"bin/codex"),"#!" + process.execPath + "\n" + standIn,{mode:0o755});

beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("PATH",join(home,"bin") + ":/usr/bin:/bin");
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    for (const folder of ["bin","app/sub","lib"]) mkdirSync(join(home,folder),{recursive:true});
    install();
    writeFileSync(join(home,"entry.cjs"),standIn);
    preparePrivateDirectory(serverDirectory());
    const projects = nativeProjects(), {project:opened} = projects.open(join(home,"app"));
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
async function server(accounts?: Pick<AccountService,"assign">, change: (owner: OwnerClient) => OwnerClient = o => o) {
    const owner = ownerClient({launcher}), client = randomUUID(), events = createEvents(Date.now,e => { throw e; }), seen: ServerEvent[] = [], projects = nativeProjects(), used = change(owner);
    events.subscribe(e => { seen.push(e); });
    const claim = vi.fn(async () => undefined), container = vi.fn((_root: string, cwd: string) => ({invocation:{} as never,containerId:"c".repeat(64),cwd}));
    let host: HostedProject | undefined;
    const hosting = async () => host!;
    const sessions = createSessions({projects,owner:used,entry:join(home,"entry.cjs"),hosted:() => host,host:hosting,container,claim,started(s) {
        events.publish({type:"session.started",project,session:s.id,data:{checkouts:s.refs.checkouts}});
    }});
    const jobs = delegatedJobs(used,project,client);
    const work = delegation({projects,events,entry:join(home,"entry.cjs"),client,sessions:() => sessions,accounts:() => accounts as AccountService | undefined,container,claim,
        observe:(p,session) => void jobs.ended(session).then(end => { if (end) events.publish({type:"session.ended",project:p,session}); }),report:e => { throw e; }});
    let port = 0;
    const coordinator = work.coordinate(project,jobs,readCoordinator(project),() => port);
    coordinator.server.listen(0,"127.0.0.1");
    await once(coordinator.server,"listening");
    port = (coordinator.server.address() as {port: number}).port;
    host = {coordinator,port,watch:session => void jobs.ended(session).then(end => { if (end) coordinator.close(session,end.known ? "closed" : "unknown"); })};
    coordinator.save();
    const own = {stop() { coordinator.detach(); owner.close(); }};
    servers.push(own);
    return {service:work.service(() => host,hosting),sessions,coordinator,seen,claim,container,client,stop() { servers.splice(servers.indexOf(own),1); own.stop(); }};
}
const work = (extra: Partial<Work> = {}): Work => ({requestId:randomUUID(),project,environment:"local",runtime:"codex",prompt:"/do AB-1; $(x)",...extra});

it.skipIf(process.platform === "win32")("runs work without a parent once, in its folders, and returns the final answer", {timeout:30000}, async () => {
    const s = await server(), request = work({folder:"sub",checkouts:[more]});
    const [first,again] = await Promise.all([s.service.start(request),s.service.start(request)]);
    expect(again).toEqual(first);
    expect(await s.service.wait(project,first.session)).toEqual({state:"completed",answer:"answer: " + request.prompt});
    expect(await s.service.start(request)).toEqual(first);
    await expect(s.service.start({...request,prompt:"other"})).rejects.toMatchObject({code:"conflict"});
    await expect(s.service.start({...request,checkouts:[]})).rejects.toMatchObject({code:"conflict"});
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({cwd:join(home,"app/sub"),args:expect.arrayContaining(["exec","--json","--add-dir=" + join(home,"lib")])});
    expect(runs()[0].args.at(-1)).toBe(request.prompt);
    // Rules find by these fields what they started themselves.
    expect(s.seen.filter(e => e.type === "session.started")).toMatchObject([{project,session:first.session,data:{runtime:"codex",checkouts:[checkout,more],requestId:request.requestId}}]);
    expect(await s.service.find(project,request.requestId)).toBe(first.session);
    expect(await s.service.find(project,randomUUID())).toBeUndefined();
    await s.service.cancel(project,first.session); // over: nothing to do
    const failed = await s.service.start(work({prompt:"fail"}));
    expect(await s.service.wait(project,failed.session)).toEqual({state:"failed",reason:expect.any(String)});
    for (const prompt of ["-x"," ","a\0b","x".repeat(32769)]) await expect(s.service.start(work({prompt}))).rejects.toMatchObject({code:"invalid"});
    expect(JSON.stringify(readCoordinator(project))).not.toContain("AB-1");
    await expect(s.service.outcome(project,randomUUID())).rejects.toMatchObject({code:"not-found"});
});

it.skipIf(process.platform === "win32")("keeps following and reading work across server changes, and can cancel it there", {timeout:40000}, async () => {
    const first = await server(), request = work({prompt:"hold"});
    const {session} = await first.service.start(request), other = await first.service.start(work({prompt:"hold on"}));
    const stop = new AbortController(), waiting = first.service.wait(project,session,stop.signal);
    stop.abort(new Error("enough"));
    await expect(waiting).rejects.toThrow("enough");
    await vi.waitFor(() => expect(runs()).toHaveLength(2),{timeout:10000});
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

it.skipIf(process.platform === "win32")("records nothing when nothing was started, so the same request may try again", {timeout:30000}, async () => {
    const s = await server(), request = work();
    rmSync(join(home,"bin/codex"));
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
});

it.skipIf(process.platform === "win32")("settles the account of delegated work in every outcome", {timeout:40000}, async () => {
    const given: {session: string; account?: string; started: ReturnType<typeof vi.fn>; failed: ReturnType<typeof vi.fn>}[] = [];
    const accounts = {async assign({session,account}: {session: string; account?: string}) {
        const row = {session,account,started:vi.fn(),failed:vi.fn()};
        given.push(row);
        return {account:"a",label:"office",env:{CCC_SESSION_ACCOUNT:"a"},started:row.started,failed:row.failed};
    }};
    let confirm = true;
    const s = await server(accounts,owner => ({...owner,call:async (method: string, params: never, launch?: boolean) => {
        const value = await owner.call(method as "start",params,launch);
        if (method === "start" && !confirm) throw Object.assign(new (await import("../terminal/domain/session.js")).TerminalError("unconfirmed","no answer"));
        return value;
    }}) as unknown as OwnerClient);
    const account = randomUUID(), docker = {environment:"docker" as const,profile:"work",account};
    // Ended.
    const {session} = await s.service.start(work({...docker,folder:"sub"}));
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    expect(given[0]).toMatchObject({session,account});
    expect(given[0].started).toHaveBeenCalledExactlyOnceWith(runs()[0].pid);
    expect(given[0].failed).not.toHaveBeenCalled();
    // It joins the container that the user prepared, which nobody may stop meanwhile.
    expect(runs()[0].env).toMatchObject({[preparedContainerVariable]:"c".repeat(64),CCC_PROFILE:"work",CCC_SESSION_ACCOUNT:"a"});
    expect(s.claim).toHaveBeenCalledWith(join(home,"app/sub"),"work",runs()[0].pid,session);
    // Not started.
    await expect(s.service.start(work({...docker,checkouts:[more]}))).rejects.toMatchObject({code:"unsupported"});
    expect([given[1].started.mock.calls.length,given[1].failed.mock.calls.length]).toEqual([0,1]);
    // Unknown at first.
    confirm = false;
    const unclear = await s.service.start(work({...docker,prompt:"unclear"}));
    expect(await s.service.wait(project,unclear.session)).toMatchObject({state:"unknown"});
    await vi.waitFor(() => expect(given[2].started).toHaveBeenCalledOnce());
    expect(given[2].failed).not.toHaveBeenCalled();
    confirm = true;
    // Without a prepared container nothing is chosen or started.
    s.container.mockImplementationOnce(() => { throw Object.assign(new Error("not running"),{code:"environment-not-ready"}); });
    await expect(s.service.start(work(docker))).rejects.toMatchObject({code:"environment-not-ready"});
    expect(given).toHaveLength(3);
});

it.skipIf(process.platform === "win32")("starts a child where its parent works, with its folders, container and profile", {timeout:40000}, async () => {
    const s = await server(), open = (extra: object) => s.sessions.start({project,environment:"local",runtime:"codex",client:s.client,cols:80,rows:24,requestId:randomUUID(),...extra} as never);
    const registry = s.coordinator.registry, count = runs().length;
    const parent = await open({folder:"sub",checkouts:[more],prompt:{text:"hold",mode:"terminal"}});
    const job = await registry.delegate(parent.id,{provider:"codex",task:"one",request:randomUUID()});
    const seat = await registry.delegate(parent.id,{provider:"codex",task:"hold two",mode:"terminal"});
    await vi.waitFor(() => expect(runs()).toHaveLength(count + 3),{timeout:10000});
    const by = (text: string) => runs().find(r => r.args.at(-1) === "Delegated task:\n" + text)!;
    for (const run of [by("one"),by("hold two")]) expect(run).toMatchObject({cwd:join(home,"app/sub"),args:expect.arrayContaining(["--add-dir=" + join(home,"lib")])});
    const refs = {checkouts:[checkout,more],cwdRef:checkout,folder:"sub",environment:"local",profile:"default",parent:parent.id};
    const listed = async (id: string) => (await s.sessions.list(project)).sessions.find(x => x.id === id);
    for (const id of [job,seat]) expect(await listed(id)).toMatchObject({parent:parent.id,refs});
    expect(s.seen.find(e => e.type === "session.started" && e.session === job)!.data).toMatchObject({parent:parent.id,checkouts:[checkout,more],requestId:expect.any(String)});
    await vi.waitFor(() => expect(s.seen.some(e => e.type === "session.ended" && e.session === job)).toBe(true));

    const box = await open({environment:"docker",profile:"work",prompt:{text:"hold box",mode:"terminal"}});
    const inside = await registry.delegate(box.id,{provider:"codex",task:"three"});
    await vi.waitFor(() => expect(by("three")).toBeDefined(),{timeout:10000});
    expect(by("three").env).toMatchObject({[preparedContainerVariable]:"c".repeat(64),CCC_PROFILE:"work"});
    expect(await listed(inside)).toMatchObject({refs:{environment:"docker",profile:"work",parent:box.id}});
    expect(alive(parent.pid)).toBe(true);
    writeFileSync(join(home,"go"),"");
});
