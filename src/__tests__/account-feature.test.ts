import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountProblem } from "../../web/accounts/parts/blocked.js";
import { nativeAccountPorts } from "../account/composition/native.js";
import { forgetProfile } from "../account/adapters/forget.js";
import { accountFeature } from "../account/presentation/feature.js";
import { leaseAccount, accountsInUse } from "../credentials/adapters/account-routing.js";
import { loginIdentity, plainLogin, takeLogin } from "../credentials/adapters/login.js";
import { quota } from "../credentials/adapters/quota.js";
import type { Quota } from "../credentials/domain/quota.js";
import { parseSessionAccount } from "../credentials/domain/session-account.js";
import { resolveCredentialHostPath } from "../docker.js";
import { buildMcpConfig } from "../mcp-forward.js";
import { createProfile, removeProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { agentCommand } from "../server/composition/agent-start.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { AccountService } from "../server/presentation/services.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real state files, locks and requests. Logins, CLIs and usage answers are stand-ins.
let home: string, logins: StandinLogins, service: AccountService, request: (action: string, input?: object) => Promise<{status: number; body: any}>;
let start: () => Promise<void>, feature: Feature;
let usage: Record<string, Quota["windows"]>, asked: string[], events: ReturnType<typeof createEvents>;
const hour = 3600_000;
function serve(ask: Parameters<typeof nativeAccountPorts>[2] = async (provider,source,identity) => {
    asked.push(identity);
    const windows = usage[identity];
    return {provider,profile:source,windows:windows ?? [],state:windows ? "ready" : "failed"};
}) {
    const ports = (changed: () => void) => nativeAccountPorts(changed,logins.host,ask);
    const context = {events,operations:nativeOperations(),services:{},projects:nativeProjects()} as unknown as FeatureContext;
    feature = accountFeature(ports,50)(context);
    service = context.services.accounts!;
    start = async () => { await feature.start!(); await feature.stop!(); };
    const api = sessionApi({projects:nativeProjects(),owner:undefined as never,sessions:undefined as never,events,features:[feature],changed:async () => undefined});
    request = (action,input = {}) => api({action,...input}) as Promise<{status: number; body: any}>;
}
beforeEach(async () => {
    home = temporaryHome();
    for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    logins = await standinLogins(home,0);
    usage = {}; asked = []; events = createEvents(Date.now,error => { throw error; });
    serve();
});
afterEach(() => { void feature.stop?.(); vi.useRealTimers(); logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
async function apply(change: object) {
    const preview = await request("accountPreview",{change});
    expect(preview).toMatchObject({status:200});
    const applied = await request("accountApply",{change,stamp:preview.body.stamp,requestId:randomUUID()});
    expect(applied).toEqual({status:200,body:{applied:true}});
    return preview.body.effects.map((e: {fact: string}) => e.fact) as string[];
}
/** Nobody is signed in to the profile any more, neither on the host nor in the profile folder. */
const signOut = (profile: string) => { for (const path of [`server/account/logins/${profile}/auth.json`,`profiles/${profile}/codex/auth.json`]) rmSync(join(home,".ccc",path),{force:true}); };
const profileFile = (profile: string) => { try { return JSON.parse(readFileSync(join(home,".ccc/profiles",profile,"codex/auth.json"),"utf8")).tokens as Record<string,string>; } catch { return undefined; } };
const list = async () => (await request("accountList")).body;
/** Mac login A and the work profile's own login B, both usable in "work". */
async function two() {
    createProfile("work");
    logins.codex("mac","A",Date.now() + hour);
    logins.codex("work","B",Date.now() + hour);
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"mac",alias:"personal"});
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    return Object.fromEntries((await list()).accounts.map((a: {alias: string; id: string}) => [a.alias,a.id])) as {personal: string; company: string};
}
const assign = (input: Partial<Parameters<AccountService["assign"]>[0]> = {}) => service.assign({session:randomUUID(),profile:"work",runtime:"codex",...input});

it("previews without writing, refuses a stale preview and applies a repeated request once", async () => {
    createProfile("work");
    logins.codex("mac","A",Date.now() + hour);
    const change = {kind:"connect",profile:"work",runtime:"codex",source:"mac",alias:"personal"};
    const file = join(home,".codex/auth.json"), before = readFileSync(file,"utf8");
    const {body:{stamp,effects}} = await request("accountPreview",{change});
    expect(effects.map((e: {fact: string}) => e.fact)).toEqual(["chooses-connected","renewal-host","login-stays","running-stay"]);
    expect((await list()).accounts).toEqual([]);
    logins.codex("mac","C",Date.now() + hour);
    expect(await request("accountApply",{change,stamp,requestId:randomUUID()})).toMatchObject({status:409,body:{code:"changed"}});
    writeFileSync(file,before);
    const requestId = randomUUID();
    await request("accountApply",{change,stamp,requestId});
    expect(await request("accountApply",{change,stamp,requestId})).toEqual({status:200,body:{applied:true}});
    expect((await list()).accounts).toMatchObject([{alias:"personal",renewal:"host",sessions:0}]);
    expect(events.since(0).events.map(e => e.type)).toEqual(["account.changed"]);
    expect(readFileSync(file,"utf8")).toBe(before);
});

it("answers without identities, tokens or paths", async () => {
    await two();
    await request("accountUsage");
    const text = JSON.stringify(await list()) + readFileSync(join(home,".ccc/server/account/connections.json"),"utf8") + JSON.stringify(events.since(0));
    expect(text).not.toMatch(/access-|refresh-/);
    expect(JSON.stringify(await list())).not.toContain(loginIdentity("A","A"));
    expect(JSON.stringify(await list())).not.toContain(home);
});

it("combines aliases of one real login into one account", async () => {
    await two();
    createProfile("copy");
    logins.codex("copy","A",Date.now() + hour);
    expect(await apply({kind:"connect",profile:"copy",runtime:"codex",source:"copy",alias:"again"})).toContain("same-login");
    const {accounts,profiles} = await list();
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({alias:"personal",sources:["mac","copy"]});
    expect(profiles.find((p: {name: string}) => p.name === "copy").accounts).toEqual([accounts[0].id]);
});

it("chooses the explicit account, then the resumed one, then the least busy one in configured order", async () => {
    const {personal,company} = await two();
    const first = (await assign())!, second = (await assign())!, third = (await assign())!;
    expect([first.label,second.label,third.label]).toEqual(["personal","company","personal"]);
    expect((await assign({account:company}))!.account).toBe(company);
    const session = randomUUID();
    await assign({session,account:company});
    expect((await assign({resumeOf:session}))!.account).toBe(company);
    await expect(assign({resumeOf:session,account:personal})).rejects.toMatchObject({code:"unsupported"});
    await expect(assign({resumeOf:randomUUID()})).rejects.toMatchObject({code:"conversation-account"});
    await expect(assign({account:randomUUID()})).rejects.toMatchObject({code:"unknown-account"});
    first.failed();
    expect(accountsInUse("codex").filter(i => i === loginIdentity("A","A"))).toHaveLength(1);
});

it("hands the session a pinned login without any credential, and the process counts on its own", async () => {
    await two();
    const assigned = (await assign())!;
    expect(parseSessionAccount(assigned.env.CCC_SESSION_ACCOUNT)).toEqual({tool:"codex",identity:loginIdentity("A","A"),sources:["mac"]});
    expect(() => parseSessionAccount("codex:x:mac")).toThrow("Invalid session account");
    vi.stubEnv("OPENAI_API_KEY","other-account");
    const {env} = agentCommand({environment:"docker",provider:"codex",cwd:home,profile:"work",port:1,key:"k",entry:"/ccc.js",account:assigned});
    expect(env).toMatchObject({CCC_PROFILE:"work",CCC_AGENT_KEY:"k"});
    expect(env.OPENAI_API_KEY).toBeUndefined();
    assigned.started(process.ppid);
    expect(accountsInUse("codex")).toEqual([loginIdentity("A","A")]);
    serve();
    expect(accountsInUse("codex")).toEqual([loginIdentity("A","A")]);
});

it("skips used-up and signed-out accounts, waits with a time, and never takes missing usage for a limit", async () => {
    await two();
    const a = loginIdentity("A","A"), b = loginIdentity("B","B"), reset = Date.now() + hour;
    expect(await service.capacity("work","codex")).toEqual({available:true});
    usage[a] = [{label:"5시간",remaining:0,reset}];
    serve();
    expect((await assign())!.label).toBe("company");
    usage[b] = [{label:"주간",remaining:0,reset:reset + 5}];
    serve();
    await expect(assign()).rejects.toMatchObject({code:"account-limit",details:{retryAt:reset}});
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"limit",retryAt:reset});
    usage = {};
    rmSync(join(home,".codex/auth.json"));
    serve();
    expect((await assign())!.label).toBe("company");
    signOut("work");
    await expect(assign()).rejects.toMatchObject({code:"account-login"});
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"login"});
    expect((await list()).accounts.map((x: {blocked: object}) => x.blocked)).toEqual([{reason:"login"},{reason:"login"}]);
});

