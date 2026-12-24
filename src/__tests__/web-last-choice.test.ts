import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lastChoice, rememberChoice } from "../../web/sessions/last-choice";

const usual = {tool:"claude",environment:"docker",profile:"default"}, here = {environment:"local",profile:"default"};
beforeEach(() => {
    const kept = new Map<string,string>();
    vi.stubGlobal("localStorage",{getItem:(key: string) => kept.get(key) ?? null,setItem:(key: string, value: string) => { kept.set(key,value); }});
});
afterEach(() => { vi.unstubAllGlobals(); });

it("keeps this computer only for the project it was chosen in, and the tool for all", () => {
    rememberChoice("a",usual,{runtime:"codex",place:here});
    expect(lastChoice("a",usual)).toEqual({runtime:"codex",place:here});
    expect(lastChoice("b",usual)).toEqual({runtime:"codex"});
    rememberChoice("b",usual,{runtime:"claude",place:{environment:"docker",profile:"work"}});
    expect(lastChoice("a",usual)).toEqual({runtime:"claude",place:here});
});
it("follows defaults that were changed since", () => {
    rememberChoice("a",usual,{runtime:"codex",place:here});
    expect(lastChoice("a",{...usual,tool:"codex"})).toEqual({place:here});
    expect(lastChoice("a",{...usual,profile:"work"})).toEqual({runtime:"codex"});
});
it("starts from the defaults with what an earlier version or somebody else left", () => {
    for (const left of [JSON.stringify({usual,last:{runtime:"codex",place:here}}),"null","{","[1]",JSON.stringify({usual,places:{a:{}}})]) {
        localStorage.setItem("ccc-last-start",left);
        expect(lastChoice("a",usual)).toEqual({});
    }
});
it("does not grow without end", () => {
    for (let i = 0; i < 150; i++) rememberChoice("p" + i,usual,{runtime:"claude",place:here});
    expect(Object.keys((JSON.parse(localStorage.getItem("ccc-last-start")!) as {places: object}).places)).toHaveLength(100);
    expect(lastChoice("p149",usual).place).toEqual(here);
});
