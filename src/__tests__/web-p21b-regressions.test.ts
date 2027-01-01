import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import type { DashboardDocument, LayoutNode } from "../dashboard/domain/index.js";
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
        (el as unknown as {setSelectionRange: () => void}).setSelectionRange = () => undefined;
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
        (el as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [];
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (e: Event) => {
            const orig = origDispatch(e);
            const prop = (el as unknown as Record<string,unknown>)["on" + e.type];
            if (typeof prop === "function") (prop as (x: Event) => void)(e);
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
            if (sel === ".dash-widget" || sel === ".dash-root" || sel === ".dash-narrow" || sel === ".tile" || sel === "dialog") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (sel.startsWith(".") ? cur.className.split(" ").includes(sel.slice(1)) : cur.tag === sel) return cur;
                }
                return null;
            }
            if (sel === "[data-entry]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.dataset.entry !== undefined) return cur;
                }
                return null;
            }
            if (sel === "[inert]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if ((cur as unknown as {inert?: boolean}).inert) return cur;
                }
                return null;
            }
            if (sel === "[hidden]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.hidden) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog[open]") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".talk-write textarea") {
                const wb = el.all.find(c => c.className.split(" ").includes("talk-write"));
                return wb ? wb.all.filter(c => c.tag === "textarea") : [];
            }
            if (sel === ".dash-code>textarea") {
                const dc = el.all.find(c => c.className.split(" ").includes("dash-code"));
                return dc ? dc.children.filter((c): c is StandInElement => typeof c !== "string" && c.tag === "textarea") : [];
            }
            if (sel === ".dash-code>div") {
                const dc = el.all.find(c => c.className.split(" ").includes("dash-code"));
                return dc ? dc.children.filter((c): c is StandInElement => typeof c !== "string" && c.tag === "div") : [];
            }
            if (sel.startsWith('[data-key="') && sel.endsWith('"]')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith('[data-block="') && sel.includes(".auto-open")) {
                const block = sel.slice('[data-block="'.length,sel.indexOf('"]'));
                const card = el.all.find(c => c.dataset.block === block);
                const open = card?.all.find(c => c.className.split(" ").includes("auto-open"));
                return open ? open.all.filter(c => ["textarea","input","select","button"].includes(c.tag)) : [];
            }
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => c.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open",oldState:"closed"});
            el.dispatchEvent(before);
            if (before.defaultPrevented) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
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