it("keeps profiles without connections as they were and reports only what it knows", async () => {
    createProfile("plain");
    expect(await service.assign({session:randomUUID(),profile:"plain",runtime:"claude"})).toBeUndefined();
    expect(service.accountOf(randomUUID())).toBeUndefined();
    expect(await service.capacity("plain","claude")).toEqual({available:false,reason:"login"});
    expect(await service.capacity("plain","antigravity")).toEqual({available:true});
    expect(await service.capacity("plain","shell")).toEqual({available:true});
    await expect(service.capacity("missing","claude")).rejects.toMatchObject({code:"unknown-profile"});
});

it("a session keeps its known account after the Mac login changed, but a new one is not started with the wrong login", async () => {
    const {personal} = await two();
    const session = randomUUID();
    await assign({session,account:personal});
    logins.codex("mac","C",Date.now() + hour);
    expect(service.accountOf(session)).toEqual({account:personal,label:"personal",runtime:"codex"});
    expect((await list()).accounts[0].blocked).toEqual({reason:"changed"});
    await expect(assign({account:personal})).rejects.toMatchObject({code:"account-changed"});
    serve();
    expect(service.accountOf(session)?.account).toBe(personal);
});

it("a Claude login of a container stays in its own profile, and its account is unknown once the CLI signed in elsewhere", async () => {
    createProfile("work"); createProfile("other");
    logins.claudeProfile("work","A",Date.now() + hour);
    expect(await request("accountPreview",{change:{kind:"connect",profile:"other",runtime:"claude",source:"work",alias:"x"}})).toMatchObject({status:400,
        body:{code:"unsupported"}});
    expect(await apply({kind:"connect",profile:"work",runtime:"claude",source:"work",alias:"company"})).toContain("renewal-cli");
    const session = randomUUID();
    const assigned = await assign({session,runtime:"claude"});
    expect(assigned!.env).toEqual({CCC_PROFILE:"work"});
    expect(service.accountOf(session)?.label).toBe("company");
    logins.claudeProfile("work","B",Date.now() + hour);
    expect(service.accountOf(session)).toBeUndefined();
});

