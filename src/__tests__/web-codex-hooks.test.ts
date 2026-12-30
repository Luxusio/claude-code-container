import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { standInPage } from "./helpers/page-elements.js";

let text: string, stage: Node, printed: () => void, statusState = "running", onStatusListener: (() => void) | undefined;
vi.mock("../../web/terminal/pool",() => ({terminalFor:() => ({root:Object.assign(document.createElement("div"),{parentNode:stage}),disposed:() => false,screen:() => ({text,end:0}),
    status:() => ({state:statusState,connected:true,answered:true,owner:true}),onStatus(listener: () => void) { onStatusListener = listener; return () => undefined; },onSent:() => () => undefined,
    onPrinted(listener: () => void) { printed = listener; return () => undefined; },known(s: string) { statusState = s; },setVisible() {},focus() {}})}));
import { createSurface } from "../../web/terminal/surface.js";

const question = "Hooks need review\n› 1. Review hooks\n3. Continue without trusting", start = ">_ OpenAI Codex (v0.180.0)", list = start + "\nHooks\nLifecycle hooks from config and enabled plugins.";
beforeEach(() => { standInPage(); vi.useFakeTimers(); vi.stubGlobal("window",globalThis); setPage({terminal:{client:"c"}} as never); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Each screen stays for its time. Returns what the surface told: whether the user looks at the hooks. */
async function answers(...screens: [string,number][]) {
    const told: boolean[] = [];
    const surface = createSurface({} as App,undefined,(_,reviews) => { told.push(reviews); });
    [text,stage] = [question,surface.nodes[0]];
    surface.setVisible(true);
    surface.show({id:"s",project:"p",title:"Codex",state:"running",refs:{runtime:"codex"}} as unknown as Session);
    await vi.advanceTimersByTimeAsync(200);
    expect(surface.asks("s")).toBe(true);
    for (const [screen,time] of screens) { text = screen; printed(); await vi.advanceTimersByTimeAsync(time); }
    return {told,asks:surface.asks("s")};
}
it("stays with the list of hooks when Codex shows its start before it", async () => {
    expect(await answers([start,400],[list,1500])).toEqual({told:[true],asks:false});
    expect(await answers([list,1500])).toEqual({told:[true],asks:false});
});
it("goes to the conversation when the start stays", async () => {
    expect(await answers([start,1500])).toEqual({told:[false],asks:false});
});
it("still asks while it is not clear what comes", async () => {
    expect(await answers([start,400])).toEqual({told:[],asks:true});
    expect(await answers([start,400],[question,1500])).toEqual({told:[],asks:true});
});

it("never shows or re-shows Codex opening overlay on exited, lost, or gone sessions (Step 4 P2A-12)", async () => {
    for (const ended of ["exited","lost","gone"] as const) {
        statusState = ended;
        const surface = createSurface({} as App);
        [text,stage] = [question,surface.nodes[0]];
        surface.setVisible(true);
        surface.show({id:"s-" + ended,project:"p",title:"Codex",state:ended,refs:{runtime:"codex"}} as unknown as Session);
        await vi.advanceTimersByTimeAsync(300);
        expect(surface.asks("s-" + ended),ended).toBe(false);
    }
    // Transitioning from running to exited while the 150ms look() timer is pending cancels it cleanly.
    statusState = "running";
    const surface = createSurface({} as App);
    [text,stage] = [question,surface.nodes[0]];
    surface.setVisible(true);
    surface.show({id:"s-stop",project:"p",title:"Codex",state:"running",refs:{runtime:"codex"}} as unknown as Session);
    printed();
    statusState = "exited";
    onStatusListener?.();
    await vi.advanceTimersByTimeAsync(300);
    expect(surface.asks("s-stop")).toBe(false);
    statusState = "running";
});

it("stops opening-prompt look() timer on setVisible(false) and resumes on setVisible(true) (Pass 8 terminal #4)", async () => {
    const told: boolean[] = [];
    const surface = createSurface({} as App,undefined,(_,reviews) => { told.push(reviews); });
    [text,stage] = [question,surface.nodes[0]];
    surface.setVisible(true);
    surface.show({id:"s-vis",project:"p",title:"Codex",state:"running",refs:{runtime:"codex"}} as unknown as Session);
    await vi.advanceTimersByTimeAsync(200);
    expect(surface.asks("s-vis")).toBe(true);

    // Output switches to start screen, triggering look(), then surface is hidden BEFORE timer fires:
    text = start;
    printed();
    surface.setVisible(false);
    await vi.advanceTimersByTimeAsync(2000);
    // Must NOT have mutated view mode (called opened) or cleared question while hidden!
    expect(told).toEqual([]);
    expect(surface.asks("s-vis")).toBe(true);

    // Output while hidden also does NOT schedule look():
    printed();
    await vi.advanceTimersByTimeAsync(2000);
    expect(told).toEqual([]);

    // Becoming visible again re-kicks look() and resolves cleanly:
    surface.setVisible(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(told).toEqual([false]);
    expect(surface.asks("s-vis")).toBe(false);
    surface.dispose();
});
