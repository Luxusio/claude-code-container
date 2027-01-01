import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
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
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined,cssText:"",display:"",opacity:""});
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
            const e = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(e);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!e.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        const captured = new Set<number>();
        (el as unknown as {setPointerCapture: (id: number) => void}).setPointerCapture = (id: number) => { captured.add(id); };
        (el as unknown as {releasePointerCapture: (id: number) => void}).releasePointerCapture = (id: number) => { captured.delete(id); };
        (el as unknown as {hasPointerCapture: (id: number) => boolean}).hasPointerCapture = (id: number) => captured.has(id);
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:200,bottom:200,width:200,height:200,x:0,y:0,toJSON:() => ({})});
        (el as unknown as {getContext: () => {clearRect: () => void; drawImage: () => void}}).getContext = () => ({clearRect:() => undefined,drawImage:() => undefined});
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
            if (sel.includes("input:not(")) return el.tag === "input" && !["checkbox","radio","file"].includes((el as unknown as {type?: string}).type ?? "") || el.tag === "textarea" || el.tag === "select";
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === ".ui-menu:popover-open") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("ui-menu") && (cur as unknown as {_popoverOpen?: boolean})._popoverOpen === true) return cur;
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
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".ui-select") return el.all.filter(c => c.className.split(" ").includes("ui-select"));
            if (sel === '[role="menuitem"]') return el.all.filter(c => c.getAttribute("role") === "menuitem");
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
    vi.stubGlobal("HTMLIFrameElement",StandInElement);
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

