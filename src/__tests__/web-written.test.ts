import { beforeEach, expect, it, vi } from "vitest";
import type { Rows, Words } from "../../web/app/written-rows.js";
import type { StandInElement } from "./helpers/page-elements.js";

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

it("keeps single handed-over draft on disk and drops forgotten one across reload after end() (R5 M6)", async () => {
    // 1) Next message typed before tab closed survives reload once (never doubled).
    const one = await tab("one");
    one.drafts.set("a",{text:"다음 글"});
    one.drafts.end();
    expect(one.drafts.known("a")?.text).toBe("다음 글");
    await crash();
    const two = await tab("two");
    expect(await two.shows("a")).toBe("다음 글");
    two.drafts.end();
    await crash();

    // 2) Committed message forgotten after end() is removed from disk too (never comes back doubled).
    const three = await tab("three");
    three.drafts.set("b",{text:"dritter"});
    three.drafts.end();
    if (three.drafts.known("b")?.text === "dritter") three.drafts.forget("b");
    await crash();
    expect(await (await tab("four")).shows("b")).toBe("");
});

it("persists in-place draft mutations saved after end() across reload without disturbing untouched entries (R5 M7)", async () => {
    const one = await tab("one");
    const makeNotes = (create: typeof one.createDrafts) => create<{notes: Record<string,string[]>}>({
        fresh:() => ({notes:{}}),
        written:d => Object.keys(d.notes).length > 0,
        join:(a,b) => ({notes:{...a.notes,...b.notes}}),
        kept:{name:"review",out:d => Object.keys(d.notes).length ? d.notes : undefined,in:v => ({notes:v as Record<string,string[]>})},
    });
    const review = makeNotes(one.createDrafts);
    review.of("repo").notes["f1"] = ["고쳐 주세요"];
    review.of("repo").notes["f2"] = ["남겨 둘 메모"];
    review.save();
    await settled();
    review.end();

    // In-place mutation + save() after end() (like Review.setNotes when messageSend finishes after Git tab closed).
    const held = review.known("repo")!;
    delete held.notes["f1"];
    review.save();
    await crash();

    const two = await tab("two");
    const reopened = makeNotes(two.createDrafts);
    const loaded = await reopened.fetched("repo");
    expect(loaded?.notes).toEqual({f2:["남겨 둘 메모"]});

    // Deleting the last remaining note in-place + save() after end() clears disk completely.
    reopened.end();
    delete reopened.known("repo")!.notes["f2"];
    reopened.save();
    await crash();

    const three = await tab("three");
    expect(await makeNotes(three.createDrafts).fetched("repo")).toBeUndefined();
});

it("forgets committed draft in reopened store and stays empty after reload (R5 L6)", async () => {
    const one = await tab("one");
    const first = one.createDrafts<string>({fresh:() => "",written:t => !!t.trim(),join:(a,b) => a + b,
        kept:{name:"commit",out:t => t.trim() ? t : undefined,in:v => String(v)}});
    first.set("c1","dritter");
    await settled();
    first.end();

    const moved = vi.fn();
    const second = one.createDrafts<string>({fresh:() => "",written:t => !!t.trim(),join:(a,b) => a + b,moved,
        kept:{name:"commit",out:t => t.trim() ? t : undefined,in:v => String(v)}});
    expect(second.known("c1")).toBe("dritter");
    first.forget("c1",t => t === "dritter");
    expect(moved).toHaveBeenCalledWith("c1","c1");
    expect(second.known("c1")).toBeUndefined();
    await crash();

    const two = await tab("two");
    const reopened = two.createDrafts<string>({fresh:() => "",written:t => !!t.trim(),join:(a,b) => a + b,
        kept:{name:"commit",out:t => t.trim() ? t : undefined,in:v => String(v)}});
    expect(await reopened.fetched("c1")).toBeUndefined();
});

