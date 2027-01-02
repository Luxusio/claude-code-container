import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Worker } from "node:worker_threads";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { containerLookup, type Question } from "../server/adapters/containers.js";
import { closedSessions, laterArchives, restoredSessions } from "../server/adapters/closed.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { claimLiveness, runningCommands } from "../server/adapters/other-terminals.js";
import { agentCommand, fitting, windowsCommandLength } from "../server/composition/agent-start.js";
import { sessionClosing } from "../server/composition/closing.js";
import { ProjectError } from "../project/domain/registry.js";
import { lossesWhileRunning, restoreSessions } from "../server/composition/restoring.js";
import { createSessions } from "../server/composition/sessions.js";
import { bootedAt, lastWindowsStart } from "../system/adapters/booted.js";
import { parentWatch, replaceServer } from "../system/adapters/supervisor.js";
import { startOf } from "../tool/adapters/local.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { TerminalError } from "../terminal/domain/session.js";
import { locksDir } from "../home-layout.js";
import { encodeSessionClaim } from "../session/domain/session-claims.js";
import { getProjectId } from "../utils.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { dockerInvocation } from "./helpers/docker-invocation.js";

// What a server believes, and what it does after an answer that it did not get. Stand-ins that answer when the test says so.
let home: string;
const project = "10000000-0000-4000-8000-000000000001", client = randomUUID();
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("CCC_PROFILE","");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const ownerOf = (call: (method: string, params: any) => unknown) => ({leftovers:() => [],call:async (method: string, params: any) => call(method,params)}) as unknown as OwnerClient;
const answer = JSON.stringify({type:"result",subtype:"success",is_error:false,result:"다 했습니다"}) + "\n";

describe("a delegated job",() => {
    /** `ends`: ends the process. */
    function job(read: () => unknown, stop: () => unknown = () => ({})) {
        let ends: (value: unknown) => void = () => undefined;
        const end = new Promise(done => { ends = done; }), finish = vi.fn(), stops = vi.fn(stop);
        const owner = ownerOf(method => method === "settled" ? end : method === "read" ? read() : method === "stop" ? stops() : {});
        const cancel = delegatedJobs(owner,project,client,undefined,1).resume(randomUUID(),"claude",finish);
        return {cancel,finish,stops,ends:() => ends({state:"exited",exitCode:0})};
    }
    it("can be cancelled again after a stop that failed",async () => {
        let works = false;
        const {cancel,stops,finish,ends} = job(() => ({data:"",cursor:0,exited:true}),() => { if (!works) throw new TerminalError("unconfirmed","x"); return {}; });
        cancel();
        await vi.waitFor(() => expect(stops).toHaveBeenCalledTimes(1));
        await new Promise(next => setTimeout(next,5));
        works = true;
        cancel(); cancel();
        await vi.waitFor(() => expect(stops).toHaveBeenCalledTimes(2));
        ends();
        await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce());
        expect(finish.mock.calls[0][0]).toBe(false);
    });
    it("keeps its result if one reading of it fails",async () => {
        let failures = 3;
        const {finish,ends} = job(() => { if (failures-- > 0) throw new TerminalError("internal","x"); return {data:answer,cursor:answer.length,exited:true}; });
        ends();
        await vi.waitFor(() => expect(finish).toHaveBeenCalledWith(true,"다 했습니다"));
    });
    it("does not wait for ever for a sign-in that nobody can make there, and says why there is no answer",async () => {
        const end = (provider: "antigravity" | "claude", output: string, exitCode: number, waits = false) => {
            const finish = vi.fn(); let ends: (value: unknown) => void = () => undefined; const settled = new Promise(done => { ends = done; });
            const owner = ownerOf(method => method === "settled" ? settled : method === "read" ? {data:output,cursor:output.length,exited:!waits} : method === "stop" ? (waits = false, ends({state:"exited",exitCode:143}), {}) : {});
            delegatedJobs(owner,project,client,undefined,1).resume(randomUUID(),provider,finish);
            if (!waits) ends({state:"exited",exitCode});
            return vi.waitFor(() => { expect(finish).toHaveBeenCalledOnce(); return finish.mock.calls[0]; });
        };
        expect(await end("antigravity","I0101 settings {a:1}\nSign in: https://accounts.google.com/o/oauth2/auth?x=1\n",0,true)).toEqual([false,expect.stringContaining("not signed in")]);
        expect(await end("antigravity","I0101 settings {a:1}\n{\n  \"response\": \"네\"\n}\n",0)).toEqual([true,"네"]);
        expect(await end("antigravity",'{"level":"error","msg":"x"}\n{\n  "response": "네"\n}\n',0)).toEqual([true,"네"]);
        expect(await end("antigravity","Opening browser to sign in: https://accounts.google.com/o/oauth2/auth?x=1\n",0,true)).toEqual([false,expect.stringContaining("not signed in")]);
        expect(await end("antigravity",JSON.stringify({response:"https://accounts.google.com/ 를 여세요."}),0)).toEqual([true,"https://accounts.google.com/ 를 여세요."]);
        expect(await end("antigravity","",139)).toEqual([false,expect.stringContaining("exit code 139")]);
        expect(await end("claude",JSON.stringify({type:"result",is_error:false,result:" "}),0)).toEqual([false,"It ended without an answer."]);
    });
    it("is not called failed if nobody could read its answer, and is left to the next server if this one closes",async () => {
        const lost = job(() => { throw new TerminalError("not-found","x"); });
        lost.ends();
        await vi.waitFor(() => expect(lost.finish).toHaveBeenCalledWith(undefined,expect.stringContaining("could not read its answer")));
        const closing = job(() => { throw new TerminalError("closing","x"); });
        closing.ends();
        await new Promise(next => setTimeout(next,20));
        expect(closing.finish).not.toHaveBeenCalled();
    });
});