it("separates MCP servers and shared folders of one profile and leaves the others alone", async () => {
    createProfile("company"); createProfile("personal");
    writeFileSync(join(home,".claude.json"),JSON.stringify({mcpServers:{home:{url:"https://home.example"}}}));
    const file = (name: string) => join(home,".ccc/profiles",name,"claude.json");
    const servers = (name: string) => Object.keys(JSON.parse(readFileSync(file(name),"utf8")).mcpServers);
    buildMcpConfig("company"); buildMcpConfig("personal");
    expect(servers("company")).toContain("home");
    const state = JSON.parse(readFileSync(file("company"),"utf8"));
    writeFileSync(file("company"),JSON.stringify({...state,mcpServers:{...state.mcpServers,office:{url:"https://office.example"}}}));
    const effects = await apply({kind:"separate",profile:"company",separate:true});
    expect(effects).toContain("home-servers-leave");
    buildMcpConfig("company"); buildMcpConfig("company"); buildMcpConfig("personal");
    expect(servers("company")).toContain("office");
    expect(servers("company")).not.toContain("home");
    expect(readFileSync(join(home,".ccc/profiles/company/codex/config.toml"),"utf8")).not.toContain("home.example");
    expect(servers("personal")).toContain("home");
    const agents = {hostDir:".agents",containerDir:"/home/ccc/.agents"};
    expect(resolveCredentialHostPath(agents,"company")).toBe(join(home,".ccc/profiles/company/shared/.agents"));
    expect(resolveCredentialHostPath(agents,"personal")).toBe(join(home,".agents"));
});

it("creates separate profiles and rejects names, paths and unknown input", async () => {
    await apply({kind:"create",profile:"client-a"});
    expect((await list()).profiles.find((p: {name: string}) => p.name === "client-a")).toMatchObject({separate:true,accounts:[]});
    expect(await request("accountPreview",{change:{kind:"create",profile:"mac"}})).toMatchObject({status:400,body:{code:"name-taken",kind:"input"}});
    for (const [change,rule] of [[{kind:"create",profile:"../x"},"소문자"],[{kind:"rename",account:randomUUID(),alias:" "},"별칭"]] as const)
        expect(await request("accountPreview",{change})).toMatchObject({status:400,body:{code:"invalid",kind:"input",message:expect.stringContaining(rule)}});
});

