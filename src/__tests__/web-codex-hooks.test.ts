import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { standInPage } from "./helpers/page-elements.js";

let text: string, stage: Node, printed: () => void;
vi.mock("../../web/terminal/pool",() => ({terminalFor:() => ({root:Object.assign(document.createElement("div"),{parentNode:stage}),disposed:() => false,screen:() => ({text,end:0}),
    status:() => ({state:"running",connected:true,answered:true,owner:true}),onStatus:() => () => undefined,onSent:() => () => undefined,
    onPrinted(listener: () => void) { printed = listener; return () => undefined; },known() {},setVisible() {},focus() {}})}));
import { createSurface } from "../../web/terminal/surface.js";

const question = "Hooks need review\n› 1. Review hooks\n3. Continue without trusting", start = ">_ OpenAI Codex (v0.180.0)", list = start + "\nHooks\nLifecycle hooks from config and enabled plugins.";
beforeEach(() => { standInPage(); vi.useFakeTimers(); vi.stubGlobal("window",globalThis); setPage({terminal:{client:"c"},store:{options:() => undefined}} as never); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Each screen stays for its time. Returns what the surface told: whether the user looks at the hooks. */
const answers = (...screens: [string,number][]) => answersWith(undefined,...screens);
/** The user answers the question with this key. */
async function answersWith(key: string | undefined, ...screens: [string,number][]) {
    const told: boolean[] = [];
    const surface = createSurface({} as App,undefined,(_,reviews) => { told.push(reviews); });
    [text,stage] = [question,surface.nodes[0]];
    surface.setVisible(true);
    surface.show({id:"s",project:"p",title:"Codex",state:"running",refs:{runtime:"codex"}} as unknown as Session);
    await vi.advanceTimersByTimeAsync(200);
    expect(surface.asks("s")).toBe(true);
    if (key) stage.dispatchEvent(Object.assign(new Event("keydown"),{key}));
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
it("waits for the list that the user has asked for, however long Codex takes", async () => {
    for (const key of ["1","Enter"]) expect(await answersWith(key,[start,4000],[list,1500])).toEqual({told:[true],asks:false});
    expect(await answersWith("3",[start,1500])).toEqual({told:[false],asks:false});
});