it("serializes concurrent lookForLeft calls without duplicating reloaded drafts or re-opening rows", async () => {
    (await tab("one")).drafts.set("a",{text:"words"});
    await crash();
    vi.resetModules();
    open.add("one");
    const written = await import("../../web/app/written.js"), {createDrafts} = await import("../../web/app/drafts.js");
    tabs.push(written);
    let releaseOpen!: (r: Rows) => void;
    const openRows = vi.fn(() => new Promise<Rows>(done => { releaseOpen = done; }));
    const first = written.lookForLeft("one",openRows);
    const second = written.lookForLeft("one",openRows);
    releaseOpen(rows);
    await Promise.all([first,second]);
    expect(openRows).toHaveBeenCalledTimes(1);
    const drafts = createDrafts<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => { b.text = a.text ? a.text + "+" + b.text : b.text; return b; },
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}});
    expect(drafts.known("a")?.text).toBe("words");

    // Flushing a new draft before a slow initial lookForLeft finishes must not duplicate it in left.
    vi.resetModules();
    const written2 = await import("../../web/app/written.js"), {createDrafts:createDrafts2} = await import("../../web/app/drafts.js");
    tabs.push(written2);
    const drafts2 = createDrafts2<{text: string}>({fresh:() => ({text:""}),written:d => !!d.text,join:(a,b) => { b.text = a.text ? a.text + "+" + b.text : b.text; return b; },
        kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})}});
    let releaseAll!: (v: Words[]) => void;
    const slowRows: Rows = {...rows,all:() => new Promise<Words[]>(done => { releaseAll = done; })};
    const looking = written2.lookForLeft("one",() => Promise.resolve(slowRows));
    await vi.waitFor(() => expect(releaseAll).toBeDefined());
    drafts2.set("b",{text:"fresh"});
    await settled();
    releaseAll([...disk.values()]);
    await looking;
    expect(drafts2.of("b").text).toBe("fresh");
});

