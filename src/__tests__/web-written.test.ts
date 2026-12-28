import { beforeEach, expect, it, vi } from "vitest";

const open = new Set<string>();
/** A browser with one storage, in which every tab loads the page anew. */
function browser() {
    const data = new Map<string,string>();
    vi.stubGlobal("localStorage",{get length() { return data.size; },key:(i: number) => [...data.keys()][i] ?? null,getItem:(k: string) => data.get(k) ?? null,setItem:(k: string,v: string) => { data.set(k,v); },removeItem:(k: string) => { data.delete(k); }});
    vi.stubGlobal("navigator",{locks:{request:(_name: string, run: () => unknown) => Promise.resolve(run()),query:() => Promise.resolve({held:[...open].map(id => ({name:"ccc-client-" + id}))})}});
    return data;
}
async function tab(id: string) {
    vi.resetModules();
    open.add(id);
    const written = await import("../../web/app/written.js"), {createDrafts} = await import("../../web/app/drafts.js");
    await written.takeLeft(id);
    const moved = vi.fn(), drafts = createDrafts<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => { b.text = a.text + "+" + b.text; return b; },moved,
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}});
    return {drafts,moved,again:() => written.takeLeft(id)};
}
beforeEach(() => { open.clear(); browser(); });

it("gives what a closed tab had not sent to the next one, once", async () => {
    const one = await tab("one");
    one.drafts.of("a").text = "words";
    one.drafts.save();
    // An open tab keeps its own.
    expect((await tab("two")).drafts.known("a")).toBeUndefined();
    open.delete("one");
    expect((await tab("three")).drafts.of("a").text).toBe("words");
    expect((await tab("four")).drafts.known("a")).toBeUndefined();
});
it("keeps what was never looked at, over more than one page", async () => {
    const one = await tab("one");
    one.drafts.set("a",{text:"words"});
    for (const id of ["two","three"]) { open.clear(); await tab(id); }
    open.clear();
    expect((await tab("four")).drafts.of("a").text).toBe("words");
});
it("joins what another tab left with what is written here, and forgets what was sent", async () => {
    const one = await tab("one");
    one.drafts.set("a",{text:"earlier"});
    const two = await tab("two");
    two.drafts.of("a").text = "later";
    two.drafts.save();
    open.delete("one");
    await two.again();
    expect(two.drafts.of("a").text).toBe("earlier+later");
    two.drafts.forget("a");
    open.clear();
    expect((await tab("three")).drafts.known("a")).toBeUndefined();
});
it("does not bring back what the user removed right after it was found again", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    open.clear();
    const two = await tab("two");
    two.drafts.of("a").text = "";
    two.drafts.save();
    open.clear();
    expect((await tab("three")).drafts.known("a")).toBeUndefined();
});
it("does not lose with a panel what the page still has, and asks only if the browser keeps nothing", async () => {
    const {drafts} = await tab("one");
    drafts.set("a",{text:"words"});
    expect(drafts.written()).toBe(false);
    vi.stubGlobal("localStorage",{setItem() { throw new Error("full"); }});
    drafts.set("a",{text:"more"});
    expect(drafts.written()).toBe(true);
});
