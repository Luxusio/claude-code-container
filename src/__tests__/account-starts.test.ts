import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindingStore } from "../account/adapters/store.js";
import { accountFeature } from "../account/presentation/feature.js";
import { coordinator } from "../agent/adapters/server.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { _setRuntimeInfoForTest, captureNativeRuntimeInvocation } from "../container-runtime.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { restoredSessions } from "../server/adapters/closed.js";
import { sessionNames } from "../server/adapters/names.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import type { Hold } from "../terminal/application/hold.js";
import { UnansweredRequest } from "../terminal/domain/session.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Whether the CLIs are installed on this computer makes no difference here.
vi.mock("../tool/adapters/local.js",async original => ({...await original<typeof import("../tool/adapters/local.js")>(),
    startOf:async () => ({file:process.execPath,args:[]})}));

// Real session, account and project code. The terminal owner and the logins are stand-ins.
let home: string, logins: StandinLogins, project: string, context: FeatureContext, feature: Feature, agents: ReturnType<typeof coordinator>, sessions: Sessions;
let invocation: PreparedDocker["invocation"], container: string;
let continued: ReturnType<typeof vi.fn>;
let open: {id: string; pid: number; state: string; title: string; refs: object; project: string; args: string[]; env: Record<string,string>}[], confirm: "yes" | "late" | "never", suspended: boolean;
const owner = {leftovers:() => [],call:async (method: string, params: any) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open.map(s => ({mode:"pty",...s}))};
    if (method === "opened") {
        if (suspended) throw new UnansweredRequest("owner");
        const session = open.find(s => s.id === params.id);
        return {owner:"owner",opened:session !== undefined,...(session ? {session} : {})};
    }
    if (method !== "start") throw new Error("Unexpected " + method);
    const session = {id:params.id,project:params.project,pid:process.ppid,state:"running",requestId:params.requestId,refs:params.refs,title:params.label + " " + (open.length + 1),args:params.command.args,env:params.command.env};
    if (confirm !== "never") open.push(session);
    if (confirm !== "yes") throw new UnansweredRequest("owner");
    return session;
}} as unknown as OwnerClient;

beforeEach(async () => {
    home = temporaryHome(); open = []; confirm = "yes"; suspended = false; invocation = {} as never; container = "a".repeat(64);
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    // Asks no Docker of this computer.
    _setRuntimeInfoForTest({runtime:"docker"});
    logins = standinLogins(home);
    createProfile("work"); mkdirSync(join(home,"app")); mkdirSync(join(home,"bin"));
    logins.codex("work");
    const projects = nativeProjects(), events = createEvents(Date.now,error => { throw error; });
    project = projects.open(join(home,"app")).project.id;
    context = {events,projects,owner,operations:nativeOperations(),services:{}} as unknown as FeatureContext;
    feature = accountFeature()(context);
    agents = coordinator(() => () => {},20000);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()};
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => context.services.accounts,claim:async () => undefined,
        restored:{...restoredSessions(),continued:(continued = vi.fn()) as never},
        names:sessionNames({enabled:() => true,report:error => { throw error; }}),
        // Docker agents join a container that the user prepared before.
        container:(_root,cwd) => ({invocation,containerId:container,cwd})});
});
afterEach(() => { void feature.stop?.(); agents.shutdown(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const connect = (runtime = "codex") => apply({kind:"connect",profile:"work",runtime,alias:"office"});
async function apply(change: object) {
    const {accountPreview,accountApply} = feature.actions!;
    const {stamp} = await accountPreview.run({change} as never) as {stamp: string};
    await accountApply.run({change,stamp,requestId:randomUUID()} as never);
}
function start(extra: Partial<StartSession> = {}) {
    return sessions.start({project,environment:"docker",runtime:"codex",profile:"work",origin:"user",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...extra});
}

it("settles delegated work in the same way", async () => {
    const opened = vi.fn(), never = vi.fn(), finish = vi.fn();
    const prepare = async (hold: Hold) => {
        hold.take({opened:({pid}) => opened(pid),never});
        return {command:{args:[],env:{}}, refs:{checkouts:[],cwdRef:randomUUID(),environment:"docker",profile:"work",runtime:"codex",origin:"agent"}} as never;
    };
    confirm = "late";
    delegatedJobs(owner,project,randomUUID()).launch(randomUUID(),"codex",finish,prepare);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith(process.ppid));
    // It runs after all, so it is followed.
    expect(finish).not.toHaveBeenCalled();
    confirm = "never";
    delegatedJobs(owner,project,randomUUID()).launch(randomUUID(),"codex",finish,prepare);
    await vi.waitFor(() => expect(finish).toHaveBeenCalledExactlyOnceWith(false,expect.stringContaining("nothing was started")));
    expect(never).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:"undelivered"}));
    expect(opened).toHaveBeenCalledOnce();
});

