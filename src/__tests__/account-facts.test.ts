// What CCC knows about logins, and what it must not conclude from a missing or old answer.
import { randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetProfile, remembersProfile } from "../account/adapters/forget.js";
import { connectionStore } from "../account/adapters/store.js";
import { nativeAccountPorts } from "../account/composition/native.js";
import { accountFeature } from "../account/presentation/feature.js";
import { keptDirectory, returnOf } from "../credentials/adapters/kept-login.js";
import { giveLogin, loginIdentity, plainLogin, readLogin, takeLogin } from "../credentials/adapters/login.js";
import { quota } from "../credentials/adapters/quota.js";
import { isRunning, readRenewal, startRenewal } from "../credentials/adapters/renewal.js";
import { sessionPool } from "../credentials/domain/session-account.js";
import { buildMcpConfig } from "../mcp-forward.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Action, FeatureContext } from "../server/presentation/feature.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, logins: StandinLogins;
const hour = 3600_000, A = loginIdentity("A","A");
const alive = (group: number) => { try { process.kill(-group,0); return true; } catch { return false; } };
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS"]) vi.stubEnv(name,"");
    logins = await standinLogins(home,0);
});
afterEach(() => { vi.useRealTimers(); logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
type Ask = NonNullable<Parameters<typeof nativeAccountPorts>[2]>;
const unanswered: Ask = async (provider,source) => ({provider,profile:source,windows:[],state:"failed"});
function accounts(quotaOf: Ask = unanswered) {
    const events = createEvents(Date.now,error => { throw error; });
    const context = {events,operations:nativeOperations(),services:{},projects:nativeProjects()} as unknown as FeatureContext;
    const ports = (changed: () => void) => nativeAccountPorts(changed,logins.host,quotaOf);
    const feature = accountFeature(ports,50)(context);
    const ask = async (name: string, input: object = {}) => {
        const action = (feature.actions as Record<string,Action>)[name];
        return await action.run(action.input.parse(input) as never) as any;
    };
    const apply = async (change: object) => ask("accountApply",{change,stamp:(await ask("accountPreview",{change})).stamp,requestId:randomUUID()});
    return {ask,apply,feature,service:context.services.accounts!};
}

const posix = it.skipIf(process.platform === "win32");
posix("a renewal is stopped by its own clock only, never by another process that counts the hours", {timeout:30000}, async () => {
    const options = {cwd:home,env:{PATH:"/usr/bin:/bin"}};
    const run = (await startRenewal(join(home,"slow"),1,["/bin/sleep","60"],options))!;
    try {
        // The computer slept in between, or its clock was set.
        vi.useFakeTimers({toFake:["Date"],now:Date.now() + 8 * hour});
        expect(isRunning(run)).toBe(true);
        vi.useRealTimers();
        await new Promise(done => setTimeout(done,200));
        expect(alive(run.pid)).toBe(true);
    } finally { process.kill(-run.pid,"SIGKILL"); }
    const hanging = (await startRenewal(join(home,"hanging"),1,["/bin/sleep","60"],{...options,limit:1}))!;
    await vi.waitFor(() => expect(alive(hanging.pid)).toBe(false),{interval:50});
    // The ended process stays in the list of the system until its parent takes note of it.
    await vi.waitFor(() => expect(isRunning(readRenewal(hanging.file)!)).toBe(false),{interval:50});
    // The clock of a run that ended goes with it.
    const quick = (await startRenewal(join(home,"quick"),1,["/usr/bin/true"],options))!;
    await vi.waitFor(() => expect(readRenewal(quick.file)!.endedAt).toBeDefined());
    await vi.waitFor(() => expect(alive(quick.pid)).toBe(false),{interval:50});
});

it("keeps the login that was issued later, not the one that lies in the profile", () => {
    const file = join(home,".ccc/profiles/work/codex/auth.json"), old = join(home,"backup.json");
    const refresh = () => JSON.parse(readFileSync(file,"utf8")).tokens.refresh_token;
    logins.codex("work","A",Date.now() + hour);
    cpSync(file,old);
    logins.codex("work","A",Date.now() + hour);
    const later = refresh();
    takeLogin("work",A);
    // The user restores a backup of the profile.
    cpSync(old,file);
    expect(returnOf("work")).toBe("returns");
    giveLogin("work");
    expect(refresh()).toBe(later);
    expect(existsSync(keptDirectory("work"))).toBe(false);
    // Two sign-ins of one second: nobody can tell, so both stay.
    takeLogin("work",A);
    const kept = join(keptDirectory("work"),"auth.json"), twin = JSON.parse(readFileSync(kept,"utf8"));
    twin.tokens.refresh_token = "another";
    writeFileSync(file,JSON.stringify(twin),{mode:0o600});
    expect(returnOf("work")).toBe("stays");
    giveLogin("work");
    expect([refresh(),JSON.parse(readFileSync(kept,"utf8")).tokens.refresh_token]).toEqual(["another",later]);
});

it("does not take a locked Keychain for a missing login", async () => {
    logins.antigravity("a@example.invalid",Date.now() + hour);
    createProfile("work");
    const {ask,apply,service} = accounts(), identity = loginIdentity("a@example.invalid","agy");
    const connect = {kind:"connect",profile:"work",runtime:"antigravity",source:"mac",alias:"personal"};
    const start = () => service.assign({session:randomUUID(),profile:"work",runtime:"antigravity"});
    await apply(connect);
    logins.lock();
    expect(await readLogin("agy",identity,["mac"],logins.host)).toEqual({state:"unreadable"});
    expect((await ask("accountList")).accounts).toMatchObject([{blocked:{reason:"unread"}}]);
    await expect(start()).rejects.toMatchObject({code:"account-unread",details:{retryAt:expect.any(Number)}});
    expect(await service.capacity("work","antigravity")).toMatchObject({available:false,reason:"unread",retryAt:expect.any(Number)});
    await expect(ask("accountPreview",{change:connect})).rejects.toMatchObject({code:"not-readable"});
    expect(await quota("agy","mac",logins.host)).toMatchObject({state:"failed"});
    logins.lock(false);
    expect((await start())!.label).toBe("personal");
    // Here the Keychain itself says that there is no item.
    logins.noAntigravity();
    expect(await readLogin("agy",identity,["mac"],logins.host)).toEqual({state:"unavailable"});
    expect((await ask("accountList")).accounts[0].blocked).toEqual({reason:"login"});
    await expect(start()).rejects.toMatchObject({code:"account-login"});
});

/** What an earlier version left: this Claude login came from the Mac. */
function fromMac(profile: string, account = "A") {
    connectionStore.update(state => {
        const id = randomUUID();
        state.accounts.push({id,runtime:"claude",alias:"personal",identity:loginIdentity(account,"org"),sources:["mac"]});
        state.profiles.push({name:profile,accounts:[id],separate:false});
    });
}
it("leaves the Claude login to Claude: a profile needs its own sign-in, and only Claude says what is left", async () => {
    // Whoever runs the tests can have an API key for Claude. Then nobody knows the account on this computer.
    for (const name of Object.keys(process.env)) if (/^(?:ANTHROPIC|CLAUDE)_/.test(name)) vi.stubEnv(name,"");
    logins.claude("A",Date.now() + hour);
    createProfile("work");
    fromMac("work");
    const {ask,service} = accounts(), start = () => service.assign({session:randomUUID(),profile:"work",runtime:"claude"});
    expect((await ask("accountList")).accounts).toMatchObject([{sources:["work"],blocked:{reason:"login"},usage:{state:"waiting",windows:[]}}]);
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"login"});
    await expect(start()).rejects.toMatchObject({code:"account-login"});

    logins.claudeProfile("work","A",Date.now() - hour);
    // Nobody but Claude opens this file.
    chmodSync(join(home,".ccc/profiles/work/claude/.credentials.json"),0);
    expect((await start())!.env).toEqual({CCC_PROFILE:"work"});
    expect(await service.capacity("work","claude")).toEqual({available:true});
    const reset = Date.now() + hour, windows = [{label:"5시간",remaining:0,reset}];
    service.reported!({profile:"work",runtime:"claude"},windows);
    service.reported!({profile:"work",runtime:"codex"},windows);
    await ask("accountUsage");
    expect((await ask("accountList")).accounts).toMatchObject([{blocked:{reason:"limit",retryAt:reset},usage:{state:"ready",windows}}]);
    expect(await service.usageAt!({profile:"work",runtime:"claude"})).toMatchObject({label:"Claude",state:"ready",windows});
    // The same account on this computer.
    expect(await service.usageAt!({runtime:"claude"})).toMatchObject({state:"ready",windows});
    // Work that starts by itself waits. A start of the user does not: Claude says itself what is possible.
    expect(await service.capacity("work","claude")).toEqual({available:false,reason:"limit",retryAt:reset});
    expect(await start()).toBeDefined();
    vi.useFakeTimers({toFake:["Date"],now:reset + 1});
    expect((await ask("accountList")).accounts[0]).toMatchObject({usage:{state:"waiting",windows:[]}});
    expect(logins.claudeTouched()).toBe(false);
    expect(logins.refreshes).toEqual([]);
});