const later = (milliseconds: number) => { const now = Date.now(); vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(now + milliseconds); };

it("tells a failed renewal from a missing login, on the page and to those who wait", async () => {
    const {company} = await two();
    logins.fail(true);
    logins.codex("mac","A",Date.now() - 1000);
    await expect(assign({account:company})).resolves.toMatchObject({label:"company"});
    const account = async () => (await list()).accounts[0];
    expect(await account()).toMatchObject({expired:true});
    expect(await account()).not.toHaveProperty("blocked");
    expect((await account()).renewalFailedAt).toBeUndefined();
    await apply({kind:"disconnect",profile:"work",account:company});
    await expect(assign()).rejects.toMatchObject({code:"account-renewal"});
    expect(await account()).toMatchObject({blocked:{reason:"renewal"},expired:true,renewalFailedAt:expect.any(Number)});
    const room = await service.capacity("work","codex");
    expect(room).toMatchObject({available:false,reason:"renewal"});
    expect("retryAt" in room && room.retryAt).toBeGreaterThan(Date.now());
    rmSync(join(home,".codex/auth.json"));
    await expect(assign()).rejects.toMatchObject({code:"account-login"});
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"login"});
});

it("lets the user choose an account whose last renewal failed, because only a start tries again", async () => {
    const {company} = await two();
    await apply({kind:"disconnect",profile:"work",account:company});
    logins.codex("mac","A",Date.now() - 1000);
    logins.fail(true);
    await expect(assign()).rejects.toMatchObject({code:"account-renewal"});
    logins.fail(false);
    later(60_000);
    const [{id,blocked}] = (await list()).accounts;
    // The list tries nothing, so it still tells what happened last.
    expect(blocked).toEqual({reason:"renewal"});
    expect(accountProblem(blocked)).toMatchObject({usable:true,loginWorks:false});
    await expect(assign({account:id})).resolves.toMatchObject({label:"personal"});
    expect((await list()).accounts[0]).not.toHaveProperty("blocked");
});

it("keeps a known limit until its reset, also when later lookups fail", async () => {
    await two();
    const a = loginIdentity("A","A"), reset = Date.now() + hour / 2;
    usage[a] = [{label:"5시간",remaining:0,reset}]; usage[loginIdentity("B","B")] = [{label:"5시간",remaining:50}];
    expect((await assign())!.label).toBe("company");
    usage = {};
    later(61_000);
    expect((await assign())!.label).toBe("company");
    expect((await request("accountUsage")).body.accounts[0]).toMatchObject({blocked:{reason:"limit",retryAt:reset},usage:{state:"failed",windows:[{remaining:0}],measuredAt:expect.any(Number)}});
    expect((await service.usageOf!((await list()).accounts[0].id))).toEqual({state:"failed",windows:[{label:"5시간",remaining:0,reset}]});
    later(hour / 2);
    expect((await list()).accounts[0]).not.toHaveProperty("blocked");
});

it("offers the usage of connected accounts by ID and of other logins by place", async () => {
    const {personal,company} = await two();
    createProfile("plain");
    logins.claudeProfile("plain","P",Date.now() + hour);
    usage[loginIdentity("A","A")] = [{label:"주간",remaining:40}];
    const rows = await service.usage!();
    expect(rows).toEqual(expect.arrayContaining([
        {provider:"codex",profile:"personal",account:personal,state:"ready",windows:[{label:"주간",remaining:40}]},
        {provider:"codex",profile:"company",account:company,state:"failed",windows:[]},
        {provider:"claude",profile:"plain",state:"failed",windows:[]}]));
    expect(rows).toHaveLength(3);
});

it("does not hold up a start with one account for the renewal of another", async () => {
    const {personal} = await two();
    logins.slow(6000);
    logins.codex("work","B",Date.now() - 1000);
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    let started = Date.now();
    expect((await assign({account:personal}))!.label).toBe("personal");
    expect(logins.refreshes).toEqual([]);
    expect((await assign())!.label).toBe("personal");
    expect(Date.now() - started).toBeLessThan(5000);
    // The renewal goes on for the next start.
    await vi.waitFor(async () => expect((await list()).accounts[1].expired).toBeUndefined(),{timeout:12000});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
}, 30000);

