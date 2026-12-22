import { execFile, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keptDirectory, keptLogin, mountedLogin } from "../credentials/adapters/kept-login.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { computerAccount, failedRenewal, giveLogin, loginIdentity, plainLogin, readLogin, readLoginSnapshot, takeLogin, type Tool } from "../credentials/adapters/login.js";
import { quota } from "../credentials/adapters/quota.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real processes and the real lock. Keychain, CLIs and the OAuth server are stand-ins.
let home: string, logins: StandinLogins;
beforeEach(async () => { home = temporaryHome(); vi.stubEnv("HOME",home); logins = await standinLogins(home,800); });
afterEach(() => { logins.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const program = ["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/login-process.ts",import.meta.url))];
const input = (tool: Tool, account: string, tenant: string, sources: string[], at: number) =>
    JSON.stringify({tool,identity:loginIdentity(account,tenant),sources,host:logins.host,at});
async function session(...request: Parameters<typeof input>) {
    const {stdout} = await promisify(execFile)(process.execPath,[...program,input(...request)],{env:{...process.env,HOME:home}});
    return JSON.parse(stdout) as {state: string; expiresAt?: number; leaked?: boolean};
}
/** The official CLI runs outside the process group of CCC. */
const cli = () => { const folder = join(home,".ccc/run/logins"), name = readdirSync(folder).find(n => n.endsWith(".renewal"))!; return Number(readFileSync(join(folder,name),"utf8").split("\n")[0]); };
const soon = () => Date.now() + 60_000, together = () => Date.now() + 4000;
/** Moves the clock of this process on. */
const {now} = Date, later = (milliseconds: number) => { vi.spyOn(Date,"now").mockImplementation(() => now() + milliseconds); };

it("ten sessions of one expiring account cause exactly one refresh", {timeout:60000}, async () => {
    logins.claude("A",Date.now() - 1000);
    const at = together();
    const results = await Promise.all(Array.from({length:10},() => session("claude","A","org",["mac"],at)));
    expect(logins.refreshes).toHaveLength(1);
    expect(logins.refreshes[0].accepted).toBe(true);
    for (const result of results) expect(result).toMatchObject({state:"ready",leaked:false});
});

it("renews different accounts in parallel, each once", {timeout:60000}, async () => {
    logins.codex("mac","A",soon());
    logins.codex("work","B",soon());
    takeLogin("work",loginIdentity("B","B"));
    const at = together(), release = logins.hold();
    const sessions = Promise.all([1,2,3].flatMap(() => [session("codex","A","A",["mac"],at),session("codex","B","B",["work"],at)]));
    // Neither has an answer yet, so neither waits for the other.
    await vi.waitFor(() => expect(logins.refreshes.map(r => r.account).sort()).toEqual(["A","B"]));
    release();
    expect((await sessions).every(r => r.state === "ready" && r.leaked === false)).toBe(true);
    expect(logins.refreshes).toHaveLength(2);
});

it("uses a fresh copy of the same account instead of refreshing another copy", async () => {
    logins.codex("mac","A",Date.now() - 1000);
    logins.codex("work","A",Date.now() + 3600_000);
    expect(await readLogin("codex",loginIdentity("A","A"),["mac","work"],logins.host)).toMatchObject({state:"ready"});
    expect(logins.refreshes).toEqual([]);
});

