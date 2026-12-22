import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeAccountPorts } from "../account/composition/native.js";
import { accountFeature } from "../account/presentation/feature.js";
import { coordinator } from "../agent/adapters/server.js";
import { accountsInUse, releaseSession } from "../credentials/adapters/account-routing.js";
import { loginIdentity } from "../credentials/adapters/login.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { captureNativeRuntimeInvocation } from "../container-runtime.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { sessionNames } from "../server/adapters/names.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import type { Hold } from "../terminal/application/hold.js";
import { UnansweredRequest } from "../terminal/domain/session.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real session, account and project code. The terminal owner and the logins are stand-ins.
let home: string, logins: StandinLogins, project: string, context: FeatureContext, feature: Feature, agents: ReturnType<typeof coordinator>, sessions: Sessions;
let invocation: PreparedDocker["invocation"], container: string;
let open: {id: string; pid: number; state: string; refs: object; project: string; args: string[]; env: Record<string,string>}[], confirm: "yes" | "late" | "never", suspended: boolean;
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
const hour = 3600_000;

beforeEach(async () => {
    home = temporaryHome(); open = []; confirm = "yes"; suspended = false; invocation = {} as never; container = "a".repeat(64);
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    logins = await standinLogins(home,0);
    createProfile("work"); mkdirSync(join(home,"app"));
    logins.codex("work","A",Date.now() + hour);
    const projects = nativeProjects(), events = createEvents(Date.now,error => { throw error; });
    project = projects.open(join(home,"app")).project.id;
    context = {events,projects,owner,operations:nativeOperations(),services:{}} as unknown as FeatureContext;
    feature = accountFeature(changed => nativeAccountPorts(changed,logins.host,async (provider,profile) => ({provider,profile,windows:[],state:"failed"})))(context);
    agents = coordinator(() => () => {},20000);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()};
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => context.services.accounts,claim:async () => undefined,
        names:sessionNames({enabled:() => true,report:error => { throw error; }}),
        // Docker agents join a container that the user prepared before.
        container:(_root,cwd) => ({invocation,containerId:container,cwd})});
});
afterEach(() => { void feature.stop?.(); agents.shutdown(); logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const signOut = () => { rmSync(join(home,".ccc/server/account/logins"),{recursive:true}); rmSync(join(home,".ccc/profiles/work/codex/auth.json"),{force:true}); };
const connect = (source = "work", alias = "office") => apply({kind:"connect",profile:"work",runtime:"codex",source,alias});
async function apply(change: object) {
    const {accountPreview,accountApply} = feature.actions!;
    const {stamp} = await accountPreview.run({change} as never) as {stamp: string};
    await accountApply.run({change,stamp,requestId:randomUUID()} as never);
}
function start(extra: Partial<StartSession> = {}) {
    return sessions.start({project,environment:"docker",runtime:"codex",profile:"work",origin:"user",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...extra});
}

it("settles the count of a start that nobody confirmed", {timeout:20000}, async () => {
    await connect();
    confirm = "never"; suspended = true;
    await expect(start()).rejects.toMatchObject({code:"unconfirmed"});
    expect(accountsInUse("codex")).toHaveLength(1);
    suspended = false;
    await vi.waitFor(() => expect(accountsInUse("codex")).toEqual([]),{timeout:12000});
    confirm = "late";
    await expect(start()).rejects.toMatchObject({code:"unconfirmed"});
    const {id} = open.at(-1)!;
    // From here on the process of the session counts, not this server.
    await vi.waitFor(() => { releaseSession("codex",id); expect(accountsInUse("codex")).toEqual([]); },{timeout:5000});
    expect(context.services.accounts!.accountOf(id)?.label).toBe("office");
});

it("settles delegated work in the same way", {timeout:20000}, async () => {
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
    await vi.waitFor(() => expect(finish).toHaveBeenCalledExactlyOnceWith(false,expect.stringContaining("nothing was started")),{timeout:12000});
    expect(never).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:"undelivered"}));
    expect(opened).toHaveBeenCalledOnce();
});

