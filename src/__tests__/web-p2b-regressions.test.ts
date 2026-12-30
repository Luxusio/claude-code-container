import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { createPendingTools } from "../../web/app/pending-tools.js";
import { setPage } from "../../web/app/page.js";
import { createProject } from "../../web/sessions/create.js";
import { askInstall } from "../../web/sessions/install.js";
import { mount as mountTasks } from "../../web/tasks/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",{addEventListener:vi.fn(),removeEventListener:vi.fn(),setTimeout,clearTimeout,innerWidth:1000,innerHeight:800});
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement;
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        if (tag === "dialog") {
            const dlg = node as unknown as StandInElement & {open?: boolean; showModal(): void; close(): void};
            dlg.showModal = () => { dlg.open = true; };
            dlg.close = () => { dlg.open = false; dlg.dispatchEvent(new Event("close")); };
        }
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => setupDom());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("createPendingTools drops stale visits and cross-project mismatches while merging same-project scopes (Step 4 P2B-3)", () => {
    const q = createPendingTools();
    q.queue("git",{project:"A",checkout:"c1"},1);
    q.queue("files",undefined,1);
    // Navigating to visit 2 prunes visit-1 entries:
    q.prune(2);
    expect(q.drain(2,{project:"B",checkout:"c2",session:"s2"})).toEqual([]);

    // Same visit but cross-project entry is dropped while matching-project & unscoped entries survive:
    q.queue("git",{project:"A",checkout:"c1"},3);
    q.queue("files",{project:"B",checkout:"c2"},3);
    q.queue("terminal",undefined,3);
    expect(q.drain(3,{project:"B",session:"s2"})).toEqual([
        {id:"files",scope:{project:"B",session:"s2",checkout:"c2"}},
        {id:"terminal",scope:undefined},
    ]);
    expect(q.drain(3,{project:"B"})).toEqual([]);
});

it("createPendingTools.open queues while dock is mounted but hidden, and opens immediately only when visible (Step 4 P6A app #1)", () => {
    const q = createPendingTools();
    const opened: {id: string; scope?: unknown}[] = [];
    const dock = {open:(id: string, scope?: unknown) => { opened.push({id,scope}); }};

    // Dock already mounted from a previous project, but hidden while the newly selected project's session list loads:
    q.open(dock,false,"git",{project:"B",checkout:"c2"},{project:"B",session:"s2"},4);
    // Cross-project mismatch is dropped immediately and never queued:
    q.open(dock,false,"files",{project:"A",checkout:"c1"},{project:"B",session:"s2"},4);
    expect(opened).toEqual([]);

    // Once the dock becomes visible on visit 4, draining hands the merged scope to dock.open:
    expect(q.drain(4,{project:"B",session:"s2"})).toEqual([{id:"git",scope:{project:"B",session:"s2",checkout:"c2"}}]);

    // When visible, open() forwards straight to dock.open with merged scope without queueing:
    q.open(dock,true,"files",{project:"B",checkout:"c2"},{project:"B",session:"s2"},4);
    expect(opened).toEqual([{id:"files",scope:{project:"B",session:"s2",checkout:"c2"}}]);
    expect(q.drain(4,{project:"B",session:"s2"})).toEqual([]);
});

