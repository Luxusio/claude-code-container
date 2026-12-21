import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeAccountPorts } from "../account/composition/native.js";
import { accountFeature } from "../account/presentation/feature.js";
import { coordinator } from "../agent/adapters/server.js";
import { accountsInUse, releaseSession } from "../credentials/adapters/account-routing.js";
import { loginIdentity } from "../credentials/adapters/login.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs } from "../server/adapters/jobs.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { TerminalError } from "../terminal/domain/session.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real session, account and project code. The terminal owner and the logins are stand-ins.
let home: string, logins: StandinLogins, project: string, context: FeatureContext, feature: Feature, agents: ReturnType<typeof coordinator>, sessions: Sessions;
let open: {id: string; pid: number; state: string; refs: object; project: string; args: string[]; env: Record<string,string>}[], confirm: "yes" | "late" | "never";
const owner = {leftovers:() => [],call:async (method: string, params: any) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open.map(s => ({mode:"pty",...s}))};
    if (method !== "start") throw new Error("Unexpected " + method);
    const session = {id:params.id,project:params.project,pid:process.ppid,state:"running",requestId:params.requestId,refs:params.refs,args:params.command.args,env:params.command.env};
    if (confirm !== "never") open.push(session);
    if (confirm !== "yes") throw new TerminalError("unconfirmed","The terminal did not confirm this request.");
    return session;
}} as unknown as OwnerClient;
const hour = 3600_000;

beforeEach(async () => {
    home = temporaryHome(); open = []; confirm = "yes";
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
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => context.services.accounts,
        // Docker agents join a container that the user prepared before.
        container:(_root,cwd) => ({invocation:{} as never,containerId:"a".repeat(64),cwd})});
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
    return sessions.start({project,environment:"docker",runtime:"codex",profile:"work",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...extra});
}

it("settles the count of a start that nobody confirmed", {timeout:20000}, async () => {
    await connect();
    confirm = "never";
    await expect(start()).rejects.toMatchObject({code:"unconfirmed"});
    expect(accountsInUse("codex")).toHaveLength(1);
    await vi.waitFor(() => expect(accountsInUse("codex")).toEqual([]),{timeout:12000});
    confirm = "late";
    await expect(start()).rejects.toMatchObject({code:"unconfirmed"});
    const {id} = open.at(-1)!;
    // From here on the process of the session counts, not this server.
    await vi.waitFor(() => { releaseSession("codex",id); expect(accountsInUse("codex")).toEqual([]); },{timeout:5000});
    expect(context.services.accounts!.accountOf(id)?.label).toBe("office");
});

it("settles delegated work in the same way", async () => {
    const opened = vi.fn(), finish = vi.fn(), prepare = async () => ({command:{args:[],env:{}}}) as never;
    confirm = "late";
    delegatedJobs(owner,project,randomUUID()).launch(randomUUID(),"codex",finish,prepare,opened);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith(process.ppid));
    expect(finish).toHaveBeenCalledExactlyOnceWith(undefined,expect.any(String));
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

/** What the prompt hook of a CLI reports, and the end of its process. */
const says = (session: string, id: string, runtime = "codex") => context.services.accounts!.conversation!(session,id,{profile:"work",runtime});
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
    for (const other of [{runtime:"claude" as const},{profile:"default"},{environment:"local" as const,profile:"default"},{folder:"src"},{prompt:"go"},{runtime:"shell" as const}]) {
        mkdirSync(join(home,"app/src"),{recursive:true});
        await expect(start({resumeOf:first.id,...other}),JSON.stringify(other)).rejects.toMatchObject({code:"unsupported"});
    }
    signOut();
    await expect(start({resumeOf:first.id})).rejects.toMatchObject({code:"account-login"});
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