it("counts sessions of an earlier server again and forgets them at their end", async () => {
    await connect();
    const {id} = await start();
    releaseSession("codex",id);
    expect(accountsInUse("codex")).toEqual([]);
    await feature.start!();
    expect(accountsInUse("codex")).toEqual([loginIdentity("A","A")]);
    await feature.stop!(); await feature.start!();
    expect(accountsInUse("codex")).toHaveLength(1);
    context.events.publish({type:"session.ended",project,session:id,data:{runtime:"codex",known:true}});
    expect(accountsInUse("codex")).toEqual([]);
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

/** What the prompt hook of a CLI reports, and the end of its process. */
const says = (session: string, id: string, runtime = "codex", profile: {profile?: string} = {profile:"work"}) => context.services.accounts!.conversation!(session,id,{...profile,runtime});
const end = (id: string) => { open.find(s => s.id === id)!.state = "exited"; };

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
    for (const other of [{runtime:"claude" as const},{profile:"default"},{environment:"local" as const,profile:"default"},{folder:"src"},{prompt:{text:"go",mode:"terminal" as const}},{runtime:"shell" as const}]) {
        mkdirSync(join(home,"app/src"),{recursive:true});
        await expect(start({resumeOf:first.id,...other}),JSON.stringify(other)).rejects.toMatchObject({code:"unsupported"});
    }
    signOut();
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"account-login"});
});

it("does not offer or open an Antigravity conversation whose container was replaced", async () => {
    const offered = async (id: string) => (await sessions.list(project)).sessions.find(s => s.id === id && "resumable" in s) !== undefined;
    const first = await start({runtime:"antigravity"});
    end(first.id);
    expect(await offered(first.id)).toBe(true);
    const again = await start({runtime:"antigravity",resumeOf:first.id});
    expect(open.at(-1)!.args).toContain("--continue");
    end(again.id);
    container = "b".repeat(64);
    const count = open.length;
    await expect(start({runtime:"antigravity",resumeOf:first.id})).rejects.toMatchObject({code:"conversation-gone"});
    expect(open).toHaveLength(count);
    expect([await offered(first.id),await offered(again.id)]).toEqual([false,false]);
    const fresh = await start({runtime:"antigravity"});
    end(fresh.id);
    expect(await offered(fresh.id)).toBe(true);
});

it("asks before it continues an Antigravity conversation if nobody knows whether its container was replaced", async () => {
    const records = join(home,".ccc/server/sessions/containers.json"), resume = (more: Partial<StartSession> = {}) => start({runtime:"antigravity",resumeOf:first.id,...more});
    const first = await start({runtime:"antigravity"});
    end(first.id);
    // Never recorded, or pushed out by later sessions.
    rmSync(records);
    const sent = open.length, known = agents.registry.list().length;
    await expect(resume()).rejects.toMatchObject({code:"conversation-unverified"});
    writeFileSync(records,"{",{mode:0o600});
    await expect(resume()).rejects.toMatchObject({code:"conversation-unverified"});
    expect([open.length,agents.registry.list().length]).toEqual([sent,known]);
    rmSync(records);
    const again = await resume({evenIfGone:true});
    expect(open.at(-1)!.args).toContain("--continue");
    end(again.id);
    // From now on it is known.
    end((await resume({resumeOf:again.id})).id);
    container = "b".repeat(64);
    await expect(resume({resumeOf:again.id,evenIfGone:true})).rejects.toMatchObject({code:"conversation-gone"});
});

it("takes nothing for a conversation whose container was replaced, and asks the terminal owner nothing", async () => {
    const first = await start({runtime:"antigravity"});
    end(first.id);
    container = "b".repeat(64);
    const known = agents.registry.list().map(a => a.id), requestId = randomUUID(), sent = open.length;
    // The same request fails for its own reason again, not because of something the first one left.
    for (let i = 0; i < 2; i++)
        await expect(start({runtime:"antigravity",resumeOf:first.id,requestId})).rejects.toMatchObject({code:"conversation-gone"});
    expect(agents.registry.list().map(a => a.id)).toEqual(known);
    expect(sessions.isStarting(project,context.projects.list()[0].checkouts[0].id)).toBe(false);
    expect(accountsInUse("agy")).toEqual([]);
    expect(open).toHaveLength(sent);
});

it("lists an agent as unknown until its start is confirmed, and as ended or not at all afterwards", async () => {
    const {registry} = agents, place = {checkout:context.projects.list()[0].checkouts[0].id};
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

it("does not open the conversation of an unknown account with an account that the request names", async () => {
    // Its CLI had not recorded the account yet when it reported the conversation.
    rmSync(join(home,".ccc/profiles/work/codex/auth.json"));
    const first = await start();
    says(first.id,randomUUID()); end(first.id);
    logins.codex("work","A",Date.now() + hour);
    await connect();
    const {account} = context.services.accounts!.accountOf((await start()).id)!;
    const count = open.length;
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"conversation-account"});
    await expect(start({resumeOf:first.id,account})).rejects.toMatchObject({code:"conversation-account"});
    expect(open).toHaveLength(count);
});