it("createProject without folder reuses created project on retry after store.load() failure instead of creating a duplicate (Step 4 P2B-4)", async () => {
    const created = {id:"p1",name:"demo",checkouts:[{id:"c1",path:"/demo",state:"ready"}]};
    const projectCreateCalls: unknown[] = [];
    let loadCalls = 0;
    const store = {
        projects:() => [],
        project:() => undefined,
        put:vi.fn(),
        load:vi.fn(async () => { if (++loadCalls === 1) throw new Error("network"); }),
        options:() => ({defaultTool:"claude",missing:[]}),
    };
    const request = vi.fn(async (action: string, params?: unknown) => {
        if (action === "projectCreate") { projectCreateCalls.push(params); return created; }
        return {};
    });
    const app = {
        request,
        change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
        failed:vi.fn(),
        say:vi.fn(),
        select:vi.fn(),
        open:vi.fn(),
        onEvents:() => () => undefined,
    } as unknown as App;
    setPage({store,app,connection:{online:() => true,onChange:() => () => undefined}} as never);

    const labelOf = (el: StandInElement) => (el as unknown as {ariaLabel?: string}).ariaLabel ?? el.getAttribute("aria-label") ?? "";
    const dialogDone = createProject(app);
    await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog")).toBe(true));
    const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
    const nameInput = dlg.all.find(e => e.tag === "input" && labelOf(e) === "프로젝트 이름") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    expect(nameInput).toBeDefined();
    nameInput.value = "demo";
    nameInput.oninput?.({target:nameInput} as unknown as Event);
    const formEl = dlg.all.find(e => e.tag === "form")!;
    const runSubmit = () => {
        const ev = new Event("submit",{cancelable:true});
        formEl.dispatchEvent(ev);
        (formEl as unknown as {onsubmit?: (e: Event) => void}).onsubmit?.(ev);
    };
    // First submit: projectCreate succeeds, store.load() rejects -> dialog stays open.
    runSubmit();
    await vi.waitFor(() => expect(loadCalls).toBe(1));
    expect(projectCreateCalls).toHaveLength(1);
    expect(app.select).not.toHaveBeenCalled();

    // Second submit with same name: reuses cached created project, calls store.load() a second time without calling projectCreate again!
    runSubmit();
    await dialogDone;
    expect(projectCreateCalls).toHaveLength(1);
    expect(loadCalls).toBe(2);
    expect(app.select).toHaveBeenCalledWith({project:"p1"});
});

it("askInstall preserves original opener focus when switching dialogs via rather (Step 4 P2B-5)", async () => {
    const opener = document.createElement("button") as unknown as StandInElement;
    document.body.append(opener as unknown as Node);
    opener.focus();
    const focusSpy = vi.spyOn(opener,"focus");
    const store = {
        view:() => ({page:"home"}),
        visits:() => 1,
        options:() => ({platform:"win32",defaultTool:"claude",missing:[]}),
        project:() => undefined,
        loadOptions:async () => ({platform:"win32"}),
    };
    const app = {
        request:vi.fn(async () => ({npm:"path"})),
        change:vi.fn(),
        failed:vi.fn(),
        say:vi.fn(),
        open:vi.fn(),
        select:vi.fn(),
        onEvents:() => () => undefined,
    } as unknown as App;
    setPage({store,app,connection:{online:() => true,onChange:() => () => undefined}} as never);

    void askInstall(app,"gemini");
    await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog")).toBe(true));
    const dlg1 = inPage(document.body).all.find(e => e.tag === "dialog")!;
    const switchBtn = dlg1.all.find(e => e.tag === "button" && e.textContent === "Antigravity 설치")!;
    expect(switchBtn).toBeDefined();
    // Simulate real Chromium async close event: move focus to switchBtn before clicking it so activeElement is inside dlg1.
    switchBtn.focus();
    const realClose = (dlg1 as unknown as {close(): void}).close;
    (dlg1 as unknown as {close(): void}).close = () => { setTimeout(() => realClose.call(dlg1),0); };
    switchBtn.press();

    await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && e !== dlg1)).toBe(true));
    const dlg2 = inPage(document.body).all.find(e => e.tag === "dialog" && e !== dlg1)!;
    expect(dlg2).toBeDefined();
    focusSpy.mockClear();
    const cancelBtn = dlg2.all.find(e => e.tag === "button" && e.textContent === "취소")!;
    cancelBtn.focus();
    cancelBtn.press();
    await new Promise(r => setTimeout(r,10));
    expect(focusSpy).toHaveBeenCalled();
});