describe("Pass 21 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); setupDom(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("automation #21 & #24: applied() still calls stored() when list() fails, and save/rename restore prev w.sent on definite errors", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {ruleActions} = await import("../../web/automation/actions.js");
        const {begin,blank} = await import("../../web/automation/work.js");
        const baseRule = {id:"r1",name:"규칙",enabled:false,active:0,revision:1,problems:[],unread:[],versions:[],reviewed:[],since:0,project:"p1",definition:blank()};
        const activated = {...baseRule,enabled:true,active:2,revision:2};
        const stored = vi.fn();
        let saveError: unknown;
        let renameError: unknown;
        let listThrows = false;
        const send = vi.fn(async (action: string) => {
            if (action === "automationRead") return baseRule;
            if (action === "automationActivate") return activated;
            if (action === "automationSave") { if (saveError) throw saveError; return {...baseRule,revision:2}; }
            if (action === "automationRename") { if (renameError) throw renameError; return {...baseRule,revision:2}; }
            return {};
        });
        const app = {
            request:send,
            change:async ({run}: {run: (s: typeof send) => Promise<unknown>}) => ({value:await run(send),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const actions = ruleActions({
            app,
            head:{tell:vi.fn(),wait:vi.fn(),draw:vi.fn()},
            question:{next:() => new AbortController().signal,end:vi.fn(),setVisible:vi.fn(),dispose:vi.fn()} as never,
            onScreen:() => true,
            used:() => 0,
            listed:() => ["r1"],
            stored,
            showProblems:vi.fn(),
            started:vi.fn(),
            renewed:vi.fn(),
            replaced:vi.fn(),
            moved:vi.fn(),
            removed:vi.fn(async () => undefined),
            list:async () => { if (listThrows) throw new RequestError("offline","list failed"); },
            refresh:vi.fn(async () => undefined),
            failed:vi.fn(),
        });

        // #21: automationActivate succeeds, then list() throws -> stored() MUST still receive activated!
        const w1 = begin({rule:baseRule,name:baseRule.name,project:baseRule.project,draft:structuredClone(baseRule.definition),problems:[]});
        listThrows = true;
        await actions.apply(w1);
        expect(stored).toHaveBeenCalledWith(w1,activated,w1.saved);

        // #24a: uncertain save ("A") sets w.sent -> subsequent definite save ("B") restores w.sent to "A" (not undefined)!
        listThrows = false;
        const w2 = begin({rule:baseRule,name:"규칙 A",project:baseRule.project,draft:structuredClone(baseRule.definition),problems:[]});
        saveError = new RequestError("offline","offline");
        await actions.save(w2);
        const sentA = w2.sent;
        expect(typeof sentA).toBe("string");

        w2.name = "규칙 B";
        saveError = new RequestError("changed","conflict",undefined,{kind:"state"});
        await actions.save(w2);
        expect(w2.sent).toBe(sentA);

        // #24b: definite rename failure restores w.sent to prev (undefined on fresh work)!
        const w3 = begin({rule:baseRule,name:"초기",project:baseRule.project,draft:structuredClone(baseRule.definition),problems:[]});
        w3.name = "새 이름";
        renameError = new RequestError("invalid","bad name",undefined,{kind:"input"});
        await actions.rename(w3);
        expect(w3.sent).toBeUndefined();
    });

    it("automation #22: flow.renew() does not steal focus from an input outside flow root when pendingOpen resolves", async () => {
        const {flowView} = await import("../../web/automation/flow.js");
        const {begin,blank} = await import("../../web/automation/work.js");
        const {noChoices} = await import("../../web/automation/choices.js");
        const externalInput = document.createElement("input");
        const bar = document.createElement("div");
        const host = document.createElement("div");
        document.body.append(externalInput,bar,host);

        let ready = false;
        const w = begin({name:"테스트",project:"p1",draft:blank()});
        const catalog = {
            operations:[{id:"delay",title:"기다리기",effect:"read" as const,input:{type:"object" as const,properties:{minutes:{type:"integer" as const,title:"분"}}},output:{}}],
            events:[],codeError:null,
            triggers:[{id:"manual",title:"직접",output:{}}],
            names:{read:async () => ({}),known:() => undefined,refresh:() => undefined},
        };
        const view = flowView(w,bar,{
            catalog:catalog as never,
            choices:() => noChoices,
            choicesReady:() => ready,
            projects:[{id:"p1",name:"가게"}],
            title:t => t,
            calm:fn => fn(),
            crew:() => ({runtime:"claude",environment:"local"}),
            lacks:() => undefined,
            ran:() => false,
            skills:async () => [],
            moved:vi.fn(),open:vi.fn(),advanced:vi.fn(),history:vi.fn(),preview:vi.fn(),
            keep:vi.fn(),apply:vi.fn(),attempt:vi.fn(),ask:() => new AbortController().signal,failed:vi.fn(),
        });
        host.append(view.root);

        // Click "when" card while choicesReady() === false -> sets pendingOpen = "when".
        const whenFace = inPage(view.root).all.find(e => e.className.split(" ").includes("auto-face"))!;
        click(whenFace);

        // User moves focus to external name input before choices arrive -> renew() must NOT steal focus!
        externalInput.focus();
        expect(document.activeElement).toBe(externalInput);
        ready = true;
        view.renew();
        expect(document.activeElement).toBe(externalInput);

        view.dispose();
    });

    it("automation #20 & #23: reread() waits for actions.settled before marking gone, and openWork() runs back() when turn changed", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {mount} = await import("../../web/automation/panel.js");
        const {blank} = await import("../../web/automation/work.js");
        const r1 = {id:"r1",name:"규칙1",enabled:false,active:0,revision:1,problems:[],unread:[],versions:[],reviewed:[],since:0,project:"p1",definition:blank()};
        const listSummary = {id:"r1",name:"규칙1",enabled:false,active:0,changed:false,open:0,failed:0,project:"p1"};
        let readNotFound = false;
        let deletePending: ReturnType<typeof deferred<unknown>> | undefined;
        let readPending: ReturnType<typeof deferred<unknown>> | undefined;
        let choicesPending: ReturnType<typeof deferred<unknown>> | undefined;
        let ruleAnswer = r1;
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (event: ServerEvent) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === event.type || t.endsWith(".*") && event.type.startsWith(t.slice(0,-1)))) fn([event]);
            }
        };
        const request = vi.fn(async (action: string) => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "automationCatalog") return {operations:[],events:[],codeError:null,triggers:[{id:"manual",title:"직접",output:{}}]};
            if (action === "pluginAutomations") return {automations:[]};
            if (action === "automationList") return {rules:deletePending ? [] : [listSummary]};
            if (action === "accountList") return {accounts:[],profiles:[]};
            if (action === "pageOptions") return {defaultTool:"claude"};
            if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
            if (action === "environmentList") return {effective:{environment:"local"}};
            if (action === "automationChoices") return choicesPending ? choicesPending.promise : {checkouts:[],repositories:[],profiles:[],accounts:[]};
            if (action === "automationRuns") return {runs:[]};
            if (action === "automationDelete") return deletePending!.promise;
            if (action === "automationRead") {
                if (readPending) return readPending.promise;
                if (readNotFound) throw new RequestError("not-found","없음",undefined,{kind:"state"});
                return ruleAnswer;
            }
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
        const panel = mount(root,app,{automation:"r1"});
        panel.setVisible(true);
        await settle(80);

        // #20: Hold reread's automationRead so read()'s own loadChoices() finishes first; then hold openWork()'s loadChoices(), bump turn !== openTurn, strand focus on body, and verify back() recovers focus off document.body!
        readPending = deferred();
        emit(ev("automation.rules"));
        await settle(380);
        const split = inPage(root).all.find(e => e.className.split(" ").includes("auto-split"))!;
        const initialBtn = split.all.find(e => e.tag === "button" && !e.hidden)!;
        initialBtn.focus();
        expect(split.contains(document.activeElement)).toBe(true);
        choicesPending = deferred();
        const rp = readPending;
        readPending = undefined;
        rp.resolve({...r1,revision:2,name:"규칙1 v2"});
        await settle(40);
        const advBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "고급")!;
        click(advBtn);
        (document as unknown as {activeElement: unknown}).activeElement = document.body;
        const cp = choicesPending;
        choicesPending = undefined;
        cp.resolve({checkouts:[],repositories:[],profiles:[],accounts:[]});
        await settle(60);
        expect(document.activeElement).not.toBe(document.body);
        expect(root.contains(document.activeElement)).toBe(true);

        // #23: Trigger a held reread, then start deleting r1 (held) -> reread rejects with not-found while delete is still busy -> must wait for delete to finish (which closes w), never flashing gone banner!
        readPending = deferred();
        emit(ev("automation.rules"));
        await settle(360);
        deletePending = deferred();
        const moreBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "자동화 메뉴")!;
        click(moreBtn);
        const menuPop = (moreBtn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const delBtn = menuPop.all.find(e => e.tag === "button" && e.textContent?.includes("삭제"))!;
        click(delBtn);
        await settle(30);
        readNotFound = true;
        readPending.reject(new RequestError("not-found","없음",undefined,{kind:"state"}));
        await settle(30);
        expect(root.textContent).not.toContain("다른 곳에서 이 자동화를 삭제했습니다");
        deletePending.resolve({});
        await settle(60);
        expect(root.textContent).not.toContain("다른 곳에서 이 자동화를 삭제했습니다");

        panel.dispose();
    });

    it("assistant #25, #26, #27: reconciles work/rules monotonically, allows report handed->waiting, and keeps composition state on find(true)", async () => {
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (event: ServerEvent) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === event.type || t.endsWith(".*") && event.type.startsWith(t.slice(0,-1)))) fn([event]);
            }
        };
        let readAnswer: Record<string,unknown> = {
            agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},more:false,
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-rep",at:2,kind:"report",project:"p1",session:"s1",state:"done",text:"보고",reach:"handed"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
                {id:"e-q",at:4,kind:"question",text:"어떻게 할까요?",choices:["네"]},
            ],
            work:{s1:{state:"doing",phase:"working"}},
            rules:{"rule-1":true},
        };
        let searchPending: ReturnType<typeof deferred<Record<string,unknown>>> | undefined;
        const request = vi.fn(async (action: string) => {
            if (action === "assistantRead") return readAnswer;
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "assistantSearch") return searchPending!.promise;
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
        await settle(60);

        // #26: report reach handed -> waiting in a newer read MUST be accepted (updating text), while read stays terminal!
        readAnswer = {
            ...readAnswer,
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-rep",at:2,kind:"report",project:"p1",session:"s1",state:"done",text:"재전달 보고",reach:"waiting"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
                {id:"e-q",at:4,kind:"question",text:"어떻게 할까요?",choices:["네"]},
            ],
        };
        emit(ev("assistant.changed"));
        await settle(260);
        expect(root.textContent).toContain("재전달 보고");

        readAnswer = {
            ...readAnswer,
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-rep",at:2,kind:"report",project:"p1",session:"s1",state:"done",text:"읽음 완료 보고",reach:"read"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
                {id:"e-q",at:4,kind:"question",text:"어떻게 할까요?",choices:["네"]},
            ],
        };
        emit(ev("assistant.changed"));
        await settle(260);
        expect(root.textContent).toContain("읽음 완료 보고");

        readAnswer = {
            ...readAnswer,
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-rep",at:2,kind:"report",project:"p1",session:"s1",state:"done",text:"회귀 금지 보고",reach:"waiting"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
                {id:"e-q",at:4,kind:"question",text:"어떻게 할까요?",choices:["네"]},
            ],
        };
        emit(ev("assistant.changed"));
        await settle(260);
        expect(root.textContent).toContain("읽음 완료 보고");
        expect(root.textContent).not.toContain("회귀 금지 보고");

        // #27: Start composing in question textarea, then open search bar (find(true)) -> composingIds must NOT be cleared, so cross-tab draft stays deferred until compositionend!
        const {leaveValue,notifyLeft} = await import("../../web/app/written.js");
        const log = inPage(root).all.find(e => e.className.split(" ").includes("talk-log"))!;
        const qArea = log.all.find(e => e.tag === "textarea")!;
        qArea.focus();
        (qArea as unknown as {value: string}).value = "조합";
        const compStart = new Event("compositionstart",{bubbles:true});
        Object.defineProperty(compStart,"target",{value:qArea});
        log.dispatchEvent(compStart);
        const findBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!;
        click(findBtn);
        // Simulate a cross-tab draft arriving while still composing after find(true): MUST be deferred, NOT overwrite qArea.value!
        leaveValue("assistant-answer e-q","다른 탭 초안",{},false);
        notifyLeft();
        expect((qArea as unknown as {value: string}).value).toBe("조합");
        // Ending composition merges the deferred cross-tab draft with composed text!
        (qArea as unknown as {value: string}).value = "조합완료";
        const compEnd = new Event("compositionend",{bubbles:true});
        Object.defineProperty(compEnd,"target",{value:qArea});
        log.dispatchEvent(compEnd);
        expect((qArea as unknown as {value: string}).value).toContain("다른 탭 초안");
        expect((qArea as unknown as {value: string}).value).toContain("조합완료");

        // #25: Start search (older seq), then newer reader.read updates work s1 -> done and deletes rule-1 -> stale search resolving afterwards must keep newer work/rules!
        searchPending = deferred();
        const searchInput = inPage(root).all.find(e => e.tag === "input" && (e as unknown as {type: string}).type === "search")!;
        (searchInput as unknown as {value: string}).value = "작업";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(280);
        // Newer reader.read arrives while searchPending is still in flight!
        readAnswer = {
            ...readAnswer,
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
            ],
            work:{s1:{state:"done"}},
            rules:{},
        };
        emit(ev("assistant.changed"));
        await settle(260);
        // Now resolve stale search with OLD work ("doing") and deleted rule ("rule-1": true) -> must NOT resurrect old state!
        searchPending.resolve({
            entries:[
                {id:"e-work",at:1,kind:"work",project:"p1",session:"s1",text:"작업"},
                {id:"e-auto",at:3,kind:"automation",rule:"rule-1",text:"규칙"},
            ],
            more:false,
            work:{s1:{state:"doing",phase:"working"}},
            rules:{"rule-1":true},
        });
        await settle(50);
        expect(log.textContent).toContain("삭제한 자동화");
        expect(log.textContent).toContain("완료");
        expect(log.textContent).not.toContain("켜짐");
        expect(log.textContent).not.toContain("진행 중");

        panel.dispose();
    });

    it("applet #28, #29, #30: createSave freezes sent snapshot, widget defers runs/covers while typing, and editApplet labels optional checkbox", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        // #28: createSave freezes sent snapshot before mutation
        const {createSave} = await import("../../web/applet/model.js");
        const save = createSave({id:"a1",revision:1});
        const draft = {name:"초안 1",icon:"spark" as const,project:"p1",runtime:"claude" as const,work:{task:"일"},inputs:[]};
        let failFirst = true;
        const calls: {action: string; params: Record<string,unknown>}[] = [];
        const send = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            calls.push({action,params:params ?? {}});
            if (action === "appletSave" && failFirst) {
                failFirst = false;
                throw new RequestError("unconfirmed","lost",undefined,{kind:"unsure"});
            }
            if (action === "appletList") return {applets:[{id:"a1",rule:"r1",revision:2,enabled:true,name:"초안 1",icon:"spark",project:"p1",runtime:"claude",work:{task:"일"},inputs:[]}]};
            return {id:"a1",rule:"r1",revision:3,enabled:true};
        });
        await expect(save(send as never,draft)).rejects.toThrow();
        // Mutate draft before retrying!
        draft.name = "초안 2";
        const saved = await save(send as never,draft);
        expect(saved.revision).toBe(3);
        const secondSave = calls.filter(c => c.action === "appletSave")[1];
        expect(secondSave.params.revision).toBe(2);
        expect((secondSave.params.draft as {name: string}).name).toBe("초안 2");

        // #29: mountApplet defers runs/syncCovered while typing in form
        const {mountApplet} = await import("../../web/applet/widget.js");
        let runList: Record<string,unknown>[] = [{id:"run-1",status:"running",createdAt:100,sessions:[{project:"p1",session:"s1"}],event:{type:"manual"}}];
        const aListeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const covers = vi.fn();
        const aApp = {
            request:vi.fn(async (action: string) => {
                if (action === "automationRuns") return {runs:runList};
                if (action === "automationRun") return {...runList[0],steps:[]};
                if (action === "inboxList") return {notices:[]};
                return {};
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(aApp.request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { aListeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const aRoot = document.createElement("div");
        document.body.append(aRoot);
        const applet = {id:"a1",name:"요약",icon:"spark" as const,project:"p1",runtime:"claude" as const,work:{task:"요약"},inputs:[{name:"글",kind:"text" as const}],rule:"r1",revision:1,enabled:true,at:1};
        const panel = mountApplet(aRoot,aApp,applet,{covers,open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        panel.setVisible(true);
        await settle(60);
        expect(covers).toHaveBeenLastCalledWith(["s1"]);

        // Focus form input so lateDrawing(body) defers background updates!
        const inputEl = inPage(aRoot).all.find(e => e.tag === "input")!;
        inputEl.focus();
        covers.mockClear();
        runList = [{id:"run-1",status:"done",createdAt:100,endedAt:200,sessions:[{project:"p1",session:"s1"}],event:{type:"manual"}}];
        for (const fn of aListeners) fn([ev("automation.run")]);
        await settle(260);
        // Must NOT call covers([]) while deferred!
        expect(covers).not.toHaveBeenCalled();
        // Blur input and notify lateDrawing(body) via focusout -> commitPending calls covers([])!
        (inputEl as unknown as {blur: () => void}).blur();
        const appletBody = inPage(aRoot).querySelector(".applet")!;
        appletBody.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle(50);
        expect(covers).toHaveBeenLastCalledWith([]);
        panel.dispose();

        // #30: editApplet sets and syncs aria-label on optional checkbox
        const {editApplet} = await import("../../web/applet/edit.js");
        const ac = new AbortController();
        void editApplet(aApp,{name:"요약",icon:"spark",project:"p1",runtime:"claude",work:{task:"요약"},inputs:[{name:"본문",kind:"text"}]},{title:"앱 설정",about:"a1",action:"저장",open:true,signal:ac.signal,save:async () => undefined});
        await settle(20);
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const optBox = dlg.all.find(e => e.tag === "input" && (e as unknown as {type: string}).type === "checkbox")!;
        expect(optBox.getAttribute("aria-label")).toBe("본문 비워 둘 수 있음");
        const nameInput = dlg.all.find(e => e.tag === "input" && ((e as unknown as {ariaLabel?: string}).ariaLabel === "입력칸 이름" || e.getAttribute("aria-label") === "입력칸 이름"))!;
        (nameInput as unknown as {value: string}).value = "제목";
        nameInput.dispatchEvent(new Event("input",{bubbles:true}));
        expect(optBox.getAttribute("aria-label")).toBe("제목 비워 둘 수 있음");
        ac.abort();
    });

    it("boards #31, #32, #33: drops stale boardProgress, recovers stuck optimistic boardStart, and redraws asks on title updates", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {createIssues} = await import("../../web/boards/source.js");
        const listeners: {topics: string[]; fn: (events: ServerEvent[], gap?: boolean) => void}[] = [];
        const emit = (event: ServerEvent) => {
            for (const {topics,fn} of listeners) {
                if (topics.some(t => t === event.type || t.endsWith(".*") && event.type.startsWith(t.slice(0,-1)))) fn([event]);
            }
        };
        let issuesAnswer = {connection:"c1",more:false,issues:[{key:"K-1",title:"초기",status:"Open",url:"https://e/K-1"}] as {key: string; title: string; status: string; url: string; progress?: Record<string,unknown>}[]};
        let progressAnswer: Record<string,unknown> = {};
        let progressPending: ReturnType<typeof deferred<{progress: Record<string,unknown>}>> | undefined;
        let progressReject: InstanceType<typeof RequestError> | undefined;
        const request = vi.fn(async (action: string) => {
            if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]};
            if (action === "boardIssues") return issuesAnswer;
            if (action === "boardProgress") {
                if (progressPending) return progressPending.promise;
                if (progressReject) throw progressReject;
                return {progress:progressAnswer};
            }
            if (action === "boardStart") return {progress:{state:"doing",run:"run-opt"}};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push({topics,fn}); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const drawn: unknown[] = [];
        const problem = document.createElement("div");
        const entry = {id:"w1",type:"ccc.issues",rect:[0,0,6,4] as [number,number,number,number],automationId:"r1",settings:{connection:"c1",query:"project = K"}};
        const catalog: Catalog = {widgets:[],automations:[{id:"r1",title:"개발",enabled:true}],projects:[{id:"p1",name:"가게"}]};
        const src = createIssues(app,entry,catalog,problem,now => drawn.push(now),undefined);
        const panel = src.reading.panel({});
        panel.setVisible(true);
        await settle(60);

        // #31: Start older boardProgress (held), then newer boardIssues sets progress="done" -> older boardProgress must NOT roll back to "doing"!
        progressPending = deferred();
        emit(ev("board.changed"));
        await settle(250);
        issuesAnswer = {connection:"c1",more:false,issues:[{key:"K-1",title:"갱신",status:"Open",url:"https://e/K-1",progress:{state:"done"}}]};
        emit(ev("integration.changed"));
        await settle(260);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress?.state).toBe("done");

        const older = progressPending;
        progressPending = undefined;
        older.resolve({progress:{"K-1":{state:"doing"}}});
        await settle(60);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress?.state).toBe("done");

        // Fresh boardProgress returning "doing" MUST now redraw (proving following.know was restored)!
        progressAnswer = {"K-1":{state:"doing"}};
        emit(ev("board.changed"));
        await settle(260);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress?.state).toBe("doing");

        // #32: Reset to empty progress -> optimistic boardStart sets "doing" -> post-start refresh fails -> later boardProgress returns {} (same JSON as pre-start!) -> must recover back to undefined!
        progressAnswer = {};
        emit(ev("board.changed"));
        await settle(260);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress).toBeUndefined();

        progressReject = new RequestError("offline","offline");
        await src.start({key:"K-1",title:"갱신",status:"Open",url:"https://e/K-1"});
        await settle(50);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress?.state).toBe("doing");

        progressReject = undefined;
        progressAnswer = {};
        emit(ev("board.changed"));
        await settle(260);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress).toBeUndefined();

        src.stop();
        panel.dispose();

        // #33: mountStage updates asks notice card title when boardIssues updates issue title (same session ID)!
        const {mountStage} = await import("../../web/boards/stage.js");
        let stageTitle = "이전 제목";
        const sListeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const sApp = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]};
                if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"K-1",title:stageTitle,status:"Open",url:"https://e/K-1",progress:{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}}]};
                if (action === "boardProgress") return {progress:{"K-1":{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}}};
                if (action === "inboxList") return {notices:[{id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"질문 내용",at:1,feature:"session",project:"p1",session:"s1",attention:true,answerable:true,read:false,choices:[{id:"1",label:"예"}]}]};
                return {};
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(sApp.request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { sListeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const sRoot = document.createElement("div");
        document.body.append(sRoot);
        const stage = mountStage(sRoot,sApp,entry,catalog,{home:undefined,covers:vi.fn()});
        stage.setVisible(true);
        await settle(80);
        expect(sRoot.textContent).toContain("이전 제목");

        stageTitle = "바뀐 제목";
        for (const fn of sListeners) fn([ev("integration.changed")]);
        await settle(260);
        expect(sRoot.textContent).toContain("바뀐 제목");
        stage.dispose();
    });

    it("home #34: homes.load() per-entry fallback avoids circular deadlock while coalescing sibling waiters", async () => {
        const {setPage} = await import("../../web/app/page.js");
        const calls: {resolve: (v: unknown) => void; reject: (e: unknown) => void; signal?: AbortSignal}[] = [];
        const app = {
            request:vi.fn((_action: string, _params?: unknown, signal?: AbortSignal) => new Promise((resolve,reject) => {
                calls.push({resolve,reject,signal});
                signal?.addEventListener("abort",() => reject(new DOMException("Aborted","AbortError")),{once:true});
            })),
            onEvents:() => () => undefined,
        } as unknown as App;
        setPage({app,store:{home:() => ({elsewhere:[]}),setHome:vi.fn()}} as never);
        const {homes} = await import("../../web/home/homes.js");
        const h = homes();
        const item = (title: string) => ({items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title,columns:12,widgets:[]}}],selected:"h1"});

        // #34: load #1 superseded by aborted #2 -> triggers fallback #3 -> superseded by aborted #4 -> must trigger #5 and resolve #1 without deadlock!
        const p1 = h.load();
        const ac2 = new AbortController();
        const p2 = h.load(ac2.signal);
        p2.catch(() => undefined);
        ac2.abort();
        calls[0].resolve(item("v1"));
        await settle(25);
        expect(calls.length).toBe(3); // fallback #3 started!

        const ac4 = new AbortController();
        const p4 = h.load(ac4.signal);
        p4.catch(() => undefined);
        ac4.abort();
        calls[2].resolve(item("v3"));
        await settle(25);
        expect(calls.length).toBe(5); // fresh fallback #5 started (no deadlock)!
        calls[4].resolve(item("v5"));
        await p1;
        expect(h.current()?.doc.title).toBe("v5");
    });

    it("dashboard #36, #37, #38, #39: review() rejects mid-check edits, arrangement guards !base & foreign offline event, and grid restores SVG focus", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        // #36: dashboard/panel.ts review() detects mid-check code mutation
        const {mount} = await import("../../web/dashboard/panel.js");
        const dDoc: DashboardDocument = {schemaVersion:1,id:"d1",title:"대시",columns:12,widgets:[]};
        const checkPending = deferred<{problems: never[]}>();
        let saveCalls = 0;
        const pApp = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:dDoc}],selected:"d1",standard:dDoc};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                if (action === "dashboardCheck") return checkPending.promise;
                if (action === "dashboardSave") { saveCalls++; return {revision:2}; }
                return {};
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(pApp.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const pRoot = document.createElement("div");
        document.body.append(pRoot);
        const panel = mount(pRoot,pApp,{});
        panel.setVisible(true);
        await settle(60);

        const codeBtn = inPage(pRoot).all.find(e => e.tag === "button" && e.textContent === "코드")!;
        click(codeBtn);
        const ta = inPage(pRoot).all.find(e => e.tag === "textarea")!;
        (ta as unknown as {value: string}).value = JSON.stringify({...dDoc,title:"수정 1"});
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(280);
        const reviewBtn = inPage(pRoot).all.find(e => e.tag === "button" && e.textContent === "변경 검토")!;
        click(reviewBtn);
        await settle(20);
        // Edit code while dashboardCheck is in flight!
        (ta as unknown as {value: string}).value = JSON.stringify({...dDoc,title:"수정 2"});
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        checkPending.resolve({problems:[]});
        await settle(40);
        expect(inPage(document.body).all.some(e => e.tag === "dialog")).toBe(false);
        expect(saveCalls).toBe(0);
        expect(pApp.failed).toHaveBeenCalledWith(expect.objectContaining({original:"검토하는 동안 내용이 바뀌었습니다. 다시 검토하세요."}));
        panel.dispose();

        // #37 & #38: arrangement.ts !base loadSeq guard & foreign dashboard.changed while waiting
        const {connectArrangement} = await import("../../web/dashboard/arrangement.js");
        const layoutA: LayoutNode = {tabs:["session"]};
        const layoutB: LayoutNode = {tabs:["terminal"]};
        const layoutC: LayoutNode = {tabs:["files"]};
        const aListeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const listQueue: ReturnType<typeof deferred<{items: {id: string; revision: number; doc: {schemaVersion: 1; id: string; root: LayoutNode}}[]; selected: string}>>[] = [];
        let failOffline = false;
        let arrSaveCalls = 0;
        const aApp = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") {
                    const d = deferred<{items: {id: string; revision: number; doc: {schemaVersion: 1; id: string; root: LayoutNode}}[]; selected: string}>();
                    listQueue.push(d);
                    return d.promise;
                }
                if (action === "dashboardSave") {
                    arrSaveCalls++;
                    if (failOffline) throw new RequestError("offline","offline");
                    return {revision:2};
                }
                return {};
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(aApp.request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { aListeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const applied: LayoutNode[] = [];
        let dockState: LayoutNode = layoutA;
        const arr = connectArrangement(aApp,{
            titles:() => new Map([["session","세션"],["terminal","터미널"],["files","파일"]]),
            state:() => dockState,
            apply:node => { applied.push(node); dockState = node; },
        });

        // #37: Start load() #1 (older), then before it settles trigger write() (!base) -> #2 resolves with layoutB -> stale #1 resolving with layoutA must NOT overwrite layoutB!
        const loadP = arr.load();
        vi.useFakeTimers();
        arr.changed();
        vi.advanceTimersByTime(650);
        vi.useRealTimers();
        await settle(20);
        expect(listQueue.length).toBe(2);
        listQueue[1].resolve({items:[{id:"l1",revision:1,doc:{schemaVersion:1,id:"l1",root:layoutB}}],selected:"l1"});
        await settle(30);
        expect(applied.at(-1)).toEqual(layoutB);
        listQueue[0].resolve({items:[{id:"l1",revision:1,doc:{schemaVersion:1,id:"l1",root:layoutA}}],selected:"l1"});
        await loadP;
        await settle(30);
        expect(applied.at(-1)).toEqual(layoutB);

        // #38: Change dock while offline (sets waiting=true) -> foreign dashboard.changed (gap=false) must call save(), NOT silently clobber!
        dockState = layoutC;
        failOffline = true;
        vi.useFakeTimers();
        arr.changed();
        vi.advanceTimersByTime(650);
        vi.useRealTimers();
        await settle(30);
        expect(arrSaveCalls).toBe(1);

        failOffline = false;
        for (const fn of aListeners) fn([ev("dashboard.changed",{data:{kind:"layout",id:"l1",revision:9}})],false);
        await settle(40);
        expect(arrSaveCalls).toBe(2);
        arr.dispose();
    });

    it("dashboard #39: grid.ts preserves focus onto rebuilt non-HTMLElement SVGElement with matching data-key", async () => {
        vi.doMock("../../web/dashboard/widgets.js",() => ({
            mountWidget(body: HTMLElement) {
                const svgNode = document.createElementNS("http://www.w3.org/2000/svg","g") as unknown as StandInElement;
                svgNode.dataset.key = "svg-node-1";
                (svgNode as unknown as {tabIndex: number}).tabIndex = 0;
                body.replaceChildren(svgNode as unknown as Node);
                return {setVisible() {},setScope() {},dispose() { body.replaceChildren(); }};
            },
        }));
        const {createGrid} = await import("../../web/dashboard/grid.js");
        const gRoot = document.createElement("div");
        document.body.append(gRoot);
        const gApp = {
            request:vi.fn(async () => ({sessions:[],checkouts:[],edges:[]})),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(gApp.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const grid = createGrid(gApp,{mode:"live"});
        gRoot.append(grid.element);
        const cat1: Catalog = {widgets:[{id:"ccc.graph",title:"관계",minimum:[4,3],settings:[],source:{query:"graph"},available:true}],automations:[],projects:[{id:"p1",name:"가게"}]};
        const doc1: DashboardDocument = {schemaVersion:1,id:"g1",title:"g",columns:12,widgets:[{id:"w1",type:"ccc.graph",rect:[0,0,6,4],settings:{}}]};
        grid.draw(doc1,cat1);
        const svgBefore = inPage(grid.element).all.find(e => e.dataset.key === "svg-node-1")!;
        expect(svgBefore).toBeTruthy();
        expect(svgBefore instanceof HTMLElement).toBe(false);
        expect(svgBefore instanceof SVGElement).toBe(true);
        svgBefore.focus();
        expect(document.activeElement).toBe(svgBefore);

        // Rebuild widget synchronously via document switch -> MUST restore focus onto the NEW matching SVGElement (NOT BODY and NOT just container)!
        grid.draw({...doc1,id:"g2"},cat1);
        const svgAfter = inPage(grid.element).all.find(e => e.dataset.key === "svg-node-1")!;
        expect(svgAfter).toBeTruthy();
        expect(svgAfter).not.toBe(svgBefore);
        expect(svgAfter instanceof HTMLElement).toBe(false);
        expect(svgAfter instanceof SVGElement).toBe(true);
        expect(document.activeElement).toBe(svgAfter);
        grid.dispose();
        vi.doUnmock("../../web/dashboard/widgets.js");
    });
});