it("lets the user sign in to the profile again and uses the new login only after a look at it", async () => {
    const {company} = await two();
    expect(profileFile("work")).toMatchObject({account_id:"B",refresh_token:""});
    signOut("work");
    await expect(assign({account:company})).rejects.toMatchObject({code:"account-login"});
    const own = (await assign({signIn:true}))!;
    expect(own.env).toEqual({CCC_PROFILE:"work",CCC_SESSION_ACCOUNT:"own"});
    expect(accountsInUse("codex")).toEqual([]);
    logins.codex("work","B",Date.now() + hour);
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    expect((await assign({account:company}))!.account).toBe(company);
    // Another sign-in while CCC holds a working login: shown, not used.
    logins.codex("work","D",Date.now() + hour);
    const {accounts,logins:places} = await list();
    expect(accounts[1]).toMatchObject({alias:"company"});
    expect(places.find((l: {source: string}) => l.source === "work")).toMatchObject({connected:false});
    expect((await assign({account:company}))!.account).toBe(company);
    expect(await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"new"})).toContain("replaces-login");
    expect(profileFile("work")).toMatchObject({account_id:"D",refresh_token:""});
    await expect(assign({account:company})).rejects.toMatchObject({code:"account-login"});
});

it("says before connecting that the login of a profile moves to this computer", async () => {
    createProfile("work"); createProfile("other");
    logins.codex("work","B",Date.now() + hour);
    const {body} = await request("accountPreview",{change:{kind:"connect",profile:"other",runtime:"codex",source:"work",alias:"company"}});
    expect(body.effects).toContainEqual({fact:"login-moves",values:["work"]});
    expect(body.effects.map((e: {fact: string}) => e.fact)).not.toContain("login-stays");
    expect(existsSync(join(home,".ccc/profiles/work/codex/auth.json"))).toBe(true);
});

it("puts the login back when nothing uses it any more, so the profile works as before and with an earlier CCC", async () => {
    createProfile("other");
    const before = (logins.codex("work","B",Date.now() + hour),profileFile("work"));
    createProfile("work");
    for (const profile of ["work","other"]) await apply({kind:"connect",profile,runtime:"codex",source:"work",alias:"company"});
    const [{id}] = (await list()).accounts;
    expect(profileFile("work")!.refresh_token).toBe("");
    const step = async (profile: string) => (await request("accountPreview",{change:{kind:"disconnect",profile,account:id}})).body.effects;
    expect(await step("work")).toContainEqual({fact:"login-stays"});
    await apply({kind:"disconnect",profile:"work",account:id});
    expect(profileFile("work")!.refresh_token).toBe("");
    expect(await step("other")).toContainEqual({fact:"login-returns",values:["work"]});
    // The same when the other profile is removed instead.
    removeProfile("other"); forgetProfile("other");
    expect(profileFile("work")).toEqual(before);
    expect((await list()).logins).toContainEqual(expect.objectContaining({runtime:"codex",source:"work",connected:false}));
    expect(existsSync(join(home,".ccc/server/account/logins/work"))).toBe(false);
});

it("after disconnecting a dead login the CLI can ask for a sign-in, and automations wait", async () => {
    const {company,personal} = await two();
    await apply({kind:"disconnect",profile:"work",account:personal});
    logins.fail(true);
    logins.codex("work","B",Date.now() - 1000);
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    await expect(assign()).rejects.toMatchObject({code:"account-renewal"});
    await apply({kind:"disconnect",profile:"work",account:company});
    expect(await plainLogin("work","codex",[],logins.host)).toBeUndefined();
    expect(profileFile("work")!.refresh_token).toMatch(/^refresh-/);
    expect((await list()).logins.find((l: {source: string}) => l.source === "work")).toMatchObject({connected:false,expired:true,renewalFailedAt:expect.any(Number)});
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"login"});
    logins.codex("work","B",Date.now() + hour);
    expect(await service.capacity("work","codex")).toEqual({available:true});
});

it("puts back a login that was still held although nothing uses it", async () => {
    await two();
    writeFileSync(join(home,".ccc/server/account/connections.json"),JSON.stringify({version:1,content:{accounts:[],profiles:[]}}),{mode:0o600});
    await start();
    expect(profileFile("work")!.refresh_token).toMatch(/^refresh-/);
});

