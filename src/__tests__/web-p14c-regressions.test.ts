import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const orig = origDispatch(ev);
            const prop = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof prop === "function") (prop as (e: Event) => void)(ev);
            return orig;
        };
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names(),...more].join(" "); },
                    remove:(...less: string[]) => { el.className = names().filter(n => !less.includes(n)).join(" "); },
                    toggle:(name: string, on?: boolean) => {
                        const has = names().includes(name), next = on === undefined ? !has : on;
                        el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                        return next;
                    },
                    contains:(name: string) => names().includes(name),
                };
            },
            configurable:true,
        });
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        if (el.tag === "dialog") {
            const dlg = el as StandInElement & {open: boolean; returnValue: string; showModal: () => void; close: (v?: string) => void};
            dlg.open = false;
            dlg.returnValue = "";
            dlg.showModal = () => { dlg.open = true; dlg.setAttribute("open",""); };
            dlg.close = (v = "") => { dlg.open = false; dlg.returnValue = v; dlg.removeAttribute("open"); dlg.dispatchEvent(new Event("close")); };
        }
        return el;
    };
    enhance(body);
    const htmlEl = enhance(inPage(document.createElement("html")));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(inPage(baseCreate(tag))) as unknown as HTMLElement) as typeof document.createElement);
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    return {body};
}

