import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usageSummary } from "../../web/app/usage.js";
import { windowsFrom } from "../credentials/adapters/quota-response.js";
import type { Quota } from "../credentials/domain/quota.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { createPageFeature } from "../web/presentation/feature.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(),"ccc-quota-")); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

function page(load: (providers?: ("claude" | "codex" | "agy")[]) => Promise<Quota[]>, services: Partial<FeatureContext["services"]> = {}, now = () => 1000) {
    const project = randomUUID(), ids = Object.fromEntries(["claude","codex","antigravity","shell"].map(r => [r,randomUUID()]));
    const sessions = {list:async () => ({sessions:Object.entries(ids).map(([runtime,id]) => ({id,refs:{runtime}}))})};
    const actions = createPageFeature(load,now)({sessions,services} as unknown as FeatureContext).actions!;
    const call = async (name: string, input: object): Promise<any> => actions[name].run(actions[name].input.parse(input) as never);
    return {call,ids,usage:(runtime: string) => call("pageUsage",{project,session:ids[runtime]})};
}

it("keeps only measured remaining quota and converts local reset timestamps", () => {
    expect(windowsFrom("codex",{email:"private",rate_limit:{primary_window:{used_percent:35,limit_window_seconds:18000,reset_at:"2026-12-21T08:27:53Z"},secondary_window:{used_percent:null}}}))
        .toEqual([{label:"5시간",remaining:65, reset:Date.parse("2026-12-21T08:27:53Z")}]);
    expect(windowsFrom("codex",{rate_limit:{primary_window:{used_percent:100,limit_window_seconds:604800,reset_at:123}}}))
        .toEqual([{label:"주간",remaining:0,reset:123000}]);
    expect(windowsFrom("agy",{response:"Gemini Models\tWeekly Limit Remaining\t90%\t\nprivate\tFive Hour Limit Remaining\t22%\t"}))
        .toEqual([{label:"Gemini 주간",remaining:90,reset:undefined,models:"Gemini"}]);
    expect(windowsFrom("codex",{})).toEqual([]);
    expect(windowsFrom("codex",{rate_limit:{primary_window:{used_percent:110}}})).toEqual([]);
});

it("collects only the runtime of the session and never passes another account off as its own", async () => {
    const rows: Quota[] = [
        {provider:"codex",profile:"spare",state:"ready",windows:[{label:"주간",remaining:3}]},
        {provider:"codex",profile:"work",state:"ready",windows:[{label:"5시간",remaining:80},{label:"주간",remaining:41}]},
        {provider:"claude",profile:"mac",state:"login",windows:[]},
    ];
    const load = vi.fn(async () => rows);
    const unknown = page(load);
    const usage = await unknown.usage("codex");
    expect(load).toHaveBeenCalledExactlyOnceWith(["codex"]);
    // Nobody is asked about Claude. Without a report there is nothing to show.
    expect(await unknown.usage("claude")).toMatchObject({accounts:[]});
    expect(usage.accounts.map((a: Quota) => a.profile)).toEqual(["spare","work"]);
    expect(usage).not.toHaveProperty("account");
    expect(usageSummary(usage)).toBe("Codex · 계정별 잔여량");
    await expect(unknown.usage("shell")).rejects.toMatchObject({code:"unsupported"});

    const accountOf = () => ({account:"work",label:"회사",runtime:"codex"});
    const accounts = {accountOf,profiles:() => [],capacity:vi.fn(),assign:vi.fn(),usageOf:vi.fn(async (): Promise<{state: string; windows: Quota["windows"]} | undefined> => rows[1])};
    const known = page(load,{accounts});
    expect(usageSummary(await known.usage("codex"))).toBe("Codex · 회사 · 주간 41% 남음");
    expect(accounts.usageOf).toHaveBeenCalledWith("work");
    // Its account is known but cannot be read. Other accounts are not offered instead.
    accounts.usageOf.mockResolvedValueOnce(undefined);
    const unread = await known.usage("codex");
    expect(usageSummary(unread)).toBeUndefined();
    expect(unread.accounts).toEqual([]);
    expect(load).toHaveBeenCalledOnce();
});

it("shares one read for a minute and tries again after a failure", async () => {
    let time = 0;
    const load = vi.fn(async (): Promise<Quota[]> => [{provider:"agy",profile:"mac",state:"ready",windows:[]}]);
    const {usage} = page(load,{},() => time);
    await Promise.all([usage("antigravity"),usage("antigravity")]);
    expect(load).toHaveBeenCalledOnce();
    time = 60001;
    load.mockRejectedValueOnce(new Error("offline"));
    await expect(usage("antigravity")).rejects.toThrow();
    expect((await usage("antigravity")).accounts).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(3);
});

