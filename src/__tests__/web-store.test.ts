import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type Project, type Session } from "../../web/app/store.js";
import { firstPlace, keepScope, lastSessions, normalizeScope, scopeKept, stateWithScope } from "../../web/app/last.js";
import { createPageScope } from "../../web/app/page-scope.js";
import { createHost } from "../../web/app/host.js";
import { setPage } from "../../web/app/page.js";
import { standInPage } from "./helpers/page-elements.js";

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

    it("store.loadOptions notifies listeners when options arrive (R5 M1)", async () => {
        const connection = {
            online:() => true,
            request:vi.fn(async (action: string) => {
                if (action === "pageOptions") return {defaultTool:"codex",missing:["claude"],profiles:[]};
                return {projects:[],sessions:[]};
            }),
        };
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        const notified = vi.fn();
        store.on(notified);
        await store.loadOptions();
        expect(store.options().defaultTool).toBe("codex");
        expect(notified).toHaveBeenCalledTimes(1);
        // Re-fetching identical options does not trigger redundant redraws.
        await store.loadOptions();
        expect(notified).toHaveBeenCalledTimes(1);
    });

    it("createPageScope drops one-shot create/list flags from history.state and restores picker scope on popstate (R5 M13 & M14)", () => {
        expect(normalizeScope({create:true,list:true,project:"p1"})).toEqual({project:"p1"});
        expect(normalizeScope({create:true})).toBeUndefined();

        const connection = {online:() => true,request:vi.fn()};
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        const pageScope = createPageScope(store,id => id === "environments" || id === "general");

        // M13: opening automation with {create:true} delivers {create:true} ONCE, keeps history.state clean (null), and Back does NOT replay create:true!
        pageScope.open("automation",{create:true});
        expect(historyState).toBeNull();
        expect(pageScope.take("automation")).toEqual({scope:{create:true},ask:true});
        // Subsequent take / Back after visiting a project delivers {} without create:true.
        pageScope.onPopState();
        expect(pageScope.take("automation")).toEqual({scope:{},ask:true});

        // M14: opening environments with {project:"p1"}, changing picker via keepScope({project:"p2"}, false), visiting another page, then Back restores {project:"p2"}!
        pageScope.open("environments",{project:"p1"});
        expect(pageScope.take("settings")).toEqual({scope:{project:"p1"},ask:true});
        keepScope({project:"p2"},false);
        expect(scopeKept()).toEqual({project:"p2"});
        // Simulate Back returning to this history entry:
        pageScope.onPopState();
        expect(pageScope.needsPopDraw()).toBe(true);
        expect(pageScope.take("settings")).toEqual({scope:{project:"p2"},ask:true});
    });

    it("createHost preserves an undelivered explicit one-shot scope across intervening draw() calls during async mount or hidden tab (R5 M13 Cold-Eyes #1)", async () => {
        standInPage();
        setPage({connection:{reachable:async () => true,onChange:() => () => undefined}} as never);
        let hidden = false;
        Object.defineProperty(document,"hidden",{get:() => hidden,configurable:true});
        let resolveChunk!: (mod: {mount: (root: HTMLElement, app: unknown, scope: unknown) => {setVisible(): void; setScope(s: unknown): void; dispose(): void}}) => void;
        const mounted: unknown[] = [], updated: unknown[] = [];
        const root = document.createElement("div");
        const app = {request:vi.fn(),change:vi.fn(),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn()};
        const chunk = new Promise<{mount: (root: HTMLElement, app: unknown, scope: unknown) => {setVisible(): void; setScope(s: unknown): void; dispose(): void}}>(done => { resolveChunk = done; });
        const host = createHost({id:"automation",load:() => chunk as never},root,app as never,{create:true});
        // Explicit ask arrives before chunk resolves; intervening non-asked draw() passes {}.
        host.setScope({create:true},true);
        host.setVisible(true);
        host.setScope({},false);
        resolveChunk({mount:(_r,_a,first) => { mounted.push(first); return {setVisible() {},setScope(s) { updated.push(s); },dispose() {}}; }});
        await host.ready;
        expect(mounted).toEqual([{create:true}]);

        // Also preserved while document.hidden is true across non-asked draw(), then delivered when tab returns.
        hidden = true;
        host.setVisible(false);
        host.setScope({list:true},true);
        host.setScope({},false);
        hidden = false;
        host.setScope({},false);
        host.setVisible(true);
        expect(updated).toEqual([{list:true}]);

        // Navigating away (setVisible(false) while !document.hidden) clears undelivered explicit scope.
        host.setVisible(false);
        host.setScope({create:true},true);
        host.setVisible(false);
        host.setScope({},false);
        host.setVisible(true);
        expect(updated.at(-1)).toEqual({});
        host.dispose();
    });

    it("lastSessions keeps the remembered session only for its own project on failed load", () => {
        const last = {project:"p1",session:"s1"};
        const onlyEmptyLoose = [{id:"l2",archived:false,loose:true as const}];
        expect(firstPlace(last,onlyEmptyLoose,lastSessions(last,"failed",() => []))).toBeUndefined();
        const withOwn = [{id:"p1",archived:false},{id:"l2",archived:false,loose:true as const}];
        expect(firstPlace(last,withOwn,lastSessions(last,"failed",() => []))).toEqual({project:"p1",session:"s1"});
        const otherSession = lastSessions(last,"failed",id => id === "l2" ? [{id:"s2"}] : []);
        expect(firstPlace(last,onlyEmptyLoose,otherSession)).toEqual({project:"l2",session:"s2"});
    });

    it("draws once on cross-hash popstate when pageScope.onPopState is registered before createStore (Step 4 P2B-1)", async () => {
        const {readFileSync} = await import("node:fs");
        const {join} = await import("node:path");
        const mainSrc = readFileSync(join(import.meta.dirname,"../../web/app/main.ts"),"utf8");
        expect(mainSrc.indexOf('addEventListener("popstate"')).toBeLessThan(mainSrc.indexOf("createStore("));

        const target = new EventTarget();
        let currentHash = "#p/p1";
        vi.stubGlobal("location",{get hash() { return currentHash; },set hash(v: string) { currentHash = v; }});
        vi.stubGlobal("window",{
            addEventListener:(type: string, fn: EventListenerOrEventListenerObject) => target.addEventListener(type,fn),
            setTimeout:() => 1,
        });
        let onPopState: (() => void) | undefined;
        target.addEventListener("popstate",() => onPopState?.());
        const store = createStore({online:() => true,request:vi.fn()} as never,{on:() => () => undefined} as never,() => undefined);
        const pageScope = createPageScope(store,id => id === "environments" || id === "general");
        onPopState = () => pageScope.onPopState();

        const draws: {scope: unknown; ask: boolean}[] = [];
        const draw = () => {
            const view = store.view(), shownPage = "page" in view ? view.page : undefined;
            draws.push(pageScope.take(shownPage));
        };
        store.on(draw);
        target.addEventListener("popstate",() => { if (pageScope.needsPopDraw()) draw(); });

        // Cross-hash popstate (#p/p1 -> #v/tasks with history.state) draws ONCE with ask: true.
        currentHash = "#v/tasks";
        historyState = {scope:{task:"t1"}};
        target.dispatchEvent(new Event("popstate"));
        expect(draws).toEqual([{scope:{task:"t1"},ask:true}]);

        // Same-hash popstate (#v/tasks -> #v/tasks with new history.state) still draws ONCE via needsPopDraw().
        draws.length = 0;
        historyState = {scope:{}};
        target.dispatchEvent(new Event("popstate"));
        expect(draws).toEqual([{scope:{},ask:true}]);
    });
});