const heldFile = (profile: string) => { try { return JSON.parse(readFileSync(join(home,".ccc/server/account/logins",profile,"auth.json"),"utf8")).tokens as Record<string,string>; } catch { return undefined; } };
it("puts back every unused login it can, and a busy one as soon as its renewal is over", {timeout:20000}, async () => {
    for (const [profile,account] of [["a1","A"],["b2","B"]]) {
        createProfile(profile);
        logins.codex(profile,account,Date.now() + hour);
        await apply({kind:"connect",profile,runtime:"codex",source:profile,alias:account});
    }
    logins.codex("a1","A",Date.now() + 1000);
    takeLogin("a1",loginIdentity("A","A"));
    logins.slow(1500);
    const renewing = service.assign({session:randomUUID(),profile:"a1",runtime:"codex"});
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:5000});
    rmSync(join(home,".ccc/server/account/connections.json"));
    await feature.start!();
    expect([heldFile("a1")?.account_id,heldFile("b2"),profileFile("b2")?.refresh_token]).toEqual(["A",undefined,expect.stringMatching(/^refresh-/)]);
    await renewing;
    await vi.waitFor(() => expect(heldFile("a1")).toBeUndefined(),{timeout:5000});
    // The renewed one, not the one that was used up.
    expect(profileFile("a1")?.refresh_token).toMatch(/^refresh-/);
    expect(logins.refreshes).toMatchObject([{accepted:true}]);
});

it("drops the held login of a profile only when the profile is removed, not when folders are missing", async () => {
    const {company} = await two();
    createProfile("other");
    const folder = join(home,".ccc/profiles");
    renameSync(folder,folder + "-away");
    await start();
    expect(heldFile("work")?.account_id).toBe("B");
    renameSync(folder + "-away",folder);
    await start();
    expect(heldFile("work")?.account_id).toBe("B");
    expect((await list()).accounts.map((a: {id: string}) => a.id)).toContain(company);
    removeProfile("work");
    await start();
    expect(heldFile("work")?.account_id).toBe("B");
    forgetProfile("work");
    expect(existsSync(join(home,".ccc/server/account/logins/work"))).toBe(false);
});

it("a disconnect never loses the held login while the profile has another sign-in, and says what happens to it", async () => {
    const {personal,company} = await two();
    await apply({kind:"disconnect",profile:"work",account:personal});
    const held = heldFile("work")!;
    logins.codex("work","D",Date.now() + hour);
    const own = profileFile("work"), change = {kind:"disconnect",profile:"work",account:company};
    expect((await request("accountPreview",{change})).body.effects).toEqual([{fact:"own-login-again",values:["Codex"]},{fact:"login-waits",values:["work"]},{fact:"running-stay"}]);
    await apply(change);
    await start();
    expect([profileFile("work"),heldFile("work")]).toEqual([own,held]);
    // The profile uses its own sign-in, and another one in its place is announced.
    expect(await plainLogin("work","codex",[],logins.host)).toBeUndefined();
    const next = {kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"next"};
    expect((await request("accountPreview",{change:next})).body.effects).toContainEqual({fact:"login-dropped",values:["work"]});
    // Once that sign-in is gone, the held one comes back.
    rmSync(join(home,".ccc/profiles/work/codex/auth.json"));
    expect(await plainLogin("work","codex",[],logins.host)).toMatchObject({identity:loginIdentity("B","B")});
    await start();
    expect([profileFile("work"),heldFile("work")]).toEqual([held,undefined]);
});

it("disconnects an account although its login cannot go back now, and puts it back later", async () => {
    const {personal,company} = await two();
    await apply({kind:"disconnect",profile:"work",account:personal});
    const held = heldFile("work")!, file = join(home,".ccc/profiles/work/codex/auth.json");
    rmSync(file,{force:true});
    mkdirSync(join(file,"in the way"),{recursive:true});
    await apply({kind:"disconnect",profile:"work",account:company});
    expect((await list()).accounts).toEqual([]);
    expect(heldFile("work")).toEqual(held);
    rmSync(file,{recursive:true});
    await vi.waitFor(() => expect(profileFile("work")).toEqual(held));
    expect(heldFile("work")).toBeUndefined();
});