describe("closing a session",() => {
    it.each(["unknown","running"])("ends one that is %s",async state => {
        const id = randomUUID(), calls: string[] = [], changed = vi.fn(), report = vi.fn();
        const owner = ownerOf(method => { if (method === "list") return {sessions:[{id,project,state}]}; calls.push(method); return {}; });
        sessionClosing({owner,closed:closedSessions(),client,changed,report,time:0}).close(project,id);
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
        expect([calls,report.mock.calls]).toEqual([["claim","stop"],[]]);
    });
    it("stays closed while the terminal process does not answer yet, and ends then",async () => {
        const id = randomUUID(), calls: string[] = [], report = vi.fn(), closed = closedSessions();
        let asked = 0;
        const owner = ownerOf(method => {
            if (method !== "list") { calls.push(method); return {}; }
            if (++asked < 3) throw new TerminalError("owner-unresponsive","x");
            return {sessions:[{id,project,state:"running"}]};
        });
        sessionClosing({owner,closed,client,changed:vi.fn(),report,time:0,again:1}).close(project,id);
        await vi.waitFor(() => expect(calls).toEqual(["claim","stop"]));
        expect([closed.of(project).has(id),report.mock.calls]).toEqual([true,[]]);
    });
    it("is listed again if the terminal process never answers",async () => {
        const id = randomUUID(), report = vi.fn(), closed = closedSessions();
        let time = 0;
        const owner = ownerOf(() => { time += 25000; throw new TerminalError("owner-unresponsive","x"); });
        sessionClosing({owner,closed,client,changed:vi.fn(),report,time:0,again:1,now:() => time}).close(project,id);
        await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
        expect(closed.of(project).has(id)).toBe(false);
    });
    it("makes room only where that helps, the longest closed first",async () => {
        const here = Array.from({length:8},() => randomUUID()), elsewhere = randomUUID(), other = "20000000-0000-4000-8000-000000000001";
        const running = new Map([...here.map(id => [id,project] as const),[elsewhere,other]]);
        const owner = ownerOf((method,params) => {
            if (method === "list") return {sessions:[...running].filter(([,p]) => p === params.project).map(([id,p]) => ({id,project:p,mode:"pty",state:"running"}))};
            if (method === "stop") running.delete(params.id);
            return {};
        });
        let time = 1;
        const closing = sessionClosing({owner,closed:closedSessions(),client,changed:vi.fn(),report:vi.fn(),now:() => time++});
        closing.close(other,elsewhere);
        expect(await closing.makeRoom(project,"pty")).toBe(false);
        closing.close(project,here[3]);
        closing.close(project,here[1]);
        expect(await closing.makeRoom(project,"pipe")).toBe(true);
        expect(running.has(elsewhere) && running.has(here[1])).toBe(true);
        expect(running.has(here[3])).toBe(false);
        closing.stop();
    });
});