it("keeps one Claude account in a profile, because Claude has one login there", async () => {
    createProfile("work");
    fromMac("work");
    logins.claudeProfile("work","B",Date.now() + hour);
    const {ask,apply,service} = accounts(), start = () => service.assign({session:randomUUID(),profile:"work",runtime:"claude"});
    expect((await ask("accountList")).accounts).toMatchObject([{alias:"personal",blocked:{reason:"changed"}}]);
    await expect(start()).rejects.toMatchObject({code:"account-changed"});
    const change = {kind:"connect",profile:"work",runtime:"claude",source:"work",alias:"office"};
    expect((await ask("accountPreview",{change})).effects.map((e: {fact: string}) => e.fact)).toEqual(["replaces-login","renewal-cli","login-stays","running-stay"]);
    await apply(change);
    expect((await ask("accountList")).accounts).toMatchObject([{alias:"office",sources:["work"]}]);
    expect((await start())!.label).toBe("office");
    logins.claude("A",Date.now() + hour);
    await expect(ask("accountPreview",{change:{...change,source:"mac"}})).rejects.toMatchObject({code:"unsupported"});
});

it("finds the command of Codex where Codex reads it, not in a prompt or in the value of an option", async () => {
    logins.codex("work","A",Date.now() + hour);
    takeLogin("work",A);
    for (const args of [["exec","logout"],["--model","logout"],["-c","logout","exec","x"],["--","logout"]]) {
        expect(await plainLogin("work","codex",args,logins.host)).toMatchObject({identity:A});
        expect(existsSync(keptDirectory("work"))).toBe(true);
    }
    expect(sessionPool("codex",["exec","help"],{CCC_CODEX_ACCOUNTS:"mac"})).toBeDefined();
    expect(sessionPool("codex",["-m","o","login"],{CCC_CODEX_ACCOUNTS:"mac"})).toBeUndefined();
    await plainLogin("work","codex",["-c","a=b","logout"],logins.host);
    expect(existsSync(keptDirectory("work"))).toBe(false);
});

