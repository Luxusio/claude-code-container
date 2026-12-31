// Real state files, locks and requests. The login files are stand-ins that nobody may open.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetProfile } from "../account/adapters/forget.js";
import { connectionStore } from "../account/adapters/store.js";
import { nativeAccountPorts } from "../account/composition/native.js";
import type { AccountPorts } from "../account/ports/index.js";
import { accountFeature } from "../account/presentation/feature.js";
import { loginIdentity } from "../credentials/adapters/login.js";
import { forgetSharedTools, noteSharedTools } from "../credentials/adapters/tool-folders.js";
import { resolveCredentialHostPath } from "../docker.js";
import { buildMcpConfig } from "../mcp-forward.js";
import { createProfile, removeProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { AccountService } from "../server/presentation/services.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, logins: StandinLogins, service: AccountService, request: (action: string, input?: object) => Promise<{status: number; body: any}>;
let feature: Feature, ports: AccountPorts, events: ReturnType<typeof createEvents>;
const hour = 3600_000;
function serve() {
    const context = {events,operations:nativeOperations(),services:{},projects:nativeProjects()} as unknown as FeatureContext;
    feature = accountFeature(changed => ports = nativeAccountPorts(changed),50)(context);
    service = context.services.accounts!;
    const api = sessionApi({projects:nativeProjects(),owner:undefined as never,sessions:undefined as never,events,features:[feature],changed:async () => undefined});
    request = (action,input = {}) => api({action,...input}) as Promise<{status: number; body: any}>;
}
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    // Whoever runs the tests can have a key or a folder of their own. Then nobody knows the account on this computer.
    for (const name of Object.keys(process.env)) if (/^(?:ANTHROPIC|CLAUDE|CODEX)_|^CCC_(?:PROFILE|.*_ACCOUNTS)$/.test(name)) vi.stubEnv(name,"");
    logins = standinLogins(home);
    events = createEvents(Date.now,error => { throw error; });
    serve();
});
afterEach(() => { void feature.stop?.(); vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const facts = (body: {effects: {fact: string}[]}) => body.effects.map(e => e.fact);
async function apply(change: object) {
    const preview = await request("accountPreview",{change});
    expect(preview).toMatchObject({status:200});
    expect(await request("accountApply",{change,stamp:preview.body.stamp,requestId:randomUUID()})).toEqual({status:200,body:{applied:true}});
    return facts(preview.body);
}
const list = async () => (await request("accountList")).body;
const profileOf = async (name: string) => (await list()).profiles.find((p: {name: string}) => p.name === name);
const connect = (alias = "office", runtime = "codex", profile = "work") => ({kind:"connect",profile,runtime,alias});
async function office() {
    createProfile("work"); logins.codex("work");
    await apply(connect());
    return (await list()).accounts[0].id as string;
}
const assign = (input: Partial<Parameters<AccountService["assign"]>[0]> = {}) => service.assign({session:randomUUID(),profile:"work",runtime:"codex",...input});

it("previews without writing, refuses a stale preview and applies a repeated request once", async () => {
    createProfile("work"); logins.claudeProfile("work","A");
    const change = connect("personal","claude"), {body:{stamp,effects}} = await request("accountPreview",{change});
    expect(facts({effects})).toEqual(["login-stays","running-stay"]);
    expect((await list()).accounts).toEqual([]);
    logins.claudeProfile("work","B");
    expect(await request("accountApply",{change,stamp,requestId:randomUUID()})).toMatchObject({status:409,body:{code:"changed"}});
    logins.claudeProfile("work","A");
    const requestId = randomUUID();
    for (let i = 0; i < 2; i++) expect(await request("accountApply",{change,stamp,requestId})).toEqual({status:200,body:{applied:true}});
    expect((await list()).accounts).toMatchObject([{alias:"personal",places:["work"]}]);
    expect(events.since(0).events.map(e => e.type)).toEqual(["account.changed"]);
    expect(logins.untouched()).toBe(true);
});

it("answers without identities or paths, and opens no login", async () => {
    await office();
    logins.codex("mac"); logins.claude("A"); logins.claudeProfile("work","A"); logins.antigravity();
    const answer = JSON.stringify(await list());
    for (const hidden of [loginIdentity("A","org"),home,"token-"]) expect(answer).not.toContain(hidden);
    expect(readFileSync(join(home,".ccc/server/account/connections.json"),"utf8")).not.toContain("token-");
    await service.capacity("work","codex"); await assign();
    expect(logins.untouched()).toBe(true);
});

it("shows one Claude account once wherever it is signed in, and never takes two logins of Codex for one", async () => {
    createProfile("work"); createProfile("copy");
    logins.claude("A"); logins.claudeProfile("work","A"); logins.claudeProfile("copy","A");
    logins.codex("work"); logins.codex("copy");
    await apply(connect("personal","claude"));
    expect(await apply(connect("again","claude","copy"))).toContain("same-login");
    const {accounts,real} = await list();
    expect(accounts).toMatchObject([{alias:"personal",places:["work","copy"]}]);
    expect(real.filter((r: {runtime: string}) => r.runtime === "claude")).toMatchObject([{places:["mac",expect.any(String),expect.any(String)],email:"a@example.com"}]);
    expect(real.filter((r: {runtime: string}) => r.runtime === "codex")).toHaveLength(2);
});

it("names the profile that would refuse an account although it works in another one", async () => {
    createProfile("work"); createProfile("copy");
    logins.claudeProfile("work","A"); logins.claudeProfile("copy","A");
    await apply(connect("personal","claude")); await apply(connect("again","claude","copy"));
    expect((await profileOf("copy")).blocked).toBeUndefined();
    logins.claudeProfile("copy","B");
    expect((await list()).accounts[0].blocked).toBeUndefined();
    expect((await profileOf("work")).blocked).toBeUndefined();
    expect((await profileOf("copy")).blocked).toEqual({claude:{reason:"changed"}});
    await expect(assign({runtime:"claude",profile:"copy"})).rejects.toMatchObject({code:"account-changed"});
});

it("starts only with the login of the profile, and refuses while nobody is signed in there", async () => {
    const account = await office();
    expect((await assign())!).toMatchObject({account,label:"office",env:{CCC_PROFILE:"work"}});
    expect((await assign({account}))!.account).toBe(account);
    await expect(assign({account:randomUUID()})).rejects.toMatchObject({code:"unknown-account"});
    expect(await service.capacity("work","codex")).toEqual({available:true});
    logins.noCodex("work");
    expect((await list()).accounts).toMatchObject([{blocked:{reason:"login"}}]);
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"login"});
    await expect(assign()).rejects.toMatchObject({code:"account-login"});
    // The way to a new login stays open.
    expect(await assign({signIn:true})).toMatchObject({account:"",env:{CCC_PROFILE:"work"}});
    // Nobody confirmed where Antigravity always keeps its login, so CCC does not hold it up.
    expect(await service.capacity("work","antigravity")).toEqual({available:true});
    expect(await assign({runtime:"antigravity"})).toBeUndefined();
});