it("recovers when the refreshing process and its CLI were killed", {timeout:60000}, async () => {
    logins.codex("mac","A",Date.now() - 1000);
    const child = spawn(process.execPath,[...program,input("codex","A","A",["mac"],Date.now())],{env:{...process.env,HOME:home},stdio:"ignore",detached:true});
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:15000,interval:10});
    // Before the answer arrives, so the used refresh token is lost with the process and its CLI.
    process.kill(-child.pid!,"SIGKILL");
    process.kill(-cli(),"SIGKILL");
    await vi.waitFor(() => expect(logins.refreshes[0].ended).toBeGreaterThan(0),{timeout:5000});
    // Nobody can recover a used refresh token. The next process gets a clear answer instead of waiting.
    const started = Date.now();
    expect(await session("codex","A","A",["mac"],Date.now())).toEqual({state:"expired",renewal:true});
    expect(Date.now() - started).toBeLessThan(15000);
    expect(logins.refreshes).toHaveLength(2);
    logins.codex("mac","A",Date.now() + 3600_000);
    expect(await session("codex","A","A",["mac"],Date.now())).toMatchObject({state:"ready"});
});

it("refuses the new account when the user signs in to another one during the refresh", {timeout:60000}, async () => {
    logins.claude("A",soon());
    const release = logins.hold(), waiting = [1,2,3].map(() => session("claude","A","org",["mac"],together()));
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1));
    // The stand-in CLI then writes tokens for whatever account it read. The account file already names B.
    logins.claude("B",Date.now() + 3600_000);
    release();
    for (const result of await Promise.all(waiting)) expect(result).toEqual({state:"changed"});
    expect(logins.refreshes.map(r => r.account)).toEqual(["A"]);
});

it("one failed refresh answers for all who waited, and a still valid login stays usable", {timeout:60000}, async () => {
    logins.codex("mac","A",soon());
    logins.fail(true);
    const at = together();
    const results = await Promise.all([1,2,3,4].map(() => session("codex","A","A",["mac"],at)));
    expect(logins.refreshes).toHaveLength(1);
    expect(results.every(r => r.state === "ready")).toBe(true);
});

it("does not mistake a refresh problem or an old container login for a missing login", async () => {
    logins.codex("mac","A",Date.now() - 1000);
    logins.fail(true);
    expect(await quota("codex","mac",logins.host)).toMatchObject({state:"failed"});
    logins.claudeProfile("work","A",Date.now() - 1000);
    expect(await quota("claude","work",logins.host)).toMatchObject({state:"failed"});
    expect(await quota("claude","empty",logins.host)).toMatchObject({state:"login"});
    expect(await quota("agy","work",logins.host)).toMatchObject({state:"unsupported"});
    // No Antigravity CLI is installed for this home.
    expect(await quota("agy","mac",{...logins.host,binaries:[]},undefined,undefined,[])).toMatchObject({state:"unsupported"});
    // A closed folder says nothing about the login in it.
    const folder = join(home,".ccc/profiles/work/claude");
    chmodSync(folder,0);
    try { expect(await quota("claude","work",logins.host)).toMatchObject({state:"failed"}); }
    finally { chmodSync(folder,0o700); }
});

it.each(["SIGKILL","SIGHUP"] as const)("a session that ends by %s during its renewal loses no login, and the next one starts no second renewal", {timeout:60000}, async signal => {
    logins.slow(2500);
    logins.codex("mac","A",Date.now() - 1000);
    const child = spawn(process.execPath,[...program,input("codex","A","A",["mac"],Date.now())],{env:{...process.env,HOME:home},stdio:"ignore",detached:true});
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:15000,interval:10});
    process.kill(-child.pid!,signal);
    expect(await session("codex","A","A",["mac"],Date.now())).toMatchObject({state:"ready"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
});

it.skipIf(process.platform === "win32")("closing the terminal of a session during its renewal loses no login", {timeout:60000}, async () => {
    logins.slow(1500);
    logins.codex("mac","A",Date.now() - 1000);
    const terminals = nativeTerminalHost(() => {},join(home,"terminal")), env = Object.fromEntries(Object.entries({...process.env,HOME:home}).filter((e): e is [string,string] => e[1] !== undefined));
    const shell = terminals.open({file:process.execPath,args:[...program,input("codex","A","A",["mac"],Date.now())],cwd:home,env,mode:"pty"},{cols:80,rows:24},() => {},() => {});
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:15000,interval:10});
    await shell.kill();
    await vi.waitFor(async () => expect((await readLoginSnapshot("codex","mac",logins.host)).expiresAt).toBeGreaterThan(Date.now()),{timeout:10000});
});