it("keeps the name that an issue or the user gave when the conversation goes on", async () => {
    await connect();
    const names = sessionNames({enabled:() => true,report:error => { throw error; }}), naming = names.of(project,() => undefined);
    const title = async (id: string) => (await sessions.list(project)).sessions.find(s => s.id === id)!.title;
    let last = await start({title:"PAY-12 결제 · 환불 오류"});
    for (const n of [2,3]) {
        says(last.id,randomUUID()); end(last.id);
        last = await start({resumeOf:last.id});
        expect(await title(last.id)).toBe("PAY-12 결제 · 환불 오류 · Codex " + n);
        // Its next prompt gives no name.
        expect(naming.wanted(last.id)).toBe(false);
    }
    names.rename(project,last.id,"내 이름");
    says(last.id,randomUUID()); end(last.id);
    last = await start({resumeOf:last.id});
    expect(await title(last.id)).toBe("내 이름");
    // Without any name the next prompt still gives it.
    const plain = await start();
    says(plain.id,randomUUID()); end(plain.id);
    last = await start({resumeOf:plain.id});
    expect([await title(last.id),naming.wanted(last.id)]).toEqual(["Codex 6",true]);
});

it("does not revive 메인 대화 or drop wanted:true when resuming or forking a fallback-labeled former main (R6 L8)", async () => {
    await connect();
    const names = sessionNames({enabled:() => true,report:error => { throw error; }}), naming = names.of(project,() => undefined);
    const title = async (id: string) => (await sessions.list(project)).sessions.find(s => s.id === id)!.title;
    const rawTitle = (id: string) => open.find(s => s.id === id)!.title;
    const main = await start({title:"메인 대화"});
    expect(rawTitle(main.id)).toBe("메인 대화 · Codex 1");
    // Demoted before transcript was readable -> fallback label with wanted:true:
    sessions.autoName(project,main.id,undefined,"Codex 1");
    expect(await title(main.id)).toBe("Codex 1");
    says(main.id,randomUUID()); end(main.id);

    // Resuming drops stale raw owner "메인 대화", preserves fallback + wanted:true, and upgrades on real prompt:
    const resumed = await start({resumeOf:main.id});
    expect(rawTitle(resumed.id)).not.toContain("메인 대화");
    expect(await title(resumed.id)).toBe("Codex 1");
    expect(sessions.wantsAutoName(resumed.id)).toBe(true);
    expect(naming.wanted(resumed.id)).toBe(true);
    naming.offer(resumed.id,"재개된 대화 첫 질문");
    expect(await title(resumed.id)).toBe("재개된 대화 첫 질문");
    expect(sessions.wantsAutoName(resumed.id)).toBe(false);

    // Forking also drops stale raw owner "메인 대화", preserves wanted:true, and upgrades on real prompt:
    const forked = await start({forkOf:main.id});
    expect(rawTitle(forked.id)).not.toContain("메인 대화");
    expect(await title(forked.id)).toBe("Codex 1");
    expect(sessions.wantsAutoName(forked.id)).toBe(true);
    naming.offer(forked.id,"복사된 대화 첫 질문");
    expect(await title(forked.id)).toBe("복사된 대화 첫 질문");
});

/** What the prompt hook of a CLI reports, and the end of its process. */
const says = (session: string, id: string, runtime = "codex", profile: {profile?: string} = {profile:"work"}) => context.services.accounts!.conversation!(session,id,{...profile,runtime});
const end = (id: string) => { open.find(s => s.id === id)!.state = "exited"; };

it("tells which lost sessions had the conversation that goes on, so that these do not come back by themselves", async () => {
    await connect();
    const first = await start(), talk = randomUUID();
    says(first.id,talk);
    end(first.id);
    const second = await start({resumeOf:first.id}), other = await start();
    says(other.id,randomUUID());
    for (const s of open) s.state = "lost";
    expect(continued.mock.calls.flatMap(([lost]) => lost)).toEqual([]);
    await expect(start({resumeOf:randomUUID()})).rejects.toThrow();
    await start({resumeOf:first.id});
    expect(continued.mock.calls.at(-1)![0].map((s: {id: string}) => s.id)).toEqual([first.id,second.id]);
});