it("keeps one account of each tool in a profile, and says that another one takes its place", async () => {
    createProfile("work"); logins.claudeProfile("work","A");
    await apply(connect("personal","claude"));
    logins.claudeProfile("work","B");
    expect((await list()).accounts).toMatchObject([{alias:"personal",blocked:{reason:"changed"}}]);
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"changed"});
    await expect(assign({runtime:"claude"})).rejects.toMatchObject({code:"account-changed"});
    expect(await apply(connect("office","claude"))).toEqual(["replaces-login","login-stays","running-stay"]);
    expect((await list()).accounts).toMatchObject([{alias:"office"}]);
    expect((await assign({runtime:"claude"}))!.label).toBe("office");
});

it("does not know the account of a running session any more once its Claude signed in elsewhere", async () => {
    createProfile("work"); logins.claudeProfile("work","A");
    await apply(connect("company","claude"));
    const session = randomUUID();
    await assign({session,runtime:"claude"});
    serve();
    expect(service.accountOf(session)?.label).toBe("company");
    logins.claudeProfile("work","B");
    expect(service.accountOf(session)).toBeUndefined();
});

it("connects no login of which Claude has not recorded the account", async () => {
    createProfile("work");
    expect(await request("accountPreview",{change:connect("x","claude")})).toMatchObject({body:{code:"account-login"}});
    logins.claudeProfile("work");
    expect(await request("accountPreview",{change:connect("x","claude")})).toMatchObject({body:{code:"account-unidentified"}});
    expect((await list()).real).toMatchObject([{runtime:"claude",identified:false}]);
});

