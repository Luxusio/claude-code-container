import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { createUsage } from "../../web/app/usage.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("window",{setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout});
    Object.defineProperty(document,"hidden",{value:false,configurable:true});
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

interface Pending {
    params: {project: string; session: string};
    signal?: AbortSignal;
    resolve(value: unknown): void;
    reject(error: unknown): void;
}
const usageAnswer = (remaining: number) => ({
    runtime:"claude",at:Date.now(),warningPercent:20,account:"work",
    accounts:[{profile:"work",state:"ready",windows:[{label:"5시간",remaining}]}],
});

it("ignores stale responses and rejections after A -> B -> A session switch without duplicating refresh timers", async () => {
    const pending: Pending[] = [];
    const request = vi.fn((_action: string, params: {project: string; session: string}, signal?: AbortSignal) =>
        new Promise((resolve,reject) => { pending.push({params,signal,resolve,reject}); }));
    const usage = createUsage({request} as unknown as App);
    const [opener] = usage.nodes;

    // A (#0) -> B (#1) -> A (#2) before #0 settles
    usage.show("p","a","claude");
    usage.show("p","b","claude");
    usage.show("p","a","claude");
    expect(pending).toHaveLength(3);
    expect(pending[0].signal?.aborted).toBe(true);
    expect(pending[1].signal?.aborted).toBe(true);

    // #2 resolves cleanly -> opener is visible
    pending[2].resolve(usageAnswer(80));
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.hidden).toBe(false);
    expect(opener.textContent).toContain("80% 남음");

    // Late rejection of #0 (same target key "p/a"!) must NOT hide opener or schedule a duplicate timer
    pending[0].reject(new Error("aborted"));
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.hidden).toBe(false);
    expect(opener.textContent).toContain("80% 남음");

    // Advance 60s -> exactly 1 refresh request fires (not 2)
    vi.advanceTimersByTime(60000);
    expect(request).toHaveBeenCalledTimes(4);

    // Also verify late resolution of an older turn for the same key does not overwrite newer data
    usage.show("p","b","claude"); // #4
    usage.show("p","a","claude"); // #5
    pending[5].resolve(usageAnswer(95));
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.textContent).toContain("95% 남음");
    pending[3].resolve(usageAnswer(10));
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.textContent).toContain("95% 남음");
    vi.advanceTimersByTime(60000);
    expect(request).toHaveBeenCalledTimes(7);
});

it("renders model-group headings and model-qualified summary for Antigravity multi-group windows", async () => {
    const request = vi.fn(async () => ({
        runtime:"antigravity",
        at:Date.now(),
        warningPercent:20,
        account:"구글",
        accounts:[{
            profile:"구글",
            state:"ready",
            windows:[
                {label:"5시간",remaining:66,models:"Gemini Models"},
                {label:"주간",remaining:22,models:"Gemini Models"},
                {label:"5시간",remaining:100,models:"Claude and GPT models"},
            ],
        }],
    }));
    const usage = createUsage({request} as unknown as App);
    const [opener,details] = usage.nodes;
    usage.show("p","s-agy","antigravity");
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.hidden).toBe(false);
    expect(opener.textContent).toBe("Antigravity · 구글 · Gemini Models 주간 22% 남음");
    const groupHeaders = (details as unknown as StandInElement).all.filter(e => e.tag === "p" && e.className.includes("ui-quiet")).map(e => e.textContent);
    expect(groupHeaders).toContain("Gemini Models");
    expect(groupHeaders).toContain("Claude and GPT models");
    const meterLabels = (details as unknown as StandInElement).all.map(e => e.getAttribute("aria-label")).filter(Boolean);
    expect(meterLabels).toContain("Gemini Models 주간 잔여량");
    expect(meterLabels).toContain("Claude and GPT models 5시간 잔여량");
});
