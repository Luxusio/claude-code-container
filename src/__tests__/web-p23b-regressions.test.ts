import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import type { DashboardDocument } from "../dashboard/domain/index.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = (ms = 35) => new Promise(r => setTimeout(r,ms));
const ev = (type: string, extra: Partial<ServerEvent> = {}): ServerEvent => ({sequence:1,at:Date.now(),type,...extra});
const click = (el: StandInElement) => (el as unknown as HTMLElement).click();

class MockHtmlElement extends StandInElement {}
class MockSvgElement extends StandInElement {}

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
        const origSetAttr = el.setAttribute.bind(el);
        el.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") el.className = value;
            if (name.startsWith("data-")) {
                const camel = name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase());
                el.dataset[camel] = value;
            }
        };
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
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined,cursor:"",translate:""});
        let hiddenVal = el.hidden;
        Object.defineProperty(el,"hidden",{
            get() { return hiddenVal; },
            set(next: boolean) {
                hiddenVal = Boolean(next);
                if (hiddenVal && el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
            },
            configurable:true,
        });
        const captured = new Set<number>();
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000,offsetHeight:100,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1,validity:{badInput:false},selectionStart:0,selectionEnd:0,selectionDirection:"none"});
        (el as unknown as {setPointerCapture: (id: number) => void}).setPointerCapture = id => { captured.add(id); };
        (el as unknown as {releasePointerCapture: (id: number) => void}).releasePointerCapture = id => { captured.delete(id); };
        (el as unknown as {hasPointerCapture: (id: number) => boolean}).hasPointerCapture = id => captured.has(id);
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {replaceWith: (...nodes: (StandInElement | string)[]) => void}).replaceWith = (...nodes) => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return;
            const i = p.children.indexOf(el);
            if (i < 0) return;
            const hadActive = el.contains(document.activeElement);
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = p;
            (el as unknown as {parent?: StandInElement}).parent = undefined;
            p.children.splice(i,1,...nodes);
            if (hadActive && !p.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        (el as unknown as {click: () => void}).click = () => {
            const e = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(e);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!e.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {setSelectionRange: (s: number, e: number, d?: string) => void}).setSelectionRange = (s,e,d) => {
            (el as unknown as {selectionStart: number; selectionEnd: number; selectionDirection: string}).selectionStart = s;
            (el as unknown as {selectionStart: number; selectionEnd: number; selectionDirection: string}).selectionEnd = e;
            if (d) (el as unknown as {selectionDirection: string}).selectionDirection = d;
        };
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
        (el as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [];
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:200,bottom:200,width:200,height:200,x:0,y:0,toJSON:() => ({})});
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (e: Event) => {
            if (!e.target) Object.defineProperty(e,"target",{value:el,configurable:true});
            let cur: StandInElement | undefined = el;
            let orig = true;
            while (cur) {
                Object.defineProperty(e,"currentTarget",{value:cur,configurable:true});
                const res = cur === el ? origDispatch(e) : EventTarget.prototype.dispatchEvent.call(cur,e);
                if (cur === el) orig = res;
                const prop = (cur as unknown as Record<string,unknown>)["on" + e.type];
                if (typeof prop === "function") (prop as (x: Event) => void)(e);
                if (!e.bubbles || (e as {cancelBubble?: boolean}).cancelBubble) break;
                cur = (cur as unknown as {parent?: StandInElement}).parent;
            }
            return orig;
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => {
            if (sel === ":popover-open") return (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            if (sel === ":modal") return el.tag === "dialog" && (el as unknown as {open?: boolean}).open === true;
            if (sel === "[hidden]") return el.hidden;
            if (sel === "textarea" || sel === "input" || sel === "select" || sel === "button") return el.tag === sel;
            if (sel.includes("input") && sel.includes("textarea")) return ["input","textarea","select"].includes(el.tag);
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === "dialog" || sel === "button" || sel === ".tile" || sel === ".ui-menu:popover-open") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (sel === ".ui-menu:popover-open" && cur.className.split(" ").includes("ui-menu") && (cur as unknown as {_popoverOpen?: boolean})._popoverOpen) return cur;
                    if (sel === ".tile" && cur.className.split(" ").includes("tile")) return cur;
                    if (cur.tag === sel) return cur;
                }
                return null;
            }
            if (sel === "[hidden]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.hidden) return cur;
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
            if (sel === "dialog[open]" || sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === "details[data-key]") return el.all.filter(c => c.tag === "details" && c.dataset.key !== undefined);
            if (sel === "input,textarea") return el.all.filter(c => c.tag === "input" || c.tag === "textarea");
            if (sel === "input,textarea,.ui-select") return el.all.filter(c => c.tag === "input" || c.tag === "textarea" || c.className.split(" ").includes("ui-select"));
            if (sel.startsWith('[data-key="') && sel.endsWith('"]')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => c.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        };
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names().filter(n => !more.includes(n)),...more].join(" "); },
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
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(new MockHtmlElement("html")),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(new MockHtmlElement(tag)),
        createElementNS:(_ns: string, tag: string) => enhance(new MockSvgElement(tag)),
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    vi.stubGlobal("HTMLElement",MockHtmlElement);
    vi.stubGlobal("SVGElement",MockSvgElement);
    vi.stubGlobal("HTMLButtonElement",MockHtmlElement);
    vi.stubGlobal("HTMLTextAreaElement",MockHtmlElement);
    vi.stubGlobal("HTMLInputElement",MockHtmlElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("EventTarget",EventTarget);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("location",{origin:"http://127.0.0.1:4321",pathname:"/",hash:""});
    vi.stubGlobal("matchMedia",() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    const storage = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => storage.get(k) ?? null,
        setItem:(k: string, v: string) => { storage.set(k,String(v)); },
        removeItem:(k: string) => { storage.delete(k); },
    });
    vi.stubGlobal("window",{
        innerWidth:1200,innerHeight:800,
        addEventListener:winTarget.addEventListener.bind(winTarget),
        removeEventListener:winTarget.removeEventListener.bind(winTarget),
        dispatchEvent:winTarget.dispatchEvent.bind(winTarget),
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
        matchMedia:() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}),
    });
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    return {body,winTarget};
}