it("shows what a CLI told about its limits until the reset, and holds only automatic work up for it", async () => {
    const account = await office(), reset = Date.now() + hour, windows = [{label:"5시간",remaining:0,reset}];
    expect((await list()).accounts).toMatchObject([{usage:{state:"waiting",windows:[]}}]);
    service.reported!({profile:"work",runtime:"codex"},windows,"me@example.com");
    // Not an address, so it is not shown.
    service.reported!({runtime:"codex"},windows,"<b>");
    expect(await list()).toMatchObject({accounts:[{blocked:{reason:"limit",retryAt:reset},usage:{state:"ready",windows}}],real:[{email:"me@example.com"}]});
    expect(await service.usageOf!(account)).toEqual({state:"ready",windows,checkedAt:expect.any(Number)});
    expect(await service.usageAt!({profile:"work",runtime:"codex"})).toMatchObject({label:"me@example.com",state:"ready",windows});
    expect(await service.usageAt!({profile:"work",runtime:"claude"})).toBeUndefined();
    expect(await service.capacity("work","codex")).toEqual({available:false,reason:"limit",retryAt:reset});
    await expect(assign()).rejects.toMatchObject({code:"account-limit",details:{retryAt:reset}});
    // Its user may know better than the last report.
    expect(await assign({account})).toBeDefined();
    vi.useFakeTimers({toFake:["Date"],now:reset + 1});
    expect((await list()).accounts).toMatchObject([{usage:{state:"waiting",windows:[]}}]);
    expect(await service.capacity("work","codex")).toEqual({available:true});
});

it("forgets the limits of a Codex login once another one took its place", async () => {
    await office();
    const windows = [{label:"5시간",remaining:0,reset:Date.now() + hour}], usage = async () => (await list()).accounts[0].usage;
    service.reported!({profile:"work",runtime:"codex"},windows,"me@example.com");
    expect(await usage()).toMatchObject({state:"ready"});
    // Codex writes the file with every sign-in.
    const later = new Date(Date.now() + 5000);
    utimesSync(join(home,".ccc/profiles/work/codex/auth.json"),later,later);
    expect([await usage(),(await list()).real[0].email]).toEqual([{state:"waiting",windows:[]},undefined]);
    vi.useFakeTimers({toFake:["Date"],now:later.getTime() + 1000});
    service.reported!({profile:"work",runtime:"codex"},windows);
    expect(await usage()).toMatchObject({state:"ready"});
});

