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

function setupDom(blurOnInsertBefore = false) {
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
        const origInsertBefore = el.insertBefore.bind(el);
        el.insertBefore = (node: StandInElement, before: StandInElement | null) => {
            const hadActive = node.contains(document.activeElement);
            const res = origInsertBefore(node,before);
            if (blurOnInsertBefore && hadActive) (document as unknown as {activeElement: unknown}).activeElement = body;
            return res;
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
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined,cursor:""});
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
            if (sel === ".dash-widget" || sel === ".dash-root" || sel === ".dash-narrow" || sel === ".tile" || sel === "dialog" || sel === ".node") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    const cls = (cur.className || cur.getAttribute("class") || "").split(" ");
                    if (sel.startsWith(".") ? cls.includes(sel.slice(1)) : cur.tag === sel) return cur;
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
            if (sel === "dialog[open]" || sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === "input,textarea") return el.all.filter(c => c.tag === "input" || c.tag === "textarea");
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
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
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => (c.className || c.getAttribute("class") || "").split(" ").includes(sel.slice(1)));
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
            const value = await run((action,params) => request(action,params));
            const seen = (shown?.() ?? true) && (visible?.() ?? true);
            if (!seen) {
                const msg = done(value);
                if (typeof msg === "string") say(msg);
            }
            return {value,told:!seen};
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

