import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { applets as readApplets, forgetApplet, knownApplet, rememberApplet, type Applet } from "../../web/applet/model.js";
import { mountApplet } from "../../web/applet/widget.js";
import { mount as mountTiles } from "../../web/home/tiles.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 1500) {
    const end = Date.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (Date.now() >= end) throw err; await new Promise(r => setTimeout(r,20)); }
    }
}

function setupDom() {
    standInPage();
    (document as unknown as {removeEventListener?: unknown}).removeEventListener = vi.fn();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800}));
    const enhance = (el: StandInElement): StandInElement => {
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...names(),...m].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"ariaLabel",{
            get() { return el.getAttribute("aria-label") ?? ""; },
            set(v: string) { if (v) el.setAttribute("aria-label",v); else el.removeAttribute("aria-label"); },
            configurable:true,
        });
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                const body = inPage(document.body);
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        (el.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        (el as unknown as {value: string}).value = "";
        (el as unknown as {scrollHeight: number}).scrollHeight = 20;
        (el as unknown as {showPopover: () => void}).showPopover = () => undefined;
        (el as unknown as {hidePopover: () => void}).hidePopover = () => undefined;
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {scrollTo: () => void}).scrollTo = vi.fn();
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        const origInsertBefore = el.insertBefore.bind(el);
        el.insertBefore = (node: StandInElement, next: StandInElement | null) => {
            const oldParent = (node as unknown as {parent?: StandInElement}).parent;
            if (oldParent && oldParent !== el) oldParent.children = oldParent.children.filter(c => c !== node);
            return origInsertBefore(node,next);
        };
        const origAppend = el.append.bind(el);
        el.append = (...nodes: (StandInElement | string)[]) => {
            for (const n of nodes) if (typeof n !== "string") {
                const oldParent = (n as unknown as {parent?: StandInElement}).parent;
                if (oldParent && oldParent !== el) oldParent.children = oldParent.children.filter(c => c !== n);
            }
            origAppend(...nodes);
        };
        return el;
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    (document as unknown as {createElementNS: (ns: string, tag: string) => HTMLElement}).createElementNS = (_ns: string, tag: string) => enhance(new StandInElement(tag)) as unknown as HTMLElement;
    enhance(inPage(document.body));
}