describe("Pass 21 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); setupDom(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("live #1: subscribes to store.on so composer unhides when session metadata arrives after liveList and unsubscribes on dispose", async () => {
        const {setPage} = await import("../../web/app/page.js");
        let sessions: {id: string; project: string; title: string; state: string; source: string; refs: {runtime: string}}[] = [];
        const storeListeners = new Set<() => void>();
        setPage({
            store:{
                sessions:() => sessions,
                on:(fn: () => void) => { storeListeners.add(fn); return () => { storeListeners.delete(fn); }; },
            },
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const {mount} = await import("../../web/live/panel.js");
        const request = vi.fn(async (action: string, _params?: unknown, signal?: AbortSignal) => {
            if (action === "liveList") return {screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]};
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") return new Promise(resolve => { signal?.addEventListener("abort",() => resolve({items:[]}),{once:true}); });
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await settle(50);

        const write = root.querySelector(".live-write") as unknown as StandInElement;
        expect(write.hidden).toBe(true);
        expect(storeListeners.size).toBe(1);

        sessions = [{id:"s1",project:"p1",title:"에이전트",state:"running",source:"ccc",refs:{runtime:"claude"}}];
        for (const fn of storeListeners) fn();
        expect(write.hidden).toBe(false);

        panel.dispose();
        expect(storeListeners.size).toBe(0);
    });

    it("live #2: takeInput reset(true) releases held pointer/keys and capture while default reset() stays silent", async () => {
        const {takeInput} = await import("../../web/live/input.js");
        const surface = document.createElement("div");
        const field = document.createElement("textarea");
        document.body.append(surface,field);
        const sent: unknown[] = [];
        const {reset} = takeInput(surface,field,{
            send:(...inputs) => sent.push(...inputs),
            at:() => ({x:25,y:40}),
            picks:() => false,
        });

        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:7,pointerType:"mouse",clientX:25,clientY:40}));
        field.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"a",code:"KeyA",isComposing:false,keyCode:65,getModifierState:() => false}));
        expect(surface.hasPointerCapture(7)).toBe(true);
        sent.length = 0;

        reset(true);
        expect(sent).toEqual([
            {type:"release",x:25,y:40,button:"left"},
            {type:"key",down:false,key:"a"},
        ]);
        expect(surface.hasPointerCapture(7)).toBe(false);
        sent.length = 0;
        field.dispatchEvent(new Event("blur"));
        expect(sent).toEqual([]);

        // Default reset() (view already closed) must not send release/key events.
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:8,pointerType:"mouse",clientX:10,clientY:10}));
        sent.length = 0;
        reset();
        expect(sent).toEqual([]);
        expect(surface.hasPointerCapture(8)).toBe(false);
    });

    it("live #3: .live uses column flexbox so hidden .live-question leaves no extra gap row", () => {
        const css = readFileSync(resolve(process.cwd(),"web/live/panel.css"),"utf8");
        expect(css).toContain(".live{box-sizing:border-box;height:100%;min-height:320px;display:flex;flex-direction:column;gap:10px;padding:10px 14px 14px}");
        expect(css).toContain(".live>*{flex:none;min-width:0}");
        expect(css).toContain(".live-ground{flex:1;");
    });

    it("system #4 & #5: replays missed refresh when restart fails and ignores retry clicks while busy", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {mount} = await import("../../web/system/panel.js");
        const now = Date.now();
        const s1 = {id:"srv-1",release:"1.0.0",startedAt:now,now,pid:101,node:"24",system:"linux",owner:{state:"running" as const,release:"1.0.0",protocol:1},sessions:[] as {id: string; project: string; projectName: string; title: string}[],ended:0,login:"off" as const};
        const sUpdated = {...s1,sessions:[{id:"sess-1",project:"p1",projectName:"가게",title:"작업"}]};
        let stateAnswer = s1;
        let restartPending: ReturnType<typeof deferred<unknown>> | undefined;
        let loginPending: ReturnType<typeof deferred<{login: "on"}>> | undefined;
        let stateCalls = 0, restartCalls = 0;
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const request = vi.fn(async (action: string) => {
            if (action === "systemState") { stateCalls++; return stateAnswer; }
            if (action === "systemRestart") { restartCalls++; return restartPending!.promise; }
            if (action === "systemLogin") { return loginPending!.promise; }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle(50);
        expect(stateCalls).toBe(1);

        // #4: Event fires while restart is held; restart fails -> finally must trigger a fresh systemState refresh.
        restartPending = deferred();
        const restartBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 시작")!;
        click(restartBtn);
        await settle(25);
        stateAnswer = sUpdated;
        for (const fn of listeners) fn([ev("session.started")]);
        await settle(260);
        expect(stateCalls).toBe(1);
        restartPending.reject(new RequestError("busy","실패",undefined,{kind:"outside"}));
        await settle(60);
        expect(stateCalls).toBe(2);
        expect(root.textContent).toContain("1개");

        // #5: Start setLogin (busy=true, active=box) then click the stale notice retry button -> box must NOT become aria-disabled!
        loginPending = deferred();
        const box = inPage(root).all.find(e => e.tag === "input" && (e as unknown as {type: string}).type === "checkbox")!;
        (box as unknown as {checked: boolean}).checked = true;
        box.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(20);
        expect(box.getAttribute("aria-disabled")).toBeNull();

        const retryBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 시도")!;
        expect(retryBtn).toBeTruthy();
        const beforeRestartCalls = restartCalls;
        click(retryBtn);
        await settle(20);
        expect(restartCalls).toBe(beforeRestartCalls);
        expect(box.getAttribute("aria-disabled")).toBeNull();

        loginPending.resolve({login:"on"});
        await settle(30);
        panel.dispose();
    });

    it("git #6, #7, #8, #9: invalidates in-flight reads on unrecorded, clears .drop on clear/dragend, keeps focus on same-folder setScope, closes select popovers on tab/full switch", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {Drag} = await import("../../web/git/drag.js");
        const menu = vi.fn();
        const drag = new Drag({branchActions:{} as never,menu} as never);
        const srcEl = document.createElement("div");
        const dstEl = document.createElement("div");
        document.body.append(srcEl,dstEl);
        const brA = {branch:{name:"feat",ref:"refs/heads/feat",sha:"a".repeat(40),current:false,at:1,subject:"a"},remote:false};
        const brB = {branch:{name:"main",ref:"refs/heads/main",sha:"b".repeat(40),current:true,at:1,subject:"b"},remote:false};
        drag.join(srcEl,() => brA);
        drag.join(dstEl,() => brB);
        const dt = {types:["application/x-ccc-branch"],effectAllowed:"",dropEffect:"",setData:vi.fn()};
        srcEl.dispatchEvent(Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        dstEl.dispatchEvent(Object.assign(new Event("dragover",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        expect(dstEl.classList.contains("drop")).toBe(true);
        drag.clear();
        expect(dstEl.classList.contains("drop")).toBe(false);

        srcEl.dispatchEvent(Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        dstEl.dispatchEvent(Object.assign(new Event("dragover",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        expect(dstEl.classList.contains("drop")).toBe(true);
        srcEl.dispatchEvent(new Event("dragend",{bubbles:true}));
        expect(dstEl.classList.contains("drop")).toBe(false);

        // #6, #8, #9 on mounted GitPanel:
        const {mount} = await import("../../web/git/panel.js");
        let statusAnswer: unknown = {repository:"one",common:"one",branch:"main",detached:false,head:"1".repeat(40),index:"i",changes:[],conflicts:0,truncated:false,refs:"r1",stamp:"s1"};
        let statusReject: InstanceType<typeof RequestError> | undefined;
        let graphDeferred: ReturnType<typeof deferred<unknown>> | undefined;
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const request = vi.fn(async (action: string) => {
            if (action === "gitRepositories") return {repositories:[{checkout:"one",name:"one",path:"/one",common:"one",sessions:0},{checkout:"two",name:"two",path:"/two",common:"two",sessions:0}]};
            if (action === "gitStatus") { if (statusReject) throw statusReject; return statusAnswer; }
            if (action === "gitReferences") return {branches:[brB.branch],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
            if (action === "pluginContributed") return {contributions:{}};
            if (action === "gitGraph") {
                if (graphDeferred) return graphDeferred.promise;
                return {graph:"g",total:0,capped:true,from:0,rows:[]};
            }
            if (action === "gitPointList") return {points:[]};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{project:"p",checkout:"one",session:"s1"});
        panel.setVisible(true);
        await settle(60);

        // #8: Focus pointButton, then remove session in same-folder setScope -> focus must NOT fall to document.body.
        const pointBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "시점 기록")!;
        expect(pointBtn.hidden).toBe(false);
        pointBtn.focus();
        expect(document.activeElement).toBe(pointBtn);
        panel.setScope?.({project:"p",checkout:"one"});
        expect(pointBtn.hidden).toBe(true);
        expect(document.activeElement).not.toBe(document.body);

        // #9: Open folders select popover with focus inside popover -> toggle full mode -> popover closes and focus stays off BODY.
        const sel = inPage(root).all.find(e => e.className.split(" ").includes("ui-select") && !e.hidden)!;
        const pop = (sel as unknown as {popoverTargetElement: StandInElement & {showPopover(): void}}).popoverTargetElement;
        pop.showPopover();
        const opt = pop.all.find(e => e.tag === "button") ?? pop;
        opt.focus();
        expect(pop.matches(":popover-open")).toBe(true);
        const fullBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent?.includes("Git 전체 보기"))!;
        click(fullBtn);
        expect(pop.matches(":popover-open")).toBe(false);
        expect(document.activeElement).not.toBe(document.body);

        // #6: Start a graph load (held), then gitStatus rejects with not-a-repository -> resolving stale graph must NOT draw rows!
        graphDeferred = deferred();
        statusAnswer = {repository:"one",common:"one",branch:"main",detached:false,head:"2".repeat(40),index:"i",changes:[],conflicts:0,truncated:false,refs:"r2",stamp:"s2"};
        for (const fn of listeners) fn([ev("git.changed",{project:"p",data:{repository:"one"}})]);
        await settle(30);
        statusReject = new RequestError("not-a-repository","not a repo",undefined,{kind:"state"});
        for (const fn of listeners) fn([ev("git.changed",{project:"p",data:{repository:"one"}})]);
        await settle(50);
        graphDeferred.resolve({graph:"g2",total:1,capped:false,from:0,rows:[{sha:"3".repeat(40),short:"3333333",subject:"유령 커밋",author:"a",at:1,parents:[],refs:[],column:0,lanes:[]}]});
        await settle(50);
        expect(root.textContent).not.toContain("유령 커밋");

        panel.dispose();
    });

    it("environments #11, #12, #13: guards post-dispose save error, scopes allowSocket by checkout, and suppresses endQuestion mid-submit", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const {mount} = await import("../../web/environments/panel.js");
        const listAnswer = {environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],profiles:["default","work"],
            standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"}};
        let leftAnswer = [{name:"left-1",path:"/gone",profile:"default",container:{state:"running",id:"lc1",kept:false},sessions:[],operation:null}];
        let socketPending: ReturnType<typeof deferred<unknown>> | undefined;
        let choosePending: ReturnType<typeof deferred<unknown>> | undefined;
        let stopLeftPending: ReturnType<typeof deferred<unknown>> | undefined;
        let lastSocketShown: (() => boolean) | undefined;
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const request = vi.fn(async (action: string) => {
            if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]}]};
            if (action === "environmentList") return listAnswer;
            if (action === "environmentLeft") return {containers:leftAnswer};
            if (action === "environmentState") return {container:{state:"stopped",id:"ct1",kept:false},sessions:[],mise:null,newSocket:true,socketAlways:false,operation:null};
            if (action === "environmentSocket") return socketPending!.promise;
            if (action === "environmentChoose") return choosePending!.promise;
            if (action === "environmentStopLeft") return stopLeftPending!.promise;
            return {};
        });
        const app = {
            request,
            change:async ({about,shown,run}: {about: string; shown?: () => boolean; run: (send: typeof request) => Promise<unknown>}) => {
                if (about === "컨테이너의 Docker 사용") lastSocketShown = shown;
                return {value:await run(request),told:false};
            },
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{project:"p"});
        panel.setVisible(true);
        await settle(60);

        // #12: Toggle Docker socket off (held), switch profile to "work" on SAME checkout -> shown() MUST still be true!
        socketPending = deferred();
        const dockerSwitch = inPage(root).all.find(e => e.tag === "input" && (e as unknown as {type: string}).type === "checkbox")!;
        (dockerSwitch as unknown as {checked: boolean}).checked = false;
        dockerSwitch.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(25);
        expect(lastSocketShown).toBeDefined();
        panel.setScope?.({project:"p",checkout:"c1",profile:"work"});
        await settle(25);
        expect(lastSocketShown!()).toBe(true);
        socketPending.resolve({});
        await settle(30);

        // #13: Open left-container stop dialog -> submit (held) -> environment.changed reports left container gone -> reject submit so remaining.during()'s finally runs remaining.draw([]) while submittingEnd > 0 -> dialog MUST stay open and display error!
        stopLeftPending = deferred();
        const leftStopBtn = inPage(root).all.find(e => e.dataset.key === "left-stop-left-1")!;
        click(leftStopBtn);
        await settle(30);
        const dialogEl = inPage(document.body).all.find(e => e.tag === "dialog")!;
        expect(dialogEl).toBeTruthy();
        const formEl = dialogEl.all.find(e => e.tag === "form")!;
        formEl.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(25);
        expect(request).toHaveBeenCalledWith("environmentStopLeft",expect.objectContaining({name:"left-1"}));
        leftAnswer = [];
        for (const fn of listeners) fn([ev("environment.changed")]);
        stopLeftPending.reject(new RequestError("busy","중지할 수 없습니다.",undefined,{kind:"outside"}));
        await settle(260);
        // remaining.during()'s finally refreshed remaining.draw([]) while submittingEnd > 0; dialog MUST stay open with error!
        expect(dialogEl.isConnected).toBe(true);
        expect(dialogEl.textContent).toContain("중지할 수 없습니다.");
        const cancelBtn = dialogEl.all.find(e => e.tag === "button" && e.textContent === "취소");
        if (cancelBtn) click(cancelBtn);
        await settle(30);

        // #11: Start environmentChoose (held), dispose panel, then reject -> must NOT throw or touch detached DOM!
        choosePending = deferred();
        const allEnvSelect = inPage(root).all.find(e => e.dataset.key === "standard-environment")!;
        click(allEnvSelect);
        const pop = (allEnvSelect as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const localOpt = pop.all.find(e => e.tag === "button" && e.textContent?.includes("이 컴퓨터"))!;
        click(localOpt);
        await settle(20);
        panel.dispose();
        choosePending.reject(new RequestError("offline","offline",undefined,{kind:"outside"}));
        await settle(40);
        expect(root.children.length).toBe(0);
    });

    it("integrations #14 & #15: keeps form open on invalid number typed during save and drops stale preview after validation error", async () => {
        const {connectionsView} = await import("../../web/integrations/connections.js");
        let savePending = deferred<unknown>();
        const host = {
            alive:() => true,
            projects:() => [{id:"p",name:"가게",checkouts:[]}],
            request:vi.fn(async () => ({})),
            reload:vi.fn(async () => undefined),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
            wrong:vi.fn((place: HTMLElement, text: string) => { place.replaceChildren(text); }),
            act:async <T>(run: () => Promise<T>, {current}: {current?: () => boolean} = {}) => {
                const res = await run();
                return current && !current() ? undefined : res;
            },
            carryOut:async (_about: string, _done: string, run: (send: App["request"]) => Promise<unknown>) =>
                run((async (action: string) => {
                    if (action === "integrationConnectionSave") return savePending.promise;
                    return {};
                }) as App["request"]),
        };
        const view = connectionsView(host as never);
        document.body.append(view.element);
        view.update({
            connections:[],
            kinds:[{kind:"demo/tracker",title:"데모",settings:[{key:"port",title:"포트",type:"number"}]}],
            watches:[],limit:3,mapping:{solutionField:"fixVersions",cycleField:"주기",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]},revision:1,records:[],
        } as never,false);

        const addBtn = inPage(view.element).all.find(e => e.dataset.key === "add-connection")!;
        click(addBtn);
        // Switch service to demo/tracker
        const svcSelect = inPage(view.element).all.find(e => e.dataset.key === "service")!;
        click(svcSelect);
        const svcPop = (svcSelect as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const pluginOpt = svcPop.all.find(e => e.tag === "button" && e.textContent?.includes("데모"))!;
        click(pluginOpt);

        const saveBtn = inPage(view.element).all.find(e => e.dataset.key?.startsWith("save-connection:"))!;
        click(saveBtn);
        await settle(20);
        // While save is in flight, type invalid number into unset port field!
        const portInput = inPage(view.element).all.find(e => e.tag === "input" && (e as unknown as {type: string}).type === "number")!;
        (portInput as unknown as {validity: {badInput: boolean}; value: string}).validity = {badInput:true};
        (portInput as unknown as {value: string}).value = "";
        portInput.dispatchEvent(new Event("input",{bubbles:true}));

        savePending.resolve({id:"c-new",kind:"demo/tracker",name:"데모",baseUrl:"",place:""});
        await settle(40);
        // Form MUST stay open because badNumbers changed during save!
        expect(inPage(view.element).all.some(e => e.dataset.key?.startsWith("save-connection:"))).toBe(true);

        // #15: mappingView bumps previewTurn on early validation return so stale preview does not overwrite result/problem!
        const {mappingView} = await import("../../web/integrations/mapping.js");
        const previewPending = deferred<{samples: {solution: string[]; cycle: string[]; decision: {state: "waiting"; explanation: string[]}}[]; issues: never[]}>();
        const mHost = {
            ...host,
            request:vi.fn(async (action: string) => {
                if (action === "integrationPreview") return previewPending.promise;
                return {fork:true,repositories:[]};
            }),
        };
        const mView = mappingView(mHost as never);
        document.body.append(mView.element);
        mView.update({
            connections:[],kinds:[],watches:[{id:"w1",connection:"c1",query:"project = P",everySeconds:300,enabled:true,autoStart:false}],limit:3,
            mapping:{solutionField:"fixVersions",cycleField:"주기",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]},
            revision:1,records:[],
        } as never,false);
        await settle(20);

        const previewBtn = inPage(mView.element).all.find(e => e.dataset.key === "preview-values")!;
        const previewIssuesBtn = inPage(mView.element).all.find(e => e.dataset.key === "preview-issues")!;
        click(previewBtn);
        await settle(15);

        // Clear solutionField and click preview-issues while preview-values is still in flight -> triggers early validation error & bumps previewTurn!
        const solInput = inPage(mView.element).all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "fixVersions")!;
        (solInput as unknown as {value: string}).value = "";
        solInput.dispatchEvent(new Event("input",{bubbles:true}));
        click(previewIssuesBtn);
        await settle(15);
        expect(mView.element.textContent).toContain("필드 이름과 기본 프로필을 입력하세요.");

        previewPending.resolve({samples:[{solution:["1.0"],cycle:[],decision:{state:"waiting",explanation:["오래된 미리보기"]}}],issues:[]});
        await settle(30);
        expect(mView.element.textContent).not.toContain("오래된 미리보기");
    });

    it("plugins #16, #17, #18, #19: prevents ghost drafts in deferred card, ignores unapproved waiting/review crash in view, and preserves view focus", async () => {
        // #16: plugins/panel.ts
        const {mount} = await import("../../web/plugins/panel.js");
        const v1 = {revision:"a",version:"1.0.0",at:1,approved:true,ran:true,added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]};
        let listAnswer = {
            shipped:[],builtin:[],projects:[{id:"p0",name:"가게"}],
            plugins:[{id:"notes",name:"메모",description:"",follow:true,active:"a",state:"running",projects:["p0"],source:{type:"folder",path:"/w/notes"},versions:[v1],
                settings:[{key:"note",title:"메모",type:"text",value:"old"},{key:"mode",title:"모드",type:"choice",value:"a",choices:["a","b"]}],
                contributions:[],output:"",inUse:0,omitted:[],doubtful:[]}],
        };
        const pListeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const pApp = {
            request:vi.fn(async () => listAnswer),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(pApp.request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { pListeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const pRoot = document.createElement("div");
        document.body.append(pRoot);
        const pPanel = mount(pRoot,pApp,{});
        pPanel.setVisible(true);
        await settle(50);

        const textInput = inPage(pRoot).all.find(e => e.tag === "input" && (e as unknown as {name: string}).name === "notes/note")!;
        textInput.focus();
        // Background pluginList removes "note" setting while card is deferred by cardWorking!
        listAnswer = {...listAnswer,plugins:[{...listAnswer.plugins[0],settings:[{key:"mode",title:"모드",type:"choice",value:"a",choices:["a"]}]}]};
        for (const fn of pListeners) fn([ev("plugin.changed")]);
        await settle(40);
        // Typing into the stale textInput or selecting a removed choice option must NOT store a ghost draft!
        (textInput as unknown as {value: string}).value = "ghost";
        textInput.dispatchEvent(new Event("input",{bubbles:true}));
        expect(pPanel.dirty?.()).toBe(false);
        const modeSelect = inPage(pRoot).all.find(e => e.className.split(" ").includes("ui-select") && (e as unknown as {name: string}).name === "notes/mode")!;
        click(modeSelect);
        const modePop = (modeSelect as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const optB = modePop.all.find(e => e.tag === "button" && e.textContent === "b")!;
        click(optB);
        expect(pPanel.dirty?.()).toBe(false);
        pPanel.dispose();

        // #17, #18, #19: plugins/view.ts
        const {RequestError} = await import("../../web/app/contract.js");
        const {mountPluginView} = await import("../../web/plugins/view.js");
        let viewPlugin: Record<string,unknown> = {id:"notes",state:"running",active:"v1",follow:true,omitted:[],doubtful:[],versions:[{revision:"v1",version:"1.0.0",approved:true}]};
        let openResult: () => Promise<unknown> = async () => { throw new RequestError("crashed","중단됨",undefined,{kind:"outside",action:"pluginOpen"}); };
        let openCalls = 0;
        const vListeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const vApp = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") return {plugins:[viewPlugin]};
                if (action === "pluginOpen") { openCalls++; return openResult(); }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(vApp.request),told:false}),
            onEvents:(_t: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { vListeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;
        const vRoot = document.createElement("div");
        document.body.append(vRoot);
        const view = mountPluginView(vRoot,vApp,{plugin:"notes",view:"main",title:"메모"},{project:"p0"});
        view.setVisible(true);
        await settle(50);
        expect(openCalls).toBe(1);

        // #19: Focus the failure notice's retry button and retry -> focus must NOT drop to document.body!
        const retryNoticeBtn = inPage(vRoot).all.find(e => e.tag === "button" && e.textContent === "다시 시도")!;
        expect(retryNoticeBtn).toBeTruthy();
        retryNoticeBtn.focus();
        click(retryNoticeBtn);
        await settle(50);
        expect(openCalls).toBe(2);
        expect(vRoot.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(document.body);

        // #17 & #18: Unapproved waiting update + review state with crash problem on v1 must NOT trigger extra pluginOpen!
        viewPlugin = {
            ...viewPlugin,
            state:"review",
            follow:false,
            omitted:[".env"],
            doubtful:["key.pem"],
            waiting:{revision:"v2",approved:false},
            versions:[{revision:"v1",version:"1.0.0",approved:true},{revision:"v2",version:"2.0.0",approved:false}],
            problem:{code:"crashed",revision:"v1"},
        };
        for (const fn of vListeners) fn([ev("plugin.changed",{data:{plugin:"notes"}})]);
        await settle(50);
        expect(openCalls).toBe(2);

        // Approved version change MUST still trigger pluginOpen! Enable fake timers BEFORE show() schedules armSlow()!
        vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
        openResult = async () => ({revision:"v2",address:"http://127.0.0.1/v2",html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"});
        viewPlugin = {id:"notes",state:"running",active:"v2",follow:true,omitted:[],doubtful:[],versions:[{revision:"v2",version:"2.0.0",approved:true}]};
        for (const fn of vListeners) fn([ev("plugin.changed",{data:{plugin:"notes"}})]);
        for (let i = 0; i < 10; i++) await Promise.resolve();
        expect(openCalls).toBe(3);

        // #19: Focus iframe, then advance fake timers past slowFrame (10s) so armSlow() actually replaces iframe with panel-failed -> focus stays inside vRoot (NOT document.body)!
        const iframe = inPage(vRoot).all.find(e => e.tag === "iframe")!;
        expect(iframe).toBeTruthy();
        iframe.focus();
        expect(document.activeElement).toBe(iframe);
        vi.advanceTimersByTime(10500);
        expect(inPage(vRoot).all.some(e => e.tag === "iframe")).toBe(false);
        expect(inPage(vRoot).all.some(e => e.className.split(" ").includes("panel-failed"))).toBe(true);
        expect(vRoot.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(document.body);

        view.dispose();
    });
});