it("reports Antigravity usage per profile and on host (including Keychain), invalidates on re-login/logout, and respects multi-group exhaustion", async () => {
    createProfile("one"); createProfile("two");
    logins.antigravity();
    // The login of this computer serves no profile.
    expect(await request("accountPreview",{change:connect("x","antigravity","one")})).toMatchObject({body:{code:"account-login"}});
    logins.antigravityInside("one"); logins.antigravityInside("two");
    await apply(connect("google","antigravity","one"));
    expect(await apply(connect("again","antigravity","two"))).not.toContain("same-login");
    await apply({kind:"create",profile:"apart"});
    logins.antigravity("apart");
    await apply(connect("other","antigravity","apart"));
    expect((await list()).accounts).toMatchObject([{alias:"google",places:["one"],usage:{state:"waiting",windows:[]}},{alias:"again",places:["two"]},{alias:"other",places:["apart"]}]);

    // Reporting limits on profile "one" updates only "one" (not "two" or "apart"):
    const reset = Date.now() + hour;
    const partial = [
        {label:"5시간",remaining:0,reset,models:"Gemini Models"},
        {label:"주간",remaining:0,reset,models:"Gemini Models"},
        {label:"5시간",remaining:100,models:"Claude and GPT models"},
    ];
    service.reported!({profile:"one",runtime:"antigravity"},partial);
    const afterOne = await list();
    expect(afterOne.accounts.find((a: {alias: string}) => a.alias === "google")).toMatchObject({usage:{state:"ready",windows:partial}});
    expect(afterOne.accounts.find((a: {alias: string}) => a.alias === "again")).toMatchObject({usage:{state:"waiting",windows:[]}});
    // Only Gemini exhausted -> Claude & GPT still available -> capacity stays available!
    expect(await service.capacity("one","antigravity")).toEqual({available:true});

    // All model groups exhausted -> capacity blocks with reason: "limit"!
    const allEmpty = [
        {label:"5시간",remaining:0,reset,models:"Gemini Models"},
        {label:"5시간",remaining:0,reset:reset + 1000,models:"Claude and GPT models"},
    ];
    service.reported!({profile:"one",runtime:"antigravity"},allEmpty);
    expect(await service.capacity("one","antigravity")).toEqual({available:false,reason:"limit",retryAt:reset});

    // Re-login (advancing token file mtime) invalidates stale Antigravity usage:
    const later = new Date(Date.now() + 5000);
    utimesSync(join(home,".ccc/tools/one/home/.gemini/antigravity-cli/antigravity-oauth-token"),later,later);
    expect((await list()).accounts.find((a: {alias: string}) => a.alias === "google")).toMatchObject({usage:{state:"waiting",windows:[]}});
    expect(await service.capacity("one","antigravity")).toEqual({available:true});

    // Logout removes token -> dropUsage clears stored usage cleanly:
    vi.useFakeTimers({toFake:["Date"],now:later.getTime() + 1000});
    service.reported!({profile:"one",runtime:"antigravity"},partial);
    expect((await list()).accounts.find((a: {alias: string}) => a.alias === "google")).toMatchObject({usage:{state:"ready"}});
    rmSync(join(home,".ccc/tools/one/home/.gemini/antigravity-cli/antigravity-oauth-token"));
    expect((await list()).accounts.find((a: {alias: string}) => a.alias === "google")).toMatchObject({blocked:{reason:"login"}});
    logins.antigravityInside("one");
    expect((await list()).accounts.find((a: {alias: string}) => a.alias === "google")).toMatchObject({usage:{state:"waiting",windows:[]}});

    // Host Keychain scenario (no host token file): hidden before report, visible after report, hidden again once reset passes!
    rmSync(join(home,".gemini/antigravity-cli/antigravity-oauth-token"));
    expect((await list()).real.filter((r: {runtime: string; places: string[]}) => r.runtime === "antigravity" && r.places.includes("mac"))).toHaveLength(0);
    const hostReset = Date.now() + hour;
    const hostWindows = [{label:"주간",remaining:22,reset:hostReset,models:"Gemini Models"}];
    service.reported!({runtime:"antigravity"},hostWindows);
    expect((await list()).real.filter((r: {runtime: string; places: string[]}) => r.runtime === "antigravity" && r.places.includes("mac"))).toMatchObject([{usage:{state:"ready",windows:hostWindows}}]);
    expect(await service.usageAt!({runtime:"antigravity"})).toMatchObject({label:"Antigravity",state:"ready",windows:hostWindows});
    // Redirecting host Antigravity via ANTIGRAVITY_API_KEY hides host Keychain entry:
    vi.stubEnv("ANTIGRAVITY_API_KEY","k");
    expect((await list()).real.filter((r: {runtime: string; places: string[]}) => r.runtime === "antigravity" && r.places.includes("mac"))).toHaveLength(0);
    expect(await service.usageAt!({runtime:"antigravity"})).toBeUndefined();
    vi.stubEnv("ANTIGRAVITY_API_KEY","");
    vi.setSystemTime(hostReset + 1);
    expect((await list()).real.filter((r: {runtime: string; places: string[]}) => r.runtime === "antigravity" && r.places.includes("mac"))).toHaveLength(0);
});

it("does not take a profile with the name of a shared place for that place", async () => {
    createProfile("computer");
    logins.codex("mac"); logins.codex("computer");
    await apply(connect("codex","codex","computer"));
    expect((await list()).logins.filter((l: {runtime: string}) => l.runtime === "codex").map((l: {source: string; account?: string}) => [l.source,l.account !== undefined])).toEqual([["mac",false],["computer",true]]);
});