describe("opening again what ended with the computer",() => {
    const lost = () => ({id:randomUUID(),project,source:"ccc",state:"lost",mode:"pty",createdAt:1,cols:80,rows:24,refs:{environment:"local",runtime:"shell",profile:"default",cwdRef:randomUUID(),checkouts:[]}});
    function restoring(all: ReturnType<typeof lost>[], start: (request: {requestId: string}) => unknown, closing = () => false) {
        const report = vi.fn(), sessions = {list:async () => ({sessions:all}),start:vi.fn(async (request: any) => start(request)),remove:async () => ({})};
        return {report,sessions,run:() => restoreSessions({projects:() => [project],sessions:sessions as never,restored:restoredSessions(),enabled:() => true,closing,report,booted:async () => 0})};
    }
    it("gives the next server those that this one did not get to",async () => {
        const all = [lost(),lost(),lost()];
        await restoring([],() => ({})).run();
        let opened = 0;
        const first = restoring(all,() => { opened++; return {id:randomUUID()}; },() => opened === 1);
        await first.run();
        expect(opened).toBe(1);
        const second = restoring(all,() => ({id:randomUUID()}));
        await second.run();
        expect(second.sessions.start.mock.calls.map(([r]) => r.requestId)).toEqual(all.slice(1).map(s => s.id));
    });
    it("opens later only what was lost before it could read a project, not what failed while the server ran",async () => {
        const good = randomUUID(), early = lost(), late = lost(), report = vi.fn(), started = vi.fn(async (_request: {requestId: string}) => ({id:randomUUID()})), restored = restoredSessions();
        let all: ReturnType<typeof lost>[] | undefined = [], now = 1000000;
        const losses = lossesWhileRunning({sessions:{list:async () => list(project)} as never,restored,report,now:() => now});
        /** Like the real one, it tells the lost ones at every reading. */
        async function list(id: string) {
            if (id !== good && !all) throw new Error("x");
            const found = id === good ? [] : all!;
            losses.lost(id,found.map(s => s.id));
            return {sessions:found};
        }
        const run = () => restoreSessions({projects:() => [project,good],sessions:{list,start:started,remove:async () => ({})} as never,restored,enabled:() => true,closing:() => false,report,
            now:() => now,finished:found => { losses.begin(found); },booted:async () => 7});
        await run();
        all = undefined;
        await run();
        losses.look();
        all = [early];
        losses.look();
        await list(project);
        now += 3600000; all = [early,late];
        await list(project);
        now += 3600000; losses.look();
        await run();
        expect(started.mock.calls.map(([r]) => r.requestId)).toEqual([early.id]);
    });
    it("opens nothing days later, also of a project that it could read only after its start",async () => {
        const old = lost(), report = vi.fn(), start = vi.fn(), restored = restoredSessions();
        for (const first of [true,false]) {
            let now = 1000000;
            const list = async () => { losses.lost(project,[old.id]); return {sessions:[old]}; };
            const losses = lossesWhileRunning({sessions:{list} as never,restored,report,now:() => now});
            restored.untried(old.id);
            losses.begin({booted:7,unread:new Set([project]),first});
            losses.look();
            expect(Object.keys(restored.all())).toEqual(first ? [old.id] : []);
            now += 86400000; losses.look();
            expect(restored.all()[old.id]).toEqual({project,at:first ? 1000000 : now});
        }
        await restoreSessions({projects:() => [project],sessions:{list:async () => ({sessions:[old]}),start} as never,restored,enabled:() => true,closing:() => false,report,booted:async () => 7});
        expect(start).not.toHaveBeenCalled();
    });
    it("opens nothing that an earlier version showed as lost, also if a project could not be read at the first start",async () => {
        const report = vi.fn(), finished = vi.fn();
        await restoreSessions({projects:() => [project],sessions:{list:async () => { throw new Error("x"); }} as never,restored:restoredSessions(),enabled:() => true,closing:() => false,report,finished,booted:async () => 7});
        expect([finished.mock.calls,report.mock.calls.length]).toEqual([[[{booted:7,unread:new Set([project]),first:true}]],1]);
    });
    it("tells which lost sessions go on, so that nobody has to look after them",async () => {
        const all = [lost(),lost()], goesOn = vi.fn();
        await restoring([],() => ({})).run();
        const {sessions,report} = restoring(all,({requestId}) => { if (requestId === all[0].id) throw new Error("x"); return {id:randomUUID()}; });
        await restoreSessions({projects:() => [project],sessions:sessions as never,restored:restoredSessions(),enabled:() => true,closing:() => false,report,goesOn,booted:async () => 0});
        expect(goesOn.mock.calls).toEqual([[all[1].id]]);
    });
    it("tries each only once",async () => {
        const all = [lost()];
        await restoring([],() => ({})).run();
        const first = restoring(all,() => { throw new Error("x"); }), second = restoring(all,() => ({id:randomUUID()}));
        await first.run();
        await second.run();
        expect([first.report.mock.calls.length,second.sessions.start.mock.calls.length]).toEqual([1,0]);
    });
    it("tries one again whose drive did not answer",async () => {
        const all = [lost()];
        await restoring([],() => ({})).run();
        await restoring(all,() => { throw new ProjectError("folder-away","x"); }).run();
        const second = restoring(all,() => ({id:randomUUID()}));
        await second.run();
        expect(second.sessions.start).toHaveBeenCalledOnce();
    });
    it("waits for room on a full disk, and then opens each once",async () => {
        const all = [lost(),lost()], restored = restoredSessions(), report = vi.fn(), full = () => Object.assign(new Error("x"),{code:"ENOSPC"});
        await restoring([],() => ({})).run();
        let notes = 0, starts = 0;
        const start = vi.fn(async (_request: {requestId: string}) => { if (++starts === 1) throw new Error("not saved",{cause:full()}); return {id:randomUUID()}; });
        const list = async () => ({sessions:all}), remove = async ({id}: {id: string}) => { all.splice(all.findIndex(s => s.id === id),1); return {}; }, [first,second] = all.map(s => s.id);
        await restoreSessions({projects:() => [project],sessions:{list,start,remove} as never,enabled:() => true,closing:() => false,report,booted:async () => 0,roomMs:1,
            restored:{...restored,note(...given) { if (++notes < 3) throw full(); restored.note(...given); }}});
        expect(start.mock.calls.map(([r]) => r.requestId)).toEqual([first,first,second]);
        expect(report).toHaveBeenCalledOnce();
    });
    it("waits for room as well if the failure does not name the disk",async () => {
        const all = [lost()], restored = restoredSessions(), id = all[0].id;
        await restoring([],() => ({})).run();
        const start = vi.fn(async () => { if (start.mock.calls.length === 1) throw new TerminalError("owner-not-started","x"); return {id:randomUUID()}; });
        const remove = async () => { all.pop(); return {}; }, answers = [false,false,true];
        await restoreSessions({projects:() => [project],sessions:{list:async () => ({sessions:all}),start,remove} as never,enabled:() => true,closing:() => false,report:vi.fn(),
            booted:async () => 0,roomMs:1,restored,hasRoom:() => answers.shift() ?? true});
        expect(start).toHaveBeenCalledTimes(2);
        expect(start).toHaveBeenLastCalledWith(expect.objectContaining({requestId:id}));
        expect(answers).toEqual([]);
    });
    it("counts as here before although it found nothing at its first start",async () => {
        await restoring([],() => ({})).run();
        expect(restoredSessions().fresh()).toBe(false);
    });
});