it("continues exactly the reported conversation, with the account it had, and refuses once that is gone", async () => {
    await connect();
    const first = await start(), talk = randomUUID();
    end(first.id);
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"conversation-unknown"});
    says(first.id,randomUUID()); says(first.id,talk);
    const again = await start({resumeOf:first.id});
    expect(open.at(-1)!.args.slice(-2)).toEqual(["resume",talk]);
    expect(context.services.accounts!.accountOf(again.id)?.account).toBe(context.services.accounts!.accountOf(first.id)?.account);
    // Two CLIs would write to one conversation.
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"conversation-open"});
    end(again.id);
    // Not used yet, so the CLI reported nothing. It still showed the same conversation.
    const third = await start({resumeOf:again.id});
    expect(open.at(-1)!.args.slice(-2)).toEqual(["resume",talk]);
    end(third.id);
    await expect(start({resumeOf:randomUUID()})).rejects.toMatchObject({code:"conversation-unknown"});
    for (const other of [{runtime:"claude" as const},{profile:"default"},{environment:"local" as const,profile:"default"},{folder:"src"},{runtime:"shell" as const}]) {
        mkdirSync(join(home,"app/src"),{recursive:true});
        await expect(start({resumeOf:first.id,...other}),JSON.stringify(other)).rejects.toMatchObject({code:"unsupported"});
    }
    logins.noCodex("work");
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"account-login"});
});

it("lists an agent as unknown until its start is confirmed, and as ended or not at all afterwards", async () => {
    const {registry} = agents, checkout = context.projects.list()[0].checkouts[0].id, place = {checkout,checkouts:[checkout]};
    const state = async (id: string) => (await sessions.list(project)).sessions.find(s => s.id === id)?.state;
    const terminal = registry.open("claude",undefined,"local",undefined,place), own = registry.open("claude");
    expect([await state(terminal),await state(own)]).toEqual(["running","running"]);
    registry.doubt(terminal);
    expect(await state(terminal)).toBe("unknown");
    registry.confirm(terminal);
    expect(await state(terminal)).toBe("running");
    // CCC lost sight of both. The owner showed the end of the one that it had.
    registry.close(terminal,"unknown");
    registry.close(own,"unknown");
    expect([await state(terminal),await state(own)]).toEqual(["unknown","unknown"]);
    registry.over(terminal);
    registry.over(own);
    expect([await state(terminal),await state(own)]).toEqual([undefined,"exited"]);
    registry.remove(own);
    expect(await state(own)).toBeUndefined();
});

it("opens one conversation once, also for two requests at the same time", async () => {
    await connect();
    const first = await start();
    says(first.id,randomUUID()); end(first.id);
    const results = await Promise.allSettled([start({resumeOf:first.id}),start({resumeOf:first.id})]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(open).toHaveLength(2);
});

/** A session directly on this computer. The CLIs only have to exist. */
function local(runtime: "claude" | "codex" | "antigravity", extra: Partial<StartSession> = {}, apiKey = "") {
    const ending = process.platform === "win32" ? ".exe" : "";
    for (const name of ["claude","codex","agy"]) { writeFileSync(join(home,"bin",name + ending),"#!/bin/sh\n"); chmodSync(join(home,"bin",name + ending),0o755); }
    vi.stubEnv("PATH",[join(home,"bin"),"/usr/bin","/bin"].join(delimiter));
    for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|CODEX)_/.test(name)) vi.stubEnv(name,"");
    vi.stubEnv("ANTHROPIC_API_KEY",apiKey);
    return start({environment:"local",profile:"default",runtime,...extra});
}
it("continues a conversation on this computer only with the login it began with, if CCC knows that", async () => {
    logins.claude("A");
    const first = await local("claude"), talk = randomUUID();
    says(first.id,talk,"claude",{}); end(first.id);
    const again = await local("claude",{resumeOf:first.id});
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",talk]);
    end(again.id);
    logins.claude("B");
    const before = open.length;
    for (const id of [first.id,again.id]) await expect(local("claude",{resumeOf:id})).rejects.toMatchObject({code:"other-account"});
    rmSync(join(home,".claude.json"));
    await expect(local("claude",{resumeOf:first.id})).rejects.toMatchObject({code:"other-account"});
    expect(open).toHaveLength(before);
    // With an API key there is no account to compare, neither then nor now.
    const keyed = await local("claude",{},"key"), other = randomUUID();
    says(keyed.id,other,"claude",{}); end(keyed.id);
    await local("claude",{resumeOf:keyed.id},"key");
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",other]);
});