it("does not separate a profile while the servers of the home folder cannot be read", async () => {
    createProfile("company");
    const shared = join(home,".claude.json"), file = join(home,".ccc/profiles/company/claude.json"), change = {kind:"separate",profile:"company",separate:true};
    const content = JSON.stringify({mcpServers:{home:{url:"https://home.example"}}});
    writeFileSync(shared,content);
    buildMcpConfig("company");
    const {ask,apply} = accounts(), {stamp} = await ask("accountPreview",{change}), before = readFileSync(file,"utf8");
    // Its CLI is writing it right now.
    writeFileSync(shared,content.slice(0,20));
    await expect(ask("accountPreview",{change})).rejects.toMatchObject({code:"state-unreadable"});
    await expect(ask("accountApply",{change,stamp,requestId:randomUUID()})).rejects.toMatchObject({code:"state-unreadable"});
    expect(readFileSync(file,"utf8")).toBe(before);
    writeFileSync(shared,content);
    await apply(change);
    expect(readFileSync(file,"utf8")).not.toContain("home.example");
    // Without the file there are none.
    rmSync(shared);
    expect((await ask("accountPreview",{change:{...change,separate:false}})).effects).not.toContainEqual(expect.objectContaining({fact:"home-servers-return"}));
});

it("keeps the connections of profiles whose folders are missing for a while", async () => {
    for (const name of ["work","company"]) createProfile(name);
    logins.codex("mac","A",Date.now() + hour);
    const {ask,apply} = accounts();
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"mac",alias:"personal"});
    await apply({kind:"separate",profile:"work",separate:true});
    const folder = join(home,".ccc/profiles/work");
    renameSync(folder,join(home,"elsewhere"));
    expect((await ask("accountList")).accounts).toEqual([]);
    // A change of another profile says nothing about this one.
    await apply({kind:"separate",profile:"company",separate:true});
    renameSync(join(home,"elsewhere"),folder);
    const {accounts:known,profiles} = await ask("accountList");
    expect(known).toMatchObject([{alias:"personal"}]);
    expect(profiles.find((p: {name: string}) => p.name === "work")).toMatchObject({separate:true,accounts:[known[0].id]});
});