describe("Pass 14 Wave C regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.doUnmock("../../web/home/setup"); vi.doUnmock("../../web/ui/molecules/menu"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("home #2 (homes.ts): overlapping loads do not cascade retries or reuse stale send, and abort coalesces to 1 fallback", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {homes} = await import("../../web/home/homes.js");

        let currentHome: {id?: string; title?: string; elsewhere: string[]} = {elsewhere:[]};
        const item = (title: string) => ({id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title,columns:12,widgets:[]}});

        const resolvers: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        const app = {
            request:vi.fn(() => new Promise((resolve,reject) => { resolvers.push({resolve,reject}); })),
            onEvents:vi.fn(() => () => undefined),
        };
        setPage({app:app as unknown as App,store:{home:() => currentHome,setHome:(h: typeof currentHome) => { currentHome = h; }}} as never);
        const h = homes();

        // Case 1: 3 overlapping loads where latest fails with server error -> 0 retries, 0 stale send reuse!
        const staleSend = vi.fn(() => new Promise((resolve,reject) => { resolvers.push({resolve,reject}); }));
        const p1 = h.load(undefined,staleSend as never);
        const p2 = h.load();
        const p3 = h.load();
        resolvers[0].resolve({items:[item("old1")],selected:"h1"});
        resolvers[1].resolve({items:[item("old2")],selected:"h1"});
        resolvers[2].reject(new RequestError("offline","끊김"));
        await expect(p3).rejects.toThrow();
        await expect(p2).rejects.toThrow();
        await expect(p1).rejects.toThrow();
        expect(staleSend).toHaveBeenCalledTimes(1);
        expect(app.request).toHaveBeenCalledTimes(2);

        // Case 2: latest caller aborts its own signal while earlier callers are live -> coalesces to exactly 1 fallback app.request!
        const ac = new AbortController();
        const q1 = h.load(undefined,staleSend as never);
        const q2 = h.load();
        const q3 = h.load(ac.signal);
        const baseReqs = app.request.mock.calls.length;
        ac.abort();
        resolvers[3].resolve({items:[item("q1")],selected:"h1"});
        resolvers[4].resolve({items:[item("q2")],selected:"h1"});
        resolvers[5].reject(new DOMException("Aborted","AbortError"));
        await expect(q3).rejects.toThrow();
        await settle();
        expect(app.request.mock.calls.length).toBe(baseReqs + 1);
        expect(staleSend).toHaveBeenCalledTimes(2);
        resolvers[6].resolve({items:[item("fresh")],selected:"h1"});
        await Promise.all([q1,q2]);
        expect(h.current()?.doc.title).toBe("fresh");
    });

    it("home #7 & #8 (plan.ts, reviews.ts, dashboard/panel.ts, boards/form.ts): disposed guards suppress app.failed and AbortSignal is forwarded", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const failed = vi.fn();
        let rejectChange!: (e: unknown) => void;
        const signals: (AbortSignal | undefined)[] = [];
        const app = {
            request:vi.fn((action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "environmentList" || action === "repositoryList") signals.push(signal);
                if (action === "boardReviews") return Promise.resolve({services:[{connection:"c",name:"GH",reviews:[{item:"i1",repository:"o/r",mark:"#1",title:"PR",author:"a",url:"https://x",project:"p"}]}]});
                if (action === "automationList") return Promise.resolve({rules:[{id:"r1",name:"규칙",enabled:true,trigger:"schedule",project:"p"}]});
                if (action === "projectList") return Promise.resolve({projects:[{id:"p",name:"가게"}]});
                if (action === "integrationState") return Promise.resolve({connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]});
                if (action === "dashboardCatalog") return Promise.resolve({widgets:[],automations:[],projects:[{id:"p",name:"가게"}]});
                if (action === "dashboardList") return Promise.resolve({items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[]}}],selected:"h1"});
                return Promise.resolve({effective:{environment:"docker"},repositories:[{id:"repo1"}]});
            }),
            change:vi.fn(() => new Promise((_,rej) => { rejectChange = rej; })),
            onEvents:vi.fn(() => () => undefined),
            failed,
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        };
        setPage({app:app as unknown as App,store:{home:() => ({elsewhere:[]}),setHome:() => undefined}} as never);

        const {mount:mountReviews} = await import("../../web/home/reviews.js");
        const rRoot = inPage(document.createElement("div"));
        body.append(rRoot);
        const rPanel = mountReviews(rRoot as unknown as HTMLElement,app as unknown as App,() => undefined);
        rPanel.setVisible(true);
        await vi.waitFor(() => expect(rRoot.textContent).toContain("리뷰 시작"));
        const startBtn = rRoot.all.find(e => e.tag === "button" && e.textContent.includes("리뷰 시작"))!;
        startBtn.press();
        await vi.waitFor(() => expect(rejectChange).toBeTypeOf("function"));
        rPanel.dispose();
        rejectChange(new RequestError("offline","끊김"));
        await settle();
        expect(failed).not.toHaveBeenCalled();

        // boards/form.ts forwards signal to environmentList & repositoryList:
        const {editBoard} = await import("../../web/boards/form.js");
        const ac = new AbortController();
        const saveApp = {
            ...app,
            change:vi.fn(async (o: {run: (send: (action: string) => Promise<unknown>) => Promise<unknown>}) => ({
                value:await o.run(async action => action === "dashboardList"
                    ? {items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[]}}],selected:"h1"}
                    : {id:"auto1",revision:2,active:1,problems:[],unread:[]}),
                told:false,
            })),
        };
        const formPromise = editBoard(saveApp as unknown as App,undefined,"h1",ac.signal);
        await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
        const formEl = body.all.find(e => e.tag === "form")!;
        formEl.dispatchEvent(Object.assign(new Event("submit",{bubbles:true,cancelable:true})));
        await formPromise;
        expect(signals).toHaveLength(2);
        expect(signals[0]).toBe(ac.signal);
        expect(signals[1]).toBe(ac.signal);

        // Cold-Eyes [P14C-1]: plan.ts toggle onchange rejecting after dispose suppresses app.failed!
        let rejectPlan!: (e: unknown) => void;
        const planFailed = vi.fn();
        const planApp = {
            ...app,
            failed:planFailed,
            change:vi.fn(() => new Promise((_,rej) => { rejectPlan = rej; })),
        };
        const {mount:mountPlan} = await import("../../web/home/plan.js");
        const pRoot = inPage(document.createElement("div"));
        body.append(pRoot);
        const pPanel = mountPlan(pRoot as unknown as HTMLElement,planApp as unknown as App,() => undefined);
        pPanel.setVisible(true);
        await vi.waitFor(() => expect(pRoot.all.some(e => e.tag === "input" && e.getAttribute("role") === "switch")).toBe(true));
        const planSwitch = pRoot.all.find(e => e.tag === "input" && e.getAttribute("role") === "switch")! as StandInElement & {checked: boolean};
        planSwitch.checked = false;
        planSwitch.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(rejectPlan).toBeTypeOf("function"));
        pPanel.dispose();
        rejectPlan(new RequestError("offline","끊김"));
        await settle();
        expect(planFailed).not.toHaveBeenCalled();

        // Cold-Eyes [P14C-1]: dashboard/panel.ts suppresses app.failed after dispose on dashboardSelect and forwards AbortSignal to dashboardCheck!
        let rejectSelect!: (e: unknown) => void;
        let checkSignal: AbortSignal | undefined;
        let rejectCheck!: (e: unknown) => void;
        const dashFailed = vi.fn();
        const doc1 = {schemaVersion:1,id:"h1",title:"홈1",columns:12,widgets:[]};
        const doc2 = {schemaVersion:1,id:"h2",title:"홈2",columns:12,widgets:[]};
        const dashApp = {
            request:vi.fn((action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "dashboardCatalog") return Promise.resolve({widgets:[],automations:[],projects:[{id:"p",name:"가게"}],panels:[]});
                if (action === "dashboardList") return Promise.resolve({items:[{id:"h1",revision:1,builtin:false,doc:doc1},{id:"h2",revision:1,builtin:false,doc:doc2}],selected:"h1",standard:doc1});
                if (action === "dashboardCheck") {
                    checkSignal = signal;
                    return new Promise((_,rej) => { rejectCheck = rej; });
                }
                return Promise.resolve({});
            }),
            change:vi.fn(() => new Promise((_,rej) => { rejectSelect = rej; })),
            onEvents:vi.fn(() => () => undefined),
            failed:dashFailed,
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        };
        const {mount:mountDashboard} = await import("../../web/dashboard/panel.js");
        const dRoot1 = inPage(document.createElement("div"));
        body.append(dRoot1);
        const dPanel1 = mountDashboard(dRoot1 as unknown as HTMLElement,dashApp as unknown as App,{});
        dPanel1.setVisible(true);
        await vi.waitFor(() => expect(dRoot1.all.some(e => e.tag === "button" && e.textContent === "편집")).toBe(true));
        // Trigger choose("h2") via type-ahead on select -> dashboardSelect pending -> dispose -> reject -> app.failed suppressed!
        const dashSelect = dRoot1.all.find(e => e.className.includes("ui-select"))!;
        await vi.waitFor(() => expect(dashSelect.textContent).toContain("홈1"));
        dashSelect.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"홈"}));
        await vi.waitFor(() => expect(rejectSelect).toBeTypeOf("function"));
        dPanel1.dispose();
        rejectSelect(new RequestError("offline","끊김"));
        await settle();
        expect(dashFailed).not.toHaveBeenCalled();

        // Second dashboard panel: enter 편집 -> click 변경 검토 -> dashboardCheck receives AbortSignal, aborts on dispose, and suppresses app.failed!
        const dRoot2 = inPage(document.createElement("div"));
        body.append(dRoot2);
        const dPanel2 = mountDashboard(dRoot2 as unknown as HTMLElement,dashApp as unknown as App,{});
        dPanel2.setVisible(true);
        await vi.waitFor(() => expect(dRoot2.all.find(e => e.className.includes("ui-select"))?.textContent).toContain("홈1"));
        dRoot2.all.find(e => e.tag === "button" && e.textContent === "편집")!.press();
        const nameInput = dRoot2.all.find(e => e.tag === "input")! as StandInElement & {value: string};
        expect(nameInput).toBeTruthy();
        nameInput.value = "홈1 수정";
        nameInput.dispatchEvent(new Event("input"));
        dRoot2.all.find(e => e.tag === "button" && e.textContent === "변경 검토")!.press();
        await vi.waitFor(() => expect(checkSignal).toBeDefined());
        expect(checkSignal?.aborted).toBe(false);
        dPanel2.dispose();
        expect(checkSignal?.aborted).toBe(true);
        rejectCheck(new RequestError("offline","끊김"));
        await settle();
        expect(dashFailed).not.toHaveBeenCalled();

        // Cold-Eyes [P14C-1]: home/switch.ts openingNew guard prevents double-invoking newHome while pending!
        let resolveNewHome!: () => void;
        let newHomeCalls = 0;
        vi.doMock("../../web/home/setup",() => ({
            newHome:vi.fn(() => { newHomeCalls++; return new Promise<void>(r => { resolveNewHome = r; }); }),
        }));
        const capturedMenus: (() => {label: string; blocked?: string; run(): unknown}[])[] = [];
        vi.doMock("../../web/ui/molecules/menu",async orig => {
            const actual = await orig<typeof import("../../web/ui/molecules/menu.js")>();
            return {...actual,menu:(_btn: unknown, items: () => {label: string; blocked?: string; run(): unknown}[]) => { capturedMenus.push(items); return actual.menu(_btn as never,items as never); }};
        });
        const {mountSwitch} = await import("../../web/home/switch.js");
        const sw = mountSwitch(app as unknown as App);
        const homeMenu = capturedMenus.find(fn => fn().some(i => i.label === "새 홈"));
        expect(homeMenu).toBeDefined();
        const firstNew = homeMenu!().find(i => i.label === "새 홈")!;
        const pFirst = firstNew.run();
        // While pending, re-invoking run() directly AND inspecting blocked text both prevent double entry:
        const secondNew = homeMenu!().find(i => i.label === "새 홈")!;
        expect(secondNew.blocked).toContain("여는 중");
        void secondNew.run();
        await vi.waitFor(() => expect(newHomeCalls).toBe(1));
        expect(newHomeCalls).toBe(1);
        resolveNewHome();
        await pFirst;
        // After completion, openingNew clears and a subsequent invocation succeeds:
        const thirdNew = homeMenu!().find(i => i.label === "새 홈")!;
        expect(thirdNew.blocked).toBe("");
        const pThird = thirdNew.run();
        await vi.waitFor(() => expect(newHomeCalls).toBe(2));
        resolveNewHome();
        await pThird;
        sw.show(false);
    });

    it("inbox #1 (inbox/panel.ts): showResult forwards AbortSignal, suppresses app.failed after dispose, and survives card redraw", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        let resultSignal: AbortSignal | undefined;
        let resolveResult!: (v: unknown) => void;
        let rejectResult!: (e: unknown) => void;
        let noticeTitle = "초기 제목";
        let onEvent: (() => void) | undefined;
        const failed = vi.fn();

        const app = {
            request:vi.fn((action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "inboxList") return Promise.resolve({notices:[{id:"n1",revision:1,at:Date.now(),feature:"agent",kind:"completed",title:noticeTitle,text:"끝",attention:true,read:false,state:"open",project:"p"}]});
                if (action === "projectList") return Promise.resolve({projects:[{id:"p",name:"가게"}]});
                if (action === "settingsRead") return Promise.resolve({});
                if (action === "inboxResult") {
                    resultSignal = signal;
                    return new Promise((res,rej) => { resolveResult = res; rejectResult = rej; });
                }
                return Promise.resolve({});
            }),
            onEvents:vi.fn((_ev: string[], cb: () => void) => { onEvent = cb; return () => undefined; }),
            failed,
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        };
        const {mountNotices} = await import("../../web/inbox/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountNotices(root as unknown as HTMLElement,app as unknown as App);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("결과 보기"));

        // Click 결과 보기 -> trigger redraw while in flight -> resolve -> result text appears AND survives later redraw!
        root.all.find(e => e.tag === "button" && e.textContent.includes("결과 보기"))!.press();
        await vi.waitFor(() => expect(resultSignal).toBeDefined());
        expect(resultSignal?.aborted).toBe(false);
        noticeTitle = "바뀐 제목";
        onEvent?.();
        await vi.waitFor(() => expect(root.textContent).toContain("바뀐 제목"));
        resolveResult({result:"출력 결과 본문"});
        await vi.waitFor(() => expect(root.textContent).toContain("출력 결과 본문"));
        noticeTitle = "또 바뀐 제목";
        onEvent?.();
        await vi.waitFor(() => expect(root.textContent).toContain("또 바뀐 제목"));
        expect(root.textContent).toContain("출력 결과 본문");

        // Trigger another fetch and dispose -> signal aborts & failed is suppressed:
        root.all.find(e => e.tag === "button" && e.textContent.includes("결과 보기"))!.press();
        await settle();
        panel.dispose();
        expect(resultSignal?.aborted).toBe(true);
        rejectResult(new RequestError("offline","끊김"));
        await settle();
        expect(failed).not.toHaveBeenCalled();
    });

    it("automation #13 (actions.ts & work.ts): applied() records w.sent so lost save response resolves as moved without false conflict", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {ruleActions} = await import("../../web/automation/actions.js");
        const {begin,found} = await import("../../web/automation/work.js");

        const baseRule = {
            id:"r1",name:"원래",project:"p1",revision:1,enabled:false,problems:[],unread:[],
            definition:{trigger:{type:"manual",settings:{}},steps:[{id:"s1",type:"delay",title:"대기",input:{minutes:1}}],limit:3},
        };
        const w = begin({rule:baseRule as never,name:"원래",project:"p1",draft:structuredClone(baseRule.definition) as never});
        w.name = "고친 이름";

        const app = {
            change:vi.fn(async (opts: {run: (send: (a: string, p: unknown) => Promise<unknown>) => Promise<unknown>}) => {
                await opts.run(async (action: string) => {
                    if (action === "automationSave") throw new RequestError("unconfirmed","응답 유실");
                    return {};
                });
                return {value:undefined,told:false};
            }),
            failed:vi.fn(),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
        };
        const actions = ruleActions({
            app:app as unknown as App,
            head:{tell:() => undefined,wait:() => undefined,draw:() => undefined},
            onScreen:() => true,
            used:() => 0,
            listed:() => ["r1"],
            stored:() => undefined,
            showProblems:() => undefined,
            started:() => undefined,
            renewed:() => undefined,
            replaced:() => undefined,
            moved:() => undefined,
            removed:async () => undefined,
            list:async () => undefined,
            refresh:async () => undefined,
            failed:() => undefined,
            question:{next:() => new AbortController().signal,end:() => undefined} as never,
        });

        await actions.apply(w);
        expect(w.sent).toBeDefined();
        // Server actually committed revision 2 with "고친 이름", while user typed more ("추가 편집"):
        w.name = "추가 편집";
        const serverRev2 = {...baseRule,name:"고친 이름",revision:2};
        expect(found(w,serverRev2 as never)).toBe("moved");
        expect(w.theirs).toBeUndefined();
        expect(w.sent).toBeUndefined();
    });

    it("plugins #15 & #16 (view.ts): failed initial installed() does not restart crashed plugin on gap/reshow, and out-of-order renew ignores stale version", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {mountPluginView} = await import("../../web/plugins/view.js");
        let listCalls = 0;
        let openCalls = 0;
        let failFirstList = true;
        let eventCb: ((events: {type: string; data?: Record<string,unknown>}[], gap: boolean) => void) | undefined;
        const listResolvers: ((v: unknown) => void)[] = [];
        let holdLists = false;

        const app = {
            request:vi.fn((action: string) => {
                if (action === "pluginList") {
                    listCalls++;
                    if (failFirstList) { failFirstList = false; return Promise.reject(new RequestError("offline","끊김")); }
                    if (holdLists) return new Promise(r => { listResolvers.push(r); });
                    return Promise.resolve({plugins:[{id:"plg",state:"failed",active:"v1",problem:{code:"crashed",revision:"v1"}}]});
                }
                if (action === "pluginOpen") {
                    openCalls++;
                    if (openCalls === 1) return Promise.reject(new RequestError("crashed","멈춤"));
                    return Promise.resolve({html:"<p>ok</p>",tool:{name:"t"},result:{},state:[],reading:[],revision:"v2",title:"T",address:"http://127.0.0.1:9999/v"});
                }
                return Promise.resolve({});
            }),
            onEvents:vi.fn((_ev: string[], cb: (events: {type: string; data?: Record<string,unknown>}[], gap: boolean) => void) => { eventCb = cb; return () => undefined; }),
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            confirm:vi.fn(async () => false),
            change:vi.fn(),
        };

        const root = inPage(document.createElement("div"));
        body.append(root);
        const view = mountPluginView(root as unknown as HTMLElement,app as unknown as App,{plugin:"plg",view:"v",title:"P"},{project:"p1"});
        view.setVisible(true);
        await vi.waitFor(() => expect(openCalls).toBe(1));
        await settle();

        // #15: SSE gap + hide/reshow while crashed must NOT call pluginOpen again!
        eventCb?.([],true);
        await settle();
        expect(openCalls).toBe(1);
        view.setVisible(false);
        view.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);

        // #16: Two overlapping in-flight plugin.changed checks; newer V2 resolves before stale V1 -> V1 must NOT overwrite V2 or trigger redundant load!
        holdLists = true;
        eventCb?.([{type:"plugin.changed",data:{plugin:"plg"}}],false);
        await vi.waitFor(() => expect(listResolvers.length).toBe(1));
        eventCb?.([{type:"plugin.changed",data:{plugin:"plg"}}],false);
        await vi.waitFor(() => expect(listResolvers.length).toBe(2));
        listResolvers[1]({plugins:[{id:"plg",state:"running",active:"v2"}]});
        await vi.waitFor(() => expect(openCalls).toBe(2));
        listResolvers[0]({plugins:[{id:"plg",state:"running",active:"v1"}]});
        await settle();
        expect(openCalls).toBe(2);
        expect(listCalls).toBeGreaterThanOrEqual(4);
        view.dispose();
    });
});