it("connects the held login again next to an API key and does not announce its loss", async () => {
    const {personal,company} = await two();
    await apply({kind:"disconnect",profile:"work",account:personal});
    const held = heldFile("work")!, file = join(home,".ccc/profiles/work/codex/auth.json"), key = JSON.stringify({auth_mode:"apikey",OPENAI_API_KEY:"stand-in",tokens:null});
    writeFileSync(file,key);
    expect(await apply({kind:"disconnect",profile:"work",account:company})).toContain("login-waits");
    expect(await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"})).toEqual(["chooses-connected","renewal-host","login-stays","running-stay"]);
    expect([readFileSync(file,"utf8"),heldFile("work")]).toEqual([key,held]);
    expect((await assign())!.label).toBe("company");
});

it("says that the held login is being renewed when another sign-in should take its place, and takes it afterwards", {timeout:20000}, async () => {
    createProfile("work");
    logins.codex("work","A",Date.now() + 60_000);
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    logins.slow(1500);
    const renewing = assign();
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:10000,interval:10});
    logins.codex("work","B",Date.now() + hour);
    const change = {kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"next"};
    const {body:{stamp}} = await request("accountPreview",{change});
    expect(await request("accountApply",{change,stamp,requestId:randomUUID()})).toMatchObject({status:502,body:{code:"account-renewal"}});
    expect((await list()).accounts).toMatchObject([{alias:"company"}]);
    await renewing;
    await apply(change);
    expect(heldFile("work")).toMatchObject({account_id:"B"});
    // A login that cannot be moved at all is another reason.
    logins.codex("work","C",Date.now() + 400 * 24 * hour);
    const last = {...change,alias:"last"}, preview = await request("accountPreview",{change:last});
    expect(await request("accountApply",{change:last,stamp:preview.body.stamp,requestId:randomUUID()})).toMatchObject({status:502,body:{code:"account-login"}});
});

it("removing the last profile of an account leaves its login where another sign-in took its place", async () => {
    createProfile("work"); createProfile("other");
    logins.codex("work","B",Date.now() + hour);
    await apply({kind:"connect",profile:"other",runtime:"codex",source:"work",alias:"company"});
    const held = heldFile("work")!;
    logins.codex("work","D",Date.now() + hour);
    removeProfile("other"); forgetProfile("other");
    expect(profileFile("work")!.account_id).toBe("D");
    expect(heldFile("work")).toEqual(held);
});

it("a disconnect keeps the newer sign-in to the same account and says that the older file goes", async () => {
    const {company} = await two();
    logins.codex("work","B",Date.now() + hour);
    const own = profileFile("work");
    expect(await apply({kind:"disconnect",profile:"work",account:company})).toContain("login-newer");
    expect([profileFile("work"),heldFile("work")]).toEqual([own,undefined]);
});

it("asks for usage with any copy of an account that works", async () => {
    createProfile("work");
    logins.codex("work","A",Date.now() - 1000);
    logins.codex("mac","A",Date.now() + hour);
    const identity = loginIdentity("A","A");
    for (const source of ["work","mac"]) await apply({kind:"connect",profile:"work",runtime:"codex",source,alias:"one"});
    expect((await list()).accounts).toMatchObject([{sources:["work","mac"]}]);
    const seen: string[] = [], server = createServer((req,res) => { seen.push(req.headers.authorization!); res.end(JSON.stringify({rate_limit:{primary_window:{used_percent:100,limit_window_seconds:18000,reset_at:Math.floor(Date.now() / 1000) + 3600}}})); });
    server.listen(0,"127.0.0.1"); await once(server,"listening");
    const url = "http://127.0.0.1:" + (server.address() as {port: number}).port, urls = {claude:url,codex:url};
    try {
        serve((provider,source,expected,sources) => quota(provider,source,logins.host,urls,expected,sources));
        expect((await request("accountUsage")).body.accounts[0]).toMatchObject({usage:{state:"ready"},blocked:{reason:"limit"}});
        await expect(assign()).rejects.toMatchObject({code:"account-limit"});
        expect(logins.refreshes).toEqual([]);
        expect(seen).toHaveLength(1);
        // A copy that only a container renews is good enough while it works.
        logins.claude("C",Date.now() - 1000); logins.fail(true);
        logins.claudeProfile("work","C",Date.now() + hour);
        await quota("claude","mac",logins.host,urls,loginIdentity("C","org"),["mac","work"]);
        expect(seen[1]).toBe("Bearer access-of-C");
        expect(identity).toHaveLength(64);
    } finally { server.close(); }
});

it("a new profile inherits nothing from a removed one of the same name", async () => {
    await two();
    // As `rm -rf` or an earlier version would leave it.
    removeProfile("work");
    const before = await list();
    expect(before.accounts).toEqual([]);
    expect(before.logins).toMatchObject([{source:"mac",connected:false}]);
    await apply({kind:"create",profile:"work"});
    expect((await list()).profiles.find((p: {name: string}) => p.name === "work")).toMatchObject({accounts:[],separate:true});
    expect(await assign()).toBeUndefined();
    expect(existsSync(join(home,".ccc/server/account/logins/work"))).toBe(false);
});