describe("the last start of Windows",() => {
    const event = (type: string, at: string) => `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>27</EventID><TimeCreated SystemTime='${at}'/></System><EventData><Data Name='BootType'>${type}</Data></EventData></Event>`;
    it("counts a fast start, and not a return from hibernation",async () => {
        const [a,b,c] = ["2026-12-01T01:00:00.1234567Z","2026-12-02T01:00:00.0000000Z","2026-12-03T01:00:00.0000000Z"];
        expect(lastWindowsStart(event("0x2",c) + event("0x1",b) + "\r\n" + event("0x0",a))).toBe(Date.parse(b));
        expect(lastWindowsStart("")).toBeUndefined();
        const soon = new Date(Date.now() - 1000).toISOString();
        expect(await bootedAt(true,async () => event("0x1",soon))).toBe(Date.parse(soon));
        expect(await bootedAt(true,async () => "")).toBeLessThanOrEqual(Date.now());
    });
});

describe("the thread that asks Docker",() => {
    const prepared = {invocation:JSON.parse(JSON.stringify(dockerInvocation())) as unknown,containerId:"a".repeat(64),cwd:"/project/x"};
    /** Each thread says what its answers are. */
    function threads(...answers: object[]) {
        const terminated: number[] = [];
        let now = 0, made = 0;
        const open = () => {
            const own = made++, thread = Object.assign(new EventEmitter(),{unref() { /* it is no thread */ },terminate:async () => { terminated.push(own); return 0; },
                postMessage({id}: Question) { queueMicrotask(() => thread.emit("message",{id,...answers[own]})); }});
            return thread as unknown as Worker;
        };
        return {terminated,lookup:containerLookup(open,async () => undefined,() => now),made:() => made,later() { now += 60000; }};
    }
    it("looks for the engine again before a new session, and once more before it says that there is none",async () => {
        const none = {refused:{code:"engine-missing",message:"x"}}, t = threads(none,{value:prepared},{value:{...prepared,cwd:"/project/y"}});
        await expect(t.lookup.running("/a","/a")).rejects.toMatchObject({code:"engine-missing"});
        await expect(t.lookup.running("/a","/a")).rejects.toMatchObject({code:"engine-missing"});
        expect(t.made()).toBe(1);
        t.later();
        expect(await t.lookup.running("/a","/a")).toMatchObject({cwd:"/project/x"});
        t.later();
        // Looking goes on with the engine that works.
        await t.lookup.running("/a","/a");
        expect(t.made()).toBe(2);
        expect(await t.lookup.prepared("/a","/a")).toMatchObject({cwd:"/project/y"});
        expect(t.terminated).toEqual([0,1]);
    });
});

