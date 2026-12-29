import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type Project, type Session } from "../../web/app/store.js";
import { keepScope, scopeKept, stateWithScope } from "../../web/app/last.js";

describe("web/app/store & last", () => {
    let historyState: unknown = null;
    let pushed: unknown[] = [];
    let replaced: unknown[] = [];

    beforeEach(() => {
        historyState = null;
        pushed = [];
        replaced = [];
        vi.stubGlobal("location",{hash:"#v/tasks"});
        vi.stubGlobal("history",{
            get state() { return historyState; },
            pushState(state: unknown) { historyState = state; pushed.push(state); },
            replaceState(state: unknown) { historyState = state; replaced.push(state); },
        });
        vi.stubGlobal("window",{
            addEventListener:() => undefined,
            setTimeout:() => 1,
        });
        vi.stubGlobal("document",{hidden:false});
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:() => undefined});
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it("keepScope stores normalized page scope in history.state, reads legacy task, and store.show attaches state before listeners run (M16 & L23)", () => {
        keepScope({project:"p1",checkout:"c1"},true);
        expect(pushed).toEqual([{scope:{project:"p1",checkout:"c1"}}]);
        expect(scopeKept()).toEqual({project:"p1",checkout:"c1"});
        // Key order does not trigger a duplicate push.
        keepScope({checkout:"c1",project:"p1"},true);
        expect(pushed).toHaveLength(1);
        keepScope({},true);
        expect(pushed).toEqual([{scope:{project:"p1",checkout:"c1"}},null]);
        expect(scopeKept()).toBeUndefined();
        // Legacy {task} state is still read cleanly.
        historyState = {task:"legacy-1"};
        expect(scopeKept()).toEqual({task:"legacy-1"});
        // store.show passes state atomically before store.on fires.
        const connection = {online:() => true,request:vi.fn()};
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        const seenDuringListener: unknown[] = [];
        store.on(() => { seenDuringListener.push(scopeKept()); });
        store.show({page:"environments"},false,stateWithScope({project:"p2"}));
        expect(seenDuringListener).toEqual([{project:"p2"}]);
        store.show({page:"tasks"},true,stateWithScope({}));
        expect(replaced.at(-1)).toBeNull();
    });

    it("store.put preserves existing checkout origin/branch and survives stale loadProjects", async () => {
        const enriched: Project = {id:"p1",name:"Shop",archived:false,checkouts:[{id:"c1",path:"/w/shop--pay",state:"ready",origin:"/w/shop",branch:"pay"}]};
        let resolveList!: (v: {projects: Project[]}) => void;
        let call = 0;
        const connection = {
            online:() => true,
            request:vi.fn((action: string) => {
                if (action === "projectList") {
                    call++;
                    if (call === 1) return Promise.resolve({projects:[enriched]});
                    return new Promise<{projects: Project[]}>(done => { resolveList = done; });
                }
                return Promise.resolve({sessions:[]});
            }),
        };
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        await store.load();
        // put() with sparser checkouts (e.g. from projectCreate/projectOpen) must keep origin/branch
        store.put({id:"p1",name:"Shop Renamed",archived:false,checkouts:[{id:"c1",path:"/w/shop--pay",state:"ready"}]});
        expect(store.project("p1")?.name).toBe("Shop Renamed");
        expect(store.project("p1")?.checkouts[0]).toMatchObject({origin:"/w/shop",branch:"pay"});

        // Stale in-flight loadProjects must not overwrite a newer put() of the same project id
        const loading = store.load();
        store.put({id:"p1",name:"Newest Name",archived:false,checkouts:[{id:"c1",path:"/w/shop--pay",state:"ready"}]});
        resolveList({projects:[enriched]});
        await loading;
        expect(store.project("p1")?.name).toBe("Newest Name");
        expect(store.project("p1")?.checkouts[0]).toMatchObject({origin:"/w/shop",branch:"pay"});
    });

    it("store.add does not overwrite existing ccc session and resists stale external downgrade", async () => {
        const rich: Session = {id:"s1",project:"p1",source:"ccc",title:"Rich Title",label:"Claude 1",state:"running",refs:{runtime:"claude"}};
        const sparse: Session = {id:"s1",project:"p1",source:"ccc",title:"Sparse",state:"running",refs:{runtime:"claude"}};
        const ext: Session = {id:"s1",project:"p1",source:"external",title:"Ext",state:"running",refs:{runtime:"claude"}};
        let resolveSessions!: (v: {sessions: Session[]}) => void;
        let sessCall = 0;
        const connection = {
            online:() => true,
            request:vi.fn((action: string) => {
                if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"P",archived:false,checkouts:[]}]});
                sessCall++;
                if (sessCall === 1) return Promise.resolve({sessions:[rich]});
                return new Promise<{sessions: Session[]}>(done => { resolveSessions = done; });
            }),
        };
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        await store.load();
        store.add(sparse);
        expect(store.session("p1","s1")?.title).toBe("Rich Title");
        expect(store.session("p1","s1")?.label).toBe("Claude 1");

        // In-flight loadSessions returning stale external must not downgrade ccc add()
        const loading = store.loadSessions("p1");
        store.add(sparse);
        resolveSessions({sessions:[ext]});
        await loading;
        expect(store.session("p1","s1")?.source).toBe("ccc");
        expect(store.session("p1","s1")?.title).toBe("Rich Title");
    });
});