/** Connections of a CCC that lent logins to profiles. */
function lent(...accounts: {runtime: "claude" | "codex"; alias: string; identity: string; to: string[]}[]) {
    connectionStore.update(state => {
        for (const {to,...account} of accounts) {
            const id = randomUUID();
            state.accounts.push({...account,id});
            for (const name of to) {
                const profile = state.profiles.find(p => p.name === name);
                if (profile) profile.accounts.push(id); else state.profiles.push({name,accounts:[id],separate:false});
            }
        }
    });
}
it("keeps of the accounts that an earlier CCC lent to a profile the one that is signed in there", async () => {
    createProfile("work"); createProfile("other");
    lent({runtime:"codex",alias:"lent",identity:loginIdentity("M","M"),to:["work","other"]},{runtime:"codex",alias:"second",identity:loginIdentity("N","N"),to:["work"]},
        {runtime:"claude",alias:"personal",identity:loginIdentity("A","org"),to:["work"]},{runtime:"claude",alias:"company",identity:loginIdentity("B","org"),to:["work"]});
    logins.codex("work"); logins.claudeProfile("work","B");
    const {accounts} = await list();
    expect(accounts.map((a: {alias: string; places: string[]}) => [a.alias,a.places])).toEqual([["lent",["work"]],["company",["work"]]]);
    expect((await assign())!.label).toBe("lent");
    // One change writes it down.
    await apply({kind:"rename",account:accounts[0].id,alias:"office"});
    expect(connectionStore.read().accounts.map(a => a.alias)).toEqual(["office","company"]);
    serve();
    expect((await list()).accounts).toMatchObject([{alias:"office"},{alias:"company"}]);
});

it("refuses a change of the accounts when another window made one meanwhile", async () => {
    createProfile("work"); logins.codex("work");
    const mine = connect("mine"), stamp = (await request("accountPreview",{change:mine})).body.stamp, {find} = ports.logins;
    ports.logins.find = (...args) => {
        ports.logins.find = find;
        connectionStore.update(state => { state.profiles.push({name:"work",accounts:[],separate:true}); });
        return find(...args);
    };
    expect(await request("accountApply",{change:mine,stamp,requestId:randomUUID()})).toMatchObject({body:{code:"changed"}});
    expect((await list()).accounts).toEqual([]);
});

it("changes only the name with a rename, also for sessions that already run", async () => {
    const account = await office(), session = randomUUID();
    await assign({session});
    await apply({kind:"rename",account,alias:"renamed"});
    expect(service.accountOf(session)?.label).toBe("renamed");
    expect(await apply({kind:"disconnect",profile:"work",account})).toEqual(["own-login-again","login-stays","running-stay"]);
    expect(await list()).toMatchObject({accounts:[],real:[{runtime:"codex",places:["work"]}]});
    expect(await assign()).toBeUndefined();
});

it("a new profile inherits nothing from a removed one of the same name", async () => {
    await office();
    // As `rm -rf` or an earlier version would leave it.
    removeProfile("work");
    expect(await list()).toMatchObject({accounts:[],logins:[]});
    await apply({kind:"create",profile:"work"});
    expect(await profileOf("work")).toMatchObject({accounts:[],separate:true});
    expect(await assign()).toBeUndefined();
});

it("creates a separate profile also where one was removed that had nothing set any more", async () => {
    const account = await office();
    await apply({kind:"disconnect",profile:"work",account});
    // As `ccc profile rm` of an earlier CCC left it.
    removeProfile("work");
    expect(await apply({kind:"create",profile:"work"})).toContain("folder-created");
    expect(await profileOf("work")).toMatchObject({separate:true,connected:[]});
    forgetProfile("work");
    expect(connectionStore.read().profiles).toEqual([]);
});