it("opens one conversation once, also for two requests at the same time", async () => {
    await connect();
    const first = await start();
    says(first.id,randomUUID()); end(first.id);
    const results = await Promise.allSettled([start({resumeOf:first.id}),start({resumeOf:first.id})]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(open).toHaveLength(2);
});

it("a conversation stays with the account that had it first, whichever session shows it", async () => {
    logins.codex("mac","M",Date.now() + hour);
    await connect(); await connect("mac","private");
    const accounts = context.services.accounts!, label = (id: string) => accounts.accountOf(id)?.label, talk = randomUUID();
    const one = await start(), two = await start();
    expect([label(one.id),label(two.id)]).toEqual(["office","private"]);
    says(one.id,talk);
    // The user picks it from the list inside the CLI, which knows no accounts.
    says(two.id,talk);
    end(one.id); end(two.id);
    expect(label((await start({resumeOf:two.id})).id)).toBe("office");
    expect(accounts.conversationsOf!([one.id,two.id,randomUUID()])).toEqual(new Map([[one.id,talk],[two.id,talk]]));
});

it("continues a conversation of the profile's own login only while that is still signed in", async () => {
    const first = await start();
    says(first.id,randomUUID()); end(first.id);
    end((await start({resumeOf:first.id})).id);
    // Connecting that login changes nothing about who it is.
    await connect();
    const connected = await start({resumeOf:first.id});
    expect(context.services.accounts!.accountOf(connected.id)?.label).toBe("office");
    end(connected.id);
    const change = {kind:"disconnect",profile:"work",account:context.services.accounts!.accountOf(connected.id)!.account};
    await apply(change);
    logins.codex("work","Z",Date.now() + hour);
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"other-account"});
});

/** A session directly on this computer. The CLIs only have to exist. */
function local(runtime: "claude" | "codex" | "antigravity", extra: Partial<StartSession> = {}, apiKey = "") {
    for (const name of ["claude","codex","agy"]) { writeFileSync(join(home,"bin",name),"#!/bin/sh\n"); chmodSync(join(home,"bin",name),0o755); }
    vi.stubEnv("PATH",join(home,"bin") + ":/usr/bin:/bin");
    for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|CODEX)_/.test(name)) vi.stubEnv(name,"");
    vi.stubEnv("ANTHROPIC_API_KEY",apiKey);
    return start({environment:"local",profile:"default",runtime,...extra});
}
it("continues a conversation on this computer only with the login it began with, if CCC knows that", async () => {
    logins.claude("A",Date.now() + hour);
    const first = await local("claude"), talk = randomUUID();
    says(first.id,talk,"claude",{}); end(first.id);
    const again = await local("claude",{resumeOf:first.id});
    expect(open.at(-1)!.args.slice(-2)).toEqual(["--resume",talk]);
    end(again.id);
    logins.claude("B",Date.now() + hour);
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
    logins.claudeProfile("work","C",Date.now() + hour);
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
    await apply({kind:"connect",profile:"work",runtime:"claude",source:"work",alias:"office"});
    end((await start({runtime:"claude",resumeOf:first.id})).id);
    await expect(start({runtime:"claude",resumeOf:lost.id})).rejects.toMatchObject({code:"conversation-account"});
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

it("renews the copy of the login before a Docker shell opens", async () => {
    await connect();
    const file = join(home,".ccc/profiles/work/codex/auth.json");
    // The held login and its copy expired meanwhile.
    logins.codex("work","A",Date.now() - 1000);
    await connect();
    // A script stands for docker. It never reaches the real one.
    writeFileSync(join(home,"bin/docker"),"#!/bin/sh\necho '{\"Name\":\"default\",\"Endpoints\":{\"docker\":{\"Host\":\"unix:///nonexistent\"}}}'"); chmodSync(join(home,"bin/docker"),0o755);
    vi.stubEnv("PATH",join(home,"bin") + ":/usr/bin:/bin"); vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    invocation = captureNativeRuntimeInvocation("docker");
    await start({runtime:"shell"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
    expect(JSON.parse(readFileSync(file,"utf8")).tokens).toMatchObject({account_id:"A",refresh_token:""});
});

it("opens a sign-in without choosing or counting an account", async () => {
    await connect();
    signOut();
    await expect(start()).rejects.toMatchObject({code:"account-login"});
    const session = await start({signIn:true});
    expect(open.at(-1)!.env).toMatchObject({CCC_PROFILE:"work",CCC_SESSION_ACCOUNT:"own"});
    expect(context.services.accounts!.accountOf(session.id)).toBeUndefined();
    expect(accountsInUse("codex")).toEqual([]);
    await expect(start({signIn:true,environment:"local",profile:"default"})).rejects.toMatchObject({code:"unsupported"});
});
