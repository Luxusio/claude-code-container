import { expect, it } from "vitest";
import { Choices } from "../../web/git/choices.js";

it("ends a choice with the next one of the same kind, also if it is the same thing, and leaves the others", () => {
    const choices = new Choices(() => undefined), file = choices.change("file"), first = choices.change("commit");
    expect([first(),file()]).toEqual([true,true]);
    const second = choices.change("commit");
    expect([first(),second(),choices.now("commit")(),file()]).toEqual([false,true,true,true]);
});
it("ends everything with the folder", () => {
    const choices = new Choices(() => undefined), all = [choices.now("folder"),choices.now("session"),choices.change("commit"),choices.now("draft")];
    choices.change("folder");
    expect(all.map(choice => choice())).toEqual([false,false,false,false]);
});
it("tells of a change when the former choice is over already", () => {
    let seen: boolean | undefined;
    const choices: Choices = new Choices(() => { seen = former(); }), former = choices.now("commit");
    choices.change("commit");
    expect(seen).toBe(false);
});
