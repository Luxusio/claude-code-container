import { execFile, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginIdentity, readLogin, readLoginSnapshot, type Tool } from "../credentials/adapters/login.js";
import { quota } from "../credentials/adapters/quota.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real processes and the real lock. Keychain, CLIs and the OAuth server are stand-ins.
let home: string, logins: StandinLogins;
beforeEach(async () => { home = temporaryHome(); vi.stubEnv("HOME",home); logins = await standinLogins(home,800); });
afterEach(() => { logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const program = ["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/login-process.ts",import.meta.url))];
const input = (tool: Tool, account: string, tenant: string, sources: string[], at: number) =>
    JSON.stringify({tool,identity:loginIdentity(account,tenant),sources,host:logins.host,at});
async function session(...request: Parameters<typeof input>) {
    const {stdout} = await promisify(execFile)(process.execPath,[...program,input(...request)],{env:{...process.env,HOME:home}});
    return JSON.parse(stdout) as {state: string; expiresAt?: number; leaked?: boolean};
}
const soon = () => Date.now() + 60_000, together = () => Date.now() + 4000;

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
    const at = together();
    const results = await Promise.all([1,2,3].flatMap(() => [session("codex","A","A",["mac"],at),session("codex","B","B",["work"],at)]));
    expect(results.every(r => r.state === "ready" && r.leaked === false)).toBe(true);
    expect(logins.refreshes.map(r => r.account).sort()).toEqual(["A","B"]);
    const [first,second] = logins.refreshes;
    expect(Math.max(first.started,second.started)).toBeLessThan(Math.min(first.ended,second.ended));
});

it("uses a fresh copy of the same account instead of refreshing another copy", async () => {
    logins.codex("mac","A",Date.now() - 1000);
    logins.codex("work","A",Date.now() + 3600_000);
    expect(await readLogin("codex",loginIdentity("A","A"),["mac","work"],logins.host)).toMatchObject({state:"ready"});
    expect(logins.refreshes).toEqual([]);
});

it("recovers when the refreshing process was killed while it held the lock", {timeout:60000}, async () => {
    logins.codex("mac","A",Date.now() - 1000);
    const child = spawn(process.execPath,[...program,input("codex","A","A",["mac"],Date.now())],{env:{...process.env,HOME:home},stdio:"ignore",detached:true});
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:15000,interval:10});
    // Before the answer arrives, so the used refresh token is lost with the process and its CLI.
    process.kill(-child.pid!,"SIGKILL");
    await vi.waitFor(() => expect(logins.refreshes[0].ended).toBeGreaterThan(0),{timeout:5000});
    // Nobody can recover a used refresh token. The next process gets a clear answer instead of waiting.
    const started = Date.now();
    expect(await session("codex","A","A",["mac"],Date.now())).toEqual({state:"expired"});
    expect(Date.now() - started).toBeLessThan(15000);
    expect(logins.refreshes).toHaveLength(2);
    logins.codex("mac","A",Date.now() + 3600_000);
    expect(await session("codex","A","A",["mac"],Date.now())).toMatchObject({state:"ready"});
});

it("refuses the new account when the user signs in to another one during the refresh", {timeout:60000}, async () => {
    logins.claude("A",soon());
    const waiting = [1,2,3].map(() => session("claude","A","org",["mac"],together()));
    await vi.waitFor(() => expect(logins.refreshes).toHaveLength(1),{timeout:15000,interval:10});
    // The stand-in CLI then writes tokens for whatever account it read. The account file already names B.
    logins.claude("B",Date.now() + 3600_000);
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
});

it("never returns the refresh token", async () => {
    logins.claude("A",Date.now() + 3600_000);
    logins.codex("mac","A",Date.now() + 3600_000);
    for (const tool of ["claude","codex"] as const) expect((await readLoginSnapshot(tool,"mac",logins.host)).payload).not.toContain("refresh-");
});
