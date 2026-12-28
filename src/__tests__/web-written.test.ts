import { beforeEach, expect, it, vi } from "vitest";

const open = new Set<string>();
/** One browser, in which every tab loads the page anew. The page check web-unsent tries the real storage. */
const disk = new Map<string,string>();
let refuses = false;
const rows = {
    all:() => Promise.resolve([...disk].map(([client,text]) => ({client,text}))),
    put(client: string, text: string | undefined, gone: readonly string[]) {
        if (refuses) return Promise.reject(new Error("full"));
        for (const id of gone) disk.delete(id);
        if (text === undefined) disk.delete(client); else disk.set(client,text);
        return Promise.resolve();
    },
    close() { /* nothing */ },
};
function browser() {
    disk.clear();
    refuses = false;
    vi.stubGlobal("navigator",{locks:{request:(_name: string, run: () => unknown) => Promise.resolve(run()),query:() => Promise.resolve({held:[...open].map(id => ({name:"ccc-client-" + id}))})}});
}
const tabs: {isSafe(): boolean}[] = [];
/** What is written is on the disk a moment later. */
const settled = () => vi.waitFor(() => { expect(tabs.every(t => t.isSafe())).toBe(true); });
async function tab(id: string) {
    vi.resetModules();
    open.add(id);
    const written = await import("../../web/app/written.js"), {createDrafts} = await import("../../web/app/drafts.js");
    tabs.push(written);
    const start = () => written.takeLeft(id,() => Promise.resolve(rows));
    await start();
    const moved = vi.fn(), more = () => createDrafts<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => { b.text = a.text + "+" + b.text; return b; },moved,
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}}), drafts = more();
    return {drafts,more,moved,again:start};
}
beforeEach(() => { tabs.length = 0; open.clear(); browser(); });

it("gives what a closed tab had not sent to the next one, once", async () => {
    const one = await tab("one");
    one.drafts.of("a").text = "words";
    one.drafts.save();
    // An open tab keeps its own.
    expect((await tab("two")).drafts.known("a")).toBeUndefined();
    await settled();
    open.delete("one");
    expect((await tab("three")).drafts.of("a").text).toBe("words");
    expect((await tab("four")).drafts.known("a")).toBeUndefined();
});
it("keeps what was never looked at, over more than one page", async () => {
    const one = await tab("one");
    one.drafts.set("a",{text:"words"});
    for (const id of ["two","three"]) { open.clear(); await tab(id); }
    await settled();
    open.clear();
    expect((await tab("four")).drafts.of("a").text).toBe("words");
});
it("joins what another tab left with what is written here, and forgets what was sent", async () => {
    const one = await tab("one");
    one.drafts.set("a",{text:"earlier"});
    const two = await tab("two");
    two.drafts.of("a").text = "later";
    two.drafts.save();
    await settled();
    open.delete("one");
    await two.again();
    expect(two.drafts.of("a").text).toBe("earlier+later");
    two.drafts.forget("a");
    await settled();
    open.clear();
    expect((await tab("three")).drafts.known("a")).toBeUndefined();
});
it("does not bring back what the user removed right after it was found again", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await settled();
    open.clear();
    const two = await tab("two");
    two.drafts.of("a").text = "";
    two.drafts.save();
    await settled();
    open.clear();
    expect((await tab("three")).drafts.known("a")).toBeUndefined();
});
it("does not lose with a panel what the page still has, and asks only if the browser keeps nothing", async () => {
    const {drafts} = await tab("one");
    drafts.set("a",{text:"words"});
    // Until it is on the disk, too.
    expect(drafts.written()).toBe(true);
    await settled();
    expect(drafts.written()).toBe(false);
    refuses = true;
    drafts.set("a",{text:"more"});
    await vi.waitFor(() => { expect(drafts.written()).toBe(true); });
});
it("keeps what was found and shown while something else is written", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await settled();
    open.clear();
    const two = await tab("two");
    two.drafts.of("a");
    two.drafts.set("b",{text:"other"});
    await settled();
    open.clear();
    expect((await tab("three")).drafts.of("a").text).toBe("words");
});
it("leaves alone what another part of the page keeps for the same thing", async () => {
    const one = await tab("one"), other = one.more();
    other.set("a",{text:"words"});
    one.drafts.of("a");
    one.drafts.save();
    await settled();
    open.clear();
    expect((await tab("two")).drafts.of("a").text).toBe("words");
});
it("gives what was left to whoever shows the thing under its later name", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await settled();
    open.clear();
    const two = await tab("two"), other = two.more();
    two.drafts.move("a","b");
    other.move("a","b");
    expect(other.of("b").text).toBe("words");
});