function deferred<T>() {
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((res,rej) => { resolve = res; reject = rej; });
    return {promise,resolve,reject};
}

function matchesTopic(topics: string[], type: string) {
    return topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)));
}

function makeApp(handler: (action: string, params: Record<string,unknown>, signal?: AbortSignal) => Promise<unknown> | unknown) {
    const subs = new Set<{topics: string[]; fn: (events: ServerEvent[], gap: boolean) => void}>();
    const calls: {action: string; params: Record<string,unknown>}[] = [];
    const failed = vi.fn();
    const say = vi.fn();
    const open = vi.fn();
    const select = vi.fn();
    const confirm = vi.fn(async () => true);
    const request = async <T>(action: string, params: object = {}, signal?: AbortSignal): Promise<T> => {
        calls.push({action,params:params as Record<string,unknown>});
        return await handler(action,params as Record<string,unknown>,signal) as T;
    };
    const app: App = {
        request:request as App["request"],
        change:async ({run,shown,visible,done}) => {
            try {
                const value = await run((action,params) => request(action,params));
                const seen = (shown?.() ?? true) && (visible?.() ?? true);
                if (!seen) {
                    const msg = done(value);
                    if (typeof msg === "string") say(msg);
                }
                return {value,told:!seen};
            } catch (error) {
                const seen = (shown?.() ?? true) && (visible?.() ?? true);
                if (!seen) {
                    const {markTold} = await import("../../web/app/errors.js");
                    markTold(error);
                    failed(error);
                }
                throw error;
            }
        },
        onEvents(topics,fn) {
            const entry = {topics,fn};
            subs.add(entry);
            return () => subs.delete(entry);
        },
        open,select,say,failed,confirm,
    };
    return {
        app,calls,failed,say,open,select,confirm,
        emit:(type: string, extra: Partial<ServerEvent> = {}, gap = false) => {
            const event = ev(type,extra);
            for (const s of [...subs]) if (matchesTopic(s.topics,type) || gap) s.fn([event],gap);
        },
    };
}