it("shows the current alias of an account for sessions that already run", async () => {
    const {personal} = await two(), session = randomUUID();
    await assign({session,account:personal});
    await apply({kind:"rename",account:personal,alias:"renamed"});
    expect(service.accountOf(session)?.label).toBe("renamed");
});

it("names the pool variable that chooses for a profile without connections", async () => {
    await two();
    vi.stubEnv("CCC_CODEX_ACCOUNTS","default,work");
    const {profiles} = await list();
    expect(profiles.map((p: {name: string; routed: string[]}) => [p.name,p.routed])).toEqual([["default",["codex"]],["work",[]]]);
});

it("does not count another process that got the number of an ended session", async () => {
    const lease = leaseAccount("codex",loginIdentity("A","A"),process.pid,randomUUID()), folder = join(home,".ccc/run/accounts-codex");
    expect(accountsInUse("codex")).toHaveLength(1);
    // Written long before this process started.
    utimesSync(join(folder,readdirSync(folder).find(n => n.endsWith(".lease"))!),1000,1000);
    expect(accountsInUse("codex")).toEqual([]);
    lease.dispose();
});

it("a separate profile keeps every server of its own and loses each copy, also of a server that is gone at home", async () => {
    createProfile("company");
    const file = join(home,".ccc/profiles/company/claude.json"), at = (servers: string[]) => writeFileSync(join(home,".claude.json"),JSON.stringify({mcpServers:Object.fromEntries(servers.map(s => [s,{url:"https://" + s + ".example",headers:{Authorization:"Bearer private-" + s}}]))}));
    const servers = () => Object.keys(JSON.parse(readFileSync(file,"utf8")).mcpServers);
    const add = (name: string) => { const state = JSON.parse(readFileSync(file,"utf8")); state.mcpServers[name] = {command:name}; writeFileSync(file,JSON.stringify(state)); };
    at(["notes","bank"]);
    buildMcpConfig("company");
    at(["notes"]);
    add("office");
    const change = {kind:"separate",profile:"company",separate:true};
    const {effects} = (await request("accountPreview",{change})).body;
    expect(effects).toContainEqual({fact:"home-servers-leave",values:["bank","notes"]});
    expect(effects).toContainEqual({fact:"own-servers-stay",values:["office"]});
    await apply(change);
    expect(readFileSync(file,"utf8")).not.toContain("private-");
    for (const name of ["playwright","lab"]) add(name);
    buildMcpConfig("company"); buildMcpConfig("company");
    expect(servers()).toEqual(["chrome-devtools","device-lab","office","playwright","lab"]);
    const damaged = readFileSync(file,"utf8").slice(0,-20);
    writeFileSync(file,damaged);
    expect(() => buildMcpConfig("company")).toThrow("left unchanged");
    expect(readFileSync(file,"utf8")).toBe(damaged);
});

it("refuses damaged state instead of mixing settings", () => {
    mkdirSync(join(home,".ccc/server/account"),{recursive:true,mode:0o700});
    writeFileSync(join(home,".ccc/server/account/connections.json"),"{",{mode:0o600});
    expect(() => buildMcpConfig("work")).toThrow("damaged");
});

it("asks the provider once for simultaneous readers of one account", async () => {
    await two();
    asked.length = 0;
    serve();
    await Promise.all([request("accountUsage"),request("accountUsage"),service.capacity("work","codex")]);
    expect([...asked].sort()).toEqual([loginIdentity("A","A"),loginIdentity("B","B")].sort());
    leaseAccount("codex",loginIdentity("A","A"),process.pid).dispose();
});

it("calls a profile that the page did not take from its list an error of the page, and only looks where nothing changes", async () => {
    for (const change of [{kind:"separate",profile:"Not A Profile",separate:true},{kind:"connect",profile:"work",runtime:"codex",source:"../x",alias:"a"},
        {kind:"delete",profile:"client-a"}])
        expect(await request("accountPreview",{change})).toMatchObject({status:500,body:{code:"bad-request",kind:"defect"}});
    // Asking for the usage can renew a login.
    expect(Object.entries(feature.actions!).filter(([,action]) => action.reads).map(([name]) => name)).toEqual(["accountList","accountPreview"]);
});
