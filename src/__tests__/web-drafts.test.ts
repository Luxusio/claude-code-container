import { expect, it, vi } from "vitest";
import { createIntent, createStep } from "../../web/app/change.js";
import { RequestError } from "../../web/app/contract.js";
import { continued, createDrafts, createTexts } from "../../web/app/drafts.js";

it("keeps a draft with its thing, and joins two when both turn out to be one thing", () => {
    const moved = vi.fn(), drafts = createTexts("a",moved);
    drafts.set("a","for a");
    expect([drafts.known("b"),drafts.of("b"),drafts.written()]).toEqual([undefined,"",true]);
    drafts.move("a","c");
    expect([drafts.known("a"),drafts.known("c")]).toEqual([undefined,"for a"]);
    drafts.set("d","for d");
    drafts.move("c","d");
    expect(drafts.known("d")).toBe("for a\n\nfor d");
    drafts.move("nobody","d");
    expect(moved.mock.calls).toEqual([["a","c"],["c","d"]]);
    expect(drafts.written(id => id !== "d")).toBe(false);
    drafts.forget("d");
    expect(drafts.written()).toBe(false);
    drafts.end();
});
it("gives everybody who holds a draft the joined one, whichever of the two they had", () => {
    const drafts = createDrafts<{words: string[]}>({fresh:() => ({words:[]}),written:d => d.words.length > 0,join:(a,b) => ({words:[...a.words,...b.words]})});
    const [first,second,third] = ["a","b","c"].map(id => { drafts.of(id).words.push(id); return drafts.hold(id); });
    drafts.move("a","b");
    drafts.move("b","c");
    first().words.push("late");
    expect([first(),second(),third()].every(d => d === drafts.of("c"))).toBe(true);
    expect(drafts.of("c").words).toEqual(["a","b","c","late"]);
    drafts.end();
});
it("takes the drafts of every open panel along when another session goes on, and of no closed one", () => {
    const here = createTexts("a"), there = createTexts("b"), gone = createTexts("c");
    for (const drafts of [here,there,gone]) drafts.set("old","words");
    gone.end();
    continued("old","new");
    expect([here,there,gone].map(d => d.known("new"))).toEqual(["words","words",undefined]);
    here.end();
    there.end();
});

it("hands over words written via set() after end() to the next and already-open panel (M9)", () => {
    const first = createTexts("commit-m9");
    first.end();
    // Written after the first panel closed (e.g. uncommit completing after closing Git tab).
    first.set("repo-a","first message");
    first.set("repo-a","recovered message");
    const second = createTexts("commit-m9");
    expect(second.known("repo-a")).toBe("recovered message");
    second.end();

    // Also delivered live to a newly opened panel that already called known() before the late set().
    const moved = vi.fn();
    const third = createTexts("commit-m9-live");
    third.end();
    const fourth = createTexts("commit-m9-live",moved);
    expect(fourth.known("repo-b")).toBeUndefined();
    third.set("repo-b","late message");
    expect(moved).toHaveBeenCalledWith("repo-b","repo-b");
    expect(fourth.known("repo-b")).toBe("late message");
    fourth.end();
});

it("does not double or resurrect handed-over drafts when known()/forget()/set() run after end() (R5 M6)", () => {
    // Case 1: user typed next commit message during commit, closed Git tab, commit completes with old message -> next message stays single and available to reopened tab.
    const first = createTexts("commit-r5-m6-a");
    first.set("repo","다음 글");
    first.end();
    expect(first.known("repo")).toBe("다음 글");
    if (first.known("repo") === "dritter") first.forget("repo");
    const second = createTexts("commit-r5-m6-a");
    expect(second.known("repo")).toBe("다음 글");
    second.end();

    // Case 2: user did not type new words, closed Git tab, commit completes with "dritter" -> forget() drops handed-over row so reopened tab is empty.
    const third = createTexts("commit-r5-m6-b");
    third.set("repo","dritter");
    third.end();
    expect(third.known("repo")).toBe("dritter");
    third.forget("repo");
    const fourth = createTexts("commit-r5-m6-b");
    expect(fourth.known("repo")).toBeUndefined();
    fourth.end();

    // Case 3: Messages.sent updates/clears after end() without doubling in an already-open successor panel.
    const msgA = createTexts("msg-r5-m6-c");
    msgA.set("s1","보낸 말");
    msgA.end();
    expect(msgA.known("s1")).toBe("보낸 말");
    msgA.forget("s1");
    const msgB = createTexts("msg-r5-m6-c");
    expect(msgB.known("s1")).toBeUndefined();
    msgB.end();
});