describe("Pass-8 Wave P8-B regressions", () => {
    beforeEach(() => setupDom());
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("talk #1: retrying an unsure opening message preserves prev.at across elapsed time so transcript matches without duplicate bubble", async () => {
        const {createTalk} = await import("../../web/talk/view.js");
        const baseNow = 1_700_000_000_000;
        let clock = baseNow;
        vi.spyOn(Date,"now").mockImplementation(() => clock);
        setPage({
            store:{
                on:() => () => undefined,
                home:() => ({id:"h1",title:"홈"}),
                setHome:vi.fn(),
                projects:() => [{id:"p1",name:"가게",checkouts:[]}],
                sessions:() => [],
                session:() => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);

        let attempts = 0;
        const sayMock = vi.fn(async () => {
            attempts++;
            if (attempts === 1) throw new RequestError("unconfirmed","응답 없음",undefined,{kind:"unsure"});
            throw new RequestError("offline","오프라인",undefined,{kind:"outside"});
        });
        const app = {
            request:vi.fn(async () => ({entries:[],said:[],entered:[]})),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;

        const talk = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        const root = inPage(talk.root);
        inPage(document.body).append(root);
        talk.setVisible(true);
        const openingBase = {key:"main p1-retry",project:"p1",placeholder:"",empty:"",say:sayMock};
        talk.show(undefined,true,false,openingBase);
        const field = root.all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        field.value = "안녕";
        field.oninput?.({target:field} as unknown as Event);
        const sendBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "보내기")!;
        sendBtn.press();
        await vi.waitFor(() => expect(attempts).toBe(1));
        await settle();

        // Advance clock by 10 seconds and retry the unsure message:
        clock = baseNow + 10_000;
        const retryBtn = root.all.find(e => e.tag === "button" && e.textContent === "다시 보내기")!;
        expect(retryBtn).toBeDefined();
        retryBtn.press();
        await vi.waitFor(() => expect(attempts).toBe(2));
        await settle();

        // Feed the original transcript entry written at baseNow + 500 -> because prev.at (baseNow) was preserved (NOT overwritten with baseNow + 10_000),
        // finder(entries) matches it and removes the pending retry bubble cleanly with zero duplicate!
        talk.show(undefined,true,false,{...openingBase,entries:[{id:"e1",kind:"user",at:baseNow + 500,text:"안녕",files:0}]});
        await settle();
        expect(root.all.filter(e => e.className.includes("talk-own"))).toHaveLength(1);
        expect(root.textContent).not.toContain("다시 보내기");
        talk.dispose();
    });

    it("threads #2 & #3: copy-continue guards refresh failure without kicking user to list, and lacksContainer fails fast on main.gone/main.open", async () => {
        const openThread = {
            id:"th-open",title:"열린 대화",tool:"claude" as const,at:100,state:"idle" as const,
            open:true,runs:false,talk:{runtime:"claude",environment:"local" as const,profile:"default",checkout:"c1"},
        };
        let failNextThreadRead = false, mainGone = false, mainOpen = false;
        const currentMain = () => ({conversation:"m-1",tool:"claude",at:100,gone:mainGone,open:mainOpen,runs:false,talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"c1"}});
        let threadSayCalls = 0;
        const saySpy = vi.fn();
        const request = vi.fn(async (action: string) => {
            if (action === "threadRead") {
                if (failNextThreadRead) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                return {main:currentMain(),threads:[openThread],tools:["claude","codex"]};
            }
            if (action === "threadSay") {
                threadSayCalls++;
                if (threadSayCalls === 1) mainGone = true;
                else { mainGone = false; mainOpen = true; }
                throw new RequestError("environment-not-ready","준비 필요",undefined,{kind:"state"});
            }
            if (action === "sessionStart") return {id:"copy-sess-1",project:"p1",title:"사본",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}};
            if (action === "environmentList") return {environments:[{id:"local",title:"이 컴퓨터",source:"ccc",prepares:false},{id:"docker",title:"Docker",source:"ccc",prepares:true}],profiles:["default"],standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"}};
            if (action === "talkRead") return {entries:[],said:[],entered:[]};
            return {};
        });
        setPage({
            store:{
                on:() => () => undefined,
                projects:() => [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}],
                project:(id?: string) => id === "p1" ? {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]} : undefined,
                sessions:() => [],
                session:() => undefined,
                add:vi.fn(),
                options:() => ({runtime:"claude",environment:"docker",profile:"default"}),
                view:() => ({project:"p1"}),
                load:async () => undefined,
                loadSessions:async () => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined,request},
            terminal:{client:"c"},
        } as never);
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:saySpy,open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const project = {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const panel = createProjectTalk(app,() => document.createElement("div"));
        const root = inPage(panel.root);
        inPage(document.body).append(root);
        panel.setVisible(true);
        panel.show(project as never,true);
        await waitUntil(() => expect(root.textContent).toContain("열린 대화"));

        // #2: Open the open-elsewhere thread, click "사본으로 이어가기" while refresh fails -> stays on source thread and says toast instead of kicking user to list!
        const threadRow = root.all.find(e => e.tag === "button" && e.textContent.includes("열린 대화"))!;
        threadRow.press();
        await waitUntil(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "사본으로 이어가기")).toBe(true));
        failNextThreadRead = true;
        root.all.find(e => e.tag === "button" && e.textContent === "사본으로 이어가기")!.press();
        await waitUntil(() => {
            expect(app.failed).not.toHaveBeenCalled();
            expect(saySpy).toHaveBeenCalledWith("사본을 새 스레드로 열었습니다. 목록을 새로 읽어 확인하세요.");
        });
        // Still showing source thread (NOT kicked back to list)!
        expect(root.textContent).toContain("열린 대화");

        // #3a: Send in main while server returns container-stopped and refreshed main.gone === true -> fails fast with conversation-gone and NEVER opens .thread-prepare!
        failNextThreadRead = false;
        const mainSection = root.all.find(e => e.className.includes("thread-main"))!;
        const mainField = mainSection.all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        mainField.value = "계속해 줘";
        mainField.oninput?.({target:mainField} as unknown as Event);
        const sendBtn = mainSection.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "보내기")!;
        sendBtn.press();
        await waitUntil(() => expect(threadSayCalls).toBe(1));
        await waitUntil(() => expect(mainSection.textContent).toContain("기록이 더 이상 없습니다"));
        expect(root.all.some(e => e.className.includes("thread-prepare") && !e.hidden)).toBe(false);

        // #3b: Fresh main send where server returns container-stopped and refreshed main.open && !main.runs -> fails fast with conversation-open and NEVER opens .thread-prepare!
        panel.dispose();
        mainGone = false;
        mainOpen = false;
        const panel2 = createProjectTalk(app,() => document.createElement("div"));
        const root2 = inPage(panel2.root);
        inPage(document.body).append(root2);
        panel2.setVisible(true);
        panel2.show(project as never,true);
        await waitUntil(() => expect(root2.textContent).toContain("열린 대화"));
        const mainSection2 = root2.all.find(e => e.className.includes("thread-main"))!;
        const mainField2 = mainSection2.all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?: (ev: Event) => void};
        mainField2.value = "다시 말해 줘";
        mainField2.oninput?.({target:mainField2} as unknown as Event);
        const sendBtn2 = mainSection2.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "보내기")!;
        sendBtn2.press();
        await waitUntil(() => expect(threadSayCalls).toBe(2));
        await waitUntil(() => expect(mainSection2.textContent).toContain("다른 프로그램에서 열려 있습니다"));
        expect(root2.all.some(e => e.className.includes("thread-prepare") && !e.hidden)).toBe(false);
        panel2.dispose();
    });

    it("home #1: rememberApplet generation-fenced cache prevents '삭제된 앱입니다.' flash across stale/failed appletList and cleans up on fresh read or remove", async () => {
        const sample: Applet = {id:"app-new",name:"신규 요약",icon:"spark",project:"p1",runtime:"claude",work:{task:"요약"},inputs:[],revision:1,at:1,rule:"r-new",enabled:true};

        // 1) Stale in-flight appletList started BEFORE rememberApplet must NOT evict it:
        let releaseStale!: (v: {applets: Applet[]}) => void;
        const staleApp = {request:vi.fn(() => new Promise<{applets: Applet[]}>(r => { releaseStale = r; }))} as unknown as App;
        const staleRead = readApplets(staleApp);
        rememberApplet(sample);
        expect(knownApplet("app-new")).toEqual(sample);
        releaseStale({applets:[]});
        await staleRead;
        expect(knownApplet("app-new")).toEqual(sample);

        // 2) Failed appletList must NOT evict it:
        const failApp = {request:vi.fn(async () => { throw new Error("offline"); })} as unknown as App;
        await expect(readApplets(failApp)).rejects.toThrow("offline");
        expect(knownApplet("app-new")).toEqual(sample);

        // 3) Mounting tiles: initial load succeeds (catalog ready), then adding a widget referencing newly created app-new
        // immediately renders real applet title (never "삭제된 앱입니다."), even when follow-up appletList fails!
        let docs = [{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[] as unknown[]}}];
        let failApplets = false;
        const tileEvents: ((events?: unknown[], gap?: boolean) => void)[] = [];
        const tileApp = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") return {items:docs,selected:"h1"};
                if (action === "dashboardCatalog") return {widgets:[],projects:[],automations:[],repositories:[]};
                if (action === "appletList") {
                    if (failApplets) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {applets:[]};
                }
                if (action === "automationRuns") return {runs:[]};
                if (action === "automationList") return {rules:[]};
                if (action === "taskList") return {tasks:[]};
                if (action === "inboxList") return {notices:[]};
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
                return {};
            }),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(tileApp.request),told:false}),
            onEvents:(_types: string[], cb: () => void) => { tileEvents.push(cb); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        setPage({
            app:tileApp,
            store:{
                on:() => () => undefined,
                home:() => ({id:"h1",title:"홈"}),
                setHome:vi.fn(),
                projects:() => [{id:"p1",name:"가게",checkouts:[]}],
                sessions:() => [],
                session:() => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const tilesPanel = mountTiles(root as unknown as HTMLElement,tileApp,{});
        try {
            tilesPanel.setVisible(true);
            await waitUntil(() => expect(tileApp.request).toHaveBeenCalledWith("dashboardCatalog",expect.anything(),expect.anything()));
            // Now app-new is newly created (rememberApplet) and placed into home while subsequent appletList fails:
            rememberApplet(sample);
            failApplets = true;
            docs = [{id:"h1",revision:2,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[{id:"w1",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app-new"}}]}}];
            for (const cb of tileEvents) cb([{type:"dashboard.changed"}],false);
            await waitUntil(() => expect(root.textContent).toContain("신규 요약"));
            expect(root.textContent).not.toContain("삭제된 앱입니다.");
        } finally {
            tilesPanel.dispose();
        }

        // 4) Fresh successful appletList started AFTER rememberApplet evicts it cleanly:
        const freshApp = {request:vi.fn(async () => ({applets:[]}))} as unknown as App;
        await readApplets(freshApp);
        expect(knownApplet("app-new")).toBeUndefined();
        rememberApplet(sample);
        forgetApplet("app-new");
        expect(knownApplet("app-new")).toBeUndefined();
    });

    it("home #2: widget.ts shows clean '시작하는 중' and suppresses data-asked while sending a new run on an applet with a past run", async () => {
        const sample: Applet = {id:"app-1",name:"요약",icon:"spark",project:"p1",runtime:"claude",work:{task:"요약"},inputs:[],revision:1,at:1,rule:"r-1",enabled:true};
        const pastRun = {
            id:"r1",createdAt:1000,endedAt:2000,status:"done" as const,
            subject:{key:"예전 제목"},
            wait:{cause:"question",question:"예전 질문"},
            sessions:[{project:"p1",session:"s1"}],
        };
        let resolveRun!: (v: {run: string}) => void;
        const request = vi.fn(async (action: string) => {
            if (action === "automationRuns") return {runs:[pastRun]};
            if (action === "automationRun") return {...pastRun,event:{},steps:[{activity:{output:{answer:"예전 결과 본문"}}}]};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
            if (action === "inboxList") return {notices:[{id:"n1",kind:"question",state:"open",attention:true,answerable:true,project:"p1",session:"s1",title:"확인 필요",text:"확인 필요",createdAt:1500,at:1500,choices:[{id:"ok",label:"승인"}]}]};
            if (action === "appletRun") return new Promise<{run: string}>(r => { resolveRun = r; });
            return {};
        });
        setPage({
            store:{
                on:() => () => undefined,
                home:() => ({id:"h1",title:"홈"}),
                setHome:vi.fn(),
                projects:() => [{id:"p1",name:"가게",checkouts:[]}],
                sessions:() => [],
                session:() => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountApplet(root as unknown as HTMLElement,app,sample,{open:vi.fn(),covers:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("예전 결과 본문"),{timeout:1500});
        const bodyEl = root.all.find(e => e.className === "applet")!;
        await vi.waitFor(() => expect(bodyEl.getAttribute("data-asked")).not.toBeNull(),{timeout:1500});

        // Click "다시" -> submit new run -> while sending, must show ONLY "시작하는 중", hide past title/answer/question, AND strip data-asked!
        root.all.find(e => e.tag === "button" && e.textContent === "다시")!.press();
        const formEl = root.all.find(e => e.tag === "form")! as StandInElement & {onsubmit?: (ev: {preventDefault(): void}) => void};
        formEl.onsubmit?.({preventDefault() {}});
        await vi.waitFor(() => expect(resolveRun).toBeTypeOf("function"),{timeout:1500});

        const stateEl = root.all.find(e => e.className === "applet-state")!;
        const answerEl = root.all.find(e => e.className.includes("applet-result"))!;
        expect(stateEl.textContent).toContain("시작하는 중");
        expect(stateEl.textContent).not.toContain("예전 제목");
        expect(stateEl.textContent).not.toContain("예전 질문");
        expect(answerEl.hidden).toBe(true);
        expect(bodyEl.getAttribute("data-asked")).toBeNull();

        // When sending finishes, data-asked is accurately restored from askedCount:
        resolveRun({run:"r1"});
        await vi.waitFor(() => expect(bodyEl.getAttribute("data-asked")).not.toBeNull());
        panel.dispose();
    });
});