it("forgets what Codex told once its login goes, a sign-in begins or the profile is removed", async () => {
    createProfile("work"); logins.codex("work");
    const told = () => {
        // The clock of the files on Windows can be a little ahead, and then the login would be newer than the report.
        const before = new Date(Date.now() - 5000);
        utimesSync(join(home,".ccc/profiles/work/codex/auth.json"),before,before);
        service.reported!({profile:"work",runtime:"codex"},[{label:"주간",remaining:0,reset:Date.now() + hour}],"old@example.com");
    };
    const free = {available:true};
    told();
    expect(await service.capacity("work","codex")).toMatchObject({reason:"limit"});
    logins.noCodex("work");
    expect(await service.capacity("work","codex")).toMatchObject({reason:"login"});
    logins.codex("work");
    expect(await service.capacity("work","codex")).toEqual(free);
    told();
    await assign({signIn:true});
    expect(await service.capacity("work","codex")).toEqual(free);
    expect((await list()).logins[0].email).toBeUndefined();
    told();
    forgetProfile("work");
    expect(await service.capacity("work","codex")).toEqual(free);
});

it("does not wait for a login of Claude where the settings of the profile give it a key", async () => {
    createProfile("work");
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"login"});
    writeFileSync(join(home,".ccc/profiles/work/claude/settings.json"),JSON.stringify({env:{ANTHROPIC_API_KEY:"stand-in"}}),{mode:0o600});
    expect(await service.capacity("work","claude")).toEqual({available:true});
    // A login that the user connected still counts.
    logins.claudeProfile("work","A");
    await apply(connect("office","claude"));
    rmSync(join(home,".ccc/profiles/work/claude/.credentials.json"));
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"login"});
});

it("does not wait for a login that the session does not need", async () => {
    createProfile("work");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN","stand-in");
    expect(await service.capacity("work","claude")).toEqual({available:true});
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN","");
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"login"});
    // Codex asks for its login in spite of a key in the environment.
    vi.stubEnv("OPENAI_API_KEY","stand-in");
    const settings = join(home,".ccc/profiles/work/codex/config.toml");
    mkdirSync(dirname(settings),{recursive:true});
    for (const [text,available] of [["",false],['model_provider = "openai"',false],['model_provider = "ollama"',true],
        ['model_provider = "own" # ours\n[model_providers.own]\nbase_url = "https://example.org"\nenv_key = "KEY"',true],
        ['model_provider = "own"\n[model_providers.own]\nbase_url = "https://example.org"\nrequires_openai_auth = true',false],
        ['model_provider = "own"\n[model_providers]\nown = { base_url = "https://example.org", requires_openai_auth = true }',false],
        ['[profiles.x]\nmodel_provider = "ollama"',false]] as const) {
        writeFileSync(settings,text,{mode:0o600});
        expect((await service.capacity("work","codex")).available,text).toBe(available);
    }
});

it("leaves one profile the account of the login that profiles shared earlier, for its next sign-in", async () => {
    createProfile("one"); createProfile("two"); logins.antigravity();
    const id = randomUUID();
    connectionStore.update(state => {
        state.accounts.push({id,runtime:"antigravity",alias:"google",identity:createHash("sha256").update("agy login of home").digest("hex")});
        for (const name of ["one","two"]) state.profiles.push({name,accounts:[id],separate:false});
    });
    expect((await list()).accounts).toMatchObject([{id,alias:"google",places:["one"],blocked:{reason:"login"}}]);
    logins.antigravityInside("one");
    expect((await list()).accounts[0].blocked).toBeUndefined();
    expect(await assign({runtime:"antigravity",profile:"one",account:id})).toBeDefined();
});

it("finds the login that a container of an earlier version shares with this computer, only while there is such a one", async () => {
    createProfile("one"); logins.antigravity();
    const change = {change:connect("x","antigravity","one")};
    noteSharedTools("app-1","one");
    expect((await request("accountPreview",change)).status).toBe(200);
    forgetSharedTools("app-1","one");
    expect(await request("accountPreview",change)).toMatchObject({body:{code:"account-login"}});
});