describe("Pass 22 Wave B regressions (automation, assistant, applet, boards, home, dashboard)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("Auto #1: prepare() clears stale accounts/profiles values on move(), clears dependent plugin-list blanks, and blocks submit when !offered",async () => {
        const {body} = setupDom();
        const {prepare} = await import("../../web/automation/prepared.js");
        let onAcc: ((a: {id: string; label: string}[]) => void) | undefined;
        let moveDef = deferred<{checkouts: {id: string; label: string}[]; repositories: {id: string; label: string}[]; profiles: {id: string; label: string}[]; accounts: {id: string; label: string}[]}>();
        let choiceCall = 0;
        const {app,calls} = makeApp(action => {
            if (action === "automationCreate") return {id:"r1",revision:1,name:"test",enabled:false,problems:[],unread:[]};
            return {};
        });
        const item = {
            plugin:"slack",id:"notify",title:"알림",description:"",missing:[],
            blanks:[
                {id:"prof",title:"프로필",type:"profiles"},
                {id:"acc",title:"계정",type:"accounts"},
                {id:"ch",title:"채널",type:"slack/channels"},
            ],
            definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"s1",type:"slack/post",title:"알림",input:{account:"{{blank.acc}}",channel:"{{blank.ch}}"}}]},
        };
        const names = {
            of:(_f: string,_g: unknown,v: string) => v === "c1" ? "일반" : v,
            read:async () => [{value:"c1",label:"일반"}],
            uses:() => ["account"],
        };
        const p = prepare(item as never,{
            app,projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],project:"p1",names,made:vi.fn(),
            choices:async () => {
                choiceCall++;
                if (choiceCall === 1) return {checkouts:[],repositories:[],profiles:[{id:"p-old",label:"옛 프로필"}],accounts:[{id:"a-old",label:"옛 계정"}]};
                return moveDef.promise;
            },
            onAccounts:fn => { onAcc = fn; return () => undefined; },
        });
        await settle(60);

        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        const selects = dlg.all.filter(e => e.className.split(" ").includes("ui-select"));
        // Pick p-old and a-old
        click(selects[1]);
        click((selects[1] as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("옛 프로필"))!);
        click(selects[2]);
        click((selects[2] as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("옛 계정"))!);
        // Pick channel c1
        click(dlg.querySelector('[data-key="blank-ch"]')!);
        await settle(40);
        const pickDlg = body.querySelectorAll("dialog:modal")[1]!;
        click(pickDlg.all.find(e => e.tag === "button" && e.textContent.includes("일반"))!);
        await settle(40);
        const submitBtn = () => dlg.all.find(e => e.tag === "button" && e.textContent.trim() === "만들기")!;
        expect(submitBtn().getAttribute("aria-disabled")).toBeNull();

        // Switch project to p2 (move() held, fields.inert = true) -> account.changed removes a-old -> resolve move() without p-old!
        click(dlg.querySelector('[data-key="project"]')!);
        click((dlg.querySelector('[data-key="project"]') as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("창고"))!);
        await settle(20);
        onAcc?.([{id:"a-new",label:"새 계정"}]);
        moveDef.resolve({checkouts:[],repositories:[],profiles:[{id:"p-new",label:"새 프로필"}],accounts:[{id:"a-old",label:"옛 계정"}]});
        await settle(60);

        // Stale p-old & a-old MUST be cleared, dependent channel blank cleared back to "고르기", and submit blocked!
        expect(dlg.querySelector('[data-key="blank-ch"]')?.textContent).toBe("고르기");
        expect(submitBtn().getAttribute("aria-disabled")).toBe("true");
        expect(calls.filter(c => c.action === "automationCreate").length).toBe(0);

        // Close dialog
        click(dlg.all.find(e => e.tag === "button" && e.textContent.trim() === "취소")!);
        await p;
    });

    it("Auto #2 & #3: pick() preserves loading and error notices while typing, and stale pluginChoices response cannot overwrite newer cache",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {namesFrom,pick} = await import("../../web/automation/names.js");

        // Auto #3: Two concurrent reads before uses is known -> req #2 resolves first -> slower req #1 must NOT overwrite req #2!
        const r1 = deferred<{choices: {value: string; label: string}[]; uses: string[]}>();
        const r2 = deferred<{choices: {value: string; label: string}[]; uses: string[]}>();
        const r3 = deferred<{choices: {value: string; label: string}[]; uses: string[]}>();
        let reqCount = 0;
        const {app} = makeApp(() => {
            reqCount++;
            if (reqCount === 1) return r1.promise;
            if (reqCount === 2) return r2.promise;
            return r3.promise;
        });
        const names = namesFrom(app,vi.fn());
        const p1 = names.read("slack/ch",{connection:"c1",extra:"a"});
        const p2 = names.read("slack/ch",{connection:"c1",extra:"b"});
        r2.resolve({uses:["connection"],choices:[{value:"new",label:"New"}]});
        await p2;
        expect(names.cached?.("slack/ch",{connection:"c1"})).toEqual([{value:"new",label:"New"}]);
        const p3 = names.read("slack/ch",{connection:"c1"},0);
        r1.resolve({uses:["connection"],choices:[{value:"old",label:"Old"}]});
        await p1;
        expect(names.cached?.("slack/ch",{connection:"c1"})).toEqual([{value:"new",label:"New"}]);
        r3.resolve({uses:["connection"],choices:[{value:"fresh",label:"Fresh"}]});
        await p3;
        expect(names.cached?.("slack/ch",{connection:"c1"})).toEqual([{value:"fresh",label:"Fresh"}]);

        // Auto #2: Typing in pick() while loading preserves .ui-loading; typing after failure preserves .ui-notice!
        let loadDef = deferred<{value: string; label: string}[]>();
        const mockNames = {
            of:(_f: string,_g: unknown,v: string) => v,
            read:() => loadDef.promise,
            cached:() => undefined,
        };
        const chosenP = pick("채널","slack/ch",{},mockNames);
        await settle(20);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        const search = dlg.querySelector(".auto-find") as unknown as HTMLInputElement & StandInElement;
        search.value = "eng";
        search.dispatchEvent(new Event("input",{bubbles:true}));
        expect(dlg.querySelector(".ui-loading")).toBeTruthy();
        expect(dlg.textContent).not.toContain("고를 것이 없습니다.");
        loadDef.resolve([{value:"1",label:"engineering"},{value:"2",label:"sales"}]);
        await settle(30);
        expect(dlg.textContent).toContain("engineering");
        expect(dlg.textContent).not.toContain("sales");

        // Click 새로고침 and reject -> typing must preserve .ui-notice!
        loadDef = deferred<{value: string; label: string}[]>();
        click(dlg.all.find(e => e.tag === "button" && e.textContent.trim() === "새로고침")!);
        loadDef.reject(new RequestError("offline","오프라인",undefined,{kind:"outside"}));
        await settle(30);
        expect(dlg.querySelector(".ui-notice")).toBeTruthy();
        search.value = "e";
        search.dispatchEvent(new Event("input",{bubbles:true}));
        expect(dlg.querySelector(".ui-notice")).toBeTruthy();
        click(dlg.all.find(e => e.tag === "button" && e.textContent.trim() === "취소")!);
        await chosenP;
    });

    it("Asst #1, #2 & #3: aborted read does not poison came, newer foundRefresh deletes removed rules, and detaching composing card clears composingIds",async () => {
        const {body} = setupDom();
        const {leaveValue,notifyLeft} = await import("../../web/app/written.js");

        let readMode: "init" | "aborting" | "fresh" | "ruleDelete" | "liveOlder" = "init";
        let searchDef = deferred<unknown>();
        const qEntry = {id:"e-q",kind:"question",at:1,text:"어디서?",choices:[]};
        const aEntry = {id:"e-a",kind:"automation",at:2,rule:"r1",name:"규칙1"};
        const aLiveOlder = {id:"e-live",kind:"automation",at:0,rule:"r-live",name:"살아있는규칙"};
        const wEntry = {id:"e-w",kind:"work",at:3,project:"p1",session:"s-uncovered",text:"작업"};
        const {app,emit} = makeApp((action,params,signal) => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "assistantRead") {
                if (params.before) return {agreed:true,status:{state:"idle"},working:0,seen:"e-q",missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}};
                if (readMode === "init") {
                    return {agreed:true,status:{state:"idle"},working:0,seen:"e-q",missed:{done:0,attention:0,questions:0,answers:0},entries:[aLiveOlder,qEntry,aEntry],more:false,work:{},rules:{r1:true,"r-live":true}};
                }
                if (readMode === "liveOlder") {
                    // Newer page overlaps [qEntry, aEntry] (splitAt=1 > 0, kept=true) while olderPage returns empty, so now.rules/coveredRules omit "r-live"!
                    return {agreed:true,status:{state:"idle"},working:0,seen:"e-q",missed:{done:0,attention:0,questions:0,answers:0},entries:[qEntry,aEntry],more:true,work:{},rules:{r1:true}};
                }
                if (readMode === "aborting") {
                    return {agreed:true,status:{state:"idle"},working:0,seen:"e-q",missed:{done:0,attention:0,questions:1,answers:0},entries:[qEntry],more:false,work:{},rules:{}};
                }
                if (readMode === "fresh") {
                    return {agreed:true,status:{state:"idle"},working:0,seen:"e-a",missed:{done:2,attention:0,questions:0,answers:0},entries:[aLiveOlder,qEntry,aEntry],more:false,work:{},rules:{r1:true,"r-live":true}};
                }
                return {agreed:true,status:{state:"idle"},working:0,seen:"e-q",missed:{done:0,attention:0,questions:0,answers:0},entries:[aLiveOlder,qEntry,aEntry],more:false,work:{},rules:{r1:true,"r-live":true}};
            }
            if (action === "assistantSearch") {
                if (params.words === "rule") {
                    if (readMode === "ruleDelete") return {entries:[aEntry,wEntry],more:false,work:{},rules:{}};
                    if (readMode === "liveOlder") return {entries:[aLiveOlder,wEntry],more:false,work:{},rules:{"r-live":true}};
                    if (readMode === "aborting") {
                        return new Promise((res,rej) => {
                            signal?.addEventListener("abort",() => rej(new DOMException("Aborted","AbortError")),{once:true});
                            searchDef.promise.then(res,rej);
                        });
                    }
                    return {entries:[aEntry,wEntry],more:false,work:{},rules:{r1:true}};
                }
                return {entries:[aEntry],more:false,work:{},rules:{r1:true}};
            }
            return {};
        });

        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app);
        panel.setVisible(true);
        await settle(80);

        // Asst #3: start IME composition in e-q textarea, then search for "onlyA" (detaches e-q card without compositionend) -> clear search -> typing & cross-tab draft MUST NOT be stuck!
        const qCard = () => root.all.find(e => e.dataset.entry === "e-q")!;
        const qTa1 = qCard().querySelector("textarea")!;
        qTa1.dispatchEvent(new Event("compositionstart",{bubbles:true}));

        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        const searchInput = root.querySelector(".talk-search")?.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        searchInput.value = "onlyA";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        expect(root.all.some(e => e.dataset.entry === "e-q")).toBe(false);

        // Clear search so e-q returns -> non-composing input & cross-tab draft MUST work!
        searchInput.value = "";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        const qTa2 = qCard().querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        qTa2.value = "정상 입력";
        qTa2.dispatchEvent(new Event("input",{bubbles:true}));
        expect(panel.dirty?.()).toBe(true);
        leaveValue("assistant-answer e-q",JSON.stringify("다른 탭 글"),{},false);
        notifyLeft();
        await settle(30);
        const qTa3 = qCard().querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        expect(qTa3.value).toContain("다른 탭 글");

        // Asst #2: Search "rule" -> live older rule covered ONLY by foundRefresh MUST stay alive (not falsely deleted!), while deleted r1 shows "삭제한 자동화" both in search and after closing search!
        searchInput.value = "rule";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        readMode = "liveOlder";
        emit("assistant.changed",{});
        await settle(260);
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        await settle(40);
        const liveCard = root.all.find(e => e.dataset.entry === "e-live")!;
        expect(liveCard).toBeTruthy();
        expect(liveCard.textContent).not.toContain("삭제한 자동화");

        readMode = "init";
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        searchInput.value = "rule";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        readMode = "ruleDelete";
        emit("assistant.changed",{});
        await settle(260);
        expect(root.textContent).toContain("삭제한 자동화");
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        await settle(40);
        expect(root.textContent).toContain("삭제한 자동화");

        // Asst #1: Re-open search "rule", trigger assistant.changed in aborting mode -> hide panel mid-assistantSearch -> show panel with fresh missed -> must show "끝난 일 2개", NOT stale "기다리는 질문 1개"!
        readMode = "init";
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        searchInput.value = "rule";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        readMode = "aborting";
        searchDef = deferred<unknown>();
        emit("assistant.changed",{});
        await settle(240);
        panel.setVisible(false);
        await settle(40);
        readMode = "fresh";
        panel.setVisible(true);
        await settle(80);
        expect(root.textContent).toContain("끝난 일 2개");
        expect(root.textContent).not.toContain("기다리는 질문 1개");

        panel.dispose();
    });

    it("Applet #1-#4: header strong truncation CSS, medium tile escape button on missing startingRun, pluginSkills retry button + focus, and single choice visible label",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // Applet #1: CSS rule truncates .applet-picture>header>strong inside fixed 24px header
        const css = readFileSync(resolve(process.cwd(),"web/applet/applet.css"),"utf8");
        expect(css).toContain(".applet-picture>header>strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}");

        // Applet #4: Single required choice input without hint renders visible <span> label; single text without hint omits <span>
        const {inputsOf} = await import("../../web/applet/inputs.js");
        const choiceInputs = inputsOf([{name:"브랜치",kind:"choice",choices:["main","dev"]}]);
        const choiceSpan = inPage(choiceInputs.root).querySelector("span");
        expect(choiceSpan?.textContent).toBe("브랜치");
        const textInputs = inputsOf([{name:"검색어",kind:"text"}]);
        expect(inPage(textInputs.root).querySelector("span")).toBeNull();

        // Applet #2: Missing startingRun in automationRuns shows "시작하는 중" AND escape button "다시" in .applet-foot!
        let runsAnswer: unknown[] = [];
        const {app,emit} = makeApp(action => {
            if (action === "appletRun") return {run:"run-missing"};
            if (action === "automationRuns") return {runs:runsAnswer};
            if (action === "inboxList") return {notices:[]};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            return {};
        });
        const {mountApplet} = await import("../../web/applet/widget.js");
        const host = inPage(document.createElement("div"));
        const heading = inPage(document.createElement("h2"));
        body.append(heading,host);
        const applet = {id:"a1",revision:1,at:1,name:"요약",icon:"spark" as const,project:"p1",runtime:"claude" as const,enabled:true,rule:"rule-1",inputs:[{name:"글",kind:"text" as const}],work:{skill:{plugin:"k",skill:"s"}}};
        const widget = mountApplet(host as unknown as HTMLElement,app,applet,{covers:vi.fn(),open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        widget.setVisible(true);
        await settle(50);
        const inp = host.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        inp.value = "hello";
        inp.dispatchEvent(new Event("input",{bubbles:true}));
        host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        expect(host.textContent).toContain("시작하는 중");
        const againBtn = host.querySelector('[data-key="again"]');
        expect(againBtn).toBeTruthy();
        click(againBtn!);
        await settle(20);
        expect(host.querySelector(".applet")?.dataset.view).toBe("form");

        // Transient arrival transitions cleanly from "시작하는 중" to live run!
        host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        runsAnswer = [{id:"run-missing",status:"running",createdAt:1,sessions:[],subject:{key:"hello"}}];
        emit("automation.run",{});
        await settle(260);
        expect(host.textContent).toContain("실행 중");
        widget.dispose();

        // Applet #3: makeApplet renders retry button on pluginSkills failure, retries on click, and keeps focus off BODY!
        let failSkills = true;
        const {app:app2} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "pluginSkills") {
                if (failSkills) return Promise.reject(new RequestError("offline","오프라인",undefined,{kind:"outside"}));
                return {skills:[{plugin:"kit",skill:"sum",command:"/sum",description:"요약 스킬",callable:true}]};
            }
            return {};
        });
        setPage({app:app2,store:{home:() => ({id:undefined,elsewhere:[]}),setHome:vi.fn(),options:() => ({})} as never} as never);
        const {makeApplet} = await import("../../web/applet/make.js");
        const makeP = makeApplet(app2);
        await settle(60);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        const retryBtn = dlg.querySelector(".applet-skills")!.all.find(e => e.tag === "button" && e.textContent.includes("다시 시도"))!;
        expect(retryBtn).toBeTruthy();
        retryBtn.focus();
        failSkills = false;
        click(retryBtn);
        await settle(60);
        expect(dlg.querySelector(".applet-skills")!.textContent).toContain("요약 스킬");
        expect(document.activeElement).not.toBe(body);
        click(dlg.all.find(e => e.tag === "button" && e.textContent.trim() === "취소")!);
        await makeP;
    });

    it("Boards #1-#4: stale boardProgress cannot wipe overlapping boardStart, notices.key ignores unrelated issues, form reveals restored draft query, and start checks stale connection",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // Boards #1 & #4: createIssues directly
        let connections = [{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}];
        let progressCalls = 0;
        let prog2Signal: AbortSignal | undefined;
        let prog2ResolvedUnaborted = false;
        const prog2 = deferred<{progress: Record<string,unknown>}>();
        const start1 = deferred<{progress: unknown}>();
        const start2 = deferred<{progress: unknown}>();
        let confirmDef = deferred<boolean>();
        let holdConfirm = false;

        const {app,calls,emit,confirm} = makeApp((action,params,signal) => {
            if (action === "integrationState") return {connections,watches:[]};
            if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"K-1",title:"1",status:"open",url:""},{key:"K-2",title:"2",status:"open",url:""}]};
            if (action === "boardProgress") {
                progressCalls++;
                if (progressCalls === 1) return {progress:{}};
                if (progressCalls === 2) { prog2Signal = signal; return prog2.promise; }
                return Promise.reject(new RequestError("offline","오프라인",undefined,{kind:"outside"}));
            }
            if (action === "boardStart") return params.key === "K-1" ? start1.promise : start2.promise;
            return {};
        });
        confirm.mockImplementation(() => holdConfirm ? confirmDef.promise : Promise.resolve(true));

        const {createIssues} = await import("../../web/boards/source.js");
        const problem = inPage(document.createElement("div"));
        body.append(problem);
        let latestDraw: {issues?: {key: string; progress?: {state: string}}[]} | undefined;
        const src = createIssues(app,{id:"w1",type:"ccc.issues",rect:[0,0,6,4],automationId:"a1",settings:{connection:"c1",query:"project = P"}},
            {automations:[{id:"a1",title:"자동",enabled:true}],projects:[],widgets:[],panels:[]} as Catalog,
            problem as unknown as HTMLElement,now => {
                latestDraw = now as typeof latestDraw;
                // Resolve prog2 synchronously the moment K-2 bumps latestProgressSeq, BEFORE s2P exits during() to abort prog2!
                if (!prog2ResolvedUnaborted && prog2Signal && latestDraw?.issues?.find(i => i.key === "K-2")?.progress?.state === "doing") {
                    prog2ResolvedUnaborted = !prog2Signal.aborted;
                    prog2.resolve({progress:{}});
                }
            },"h1");
        const p = src.reading.panel({});
        p.setVisible(true);
        await settle(60);

        // Boards #1: start K-1 -> prog2 held -> start & finish K-2 (bumps latestProgressSeq above prog2) -> prog2 resolves unaborted with identical {} -> source.ts:54 guard protects K-2!
        const s1P = src.start({key:"K-1",title:"1",status:"open",url:""});
        start1.resolve({progress:{state:"doing"}});
        await settle(30);
        const s2P = src.start({key:"K-2",title:"2",status:"open",url:""});
        start2.resolve({progress:{state:"doing"}});
        await Promise.all([s1P,s2P]);
        await settle(30);
        expect(prog2ResolvedUnaborted).toBe(true);
        expect(latestDraw?.issues?.find(i => i.key === "K-2")?.progress?.state).toBe("doing");

        // Boards #4: start with again while confirm is open -> connection c1 removed -> resolving confirm(true) fires 0 boardStart calls!
        holdConfirm = true;
        confirmDef = deferred<boolean>();
        const beforeStartCalls = calls.filter(c => c.action === "boardStart").length;
        const sAgain = src.start({key:"K-1",title:"1",status:"open",url:""},"prev-run");
        await settle(20);
        connections = [];
        emit("integration.changed",{});
        await settle(260);
        confirmDef.resolve(true);
        await sAgain;
        expect(calls.filter(c => c.action === "boardStart").length).toBe(beforeStartCalls);
        src.stop();
        p.dispose();

        // Boards #2: mountStage notices.key ignores order & unstarted issues, preserves open notice textarea & focus, and reacts to project change!
        let stageIssues = [
            {key:"A-1",title:"알파",status:"Open",url:"",progress:{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}},
            {key:"A-2",title:"베타",status:"Open",url:""},
        ];
        const {app:appStage,calls:stageCalls,emit:emitStage} = makeApp(action => {
            if (action === "integrationState") return {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}],watches:[]};
            if (action === "boardIssues") return {connection:"c1",more:false,issues:stageIssues};
            if (action === "boardProgress") return {progress:Object.fromEntries(stageIssues.filter(i => i.progress).map(i => [i.key,i.progress]))};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]};
            if (action === "inboxList") return {notices:[
                {id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"답할까요?",at:1,feature:"session",project:"p1",session:"s1",attention:true,answerable:true,reply:true,read:false,choices:[]},
                {id:"n2",revision:1,kind:"question",state:"open",title:"질문2",text:"창고에서 답할까요?",at:2,feature:"session",project:"p2",session:"s1",attention:true,answerable:true,reply:true,read:false,choices:[]},
            ]};
            return {};
        });
        const {mountStage} = await import("../../web/boards/stage.js");
        const stageRoot = inPage(document.createElement("div"));
        body.append(stageRoot);
        const stage = mountStage(stageRoot as unknown as HTMLElement,appStage,{id:"w1",type:"ccc.issues",rect:[0,0,6,4],automationId:"a1",settings:{connection:"c1",query:"project = P"}},
            {automations:[{id:"a1",title:"자동",enabled:true}],projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],widgets:[],panels:[]} as Catalog,
            {covers:vi.fn(),home:"h1"});
        stage.setVisible(true);
        await settle(80);
        const replyTa = stageRoot.querySelector("textarea")!;
        expect(replyTa).toBeTruthy();
        replyTa.focus();
        expect((replyTa as unknown as {checkVisibility(): boolean}).checkVisibility()).toBe(true);
        expect(document.activeElement).toBe(replyTa);
        const inboxBefore = stageCalls.filter(c => c.action === "inboxList").length;
        stageIssues = [
            {key:"A-3",title:"감마",status:"Open",url:""},
            {key:"A-2",title:"베타",status:"Open",url:""},
            {key:"A-1",title:"알파",status:"Open",url:"",progress:{state:"attention",why:"waiting",session:{project:"p1",session:"s1"}}},
        ];
        emitStage("integration.changed",{});
        await settle(260);
        expect(stageCalls.filter(c => c.action === "inboxList").length).toBe(inboxBefore);
        expect(replyTa.isConnected).toBe(true);
        expect(document.activeElement).toBe(replyTa);

        // Changing A-1's project to p2 (same session ID s1) swaps rendered notice from p1/s1 to p2/s1 ("A-1 · 창고") via syncNotices.late() without tearing down asks or refetching inboxList!
        (replyTa as unknown as {blur(): void}).blur();
        stageIssues = [{key:"A-1",title:"알파",status:"Open",url:"",progress:{state:"attention",why:"waiting",session:{project:"p2",session:"s1"}}}];
        emitStage("integration.changed",{});
        await settle(260);
        expect(stageCalls.filter(c => c.action === "inboxList").length).toBe(inboxBefore);
        expect(stageRoot.textContent).toContain("A-1 · 창고");
        expect(stageRoot.textContent).toContain("창고에서 답할까요?");
        expect(stageRoot.textContent).not.toContain("A-1 · 가게");
        stage.dispose();

        // Boards #3: Draft restore reveals hidden query textarea and submits restored custom query!
        let savedDoc: DashboardDocument | undefined;
        const {app:appForm} = makeApp((action,params) => {
            if (action === "integrationState") return {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}],watches:[]};
            if (action === "dashboardCatalog") return {automations:[{id:"a1",title:"자동",enabled:true}],projects:[{id:"p1",name:"가게"}],widgets:[],panels:[]};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "dashboardList") return {items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[]}}],selected:"h1"};
            if (action === "dashboardSave") { savedDoc = params.doc as DashboardDocument; return {revision:2}; }
            return {};
        });
        setPage({app:appForm,store:{home:() => ({id:"h1",elsewhere:[]}),setHome:vi.fn(),options:() => ({})} as never} as never);
        const {editBoard} = await import("../../web/boards/form.js");
        const pForm1 = editBoard(appForm,undefined,"h1");
        await settle(60);
        const dlg1 = body.querySelectorAll("dialog:modal")[0]!;
        const whichSel1 = dlg1.all.filter(e => e.className.split(" ").includes("ui-select"))[0]!;
        click(whichSel1);
        click((whichSel1 as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("직접 쓴 조건"))!);
        const qTa1 = dlg1.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        qTa1.value = "project = CUSTOM";
        qTa1.dispatchEvent(new Event("input",{bubbles:true}));
        // Accidental dismiss (Escape -> cancel + close, not explicit 취소 button) keeps draft in draftOf!
        dlg1.dispatchEvent(new Event("cancel",{cancelable:true}));
        (dlg1 as unknown as {close(): void}).close();
        await pForm1;

        // Reopen editBoard -> draft restores "project = CUSTOM", switches which to "own", reveals textarea, and submits "project = CUSTOM"!
        const pForm2 = editBoard(appForm,undefined,"h1");
        await settle(60);
        const dlg2 = body.querySelectorAll("dialog:modal")[0]!;
        const whichSel2 = dlg2.all.filter(e => e.className.split(" ").includes("ui-select"))[0]!;
        const qTa2 = dlg2.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        expect((whichSel2 as unknown as {value: string}).value).toBe("own");
        expect(qTa2.closest("[hidden]")).toBeNull();
        expect(qTa2.value).toBe("project = CUSTOM");
        // Choose existing automation a1 to avoid automationCreate
        const actSel = dlg2.all.filter(e => e.className.split(" ").includes("ui-select"))[1]!;
        click(actSel);
        click((actSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("자동화: 자동"))!);
        dlg2.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await pForm2;
        expect((savedDoc?.widgets[0]?.settings as {query?: string})?.query).toBe("project = CUSTOM");
    });

    it("Home #2-#7: homes.ts pendingSelect retry & wanted reconciliation, applyHome/editHome hidden-main, body teardown, step() focus, and cover() during dispose()",async () => {
        const {body} = setupDom(true);
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // Home #2 & #3: homes.ts
        let onOnline: ((s: {online: boolean}) => void) | undefined;
        let listItems: unknown[] = [{id:"std",revision:1,builtin:true,doc:{schemaVersion:1,id:"std",title:"기본",columns:12,widgets:[]}}];
        let listSelected = "std";
        let failSelect = false;
        let saveCount = 0;
        const {app,calls} = makeApp((action,params) => {
            if (action === "dashboardList") {
                return {items:structuredClone(listItems),selected:listSelected};
            }
            if (action === "dashboardSave") {
                saveCount++;
                const doc = params.doc as DashboardDocument;
                listItems = [...listItems.filter(i => (i as {id: string}).id !== doc.id),{id:doc.id,revision:saveCount,builtin:false,doc}];
                return {revision:saveCount};
            }
            if (action === "dashboardSelect") {
                if (failSelect) return Promise.reject(new RequestError("offline","선택 실패",undefined,{kind:"outside"}));
                listSelected = String(params.id);
                return {};
            }
            return {};
        });
        setPage({
            app,
            store:{home:() => ({id:undefined,elsewhere:[]}),setHome:vi.fn(),options:() => ({})} as never,
            connection:{onChange(fn: (s: {online: boolean}) => void) { onOnline = fn; return () => undefined; }} as never,
        } as never);
        const {homes} = await import("../../web/home/homes.js");
        const h = homes();
        const send = <T>(a: string, p?: object) => app.request<T>(a,p);

        // Home #2: First-home save fails on dashboardSelect -> keeps home locally and retries dashboardSelect on reconnect/subsequent save without re-saving!
        failSelect = true;
        await expect(h.save(send,doc => ({...doc,title:"첫 홈"}))).rejects.toMatchObject({code:"offline"});
        expect(h.current()?.doc.title).toBe("첫 홈");
        const firstId = h.current()!.id;
        expect(calls.filter(c => c.action === "dashboardSave").length).toBe(1);
        expect(calls.filter(c => c.action === "dashboardSelect").length).toBe(1);

        failSelect = false;
        onOnline?.({online:true});
        await settle(50);
        expect(calls.filter(c => c.action === "dashboardSelect").length).toBe(2);
        expect(listSelected).toBe(firstId);

        // Add second home
        await h.add(send,"둘째 홈",{});
        expect(h.current()?.doc.title).toBe("둘째 홈");

        // Home #3: wanted home deleted externally -> load() clears wanted so a later home reusing that ID does NOT hijack!
        const secondId = h.current()!.id;
        h.use(secondId);
        expect(h.current()?.id).toBe(secondId);
        listItems = listItems.filter(i => (i as {id: string}).id !== secondId);
        await h.load();
        expect(h.current()?.id).toBe(firstId);
        listItems = [...listItems,{id:secondId,revision:1,builtin:false,doc:{schemaVersion:1,id:secondId,title:"재사용 ID",columns:12,widgets:[]}}];
        await h.load();
        expect(h.current()?.id).toBe(firstId);

        // Home #4: applyHome removes promoted main from hidden!
        const {applyHome} = await import("../../web/home/setup.js");
        const docWithHidden: DashboardDocument = {schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[],home:{main:"assistant",hidden:["work","todo"]}};
        const promoted = applyHome(docWithHidden,{title:"홈",main:"work"});
        expect((promoted.home as {hidden?: string[]}).hidden).toEqual(["todo"]);

        // Home #4, #5 & #6: editHome excludes center() from additions, step() restores focus on insertBefore blur, and body teardown focuses page without setting body tabindex!
        const {editHome} = await import("../../web/home/edit.js");
        const homeEl = inPage(document.createElement("div"));
        const pageEl = inPage(document.createElement("div"));
        const assistantEl = inPage(document.createElement("section"));
        const workEl = inPage(document.createElement("section"));
        const todoEl = inPage(document.createElement("section"));
        const reviewsEl = inPage(document.createElement("section"));
        const boardEl = inPage(document.createElement("section"));
        const footEl = inPage(document.createElement("div"));
        pageEl.append(assistantEl,workEl,todoEl,reviewsEl,boardEl,footEl);
        homeEl.append(pageEl);
        body.append(homeEl);

        const editDoc: DashboardDocument = {schemaVersion:1,id:"h-edit",title:"홈",columns:12,widgets:[],home:{main:"work",hidden:["work","todo"],order:["work","assistant","reviews","board","todo"]}};
        listItems = [{id:"h-edit",revision:1,builtin:false,doc:editDoc}];
        listSelected = "h-edit";
        h.use("h-edit");
        const editApp = makeApp(action => {
            if (action === "dashboardList") return {items:structuredClone(listItems),selected:listSelected};
            if (action === "dashboardCatalog") return {automations:[],projects:[],widgets:[],panels:[]};
            return {};
        }).app;
        (document as unknown as {activeElement: unknown}).activeElement = body;
        const editDone = editHome({
            app:editApp,page:pageEl as unknown as HTMLElement,foot:footEl as unknown as HTMLElement,
            parts:[
                {id:"work",title:"진행 중",element:workEl as unknown as HTMLElement},
                {id:"assistant",title:"메인 에이전트",element:assistantEl as unknown as HTMLElement},
                {id:"reviews",title:"검토",element:reviewsEl as unknown as HTMLElement},
                {id:"todo",title:"내 할 일",element:todoEl as unknown as HTMLElement},
                {id:"board",title:"위젯",element:boardEl as unknown as HTMLElement},
            ],
            saved:() => undefined,
        });
        await settle(50);
        // Home #4: "추가" menu excludes promoted center "진행 중" while offering "내 할 일"!
        const addBtn = pageEl.all.find(e => e.tag === "button" && e.textContent.includes("추가"))!;
        click(addBtn);
        const addPop = (addBtn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const addLabels = addPop.all.filter(e => e.tag === "button").map(e => e.textContent.trim());
        expect(addLabels).not.toContain("진행 중");
        expect(addLabels).toContain("내 할 일");

        // Show "내 할 일" so we have 2 movable parts (reviews & todo) to test Home #6 step() focus preservation!
        click(addPop.all.find(e => e.tag === "button" && e.textContent.includes("내 할 일"))!);
        const upTodo = todoEl.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "내 할 일 위로")!;
        upTodo.focus();
        expect(document.activeElement).toBe(upTodo);
        click(upTodo);
        expect(document.activeElement).toBe(upTodo);

        // Home #5: Canceling editHome when began was document.body focuses pageEl (NOT body) and leaves no tabindex on body!
        const cancelEdit = pageEl.all.find(e => e.tag === "button" && e.textContent.trim() === "취소")!;
        cancelEdit.focus();
        click(cancelEdit);
        await editDone;
        expect(document.activeElement).toBe(pageEl);
        expect(body.hasAttribute("tabindex")).toBe(false);

        // Home #5 for arrange.ts (editTiles): canceling when began was body focuses pageEl without setting tabindex on body!
        const {editTiles} = await import("../../web/home/arrange.js");
        const tilesPage = inPage(document.createElement("div"));
        const tilesBoard = inPage(document.createElement("div"));
        const tile1 = inPage(document.createElement("article"));
        tilesBoard.append(tile1);
        tilesPage.append(tilesBoard);
        body.append(tilesPage);
        const arrDoc: DashboardDocument = {schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[]};
        (document as unknown as {activeElement: unknown}).activeElement = body;
        const arrDone = editTiles({
            app:editApp,page:tilesPage as unknown as HTMLElement,board:tilesBoard as unknown as HTMLElement,
            chosen:{id:"h1",revision:1,builtin:false,doc:arrDoc},
            catalog:() => ({automations:[],projects:[],widgets:[],panels:[]}),
            tiles:() => [{id:"t1",key:"t1",title:"타일1",kind:{title:"타일1",icon:"spark",tint:"ink",size:"medium",sizes:["medium"]} as never,element:tile1 as unknown as HTMLElement,host:{} as never,size:"medium",renew:vi.fn()}],
            doc:() => arrDoc,
            change:vi.fn(),
        });
        await settle(30);
        const cancelArr = tilesPage.all.find(e => e.tag === "button" && e.textContent.trim() === "취소")!;
        cancelArr.focus();
        click(cancelArr);
        await arrDone;
        expect(document.activeElement).toBe(tilesPage);
        expect(body.hasAttribute("tabindex")).toBe(false);

        // Home #7: tiles.dispose() must NOT trigger cover() -> setScope() on sibling notices/work tiles!
        vi.resetModules();
        const {body:body7} = setupDom();
        const noticesSetScope = vi.fn();
        const workSetScope = vi.fn();
        let reviewsCovers: ((s: string[]) => void) | undefined;
        vi.doMock("../../web/inbox/panel",() => ({
            mountNotices:() => ({setVisible:vi.fn(),setScope:noticesSetScope,dispose:vi.fn()}),
        }));
        vi.doMock("../../web/home/work",() => ({
            mountWork:() => ({setVisible:vi.fn(),setScope:workSetScope,dispose:vi.fn()}),
        }));
        vi.doMock("../../web/home/todo",() => ({
            mount:() => ({setVisible:vi.fn(),setScope:vi.fn(),dispose:vi.fn()}),
        }));
        vi.doMock("../../web/home/plan",() => ({
            mount:() => ({setVisible:vi.fn(),setScope:vi.fn(),dispose:vi.fn()}),
        }));
        vi.doMock("../../web/home/reviews",() => ({
            mount:(_r: unknown,_a: unknown,opts: {covers: (s: string[]) => void}) => {
                reviewsCovers = opts.covers;
                opts.covers(["s-cov"]);
                return {setVisible:vi.fn(),setScope:vi.fn(),dispose() { reviewsCovers?.([]); }};
            },
        }));
        vi.doMock("../../web/assistant/panel",() => ({
            mountAssistant:() => ({setVisible:vi.fn(),setAside:vi.fn(),setScope:vi.fn(),dispose:vi.fn()}),
        }));
        const homeDoc7: DashboardDocument = {schemaVersion:1,id:"h7",title:"홈7",columns:12,widgets:[],home:{tiles:[{id:"reviews",size:"small"},{id:"notices",size:"medium"},{id:"work",size:"medium"}]}};
        const {app:app7} = makeApp(action => {
            if (action === "dashboardList") return {items:[{id:"h7",revision:1,builtin:false,doc:homeDoc7}],selected:"h7"};
            if (action === "dashboardCatalog") return {automations:[],projects:[],widgets:[],panels:[]};
            if (action === "appletList") return {applets:[]};
            if (action === "integrationState") return {connections:[],watches:[]};
            return {};
        });
        const pageMod7 = await import("../../web/app/page.js");
        pageMod7.setPage({app:app7,store:{home:() => ({id:"h7",elsewhere:[]}),setHome:vi.fn(),options:() => ({}),on:() => () => undefined} as never} as never);
        const {mount:mountTiles} = await import("../../web/home/tiles.js");
        const tileRoot = inPage(document.createElement("div"));
        body7.append(tileRoot);
        const tilePanel = mountTiles(tileRoot as unknown as HTMLElement,app7,{});
        tilePanel.setVisible(true);
        await settle(80);
        noticesSetScope.mockClear();
        workSetScope.mockClear();
        tilePanel.dispose();
        expect(noticesSetScope).not.toHaveBeenCalled();
        expect(workSetScope).not.toHaveBeenCalled();
    });

    it("Dash #1-#4: conflict mine sends reviewed V1, actionButton keeps busy across remount & guards dispose, applyCode caps undo at 100, and external graph nodes are non-interactive",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");

        // Dash #2: actionButton shares busy across remount via data.key and guards post-dispose!
        const {mountWidget} = await import("../../web/dashboard/widgets.js");
        const startDef = deferred<unknown>();
        const {app:wApp,calls:wCalls,failed:wFailed,select:wSelect} = makeApp(action => {
            if (action === "dashboardStart") return startDef.promise;
            return {};
        });
        let capturedShown: (() => boolean) | undefined;
        const origChange = wApp.change;
        wApp.change = args => { capturedShown = args.shown; return origChange(args); };
        const cat: Catalog = {
            automations:[{id:"a1",title:"빌드 실행",enabled:true}],
            projects:[{id:"p1",name:"가게"}],
            widgets:[
                {id:"ccc.action",title:"실행",minimum:[3,2],settings:[],source:{automation:true},available:true},
                {id:"ccc.graph",title:"관계",minimum:[4,3],settings:[],source:{query:"graph"},available:true},
            ],
            panels:[],
        };
        const wBody1 = inPage(document.createElement("div"));
        const wBody2 = inPage(document.createElement("div"));
        body.append(wBody1,wBody2);
        const c1 = mountWidget(wBody1 as unknown as HTMLElement,wApp,{id:"w-act",type:"ccc.action",rect:[0,0,3,2],automationId:"a1"},cat,{},false,"h1");
        const btn1 = wBody1.querySelector("button")!;
        click(btn1);
        await settle(20);
        expect(btn1.getAttribute("aria-busy")).toBe("true");
        expect(capturedShown?.()).toBe(true);
        // Remount same widget while in flight -> rebuilt button inherits aria-busy="true" and blocks duplicate click!
        const c2 = mountWidget(wBody2 as unknown as HTMLElement,wApp,{id:"w-act",type:"ccc.action",rect:[0,0,3,2],automationId:"a1"},cat,{},false,"h1");
        const btn2 = wBody2.querySelector("button")!;
        expect(btn2.getAttribute("aria-busy")).toBe("true");
        click(btn2);
        await settle(20);
        expect(wCalls.filter(c => c.action === "dashboardStart").length).toBe(1);
        // Dispose c1 before rejecting -> shown() becomes false (so real createChange reports failure globally), and local catch skips wFailed/DOM!
        c1.dispose();
        c2.dispose();
        expect(capturedShown?.()).toBe(false);
        startDef.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(40);
        expect(wFailed).not.toHaveBeenCalled();

        // Dash #4: graph widget external nodes lose role/tabindex/aria-pressed & get cursor:default; local nodes stay interactive!
        const {app:gApp,select:gSelect} = makeApp(action => {
            if (action === "dashboardQuery") {
                return {
                    sessions:[
                        {id:"s-local",project:"p1",title:"내 세션",runtime:"claude",state:"running",completed:false,external:false},
                        {id:"s-ext",project:"p1",title:"외부 세션",runtime:"claude",state:"running",completed:false,external:true},
                    ],
                    checkouts:[],edges:[],
                };
            }
            return {};
        });
        const gBody = inPage(document.createElement("div"));
        body.append(gBody);
        const gContent = mountWidget(gBody as unknown as HTMLElement,gApp,{id:"w-g",type:"ccc.graph",rect:[0,0,6,4]},cat,{},false,"h1");
        gContent.setVisible(true);
        await settle(60);
        const nodes = gBody.querySelectorAll(".node");
        const localNode = nodes.find(n => n.dataset.id === "s-local")!;
        const extNode = nodes.find(n => n.dataset.id === "s-ext")!;
        expect(localNode.getAttribute("role")).toBe("button");
        expect(localNode.getAttribute("tabindex")).toBe("0");
        expect(localNode.getAttribute("aria-pressed")).toBeNull();
        expect(localNode.dataset.key).toBe("node:s-local");
        expect(extNode.getAttribute("role")).toBeNull();
        expect(extNode.getAttribute("tabindex")).toBeNull();
        expect(extNode.getAttribute("aria-pressed")).toBeNull();
        expect(extNode.style.cursor).toBe("default");
        const extKey = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"});
        extNode.dispatchEvent(extKey);
        expect(extKey.defaultPrevented).toBe(false);
        expect(gSelect).not.toHaveBeenCalled();
        const locKey = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"});
        localNode.dispatchEvent(locKey);
        expect(locKey.defaultPrevented).toBe(true);
        expect(gSelect).toHaveBeenCalledWith({project:"p1",session:"s-local"});
        expect(wSelect).not.toHaveBeenCalled();
        gContent.dispose();

        // Dash #1 & #3: Conflict "mine" sends reviewed V1 (not mid-save V2), and applyCode caps undo stack at 100!
        const baseDoc: DashboardDocument = {schemaVersion:1,id:"d1",title:"원본",columns:12,widgets:[]};
        let saveCall = 0;
        const save1 = deferred<unknown>();
        const savedDocs: DashboardDocument[] = [];
        const {app:dApp,say:dSay} = makeApp((action,params) => {
            if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:baseDoc}],selected:"d1",standard:baseDoc};
            if (action === "dashboardCatalog") return {automations:[],projects:[],widgets:[],panels:[]};
            if (action === "dashboardCheck") return {problems:[]};
            if (action === "dashboardSave") {
                saveCall++;
                savedDocs.push(structuredClone(params.doc as DashboardDocument));
                if (saveCall === 1) return save1.promise;
                return {revision:3};
            }
            if (action === "dashboardSelect") return {};
            return {};
        });
        const {mount} = await import("../../web/dashboard/panel.js");
        const dRoot = inPage(document.createElement("div"));
        body.append(dRoot);
        const dPanel = mount(dRoot as unknown as HTMLElement,dApp,{});
        dPanel.setVisible(true);
        await settle(60);

        // Enter code view and test Dash #3 (105 valid edits -> undo capped at 100)!
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "코드")!);
        await settle(30);
        const codeTa = dRoot.querySelector(".dash-code>textarea") as unknown as HTMLTextAreaElement & StandInElement;
        for (let i = 1; i <= 105; i++) {
            codeTa.value = JSON.stringify({...baseDoc,title:"코드 " + i},null,2);
            codeTa.dispatchEvent(new Event("input",{bubbles:true}));
            // Trigger synchronous applyCode via dirty()!
            dPanel.dirty?.();
        }
        const undoBtn = () => dRoot.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "실행 취소")!;
        let undos = 0;
        while (undoBtn().getAttribute("aria-disabled") !== "true" && undos < 120) {
            click(undoBtn());
            undos++;
        }
        expect(undos).toBe(100);

        // Dash #1: Edit title to V1 -> review & confirm save (held) -> edit title to V2 while saving -> reject with changed -> click "내 내용으로 저장" -> must send V1 (NOT V2)!
        codeTa.value = JSON.stringify({...baseDoc,title:"V1"},null,2);
        codeTa.dispatchEvent(new Event("input",{bubbles:true}));
        dPanel.dirty?.();
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "변경 검토")!);
        await settle(40);
        const reviewDlg = body.querySelectorAll("dialog:modal")[0]!;
        click(reviewDlg.all.find(e => e.tag === "button" && e.textContent.trim() === "저장")!);
        await settle(40);
        expect(saveCall).toBe(1);
        expect(savedDocs[0].title).toBe("V1");

        // Edit to unreviewed V2 while save1 is in flight!
        codeTa.value = JSON.stringify({...baseDoc,title:"V2"},null,2);
        codeTa.dispatchEvent(new Event("input",{bubbles:true}));
        dPanel.dirty?.();

        // Reject save1 with conflict (theirs revision 2) -> click "내 내용으로 저장"!
        save1.reject(new RequestError("changed","충돌",{revision:2,doc:{...baseDoc,title:"다른 화면"},changes:[]},{kind:"state"}));
        await settle(40);
        const conflictDlg = body.querySelectorAll("dialog:modal")[0]!;
        click(conflictDlg.all.find(e => e.tag === "button" && e.textContent.trim() === "내 내용으로 저장")!);
        await settle(60);
        expect(saveCall).toBe(2);
        expect(savedDocs[1].title).toBe("V1");
        expect(dSay).toHaveBeenCalledWith("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다.");
        expect(codeTa.value).toContain('"V2"');
        dPanel.dispose();
    });
});