it("connecting again after a restored backup keeps the login that was issued later", async () => {
    for (const name of ["work","other"]) createProfile(name);
    const file = join(home,".ccc/profiles/work/codex/auth.json"), kept = join(keptDirectory("work"),"auth.json"), old = join(home,"backup.json");
    const refresh = (path: string) => JSON.parse(readFileSync(path,"utf8")).tokens.refresh_token;
    logins.codex("work","A",Date.now() + hour);
    cpSync(file,old);
    logins.codex("work","A",Date.now() + hour);
    const later = refresh(file), {ask,apply} = accounts();
    const connect = {kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"};
    await apply(connect);
    cpSync(old,file);
    const work = async () => (await ask("accountList")).logins.find((l: {source: string}) => l.source === "work");
    // The page offers a new sign-in only for a login that is not connected.
    expect(await work()).toMatchObject({connected:true});
    for (const profile of ["work","other"]) await apply({...connect,profile});
    expect(refresh(kept)).toBe(later);
    // Programs in the container get the copy of the later one again.
    await plainLogin("work",undefined,[],logins.host);
    expect(refresh(file)).toBe("");
    // Nobody can tell which of two logins of one second is later, so neither replaces the other.
    const twin = JSON.parse(readFileSync(kept,"utf8"));
    twin.tokens.refresh_token = "another";
    writeFileSync(file,JSON.stringify(twin),{mode:0o600});
    expect(await work()).toMatchObject({connected:false});
    await expect(ask("accountPreview",{change:connect})).rejects.toMatchObject({code:"account-login"});
    expect(() => takeLogin("work",A)).toThrow();
    expect([refresh(file),refresh(kept)]).toEqual(["another",later]);
    // A new sign-in is later than both.
    logins.codex("work","A",Date.now() + 2 * hour);
    const newest = refresh(file);
    expect(await work()).toMatchObject({connected:false});
    await apply(connect);
    expect(refresh(kept)).toBe(newest);
});

it("keeps the complete login of a profile whose folder is missing at a start, until the profile is removed", async () => {
    createProfile("work");
    logins.codex("work","A",Date.now() + hour);
    const {ask,apply,feature} = accounts(), folder = join(home,".ccc/profiles/work"), kept = join(keptDirectory("work"),"auth.json");
    await apply({kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"company"});
    const before = readFileSync(kept,"utf8");
    renameSync(folder,join(home,"elsewhere"));
    await feature.start!();
    await feature.stop!();
    expect(readFileSync(kept,"utf8")).toBe(before);
    renameSync(join(home,"elsewhere"),folder);
    expect((await ask("accountList")).accounts).toMatchObject([{sources:["work"]}]);
    rmSync(folder,{recursive:true});
    expect(remembersProfile("work")).toBe(true);
    forgetProfile("work");
    expect(remembersProfile("work")).toBe(false);
    expect(existsSync(keptDirectory("work"))).toBe(false);
});

it("does not call a login missing whose usage could not be asked for", async () => {
    logins.antigravity("a@example.invalid",Date.now() + hour);
    createProfile("work");
    const {apply,service} = accounts();
    await apply({kind:"connect",profile:"work",runtime:"antigravity",source:"mac",alias:"personal"});
    logins.lock();
    expect(await service.usage!()).toMatchObject([{provider:"agy",profile:"personal",state:"failed"}]);
    logins.lock(false);
    logins.noAntigravity();
    expect(await service.usage!()).toMatchObject([{provider:"agy",profile:"personal",state:"login"}]);
});

it("does not keep the answer from before a sign-out as the present state", async () => {
    logins.antigravity("a@example.invalid",Date.now() + hour);
    createProfile("work");
    const windows = [{label:"5h",remaining:70}];
    const {apply,service} = accounts(async (provider,source) => ({provider,profile:source,windows,state:"ready"}));
    await apply({kind:"connect",profile:"work",runtime:"antigravity",source:"mac",alias:"personal"});
    expect(await service.usage!()).toMatchObject([{state:"ready",windows}]);
    logins.lock();
    expect(await service.usage!()).toMatchObject([{state:"failed",blocked:{reason:"unread"},windows}]);
    logins.lock(false);
    logins.noAntigravity();
    expect(await service.usage!()).toMatchObject([{state:"login",blocked:{reason:"login"},windows}]);
});

it("does not call a login missing that lies in a profile with a missing folder", async () => {
    for (const name of ["work","company"]) createProfile(name);
    logins.codex("work","A",Date.now() + hour);
    const {ask,apply,service} = accounts(), folder = join(home,".ccc/profiles/work");
    await apply({kind:"connect",profile:"company",runtime:"codex",source:"work",alias:"office"});
    const start = () => service.assign({session:randomUUID(),profile:"company",runtime:"codex"});
    renameSync(folder,join(home,"elsewhere"));
    expect(await service.usage!()).toMatchObject([{provider:"codex",profile:"office",state:"failed"}]);
    expect((await ask("accountList")).accounts).toMatchObject([{blocked:{reason:"missing",profiles:["work"]}}]);
    await expect(start()).rejects.toMatchObject({code:"account-missing",details:{profiles:["work"],retryAt:expect.any(Number)}});
    expect(await service.capacity("company","codex")).toMatchObject({available:false,reason:"missing",profiles:["work"],retryAt:expect.any(Number)});
    renameSync(join(home,"elsewhere"),folder);
    expect((await ask("accountList")).accounts[0]).not.toHaveProperty("blocked");
    expect((await start())!.label).toBe("office");
    // Removing the profile says that its login is gone.
    rmSync(folder,{recursive:true});
    forgetProfile("work");
    expect(await service.usage!()).toMatchObject([{profile:"office",state:"login"}]);
});

it("names the alias that an account already has, also if only a profile with a missing folder uses it", async () => {
    for (const name of ["work","company"]) createProfile(name);
    logins.codex("mac","A",Date.now() + hour);
    const {ask,apply} = accounts(), connect = {kind:"connect",profile:"work",runtime:"codex",source:"mac",alias:"old"};
    await apply(connect);
    renameSync(join(home,".ccc/profiles/work"),join(home,"elsewhere"));
    const change = {...connect,profile:"company",alias:"new"};
    expect((await ask("accountPreview",{change})).effects).toContainEqual({fact:"same-login",values:["old"]});
    await apply(change);
    expect((await ask("accountList")).accounts).toMatchObject([{alias:"old"}]);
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