it("tasks panel clears item id on back to list and guards 작업 추가 while loading or failed (Step 4 P2B-6 & P2B-7)", async () => {
    let rejectList: ((e: unknown) => void) | undefined;
    let resolveRemove: (() => void) | undefined;
    const labelOf = (el: StandInElement) => (el as unknown as {ariaLabel?: string}).ariaLabel ?? el.getAttribute("aria-label") ?? "";
    const shownChecks: boolean[] = [];
    const opened: unknown[] = [];
    const say = vi.fn();
    const taskObj = {
        id:"t1",project:"p1",title:"작업 1",state:"todo",revision:1,changed:1,steps:[],log:[],pieces:[],
        shown:{state:"todo",progress:{done:0,total:0}},
    };
    let listReady = false;
    const request = vi.fn((action: string) => {
        if (action === "taskList") return listReady ? Promise.resolve({tasks:[taskObj]}) : new Promise((_ok,bad) => { rejectList = bad; });
        if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"가게"}]});
        if (action === "taskRead") return Promise.resolve({task:taskObj,entries:[],pieces:[],children:[]});
        if (action === "inboxList") return Promise.resolve({notices:[]});
        if (action === "taskRemove") return new Promise<object>(ok => { resolveRemove = () => ok({}); });
        return Promise.resolve({});
    });
    const app = {
        request,
        change:async ({run,shown}: {run: (send: typeof request) => Promise<unknown>; shown?: (v: unknown) => boolean}) => {
            const value = await run(request);
            const isShown = shown ? shown(value) : true;
            shownChecks.push(isShown);
            return {value,told:!isShown};
        },
        confirm:async () => true,
        failed:vi.fn(),
        say,
        open:(...args: unknown[]) => opened.push(args),
        select:vi.fn(),
        onEvents:() => () => undefined,
    } as unknown as App;
    setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

    // P2B-7: clicking 작업 추가 while list is still loading -> says loading, NOT "먼저 프로젝트를 추가하세요."
    const root = document.createElement("div");
    const panel = mountTasks(root,app,{});
    panel.setVisible(true);
    const addBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "작업 추가")!;
    expect(addBtn).toBeDefined();
    addBtn.press();
    expect(say).toHaveBeenLastCalledWith("프로젝트 목록을 불러오는 중입니다.","info");
    expect(say).not.toHaveBeenCalledWith("먼저 프로젝트를 추가하세요.");

    // P2B-7: clicking 작업 추가 after load failed -> says error, NOT "먼저 프로젝트를 추가하세요."
    await vi.waitFor(() => expect(rejectList).toBeTypeOf("function"));
    rejectList?.(new Error("offline"));
    await vi.waitFor(() => expect(inPage(root).textContent).not.toContain("불러오는 중"));
    addBtn.press();
    expect(say).toHaveBeenLastCalledWith(expect.stringContaining("불러오지 못했습니다"),"error");
    expect(say).not.toHaveBeenCalledWith("먼저 프로젝트를 추가하세요.");

    // P2B-6: open task t1, start taskRemove, navigate back to list before it resolves -> shown() is false & back(true) is NOT called!
    listReady = true;
    panel.setScope?.({task:"t1"});
    await vi.waitFor(() => expect(inPage(root).textContent).toContain("작업 1"));
    const moreBtn = inPage(root).all.find(e => e.tag === "button" && labelOf(e) === "작업 메뉴")!;
    expect(moreBtn).toBeDefined();
    // Trigger menu items via beforetoggle on the popover sibling:
    const menuEl = (moreBtn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
    menuEl.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
    const delBtn = menuEl.all.find(e => e.tag === "button" && e.textContent.includes("삭제"))!;
    expect(delBtn).toBeDefined();
    delBtn.press();
    await vi.waitFor(() => expect(resolveRemove).toBeTypeOf("function"));
    // User clicks 작업 목록 (scope -> {}) before taskRemove finishes:
    opened.length = 0;
    panel.setScope?.({});
    resolveRemove?.();
    await new Promise(r => setTimeout(r,20));
    expect(shownChecks).toEqual([false]);
    expect(opened).toEqual([]);
    panel.dispose();
});
