import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Session, Store } from "../../web/app/store.js";

/** Notices of the system, and the other windows of the browser. */
let notices: {title: string; body: string; open: boolean; onclick?: () => void}[], channels: {onmessage?: (event: {data: unknown}) => void; sent: unknown[]}[];
const page = {title:"CCC",hidden:true,body:{classList:{toggle:vi.fn()}},addEventListener:vi.fn()};
beforeEach(() => {
    vi.resetModules();
    notices = [];
    channels = [];
    class Notice {
        static permission = "granted";
        open = true;
        readonly body: string;
        constructor(readonly title: string, {body}: {body: string}) { this.body = body; notices.push(this); }
        close() { this.open = false; }
    }
    vi.stubGlobal("window",{Notification:Notice,focus:vi.fn()});
    vi.stubGlobal("Notification",Notice);
    vi.stubGlobal("document",page);
    vi.stubGlobal("localStorage",{getItem:() => "on"});
    vi.stubGlobal("navigator",{platform:"",locks:{query:async () => ({held:[]}),request:async () => undefined}});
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
