import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginIdentity } from "../credentials/adapters/login.js";
import { stageLogin } from "../credentials/adapters/mac-login.js";
import type { BoundNativeRuntimeRunner } from "../container-runtime.js";
import { folderContainer } from "./helpers/login-container.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, logins: StandinLogins, box: ReturnType<typeof folderContainer>;
const hour = 3600_000;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    logins = await standinLogins(home,0);
    box = folderContainer(join(home,"box"));
});
afterEach(() => { logins.close(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const claude = (account: string) => ({tool:"claude" as const,identity:loginIdentity(account,"org")});
const codex = (account: string) => ({tool:"codex" as const,identity:loginIdentity(account,account)});
const folder = (staged: Awaited<ReturnType<typeof stageLogin>>) => box.path(staged.environment[0][1]);

it("shares profile settings and conversations but keeps the login and unknown files out of the profile", async () => {
    logins.claude("A",Date.now() + hour);
    logins.claudeProfile("work","own",Date.now() + hour);
    const state = join(home,".ccc/profiles/work/claude.json");
    writeFileSync(state,JSON.stringify({...JSON.parse(readFileSync(state,"utf8")),userID:"private",mcpServers:{company:{url:"https://mcp.example"}},
        projects:{"/project/a":{hasTrustDialogAccepted:true,history:["private"]}}}));
    const profile = box.path("/home/ccc/.claude");
    mkdirSync(profile,{recursive:true});
    writeFileSync(join(profile,"settings.json"),"{\"model\":\"opus\"}");
    const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    const session = folder(staged);
    expect(readFileSync(join(session,"settings.json"),"utf8")).toContain("opus");
    const local = readFileSync(join(session,".claude.json"),"utf8");
    expect(JSON.parse(local)).toMatchObject({mcpServers:{company:{url:"https://mcp.example"}},projects:{"/project/a":{hasTrustDialogAccepted:true}}});
    expect(local).not.toMatch(/private|oauthAccount/);
    writeFileSync(join(session,"projects/conversation.jsonl"),"turn");
    writeFileSync(join(session,"new-auth.json"),"secret");
    staged.dispose();
    expect(existsSync(session)).toBe(false);
    expect(readFileSync(join(profile,"projects/conversation.jsonl"),"utf8")).toBe("turn");
    expect(readdirSync(profile).filter(name => /auth|credential/.test(name))).toEqual([]);
    // Only stdin carried the token.
    expect(JSON.stringify([box.calls,staged.environment])).not.toMatch(/access-|refresh-/);
});

it("runs two accounts in one profile at the same time", async () => {
    logins.codex("mac","A",Date.now() + hour);
    logins.codex("work","B",Date.now() + hour);
    const first = await stageLogin({...codex("A"),shared:true},"container",box.runner,logins.host);
    const second = await stageLogin({...codex("B"),sources:["work"],shared:true},"container",box.runner,logins.host);
    const account = (staged: typeof first) => JSON.parse(readFileSync(join(folder(staged),"auth.json"),"utf8")).tokens.account_id;
    expect([account(first),account(second)]).toEqual(["A","B"]);
    writeFileSync(join(folder(first),"config.toml"),"model='x'");
    expect(readFileSync(join(folder(second),"config.toml"),"utf8")).toBe("model='x'");
    first.dispose();
    expect(account(second)).toBe("B");
    second.dispose();
});

it("delivers a renewed login to the running session and never switches its account", async () => {
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour);
    const staged = await stageLogin(claude("A"),"container",box.runner,logins.host);
    const token = () => JSON.parse(readFileSync(join(folder(staged),".credentials.json"),"utf8")).claudeAiOauth.accessToken;
    expect(token()).toBe("access-of-A");
    logins.claude("A",Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(token()).toMatch(/^access-\d/));
    expect(logins.refreshes).toHaveLength(1);
    const kept = token();
    logins.claude("B",Date.now() + hour);
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("No account switch")));
    expect(token()).toBe(kept);
    staged.dispose();
});

it("removes the temporary login when the session process is killed", {timeout:30000}, async () => {
    logins.claude("A",Date.now() + hour);
    const child = spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/staging-process.ts",import.meta.url)),
        JSON.stringify({request:claude("A"),host:logins.host,root:join(home,"box")})],{env:{...process.env,HOME:home},stdio:["ignore","pipe","inherit"]});
    const session = String((await once(child.stdout!,"data"))[0]).trim();
    expect(existsSync(join(session,".credentials.json"))).toBe(true);
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(existsSync(session)).toBe(false),{timeout:5000});
});

it("keeps MCP and trust settings only from the profile, and refuses a login that changed or a broken container", async () => {
    logins.claude("A",Date.now() + hour);
    await expect(stageLogin(claude("B"),"container",box.runner,logins.host)).rejects.toThrow("no longer signed in");
    const broken = {spawn() { throw new Error("access-of-A"); },spawnSync() { throw new Error("access-of-A"); }} as unknown as BoundNativeRuntimeRunner;
    await expect(stageLogin(claude("A"),"container",broken,logins.host)).rejects.toThrow(/^Could not stage the login/);
    appendFileSync(join(home,"keychain.json"),"broken");
    await expect(stageLogin(claude("A"),"container",box.runner,logins.host)).rejects.toThrow(/^Could not stage the login/);
    expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]);
});