describe("the parent of a server",() => {
    it("on Windows is another process if its number came back",async () => {
        const starts = ["a","b"], same = parentWatch(process.ppid,true,async () => "a",() => "running" as never);
        expect(await same()).toBe(true);
        expect(await parentWatch(process.ppid,true,async () => starts.shift()!,() => "running" as never)()).toBe(false);
        expect(await parentWatch(process.ppid,true,async () => "a",() => "exited" as never)()).toBe(false);
        expect(await parentWatch(process.ppid,true,async () => null,() => "running" as never)()).toBe(true);
        expect(await parentWatch(process.ppid + 1,false)()).toBe(false);
    });
    it("no longer listens for signals itself once it only watches its successor",async () => {
        const next = join(home,"next.mjs"), order: string[] = [];
        writeFileSync(next,"process.exit(0);");
        await replaceServer({stop:async () => void order.push("stop"),stopped:() => false,watching:() => void order.push("watching")},next,undefined,undefined,async () => false);
        expect(order).toEqual(["stop","watching"]);
        await replaceServer({stop:async () => void order.push("stop"),stopped:() => false,watching:() => void order.push("wrong")},next,1,undefined,async () => true);
        expect(order).toEqual(["stop","watching","stop"]);
    });
});

describe("a first input",() => {
    const base = {provider:"claude" as const,profile:"default",port:4321,key:"k",entry:"/ccc/index.js",environment:"local"};
    it("may begin with a dash without naming an option",() => {
        const args = (text: string) => agentCommand({...base,program:{file:"claude",args:[]},cwd:home,prompt:{text,mode:"terminal"}}).args.at(-1);
        expect([args("- 첫째\n- 둘째"),args("--help")]).toEqual(["\n- 첫째\n- 둘째","\n--help"]);
    });
    it("is refused with its reason if Windows takes no command of that length",() => {
        const command = (text: string) => ({file:"C:\\claude.exe",args:[text],cwd:home,mode:"pty" as const,env:{}});
        expect(windowsCommandLength({file:"a",args:['x"\\']})).toBe('"a" "x\\"\\\\" '.length);
        expect(() => fitting(command("가".repeat(32000)),false,true)).not.toThrow();
        expect(() => fitting(command("가".repeat(32000)),true,true)).toThrow(/자쯤 깁니다/);
        expect(() => fitting(command('"'.repeat(20000)),false,true)).toThrow(expect.objectContaining({code:"unsupported"}));
        expect(() => fitting(command("가".repeat(90000)),false,false)).not.toThrow();
    });
});