it("forgets a matching draft in a reopened living store of the same kind without touching edited text (R5 L6)", () => {
    const moved = vi.fn();
    const first = createTexts("commit-r5-l6");
    first.set("c1","dritter");
    first.end();

    // Tab reopened before commit finished -> takes "dritter".
    const second = createTexts("commit-r5-l6",moved);
    expect(second.known("c1")).toBe("dritter");
    // Ended first store forgets "dritter" with predicate -> living second store drops it and notifies moved!
    first.forget("c1",t => t === "dritter");
    expect(moved).toHaveBeenCalledWith("c1","c1");
    expect(second.known("c1")).toBeUndefined();
    second.end();

    // Counter-case: user edited second store to "next" before first's commit finished -> second keeps "next"!
    const third = createTexts("commit-r5-l6-keep");
    third.set("c1","dritter");
    third.end();
    const fourth = createTexts("commit-r5-l6-keep");
    expect(fourth.known("c1")).toBe("dritter");
    fourth.set("c1","next");
    third.forget("c1",t => t === "dritter");
    expect(fourth.known("c1")).toBe("next");
    fourth.end();

    // Close -> reopen -> close again -> first store finishes commit: handed-over row left by second store is dropped if unchanged, kept if edited!
    const a1 = createTexts("commit-r5-l6-double-close");
    a1.set("c1","dritter");
    a1.end();
    const a2 = createTexts("commit-r5-l6-double-close");
    expect(a2.known("c1")).toBe("dritter");
    a2.end();
    a1.forget("c1",t => t === "dritter");
    const a3 = createTexts("commit-r5-l6-double-close");
    expect(a3.known("c1")).toBeUndefined();
    a3.end();

    const b1 = createTexts("commit-r5-l6-double-close-edit");
    b1.set("c1","dritter");
    b1.end();
    const b2 = createTexts("commit-r5-l6-double-close-edit");
    expect(b2.known("c1")).toBe("dritter");
    b2.set("c1","edited");
    b2.end();
    b1.forget("c1",t => t === "dritter");
    const b3 = createTexts("commit-r5-l6-double-close-edit");
    expect(b3.known("c1")).toBe("edited");
    b3.end();
});

const lost = () => new RequestError("unconfirmed","",undefined,{kind:"unsure"}), offline = () => new RequestError("offline",""), refused = () => new RequestError("refused","");
/** Asks for each of these in turn, and answers the numbers of the ids that were sent. */
async function ids(asks: [meaning: unknown, end?: () => Error][]) {
    const intent = createIntent(), seen: string[] = [];
    for (const [meaning,end] of asks) await intent.run(meaning,id => { seen.push(id); return end ? Promise.reject(end()) : Promise.resolve(); }).catch(() => undefined);
    return seen.map(id => seen.indexOf(id));
}
it("asks with the same id again only while nobody knows whether it was done", async () => {
    expect(await ids([["a",lost],["a"],["a"]])).toEqual([0,0,2]);
    expect(await ids([["a",refused],["a"]])).toEqual([0,1]);
    expect(await ids([["a",lost],["b"],["a"]])).toEqual([0,1,2]);
    // Nothing arrived. That says nothing about the attempt before.
    expect(await ids([["a",offline],["a"]])).toEqual([0,1]);
    expect(await ids([["a",lost],["a",offline],["a"]])).toEqual([0,0,0]);
});
it("does not take the late end of an earlier wish for the end of the present one", async () => {
    const intent = createIntent(), ends: (() => void)[] = [], sent: string[] = [];
    const press = (meaning: string) => intent.run(meaning,id => { sent.push(id); return new Promise<void>((done,failed) => { ends.push(meaning === "a" ? done : () => { failed(lost()); }); }); }).catch(() => undefined);
    const first = press("a"), second = press("b");
    ends[1]();
    await second;
    ends[0]();
    await first;
    expect(intent.open()).toBe(true);
    void press("b");
    expect(sent[2]).toBe(sent[1]);
});
it("gives up an id of which the server says that nobody will ever know", async () => {
    expect(await ids([["a",() => new RequestError("uncertain","Nobody knows.",undefined,{uncertain:true})],["a"]])).toEqual([0,1]);
});
it("goes on with the step that failed, and repeats the ones before only for something else", async () => {
    const step = createStep<string>(), send = vi.fn(async (id: string) => id);
    await expect(step("a",() => Promise.reject(refused()))).rejects.toThrow();
    const made = await step("a",send);
    expect([await step("a",send),send.mock.calls.length]).toEqual([made,1]);
    expect(await step("b",send)).not.toBe(made);
});
