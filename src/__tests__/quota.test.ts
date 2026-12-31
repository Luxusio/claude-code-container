import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usageSummary } from "../../web/app/usage.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { AccountService } from "../server/presentation/services.js";
import { createPageFeature } from "../web/presentation/feature.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(),"ccc-quota-")); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

function page(services: Partial<FeatureContext["services"]> = {}, refs: object = {}) {
    const project = randomUUID(), ids = Object.fromEntries(["claude","codex","antigravity","shell"].map(r => [r,randomUUID()]));
    const sessions = {list:async () => ({sessions:Object.entries(ids).map(([runtime,id]) => ({id,refs:{runtime,...refs}}))})};
    const actions = createPageFeature(() => 1000)({sessions,services,events:{publish:vi.fn()}} as unknown as FeatureContext).actions!;
    const call = async (name: string, input: object): Promise<any> => actions[name].run(actions[name].input.parse(input) as never);
    return {call,ids,usage:(runtime: string) => call("pageUsage",{project,session:ids[runtime]})};
}

it("shows only what the CLI of this session told, and passes no other account off as its own", async () => {
    const windows = [{label:"5시간",remaining:80},{label:"주간",remaining:41}], ready = {state:"ready",windows};
    const services = {accountOf:vi.fn((): object | undefined => undefined),usageOf:vi.fn(async (): Promise<object | undefined> => ready),usageAt:vi.fn(async (): Promise<object | undefined> => undefined)};
    const accounts = services as unknown as AccountService, docker = page({accounts},{environment:"docker",profile:"work"});
    const unknown = await docker.usage("codex");
    expect([unknown.accounts,unknown.account,usageSummary(unknown)]).toEqual([[],undefined,undefined]);
    expect(services.usageAt).toHaveBeenCalledExactlyOnceWith({runtime:"codex",profile:"work"});
    services.usageAt.mockResolvedValue({label:"me@example.com",...ready});
    expect(usageSummary(await docker.usage("codex"))).toBe("Codex · me@example.com · 주간 41% 남음");
    await page({accounts},{environment:"local"}).usage("claude");
    expect(services.usageAt).toHaveBeenLastCalledWith({runtime:"claude"});
    await expect(docker.usage("shell")).rejects.toMatchObject({code:"unsupported"});

    services.accountOf.mockReturnValue({account:"work",label:"회사",runtime:"codex"});
    expect(usageSummary(await docker.usage("codex"))).toBe("Codex · 회사 · 주간 41% 남음");
    expect(services.usageOf).toHaveBeenCalledWith("work");
    services.usageOf.mockResolvedValue({state:"waiting",windows:[]});
    expect(usageSummary(await docker.usage("codex"))).toBeUndefined();
    services.usageOf.mockResolvedValue(undefined);
    expect((await docker.usage("codex")).accounts).toEqual([]);

    // Antigravity multi-group windows include model group name in usageSummary and work for local + Docker sessions:
    const agyWindows = [
        {label:"5시간",remaining:66,models:"Gemini Models"},
        {label:"주간",remaining:22,models:"Gemini Models"},
        {label:"5시간",remaining:100,models:"Claude and GPT models"},
    ];
    services.accountOf.mockReturnValue({account:"agy-work",label:"구글",runtime:"antigravity"});
    services.usageOf.mockResolvedValue({state:"ready",windows:agyWindows});
    expect(usageSummary(await docker.usage("antigravity"))).toBe("Antigravity · 구글 · Gemini Models 주간 22% 남음");
    services.accountOf.mockReturnValue(undefined);
    services.usageAt.mockResolvedValue({label:"Antigravity",state:"ready",windows:agyWindows});
    expect(usageSummary(await page({accounts},{environment:"local"}).usage("antigravity"))).toBe("Antigravity · Antigravity · Gemini Models 주간 22% 남음");
    expect(services.usageAt).toHaveBeenLastCalledWith({runtime:"antigravity"});
});

it("rejects stale or untrusted changes", async () => {
    const config = join(home,".ccc","config.json"), read = () => JSON.parse(readFileSync(config,"utf8"));
    mkdirSync(join(home,".ccc"));
    const original = {defaultTool:"claude",remote:{token:"keep private"},custom:7};
    writeFileSync(config,JSON.stringify(original));
    const {call} = page();
    const current = await call("pageSettings",{});
    expect(current).toEqual({version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}});
    const candidate = {...current,defaultTool:"codex"};
    for (const attrs of [{remote:{}},{inbox:{refreshSeconds:0}},{usage:{token:"private"}},{version:2}]) {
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
    const {call} = page();
    vi.stubEnv("PATH",join(home,"bin"));
    expect((await call("pageOptions",{})).missing).toEqual(["claude","codex","gemini","antigravity","opencode"]);
    mkdirSync(join(home,"bin"));
    for (const name of ["codex","gemini","agy","opencode"]) writeFileSync(join(home,"bin",name),"",{mode:0o755});
    // Not a program that could be started.
    writeFileSync(join(home,"bin/claude"),"",{mode:0o644});
    expect((await call("pageOptions",{})).missing).toEqual(["claude"]);
});

it("says that the saved settings could not be read, instead of passing the defaults off as them", async () => {
    const {call} = page();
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