it("createRooms().move persists renamed talk-of mapping across reload (Pass 7 talk #2)", async () => {
    const {standInPage,StandInElement:StandInEl} = await import("./helpers/page-elements.js");
    standInPage();
    vi.stubGlobal("HTMLElement",StandInEl);
    vi.stubGlobal("HTMLInputElement",StandInEl);
    vi.stubGlobal("HTMLTextAreaElement",StandInEl);
    vi.stubGlobal("Node",StandInEl);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = baseCreate(tag) as unknown as StandInElement & {value?: string; scrollHeight?: number};
        el.value = "";
        el.scrollHeight = 20;
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
    try {
        await tab("one");
        const {createTalk} = await import("../../web/talk/view.js");
        const app = {request:vi.fn(() => new Promise(() => undefined)),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn()} as never;
        const view1 = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        const s1 = {id:"s1",project:"p",title:"새 스레드",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local"}} as never;
        view1.show(s1,false,false,{key:"thread s1",project:"p",placeholder:"",empty:"",say:async () => "s1"});
        const box1 = (view1.root as unknown as StandInElement).all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        box1.value = "이동 후 남을 글";
        box1.oninput?.({target:box1} as unknown as Event);
        await settled();
        // Move thread key without any subsequent typing -> must persist talk-of mapping immediately!
        view1.move("thread s1","thread conv-1");
        view1.dispose();
        await crash();
        const talkOfEntry = [...disk.values()].map(w => JSON.parse(w.text) as [string,string]).find(([name]) => name === "talk-of s1");
        expect(talkOfEntry).toBeDefined();
        expect(JSON.parse(talkOfEntry![1])).toMatchObject({key:"thread conv-1"});

        // Fresh tab reloads session s1 directly -> recovers draft via persisted talk-of -> "thread conv-1"!
        await tab("two");
        const {createTalk:createTalk2} = await import("../../web/talk/view.js");
        const view2 = createTalk2(app,{terminal:vi.fn(),changed:vi.fn()});
        view2.show(s1,false,false);
        const box2 = (view2.root as unknown as StandInElement).all.find(e => e.tag === "textarea")! as StandInElement & {value: string};
        await vi.waitFor(() => expect(box2.value).toBe("이동 후 남을 글"));
        view2.dispose();
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it("drops stale closed-tab talk-of when talk key has newer since and resyncs here on live shows() detach (Pass 8 talk #3)", async () => {
    const {standInPage,StandInElement:StandInEl} = await import("./helpers/page-elements.js");
    standInPage();
    vi.stubGlobal("HTMLElement",StandInEl);
    vi.stubGlobal("HTMLInputElement",StandInEl);
    vi.stubGlobal("HTMLTextAreaElement",StandInEl);
    vi.stubGlobal("Node",StandInEl);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = baseCreate(tag) as unknown as StandInElement & {value?: string; scrollHeight?: number};
        el.value = "";
        el.scrollHeight = 20;
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
    try {
        // Seed closed tab rows: stale talk-of s1 (since: 100 -> "main P1"), newer talk main P1 (since: 200), and own talk s1 draft!
        disk.set("k1",{key:"k1",client:"gone",at:1,text:JSON.stringify(["talk-of s1",JSON.stringify({key:"main P1",since:100})])});
        disk.set("k2",{key:"k2",client:"gone",at:2,text:JSON.stringify(["talk main P1",JSON.stringify({draft:"P1 최신 초안",since:200})])});
        disk.set("k3",{key:"k3",client:"gone",at:3,text:JSON.stringify(["talk s1",JSON.stringify({draft:"S1 원래 초안"})])});
        await tab("fresh");
        const {createTalk} = await import("../../web/talk/view.js");
        const app = {request:vi.fn(() => new Promise(() => undefined)),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn()} as never;
        const s1 = {id:"s1",project:"p",title:"이전 세션",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local"}} as never;
        const s2 = {id:"s2",project:"p",title:"새 세션",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local"}} as never;

        const viewS1 = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        viewS1.show(s1,true,false);
        const boxS1 = (viewS1.root as unknown as StandInElement).all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        await vi.waitFor(() => expect(boxS1.value).toBe("S1 원래 초안"));
        await new Promise(r => setTimeout(r,40));
        // Stale talk-of s1 must NOT have merged S1 into "main P1" or shown "P1 최신 초안" in viewS1!
        expect(boxS1.value).toBe("S1 원래 초안");

        // Live shows() detach: viewA attaches s1 to "main P1" (joining S1 + P1 drafts), so viewB (showing s1 directly) sees "main P1".
        const viewA = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        viewA.show(s1,true,false,{key:"main P1",project:"p",placeholder:"",empty:"",say:async () => "s1"});
        const viewB = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        viewB.show(s1,true,false);
        const boxB = (viewB.root as unknown as StandInElement).all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        expect(boxB.value).toBe("S1 원래 초안\n\nP1 최신 초안");
        // Now viewA attaches s2 to "main P1" -> viewB (showing s1 directly) must detach back to s1's own room (empty) instead of staying stuck on "main P1"!
        viewA.show(s2,true,false,{key:"main P1",project:"p",placeholder:"",empty:"",say:async () => "s2"});
        await vi.waitFor(() => expect(boxB.value).toBe(""));
        viewS1.dispose();
        viewA.dispose();
        viewB.dispose();
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it("explicit shows() while closed-tab talk-of check is in-flight bumps since so later talk claim cannot evict it", async () => {
    const {standInPage,StandInElement:StandInEl} = await import("./helpers/page-elements.js");
    standInPage();
    vi.stubGlobal("HTMLElement",StandInEl);
    vi.stubGlobal("HTMLInputElement",StandInEl);
    vi.stubGlobal("HTMLTextAreaElement",StandInEl);
    vi.stubGlobal("Node",StandInEl);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = baseCreate(tag) as unknown as StandInElement & {value?: string; scrollHeight?: number};
        el.value = "";
        el.scrollHeight = 20;
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
    try {
        // Closed tab left talk-of s1 (since: 100 -> "main P1") and newer talk main P1 (since: 200).
        disk.set("k1",{key:"k1",client:"gone",at:1,text:JSON.stringify(["talk-of s1",JSON.stringify({key:"main P1",since:100})])});
        disk.set("k2",{key:"k2",client:"gone",at:2,text:JSON.stringify(["talk main P1",JSON.stringify({draft:"P1 초안",since:200})])});
        await tab("fresh-race");
        const {createTalk} = await import("../../web/talk/view.js");
        const app = {request:vi.fn(() => new Promise(() => undefined)),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn()} as never;
        const s1 = {id:"s1",project:"p",title:"세션",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local"}} as never;

        // Open viewA directly on s1 (starts claiming talk-of s1, putting s1 in `checking` while store.fetched("main P1") is pending).
        // Immediately attach s1 to "main P1" explicitly via shows() while the check is still in flight!
        const viewA = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        viewA.show(s1,true,false);
        const viewB = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        // Wait just one tick so talk-of s1 has entered `checking`, while talk main P1 has not yet finished claiming, then call shows():
        await Promise.resolve();
        viewB.show(s1,true,false,{key:"main P1",project:"p",placeholder:"",empty:"",say:async () => "s1"});
        // Wait for all IndexedDB claims (including talk main P1 with since: 200) to settle!
        await settled();
        await new Promise(r => setTimeout(r,40));
        // Because shows() bumped since above 200, viewA (showing s1 directly) must stay attached to "main P1" and show "P1 초안"!
        const boxA = (viewA.root as unknown as StandInElement).all.find(e => e.tag === "textarea")! as StandInElement & {value: string};
        expect(boxA.value).toBe("P1 초안");
        viewA.dispose();
        viewB.dispose();
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
