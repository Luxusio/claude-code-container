import { beforeEach, expect, it, vi } from "vitest";
import type { Rows, Words } from "../../web/app/written-rows.js";

const open = new Set<string>(), tabs: {isSafe(): boolean}[] = [];
/** One browser, in which every tab loads the page anew. The page check web-unsent tries the real storage. */
const disk = new Map<string,Words>();
let refuses = false;
const full = () => refuses ? Promise.reject(new Error("full")) : undefined;
const rows: Rows = {
    all:() => Promise.resolve([...disk.values()]),
    put:(client,all) => full() ?? Promise.resolve(all.forEach(({key,at,text}) => { if (text === undefined) disk.delete(key); else disk.set(key,{key,client,at,text}); })),
    claim:(client,all) => full() ?? Promise.resolve(all.filter(w => disk.get(w.key)?.client === w.client).map(w => { disk.set(w.key,{...w,client}); return w; })),
    close() { /* nothing */ },
};
/** What is written is on the disk a moment later. */
const settled = () => vi.waitFor(() => { expect(tabs.every(t => t.isSafe())).toBe(true); });
async function tab(id: string) {
    vi.resetModules();
    open.add(id);
    const written = await import("../../web/app/written.js"), {createDrafts} = await import("../../web/app/drafts.js"), {createIntent} = await import("../../web/app/change.js");
    tabs.push(written);
    const look = () => written.lookForLeft(id,() => Promise.resolve(rows));
    await look();
    const moved = vi.fn(), more = () => createDrafts<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => { b.text = a.text ? a.text + (b.text && "+" + b.text) : b.text; return b; },moved,
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}}), drafts = more();
    /** The thing is shown, and words of a closed tab come in a moment later. */
    const shows = async (thing: string, of = drafts) => { of.of(thing); await new Promise(done => setTimeout(done,5)); return of.of(thing).text; };
    return {createDrafts,drafts,more,moved,look,shows,wish:() => createIntent(undefined,"talk")};
}
/** All windows are gone at once. */
async function crash() { await settled(); open.clear(); tabs.length = 0; }
beforeEach(() => {
    vi.stubGlobal("navigator",{locks:{query:() => Promise.resolve({held:[...open].map(id => ({name:"ccc-client-" + id}))})}});
    tabs.length = 0;
    open.clear();
    disk.clear();
    refuses = false;
});