it.skipIf(process.platform === "win32")("finds a CLI that was installed for the user after this server started",async () => {
    mkdirSync(join(home,".local/bin"),{recursive:true});
    const file = join(home,".local/bin/claude");
    writeFileSync(file,"#!/bin/sh\necho 1.2.3\n");
    chmodSync(file,0o755);
    vi.stubEnv("HOME",home); vi.stubEnv("PATH","/nowhere");
    expect((await startOf("claude",home)).file).toBe(file);
});

describe("ccc commands in other terminals",() => {
    const lock = (startToken: string) => JSON.stringify({version:2,pid:process.pid,startToken});
    it("are told apart from a later process with the same number, as the system answers",async () => {
        const ask = vi.fn(async () => "win:1");
        const here = await claimLiveness(lock("win:1"),"win32",ask), other = await claimLiveness(lock("win:2"),"win32",ask);
        expect([here,other]).toEqual(["active","stale"]);
        expect(await claimLiveness(lock("win:1"),"win32",async () => null)).toBe("unknown");
    });
    it("are found on Windows although a claim counts the start in ticks",async () => {
        const start = "windows:2026-12-26T08:24:43.5591385Z", claim = encodeSessionClaim(process.pid,start);
        expect(claim).not.toContain(start);
        expect(await claimLiveness(claim,"win32",async () => start)).toBe("active");
        expect(await claimLiveness(claim,"win32",async () => start.replace("43.5","44.5"))).toBe("stale");
        expect(await claimLiveness(lock(start),"win32",async () => start)).toBe("active");
    });
    it("are not asked about again and again if the system gives no answer",async () => {
        const root = join(home,"app"), id = getProjectId(root);
        mkdirSync(locksDir(),{recursive:true});
        writeFileSync(join(locksDir(),`${id}--${randomUUID()}.lock`),lock("x"));
        let now = 0;
        const look = vi.fn(async () => "unknown" as const), commands = runningCommands(look,() => now);
        await Promise.all([commands(root),commands(root)]);
        await commands(root);
        expect(look).toHaveBeenCalledTimes(1);
        now = 31000;
        await commands(root);
        expect(look).toHaveBeenCalledTimes(2);
    });
});

it("notes what the user archived while it ran, and forgets what is no longer archived",async () => {
    const id = randomUUID(), later = laterArchives();
    later.add(project,id,1);
    const sessions = createSessions({projects:{list:() => []} as never,owner:ownerOf(() => ({sessions:[]})),entry:"/ccc.js",hosted:() => undefined,host:async () => { throw new Error("none"); },later});
    await sessions.archiveLeft();
    expect(later.all()).toEqual({});
});
