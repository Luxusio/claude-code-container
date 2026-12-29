import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Session, Store } from "../../web/app/store.js";

/** Notices of the system, and the other windows of the browser. */
let notices: {title: string; body: string; open: boolean; onclick?: () => void}[], channels: {onmessage?: (event: {data: unknown}) => void; sent: unknown[]}[];
let grantAttentionLock = true;
const page = {title:"CCC",hidden:true,visibilityState:"hidden" as string | undefined,hasFocus:() => true,body:{classList:{toggle:vi.fn()}},addEventListener:vi.fn()};
const windowListeners = new Map<string,Set<() => void>>();
beforeEach(() => {
    vi.resetModules();
    notices = [];
    channels = [];
    grantAttentionLock = true;
    page.hidden = true;
    page.visibilityState = "hidden";
    page.hasFocus = () => true;
    windowListeners.clear();
    class Notice {
        static permission = "granted";
        open = true;
        readonly body: string;
        constructor(readonly title: string, {body}: {body: string}) { this.body = body; notices.push(this); }
        close() { this.open = false; }
    }
    vi.stubGlobal("window",{Notification:Notice,focus:vi.fn(),addEventListener:(type: string, fn: () => void) => { windowListeners.set(type,(windowListeners.get(type) ?? new Set()).add(fn)); }});
    vi.stubGlobal("Notification",Notice);
    vi.stubGlobal("document",page);
    vi.stubGlobal("localStorage",{getItem:() => "on"});
    vi.stubGlobal("navigator",{platform:"",locks:{query:async () => ({held:[]}),
        request:async (name: string, options: {signal?: AbortSignal} | (() => unknown), maybe?: () => unknown) => {
            const fn = typeof options === "function" ? options : maybe;
            const signal = typeof options === "function" ? undefined : options?.signal;
            if (name === "ccc-attention" && !grantAttentionLock) return new Promise<void>(() => undefined);
            if (name === "ccc-attention" && fn) {
                const hold = new Promise<void>(done => { signal?.addEventListener("abort",() => done()); });
                void Promise.resolve(fn()).catch(() => undefined);
                return hold;
            }
            return undefined;
        }}});
    vi.stubGlobal("BroadcastChannel",class { sent: unknown[] = []; constructor() { channels.push(this); } postMessage(data: unknown) { this.sent.push(data); } });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A window that nobody sees, with sessions that the test changes. */
async function hidden(loose = false) {
    const listeners: (() => void)[] = [], all = new Map<string,Partial<Session>>(), show = vi.fn();
    const store = {projects:() => [{id:"p",name:"shop",archived:false}],project:() => ({name:"shop",...(loose ? {loose} : {})}),sessions:() => [...all.values()],session:(_p: string, id: string) => all.get(id),
        view:() => ({page:"home"}),show,on(listener: () => void) { listeners.push(listener); return () => undefined; }};
    const {createAttention} = await import("../../web/app/attention.js");
    createAttention({} as App,store as unknown as Store);
    return {show,all,is(id: string, state: string, more: Partial<Session> = {}) {
        all.set(id,{id,project:"p",title:id,source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state,since:Date.now()},...more} as Partial<Session>);
        for (const listener of listeners) listener();
    }};
}
const open = () => notices.filter(n => n.open).map(n => n.title);

it("takes a notice back once the session no longer waits, wherever the user answered, and leaves the others", async () => {
    const {is,show} = await hidden();
    for (const id of ["a","b"]) is(id,"working");
    for (const id of ["a","b"]) is(id,"waiting");
    await vi.waitFor(() => expect(open()).toEqual(["a","b"]));
    is("a","working");
    expect(open()).toEqual(["b"]);
    // It asks the next thing before this window heard that it went on.
    is("b","waiting");
    expect(open()).toEqual(["b"]);
    notices[1].onclick!();
    expect(show).toHaveBeenCalledWith({project:"p",session:"b"});
});

it("names the project in a notice, but not the folder of a session without one", async () => {
    for (const loose of [false,true]) {
        notices = [];
        const {is} = await hidden(loose);
        is("a","working");
        is("a","waiting");
        await vi.waitFor(() => expect(open()).toEqual(["a"]));
        expect(notices[0].body.startsWith("shop · ")).toBe(!loose);
        expect(notices[0].body).not.toBe("");
    }
});

it("takes the notice of a session back that ended while it asked", async () => {
    const {is} = await hidden();
    is("a","working");
    is("a","waiting");
    await vi.waitFor(() => expect(open()).toEqual(["a"]));
    is("a","waiting",{state:"exited"});
    expect(open()).toEqual([]);
});

it("hears from the window that listens for all which notices are over", async () => {
    const {is} = await hidden();
    is("a","working");
    is("a","ready");
    await vi.waitFor(() => expect(open()).toEqual(["a"]));
    const [channel] = channels;
    channel.onmessage!({data:[{id:"a",state:"ready"}]});
    expect(open()).toEqual(["a"]);
    channel.onmessage!({data:[]});
    expect(open()).toEqual([]);
});

it("sends sessionSeen for extraShown sessions only when focused, reacts to focus and notifyShown, and guards told retry race", async () => {
    vi.useFakeTimers();
    try {
        page.hidden = false;
        page.visibilityState = "visible";
        let focused = false;
        page.hasFocus = () => focused;
        const listeners: (() => void)[] = [], all = new Map<string,Partial<Session>>();
        const seenCalls: {project: string; session: string}[] = [];
        let failFirst = false;
        const app = {request:vi.fn(async (_action: string, params: {project: string; session: string}) => {
            seenCalls.push(params);
            if (failFirst) { failFirst = false; throw new Error("lost"); }
            return {};
        })} as unknown as App;
        const store = {projects:() => [{id:"p",name:"shop",archived:false}],project:() => ({name:"shop"}),sessions:() => [...all.values()],
            session:(_p: string, id: string) => all.get(id),view:() => ({project:"p"}),show:vi.fn(),
            on(listener: () => void) { listeners.push(listener); return () => undefined; }};
        const attend = await import("../../web/app/attend.js");
        const {createAttention} = await import("../../web/app/attention.js");
        let extra: {project: string; session: string}[] = [{project:"p",session:"m1"},{project:"p",session:"t1"}];
        const off = attend.registerShown(() => extra);
        all.set("m1",{id:"m1",project:"p",title:"m1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:100}});
        all.set("t1",{id:"t1",project:"p",title:"t1",source:"ccc",state:"running",refs:{runtime:"codex"},activity:{state:"failed",since:150}});
        createAttention(app,store as unknown as Store);
        expect(seenCalls).toEqual([]);
        // Window gains focus -> sends sessionSeen for both extraShown sessions.
        focused = true;
        for (const fn of windowListeners.get("focus") ?? []) fn();
        expect(seenCalls).toEqual([{project:"p",session:"m1"},{project:"p",session:"t1"}]);
        // Retry race: since 200 fails, then since 300 succeeds before retry timer fires -> timer must NOT re-send for 300.
        seenCalls.length = 0;
        failFirst = true;
        all.set("m1",{id:"m1",project:"p",title:"m1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:200}});
        attend.notifyShown();
        await Promise.resolve();
        await Promise.resolve();
        all.set("m1",{id:"m1",project:"p",title:"m1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:300}});
        for (const l of listeners) l();
        await vi.advanceTimersByTimeAsync(3500);
        expect(seenCalls).toEqual([{project:"p",session:"m1"},{project:"p",session:"m1"}]);
        off();
    } finally { vi.useRealTimers(); }
});

it("does not raise notifications before the ccc-attention Web Lock is granted, then raises once the lock is granted even if store.load() sees no further diff (R2 L11)", async () => {
    let grant!: () => void;
    let lockFn: (() => unknown) | undefined;
    vi.stubGlobal("navigator",{platform:"",locks:{query:async () => ({held:[]}),
        request:async (name: string, options: {signal?: AbortSignal} | (() => unknown), maybe?: () => unknown) => {
            const fn = typeof options === "function" ? options : maybe;
            const signal = typeof options === "function" ? undefined : options?.signal;
            if (name === "ccc-attention" && fn) {
                lockFn = fn;
                await new Promise<void>(r => { grant = r; });
                const hold = new Promise<void>(done => { signal?.addEventListener("abort",() => done()); });
                void Promise.resolve(fn()).catch(() => undefined);
                return hold;
            }
            return undefined;
        }}});
    const listeners: (() => void)[] = [], all = new Map<string,Partial<Session>>();
    const store = {projects:() => [{id:"p",name:"shop",archived:false}],project:() => ({name:"shop"}),sessions:() => [...all.values()],
        session:(_p: string, id: string) => all.get(id),view:() => ({page:"home"}),show:vi.fn(),
        // store.load() returns without firing store.on (list already matches!)
        load:vi.fn(async () => undefined),loadSessions:vi.fn(async () => undefined),
        on(listener: () => void) { listeners.push(listener); return () => undefined; }};
    let eventCalls = 0;
    const {setPage} = await import("../../web/app/page.js");
    setPage({connection:{request:vi.fn(async (_action: string) => {
        if (++eventCalls === 1) return {sequence:1,gap:false,events:[]};
        return new Promise(() => undefined);
    })}} as never);
    const {createAttention} = await import("../../web/app/attention.js");
    createAttention({} as App,store as unknown as Store);
    const set = (id: string, state: string) => {
        all.set(id,{id,project:"p",title:id,source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state,since:12345}} as Partial<Session>);
        for (const l of listeners) l();
    };
    set("a","working");
    set("a","waiting");
    await Promise.resolve();
    await Promise.resolve();
    expect(open()).toEqual([]);
    expect(channels[0].sent).toEqual([]);
    // Now grant the ccc-attention lock -> listen() runs load() + compare() -> notification MUST be raised!
    expect(lockFn).toBeDefined();
    grant();
    await vi.waitFor(() => expect(open()).toEqual(["a"]));
});

it("keeps noticeSwitch working in memory without failing when localStorage is blocked", async () => {
    const {inPage,standInPage} = await import("./helpers/page-elements.js");
    standInPage();
    class GrantedNotice {
        static permission = "granted";
        static requestPermission = vi.fn(async () => "granted");
    }
    vi.stubGlobal("window",{Notification:GrantedNotice,focus:vi.fn(),addEventListener:vi.fn()});
    vi.stubGlobal("Notification",GrantedNotice);
    vi.stubGlobal("localStorage",{
        getItem:() => { throw new DOMException("blocked","SecurityError"); },
        setItem:() => { throw new DOMException("blocked","SecurityError"); },
    });
    const say = vi.fn(), failed = vi.fn();
    const store = {projects:() => [{id:"p",name:"shop",archived:false}],sessions:() => [{id:"a",project:"p",state:"running",refs:{runtime:"claude"},activity:{state:"idle",since:1}}],
        on:() => () => undefined} as unknown as Store;
    const {noticeSwitch} = await import("../../web/app/attention.js");
    const {noticesOn} = await import("../../web/app/attend.js");
    const btn = noticeSwitch({say,failed} as unknown as App,store);
    expect(noticesOn()).toBe(false);
    expect(inPage(btn).getAttribute("aria-pressed")).toBe("false");
    inPage(btn).press();
    await vi.waitFor(() => expect(inPage(btn).getAttribute("aria-pressed")).toBe("true"));
    expect(noticesOn()).toBe(true);
    expect(failed).not.toHaveBeenCalled();
    expect(say).toHaveBeenCalledWith(expect.stringContaining("이 창을 닫을 때까지만 유지됩니다"));
    inPage(btn).press();
    await vi.waitFor(() => expect(inPage(btn).getAttribute("aria-pressed")).toBe("false"));
    expect(noticesOn()).toBe(false);
    expect(failed).not.toHaveBeenCalled();
});

it("hidden attention leader reloads projects on project.* events so archived projects clear waiting counts (Step 4 P2B-2)", async () => {
    let archived = false;
    let releaseSecond!: (v: unknown) => void;
    let eventCalls = 0;
    const listeners: (() => void)[] = [];
    const sess = {id:"a",project:"p",title:"a",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"waiting",since:10}};
    const load = vi.fn(async () => { for (const l of listeners) l(); });
    const store = {
        projects:() => [{id:"p",name:"shop",archived}],
        project:() => ({name:"shop",archived}),
        sessions:() => [sess],
        session:(_p: string, id: string) => id === "a" ? sess : undefined,
        view:() => ({page:"home"}),
        show:vi.fn(),
        load,
        loadSessions:vi.fn(async () => undefined),
        on(listener: () => void) { listeners.push(listener); return () => undefined; },
    };
    const {setPage} = await import("../../web/app/page.js");
    setPage({connection:{request:vi.fn((_action: string) => {
        if (++eventCalls === 1) return Promise.resolve({sequence:1,gap:false,events:[]});
        if (eventCalls === 2) return new Promise(ok => { releaseSecond = ok; });
        return new Promise(() => undefined);
    })}} as never);
    const {createAttention} = await import("../../web/app/attention.js");
    createAttention({} as App,store as unknown as Store);
    await vi.waitFor(() => expect(releaseSecond).toBeTypeOf("function"));
    expect(channels[0].sent).toContain(1);
    const loadsBefore = load.mock.calls.length;
    archived = true;
    releaseSecond({sequence:2,gap:false,events:[{type:"project.archived",project:"p"}]});
    await vi.waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(loadsBefore));
    await vi.waitFor(() => expect(channels[0].sent.at(-1)).toEqual([]));
    expect(channels[0].sent.at(-2)).toBe(0);
});

it("hidden attention leader with notices off clears waiting count and broadcasts 0/[] when archiving the last waiting project drops leadership (Step 4 P2B-2)", async () => {
    document.title = "CCC";
    vi.stubGlobal("localStorage",{getItem:() => "off",setItem:vi.fn(),removeItem:vi.fn()});
    let archived = false;
    let releaseSecond!: (v: unknown) => void;
    let eventCalls = 0;
    const listeners: (() => void)[] = [];
    const sess = {id:"a",project:"p",title:"a",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"waiting",since:10}};
    const load = vi.fn(async () => { for (const l of listeners) l(); });
    const store = {
        projects:() => [{id:"p",name:"shop",archived}],
        project:() => ({name:"shop",archived}),
        sessions:() => [sess],
        session:(_p: string, id: string) => id === "a" ? sess : undefined,
        view:() => ({page:"home"}),
        show:vi.fn(),
        load,
        loadSessions:vi.fn(async () => undefined),
        on(listener: () => void) { listeners.push(listener); return () => undefined; },
    };
    const {setPage} = await import("../../web/app/page.js");
    setPage({connection:{request:vi.fn((_action: string) => {
        if (++eventCalls === 1) return Promise.resolve({sequence:1,gap:false,events:[]});
        if (eventCalls === 2) return new Promise(ok => { releaseSecond = ok; });
        return new Promise(() => undefined);
    })}} as never);
    const {createAttention} = await import("../../web/app/attention.js");
    createAttention({} as App,store as unknown as Store);
    await vi.waitFor(() => expect(releaseSecond).toBeTypeOf("function"));
    expect(channels[0].sent).toContain(1);
    expect(document.title).toContain("(1)");
    archived = true;
    releaseSecond({sequence:2,gap:false,events:[{type:"project.archived",project:"p"}]});
    await vi.waitFor(() => expect(channels[0].sent.at(-1)).toEqual([]));
    expect(channels[0].sent.at(-2)).toBe(0);
    expect(document.title).not.toContain("(1)");
});