it("gives what a closed tab had not sent to the next one that shows the thing, once", async () => {
    const one = await tab("one");
    one.drafts.of("a").text = "words";
    one.drafts.save();
    await settled();
    // An open tab keeps its own.
    expect(await (await tab("two")).shows("a")).toBe("");
    open.delete("one");
    const three = await tab("three");
    expect(await three.shows("a")).toBe("words");
    expect(three.moved).toHaveBeenCalledExactlyOnceWith("a","a");
    expect(await (await tab("four")).shows("a")).toBe("");
});
it("gives the words of a closed tab at the first look to who waits for them", async () => {
    const {drafts} = await tab("a");
    drafts.set("one",{text:"by hand"});
    await crash();
    const later = await tab("b");
    expect(await later.drafts.fetched("one")).toEqual({text:"by hand"});
    expect(await later.drafts.fetched("two")).toBeUndefined();
});
it("leaves the words of a thing for the window that shows it", async () => {
    (await tab("one")).drafts.set("a",{text:"for a"});
    (await tab("two")).drafts.set("b",{text:"for b"});
    await crash();
    const [three,four] = [await tab("three"),await tab("four")];
    expect([await three.shows("a"),await four.shows("b")]).toEqual(["for a","for b"]);
});
it("has the words of a page that was only loaded again at once", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    expect((await tab("one")).drafts.known("a")?.text).toBe("words");
});
it("keeps what was never looked at, over more than one page", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    for (const id of ["two","three"]) { await crash(); await tab(id); }
    await crash();
    expect(await (await tab("four")).shows("a")).toBe("words");
});
it("joins what another tab left with what is written here, and forgets what was sent", async () => {
    (await tab("one")).drafts.set("a",{text:"earlier"});
    const two = await tab("two");
    two.drafts.of("a").text = "later";
    two.drafts.save();
    await settled();
    open.delete("one");
    await two.look();
    expect(await two.shows("a")).toBe("earlier+later");
    two.drafts.forget("a");
    await crash();
    expect(await (await tab("three")).shows("a")).toBe("");
});
it("brings the words along to the session that goes on, also if the panel or the words come later than its new id", async () => {
    (await tab("one")).drafts.set("old",{text:"words"});
    await crash();
    const two = await tab("two"), {continued} = await import("../../web/app/drafts.js");
    two.drafts.end();
    // In whatever order the list has them.
    continued("new","newest"); continued("old","new");
    const later = two.more();
    expect(await two.shows("newest",later)).toBe("words");
    await crash();
    // The browser's storage answers after the list of sessions.
    disk.clear();
    const three = await tab("three"), again = await import("../../web/app/drafts.js");
    again.continued("old","new");
    three.drafts.of("new");
    disk.set("k",{key:"k",client:"gone",at:1,text:JSON.stringify(["talk old",JSON.stringify("late")])});
    await three.look();
    await vi.waitFor(() => { expect(three.moved).toHaveBeenLastCalledWith("new","new"); });
    expect(three.drafts.of("new").text).toBe("late");
});
it("joins what comes in late into the draft that somebody works on already", async () => {
    (await tab("one")).drafts.set("a",{text:"earlier"});
    await crash();
    // The other way round than the drafts of these tests: the one that came in is what stays.
    const {createDrafts} = await tab("two"), drafts = createDrafts<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => Object.assign(a,{text:a.text + b.text}),
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}}), held = drafts.hold("a");
    await vi.waitFor(() => { expect(drafts.of("a").text).toBe("earlier"); });
    held().text += "+later";
    expect(drafts.of("a").text).toBe("earlier+later");
});
it("does not bring back what the user removed right after it was found again", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    const two = await tab("two");
    await two.shows("a");
    two.drafts.of("a").text = "";
    two.drafts.save();
    await crash();
    expect(await (await tab("three")).shows("a")).toBe("");
});
it("asks before the page is left as long as the browser keeps nothing", async () => {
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
it("does not add the same words again while the browser refuses to write", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    const again = await tab("one");
    await again.shows("a");
    refuses = true;
    again.drafts.of("a").text = "words!";
    again.drafts.save();
    for (let i = 0; i < 3; i++) { await again.look(); expect(await again.shows("a")).toBe("words!"); }
});
it("keeps what was found and shown while something else is written", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    const two = await tab("two");
    await two.shows("a");
    two.drafts.set("b",{text:"other"});
    await crash();
    expect(await (await tab("three")).shows("a")).toBe("words");
});
it("leaves alone what another part of the page keeps for the same thing", async () => {
    const one = await tab("one"), other = one.more();
    other.set("a",{text:"words"});
    one.drafts.of("a");
    one.drafts.save();
    await crash();
    expect(await (await tab("two")).shows("a")).toBe("words");
});
it("gives what was left to whoever shows the thing under its later name", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    const two = await tab("two"), other = two.more();
    two.drafts.move("a","b");
    other.move("a","b");
    expect(await two.shows("b",other)).toBe("words");
});
it("has the words on the disk at every moment while their thing gets another name", async () => {
    const one = await tab("one");
    one.drafts.of("a").text = "words"; one.drafts.save(); await settled();
    const put = rows.put, seen: string[] = [];
    rows.put = async (client,all) => { await put(client,all); seen.push([...disk.values()].map(w => w.text).join()); };
    one.drafts.move("a","b"); await settled();
    rows.put = put;
    expect(seen).toEqual([JSON.stringify(["talk b",JSON.stringify("words")])]);
});

it("asks for the same with the same id after the page ended before the answer", async () => {
    const ids: string[] = [], one = await tab("one");
    void one.wish().run("words",id => { ids.push(id); return new Promise(() => { /* the page ends */ }); });
    await vi.waitFor(() => { expect(ids).toHaveLength(1); });
    await crash();
    const wish = (await tab("two")).wish(), send = (id: string) => { ids.push(id); return Promise.resolve(); };
    await wish.run("words",send);
    await wish.run("words",send);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
});