it("learns the account of a conversation at a later prompt, unless another session showed it meanwhile", async () => {
    const record = join(home,".ccc/profiles/work/claude.json");
    logins.claudeProfile("work","C");
    const known = readFileSync(record,"utf8"), unknown = () => writeFileSync(record,"{}");
    unknown();
    const first = await start({runtime:"claude"}), lost = await start({runtime:"claude"}), third = await start({runtime:"claude"}), talk = randomUUID(), shared = randomUUID();
    says(first.id,talk,"claude"); says(lost.id,shared,"claude"); says(third.id,shared,"claude");
    end(first.id);
    await expect(start({runtime:"claude",resumeOf:first.id})).rejects.toMatchObject({code:"conversation-account"});
    writeFileSync(record,known);
    says(first.id,talk,"claude"); says(lost.id,shared,"claude");
    end(lost.id); end(third.id);
    end((await start({runtime:"claude",resumeOf:first.id})).id);
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",talk]);
    await expect(start({runtime:"claude",resumeOf:lost.id})).rejects.toMatchObject({code:"conversation-account"});
    await apply({kind:"connect",profile:"work",runtime:"claude",alias:"office"});
    end((await start({runtime:"claude",resumeOf:first.id})).id);
    await expect(start({runtime:"claude",resumeOf:lost.id})).rejects.toMatchObject({code:"conversation-account"});
});

it("continues a conversation that never had a login, and only while there still is none", async () => {
    const first = await start({runtime:"claude"}), talk = randomUUID();
    says(first.id,talk,"claude"); end(first.id);
    end((await start({runtime:"claude",resumeOf:first.id})).id);
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",talk]);
    logins.claudeProfile("work","A");
    await expect(start({runtime:"claude",resumeOf:first.id})).rejects.toMatchObject({code:"conversation-account"});
});

it("does not open the last Antigravity conversation while another session could have it open", async () => {
    const [a,b] = [await local("antigravity"),await local("antigravity")];
    end(a.id);
    await expect(local("antigravity",{resumeOf:a.id})).rejects.toMatchObject({code:"conversation-open"});
    end(b.id);
    const results = await Promise.allSettled([local("antigravity",{resumeOf:a.id}),local("antigravity",{resumeOf:b.id})]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(open.at(-1)!.args).toContain("--continue");
});

it("continues a Claude conversation of a profile only with the account that had it first", async () => {
    logins.claudeProfile("work","A");
    const begin = (more: Partial<StartSession> = {}) => start({runtime:"claude",...more}), first = await begin(), other = await begin(), talk = randomUUID();
    says(first.id,talk,"claude"); end(first.id);
    logins.claudeProfile("work","B");
    // The user picks it from the list inside the CLI, which knows no accounts.
    says(other.id,talk,"claude"); end(other.id);
    const count = open.length;
    for (const id of [first.id,other.id]) await expect(begin({resumeOf:id})).rejects.toMatchObject({code:"other-account"});
    await connect("claude");
    await expect(begin({resumeOf:first.id})).rejects.toMatchObject({code:"unknown-account"});
    expect(open).toHaveLength(count);
    logins.claudeProfile("work","A");
    await connect("claude");
    const again = await begin({resumeOf:other.id}), accounts = context.services.accounts!;
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",talk]);
    expect(accounts.accountOf(again.id)?.label).toBe("office");
    expect(accounts.conversationsOf!([first.id,other.id,randomUUID()])).toEqual(new Map([[first.id,talk],[other.id,talk]]));
});

it("continues the last Antigravity conversation of a container also in a new one, but not next to a session that shares its files", async () => {
    const first = await start({runtime:"antigravity"});
    end(first.id);
    container = "b".repeat(64);
    expect((await sessions.list(project)).sessions.find(s => s.id === first.id)).toHaveProperty("resumable");
    const beside = await local("antigravity");
    await expect(start({runtime:"antigravity",resumeOf:first.id})).rejects.toMatchObject({code:"conversation-open"});
    end(beside.id);
    await start({runtime:"antigravity",resumeOf:first.id});
    expect(open.at(-1)!.args).toContain("--continue");
});

it("refuses an Antigravity conversation that an earlier CCC kept in a container", async () => {
    const first = await start({runtime:"antigravity"});
    end(first.id);
    bindingStore.update(all => { all.push({session:first.id,account:randomUUID(),label:"old",identity:"a".repeat(64),runtime:"antigravity",profile:"work",usable:"host"} as never); });
    await expect(start({runtime:"antigravity",resumeOf:first.id})).rejects.toMatchObject({code:"conversation-gone"});
    expect(sessions.isStarting(project,context.projects.list()[0].checkouts[0].id)).toBe(false);
});

it("opens a sign-in without an account", async () => {
    await connect();
    logins.noCodex("work");
    await expect(start()).rejects.toMatchObject({code:"account-login"});
    const session = await start({signIn:true});
    expect(open.at(-1)!.env).toMatchObject({CCC_PROFILE:"work"});
    expect(context.services.accounts!.accountOf(session.id)).toBeUndefined();
    await expect(start({signIn:true,environment:"local",profile:"default"})).rejects.toMatchObject({code:"unsupported"});
});
