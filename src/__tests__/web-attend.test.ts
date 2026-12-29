import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session, Store } from "../../web/app/store.js";

const setTitle = vi.fn(), watcher = {noticeSwitch:() => "switch",createAttention:vi.fn(() => setTitle)};
vi.mock("../../web/app/attention.js",() => watcher);

const page = {title:"CCC"};
beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("window",{});
    vi.stubGlobal("document",page);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A page with one project whose sessions and connection the test decides. */
async function open() {
    const listeners = new Set<() => void>(), sessions: Partial<Session>[] = [], place = {append:vi.fn()}, failed = vi.fn();
    const reachable = vi.fn(async () => { /* the server is there */ });
    // The page of this module graph, which every test loads anew.
    const {setPage:set} = await import("../../web/app/page.js") as {setPage: typeof setPage};
    set({connection:{reachable}} as never);
    const store = {projects:() => [{id:"p",archived:false}],sessions:() => sessions,
        on(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }};
    const {attend} = await import("../../web/app/attend.js");
    const title = attend({failed} as unknown as App,store as unknown as Store,place as unknown as Element);
    return {title,place,failed,reachable,listeners,
        lists(session: Partial<Session>) { sessions.push(session); for (const listener of [...listeners]) listener(); },
        changes() { for (const listener of [...listeners]) listener(); }};
}
const agent = {refs:{runtime:"claude"}}, shell = {refs:{runtime:"shell"}};

it("watches with the first agent and not before, and hands over the title", async () => {
    const {title,place,reachable,listeners,lists} = await open();
    title("CCC · 알림");
    expect(page.title).toBe("CCC · 알림");
    lists(shell);
    expect(reachable).not.toHaveBeenCalled();
    lists(agent);
    await vi.waitFor(() => expect(setTitle).toHaveBeenCalledWith("CCC · 알림"));
    expect(place.append).toHaveBeenCalledWith("switch");
    title("CCC · x");
    expect(setTitle).toHaveBeenLastCalledWith("CCC · x");
    expect(watcher.createAttention).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
});

it("tries again with the next change if the server was away, without a message", async () => {
    const {reachable,failed,lists,changes} = await open();
    reachable.mockRejectedValueOnce(new RequestError("offline","x"));
    lists(agent);
    await new Promise(done => setTimeout(done));
    expect(watcher.createAttention).not.toHaveBeenCalled();
    changes();
    await vi.waitFor(() => expect(watcher.createAttention).toHaveBeenCalledTimes(1));
    // Modules were loaded anew, so the class of this file is another one. Only its code counts for the user.
    expect(failed.mock.calls.filter(([error]) => error.code !== "offline")).toEqual([]);
});

it("starts at once for a user who wants notices", async () => {
    vi.stubGlobal("window",{Notification:true});
    vi.stubGlobal("Notification",{permission:"granted"});
    vi.stubGlobal("localStorage",{getItem:() => "on"});
    await open();
    await vi.waitFor(() => expect(watcher.createAttention).toHaveBeenCalledTimes(1));
});

it("does not throw at startup when localStorage is blocked", async () => {
    vi.stubGlobal("window",{Notification:true});
    vi.stubGlobal("Notification",{permission:"granted"});
    vi.stubGlobal("localStorage",{getItem:() => { throw new DOMException("blocked","SecurityError"); }});
    const {noticesOn} = await import("../../web/app/attend.js");
    expect(noticesOn()).toBe(false);
    await expect(open()).resolves.toBeDefined();
    expect(watcher.createAttention).not.toHaveBeenCalled();
});
