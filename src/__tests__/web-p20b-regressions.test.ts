import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import type { DashboardDocument, LayoutDocument, LayoutNode } from "../dashboard/domain/index.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = (ms = 35) => new Promise(r => setTimeout(r,ms));
const ev = (type: string, extra: Partial<ServerEvent> = {}): ServerEvent => ({sequence:1,at:Date.now(),type,...extra});
const click = (el: StandInElement) => (el as unknown as HTMLElement).click();

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const docEvents = new EventTarget();
    const winTarget = new EventTarget();
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                for (let cur: StandInElement | undefined = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent) {
                    if (cur === body) return true;
                }
                return false;
            },
            set() { /* derived */ },
            configurable:true,
        });
        const origRemove = el.remove.bind(el);
        el.remove = () => {
            const hadActive = el.contains(document.activeElement);
            origRemove();
            (el as unknown as {parent?: StandInElement}).parent = undefined;
            if (hadActive) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
            el.children.unshift(...nodes);
        };
        const origReplace = el.replaceChildren.bind(el);
        el.replaceChildren = (...nodes: (StandInElement | string)[]) => {
            const hadActive = el.contains(document.activeElement);
            origReplace(...nodes);
            if (hadActive && !el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        let hiddenVal = el.hidden;
        Object.defineProperty(el,"hidden",{
            get() { return hiddenVal; },
            set(next: boolean) {
                hiddenVal = Boolean(next);
                if (hiddenVal && el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
            },
            configurable:true,
        });
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1,validity:{badInput:false}});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {after: (...nodes: (StandInElement | string)[]) => void}).after = (...nodes) => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return;
            const i = p.children.indexOf(el);
            if (i < 0) return;
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = p;
            p.children.splice(i + 1,0,...nodes);
        };
        (el as unknown as {replaceWith: (...nodes: (StandInElement | string)[]) => void}).replaceWith = (...nodes) => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return;
            const i = p.children.indexOf(el);
            if (i < 0) return;
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = p;
            (el as unknown as {parent?: StandInElement}).parent = undefined;
            p.children.splice(i,1,...nodes);
        };
        (el as unknown as {click: () => void}).click = () => {
            const ev = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!ev.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        const captured = new Set<number>();
        (el as unknown as {setPointerCapture: (id: number) => void}).setPointerCapture = (id: number) => { captured.add(id); };
        (el as unknown as {releasePointerCapture: (id: number) => void}).releasePointerCapture = (id: number) => { captured.delete(id); };
        (el as unknown as {hasPointerCapture: (id: number) => boolean}).hasPointerCapture = (id: number) => captured.has(id);
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:200,bottom:200,width:200,height:200,x:0,y:0,toJSON:() => ({})});
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
        (el as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [];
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
            if (sel === ":modal") return el.tag === "dialog" && (el as unknown as {open?: boolean}).open === true;
            if (sel === "[hidden]") return el.hidden;
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === ".tile" || sel === ".dash-widget" || sel === ".dash-root" || sel === ".dash-narrow" || sel === "dialog") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (sel.startsWith(".") ? cur.className.split(" ").includes(sel.slice(1)) : cur.tag === sel) return cur;
                }
                return null;
            }
            if (sel === "[inert]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if ((cur as unknown as {inert?: boolean}).inert) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog[open]") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel.startsWith('[data-key="') && sel.endsWith('"]')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith("a[href]")) return el.all.filter(c => c.tag === "button" && !(c as unknown as {disabled?: boolean}).disabled && (c as unknown as {checkVisibility?: () => boolean}).checkVisibility?.() !== false);
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => c.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (!(el as unknown as {_popoverOpen?: boolean})._popoverOpen) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        };
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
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
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            if (!el.isConnected) return false;
            for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                if (cur.hidden) return false;
            }
            return true;
        };
        return el;
    };
    enhance(body);
    const origCreate = document.createElement.bind(document);
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(origCreate(tag) as unknown as StandInElement),
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("EventTarget",EventTarget);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("location",{origin:"http://127.0.0.1:4321",pathname:"/"});
    vi.stubGlobal("matchMedia",() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
    vi.stubGlobal("window",{
        innerWidth:1200,innerHeight:800,
        addEventListener:winTarget.addEventListener.bind(winTarget),
        removeEventListener:winTarget.removeEventListener.bind(winTarget),
        dispatchEvent:winTarget.dispatchEvent.bind(winTarget),
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
        matchMedia:() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}),
    });
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    return {body,winTarget};
}