it("previews settings without writing and rejects stale or untrusted changes", async () => {
    const config = join(home,".ccc","config.json"), read = () => JSON.parse(readFileSync(config,"utf8"));
    mkdirSync(join(home,".ccc"));
    const original = {defaultTool:"claude",remote:{token:"keep private"},custom:7};
    writeFileSync(config,JSON.stringify(original));
    const {call} = page(async () => []);
    const current = await call("pageSettings",{});
    expect(current).toEqual({version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}});
    const candidate = {...current,defaultTool:"codex"};
    expect(await call("pageSettingsPreview",{candidate})).toEqual({current,incoming:candidate});
    for (const attrs of [{remote:{}},{inbox:{refreshSeconds:0}},{usage:{token:"private"}},{version:2}]) {
        await expect(call("pageSettingsPreview",{candidate:{...candidate,...attrs}})).rejects.toMatchObject({code:"invalid"});
        await expect(call("pageSettingsApply",{candidate:{...candidate,...attrs},expected:current})).rejects.toMatchObject({code:"invalid"});
    }
    await expect(call("pageSettingsApply",{candidate})).rejects.toThrow();
    expect(read()).toEqual(original);
    expect(await call("pageSettingsApply",{candidate,expected:current})).toEqual(candidate);
    await expect(call("pageSettingsApply",{candidate:current,expected:current})).rejects.toMatchObject({code:"changed"});
    // The defaults that were shown beside it are not stored as if the user had chosen them.
    expect(read()).toEqual({...original,defaultTool:"codex"});
    const shown = {...candidate,inbox:{...current.inbox,refreshSeconds:20}};
    expect(await call("pageSettingsApply",{candidate:shown,expected:candidate})).toEqual(shown);
    expect(read()).toEqual({...original,defaultTool:"codex",inbox:{refreshSeconds:20}});
    // Taken back, it is a choice of the user, also if it equals the default.
    expect(await call("pageSettingsApply",{candidate,expected:shown})).toEqual(candidate);
    expect(read()).toEqual({...original,defaultTool:"codex",inbox:{refreshSeconds:10}});
    expect(await call("pageOptions",{})).toMatchObject({defaultTool:"codex",profiles:[{id:"default",name:"default"}]});
});

it.skipIf(process.platform === "win32")("names the agents that a start on this computer would not find", async () => {
    const {call} = page(async () => []);
    vi.stubEnv("PATH",join(home,"bin"));
    expect((await call("pageOptions",{})).missing).toEqual(["claude","codex","antigravity"]);
    mkdirSync(join(home,"bin"));
    for (const name of ["codex","agy"]) writeFileSync(join(home,"bin",name),"",{mode:0o755});
    // Not a program that could be started.
    writeFileSync(join(home,"bin/claude"),"",{mode:0o644});
    expect((await call("pageOptions",{})).missing).toEqual(["claude"]);
});

it("says that the saved settings could not be read, instead of passing the defaults off as them", async () => {
    const {call} = page(async () => []);
    expect(await call("pageSettings",{})).not.toHaveProperty("problem");
    mkdirSync(join(home,".ccc"),{recursive:true});
    for (const text of ['{"defaultTool":"cod',"[]",""]) {
        writeFileSync(join(home,".ccc/config.json"),text);
        expect(await call("pageSettings",{})).toMatchObject({defaultTool:"claude",problem:expect.stringContaining("~/.ccc/config.json")});
    }
    // Readable, but with a value that is not allowed. The other parts stay as they were saved.
    const cases: [object,string,object][] = [
        [{defaultTool:"codex",inbox:{refreshSeconds:1}},"inbox.refreshSeconds",{defaultTool:"codex",inbox:{refreshSeconds:10}}],
        [{defaultTool:"foo",usage:{warningPercent:5}},"defaultTool",{defaultTool:"claude",usage:{warningPercent:5}}],
        [{defaultTool:"codex",usage:5},"usage",{defaultTool:"codex",usage:{warningPercent:20}}],
        [{inbox:{refreshSecond:5}},"inbox.refreshSecond",{inbox:{refreshSeconds:10}}],
    ];
    for (const [config,field,expected] of cases) {
        writeFileSync(join(home,".ccc/config.json"),JSON.stringify(config));
        const {problem,...shown} = await call("pageSettings",{});
        expect(shown).toMatchObject(expected);
        expect(problem).toContain(": " + field + ". ~/.ccc/config.json");
        expect(await call("pageOptions",{})).toMatchObject({defaultTool:shown.defaultTool,refreshSeconds:10});
        await expect(call("pageSettingsApply",{candidate:{...shown,defaultTool:"agy"},expected:shown})).rejects.toThrow();
        expect(JSON.parse(readFileSync(join(home,".ccc/config.json"),"utf8"))).toEqual(config);
    }
});
