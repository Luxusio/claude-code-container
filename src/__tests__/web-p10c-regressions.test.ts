import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 2000) {
    const end = performance.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (performance.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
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
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("MutationObserver",class {
        observe() {}
        disconnect() {}
    });
    vi.stubGlobal("ResizeObserver",class {
        observe() {}
        disconnect() {}
    });
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("location",{origin:"http://localhost",pathname:"/",hash:"",href:"http://localhost/"});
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
        Object.defineProperty(el,"firstElementChild",{get:() => el.children.find(c => c instanceof StandInElement) ?? null,configurable:true});
        Object.defineProperty(el,"childElementCount",{get:() => el.children.filter(c => c instanceof StandInElement).length,configurable:true});
        (el as unknown as {value: string}).value = "";
        (el as unknown as {checked: boolean}).checked = false;
        (el as unknown as {disabled: boolean}).disabled = false;
        (el as unknown as {inert: boolean}).inert = false;
        (el as unknown as {open: boolean}).open = false;
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {setSelectionRange: () => void}).setSelectionRange = () => undefined;
        (el as unknown as {compareDocumentPosition: () => number}).compareDocumentPosition = () => 0;
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:10,top:10,right:50,bottom:30,width:40,height:20,x:10,y:10,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const bt = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
            el.dispatchEvent(bt);
            if (bt.defaultPrevented) return;
            el.setAttribute("data-popover-open","1");
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (el.getAttribute("data-popover-open") !== "1") return;
            el.removeAttribute("data-popover-open");
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        };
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
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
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
            const target = (el as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (!ev.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled && el.getAttribute("aria-disabled") !== "true" && el.getAttribute("aria-busy") !== "true") {
                if (target.matches(":popover-open")) (target as unknown as {hidePopover(): void}).hidePopover();
                else (target as unknown as {showPopover(): void}).showPopover();
            }
            if (!ev.defaultPrevented && el.tag === "input" && (el as unknown as {type?: string}).type === "checkbox") {
                (el as unknown as {checked: boolean}).checked = !(el as unknown as {checked: boolean}).checked;
                el.dispatchEvent(new Event("change",{bubbles:true}));
            }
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
            if (part === ".ui-menu:popover-open") return el.className.split(/\s+/).includes("ui-menu") && el.getAttribute("data-popover-open") === "1";
            if (part.startsWith(".")) return el.className.split(/\s+/).includes(part.slice(1));
            const attrMatch = /^([a-z0-9-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(part);
            if (attrMatch) {
                const [,tag,attr,val] = attrMatch;
                if (tag && el.tag !== tag) return false;
                if (attr.startsWith("data-")) {
                    const dk = attr.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase());
                    const dv = el.dataset[dk] ?? el.getAttribute(attr);
                    return val === undefined ? dv !== undefined && dv !== null : dv === val;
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
            const walk = (node: StandInElement) => {
                for (const c of node.children) if (c instanceof StandInElement) {
                    if (c.matches(sel)) found.push(c);
                    walk(c);
                }
            };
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
    return {body,win};
}

describe("Pass-10 Wave P10-C regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("tasks #1, #2, #3, #4 & #5: cross-tab IME draft sync, queued edit rebase, mergedTask on failed refresh, optionsMenu close on delete, and remove abort signal", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const leftListeners = new Set<() => void>();
        const leftValues = new Map<string,unknown[]>();
        vi.doMock("../../web/app/written",() => ({
            keep:vi.fn(),
            leave:vi.fn(),
            take:(k: string) => { const v = leftValues.get(k) ?? []; leftValues.delete(k); return v; },
            onLeft:(fn: () => void) => { leftListeners.add(fn); return () => leftListeners.delete(fn); },
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => true,
            settled:async () => undefined,
        }));

        let t1 = {id:"t1",project:"p",title:"원래 작업",revision:1,state:"todo",steps:[{id:"s1",title:"단계 1",done:false}],changed:1,log:[],pieces:[],shown:{state:"todo"},session:"s1"};
        let failRead = false, deletedTask = false;
        let releaseTick!: () => void;
        let onTaskEv: (() => void) | undefined;
        let confirmSignal: AbortSignal | undefined;
        let resolveConfirm!: (v: boolean) => void;
        const changeCalls: Array<{revision: number; title?: string; state?: string; steps?: {id?: string; title: string; done?: boolean}[]}> = [];

        const app: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "taskList") return {tasks:deletedTask ? [] : [t1]};
                if (action === "taskRead") {
                    if (failRead) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return deletedTask ? {} : {task:t1};
                }
                if (action === "taskChange") {
                    const p = params as {revision: number; title?: string; state?: string; steps?: {id?: string; title: string; done?: boolean}[]};
                    changeCalls.push(p);
                    if (p.steps && !p.title) {
                        return new Promise(res => {
                            releaseTick = () => {
                                t1 = {...t1,revision:2,steps:[{id:"s1",title:"단계 1",done:true}]};
                                res({task:t1});
                            };
                        });
                    }
                    if (p.title) {
                        t1 = {...t1,revision:p.revision + 1,title:p.title,steps:(p.steps ?? []).map((s,i) => ({id:s.id ?? "n" + i,title:s.title,done:!!s.done}))};
                        return {task:t1};
                    }
                    if (p.state === "done") {
                        t1 = {...t1,revision:p.revision + 1,state:"done",shown:{state:"done"}};
                        return {task:t1};
                    }
                    return {task:t1};
                }
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "inboxList") return {notices:[]};
                if (action === "sessionList") return {sessions:[{id:"s1",project:"p",title:"S1",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}}]};
                if (action === "liveList") return {screens:[]};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((events,fn) => { if (events.some(e => e.startsWith("task"))) onTaskEv = () => fn([{type:"task.changed",sequence:1,at:1}],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),
            confirm:vi.fn((q: {signal?: AbortSignal}) => { confirmSignal = q.signal; return new Promise<boolean>(res => { resolveConfirm = res; }); }),
            select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const {mountItem} = await import("../../web/tasks/item.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const item = mountItem(root as unknown as HTMLElement,app,vi.fn());
        item.setVisible(true);
        item.show("t1");
        await waitUntil(() => expect(root.querySelector("h2")?.textContent).toBe("원래 작업"));

        // tasks #1: cross-tab draft merges into non-empty composer AND defers during IME composition!
        const composer = root.querySelector("textarea") as unknown as StandInElement & {value: string};
        composer.value = "로컬";
        composer.dispatchEvent(new Event("input"));
        leftValues.set("task t1",["다른 탭"]);
        for (const fn of leftListeners) fn();
        expect(composer.value).toBe("다른 탭\n\n로컬");

        composer.dispatchEvent(new Event("compositionstart"));
        composer.value = "한";
        leftValues.set("task t1",["또 다른 탭"]);
        for (const fn of leftListeners) fn();
        expect(composer.value).toBe("한");
        composer.value = "한글";
        composer.dispatchEvent(new Event("compositionend"));
        expect(composer.value).toBe("또 다른 탭\n\n한글");

        // tasks #2: queue step tick (rev 1 -> rev 2, done=true) -> open 수정 and save -> rebases to rev 2 and preserves s1.done=true!
        const stepBox = root.all.find(e => e.dataset.key === "step-s1")! as unknown as StandInElement & {checked: boolean};
        stepBox.checked = true;
        stepBox.dispatchEvent(new Event("change",{bubbles:true}));
        await waitUntil(() => expect(releaseTick).toBeDefined());

        const menuBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "작업 메뉴")! as unknown as StandInElement & {click(): void};
        menuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "수정")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "수정")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(body.querySelector("dialog[open]")).toBeTruthy());
        const dlg = body.querySelector("dialog[open]")!;
        const titleInp = dlg.querySelector("input") as unknown as StandInElement & {value: string};
        titleInp.value = "고친 작업";
        titleInp.dispatchEvent(new Event("input"));
        (dlg.querySelectorAll("button").find(b => b.textContent === "저장")! as unknown as {click(): void}).click();
        releaseTick();
        await waitUntil(() => expect(changeCalls.length).toBe(2));
        expect(changeCalls[1].revision).toBe(2);
        expect(changeCalls[1].steps?.[0]?.done).toBe(true);
        await waitUntil(() => expect(menuBtn.getAttribute("aria-busy")).toBeNull());

        // tasks #3: 완료로 표시 succeeds with {task: rev 4, state:"done"} while follow-up taskRead fails -> meta shows 완료 immediately!
        failRead = true;
        menuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "완료로 표시")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "완료로 표시")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(root.textContent).toContain("완료"));
        await waitUntil(() => expect(menuBtn.getAttribute("aria-busy")).toBeNull());

        // tasks #4: open 작업 메뉴 popover, delete task via task.changed -> popover hides automatically!
        failRead = false;
        menuBtn.click();
        await waitUntil(() => expect(body.querySelector(".ui-menu:popover-open")).toBeTruthy());
        deletedTask = true;
        onTaskEv?.();
        await waitUntil(() => expect(root.querySelector("h2")?.textContent).toBe("삭제된 작업입니다"));
        expect(body.querySelector(".ui-menu:popover-open")).toBeNull();

        // tasks #5: remove() passes ending.signal to app.confirm and aborts on dispose()!
        deletedTask = false;
        onTaskEv?.();
        await waitUntil(() => expect(root.querySelector("h2")?.textContent).toBe("고친 작업"));
        menuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "삭제")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "삭제")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(confirmSignal).toBeDefined());
        expect(confirmSignal!.aborted).toBe(false);
        item.dispose();
        expect(confirmSignal!.aborted).toBe(true);
        resolveConfirm(false);
        vi.doUnmock("../../web/app/written");
    });

    it("automation #1, #2, #3 & #4: issue->manual strips issuePart, prepared guards unlisted project & inert move(), and flowView waits on pendingEnv", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");

        // automation #2 & #3: prepare() ignores unlisted ports.project and marks fields.inert during move()
        const {prepare} = await import("../../web/automation/prepared.js");
        const choicesAsked: Array<string | undefined> = [];
        let releaseP2!: () => void;
        const prepAc = new AbortController();
        const prepApp: App = {
            request:vi.fn(async () => ({})) as App["request"],
            change:vi.fn() as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:prepApp,store:{on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const prepDone = prepare({
            plugin:"p",id:"auto1",version:"1",title:"준비된 자동화",description:"",
            missing:[],
            blanks:[{id:"repo",title:"저장소",type:"repositories",optional:false}],
            draft:{trigger:{type:"manual",settings:{}},steps:[]},
        } as never,{
            app:prepApp,
            projects:[{id:"p1",name:"가게1"},{id:"p2",name:"가게2"}],
            project:"loose-unlisted",
            signal:prepAc.signal,
            choices:async proj => {
                choicesAsked.push(proj);
                if (proj === "p2") return new Promise(res => { releaseP2 = () => res({checkouts:[],repositories:[{id:"r2",label:"repo2"}],profiles:[],accounts:[]}); });
                return {checkouts:[],repositories:[],profiles:[],accounts:[]};
            },
            names:{of:(_t, _g, v) => v,read:async () => []},
            made:vi.fn(),
        });

        await waitUntil(() => expect(body.querySelector("dialog[open]")).toBeTruthy());
        // #3: unlisted "loose-unlisted" was NOT passed to choices()!
        expect(choicesAsked).toEqual([undefined]);
        const dlg = body.querySelector("dialog[open]")!;
        const makeBtn = dlg.querySelectorAll("button").find(b => b.textContent === "만들기")!;
        expect(makeBtn.getAttribute("aria-disabled")).toBe("true");

        // #2: switch project to p2 -> fields.inert becomes true while choices("p2") is held, then restores & auto-selects r2!
        const projSel = dlg.all.find(e => e.dataset.key === "project")! as unknown as StandInElement & {click(): void};
        projSel.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "가게2")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "가게2")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(releaseP2).toBeDefined());
        const fieldsWrap = projSel.closest(".ui-stack")!;
        expect((fieldsWrap as unknown as {inert: boolean}).inert).toBe(true);
        expect(makeBtn.getAttribute("aria-disabled")).toBe("true");
        releaseP2();
        await waitUntil(() => expect((fieldsWrap as unknown as {inert: boolean}).inert).toBe(false));
        expect(makeBtn.getAttribute("aria-disabled")).toBeNull();
        prepAc.abort();
        await prepDone;

        // automation #4: flowView defers saving provisional environment when first AI block is added while choicesReady() is false, then updates & saves once ready!
        const {flowView} = await import("../../web/automation/flow.js");
        const catalog = {
            events:[],
            triggers:[
                {id:"manual",title:"직접 시작",settings:[],output:{}},
                {id:"issue.assigned",title:"이슈 배정",settings:[],output:{type:"object",properties:{issue:{type:"object",title:"이슈",properties:{key:{type:"string",title:"키"},title:{type:"string",title:"제목"},url:{type:"string",title:"주소"}}}}}},
            ],
            operations:[
                {id:"session.delegate",title:"AI에게 맡기기",effect:"write",project:true,input:{properties:{prompt:{type:"string"},runtime:{type:"string"},environment:{type:"string"}}},output:{}},
                {id:"delay",title:"기다리기",effect:"read",input:{properties:{minutes:{type:"number"}}},output:{}},
            ],
        };
        const work = {
            project:"p2",
            draft:{trigger:{type:"manual",settings:{}},steps:[{id:"d1",type:"delay",input:{minutes:5}}]},
            problems:[],
            formats:new Map(),
        };
        let envNow = "local", ready = false;
        const keptCalls: string[] = [];
        const bar = document.createElement("div");
        const view = flowView(work as never,bar,{
            catalog:catalog as never,
            choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            choicesReady:() => ready,
            projects:[{id:"p1",name:"가게1"},{id:"p2",name:"가게2"}],
            crew:() => ({runtime:"claude",environment:envNow}),
            title:t => t,lacks:() => undefined,ran:() => false,skills:async () => [],
            moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,preview:() => undefined,
            keep:w => { keptCalls.push(String(w.draft.steps.find(s => s.type === "session.delegate")?.input?.environment ?? "")); },
            apply:async () => undefined,attempt:async () => undefined,calm:fn => fn(),failed:() => undefined,
        });
        body.append(inPage(view.root));
        const addBtn = inPage(view.root).all.find(e => e.dataset.key === "add-steps")! as unknown as {click(): void};
        addBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "AI에게 맡기기")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "AI에게 맡기기")! as unknown as {click(): void}).click();
        // While choicesReady() === false: keep() MUST NOT have saved stale "local" environment!
        expect(keptCalls).toEqual([]);
        // Cold-Eyes P10-C #2: deleting pending-env AI block then clicking toast "되돌리기" while !choicesReady() keeps pendingEnv deferred!
        const aiMenuBtn = inPage(view.root).all.find(e => e.tag === "button" && e.getAttribute("aria-label")?.includes("메뉴"))! as unknown as {click(): void};
        aiMenuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "지우기")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "지우기")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "되돌리기")).toBe(true));
        const keepsAfterDel = keptCalls.length;
        (body.querySelectorAll("button").find(b => b.textContent === "되돌리기")! as unknown as {click(): void}).click();
        expect(keptCalls.length).toBe(keepsAfterDel);

        // Now p2 finishes loading with environment = "docker" -> renew() updates step to "docker" and flushes keep()!
        envNow = "docker";
        ready = true;
        view.renew();
        expect(keptCalls.at(-1)).toBe("docker");
        const savedStep = work.draft.steps.find(s => s.type === "session.delegate") as {input?: Record<string,unknown>} | undefined;
        expect(savedStep?.input?.environment).toBe("docker");
        view.dispose();

        // Cold-Eyes P10-C #1: unchanged environment ("local" === "local") while "crew" card has an open popover -> renew() still settles pendingEnv and unblocks "켜기"!
        const workSame = {
            project:"p2",
            draft:{trigger:{type:"manual",settings:{}},steps:[{id:"d1",type:"delay",input:{minutes:5}}]},
            problems:[],
            formats:new Map(),
        };
        let readySame = false;
        const keptSame: string[] = [];
        const barSame = document.createElement("div");
        const viewSame = flowView(workSame as never,barSame,{
            catalog:catalog as never,
            choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            choicesReady:() => readySame,
            projects:[{id:"p1",name:"가게1"},{id:"p2",name:"가게2"}],
            crew:() => ({runtime:"claude",environment:"local"}),
            title:t => t,lacks:() => undefined,ran:() => false,skills:async () => [],
            moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,preview:() => undefined,
            keep:w => { keptSame.push(String(w.draft.steps.find(s => s.type === "session.delegate")?.input?.environment ?? "")); },
            apply:async () => undefined,attempt:async () => undefined,calm:fn => fn(),failed:() => undefined,
        });
        body.append(inPage(barSame),inPage(viewSame.root));
        const addSame = inPage(viewSame.root).all.find(e => e.dataset.key === "add-steps")! as unknown as {click(): void};
        addSame.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "AI에게 맡기기")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "AI에게 맡기기")! as unknown as {click(): void}).click();
        const crewFace = inPage(viewSame.root).all.find(e => e.dataset.block === "crew")?.querySelector("button")! as unknown as {click(): void};
        crewFace.click();
        const projMenu = inPage(viewSame.root).all.find(e => e.dataset.block === "crew")?.querySelector(".ui-select") as unknown as {click(): void};
        projMenu.click();
        expect(inPage(viewSame.root).querySelector(".ui-menu:popover-open")).toBeTruthy();
        const onBtn = () => inPage(barSame).querySelectorAll("button").find(b => b.textContent === "켜기")!;
        expect(onBtn().getAttribute("aria-disabled")).toBe("true");
        readySame = true;
        viewSame.renew();
        expect(keptSame).toEqual(["local"]);
        expect(onBtn().getAttribute("aria-disabled")).toBeNull();
        viewSame.dispose();

        // Cold-Eyes P10-C Re-Review #1: deleting pending-env AI block -> choicesReady() turns true with "docker" -> clicking "되돌리기" upgrades restored AI step to "docker" (NOT stale "local")!
        const workUndo = {
            project:"p2",
            draft:{trigger:{type:"manual",settings:{}},steps:[{id:"d1",type:"delay",input:{minutes:5}}]},
            problems:[],
            formats:new Map(),
        };
        let readyUndo = false, envUndo = "local";
        const keptUndo: string[] = [];
        const viewUndo = flowView(workUndo as never,document.createElement("div"),{
            catalog:catalog as never,
            choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            choicesReady:() => readyUndo,
            projects:[{id:"p1",name:"가게1"},{id:"p2",name:"가게2"}],
            crew:() => ({runtime:"claude",environment:envUndo}),
            title:t => t,lacks:() => undefined,ran:() => false,skills:async () => [],
            moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,preview:() => undefined,
            keep:w => { keptUndo.push(String(w.draft.steps.find(s => s.type === "session.delegate")?.input?.environment ?? "")); },
            apply:async () => undefined,attempt:async () => undefined,calm:fn => fn(),failed:() => undefined,
        });
        body.append(inPage(viewUndo.root));
        const addUndo = inPage(viewUndo.root).all.find(e => e.dataset.key === "add-steps")! as unknown as {click(): void};
        addUndo.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "AI에게 맡기기")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "AI에게 맡기기")! as unknown as {click(): void}).click();
        const aiMenuUndo = inPage(viewUndo.root).all.find(e => e.tag === "button" && e.getAttribute("aria-label")?.includes("메뉴"))! as unknown as {click(): void};
        aiMenuUndo.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "지우기")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "지우기")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "되돌리기")).toBe(true));
        // Choices settle while deleted!
        envUndo = "docker";
        readyUndo = true;
        viewUndo.renew();
        // Now click "되돌리기" -> restored AI block MUST be upgraded to "docker" before saving!
        (body.querySelectorAll("button").find(b => b.textContent === "되돌리기")! as unknown as {click(): void}).click();
        expect(keptUndo.at(-1)).toBe("docker");
        const undoStep = workUndo.draft.steps.find(s => s.type === "session.delegate") as {input?: Record<string,unknown>} | undefined;
        expect(undoStep?.input?.environment).toBe("docker");
        viewUndo.dispose();

        // automation #1: switching trigger from issue.assigned -> manual strips default issuePart from AI step prompt!
        const {issuePart} = await import("../../web/automation/simple.js");
        const issueWork = {
            project:"p1",
            draft:{
                trigger:{type:"issue.assigned",settings:{}},
                steps:[{id:"ai1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"수정해 줘" + issuePart}}],
            },
            problems:[],
            formats:new Map(),
        };
        const issueView = flowView(issueWork as never,document.createElement("div"),{
            catalog:catalog as never,
            choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            choicesReady:() => true,
            projects:[{id:"p1",name:"가게1"}],
            crew:() => ({runtime:"claude",environment:"local"}),
            title:t => t,lacks:() => undefined,ran:() => false,skills:async () => [],
            moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,preview:() => undefined,
            keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,calm:fn => fn(),failed:() => undefined,
        });
        body.append(inPage(issueView.root));
        const whenBtn = inPage(issueView.root).all.find(e => e.dataset.block === "when")?.querySelector("button")! as unknown as {click(): void};
        whenBtn.click();
        await waitUntil(() => expect(inPage(issueView.root).querySelector(".ui-select")).toBeTruthy());
        const trigSel = inPage(issueView.root).querySelector(".ui-select")! as unknown as StandInElement & {click(): void};
        trigSel.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "직접 시작")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "직접 시작")! as unknown as {click(): void}).click();
        expect(issueWork.draft.trigger.type).toBe("manual");
        expect(issueWork.draft.steps[0].input.prompt).toBe("수정해 줘");
        issueView.dispose();
    });

    it("system #1 & #2: systemLogin persists via server.know when systemState refresh fails, and busy login switch shows aria-description + tooltip", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        let failState = false;
        let releaseLogin!: () => void;
        let releaseRestart!: () => void;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "systemState") {
                    if (failState) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {id:"s1",release:"1.0.0",startedAt:1,now:1,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
                }
                if (action === "systemLogin") return new Promise(res => { releaseLogin = () => res({login:"on"}); });
                if (action === "systemRestart") return new Promise(res => { releaseRestart = () => res({}); });
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/system/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await waitUntil(() => expect(root.querySelector('input[role="switch"]')).toBeTruthy());

        const box = root.querySelector('input[role="switch"]') as unknown as StandInElement & {checked: boolean; click(): void};
        expect(box.checked).toBe(false);
        box.click();
        await waitUntil(() => expect(releaseLogin).toBeDefined());

        // Pass 11 system #2: own systemLogin uses aria-busy=true without self aria-disabled or waiting tip!
        expect(box.getAttribute("aria-busy")).toBe("true");
        expect(box.getAttribute("aria-disabled")).toBeNull();
        expect(box.getAttribute("aria-description")).toBeNull();

        // Pass 10 system #1: follow-up systemState fails -> server.know keeps {login:"on"} so box.checked stays true!
        failState = true;
        releaseLogin();
        await waitUntil(() => expect(box.getAttribute("aria-busy")).toBeNull());
        expect(box.checked).toBe(true);

        // Pass 11 system #2: while another action (restart) runs, login switch sets aria-disabled + aria-description and shows tooltip on click!
        failState = false;
        const restartBtn = root.querySelectorAll("button").find(b => b.textContent === "다시 시작")! as unknown as {click(): void};
        restartBtn.click();
        await waitUntil(() => expect(releaseRestart).toBeDefined());
        expect(box.getAttribute("aria-disabled")).toBe("true");
        expect(box.getAttribute("aria-description")).toContain("앞선 작업이 끝나면");
        box.click();
        const tip = body.querySelector(".ui-tip");
        expect(tip?.matches(":popover-open")).toBe(true);
        expect(tip?.textContent).toContain("앞선 작업이 끝나면");
        panel.dispose();
    });

    it("projects #1 & #2, plugins #1, and integrations #1: folder-stop parity, fallback syncScope, hidden plugin renew, and unusable watch guard", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // projects #1 & #2: environments panel
        const replaceSpy = vi.fn();
        vi.stubGlobal("history",{state:{scope:{project:"p1",checkout:"c1"}},replaceState:replaceSpy,pushState:vi.fn()});
        let envProjects = [{id:"p1",name:"가게1",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},{id:"p2",name:"가게2",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}];
        let envOp: {action: string; state: string} | null = {action:"prepare",state:"running"};
        const projListeners: Array<() => void> = [];
        const envApp: App = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:envProjects};
                if (action === "environmentList") return {environments:[{id:"docker",title:"Docker",source:"builtin",prepares:true}],profiles:["default"],standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"}};
                if (action === "environmentState") return {container:{state:"running",id:"ct1",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[{path:"/extra",readonly:false,leaving:true}],operation:envOp};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(envApp.request as never),told:false})) as App["change"],
            onEvents:((events,fn) => { if (events.some(e => e.startsWith("project"))) projListeners.push(() => fn([{type:"project.changed",sequence:1,at:1}],false)); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:envApp,store:{on:() => () => undefined,projects:() => envProjects,sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mount:mountEnv} = await import("../../web/environments/panel.js");
        const envRoot = inPage(document.createElement("div"));
        body.append(envRoot);
        const envPanel = mountEnv(envRoot as unknown as HTMLElement,envApp,{project:"p1",checkout:"c1"});
        envPanel.setVisible(true);
        await waitUntil(() => expect(envRoot.querySelectorAll("button").some(b => b.textContent === "컨테이너 중지")).toBe(true));
        // #1: leaving folder "컨테이너 중지" is blocked while operation is running!
        const folderStop = envRoot.querySelectorAll("button").find(b => b.textContent === "컨테이너 중지")!;
        expect(folderStop.getAttribute("aria-disabled")).toBe("true");
        // #2: remove p1 -> falls back to p2 -> replaceState updates stale history.state.scope!
        envOp = null;
        envProjects = [envProjects[1]];
        for (const fn of projListeners) fn();
        await waitUntil(() => expect(replaceSpy).toHaveBeenCalledWith(expect.objectContaining({scope:{project:"p2"}}),""));
        envPanel.dispose();

        // plugins #1: crashed view (v1) -> plugin.changed starts pluginList(v2) -> hide BEFORE resolve -> resolve -> show again -> loads v2!
        let pluginOpens = 0;
        let pluginVer = "1.0.0";
        let releasePluginList: (() => void) | undefined;
        let holdList = false;
        let onPluginEv: (() => void) | undefined;
        const plApp: App = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") {
                    const ans = {plugins:[{id:"kit",version:pluginVer,enabled:true,settings:{}}]};
                    return holdList ? new Promise(res => { releasePluginList = () => res(ans); }) : ans;
                }
                if (action === "pluginOpen") {
                    pluginOpens++;
                    if (pluginOpens === 1) throw new RequestError("crashed","충돌",undefined,{kind:"state"});
                    return {url:"http://localhost/p10",token:"tok",origin:"http://localhost",view:{title:"뷰"}};
                }
                return {};
            }) as App["request"],
            change:vi.fn() as App["change"],
            onEvents:((events,fn) => { if (events.includes("plugin.changed")) onPluginEv = () => fn([{type:"plugin.changed",sequence:1,at:1}],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:plApp,store:{on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mountPluginView} = await import("../../web/plugins/view.js");
        const plRoot = inPage(document.createElement("div"));
        body.append(plRoot);
        const plPanel = mountPluginView(plRoot as unknown as HTMLElement,plApp,{plugin:"kit",view:"v",title:"뷰"},{project:"p1"});
        plPanel.setVisible(true);
        await waitUntil(() => expect(pluginOpens).toBe(1));
        await settle();
        // Trigger plugin.changed (v2) and hide BEFORE pluginList resolves!
        pluginVer = "2.0.0";
        holdList = true;
        onPluginEv?.();
        await waitUntil(() => expect(releasePluginList).toBeDefined());
        plPanel.setVisible(false);
        holdList = false;
        releasePluginList!();
        await settle();
        expect(pluginOpens).toBe(1);
        // Show again -> renew() sees version is still v1 != v2 and calls pluginOpen (#2)!
        plPanel.setVisible(true);
        await waitUntil(() => expect(pluginOpens).toBe(2));
        plPanel.dispose();

        // integrations #1: switching condition to a watch on a token:false connection must NOT fire integrationIssues!
        let issueCalls = 0;
        const igState = {
            kinds:[],
            connections:[
                {id:"c-ok",kind:"jira-cloud",name:"Jira OK",baseUrl:"https://a.example",token:true,tracks:true,provides:false},
                {id:"c-no",kind:"jira-cloud",name:"Jira NoTok",baseUrl:"https://b.example",token:false,tracks:true,provides:false},
            ],
            watches:[
                {id:"w-ok",connection:"c-ok",query:"project = OK",every:5,enabled:true},
                {id:"w-no",connection:"c-no",query:"project = NO",every:5,enabled:true},
            ],
            records:[],
            mapping:{revision:1,solutionField:"labels",cycleField:"cycle",runtime:"claude",environment:"local",profile:"default",solutions:[]},
            limit:2,
        };
        const igApp: App = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return igState;
                if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[]}]};
                if (action === "integrationIssues") { issueCalls++; return {issues:[],complete:true}; }
                return {};
            }) as App["request"],
            change:vi.fn() as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:igApp,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mount:mountIg} = await import("../../web/integrations/panel.js");
        const igRoot = inPage(document.createElement("div"));
        body.append(igRoot);
        const igPanel = mountIg(igRoot as unknown as HTMLElement,igApp,{});
        igPanel.setVisible(true);
        await waitUntil(() => expect(issueCalls).toBe(1));
        const condSel = igRoot.querySelector(".ui-select")! as unknown as StandInElement & {click(): void};
        condSel.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent?.includes("Jira NoTok"))).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent?.includes("Jira NoTok"))! as unknown as {click(): void}).click();
        await settle();
        expect(issueCalls).toBe(1);
        igPanel.dispose();
    });
});