function deferred<T>() {
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((res,rej) => { resolve = res; reject = rej; });
    return {promise,resolve,reject};
}

describe("Pass 20 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); setupDom(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("assistant #11, #12, #13: preserves retry failure on unsure user entry, reconciles stale search response, and refreshes older entries beyond pageMax", async () => {
        const {setPage} = await import("../../web/app/page.js");
        const {RequestError} = await import("../../web/app/contract.js");
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (type: string) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)))) fn([ev(type)]);
            }
        };

        // Build 105 entries so oldest entries [0..4] sit beyond pageMax (100)!
        let u0Reach: "waiting" | "unsure" | "read" = "unsure";
        let q1Answer: string | undefined;
        let q1Reach: "waiting" | "read" | undefined;
        let sayFails = true;
        const staleSearch = deferred<unknown>();
        let searchCalls = 0;

        const makeEntries = () => {
            const list: Record<string,unknown>[] = [
                {id:"u0",kind:"user",at:1,text:"오래된 메시지",reach:u0Reach},
                {id:"q1",kind:"question",at:2,text:"오래된 질문?",choices:["네"],...(q1Answer ? {answer:q1Answer,reach:q1Reach} : {})},
            ];
            for (let i = 2; i < 105; i++) list.push({id:`a${i}`,kind:"answer",at:i + 1,text:`응답 ${i}`});
            return list;
        };
        const request = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "projectList") return {projects:[]};
            if (action === "assistantRead") {
                const all = makeEntries();
                if (params?.before) {
                    const idx = all.findIndex(e => e.id === params.before);
                    const start = Math.max(0,idx - Number(params.size ?? 40));
                    return {entries:all.slice(start,idx),work:{},rules:{},more:start > 0};
                }
                const size = Number(params?.size ?? 40);
                const slice = all.slice(-size);
                return {agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:slice,work:{},rules:{},more:all.length > slice.length};
            }
            if (action === "assistantSay") {
                if (sayFails) throw new RequestError("runtime-missing","Claude 없음",undefined,{kind:"state"});
                return {};
            }
            if (action === "assistantSearch") {
                searchCalls++;
                if (searchCalls === 1) return staleSearch.promise;
                const all = makeEntries();
                return {entries:[all[0],all[1]],work:{},rules:{},more:false};
            }
            if (action === "assistantAnswer") return {};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push({topics,fn}); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountAssistant(root,app);
        panel.setVisible(true);
        await settle(50);

        // Load older pages until u0 & q1 (105 total entries) are in known!
        for (let i = 0; i < 3; i++) {
            const olderBtn = inPage(root).querySelector(".talk-older");
            if (!olderBtn?.isConnected) break;
            click(olderBtn);
            await settle(40);
        }
        expect(inPage(root).textContent).toContain("오래된 메시지");
        expect(inPage(root).textContent).toContain("오래된 질문?");

        // #11: Retry unsure user entry u0 -> fails with runtime-missing -> subsequent assistant.changed poll MUST keep failure reason + next button!
        const retryBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 보내기")!;
        expect(retryBtn).toBeDefined();
        click(retryBtn);
        await settle(50);
        expect(inPage(root).textContent).toContain("보내지 못했습니다.");
        for (const {fn} of listeners) fn([ev("assistant.changed")]);
        await settle(260);
        expect(inPage(root).textContent).toContain("보내지 못했습니다.");

        // #13: Server updates older u0 -> reach:"read" and q1 -> answered+read (beyond pageMax 100) -> poll refreshes BOTH and clears sending error!
        u0Reach = "read";
        q1Answer = "네";
        q1Reach = "read";
        for (const {fn} of listeners) fn([ev("assistant.changed")]);
        await settle(260);
        expect(inPage(root).textContent).not.toContain("보내지 못했습니다.");
        expect(inPage(root).textContent).not.toContain("전달됐는지 확인하지 못했습니다.");

        // #12: Start search (held), then stale search resolves returning OLD unanswered q1 + unsure u0 -> reconciled found MUST keep newer read/answered state!
        const finderBtn = inPage(root).all.find(e => e.tag === "button" && (e.getAttribute("aria-label") === "대화에서 찾기" || (e as unknown as {ariaLabel?: string}).ariaLabel === "대화에서 찾기"))!;
        click(finderBtn);
        const searchInput = inPage(root).all.find(e => e.tag === "input") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
        searchInput.value = "오래된";
        searchInput.oninput?.({target:searchInput} as unknown as Event);
        await settle(290);
        expect(searchCalls).toBe(1);
        staleSearch.resolve({
            entries:[
                {id:"u0",kind:"user",at:1,text:"오래된 메시지",reach:"unsure"},
                {id:"q1",kind:"question",at:2,text:"오래된 질문?",choices:["네"]},
            ],
            work:{},rules:{},more:false,
        });
        await settle(50);
        expect(inPage(root).textContent).not.toContain("전달됐는지 확인하지 못했습니다.");
        expect(inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 보내기")).toBeUndefined();

        panel.dispose();

        // Cold-Eyes P20-B #1, #2 & #3:
        // - #2: look() returning read clears stale sending error from unsure retry immediately
        // - #3: foundRefresh uses foundQuery (not live edited words.value)
        // - #1: newer foundRefresh entry (u2: waiting -> read) beats older now.entries (u2: waiting) in the same read cycle
        const listeners2: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const searchQueries: string[] = [];
        let readNowU2Reach: "waiting" | "read" = "waiting";
        let searchU2Reach: "waiting" | "read" = "waiting";
        const request2 = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "projectList") return {projects:[]};
            if (action === "assistantRead") {
                return {
                    agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},
                    entries:[
                        {id:"u1",kind:"user",at:1,text:"최신 확인",reach:"unsure"},
                        {id:"u2",kind:"user",at:2,text:"최신 진행",reach:readNowU2Reach},
                    ],
                    more:false,work:{},rules:{},
                };
            }
            if (action === "assistantSay") throw new RequestError("runtime-missing","Claude 없음",undefined,{kind:"state"});
            if (action === "assistantSearch") {
                searchQueries.push(String(params?.words ?? ""));
                return {
                    entries:[
                        {id:"u1",kind:"user",at:1,text:"최신 확인",reach:"read"},
                        {id:"u2",kind:"user",at:2,text:"최신 진행",reach:searchU2Reach},
                        {id:"u-old",kind:"user",at:0,text:"옛 검색 항목",reach:"waiting"},
                    ],
                    work:{},rules:{},more:false,
                };
            }
            return {};
        });
        const app2 = {
            request:request2,
            change:async ({run}: {run: (send: typeof request2) => Promise<unknown>}) => ({value:await run(request2),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners2.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const root2 = document.createElement("div");
        document.body.append(root2);
        const panel2 = mountAssistant(root2,app2);
        panel2.setVisible(true);
        await settle(50);

        // #2: Retry u1 -> fails -> sending has error; then look() finds u1 with reach:"read" -> MUST clear sending error immediately!
        const retry2 = inPage(root2).all.find(e => e.tag === "button" && e.textContent === "다시 보내기")!;
        click(retry2);
        await settle(50);
        expect(inPage(root2).textContent).toContain("보내지 못했습니다.");

        const finder2 = inPage(root2).all.find(e => e.tag === "button" && (e.getAttribute("aria-label") === "대화에서 찾기" || (e as unknown as {ariaLabel?: string}).ariaLabel === "대화에서 찾기"))!;
        click(finder2);
        const searchBox2 = inPage(root2).all.find(e => e.tag === "input") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
        searchBox2.value = "최신";
        searchBox2.oninput?.({target:searchBox2} as unknown as Event);
        await settle(300);
        expect(inPage(root2).textContent).not.toContain("보내지 못했습니다.");
        // u2 is currently "waiting" in both known and found:
        expect(inPage(root2).all.find(e => e.dataset.entry === "u2")?.textContent).toContain("차례를 기다립니다");

        // #1 & #3: Edit searchBox2.value WITHOUT waiting for debounce, trigger poll where assistantRead returns older u2:"waiting" while foundRefresh returns newer u2:"read" ->
        // foundRefresh MUST query "최신" (foundQuery, NOT "수정중") AND newer foundRefresh ("read") MUST beat older now.entries ("waiting")!
        searchBox2.value = "수정중";
        readNowU2Reach = "waiting";
        searchU2Reach = "read";
        for (const fn of listeners2) fn([ev("assistant.changed")]);
        await settle(260);
        expect(searchQueries.at(-1)).toBe("최신");
        expect(inPage(root2).all.find(e => e.dataset.entry === "u2")?.textContent).not.toContain("차례를 기다립니다");
        panel2.dispose();
    });

    it("applet #15: large tile hiding .applet-last on form -> now transition recovers focus to .applet-now instead of BODY", async () => {
        const {setPage} = await import("../../web/app/page.js");
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);
        const {mountApplet} = await import("../../web/applet/widget.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (type: string) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)))) fn([ev(type)]);
            }
        };
        let runs: Record<string,unknown>[] = [{id:"r1",createdAt:10,endedAt:20,status:"done",sessions:[]}];
        const request = vi.fn(async (action: string) => {
            if (action === "automationRuns") return {runs};
            if (action === "automationRun") return {id:"r1",createdAt:10,endedAt:20,status:"done",sessions:[],event:{},steps:[{activity:{output:{answer:"완료"}}}]};
            if (action === "inboxList") return {notices:[]};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push({topics,fn}); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const tile = document.createElement("div");
        tile.className = "tile";
        tile.dataset.size = "large";
        const root = document.createElement("div");
        tile.append(root);
        document.body.append(tile);

        const panel = mountApplet(root,app,{
            id:"app1",name:"요약",rule:"rule1",enabled:true,revision:1,action:"실행",inputs:[],values:{},
        } as never,{covers:vi.fn(),open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        panel.setVisible(true);
        await settle(50);

        // Cold-Eyes R2 #1: redrawing while focus is on a keyed foot button ("[data-key=again]") keeps focus on the keepFocus-restored button instead of kicking it to .applet-now!
        const againBtn0 = inPage(root).all.find(e => e.tag === "button" && e.dataset.key === "again")!;
        expect(againBtn0).toBeDefined();
        againBtn0.focus();
        expect(document.activeElement).toBe(againBtn0);
        runs = [{id:"r1",createdAt:10,endedAt:25,status:"done",sessions:[]}];
        for (const {fn} of listeners) fn([ev("automation.run")]);
        await settle(260);
        const againBtnAfter = inPage(root).all.find(e => e.tag === "button" && e.dataset.key === "again")!;
        expect(againBtnAfter).not.toBe(againBtn0);
        expect(document.activeElement).toBe(againBtnAfter);

        // Return to form view so .applet-last is visible and focused; simulate CSS rule hiding .applet-last when data-view="now"!
        click(againBtnAfter);
        await settle(30);
        const bodyEl = inPage(root).querySelector(".applet")!;
        const lastBtn = inPage(root).querySelector(".applet-last")!;
        expect(bodyEl.dataset.view).toBe("form");
        // Model applet.css rule: `.applet[data-view="now"] .applet-last { display: none }` -> checkVisibility returns false!
        (lastBtn as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !lastBtn.hidden && bodyEl.dataset.view !== "now";
        lastBtn.focus();
        expect(document.activeElement).toBe(lastBtn);

        // A running run arrives -> view switches form -> now, hiding .applet-last -> focus MUST recover to .applet-now (NOT stay on hidden lastBtn or BODY)!
        runs = [{id:"r2",createdAt:30,status:"running",sessions:[]}];
        for (const {fn} of listeners) fn([ev("automation.run")]);
        await settle(260);
        expect(bodyEl.dataset.view).toBe("now");
        const nowEl = inPage(root).querySelector(".applet-now")!;
        expect(document.activeElement).toBe(nowEl);

        panel.dispose();
    });

    it("boards #16: stale boardIssues response preserves newer boardProgress and fresh boardIssues syncs following.know", async () => {
        const {createIssues} = await import("../../web/boards/source.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (type: string) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)))) fn([ev(type)]);
            }
        };
        const staleIssues = deferred<unknown>();
        let issuesCall = 0;
        let progressMap: Record<string,unknown> = {"A-1":{state:"doing"}};
        let failProgress = false;
        const drawn: unknown[] = [];

        const request = vi.fn(async (action: string) => {
            if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]};
            if (action === "boardIssues") {
                issuesCall++;
                if (issuesCall === 1) return {connection:"c1",more:false,issues:[{key:"A-1",title:"이슈 1",status:"Open",url:"https://j/A-1",progress:{state:"doing"}}]};
                if (issuesCall === 2) return staleIssues.promise;
                if (issuesCall === 3) return {connection:"c1",more:false,issues:[{key:"A-1",title:"이슈 1",status:"Open",url:"https://j/A-1",progress:{state:"attention",why:"asks"}}]};
                return {connection:"c1",more:false,issues:[{key:"A-1",title:"이슈 1 (재시도)",status:"Open",url:"https://j/A-1",progress:{state:"attention",why:"asks"}}]};
            }
            if (action === "boardProgress") {
                if (failProgress) throw new (await import("../../web/app/contract.js")).RequestError("offline","끊김",undefined,{kind:"outside"});
                return {progress:progressMap};
            }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push({topics,fn}); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const problem = document.createElement("div");
        const catalog: Catalog = {automations:[{id:"r1",title:"개발",enabled:true}],projects:[],widgets:[]};
        const src = createIssues(app,{id:"w1",type:"ccc.issues",rect:[0,0,6,3],automationId:"r1",settings:{connection:"c1",query:"project = A"}},catalog,problem,v => drawn.push(v),"h1");
        const panel = src.reading.panel({});
        panel.setVisible(true);
        await settle(50);

        // Trigger boardIssues #2 (held) via integration.changed, then boardProgress advances A-1 to "done"!
        emit("integration.changed");
        await settle(250);
        expect(issuesCall).toBe(2);

        progressMap = {"A-1":{state:"done"}};
        emit("board.changed");
        await settle(250);
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("done");

        // Now stale boardIssues #2 resolves with DIFFERENT JSON (new title, OLD progress "doing") so reading.ts does NOT dedup it -> source.draw() MUST preserve "done"!
        staleIssues.resolve({connection:"c1",more:false,issues:[{key:"A-1",title:"이슈 1 (갱신)",status:"Open",url:"https://j/A-1",progress:{state:"doing"}}]});
        await settle(40);
        expect(((drawn.at(-1) as {issues: {title: string; progress?: {state: string}}[]}).issues[0]).title).toBe("이슈 1 (갱신)");
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("done");

        // Fresh boardIssues #3 updates A-1 to "attention" AND syncs following.know so returning to "done" on next boardProgress is NOT dropped by dedup!
        await src.refresh();
        await settle(40);
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("attention");

        progressMap = {"A-1":{state:"done"}};
        emit("board.changed");
        await settle(250);
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("done");

        // Cold-Eyes R2 #2: transient boardProgress failure -> fresh boardIssues returns "attention" (skips following.know to keep error notice) ->
        // next boardProgress recovers returning pre-failure "done" (same JSON as cached known.text) -> MUST still sync UI back to "done"!
        failProgress = true;
        emit("board.changed");
        await settle(250);
        await src.refresh();
        await settle(40);
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("attention");

        failProgress = false;
        emit("board.changed");
        await settle(250);
        expect(((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0]).progress?.state).toBe("done");

        src.stop();
        panel.dispose();
    });

    it("home #17 & #18: edit.ts aborts cleanly after await saved(), and homes.lock() scopes locks by owner token across panels", async () => {
        // #18: homes.lock() tracks independent owner tokens + preserves 1-arg default compatibility!
        const {homes} = await import("../../web/home/homes.js");
        const {setPage} = await import("../../web/app/page.js");
        const homesApp = {
            request:vi.fn(async () => ({items:[],selected:""})),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(vi.fn()),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        setPage({app:homesApp,store:{home:() => ({elsewhere:[]}),setHome:vi.fn()}} as never);
        const h = homes();
        const ownerA = {}, ownerB = {};
        h.lock(true,ownerA);
        h.lock(true,ownerB);
        expect(h.locked()).toBe(true);
        h.lock(false,ownerA);
        expect(h.locked()).toBe(true);
        h.lock(false,ownerB);
        expect(h.locked()).toBe(false);
        // 1-arg backward compat:
        h.lock(true);
        expect(h.locked()).toBe(true);
        h.lock(false);
        expect(h.locked()).toBe(false);

        // #17: editHome() aborting signal while `await saved()` is pending skips post-close draw() and app.say()!
        const {editHome} = await import("../../web/home/edit.js");
        const savedGate = deferred<void>();
        const say = vi.fn();
        const doc0: DashboardDocument = {schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[],home:{order:["todo"],hidden:[]}};
        const editRequest = vi.fn(async (action: string) => {
            if (action === "dashboardList") return {items:[{id:"h1",revision:1,builtin:false,doc:doc0}],selected:"h1"};
            if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[]};
            if (action === "dashboardSave") return {revision:2};
            return {};
        });
        const editApp = {
            request:editRequest,
            change:async ({run}: {run: (send: typeof editRequest) => Promise<unknown>}) => ({
                value:await run(editRequest),
                told:false,
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),say,open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        homesApp.request = editRequest;
        await h.load();
        const homeEl = document.createElement("div");
        const pageEl = document.createElement("div");
        const footEl = document.createElement("div");
        const assistantEl = document.createElement("section");
        assistantEl.append(document.createElement("div"));
        const partEl = document.createElement("section");
        partEl.append(document.createElement("div"));
        const boardEl = document.createElement("section");
        boardEl.append(document.createElement("div"));
        pageEl.append(assistantEl,partEl,boardEl);
        homeEl.append(pageEl);
        document.body.append(homeEl);

        const ac = new AbortController();
        const editPromise = editHome({
            app:editApp,page:pageEl,foot:footEl,
            parts:[
                {id:"assistant",title:"에이전트",element:assistantEl},
                {id:"todo",title:"할 일",element:partEl},
                {id:"board",title:"위젯",element:boardEl},
            ],
            saved:() => savedGate.promise,
            signal:ac.signal,
        });
        await settle(40);
        // Toggle hide on "todo" so doc !== before, then click 완료 -> triggers save + awaits savedGate!
        const hideBtn = inPage(homeEl).all.find(e => e.dataset.hide === "todo")!;
        expect(hideBtn).toBeDefined();
        click(hideBtn);
        const doneBtn = inPage(homeEl).all.find(e => e.tag === "button" && e.textContent === "완료")!;
        click(doneBtn);
        await settle(40);
        // Mutate again while savedGate is pending, then abort signal (dispose) BEFORE savedGate resolves!
        click(hideBtn);
        ac.abort();
        savedGate.resolve();
        await editPromise;
        expect(say).not.toHaveBeenCalled();
    });

    it("dashboard #19 & #20: connectArrangement guards post-dispose callbacks/toasts/timers and drops out-of-order load() responses", async () => {
        const {connectArrangement} = await import("../../web/dashboard/arrangement.js");
        const {RequestError} = await import("../../web/app/contract.js");
        const root1: LayoutNode = {tabs:["session"]};
        const root2: LayoutNode = {tabs:["files"]};
        const doc1: LayoutDocument = {schemaVersion:1,id:"l1",title:"배치",root:root1};
        const doc2: LayoutDocument = {schemaVersion:1,id:"l1",title:"배치",root:root2};

        // #20: Out-of-order load() A (rev 1) resolving AFTER load() B (rev 2) must NOT revert dock to rev 1!
        const loadA = deferred<{items: {id: string; revision: number; doc: LayoutDocument}[]; selected: string}>();
        const loadB = deferred<{items: {id: string; revision: number; doc: LayoutDocument}[]; selected: string}>();
        let listCalls = 0;
        const applied: LayoutNode[] = [];
        const say = vi.fn(), failed = vi.fn();
        const request = vi.fn(async (action: string) => {
            if (action === "dashboardList") {
                listCalls++;
                return listCalls === 1 ? loadA.promise : loadB.promise;
            }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed,say,open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        const dock = {titles:() => new Map([["session","세션"],["files","파일"]]),state:() => root2,apply:(r: LayoutNode) => applied.push(r)};
        const arr = connectArrangement(app,dock);

        const pA = arr.load();
        const pB = arr.load();
        loadB.resolve({items:[{id:"l1",revision:2,doc:doc2}],selected:"l1"});
        await pB;
        expect(applied).toEqual([root2]);
        loadA.resolve({items:[{id:"l1",revision:1,doc:doc1}],selected:"l1"});
        await pA;
        expect(applied).toEqual([root2]);

        // #19: Disposing while !base write() or failing save() is in flight emits 0 app.say/app.failed, and post-dispose changed()/load() do nothing!
        arr.dispose();
        const listBeforeDispose = listCalls;
        arr.changed();
        await arr.load();
        expect(listCalls).toBe(listBeforeDispose);

        const baseGate = deferred<{items: {id: string; revision: number; doc: LayoutDocument}[]; selected: string}>();
        const saveGate = deferred<unknown>();
        const say2 = vi.fn(), failed2 = vi.fn();
        let saveMode = false;
        const app2 = {
            request:vi.fn(async (action: string) => action === "dashboardList" ? baseGate.promise : {}),
            change:async () => {
                if (saveMode) return saveGate.promise;
                return {value:{revision:2},told:false};
            },
            onEvents:() => () => undefined,
            failed:failed2,say:say2,open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        vi.useFakeTimers();
        const arr2 = connectArrangement(app2,dock);
        arr2.changed();
        vi.advanceTimersByTime(600); // starts write() with !base -> awaits baseGate
        arr2.dispose();
        baseGate.resolve({items:[{id:"l1",revision:1,doc:doc1}],selected:"l1"});
        await Promise.resolve();
        await Promise.resolve();
        expect(say2).not.toHaveBeenCalled();

        // Failing save (both generic and changed) after dispose emits 0 app.failed and 0 post-dispose dashboardList!
        saveMode = true;
        let listCalls3 = 0;
        const app3 = {
            request:vi.fn(async () => { listCalls3++; return {items:[{id:"l1",revision:1,doc:doc1}],selected:"l1"}; }),
            change:async () => saveGate.promise,
            onEvents:() => () => undefined,
            failed:failed2,say:say2,open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        const arr3 = connectArrangement(app3,dock);
        await arr3.load();
        arr3.changed();
        vi.advanceTimersByTime(600);
        arr3.dispose();
        const listBeforeReject = listCalls3;
        saveGate.reject(new RequestError("changed","충돌",undefined,{kind:"state"}));
        await Promise.resolve();
        await Promise.resolve();
        expect(failed2).not.toHaveBeenCalled();
        expect(listCalls3).toBe(listBeforeReject);
    });

    it("dashboard #21, #22, #23, #24, #25: store guards post-dispose & saving, layout defers scheme disposal mid-drag, grid releases capture & restores live focus, and disabled chip resets CSS", async () => {
        // #25: panel.css resets touch-action and user-select on .dash-chip:disabled
        const css = readFileSync(resolve(process.cwd(),"web/dashboard/panel.css"),"utf8");
        expect(css).toMatch(/\.dash-chip:disabled\{[^}]*touch-action:auto[^}]*user-select:auto/);

        // #23 & #24: createGrid releases pointer capture on Escape/drawDoc and restores focus off BODY when live widget removed!
        const {createGrid} = await import("../../web/dashboard/grid.js");
        const gridApp = {
            request:vi.fn(async () => ({accounts:[]})),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(vi.fn()),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        const cat: Catalog = {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
        const dEdit: DashboardDocument = {schemaVersion:1,id:"d1",title:"대시보드",columns:12,widgets:[{id:"w1",type:"ccc.usage",rect:[0,0,6,2],settings:{}}],home:{order:["widget:w1"],hidden:[]}};

        const editGrid = createGrid(gridApp,{mode:"edit",change:vi.fn()});
        document.body.append(editGrid.element);
        editGrid.draw(dEdit,cat);
        const hdr = inPage(editGrid.element).all.find(e => e.tag === "header")!;
        hdr.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:7,clientX:10,clientY:10}));
        expect((hdr as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(7)).toBe(true);
        // External drawDoc mid-drag ends drag cleanly & releases pointer capture without reverting on lostpointercapture!
        editGrid.draw({...dEdit,widgets:[{id:"w1",type:"ccc.usage",rect:[3,0,6,2],settings:{}}]},cat);
        expect((hdr as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(7)).toBe(false);
        expect(inPage(editGrid.element).querySelector(".dash-widget")?.className.split(" ").includes("dash-moving")).toBe(false);
        editGrid.dispose();

        // #24: In live mode, removing focused widget moves focus to sibling (and to .dash-root when last widget removed)!
        const dashRoot = document.createElement("div");
        dashRoot.className = "dash-root";
        dashRoot.tabIndex = -1;
        const liveGrid = createGrid(gridApp,{mode:"live"});
        dashRoot.append(liveGrid.element);
        document.body.append(dashRoot);
        const dTwo: DashboardDocument = {
            schemaVersion:1,id:"d1",title:"대시보드",columns:12,
            widgets:[
                {id:"w1",type:"ccc.usage",rect:[0,0,6,2],settings:{}},
                {id:"w2",type:"ccc.usage",rect:[6,0,6,2],settings:{}},
            ],
            home:{order:["widget:w1","widget:w2"],hidden:[]},
        };
        liveGrid.draw(dTwo,cat);
        const w1El = inPage(liveGrid.element).all.find(e => e.dataset.id === "w1")!;
        const innerBtn = document.createElement("button");
        w1El.append(inPage(innerBtn));
        innerBtn.focus();
        expect(document.activeElement).toBe(innerBtn);
        // Remove w1 -> focus recovers to sibling w2 (NOT BODY)!
        liveGrid.draw({...dTwo,widgets:[dTwo.widgets[1]]},cat);
        expect(document.activeElement).not.toBe(document.body);
        expect(inPage(liveGrid.element).contains(document.activeElement)).toBe(true);
        // Remove last widget w2 -> focus recovers to .dash-root (NOT BODY)!
        liveGrid.draw({...dTwo,widgets:[]},cat);
        expect(document.activeElement).toBe(dashRoot);
        liveGrid.dispose();

        // #21 & #22: dashboard/panel.ts defers scheme disposal while pressed AND keeps saving=true / skips post-dispose app.say during store()!
        const {mount} = await import("../../web/dashboard/panel.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (type: string) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)))) fn([ev(type)]);
            }
        };
        let panelTitles: {id: string; title: string}[] = [{id:"session",title:"세션 초기"}];
        const layoutDoc: LayoutDocument = {schemaVersion:1,id:"l1",title:"배치",root:{tabs:["session"]}};
        let holdListRefresh = false;
        const refreshGate = deferred<unknown>();
        const say = vi.fn();
        const request = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "dashboardList") {
                if (holdListRefresh) return refreshGate.promise;
                return {items:[{id:params?.kind === "layout" ? "l1" : "d1",revision:1,builtin:false,doc:params?.kind === "layout" ? layoutDoc : dEdit}],selected:params?.kind === "layout" ? "l1" : "d1",standard:params?.kind === "layout" ? layoutDoc : dEdit};
            }
            if (action === "dashboardCatalog") return {...cat,panels:panelTitles};
            if (action === "dashboardCheck") return {problems:[]};
            if (action === "dashboardSave") return {revision:2};
            if (action === "dashboardSelect") return {};
            if (action === "usageRead") return {accounts:[]};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push({topics,fn}); return () => undefined; },
            failed:vi.fn(),say,open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle(50);

        // #22: Switch to layout + edit -> press pointer inside frame -> plugin.changed updates catalog.panels -> scheme stays alive until pointerup!
        const layoutBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "화면 배치")!;
        click(layoutBtn);
        await settle(50);
        const editBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "편집")!;
        click(editBtn);
        await settle(30);
        const schemeElBefore = inPage(root).querySelector(".dash-scheme")!;
        expect(schemeElBefore).not.toBeNull();
        const frameEl = inPage(root).querySelector(".dash-root")!;
        frameEl.dispatchEvent(new Event("pointerdown",{bubbles:true}));
        panelTitles = [{id:"session",title:"세션 갱신"}];
        for (const {fn} of listeners) fn([ev("plugin.changed")]);
        await settle(260);
        // Must NOT have disposed/replaced scheme mid-press!
        expect(inPage(root).querySelector(".dash-scheme")).toBe(schemeElBefore);
        window.dispatchEvent(new Event("pointerup"));
        await settle(40);
        // After pointer release, scheme rebuilds with updated title!
        expect(inPage(root).querySelector(".dash-scheme")).not.toBe(schemeElBefore);
        expect(inPage(root).textContent).toContain("세션 갱신");

        // #21: Rename + trigger review/save while post-save lists.refresh() is held -> dirty() stays true while refreshing, and disposing emits 0 post-dispose app.say!
        const nameInput = inPage(root).all.find(e => e.tag === "input") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
        nameInput.value = "바꾼 배치";
        nameInput.oninput?.({target:nameInput} as unknown as Event);
        await settle(20);
        holdListRefresh = true;
        const reviewBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "변경 검토")!;
        click(reviewBtn);
        await settle(30);
        const dlgSave = inPage(document.body).all.find(e => e.tag === "button" && e.textContent === "저장")!;
        click(dlgSave);
        await settle(30);
        expect(panel.dirty?.()).toBe(true);
        panel.dispose();
        refreshGate.resolve({items:[{id:"l1",revision:2,builtin:false,doc:{...layoutDoc,title:"바꾼 배치"}}],selected:"l1",standard:layoutDoc});
        await settle(40);
        expect(say).not.toHaveBeenCalled();
    });
});
