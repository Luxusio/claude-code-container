import { expect, it, vi } from "vitest";
import { windowsFrom } from "../credentials/adapters/quota-response.js";
import type { Quota } from "../credentials/domain/quota.js";
import { startInbox } from "../agent/presentation/inbox.js";

it("keeps only measured remaining quota and converts local reset timestamps", () => {
    expect(windowsFrom("claude", {email:"private", five_hour:{ utilization:35, resets_at:"2026-12-21T08:27:53Z" },seven_day:{utilization:null}}))
        .toEqual([{label:"5시간",remaining:65, reset:Date.parse("2026-12-21T08:27:53Z")}]);
    expect(windowsFrom("codex",{rate_limit:{primary_window:{used_percent:100,limit_window_seconds:604800,reset_at:123}}}))
        .toEqual([{label:"주간",remaining:0,reset:123000}]);
    expect(windowsFrom("agy",{response:"Gemini Models\tWeekly Limit Remaining\t90%\t\nprivate\tFive Hour Limit Remaining\t22%\t"}))
        .toEqual([{label:"Gemini 주간",remaining:90,reset:undefined,models:"Gemini"}]);
    expect(windowsFrom("codex",{})).toEqual([]);
    expect(windowsFrom("claude",{seven_day:{utilization:110}})).toEqual([]);
});

it("limits session details and collection to the runtime, reusing cached profiles for local work", async () => {
    const rows: Quota[] = [
        {provider:"codex",profile:"missing",state:"login",windows:[]},
        {provider:"codex",profile:"work",state:"ready",windows:[{label:"주간",remaining:0}]},
        {provider:"agy",profile:"mac",state:"ready",windows:[{label:"Gemini 주간",remaining:31}]},
    ];
    const load = vi.fn(async () => rows);
    const {server,url} = await startInbox(undefined, load);
    try {
        const usage = (provider: unknown) => fetch(url, {method:"POST", headers:{Origin:new URL(url).origin,"Content-Type":"application/json"},
            body:JSON.stringify({action:"usage",provider})});
        expect((await usage("constructor")).status).toBe(409);
        expect(load).not.toHaveBeenCalled();
        const codex = await (await usage("codex")).json();
        expect(load).toHaveBeenNthCalledWith(1, ["codex"]);
        expect(codex.summary).toContain("Codex · work · 주간 0% 남음");
        expect(codex.html).toContain("로그인 확인 필요");
        expect(codex.html).not.toContain("Antigravity");
        const local = await (await usage("local")).json();
        expect(load).toHaveBeenNthCalledWith(2, ["claude","agy"]);
        expect(local.html).toContain("Codex");
        expect(local.html).toContain("Antigravity");
        const agy = await (await usage("antigravity")).json();
        expect(agy.summary).toContain("Antigravity · mac · Gemini 주간 31% 남음");
        expect(agy.html).not.toContain("Codex");
        expect((await (await usage("claude")).json()).summary).toContain("계정 없음");
        expect(load).toHaveBeenCalledTimes(2);
    } finally {
        server.close();
    }
});

it("requires a private loopback route, caches concurrent reads and distinguishes failure", async () => {
    const load = vi.fn(async () => [{profile:"<script>",provider:"claude" as const,state:"failed" as const,windows:[]}]);
    const {server,url} = await startInbox(undefined, load);
    try {
        expect((await fetch(new URL("/",url))).status).toBe(404);
        expect((await fetch(url,{headers:{Origin:"https://example.com"}})).status).toBe(404);
        expect(load).not.toHaveBeenCalled();
        expect((await fetch(url)).status).toBe(200);
        expect(load).not.toHaveBeenCalled();
        const usage = () => fetch(url, {method:"POST", headers:{Origin:new URL(url).origin, "Content-Type":"application/json"},
            body:JSON.stringify({action:"usage"})});
        const [a,b] = await Promise.all([usage(),usage()]);
        expect(a.headers.get("cache-control")).toBe("no-store");
        expect(await a.text()).toContain("조회 실패");
        expect(await b.text()).not.toContain("<script>");
        expect(load).toHaveBeenCalledOnce();
    } finally {
        server.close();
    }
});