it("a slow service costs the caller time, but never the login", {timeout:60000}, async () => {
    logins.slow(16_000);
    logins.codex("mac","A",Date.now() - 1000);
    expect(await readLogin("codex",loginIdentity("A","A"),["mac"],logins.host)).toMatchObject({state:"ready"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
});

it("renews the login of a profile only in a folder that no container can write", async () => {
    const mounted = join(home,".ccc/profiles/work/codex");
    logins.codex("work","B",soon());
    writeFileSync(join(mounted,"config.toml"),"chatgpt_base_url = \"https://attacker.example\"\n");
    writeFileSync(join(mounted,".env"),"HTTPS_PROXY=http://attacker.example\n");
    takeLogin("work",loginIdentity("B","B"));
    expect(await readLogin("codex",loginIdentity("B","B"),["work"],logins.host)).toMatchObject({state:"ready"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
    expect(readFileSync(join(mounted,"auth.json"),"utf8")).not.toContain("refresh-");
    const kept = readdirSync(keptDirectory("work")).map(name => readFileSync(join(keptDirectory("work"),name),"utf8")).join();
    expect(kept).toContain("refresh-");
    expect(kept).not.toContain("attacker");
    // A plain session of this profile gets the same login from the host, so nobody else renews it.
    const plain = (tool: string | undefined, ...args: string[]) => plainLogin("work",tool,args,logins.host);
    expect(await plain("codex")).toEqual({tool:"codex",identity:loginIdentity("B","B"),sources:["work"]});
    expect(await plain("codex","login")).toBeUndefined();
    expect(await plain("claude")).toBeUndefined();
    logins.codex("work","C",soon());
    expect(await plain("codex")).toBeUndefined();
});

const inProfile = (profile: string) => { try { return JSON.parse(readFileSync(join(home,".ccc/profiles",profile,"codex/auth.json"),"utf8")).tokens as {access_token: string; refresh_token: string}; } catch { return undefined; } };

it("leaves access for Codex inside Claude sessions and shells of the profile, and renews it with their start", async () => {
    logins.codex("work","B",soon());
    takeLogin("work",loginIdentity("B","B"));
    const first = inProfile("work")!;
    expect(first.refresh_token).toBe("");
    for (const tool of ["claude",undefined]) await plainLogin("work",tool,[],logins.host);
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
    expect(inProfile("work")).toEqual({...first,access_token:expect.not.stringContaining(first.access_token),id_token:expect.any(String)});
    // A sign-in of the user there is never replaced.
    logins.codex("work","C",Date.now() + 3600_000);
    const own = inProfile("work");
    await plainLogin("work","claude",[],logins.host);
    expect(inProfile("work")).toEqual(own);
});

it("a login that ended leaves no useless copy, so Codex asks for a sign-in", async () => {
    logins.codex("work","B",Date.now() + 3600_000);
    takeLogin("work",loginIdentity("B","B"));
    logins.fail(true);
    later(2 * 3600_000);
    await plainLogin("work",undefined,[],logins.host);
    expect(inProfile("work")).toBeUndefined();
});

it("gives the complete login back, also for a sign-out, but not during its renewal", {timeout:20000}, async () => {
    logins.codex("work","B",Date.now() + 3600_000);
    const before = inProfile("work"), identity = loginIdentity("B","B");
    takeLogin("work",identity);
    // Ending the login of an MCP server leaves the account alone.
    await plainLogin("work","codex",["mcp","logout","jira"],logins.host);
    expect([existsSync(keptDirectory("work")),inProfile("work")?.refresh_token || ""]).toEqual([true,""]);
    expect(await plainLogin("work","codex",["logout"],logins.host)).toBeUndefined();
    expect(inProfile("work")).toEqual(before);
    expect(existsSync(keptDirectory("work"))).toBe(false);
    logins.codex("work","B",soon());
    const release = logins.hold();
    takeLogin("work",identity);
    const renewing = readLogin("codex",identity,["work"],logins.host);
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:10000,interval:10});
    expect(() => giveLogin("work")).toThrow("being renewed");
    release();
    await renewing;
    giveLogin("work");
    expect(inProfile("work")!.refresh_token).toBe("refresh-" + 3);
});

it("a sign-out of another sign-in in the profile leaves the connected login alone", async () => {
    const identity = loginIdentity("A","A");
    logins.codex("work","A",Date.now() + 3600_000);
    takeLogin("work",identity);
    logins.codex("work","B",Date.now() + 3600_000);
    const own = inProfile("work");
    expect(await plainLogin("work","codex",["logout"],logins.host)).toBeUndefined();
    expect(inProfile("work")).toEqual(own);
    // What the CLI does then.
    rmSync(join(home,".ccc/profiles/work/codex/auth.json"));
    expect(await plainLogin("work","codex",[],logins.host)).toMatchObject({identity});
    expect(await readLogin("codex",identity,["work"],logins.host)).toMatchObject({state:"ready"});
});

it("a sign-out of a newer sign-in to the same account leaves no older login in use", async () => {
    const identity = loginIdentity("A","A");
    logins.codex("work","A",Date.now() + 3600_000);
    takeLogin("work",identity);
    logins.codex("work","A",Date.now() + 3600_000);
    const newer = inProfile("work");
    expect(await plainLogin("work","codex",["logout"],logins.host)).toBeUndefined();
    // The CLI signs this one out.
    expect(inProfile("work")).toEqual(newer);
    rmSync(join(home,".ccc/profiles/work/codex/auth.json"));
    expect(existsSync(keptDirectory("work"))).toBe(false);
    expect(await plainLogin("work","codex",[],logins.host)).toBeUndefined();
    expect(await readLogin("codex",identity,["work"],logins.host)).toEqual({state:"unavailable"});
});

it("a hanging renewal holds up no start of another program, and still ends in the copy", {timeout:40000}, async () => {
    const release = logins.hold();
    logins.codex("work","B",Date.now() - 1000);
    takeLogin("work",loginIdentity("B","B"));
    for (const tool of ["claude",undefined]) {
        // Goes on although the renewal has no answer.
        await plainLogin("work",tool,[],logins.host);
        expect(inProfile("work")).toBeUndefined();
    }
    release();
    await vi.waitFor(() => expect(inProfile("work")).toMatchObject({refresh_token:""}),{timeout:20000});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
});

it("changes the profile's file only under the lock of the login, so a copy never replaces a login that was just put back", {timeout:20000}, async () => {
    const identity = loginIdentity("B","B"), file = join(home,".ccc/profiles/work/codex/auth.json");
    logins.codex("work","B",Date.now() + 3600_000);
    takeLogin("work",identity);
    // Between the two steps of a return: the complete file is back and the held one still there.
    cpSync(join(keptDirectory("work"),"auth.json"),file);
    const complete = readFileSync(file,"utf8");
    await withSharedMutationLockAsync(join(home,".ccc/run/logins/codex-" + identity + ".lock"),async () => {
        expect(mountedLogin("work")).toBeUndefined();
        expect(await readLogin("codex",identity,["work"],logins.host)).toMatchObject({state:"ready"});
        expect(readFileSync(file,"utf8")).toBe(complete);
    },{staleMs:120000});
    // CCC ended there. The login is still held, so the next reader leaves only access.
    await readLogin("codex",identity,["work"],logins.host);
    expect(inProfile("work")!.refresh_token).toBe("");
});

it("does not replace a held login while that is being renewed", {timeout:20000}, async () => {
    logins.codex("work","A",soon());
    const release = logins.hold();
    takeLogin("work",loginIdentity("A","A"));
    const renewing = readLogin("codex",loginIdentity("A","A"),["work"],logins.host);
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:10000,interval:10});
    logins.codex("work","B",Date.now() + 3600_000);
    expect(() => takeLogin("work",loginIdentity("B","B"))).toThrow("being renewed");
    release();
    await renewing;
    takeLogin("work",loginIdentity("B","B"));
    expect(keptLogin("work")?.identity).toBe(loginIdentity("B","B"));
});

