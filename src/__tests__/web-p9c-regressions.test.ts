import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { markdown } from "../../web/assistant/markdown.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 1500) {
    const end = Date.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (Date.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
    }
}

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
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
    const resizeCallbacks: Array<{cb: ResizeObserverCallback; disconnected: boolean}> = [];
    vi.stubGlobal("ResizeObserver",class {
        entry: {cb: ResizeObserverCallback; disconnected: boolean};
        constructor(cb: ResizeObserverCallback) {
            this.entry = {cb,disconnected:false};
            resizeCallbacks.push(this.entry);
        }
        observe() {}
        unobserve() {}
        disconnect() { this.entry.disconnected = true; }
    });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
    const win = Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800});
    vi.stubGlobal("window",win);
    vi.stubGlobal("addEventListener",win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener",win.removeEventListener.bind(win));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());

    const enhance = (el: StandInElement): StandInElement => {
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...new Set([...names(),...m])].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        Object.defineProperty(el,"nextSibling",{get() {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return null;
            const i = p.children.indexOf(el);
            return i >= 0 ? (p.children[i + 1] ?? null) : null;
        },configurable:true});
        (el as unknown as {value: string}).value = "";
        (el.style as unknown as {setProperty: (k: string, v: string) => void}).setProperty = (k,v) => { el.style[k] = v; };
        (el.style as unknown as {removeProperty: (k: string) => void}).removeProperty = k => { delete el.style[k]; };
        (el as unknown as {inert: boolean}).inert = false;
        (el as unknown as {open: boolean}).open = false;
        (el as unknown as {clientWidth: number}).clientWidth = 800;
        (el as unknown as {scrollHeight: number}).scrollHeight = 20;
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:0,top:0,right:100,bottom:30,width:100,height:30,x:0,y:0,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => { el.setAttribute("data-popover-open","1"); };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { el.removeAttribute("data-popover-open"); };
        (el as unknown as {showModal: () => void}).showModal = () => {
            (el as unknown as {open: boolean}).open = true;
            el.setAttribute("open","");
            el.setAttribute("data-modal","1");
        };
        (el as unknown as {close: () => void}).close = () => {
            (el as unknown as {open: boolean}).open = false;
            el.removeAttribute("open");
            el.removeAttribute("data-modal");
            el.dispatchEvent(new Event("close"));
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {scrollTo: () => void}).scrollTo = vi.fn();
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
            el.children.unshift(...nodes);
        };
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(el,ev);
            return res;
        };
        (el as unknown as {click: () => void}).click = () => {
            const ev = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            if (!ev.defaultPrevented && el.tag === "button" && (el as unknown as {type?: string}).type === "submit") {
                let cur: StandInElement | undefined = el;
                while (cur) {
                    if (cur.tag === "form") { cur.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); break; }
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
            }
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => sel.split(",").map(s => s.trim()).some(part => {
            if (part === ":popover-open") return el.getAttribute("data-popover-open") === "1";
            if (part === "dialog[open]") return el.tag === "dialog" && el.getAttribute("open") !== null;
            if (part === "dialog:modal") return el.tag === "dialog" && el.getAttribute("data-modal") === "1";
            if (part.startsWith(".")) return el.className.split(/\s+/).includes(part.slice(1));
            const attrMatch = /^([a-z0-9-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(part);
            if (attrMatch) {
                const [,tag,attr,val] = attrMatch;
                if (tag && el.tag !== tag) return false;
                if (attr.startsWith("data-")) {
                    const key = attr.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase());
                    if (el.dataset[key] !== undefined) return val === undefined ? true : el.dataset[key] === val;
                }
                return val === undefined ? el.hasAttribute(attr) : el.getAttribute(attr) === val;
            }
            return el.tag === part || origMatches(part);
        });
        el.closest = (sel: string): StandInElement | null => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.matches(sel)) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return null;
        };
        el.querySelectorAll = (sel: string) => {
            const found: StandInElement[] = [];
            const walk = (n: StandInElement) => { for (const c of n.children) if (c instanceof StandInElement) { if (c.matches(sel)) found.push(c); walk(c); } };
            walk(el);
            return found;
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        return el;
    };
    enhance(body);
    enhance(htmlEl);
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    const baseCreateNS = document.createElementNS;
    vi.spyOn(document,"createElementNS").mockImplementation(((ns: string, tag: string) => enhance(baseCreateNS(ns,tag) as unknown as StandInElement) as unknown as Element) as typeof document.createElementNS);
    return {body,resizeCallbacks};
}

