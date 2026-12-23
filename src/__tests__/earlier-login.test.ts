import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetProfile } from "../account/adapters/forget.js";
import { accountFeature } from "../account/presentation/feature.js";
import { earlierLogins, returnEarlierLogin } from "../credentials/adapters/earlier-login.js";
import { createProfile } from "../profile.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// An earlier CCC held the Codex login of a connected profile and left a copy without a refresh token in its folder.
let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); createProfile("work"); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const held = () => join(home,".ccc/server/account/logins/work/auth.json"), own = () => join(home,".ccc/profiles/work/codex/auth.json");
const write = (file: string, value: unknown) => { mkdirSync(dirname(file),{recursive:true,mode:0o700}); writeFileSync(file,JSON.stringify(value),{mode:0o600}); };
const tokens = (refresh_token: string) => ({tokens:{account_id:"A",refresh_token}});
const now = () => JSON.parse(readFileSync(own(),"utf8"));

it.each([["the copy",tokens("")],["nothing",undefined]])("gives the login back where the profile has %s", (_what,there) => {
    write(held(),tokens("held"));
    if (there) write(own(),there);
    expect(returnEarlierLogin("work")).toBe(true);
    expect([now(),existsSync(held()),earlierLogins()]).toEqual([tokens("held"),false,[]]);
    expect(returnEarlierLogin("work")).toBe(true);
});

it("finishes a return that was interrupted", () => {
    write(held(),tokens("held")); write(own(),tokens("held"));
    expect([returnEarlierLogin("work"),now(),existsSync(held())]).toEqual([true,tokens("held"),false]);
});

it.each([["a newer sign-in",tokens("newer")],["an API key",{OPENAI_API_KEY:"key"}]])("leaves %s of the profile alone, and loses no login", (_what,there) => {
    write(held(),tokens("held")); write(own(),there);
    expect([returnEarlierLogin("work"),now(),existsSync(held())]).toEqual([true,there,true]);
    forgetProfile("work");
    expect(existsSync(held())).toBe(false);
});

it("waits while a program of the earlier CCC still renews the login, and gives it back afterwards by itself", async () => {
    write(held(),tokens("held"));
    const run = join(home,".ccc/run/logins","codex-" + "a".repeat(64) + "-work.renewal");
    mkdirSync(dirname(run),{recursive:true,mode:0o700});
    writeFileSync(run,process.pid + "\n",{mode:0o600});
    const feature = accountFeature(undefined,20)({events:{publish() {}},services:{},report(error: unknown) { throw error; }} as unknown as FeatureContext);
    await feature.start!();
    expect([existsSync(own()),existsSync(held())]).toEqual([false,true]);
    writeFileSync(run,process.pid + "\n\nended");
    await vi.waitFor(() => expect(existsSync(held())).toBe(false));
    expect(now()).toEqual(tokens("held"));
    await feature.stop!();
});

it("keeps the login of a profile whose folder is missing", () => {
    write(held(),tokens("held"));
    rmSync(join(home,".ccc/profiles/work"),{recursive:true});
    expect([returnEarlierLogin("work"),existsSync(held()),earlierLogins()]).toEqual([false,true,["work"]]);
});