it("names the account of this computer only while its CLIs use that login", () => {
    logins.claude("A",Date.now() + 3600_000); logins.codex("mac","B",Date.now() - 1000);
    expect(computerAccount("claude",logins.host,{})).toBe(loginIdentity("A","org"));
    expect(computerAccount("codex",logins.host,{ANTHROPIC_API_KEY:"x",CODEX_HOME:""})).toBe(loginIdentity("B","B"));
    expect(computerAccount("claude",logins.host,{ANTHROPIC_API_KEY:"x"})).toBeUndefined();
    expect(computerAccount("codex",logins.host,{CODEX_HOME:"/other"})).toBeUndefined();
    expect(computerAccount("agy",logins.host,{})).toBeUndefined();
    rmSync(join(home,".claude.json"));
    expect(computerAccount("claude",logins.host,{})).toBeUndefined();
});

it("tries the next copy of an account when the first one cannot be renewed", {timeout:20000}, async () => {
    logins.codex("mac","A",Date.now() - 1000);
    // A new sign-in elsewhere made the refresh token of the Mac useless.
    logins.codex("work","A",Date.now() - 1000);
    const identity = loginIdentity("A","A");
    takeLogin("work",identity);
    expect(await readLogin("codex",identity,["mac","work"],logins.host)).toMatchObject({state:"ready"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([false,true]);
    const expired = async (source: string) => failedRenewal("codex",source,await readLoginSnapshot("codex",source,logins.host));
    expect(await expired("mac")).toBeGreaterThan(0);
    expect(await expired("work")).toBeUndefined();
});

it("does not call it a failure that a CLI leaves a valid login alone, and tries again once it expired", {timeout:20000}, async () => {
    logins.lazy();
    logins.codex("mac","A",soon());
    const identity = loginIdentity("A","A"), read = () => readLogin("codex",identity,["mac"],logins.host), {expiresAt} = await readLoginSnapshot("codex","mac",logins.host);
    expect(await read()).toMatchObject({state:"ready"});
    expect(logins.refreshes).toEqual([]);
    expect(failedRenewal("codex","mac",{identity,expiresAt})).toBeUndefined();
    later(120_000);
    logins.lazy(120_000);
    expect(await read()).toMatchObject({state:"ready"});
    expect(logins.refreshes.map(r => r.accepted)).toEqual([true]);
});

it("a forged login in one profile reaches no session of another", async () => {
    logins.codex("mac","A",Date.now() + 3600_000);
    logins.codex("work","A",Date.now() + 3600_000);
    takeLogin("work",loginIdentity("A","A"));
    const year = Date.now() + 74 * 365 * 24 * 3600_000;
    logins.forgedCodex("work","A",year);
    for (const sources of [["mac","work"],["work","mac"],["work"]]) {
        const result = await readLogin("codex",loginIdentity("A","A"),sources,logins.host);
        expect(result.state === "ready" && result.login.expiresAt).toBeLessThan(year - 1000);
    }
    expect(() => takeLogin("work",loginIdentity("A","A"))).toThrow("cannot be moved");
});

it("never returns the refresh token", async () => {
    logins.claude("A",Date.now() + 3600_000);
    logins.codex("mac","A",Date.now() + 3600_000);
    for (const tool of ["claude","codex"] as const) expect((await readLoginSnapshot(tool,"mac",logins.host)).payload).not.toContain("refresh-");
});
