import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,25));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;
const byClass = (root: HTMLElement, cls: string) => byAll(root).find(e => e.className.split(" ").includes(cls)) as unknown as HTMLElement | undefined;
const click = (el: HTMLElement | undefined) => {
    if (!el) throw new Error("missing element to click");
    el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
};

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes: (StandInElement | string)[]) => {
            for (const n of nodes.reverse()) {
                if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
                el.children.unshift(n);
            }
        };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const orig = origDispatch(ev);
            const prop = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof prop === "function") (prop as (e: Event) => void)(ev);
            return orig;
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => {
            if (sel === ":popover-open") return (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            return origMatches(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "input,textarea") return el.all.filter(c => c.tag === "input" || c.tag === "textarea");
            return origQsa(sel);
        };
        if (el.tag === "input" && !(el as unknown as {type?: string}).type) (el as unknown as {type: string}).type = "text";
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (!(el as unknown as {_popoverOpen?: boolean})._popoverOpen) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed",oldState:"open"}));
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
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
        hasFocus:() => true,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("matchMedia",() => ({matches:true,addEventListener:() => undefined,removeEventListener:() => undefined}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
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
        navigator:{platform:"Win32",userAgent:"Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    vi.stubGlobal("addEventListener",(...a: Parameters<typeof win.addEventListener>) => win.addEventListener(...a));
    vi.stubGlobal("removeEventListener",(...a: Parameters<typeof win.removeEventListener>) => win.removeEventListener(...a));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => setTimeout(cb,0));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    return {body};
}

describe("Pass 15 Wave C regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("dashboard #1 (dashboard/panel.ts): toStandard() omits undefined title so sameDocument() and difference() stay clean", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/dashboard/panel.js");

        const standardDoc = {schemaVersion:1,id:"default",title:"기본",columns:12,widgets:[]};
        const customDoc = {schemaVersion:1,id:"custom-1",columns:12,widgets:[]};
        const checkedDocs: Record<string,unknown>[] = [];
        const app = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "dashboardCatalog") return {widgets:[],panels:[]};
                if (action === "dashboardList") return {items:[{id:"custom-1",revision:1,builtin:false,doc:customDoc}],selected:"custom-1",standard:standardDoc};
                if (action === "dashboardCheck") { checkedDocs.push(params!.doc as Record<string,unknown>); return {ok:true,problems:[],changes:[]}; }
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible?.(true);
        await settle();

        click([...root.querySelectorAll("button")].find(b => b.textContent === "편집") as HTMLButtonElement);
        await settle();
        click([...root.querySelectorAll("button")].find(b => b.textContent === "기본값") as HTMLButtonElement);
        await settle();

        const reviewBtn = [...root.querySelectorAll("button")].find(b => b.textContent === "변경 검토") as HTMLButtonElement;
        expect(reviewBtn.getAttribute("aria-disabled")).toBe("true");
        expect(checkedDocs).toHaveLength(0);

        const nameInput = root.querySelector("input") as HTMLInputElement;
        nameInput.value = "내 화면";
        nameInput.dispatchEvent(new Event("input"));
        click([...root.querySelectorAll("button")].find(b => b.textContent === "기본값") as HTMLButtonElement);
        await settle();
        click(reviewBtn);
        await settle();
        expect(checkedDocs.at(-1)?.title).toBe("내 화면");
        // Clearing custom title back to empty omits title again and restores exact equality with customDoc (re-disabling reviewBtn):
        nameInput.value = "";
        nameInput.dispatchEvent(new Event("input"));
        click([...root.querySelectorAll("button")].find(b => b.textContent === "기본값") as HTMLButtonElement);
        await settle();
        expect(reviewBtn.getAttribute("aria-disabled")).toBe("true");
        panel.dispose?.();
    });

    it("home #1, #2 & forced-colors CSS contracts (arrange.ts, tiles.css, contrast.css)", async () => {
        setupDom();
        const tilesCss = readFileSync(resolve(process.cwd(),"web/home/tiles.css"),"utf8");
        const contrastCss = readFileSync(resolve(process.cwd(),"web/ui/contrast.css"),"utf8");
        expect(tilesCss).toContain("flex-wrap:wrap");
        expect(tilesCss).toContain(".tiles-bar .ui-actions>.ui-button.quiet:first-child{margin-left:0}");
        expect(tilesCss).toContain(".tiles-said{flex:1 1 0;min-width:0");
        for (const selector of [".tile",".tiles-bar",".tile-sizes",".home-ring",".piece-chart>i"]) {
            expect(contrastCss).toContain(selector);
        }

        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{request:vi.fn(async () => ({})),onEvents:() => () => undefined} as unknown as App,store:{home:() => ({elsewhere:[]}),setHome:() => undefined} as never} as never);
        const {editTiles} = await import("../../web/home/arrange.js");
        const pageEl = document.createElement("div");
        const board = document.createElement("div");
        const t1 = document.createElement("div");
        const t2 = document.createElement("div");
        board.append(t1,t2);
        pageEl.append(board);
        document.body.append(pageEl);

        let curDoc = {schemaVersion:1,id:"h1",columns:12,widgets:[],home:{order:["a","b"],hidden:[],sizes:{}}};
        const tileList = () => {
            const byId: Record<string,{id: string; title: string; element: HTMLElement; size: "small"; kind: {sizes: ("small" | "medium" | "large")[]}}> = {
                a:{id:"a",title:"첫째",element:t1,size:"small",kind:{sizes:["small","medium","large"]}},
                b:{id:"b",title:"둘째",element:t2,size:"small",kind:{sizes:["small","medium","large"]}},
            };
            return curDoc.home.order.map(id => byId[id]);
        };
        const ac = new AbortController();
        const doneEdit = editTiles({
            app:{} as App,
            page:pageEl,
            board,
            chosen:{id:"h1",revision:1,builtin:false,doc:curDoc} as never,
            catalog:() => ({widgets:[],panels:[]}) as never,
            signal:ac.signal,
            tiles:tileList as never,
            doc:() => curDoc as never,
            change:((next: typeof curDoc) => { curDoc = next; }) as never,
        });
        const cover = byClass(t1,"tile-cover")!;

        const keyEv = (extra: Record<string,unknown>) => {
            const ev = Object.assign(new Event("keydown",{cancelable:true}),{key:"ArrowRight",...extra});
            Object.defineProperty(ev,"target",{value:cover,configurable:true});
            return ev;
        };
        for (const mod of [{altKey:true},{ctrlKey:true},{metaKey:true},{isComposing:true},{keyCode:229}]) {
            const ev = keyEv(mod);
            cover.dispatchEvent(ev);
            expect(ev.defaultPrevented).toBe(false);
            expect(curDoc.home.order).toEqual(["a","b"]);
        }
        const plainEv = keyEv({});
        cover.dispatchEvent(plainEv);
        expect(plainEv.defaultPrevented).toBe(true);
        expect(curDoc.home.order).toEqual(["b","a"]);
        ac.abort();
        await doneEdit;
    });

    it("tasks #1 & #2 (tasks/item.ts & actions.ts): queued 맡기기 skips done task, and actions.edit aborts cleanly on dispose", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mountItem} = await import("../../web/tasks/item.js");

        const task1 = {id:"t1",project:"p1",title:"할 일",state:"todo" as const,revision:1,steps:[{id:"s1",title:"단계",done:false}],shown:{state:"todo" as const},pieces:[],log:[]};
        let curTask: typeof task1 = task1;
        let resolveDone!: (v: unknown) => void;
        let taskGiveCalls = 0;
        let changeMode: "hold-done" | "changed" | "ok" = "hold-done";
        const readSignals: (AbortSignal | undefined)[] = [];
        let holdTakeOverRead = false;
        let rejectTakeOverRead!: (e: unknown) => void;
        const app = {
            request:vi.fn((action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "taskList") return Promise.resolve({tasks:[curTask]});
                if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"가게"}]});
                if (action === "taskRead") {
                    readSignals.push(signal);
                    if (holdTakeOverRead) return new Promise((_,reject) => { rejectTakeOverRead = reject; });
                    return Promise.resolve({task:curTask});
                }
                if (action === "taskChange") {
                    if (changeMode === "hold-done") return new Promise(r => { resolveDone = r; });
                    if (changeMode === "changed") return Promise.reject(new RequestError("changed","바뀜",undefined,{kind:"state"}));
                    return Promise.resolve({task:{...curTask,revision:curTask.revision + 1}});
                }
                if (action === "taskGive") { taskGiveCalls++; return Promise.resolve({}); }
                if (action === "liveList") return Promise.resolve({screens:[]});
                if (action === "sessionList") return Promise.resolve({sessions:[]});
                return Promise.resolve({});
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({
            app:app as unknown as App,
            store:{projects:() => [{id:"p1",name:"가게",checkouts:[]}],project:() => ({id:"p1",name:"가게",checkouts:[]}),sessions:() => [],on:() => () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const item = mountItem(root,app as unknown as App,() => undefined);
        item.setVisible(true);
        item.show("t1");
        await settle();

        // #1: open menu -> click "완료로 표시" (held) -> click "맡기기" while in flight -> resolve done -> 0 taskGive calls!
        const menuBtn = [...root.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "작업 메뉴") as HTMLButtonElement & {popoverTargetElement: StandInElement & {showPopover: () => void}};
        menuBtn.popoverTargetElement.showPopover();
        const doneItem = [...menuBtn.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent.includes("완료로 표시")) as unknown as HTMLButtonElement;
        click(doneItem);
        await settle();
        const giveBtn = [...root.querySelectorAll("button")].find(b => b.textContent === "맡기기") as HTMLButtonElement;
        click(giveBtn);
        curTask = {...task1,revision:2,state:"done" as never,shown:{state:"done" as never}};
        resolveDone({task:curTask});
        await settle();
        expect(taskGiveCalls).toBe(0);
        expect(app.failed).not.toHaveBeenCalled();

        // #2 & Cold-Eyes Wave C #1: open 수정 dialog -> edit title -> trigger changed -> hold takeOver taskRead -> dispose() aborts signal, closes dialog via leftFor, and PRESERVES unsaved title draft!
        changeMode = "changed";
        holdTakeOverRead = true;
        menuBtn.popoverTargetElement.showPopover();
        const editItem = [...menuBtn.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent.includes("수정")) as unknown as HTMLButtonElement;
        click(editItem);
        await settle();
        const dlg = document.body.querySelector("dialog")!;
        expect(dlg.getAttribute("open")).toBe("");
        const titleInput = dlg.querySelector("input") as HTMLInputElement;
        titleInput.value = "미저장 수정 제목";
        titleInput.dispatchEvent(new Event("input"));
        dlg.querySelector("form")!.dispatchEvent(new Event("submit"));
        await settle();
        const takeOverSig = readSignals.at(-1);
        expect(takeOverSig).toBeTruthy();
        expect(takeOverSig!.aborted).toBe(false);
        item.dispose();
        expect(takeOverSig!.aborted).toBe(true);
        rejectTakeOverRead(new RequestError("aborted","취소"));
        await settle();
        expect(document.body.querySelector("dialog")).toBeNull();

        // Re-opening 수정 on the same task must restore the unsaved draft preserved by form.ts leave() (leftFor)!
        holdTakeOverRead = false;
        const root2 = document.createElement("div");
        document.body.append(root2);
        const item2 = mountItem(root2,app as unknown as App,() => undefined);
        item2.setVisible(true);
        item2.show("t1");
        await settle();
        const menuBtn2 = [...root2.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "작업 메뉴") as HTMLButtonElement & {popoverTargetElement: StandInElement & {showPopover: () => void}};
        menuBtn2.popoverTargetElement.showPopover();
        const editItem2 = [...menuBtn2.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent.includes("수정")) as unknown as HTMLButtonElement;
        click(editItem2);
        await settle();
        const dlg2 = document.body.querySelector("dialog")!;
        expect((dlg2.querySelector("input") as HTMLInputElement).value).toBe("미저장 수정 제목");
        item2.dispose();

        // Cold-Eyes Round-2 Wave C #1: switching from t1 to t2 (done, higher rev) while 맡기기 for t1 is queued must NOT poison latest["t1"] with t2 or call taskGive on t2!
        const t1Start = {id:"t1",project:"p1",title:"작업 하나",state:"todo" as const,revision:1,steps:[],shown:{state:"todo" as const},pieces:[],log:[]};
        const t2Done = {id:"t2",project:"p1",title:"다른 작업 둘",state:"done" as const,revision:5,steps:[],shown:{state:"done" as const},pieces:[],log:[]};
        let t1Cur: typeof t1Start = t1Start;
        let resolveT1Done!: (v: unknown) => void;
        let giveTargets: string[] = [];
        const appCross = {
            request:vi.fn((action: string, params?: {id?: string}) => {
                if (action === "taskList") return Promise.resolve({tasks:[t1Cur,t2Done]});
                if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"가게"}]});
                if (action === "taskRead") return Promise.resolve({task:params?.id === "t2" ? t2Done : t1Cur});
                if (action === "taskChange") return new Promise(r => { resolveT1Done = r; });
                if (action === "taskGive") { giveTargets.push(String(params?.id)); return Promise.resolve({}); }
                if (action === "liveList") return Promise.resolve({screens:[]});
                if (action === "sessionList") return Promise.resolve({sessions:[]});
                return Promise.resolve({});
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(appCross.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({
            app:appCross as unknown as App,
            store:{projects:() => [{id:"p1",name:"가게",checkouts:[]}],project:() => ({id:"p1",name:"가게",checkouts:[]}),sessions:() => [],on:() => () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);
        const root3 = document.createElement("div");
        document.body.append(root3);
        const item3 = mountItem(root3,appCross as unknown as App,() => undefined);
        item3.setVisible(true);
        item3.show("t1");
        await settle();
        const m3 = [...root3.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "작업 메뉴") as HTMLButtonElement & {popoverTargetElement: StandInElement & {showPopover: () => void}};
        m3.popoverTargetElement.showPopover();
        click([...m3.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent.includes("완료로 표시")) as unknown as HTMLButtonElement);
        await settle();
        click([...root3.querySelectorAll("button")].find(b => b.textContent === "맡기기") as HTMLButtonElement);
        // Switch view to t2 while t1's taskChange & queued 맡기기 are in flight:
        item3.show("t2");
        await settle();
        expect(root3.textContent).toContain("다른 작업 둘");
        t1Cur = {...t1Start,revision:2,state:"done" as never,shown:{state:"done" as never}};
        resolveT1Done({task:t1Cur});
        await settle();
        expect(giveTargets).toEqual([]);
        // Returning to t1 must still show t1's own title ("작업 하나"), NEVER t2's title ("다른 작업 둘")!
        item3.show("t1");
        await settle();
        expect(root3.textContent).toContain("작업 하나");
        expect(root3.textContent).not.toContain("다른 작업 둘");
        item3.dispose();
    });

    it("automation #1 & #3 (editor.ts & flow.ts): plugin-list button keeps .ui-label, and flowView reloads skills on project change without stale overwrite", async () => {
        setupDom();
        const {visualEditor} = await import("../../web/automation/editor.js");
        const {flowView} = await import("../../web/automation/flow.js");

        let resolvedLabel = "ch1";
        let finishRead!: () => void;
        const host = document.createElement("div");
        const def = {
            trigger:{type:"manual",settings:{}},
            limit:3,
            steps:[{id:"s1",type:"plug.send",input:{channel:"ch1"}}],
        };
        const catalog = {
            triggers:[{id:"manual",title:"직접",input:{properties:{}}}],
            events:[],
            operations:[{
                id:"plug.send",title:"보내기",effect:"write" as const,
                input:{properties:{channel:{type:"string",title:"채널","x-ccc-choices":"plug/channels"}}},
                output:{},
            }],
            names:{
                of:(_list: string, _g: unknown, v: string) => resolvedLabel === "ch1" ? v : resolvedLabel,
                read:() => new Promise<void>(r => { finishRead = r; }),
            },
        };
        const ed = visualEditor(host,def as never,{catalog:catalog as never,choices:{checkouts:[],repositories:[],profiles:[],accounts:[]},problems:[],formats:new Map(),changed:() => undefined});
        const pickBtn = byClass(host,"auto-pick") as HTMLButtonElement;
        expect(byClass(pickBtn,"ui-label")).toBeTruthy();
        resolvedLabel = "#일반";
        finishRead();
        await settle();
        expect(byClass(pickBtn,"ui-label")?.textContent).toBe("#일반");
        expect(pickBtn.getAttribute("aria-label")).toBe("채널: #일반");
        ed.dispose();

        const skillCalls: {project: string | undefined; resolve: (v: {plugin: string; skill: string; command: string; description: string}[]) => void}[] = [];
        const work = {
            name:"규칙",project:"p1" as string | undefined,problems:[],formats:new Map(),
            draft:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"j1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"실행",skill:{plugin:"plg",skill:"sk1"}}}]},
        };
        const bar = document.createElement("div");
        const flowCatalog = {
            triggers:[{id:"manual",title:"직접",input:{properties:{}}}],
            events:[],
            operations:[{id:"session.delegate",title:"AI 작업",effect:"write" as const,project:true,input:{properties:{prompt:{type:"string"}}},output:{}}],
        };
        const fv = flowView(work as never,bar,{
            catalog:flowCatalog as never,
            projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
            title:() => "직접",
            choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            crew:() => ({runtime:"claude",environment:"local"}),
            lacks:() => undefined,
            ran:() => false,
            keep:() => undefined,
            moved:() => undefined,
            apply:async () => undefined,
            attempt:async () => undefined,
            preview:() => undefined,
            history:() => undefined,
            advanced:() => undefined,
            open:() => undefined,
            failed:() => undefined,
            calm:(fn: () => void) => fn(),
            skills:(project: string | undefined) => new Promise(resolve => { skillCalls.push({project,resolve}); }),
        } as never);
        expect(skillCalls).toHaveLength(1);
        expect(skillCalls[0].project).toBe("p1");

        work.project = "p2";
        fv.renew();
        expect(skillCalls).toHaveLength(2);
        expect(skillCalls[1].project).toBe("p2");
        skillCalls[1].resolve([{plugin:"plg",skill:"sk1",command:"/plg:p2",description:"P2 설명"}]);
        await settle();
        expect(fv.root.textContent).toContain("P2 설명");
        skillCalls[0].resolve([{plugin:"plg",skill:"sk1",command:"/plg:p1",description:"P1 설명"}]);
        await settle();
        expect(fv.root.textContent).toContain("P2 설명");
        expect(fv.root.textContent).not.toContain("P1 설명");

        work.project = undefined;
        fv.renew();
        expect(skillCalls).toHaveLength(3);
        expect(skillCalls[2].project).toBeUndefined();
        skillCalls[2].resolve([{plugin:"plg",skill:"sk1",command:"/plg:all",description:"전체 설명"}]);
        await settle();
        fv.renew();
        expect(skillCalls).toHaveLength(3);
        fv.dispose();
    });

    it("automation #2 & #4 (automation/panel.ts): reread() updates problems on moved, and turnTo()/leave() confirms use question.next()", async () => {
        setupDom();
        vi.doMock("../../web/editor",() => { throw new Error("fallback to textarea"); });
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/automation/panel.js");

        let curProblems: {text: string; step?: string; warning?: boolean}[] = [];
        const confirmSignals: AbortSignal[] = [];
        const eventCbs: Record<string,(() => void)[]> = {};
        const baseRule = () => ({
            id:"r1",name:"규칙1",project:"p1",enabled:false,revision:1,active:0,problems:curProblems,
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"s1",type:"delay",input:{minutes:5}}]},
        });
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") return {triggers:[{id:"manual",title:"직접",input:{properties:{}}}],events:[],operations:[{id:"delay",title:"기다리기",effect:"read",input:{properties:{minutes:{type:"integer"}}},output:{}}]};
                if (action === "automationList") return {rules:[{id:"r1",name:"규칙1",project:"p1",enabled:false,revision:1,active:0}]};
                if (action === "automationRead") return baseRule();
                if (action === "automationChoices") return {checkouts:[],repositories:[],profiles:[],accounts:[]};
                if (action === "environmentList") return {effective:{environment:"local"}};
                if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
                if (action === "pluginAutomations") return {automations:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                return {};
            }),
            onEvents:vi.fn((names: string[], cb: () => void) => { for (const n of names) (eventCbs[n] ??= []).push(cb); return () => undefined; }),
            confirm:vi.fn(({signal}: {signal?: AbortSignal}) => {
                if (signal) confirmSignals.push(signal);
                return new Promise<boolean>(resolve => { signal?.addEventListener("abort",() => resolve(false),{once:true}); });
            }),
            failed:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [{id:"p1",name:"가게"}],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{automation:"r1"});
        panel.setVisible?.(true);
        await settle();

        // #2: automation.rules (debounced 300ms) -> reread() returns same revision/definition with new problem ("moved") -> .auto-problems updates!
        curProblems = [{text:"플러그인이 꺼져 있습니다."}];
        for (const cb of eventCbs["automation.rules"] ?? []) cb();
        await new Promise(r => setTimeout(r,360));
        expect(root.textContent).toContain("플러그인이 꺼져 있습니다.");

        // #4: code view -> invalid JSON -> click 블록 tab (turnTo confirm opens with question.next()) -> setVisible(false) aborts it!
        click([...root.querySelectorAll("button")].find(b => b.textContent === "고급") as HTMLButtonElement);
        await settle();
        click(byAll(root).find(e => e.getAttribute("role") === "tab" && e.textContent === "전체 코드") as unknown as HTMLButtonElement);
        await settle();
        const codeTa = root.querySelector("textarea") as HTMLTextAreaElement;
        codeTa.value = "{bad json";
        codeTa.dispatchEvent(new Event("input"));
        click(byAll(root).find(e => e.getAttribute("role") === "tab" && e.textContent === "블록") as unknown as HTMLButtonElement);
        await settle();
        expect(confirmSignals).toHaveLength(1);
        expect(confirmSignals[0].aborted).toBe(false);
        panel.setVisible?.(false);
        expect(confirmSignals[0].aborted).toBe(true);

        panel.setVisible?.(true);
        await settle();
        click(byAll(root).find(e => e.getAttribute("role") === "tab" && e.textContent === "블록") as unknown as HTMLButtonElement);
        await settle();
        expect(confirmSignals).toHaveLength(2);
        panel.setScope?.({automation:"r2"});
        await settle();
        expect(confirmSignals[1].aborted).toBe(true);
        expect(confirmSignals).toHaveLength(3);
        expect(confirmSignals[2].aborted).toBe(false);
        panel.setVisible?.(false);
        expect(confirmSignals[2].aborted).toBe(true);
        panel.dispose?.();
    });

    it("plugins #1 (plugins/view.ts): plugin.changed during initial load reloads v2 instead of sticking on v1, without crash-looping on crashed", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mountPluginView} = await import("../../web/plugins/view.js");

        let listMode: "fail" | "v1" | "v2" | "v3" | "crashed" = "fail";
        let openCalls: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        const eventCbs: ((events: {type: string; plugin?: string}[], gap?: boolean) => void)[] = [];
        const app = {
            request:vi.fn((action: string) => {
                if (action === "pluginList") {
                    if (listMode === "fail") return Promise.reject(new RequestError("offline","끊김"));
                    if (listMode === "crashed") return Promise.resolve({plugins:[{id:"plg",enabled:true,active:"v1",problem:{code:"activation-failed"},versions:[{revision:"v1",version:"1.0.0"}]}]});
                    if (listMode === "v1") return Promise.resolve({plugins:[{id:"plg",enabled:true,active:"v1",versions:[{revision:"v1",version:"1.0.0"}]}]});
                    if (listMode === "v3") return Promise.resolve({plugins:[{id:"plg",enabled:true,active:"v3",versions:[{revision:"v3",version:"3.0.0"}]}]});
                    return Promise.resolve({plugins:[{id:"plg",enabled:true,active:"v2",versions:[{revision:"v2",version:"2.0.0"}]}]});
                }
                if (action === "pluginOpen") return new Promise((resolve,reject) => { openCalls.push({resolve,reject}); });
                return Promise.resolve({});
            }),
            onEvents:vi.fn((_n: string[], cb: (events: {type: string; plugin?: string}[], gap?: boolean) => void) => { eventCbs.push(cb); return () => undefined; }),
            failed:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountPluginView(root,app as unknown as App,{plugin:"plg",view:"v",title:"플러그인"},{project:"p1"});
        panel.setVisible?.(true);
        await settle();
        expect(openCalls).toHaveLength(1);

        listMode = "v2";
        for (const cb of eventCbs) cb([{type:"plugin.changed",plugin:"plg"}],false);
        await settle();
        openCalls[0].resolve({revision:"v1",address:"http://127.0.0.1:1/v1",html:"<p>v1</p>",result:{}});
        await settle();
        expect(openCalls).toHaveLength(2);
        openCalls[1].resolve({revision:"v2",address:"http://127.0.0.1:1/v2",html:"<p>v2</p>",result:{}});
        await settle();
        panel.dispose?.();

        openCalls = [];
        eventCbs.length = 0;
        listMode = "fail";
        const root2 = document.createElement("div");
        document.body.append(root2);
        const panel2 = mountPluginView(root2,app as unknown as App,{plugin:"plg",view:"v",title:"플러그인"},{project:"p1"});
        panel2.setVisible?.(true);
        await settle();
        expect(openCalls).toHaveLength(1);
        listMode = "crashed";
        for (const cb of eventCbs) cb([{type:"plugin.changed",plugin:"plg"}],false);
        await settle();
        openCalls[0].reject(new RequestError("activation-failed","실패",undefined,{kind:"state"}));
        await settle();
        expect(openCalls).toHaveLength(1);
        panel2.dispose?.();

        // Case 3 (Cold-Eyes Wave C #5): plugin.changed arrives WHILE sayFarewell() awaits teardown -> !again skips mounting stale v2 and immediately reloads v3!
        openCalls = [];
        eventCbs.length = 0;
        listMode = "v1";
        const root3 = document.createElement("div");
        document.body.append(root3);
        const panel3 = mountPluginView(root3,app as unknown as App,{plugin:"plg",view:"v",title:"플러그인"},{project:"p1"});
        panel3.setVisible?.(true);
        await settle();
        expect(openCalls).toHaveLength(1);
        openCalls[0].resolve({revision:"v1",address:"http://127.0.0.1:1/v1",html:"<p>v1</p>",result:{}});
        await settle();
        const frame1 = root3.querySelector("iframe") as unknown as StandInElement & {contentWindow?: {postMessage: (m: unknown, o: string) => void}};
        const teardownIds: number[] = [];
        const cw = {postMessage:(m: unknown) => { const msg = m as {id?: number; method?: string}; if (msg.method === "ui/resource-teardown" && msg.id !== undefined) teardownIds.push(msg.id); }};
        frame1.contentWindow = cw;
        window.dispatchEvent(Object.assign(new Event("message"),{source:cw,origin:"http://127.0.0.1:1",data:{jsonrpc:"2.0",method:"ui/notifications/initialized"}}));
        await settle();
        // Trigger v2 load and resolve pluginOpen -> enters sayFarewell() waiting on teardown reply:
        listMode = "v2";
        for (const cb of eventCbs) cb([{type:"plugin.changed",plugin:"plg"}],false);
        await settle();
        expect(openCalls).toHaveLength(2);
        openCalls[1].resolve({revision:"v2",address:"http://127.0.0.1:1/v2",html:"<p>v2</p>",result:{}});
        await settle();
        expect(teardownIds).toHaveLength(1);
        // While sayFarewell() is pending, v3 arrives -> sets again = true!
        listMode = "v3";
        for (const cb of eventCbs) cb([{type:"plugin.changed",plugin:"plg"}],false);
        await settle();
        // Complete teardown -> must NOT mount stale v2 iframe, must open v3 immediately!
        window.dispatchEvent(Object.assign(new Event("message"),{source:cw,origin:"http://127.0.0.1:1",data:{jsonrpc:"2.0",id:teardownIds[0],result:{}}}));
        await settle();
        expect((root3.querySelector("iframe") as unknown as {src?: string})?.src).not.toBe("http://127.0.0.1:1/v2");
        expect(openCalls).toHaveLength(3);
        openCalls[2].resolve({revision:"v3",address:"http://127.0.0.1:1/v3",html:"<p>v3</p>",result:{}});
        await settle();
        // Complete v3's teardown handshake on still-mounted v1 frame so v3 mounts:
        expect(teardownIds).toHaveLength(2);
        window.dispatchEvent(Object.assign(new Event("message"),{source:cw,origin:"http://127.0.0.1:1",data:{jsonrpc:"2.0",id:teardownIds[1],result:{}}}));
        await settle();
        expect((root3.querySelector("iframe") as unknown as {src?: string})?.src).toBe("http://127.0.0.1:1/v3");
        panel3.dispose?.();
    });
});
