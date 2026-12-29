import { expect, it } from "vitest";
import { changes } from "./guard-fields.js";
import { hold, parse, sources } from "./guard.js";

// Listed: a new rule in `rules.ts`, the steps from versions 1 and 3 of the file in `adapters/state.ts`, and answers for the page in `feature.ts`, which nobody stores.
it("lets only one function change the state of a rule",() => hold("automation-state",{
    rule:"Whether a rule is on, what runs and what can be taken back changes only in `nextRule` (src/automation/domain/rule-state.ts). Send it an event.",
    files:sources("src/automation").filter(file => file !== "src/automation/domain/rule-state.ts"),
    find:tree => changes(tree,["enabled","active","draft","versions","reviewed","since","on","by","stopped"]),
}));

it("lets only one function change what the main agent may do by itself",() => hold("assistant-state",{
    rule:"What the main agent works on, what got no answer and whether it is stopped changes only in `nextTurns` (src/assistant/domain/turns.ts). Send it an event.",
    files:sources("src/assistant").filter(file => file !== "src/assistant/domain/turns.ts"),
    find:tree => changes(tree,["turns","stopped","turn","lost","notice"]),
}));

it("sees every way to change a field",() => {
    const found = (text: string) => [...changes(parse("x.ts",text),["on"])].map(f => f.symbol);
    for (const text of ["r.on = 1","r.on ??= 1","r['on'] = 1","r!.on++","delete r.on","Object.assign(r,{on:1})","[r.on] = [1]","({a:r.on} = {a:1})","r.on.push(1)","x = {...r,on:1}"]) expect(found(text),text).toEqual(["on"]);
    for (const text of ["r.on === 1","x = {on:1}","f(r.on)","const on = 1","r.off = 1"]) expect(found(text),text).toEqual([]);
});