describe("Pass 23 Wave B regressions (automation, assistant, applet, boards, home, dashboard)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("Auto #1 & #2: namesFrom separates failedAt from at, bounds lists LRU at 200, and applies per-from backoff before uses is known",async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {namesFrom} = await import("../../web/automation/names.js");

        let clock = 1000;
        let failNext = false;
        let count = 0;
        const {app} = makeApp((_action,params) => {
            count++;
            if (failNext) return Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
            const from = params.from as string;
            const given = params.given as Record<string,string>;
            return {uses:["conn"],choices:[{value:"v1",label:`${from}:${given.conn ?? ""}:#${count}`}]};
        });
        const names = namesFrom(app,vi.fn(),() => clock);

        // Auto #1: Initial success at t=1000 -> forced refresh fails at t=15000 -> read(..., 10000) at t=16000 MUST retry instead of returning stale #1!
        const first = await names.read("slack/ch",{conn:"c1"});
        expect(first[0].label).toBe("slack/ch:c1:#1");
        clock = 15000;
        failNext = true;
        await expect(names.read("slack/ch",{conn:"c1"},0)).rejects.toThrow();
        expect(names.cached?.("slack/ch",{conn:"c1"})?.[0].label).toBe("slack/ch:c1:#1");

        clock = 16000;
        failNext = false;
        const retried = await names.read("slack/ch",{conn:"c1"},10000);
        expect(retried[0].label).toBe("slack/ch:c1:#3");

        // Auto #2a: Per-from backoff before `uses` is learned prevents storm on unrelated `given` changes!
        const beforeFailStorm = count;
        failNext = true;
        names.of("jira/proj",{a:"1"},"p1");
        await settle(20);
        expect(count).toBe(beforeFailStorm + 1);
        clock += 5000;
        const labelWhileBackedOff = names.of("jira/proj",{a:"2",body:"changed"},"p1");
        await settle(20);
        expect(count).toBe(beforeFailStorm + 1);
        expect(labelWhileBackedOff).toContain("이름을 찾지 못함");
        clock += 61000;
        names.of("jira/proj",{a:"3"},"p1");
        await settle(20);
        expect(count).toBe(beforeFailStorm + 2);

        // Auto #2b: LRU cap bounds lists to 200 entries (oldest evicted, newest kept)!
        failNext = false;
        for (let i = 0; i < 215; i++) await names.read("slack/ch",{conn:"k" + i});
        expect(names.cached?.("slack/ch",{conn:"k0"})).toBeUndefined();
        expect(names.cached?.("slack/ch",{conn:"k214"})).toBeTruthy();
    });

    it("Auto #3, #4 & #5: head clears stale w.startIn, history keeps error details open/closed state, and replies clears on automationAnswer success & dispose",async () => {
        const {body} = setupDom();
        const {workHead} = await import("../../web/automation/head.js");
        const {runHistory} = await import("../../web/automation/history.js");

        // Auto #3: workHead clears w.startIn when project disappears from projects!
        let projects = [{id:"p1",name:"가게"},{id:"p2",name:"창고"}];
        const work = {name:"규칙",startIn:"p1" as string | undefined,rule:{id:"r1",name:"규칙",enabled:true,active:1,revision:1,needsProject:true,problems:[],unread:[],versions:[],reviewed:[],since:0},draft:{trigger:{type:"manual",settings:{}},limit:1,steps:[]},problems:[]};
        const started = vi.fn(async () => undefined);
        const panelEl = inPage(document.createElement("div"));
        const head = workHead({
            panel:panelEl as unknown as HTMLElement,
            now:() => ({work:work as never,view:"edit",importing:false,projects}),
            back:vi.fn(),moved:vi.fn(),renamed:vi.fn(),turnTo:vi.fn(),runList:vi.fn(),
            save:vi.fn(async () => undefined),apply:vi.fn(async () => undefined),enable:vi.fn(async () => undefined),
            start:started,share:vi.fn(),remove:vi.fn(),
        });
        body.append(head.root as unknown as StandInElement);
        head.draw();
        projects = [{id:"p2",name:"창고"}];
        // Even before head redraws, missing() checks live projects and blocks start!
        click((head.root as unknown as StandInElement).all.find(e => e.tag === "button" && e.textContent.trim() === "직접 시작")!);
        expect(started).not.toHaveBeenCalled();
        expect(work.startIn).toBeUndefined();
        expect((head.root as unknown as StandInElement).textContent).toContain("시작할 프로젝트를 선택하세요.");

        // Auto #4 & #5: runHistory preserves expanded & collapsed details[data-key] and clears replies on automationAnswer success & dispose!
        let msg = "m1";
        let failAnswer = true;
        const makeRun = (endedAt?: number) => ({
            id:"run1",rule:"r1",name:"규칙",version:1,event:{type:"manual",data:{}},status:endedAt ? "done" : "waiting",createdAt:1,endedAt,message:msg,sessions:[],
            steps:[
                {id:"s1",type:"delay",title:"오류1",activity:{state:"failed",group:0,attempts:[],input:{},requestId:"rq1",error:{code:"offline",message:"",details:{x:1}}}},
                {id:"s2",type:"delay",title:"오류2",activity:{state:"failed",group:0,attempts:[],input:{},requestId:"rq2",error:{code:"code",message:"boom",details:{x:2}}}},
                {id:"s3",type:"delay",title:"대기",activity:{state:"waiting",group:0,attempts:[],input:{},requestId:"rq3",wait:{id:"w1",reason:"answer",question:"답?"}}},
            ],
        });
        let runEndedAt: number | undefined;
        const {app} = makeApp(action => {
            if (action === "automationRun") return makeRun(runEndedAt);
            if (action === "automationAnswer") return failAnswer ? Promise.reject(new Error("fail")) : {};
            return {};
        });
        const histBody = inPage(document.createElement("div"));
        body.append(histBody);
        const hist = runHistory(histBody as unknown as HTMLElement,{
            app,title:s => s,startedBy:s => s,named:() => true,
            again:async () => { await hist.draw("r1","run1",() => true); },
            open:vi.fn(),released:async () => undefined,failed:vi.fn(),
        });
        await hist.draw("r1","run1",() => true);
        const d1 = histBody.querySelector('[data-key="error s1"]') as unknown as HTMLDetailsElement;
        const d2 = histBody.querySelector('[data-key="error s2"]') as unknown as HTMLDetailsElement;
        expect(d1.open).toBe(false);
        expect(d2.open).toBe(true);
        d1.open = true;
        d2.open = false;
        msg = "m2";
        await hist.draw("r1","run1",() => true);
        expect((histBody.querySelector('[data-key="error s1"]') as unknown as HTMLDetailsElement).open).toBe(true);
        expect((histBody.querySelector('[data-key="error s2"]') as unknown as HTMLDetailsElement).open).toBe(false);

        // Type reply -> failed submit preserves draft -> successful submit clears draft!
        const replyEl = () => histBody.querySelector('[data-key="run1 w1"]') as unknown as HTMLInputElement & StandInElement;
        replyEl().value = "내 답변";
        replyEl().dispatchEvent(new Event("input",{bubbles:true}));
        click(histBody.querySelector('[data-key="run1 w1 send"]')!);
        await settle(40);
        expect(replyEl().value).toBe("내 답변");
        failAnswer = false;
        msg = "m3";
        click(histBody.querySelector('[data-key="run1 w1 send"]')!);
        await settle(40);
        expect(replyEl().value).toBe("");
        hist.dispose();
    });

    it("Asst #1 & #2: stale loadOlder never reverts locally answered question or resent unsure user entry, and takeLeft preserves composer caret",async () => {
        const {body} = setupDom();
        const {leaveValue,notifyLeft} = await import("../../web/app/written.js");

        const qOlder = {id:"e-q0",kind:"question",at:1,text:"옛 질문?",choices:["예","아니오"]};
        const uOlder = {id:"e-u0",kind:"user",at:2,text:"옛 메시지",reach:"unsure"};
        const newer = {id:"e-new",kind:"answer",at:3,text:"최신"};
        const olderDef = deferred<unknown>();
        let readCalls = 0;
        const {app} = makeApp((action,params) => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "assistantRead") {
                if (params.before) return olderDef.promise;
                readCalls++;
                return {agreed:true,status:{state:"idle"},working:0,seen:"e-new",missed:{done:0,attention:0,questions:0,answers:0},entries:[newer],more:true,work:{},rules:{}};
            }
            if (action === "assistantSearch") return {entries:[qOlder,uOlder],more:false,work:{},rules:{}};
            if (action === "assistantAnswer" || action === "assistantSay") return {};
            return {};
        });
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app);
        panel.setVisible(true);
        await settle(80);

        // Asst #2: Focus composer with caret in middle -> cross-tab draft prepends and shifts caret by prefix length!
        const field = root.querySelector(".talk-write")!.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        field.focus();
        field.value = "world";
        field.setSelectionRange(2,2,"forward");
        leaveValue("assistant",{draft:"hello",own:[]},{},false);
        notifyLeft();
        await settle(30);
        expect(field.value).toBe("hello\n\nworld");
        expect(field.selectionStart).toBe(9);
        expect(field.selectionEnd).toBe(9);

        // Asst #1: Trigger loadOlder (held) -> open search -> answer qOlder -> close search -> resolve stale loadOlder -> qOlder stays answered!
        click(root.all.find(e => e.tag === "button" && e.textContent.includes("이전 대화 보기"))!);
        await settle(20);
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        const sInput = root.querySelector(".talk-search")!.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        sInput.value = "옛";
        sInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "예")!);
        await settle(40);
        // Close search before stale loadOlder resolves!
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        await settle(30);
        const readsBeforeOlder = readCalls;
        olderDef.resolve({agreed:true,status:{state:"idle"},working:0,seen:"e-new",missed:{done:0,attention:0,questions:0,answers:0},entries:[qOlder],more:false,work:{},rules:{}});
        await settle(60);
        // qOlder MUST stay answered (no choice buttons rendered!) and no extra refresh loop needed because remembered had it!
        expect(root.all.some(e => e.tag === "button" && e.textContent.trim() === "아니오")).toBe(false);
        expect(readCalls).toBe(readsBeforeOlder);
        panel.dispose();
    });

    it("Applet #1-#4: addFromSkill/makeApplet report aborted errors without silent drop, again() syncs covers & keeps now focus, stale draft keys clear dirty(), and CSS wraps examples",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // Applet #4 CSS check
        const css = readFileSync(resolve(process.cwd(),"web/applet/applet.css"),"utf8");
        expect(css).toMatch(/\.applet-examples>\.ui-button\{[^}]*white-space:normal/);
        expect(css).toMatch(/\.applet-examples>\.ui-button\{[^}]*max-width:100%/);

        // Applet #1: addFromSkill aborted mid-request still reports error via app.failed (not silently swallowed)!
        const createDef = deferred<unknown>();
        const {app:mApp,failed:mFailed,say:mSay} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "pluginSkills") return {skills:[]};
            if (action === "appletCreate") return createDef.promise;
            return {};
        });
        setPage({app:mApp,store:{options:() => ({defaultTool:"claude",missing:[]}),home:() => ({id:"h1",elsewhere:[]}),setHome:vi.fn()} as never} as never);
        const {addFromSkill} = await import("../../web/applet/make.js");
        const ac1 = new AbortController();
        const addP = addFromSkill(mApp,{plugin:"kit",skill:"sum",command:"/sum",description:"",callable:true},"p1",ac1.signal);
        await settle(40);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(20);
        ac1.abort();
        createDef.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await addP;
        expect(mFailed).toHaveBeenCalledTimes(1);

        // Applet #2 & #3: mountApplet stale draft cleanup + again() syncs covers & keeps now focus!
        const {mountApplet} = await import("../../web/applet/widget.js");
        const baseApplet = {id:"app-p23",name:"앱",icon:"spark" as const,project:"p1",runtime:"claude" as const,work:{task:"일"},rule:"r1",revision:1,at:1,enabled:true};
        const r0 = {id:"run-0",name:"앱",status:"running",createdAt:10,sessions:[{project:"p1",session:"s0"}]};
        let runsRes = [r0];
        const {app:wApp} = makeApp(action => {
            if (action === "automationRuns") return {runs:runsRes};
            if (action === "appletRun") return {run:"run-missing"};
            if (action === "inboxList") return {notices:[]};
            return {};
        });
        // Mount with input "메모" + choice "환경" -> type draft -> dispose -> remount with "메모" removed & "환경" choices changed -> dirty() MUST be false!
        const rA = inPage(document.createElement("div"));
        body.append(rA);
        const pA = mountApplet(rA as unknown as HTMLElement,wApp,{...baseApplet,inputs:[{name:"메모",kind:"text"},{name:"환경",kind:"choice",choices:["staging","dev"]}]},{covers:vi.fn(),open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        const memoIn = rA.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        memoIn.value = "지워질 초안";
        memoIn.dispatchEvent(new Event("input",{bubbles:true}));
        expect(pA.dirty?.()).toBe(true);
        pA.dispose();

        const coversMock = vi.fn();
        const rB = inPage(document.createElement("div"));
        const tileWrap = inPage(document.createElement("div"));
        tileWrap.className = "tile";
        tileWrap.dataset.size = "medium";
        tileWrap.append(rB);
        body.append(tileWrap);
        const pB = mountApplet(rB as unknown as HTMLElement,wApp,{...baseApplet,inputs:[{name:"환경",kind:"choice",choices:["dev","prod"]}]},{covers:coversMock,open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        expect(pB.dirty?.()).toBe(false);
        pB.setVisible(true);
        await settle(60);
        // Submit -> awaitingStart() with missing run -> covers([]) -> click 다시 -> syncCovered() restores ["s0"] and focus stays on .applet-now!
        rB.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        expect(coversMock.mock.calls.at(-1)?.[0]).toEqual([]);
        const againBtn = rB.querySelector('[data-key="again"]')!;
        expect(againBtn).toBeTruthy();
        click(againBtn);
        await settle(30);
        expect(coversMock.mock.calls.at(-1)?.[0]).toEqual(["s0"]);
        expect(rB.querySelector(".applet")?.dataset.view).toBe("now");
        expect(document.activeElement).toBe(rB.querySelector(".applet-now"));
        expect(mSay).not.toHaveBeenCalled();
        pB.dispose();
    });

    it("Boards #1: unrelated issue gaining/losing session preserves focused asks textarea with zero inboxList refetch",async () => {
        const {body} = setupDom();
        let stageIssues: unknown[] = [
            {key:"A-1",title:"알파",status:"Open",url:"",progress:{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}},
            {key:"A-2",title:"베타",status:"Open",url:""},
        ];
        const {app,calls,emit} = makeApp(action => {
            if (action === "integrationState") return {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}],watches:[]};
            if (action === "boardIssues") return {connection:"c1",more:false,issues:stageIssues};
            if (action === "boardProgress") return {progress:Object.fromEntries((stageIssues as {key: string; progress?: unknown}[]).filter(i => i.progress).map(i => [i.key,i.progress]))};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "inboxList") return {notices:[{id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"답할까요?",at:1,feature:"session",project:"p1",session:"s1",attention:true,answerable:true,reply:true,read:false,choices:[]}]};
            return {};
        });
        const {mountStage} = await import("../../web/boards/stage.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const stage = mountStage(root as unknown as HTMLElement,app,{id:"w1",type:"ccc.issues",rect:[0,0,6,4],automationId:"a1",settings:{connection:"c1",query:"project = P"}},
            {automations:[{id:"a1",title:"자동",enabled:true}],projects:[{id:"p1",name:"가게"}],widgets:[],panels:[]} as Catalog,
            {covers:vi.fn(),home:"h1"});
        stage.setVisible(true);
        await settle(80);
        const replyTa = root.querySelector("textarea")!;
        replyTa.focus();
        const inboxBefore = calls.filter(c => c.action === "inboxList").length;
        stageIssues = [
            {key:"A-1",title:"알파",status:"Open",url:"",progress:{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}},
            {key:"A-2",title:"베타",status:"Open",url:"",progress:{state:"doing",session:{project:"p1",session:"s2"}}},
        ];
        emit("integration.changed",{});
        await settle(260);
        expect(calls.filter(c => c.action === "inboxList").length).toBe(inboxBefore);
        expect(replyTa.isConnected).toBe(true);
        expect(document.activeElement).toBe(replyTa);
        stage.dispose();
    });

    it("Home #1-#5: work.ts child-session runs surface on parent job, edit.ts marks data-fixed & filters pointerId, and arrange.ts filters pointerId",async () => {
        const {body} = setupDom();
        // Home #3: jobs() merges child-session failed/waiting automation run onto parent job with bad > wait priority!
        const {jobs} = await import("../../web/home/work.js");
        const parent = {id:"s-parent",project:"p1",projectName:"가게",title:"부모",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},createdAt:10};
        const child = {id:"s-child",project:"p1",projectName:"가게",title:"자식",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},parent:"s-parent",origin:"agent",createdAt:20};
        const res = jobs([parent as never,child as never],[],[
            {id:"run-wait",name:"대기 자동화",status:"waiting",createdAt:30,sessions:[{project:"p1",session:"s-child"}]},
            {id:"run-fail",name:"실패 자동화",status:"failed",createdAt:40,sessions:[{project:"p1",session:"s-child"}]},
        ]);
        expect(res.length).toBe(1);
        expect(res[0].id).toBe("s-parent");
        expect(res[0].tone).toBe("bad");
        expect(res[0].run).toBe("run-fail");
        expect(res[0].detail).toContain("자동화:");

        // Home #4 CSS check
        const editCss = readFileSync(resolve(process.cwd(),"web/home/edit.css"),"utf8");
        expect(editCss).toMatch(/\.home-tools\[data-fixed\]\{[^}]*cursor:default/);
        expect(editCss).toMatch(/\.home-tools\[data-fixed\]>\.home-grip\{display:none\}/);

        // Home #4 & #5: editHome marks fixed parts data-fixed and ignores foreign pointerId during drag!
        const {setPage} = await import("../../web/app/page.js");
        const {app} = makeApp(action => {
            if (action === "dashboardList") return {items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[],home:{main:"work",order:["todo","notices"],hidden:[]}}}],selected:"h1"};
            if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
            return {};
        });
        setPage({app,store:{home:() => ({id:"h1",elsewhere:[]}),setHome:vi.fn(),options:() => ({})} as never} as never);
        const {homes} = await import("../../web/home/homes.js");
        await homes().load();
        const {editHome} = await import("../../web/home/edit.js");
        const page = inPage(document.createElement("div"));
        const workEl = inPage(document.createElement("section"));
        const asstEl = inPage(document.createElement("section"));
        const todoEl = inPage(document.createElement("section"));
        const noticesEl = inPage(document.createElement("section"));
        const boardEl = inPage(document.createElement("section"));
        const foot = inPage(document.createElement("footer"));
        page.append(workEl,asstEl,todoEl,noticesEl,boardEl,foot);
        body.append(page);
        const ac = new AbortController();
        const editP = editHome({app,page:page as unknown as HTMLElement,foot:foot as unknown as HTMLElement,parts:[
            {id:"work",title:"진행 중",element:workEl as unknown as HTMLElement},
            {id:"assistant",title:"메인 에이전트",element:asstEl as unknown as HTMLElement},
            {id:"todo",title:"할 일",element:todoEl as unknown as HTMLElement},
            {id:"notices",title:"알림",element:noticesEl as unknown as HTMLElement},
            {id:"board",title:"보드",element:boardEl as unknown as HTMLElement},
        ],saved:vi.fn(),signal:ac.signal});
        await settle(50);
        expect(workEl.querySelector(".home-tools")?.hasAttribute("data-fixed")).toBe(true);
        expect(asstEl.querySelector(".home-tools")?.hasAttribute("data-fixed")).toBe(true);
        expect(todoEl.querySelector(".home-tools")?.hasAttribute("data-fixed")).toBe(false);

        // Start drag on todo handle with pointerId=1 -> pointermove/pointerup with pointerId=2 MUST be ignored!
        const todoHandle = todoEl.querySelector(".home-tools")!;
        todoHandle.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:1,clientY:50}));
        expect(todoEl.className).toContain("home-moving");
        todoHandle.dispatchEvent(Object.assign(new Event("pointermove",{bubbles:true}),{pointerId:2,clientY:300}));
        expect(todoEl.style.translate).toBe("");
        todoHandle.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerId:2}));
        expect(todoEl.className).toContain("home-moving");
        todoHandle.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerId:1}));
        expect(todoEl.className).not.toContain("home-moving");
        ac.abort();
        await editP;
    });

    it("Dash #1 & #2: actionButton preserves open Intent & uncertain status across rebuild, sample omits data.key, and pluginView setScope keeps focus off BODY",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {mountWidget} = await import("../../web/dashboard/widgets.js");

        let failUncertain = true;
        const {app,calls} = makeApp(action => {
            if (action === "dashboardStart") {
                if (failUncertain) return Promise.reject(new RequestError("unconfirmed","확인 안 됨",undefined,{kind:"unsure"}));
                return {run:"r-ok"};
            }
            if (action === "pluginList") return {plugins:[]};
            return {};
        });
        const cat: Catalog = {
            automations:[{id:"a1",title:"빌드 v1",enabled:true}],
            projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
            widgets:[
                {id:"ccc.action",title:"실행",minimum:[3,2],settings:[],source:{automation:true},available:true},
                {id:"plug.view",title:"뷰",plugin:"notes",minimum:[3,2],settings:[],source:{view:"main"},available:true},
            ],
            panels:[],
        };
        const b1 = inPage(document.createElement("div"));
        const bSample = inPage(document.createElement("div"));
        body.append(b1,bSample);
        const c1 = mountWidget(b1 as unknown as HTMLElement,app,{id:"w-p23",type:"ccc.action",rect:[0,0,3,2],automationId:"a1"},cat,{},false,"h-p23");
        const cSample = mountWidget(bSample as unknown as HTMLElement,app,{id:"w-p23",type:"ccc.action",rect:[0,0,3,2],automationId:"a1"},cat,{},true,"h-p23");
        expect(bSample.querySelector("button")?.dataset.key).toBeUndefined();

        click(b1.querySelector("button")!);
        await settle(40);
        expect(b1.textContent).toContain("다시 누르면 같은 실행을 요청합니다.");
        const firstReqId = calls[0].params.requestId;
        c1.dispose();

        // Rebuild widget -> keeps uncertain text and sends identical requestId on retry!
        const b2 = inPage(document.createElement("div"));
        body.append(b2);
        const c2 = mountWidget(b2 as unknown as HTMLElement,app,{id:"w-p23",type:"ccc.action",rect:[0,0,3,2],automationId:"a1"},{...cat,automations:[{id:"a1",title:"빌드 v2",enabled:true}]},{},false,"h-p23");
        expect(b2.textContent).toContain("다시 누르면 같은 실행을 요청합니다.");
        failUncertain = false;
        click(b2.querySelector("button")!);
        await settle(40);
        expect(calls[1].params.requestId).toBe(firstReqId);
        c2.dispose();
        cSample.dispose();

        // Dash #2: pluginView setScope flip preserves focus off BODY in both directions!
        const pvBody = inPage(document.createElement("div"));
        body.append(pvBody);
        const pv = mountWidget(pvBody as unknown as HTMLElement,app,{id:"w-pv",type:"plug.view",rect:[0,0,4,3],settings:{}},cat,{},false,"h-p23",undefined,vi.fn());
        await settle(40);
        const pickBtn = pvBody.all.find(e => e.tag === "button" && e.textContent.trim() === "프로젝트 고르기")!;
        pickBtn.focus();
        pv.setScope({project:"p1"});
        expect(document.activeElement).not.toBe(body);
        expect(document.activeElement).toBe(pvBody.querySelector(".dash-view"));
        pv.setScope({});
        expect(document.activeElement).not.toBe(body);
        pv.dispose();
    });
});