describe("Pass-9 Wave P9-C regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("tasks #4: markdown() renders .talk-table with tabIndex=0, role=region, aria-label=표", () => {
        setupDom();
        const nodes = markdown("| A | B |\n|---|---|\n| 1 | 2 |");
        const wrap = inPage(nodes[0] as unknown as HTMLElement);
        expect(wrap.className).toBe("talk-table");
        expect((wrap as unknown as {tabIndex: number}).tabIndex).toBe(0);
        expect(wrap.getAttribute("role")).toBe("region");
        expect(wrap.getAttribute("aria-label")).toBe("표");
    });

    it("assistant #3 & #4: IME composition defers cross-tab drafts on composer & cards, and trailing hidden work entries omit dangling new divider", async () => {
        const {body} = setupDom();
        const leftListeners = new Set<() => void>();
        const leftValues = new Map<string,unknown[]>();
        const keepSpy = vi.fn();
        vi.doMock("../../web/app/written",() => ({
            keep:keepSpy,
            leave:vi.fn(),
            take:(k: string) => { const v = leftValues.get(k) ?? []; leftValues.delete(k); return v; },
            onLeft:(fn: () => void) => { leftListeners.add(fn); return () => leftListeners.delete(fn); },
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => true,
            settled:async () => undefined,
        }));

        const baseAnswer = {
            agreed:true,
            status:{state:"idle"},
            working:0,
            missed:{done:0,attention:0,questions:0,answers:0},
            seen:"e1",
            entries:[
                {id:"e1",kind:"report",at:1,project:"p",session:"s1",state:"done",text:"첫 완료 보고"},
                // Trailing work entry hidden because its session s1 already has a done report e1 and is no longer doing/attention:
                {id:"e2",kind:"work",at:2,project:"p",session:"s1",what:"started",text:"작업 보고"},
            ],
            more:false,
            work:{s1:{state:"done",project:"p",session:"s1"}},
            rules:{},
        };
        let currentAnswer: Record<string,unknown> = baseAnswer;
        let onEv: (() => void) | undefined;
        const app: App = {
            request:vi.fn(async (action: string) => action === "assistantRead" ? currentAnswer : action === "projectList" ? {projects:[]} : {}) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((_e,fn) => { onEv = () => fn([],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{on:() => () => undefined,projects:() => [],sessions:() => [],session:() => undefined},
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app);
        panel.setVisible(true);
        await waitUntil(() => expect(root.textContent).toContain("첫 완료 보고"));

        // assistant #4: trailing hidden work entry after seen e1 must NOT render dangling "여기부터 새 소식"
        expect(root.textContent).not.toContain("여기부터 새 소식");

        // Now add a visible entry after seen e1 -> divider DOES render!
        currentAnswer = {
            ...baseAnswer,
            entries:[
                ...baseAnswer.entries,
                {id:"e3",kind:"answer",at:3,text:"새 답변"},
            ],
        };
        onEv?.();
        await waitUntil(() => expect(root.textContent).toContain("새 답변"));
        expect(root.textContent).toContain("여기부터 새 소식");

        // assistant #3 (composer): compositionstart defers cross-tab draft recovery until compositionend!
        const field = root.querySelector("textarea") as unknown as StandInElement & {value: string};
        field.value = "한";
        field.dispatchEvent(new Event("compositionstart"));
        leftValues.set("assistant",[{draft:"다른 탭 글",own:[]}]);
        for (const fn of leftListeners) fn();
        expect(field.value).toBe("한");
        field.value = "한글";
        field.dispatchEvent(new Event("compositionend"));
        expect(field.value).toContain("다른 탭 글");
        expect(field.value).toContain("한글");

        // assistant #3 (question card): compositionstart defers cross-tab answer draft without tearing down textarea!
        currentAnswer = {
            ...currentAnswer,
            entries:[
                {id:"q1",kind:"question",at:4,text:"어떻게 할까요?",choices:["예"]},
            ],
        };
        onEv?.();
        await waitUntil(() => expect(root.all.find(e => e.dataset.entry === "q1")?.querySelector("textarea")).toBeTruthy());
        const logEl = root.querySelector(".talk-log")!;
        const cardTa = root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea") as unknown as StandInElement & {value: string};
        cardTa.value = "가";
        const cStart = new Event("compositionstart",{bubbles:true});
        Object.defineProperty(cStart,"target",{value:cardTa});
        logEl.dispatchEvent(cStart);
        leftValues.set("assistant-answer q1",["이전 탭 답변"]);
        for (const fn of leftListeners) fn();
        // Same DOM node preserved, value untouched during IME composition!
        expect(root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea")).toBe(cardTa);
        expect(cardTa.value).toBe("가");
        cardTa.value = "가나";
        const cEnd = new Event("compositionend",{bubbles:true});
        Object.defineProperty(cEnd,"target",{value:cardTa});
        logEl.dispatchEvent(cEnd);
        expect(cardTa.value).toContain("이전 탭 답변");
        expect(cardTa.value).toContain("가나");

        // Cold-Eyes P9-C #1: compositionend firing AFTER answered() must NOT resurrect stale draft in written!
        const cStart2 = new Event("compositionstart",{bubbles:true});
        Object.defineProperty(cStart2,"target",{value:cardTa});
        logEl.dispatchEvent(cStart2);
        cardTa.value = "이미 답한 글";
        const yesBtn = root.all.find(e => e.dataset.entry === "q1")!.querySelectorAll("button").find(b => b.textContent === "예")! as unknown as {click(): void};
        yesBtn.click();
        await waitUntil(() => expect(app.request).toHaveBeenCalledWith("assistantAnswer",expect.objectContaining({question:"q1"})));
        keepSpy.mockClear();
        const cEnd2 = new Event("compositionend",{bubbles:true});
        Object.defineProperty(cEnd2,"target",{value:cardTa});
        logEl.dispatchEvent(cEnd2);
        expect(keepSpy.mock.calls.some(([k]) => k === "assistant-answer q1")).toBe(false);
        panel.dispose();
    });

    it("threads #2: waysOn copy-continue rejecting after dispose() does not call app.failed", async () => {
        const {body} = setupDom();
        let rejectStart!: (err: unknown) => void;
        const failed = vi.fn();
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "threadRead") return {
                    threads:[{id:"th-open",title:"열린 스레드",tool:"claude",at:1,state:"resting",runs:false,open:true,talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c1"}}],
                    turns:0,stopped:false,most:3,decisions:[],
                };
                if (action === "threadTalk") return {entries:[],more:false,readable:true};
                if (action === "environmentList") return {environments:[{id:"local",title:"이 컴퓨터",source:"local",prepares:false}],profiles:["default"],standard:{environment:"local",profile:"default"},project:null,effective:{environment:"local",profile:"default"}};
                if (action === "environmentReady") return {ready:true};
                if (action === "sessionStart") return new Promise((_,rej) => { rejectStart = rej; });
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed,
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{
                projects:() => [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]}],
                project:() => ({id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]}),
                sessions:() => [],
                session:() => undefined,
                view:() => ({project:"p"}),
                visits:() => 0,
                options:() => ({defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}),
                add:vi.fn(),
                loadSessions:vi.fn(async () => undefined),
                on:() => () => undefined,
            },
            connection:{request:app.request,reachable:async () => true,online:() => true,onChange:() => () => undefined},
            terminal:{client:"c"},
        } as unknown as Parameters<typeof setPage>[0]);

        const {createProjectTalk} = await import("../../web/threads/view.js");
        const view = createProjectTalk(app,() => document.createElement("div"));
        body.append(inPage(view.root));
        view.setVisible(true);
        view.show({id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]} as never,true);
        const clickBtn = (el: StandInElement) => (el as unknown as {click(): void}).click();
        await waitUntil(() => expect(inPage(view.root).all.find(e => e.dataset.thread === "th-open")).toBeTruthy());
        clickBtn(inPage(view.root).all.find(e => e.dataset.thread === "th-open")!);
        await waitUntil(() => expect(inPage(view.root).querySelectorAll("button").some(b => b.textContent === "사본으로 이어가기")).toBe(true));
        clickBtn(inPage(view.root).querySelectorAll("button").find(b => b.textContent === "사본으로 이어가기")!);
        await waitUntil(() => expect(rejectStart).toBeDefined());
        view.dispose();
        rejectStart(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle();
        expect(failed).not.toHaveBeenCalled();
    });

    it("home #2: mountMaking blocks concurrent 버리기/고치기 while 홈에 추가 is in flight and awaits remove()", async () => {
        const {body} = setupDom();
        let releaseReplace!: () => void;
        let removeResolved = false;
        let releaseRemove!: () => void;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "appletSetupState") return {state:"completed",draft:{name:"매일 요약",icon:"spark",project:"p",work:{task:"요약"},inputs:[]}};
                if (action === "appletCreate") return {id:"app-1"};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;

        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined,session:() => undefined},
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mountMaking} = await import("../../web/applet/make.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const removeSpy = vi.fn(() => new Promise<void>(res => { releaseRemove = () => { removeResolved = true; res(); }; }));
        const making = mountMaking(root as unknown as HTMLElement,app,{project:"p",session:"s1",text:"매일 요약"},{
            replace:() => new Promise(res => { releaseReplace = () => res(undefined); }),
            remove:removeSpy,
        });
        making.setVisible(true);
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => b.textContent === "홈에 추가")).toBe(true));

        const clickBtn = (el: StandInElement) => (el as unknown as {click(): void}).click();
        const addBtn = root.querySelectorAll("button").find(b => b.textContent === "홈에 추가")!;
        const dropBtn = root.querySelectorAll("button").find(b => b.textContent === "버리기")!;
        const editBtn = root.querySelectorAll("button").find(b => b.textContent === "고치기")!;

        // Click "홈에 추가" -> blocks "버리기" and "고치기" while in flight!
        clickBtn(addBtn);
        await waitUntil(() => expect(releaseReplace).toBeDefined());
        expect(dropBtn.getAttribute("aria-disabled")).toBe("true");
        expect(editBtn.getAttribute("aria-disabled")).toBe("true");
        clickBtn(dropBtn);
        expect(removeSpy).not.toHaveBeenCalled();

        releaseReplace();
        await settle();
        expect(dropBtn.getAttribute("aria-disabled")).toBeNull();

        // Clicking "버리기" awaits remove() while locking "홈에 추가"!
        clickBtn(dropBtn);
        await waitUntil(() => expect(removeSpy).toHaveBeenCalledTimes(1));
        expect(addBtn.getAttribute("aria-disabled")).toBe("true");
        expect(removeResolved).toBe(false);
        releaseRemove();
        await settle();
        expect(removeResolved).toBe(true);
        making.dispose();
    });

    it("home #8 & #9: todo.ts aborts open dialog on dispose and edit.ts toggles .dash-narrow below 700px and disconnects ResizeObserver", async () => {
        const {body,resizeCallbacks} = setupDom();
        const sampleDoc = {schemaVersion:1 as const,id:"one",title:"홈",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "taskList") return {tasks:[]};
                if (action === "dashboardList") return {items:[{id:"one",revision:1,builtin:false,doc:sampleDoc}],selected:"one"};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{on:() => () => undefined,home:() => ({id:"one",title:"홈",elsewhere:[]}),setHome:vi.fn(),projects:() => [{id:"p",name:"가게"}],sessions:() => [],session:() => undefined},
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        // home #8: todo.ts closes open "할 일 추가" dialog on dispose()!
        const {mount:mountTodo} = await import("../../web/home/todo.js");
        const todoRoot = inPage(document.createElement("div"));
        body.append(todoRoot);
        const todo = mountTodo(todoRoot as unknown as HTMLElement,app);
        todo.setVisible(true);
        await waitUntil(() => expect(todoRoot.querySelectorAll("button").some(b => b.getAttribute("aria-label") === "할 일 추가")).toBe(true));
        (todoRoot.querySelectorAll("button").find(b => b.getAttribute("aria-label") === "할 일 추가")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(body.querySelectorAll("dialog[open]").length).toBe(1));
        todo.dispose();
        await settle();
        expect(body.querySelectorAll("dialog[open]").length).toBe(0);

        // home #9: edit.ts toggles .dash-narrow when width < 700 and removes at >= 700, disconnecting ResizeObserver on abort!
        const homeApp: App = app;
        const {editHome} = await import("../../web/home/edit.js");
        const hostEl = inPage(document.createElement("div"));
        const pageEl = inPage(document.createElement("div"));
        const footEl = inPage(document.createElement("div"));
        const boardEl = inPage(document.createElement("section"));
        const assistantEl = inPage(document.createElement("section"));
        (pageEl as unknown as {clientWidth: number}).clientWidth = 600;
        pageEl.append(assistantEl,boardEl);
        hostEl.append(pageEl,footEl);
        body.append(hostEl);

        const ac = new AbortController();
        const beforeObs = resizeCallbacks.length;
        const doneEdit = editHome({
            app:homeApp,
            page:pageEl as unknown as HTMLElement,
            foot:footEl as unknown as HTMLElement,
            parts:[
                {id:"assistant",title:"메인 에이전트",element:assistantEl as unknown as HTMLElement,panel:{setVisible() {},dispose() {}}} as never,
                {id:"board",title:"보드",element:boardEl as unknown as HTMLElement,panel:{setVisible() {},dispose() {}}} as never,
            ],
            signal:ac.signal,
            saved:async () => undefined,
        });
        await waitUntil(() => expect(pageEl.querySelector(".home-grid")).toBeTruthy());
        const ownEl = pageEl.querySelector(".home-grid")!;
        (ownEl as unknown as {clientWidth: number}).clientWidth = 600;
        expect(resizeCallbacks.length).toBeGreaterThan(beforeObs);
        resizeCallbacks.at(-1)!.cb([],{} as ResizeObserver);
        expect((ownEl.className || "").split(/\s+/).includes("dash-narrow")).toBe(true);

        // Resize to >= 700 -> removes .dash-narrow!
        (ownEl as unknown as {clientWidth: number}).clientWidth = 900;
        resizeCallbacks.at(-1)!.cb([],{} as ResizeObserver);
        expect((ownEl.className || "").split(/\s+/).includes("dash-narrow")).toBe(false);

        // Abort editor -> disconnects ResizeObserver cleanly!
        ac.abort();
        await doneEdit;
        expect(resizeCallbacks.at(-1)!.disconnected).toBe(true);
    });
});