it("keeps the connections of profiles whose folders are missing for a while", async () => {
    const account = await office(), folder = join(home,".ccc/profiles/work"), away = join(home,"elsewhere");
    createProfile("company");
    await apply({kind:"separate",profile:"work",separate:true});
    renameSync(folder,away);
    expect((await list()).accounts).toEqual([]);
    // A change of another profile says nothing about this one.
    await apply({kind:"separate",profile:"company",separate:true});
    renameSync(away,folder);
    expect((await list()).accounts).toMatchObject([{alias:"office"}]);
    expect(await profileOf("work")).toMatchObject({separate:true,accounts:[account]});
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
    expect(effects).toContain("antigravity-separate");
    expect(facts((await request("accountPreview",{change:{kind:"separate",profile:"company",separate:false}})).body)).not.toContain("antigravity-separate");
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
    expect(await profileOf("client-a")).toMatchObject({separate:true,accounts:[]});
    expect(await request("accountPreview",{change:{kind:"create",profile:"mac"}})).toMatchObject({status:400,body:{code:"name-taken",kind:"input"}});
    for (const [change,rule] of [[{kind:"create",profile:"../x"},"소문자"],[{kind:"rename",account:randomUUID(),alias:" "},"별칭"]] as const)
        expect(await request("accountPreview",{change})).toMatchObject({status:400,body:{code:"invalid",kind:"input",message:expect.stringContaining(rule)}});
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
    // They stay as well when the profile goes back to the settings of the home folder, and nothing else is said.
    const back = (await request("accountPreview",{change:{...change,separate:false}})).body.effects.filter(({fact}: {fact: string}) => fact.startsWith("own-servers"));
    expect(back).toEqual([{fact:"own-servers-stay",values:["lab","office","playwright"]}]);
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

it("calls a profile that the page did not take from its list an error of the page, and only looks where nothing changes", async () => {
    for (const change of [{kind:"separate",profile:"Not A Profile",separate:true},{kind:"connect",profile:"work",runtime:"codex",source:"mac",alias:"a"},
        {kind:"delete",profile:"client-a"}])
        expect(await request("accountPreview",{change})).toMatchObject({status:500,body:{code:"bad-request",kind:"defect"}});
    expect(Object.entries(feature.actions!).filter(([,action]) => action.reads).map(([name]) => name)).toEqual(["accountList","accountPreview"]);
});

it("does not separate a profile while the servers of the home folder cannot be read", async () => {
    createProfile("company");
    const shared = join(home,".claude.json"), file = join(home,".ccc/profiles/company/claude.json"), change = {kind:"separate",profile:"company",separate:true};
    const content = JSON.stringify({mcpServers:{home:{url:"https://home.example"}}});
    writeFileSync(shared,content);
    buildMcpConfig("company");
    const {stamp} = (await request("accountPreview",{change})).body, before = readFileSync(file,"utf8");
    // Its CLI is writing it right now.
    writeFileSync(shared,content.slice(0,20));
    expect(await request("accountPreview",{change})).toMatchObject({body:{code:"state-unreadable"}});
    expect(await request("accountApply",{change,stamp,requestId:randomUUID()})).toMatchObject({body:{code:"state-unreadable"}});
    expect(readFileSync(file,"utf8")).toBe(before);
    writeFileSync(shared,content);
    await apply(change);
    expect(readFileSync(file,"utf8")).not.toContain("home.example");
    // Without the file there are none.
    rmSync(shared);
    expect((await request("accountPreview",{change:{...change,separate:false}})).body.effects).not.toContainEqual(expect.objectContaining({fact:"home-servers-return"}));
});

it("keeps the settings of a shared profile that it cannot read before it writes new ones", () => {
    createProfile("work");
    const folder = join(home,".ccc/profiles/work"), file = join(folder,"claude.json");
    const kept = () => readdirSync(folder).filter(name => name.includes(".unreadable-"));
    buildMcpConfig("work");
    expect(kept()).toEqual([]);
    writeFileSync(file,'{"projects":{"/project/app":{"history":[1');
    buildMcpConfig("work");
    expect(JSON.parse(readFileSync(file,"utf8")).mcpServers).toBeDefined();
    expect(kept().map(name => readFileSync(join(folder,name),"utf8"))).toEqual(['{"projects":{"/project/app":{"history":[1']);
});

it("rejects Windows reserved and trailing-dot profile names with Korean guidance, keeps alias errors intact, and preserves winning profile on concurrent create race (Step 4 D#10 & D#11)", async () => {
    // D#10: reserved names and trailing dot return clear Korean guidance at presentation boundary.
    for (const bad of ["con","nul","com1","lpt9.a","foo."]) {
        const res = await request("accountPreview",{change:{kind:"create",profile:bad}});
        expect(res,bad).toMatchObject({status:400,body:{code:"invalid",kind:"input",message:expect.stringMatching(/예약어|점으로/)}});
    }
    // Alias error message must stay intact (not clobbered by profile rule).
    expect(await request("accountPreview",{change:{kind:"rename",account:randomUUID(),alias:" "}}))
        .toMatchObject({status:400,body:{code:"invalid",kind:"input",message:expect.stringContaining("별칭")}});

    // D#11: concurrent create race rejects loser with name-taken and leaves winner's claude.json + connections intact.
    const change = {kind:"create" as const,profile:"race-prof"};
    const {stamp} = (await request("accountPreview",{change})).body;
    await request("accountApply",{change,stamp,requestId:randomUUID()});
    const claudeJson = join(home,".ccc/profiles/race-prof/claude.json");
    writeFileSync(claudeJson,'{"winner":true}');
    // Simulate stale second writer reaching nativeAccountPorts.profiles.create("race-prof") directly (past examine check):
    const { nativeAccountPorts } = await import("../account/composition/native.js");
    const ports = nativeAccountPorts(() => undefined);
    expect(() => ports.profiles.create("race-prof")).toThrow(expect.objectContaining({code:"name-taken"}));
    expect(readFileSync(claudeJson,"utf8")).toBe('{"winner":true}');
    expect(await profileOf("race-prof")).toMatchObject({separate:true});
});

it("excludes legacy mac profile from account lists/connections while preserving name-taken on create, and marks login/changed usage as login (Step 4 P2C-7 & P2C-8)", async () => {
    // P2C-7: pre-existing legacy ~/.ccc/profiles/mac must not collide with host "mac" logins.
    const {mkdirSync} = await import("node:fs");
    mkdirSync(join(home,".ccc/profiles/mac/codex"),{recursive:true});
    mkdirSync(join(home,".codex"),{recursive:true});
    writeFileSync(join(home,".ccc/profiles/mac/codex/auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{account_id:"legacy-mac-id",id_token:"tok"}}));
    writeFileSync(join(home,".codex/auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{account_id:"host-id",id_token:"tok"}}));
    const listed = (await request("accountList")).body as {profiles: {name: string}[]; logins: {source: string; connected: boolean}[]};
    expect(listed.profiles.map(p => p.name)).not.toContain("mac");
    expect(listed.logins.find(l => l.source === "mac")).toMatchObject({source:"mac",connected:false});
    expect(await request("accountPreview",{change:{kind:"connect",profile:"mac",runtime:"codex",alias:"x"}}))
        .toMatchObject({status:409,body:{code:"unknown-profile"}});
    expect(await request("accountPreview",{change:{kind:"create",profile:"mac"}}))
        .toMatchObject({status:400,body:{code:"name-taken"}});

    // P2C-8: logged-out accounts report usage.state === "login" in both accounts & real (rate-limited meter retention is covered in accounts.mjs).
    mkdirSync(join(home,".ccc/profiles/default/codex"),{recursive:true});
    const authFile = join(home,".ccc/profiles/default/codex/auth.json");
    writeFileSync(authFile,JSON.stringify({auth_mode:"chatgpt",tokens:{account_id:"u1",id_token:"tok"}}));
    const connect = {kind:"connect" as const,profile:"default",runtime:"codex" as const,alias:"업무"};
    const {stamp} = (await request("accountPreview",{change:connect})).body;
    await request("accountApply",{change:connect,stamp,requestId:randomUUID()});
    // Now remove auth.json -> account becomes blocked {reason:"login"} -> usage.state must be "login" in both accounts & real!
    rmSync(authFile);
    const afterLogout = (await request("accountList")).body as {accounts: {alias: string; blocked?: {reason: string}; usage: {state: string}}[]; real: {account?: string; usage: {state: string}}[]};
    const acc = afterLogout.accounts.find(a => a.alias === "업무")!;
    expect(acc.blocked).toMatchObject({reason:"login"});
    expect(acc.usage.state).toBe("login");
    expect(afterLogout.real.find(r => r.account)?.usage.state).toBe("login");
});
