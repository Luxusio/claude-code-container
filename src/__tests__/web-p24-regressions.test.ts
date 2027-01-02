import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = (ms = 35) => new Promise(r => setTimeout(r,ms));
const ev = (type: string, extra: Partial<ServerEvent> = {}): ServerEvent => ({sequence:1,at:Date.now(),type,...extra});
const click = (el: StandInElement) => (el as unknown as HTMLElement).click();

function setupDom() {
    standInPage();
    Object.assign(globalThis,{CSS:{escape:(s: string) => s}});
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
        const origReplace = el.replaceChildren.bind(el);
        el.replaceChildren = (...nodes: (StandInElement | string)[]) => {
            const hadActive = el.contains(document.activeElement);
            for (const old of el.children) if (typeof old !== "string" && !nodes.includes(old)) (old as unknown as {parent?: StandInElement}).parent = undefined;
            origReplace(...nodes);
            if (hadActive && !el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        const styleProps = new Map<string,string>();
        el.style = Object.assign(el.style,{
            setProperty:(k: string, v: string) => { styleProps.set(k,v); },
            getPropertyValue:(k: string) => styleProps.get(k) ?? "",
            removeProperty:(k: string) => { styleProps.delete(k); },
            cssText:"",display:"",opacity:"",left:"",top:"",width:"",height:"",
        });
        let hiddenVal = el.hidden;
        Object.defineProperty(el,"hidden",{
            get() { return hiddenVal; },
            set(next: boolean) {
                hiddenVal = Boolean(next);
                if (hiddenVal && el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
            },
            configurable:true,
        });
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:400,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1,validity:{badInput:false}});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => {
            const e = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(e);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!e.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:400,bottom:300,width:400,height:300,x:0,y:0,toJSON:() => ({})});
        (el as unknown as {getContext: () => {clearRect: () => void; drawImage: () => void}}).getContext = () => ({clearRect:() => undefined,drawImage:() => undefined});
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
        (el as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [];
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
            if (sel.includes(",")) {
                const parts = sel.split(",").map(s => s.trim());
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (parts.some(p => p.startsWith(".") ? cur!.className.split(" ").includes(p.slice(1)) : p === "[data-key]" ? cur!.dataset.key !== undefined : cur!.tag === p)) return cur;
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
            if (sel.includes('[data-key="') && sel.endsWith('"]:not(:disabled)')) {
                const key = sel.slice('[data-key="'.length,-'":not(:disabled)'.length);
                return el.all.filter(c => c.dataset.key === key && !(c as unknown as {disabled?: boolean}).disabled);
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
    vi.stubGlobal("history",{state:{},replaceState:vi.fn()});
    vi.stubGlobal("matchMedia",() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
    vi.stubGlobal("window",{
        innerWidth:1200,innerHeight:800,
        open:vi.fn(),
        addEventListener:winTarget.addEventListener.bind(winTarget),
        removeEventListener:winTarget.removeEventListener.bind(winTarget),
        dispatchEvent:winTarget.dispatchEvent.bind(winTarget),
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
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
    const change: App["change"] = async ({about,shown,done,run}) => {
        const value = await run(request);
        const off = shown && !shown();
        const words = off ? done(value) : undefined;
        if (off && words) say(typeof words === "string" ? about + ": " + words : about + ": " + words.text);
        return {value,told:Boolean(off && words)};
    };
    const app: App = {
        request,change,failed,say,open,select,confirm,
        onEvents(topics,fn) {
            const sub = {topics,fn};
            subs.add(sub);
            return () => { subs.delete(sub); };
        },
    };
    const emit = (type: string, data?: Record<string,unknown>, gap = false) => {
        const item = ev(type,data ? {data} : {});
        for (const sub of [...subs]) if (gap || matchesTopic(sub.topics,type)) sub.fn([item],gap);
    };
    return {app,calls,failed,say,open,select,confirm,emit};
}

describe("Pass 24 regressions (system, live, environments, integrations, boards, assistant, dashboard)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("Sys #1: off-screen setLogin reports actual answer.login instead of blind success",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never,connection:{online:() => true,onChange:() => () => undefined}} as never);
        const base = {id:"s1",release:"1.0.0",startedAt:1,now:2,pid:10,node:"24",system:"darwin",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        let loginDef: ReturnType<typeof deferred<{login: string}>> | undefined;
        let currentLogin = "off";
        const {app,say} = makeApp(action => {
            if (action === "systemState") return {...base,login:currentLogin};
            if (action === "systemLogin") return loginDef!.promise;
            return {};
        });
        const {mount} = await import("../../web/system/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(50);

        // Toggle ON, hide panel, resolve with "blocked" -> toast must report blocked text, NOT "켰습니다."!
        const sw = root.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        loginDef = deferred();
        sw.checked = true;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(20);
        panel.setVisible(false);
        currentLogin = "blocked";
        loginDef.resolve({login:"blocked"});
        await settle(50);
        expect(say).toHaveBeenCalledTimes(1);
        expect(String(say.mock.calls[0][0])).toContain("시스템 설정에서 꺼져");
        expect(String(say.mock.calls[0][0])).not.toContain("켰습니다.");

        // Toggle ON again, hide panel, resolve with "on" -> toast reports "켰습니다."!
        say.mockClear();
        currentLogin = "off";
        panel.setVisible(true);
        await settle(50);
        loginDef = deferred();
        sw.checked = true;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(20);
        panel.setVisible(false);
        currentLogin = "on";
        loginDef.resolve({login:"on"});
        await settle(50);
        expect(say).toHaveBeenCalledTimes(1);
        expect(String(say.mock.calls[0][0])).toContain("켰습니다.");
        panel.dispose();
    });

    it("Live #1: losing agent runtime clears pointing crosshair, spot mark, and pending inspect so clicks reach app",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        let sessions = [{id:"s1",project:"p1",title:"에이전트",state:"running",source:"ccc",refs:{runtime:"claude"}}];
        const storeSubs = new Set<() => void>();
        setPage({
            store:{
                sessions:() => sessions,
                on:(fn: () => void) => { storeSubs.add(fn); return () => { storeSubs.delete(fn); }; },
            },
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const reads: ReturnType<typeof deferred<unknown>>[] = [];
        const {app:app2,calls:calls2} = makeApp((action,_params,signal) => {
            if (action === "liveList") return {screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]};
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") {
                const d = deferred<unknown>();
                reads.push(d);
                signal?.addEventListener("abort",() => d.resolve({items:[]}),{once:true});
                return d.promise;
            }
            if (action === "liveInput") return {};
            return {};
        });
        const {mount} = await import("../../web/live/panel.js");
        const root2 = inPage(document.createElement("div"));
        body.append(root2);
        const panel2 = mount(root2 as unknown as HTMLElement,app2,{project:"p1",session:"s1"});
        panel2.setVisible(true);
        await settle(50);
        reads[0].resolve({items:[{number:1,event:{type:"ready",kind:"web",width:400,height:300,resize:true,inspect:true}}]});
        await settle(50);

        const screen = root2.querySelector(".live-screen")!;
        const mark = root2.querySelector(".live-mark")!;
        const pointBtn = root2.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "화면에서 고칠 곳 고르기")!;
        click(pointBtn);
        expect(screen.className).toContain("pointing");

        // Click canvas while pointing -> sets spot & shows mark & sends inspect liveInput
        screen.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:1,pointerType:"mouse",clientX:100,clientY:100}));
        await settle(20);
        expect(mark.hidden).toBe(false);
        const inspectReq = calls2.filter(c => c.action === "liveInput").flatMap(c => (c.params.requests as {type: string; id?: number}[]) ?? []).find(r => r.type === "inspect");
        expect(inspectReq).toBeTruthy();

        // Turn pointing back ON too, then flip session to shell via store update!
        click(pointBtn);
        expect(screen.className).toContain("pointing");
        sessions = [{id:"s1",project:"p1",title:"셸",state:"running",source:"ccc",refs:{runtime:"shell"}}];
        for (const fn of storeSubs) fn();
        await settle(20);
        expect(screen.className).not.toContain("pointing");
        expect(mark.hidden).toBe(true);

        // Late spot event for earlier inspect must NOT re-show mark!
        reads[1]?.resolve({items:[{number:2,event:{type:"spot",id:inspectReq!.id,spot:{name:"button",text:"확인"}}}]});
        await settle(30);
        expect(mark.hidden).toBe(true);

        // Subsequent pointerdown on screen must forward liveInput press (not intercepted by picks)!
        const pressesBefore = calls2.filter(c => c.action === "liveInput").flatMap(c => (c.params.requests as {type: string}[]) ?? []).filter(r => r.type === "press").length;
        screen.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:2,pointerType:"mouse",clientX:200,clientY:150}));
        await settle(30);
        const pressesAfter = calls2.filter(c => c.action === "liveInput").flatMap(c => (c.params.requests as {type: string}[]) ?? []).filter(r => r.type === "press").length;
        expect(pressesAfter).toBeGreaterThan(pressesBefore);
        expect(mark.hidden).toBe(true);
        panel2.dispose();
    });

    it("Env #1 & #2: choiceRow ignores deleted options in deferred popovers, and allowSocket keeps confirmed state when refresh fails",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        let listData = {
            environments:[{id:"local",label:"이 컴퓨터",isolated:false,available:true},{id:"docker",label:"Docker 컨테이너",isolated:true,available:true}],
            profiles:["default","work"],
            standard:{environment:"docker",profile:"default"},
            project:{environment:"docker",profile:"default"},
            effective:{environment:"docker",profile:"default"},
            engine:{ready:true,state:"ready"},
        };
        let stateFails = false;
        let stateSocket = false;
        const {app,calls,emit} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
            if (action === "environmentList") return structuredClone(listData);
            if (action === "environmentState") {
                if (stateFails) return Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
                return {profile:"default",container:{state:"running",id:"ct1",kept:false},sessions:[],operation:null,newSocket:stateSocket,socketAlways:false,folders:[],notes:[]};
            }
            if (action === "environmentLeft") return {containers:[]};
            if (action === "environmentSocket") return {allowed:true};
            if (action === "environmentChoose") return {};
            return {};
        });
        const {mount} = await import("../../web/environments/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await settle(80);

        // Env #1: Open standard-environment & own-profile popovers -> remove options -> click stale options -> ZERO environmentChoose calls!
        const stdEnv = root.querySelector('[data-key="standard-environment"]')!;
        const ownProf = root.querySelector('[data-key="own-profile"]')!;
        click(stdEnv);
        click(ownProf);
        listData = {
            ...listData,
            environments:[{id:"docker",label:"Docker 컨테이너",isolated:true,available:true}],
            profiles:["default"],
        };
        emit("environment.chosen",{});
        await settle(260);
        const envPop = (stdEnv as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        const profPop = (ownProf as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        click(envPop.all.find(e => e.tag === "button" && e.textContent.includes("이 컴퓨터"))!);
        click(profPop.all.find(e => e.tag === "button" && e.textContent.includes("work"))!);
        await settle(50);
        expect(calls.filter(c => c.action === "environmentChoose").length).toBe(0);

        // Env #2 (ON path): allowSocket(true) succeeds while follow-up environmentState fails -> switch MUST stay checked (true)!
        stateFails = true;
        const sw = root.all.find(e => e.tag === "input" && e.getAttribute("role") === "switch") as unknown as HTMLInputElement & StandInElement;
        sw.checked = true;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(40);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(100);
        expect(sw.checked).toBe(true);
        expect(root.querySelector(".ui-notice")).toBeTruthy();

        // Env #2 (OFF path): allowSocket(false) succeeds while follow-up environmentState STILL fails -> switch MUST stay unchecked (false)!
        sw.checked = false;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(100);
        expect(sw.checked).toBe(false);
        panel.dispose();
    });

    it("Integ #1, #2 & #3: hidden MR failure toast retries cleanly, create save disables service switcher, and mid-save limit revert survives reload",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        const stateData = {
            revision:1,limit:3,kinds:[],
            connections:[{id:"c1",kind:"jira-cloud",name:"Jira1",baseUrl:"https://a.atlassian.net",email:"a@b.c",token:true,tracks:true,settings:{}}],
            watches:[{id:"w1",connection:"c1",query:"project = ONE",everySeconds:300,enabled:true,autoStart:false}],
            mapping:{solutionField:"fixVersions",cycleField:"sprint",runtime:"claude",profile:"default",environment:"docker",prompt:"",solutions:[]},
            records:[{id:"r1",connection:"c1",key:"BUG-1",title:"이슈 1",state:"started",at:10,plan:{project:"p1",repositories:[]},checkouts:[{checkout:"co1",repository:"repo1",branch:"feat",base:"main"}]}],
        };
        let mrDef: ReturnType<typeof deferred<unknown>> | undefined;
        let mrAnswer: unknown = {repositories:[{checkout:"co1",connection:"c1",repository:"repo1",source:"feat",target:"main",kind:"github",requests:[{id:"77",url:"https://github.com/a/b/pull/77",state:"open",source:"feat",target:"main"}]}]};
        let limitDef: ReturnType<typeof deferred<unknown>> | undefined;
        let connDef: ReturnType<typeof deferred<unknown>> | undefined;
        const {app,failed,calls} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
            if (action === "integrationState") return structuredClone(stateData);
            if (action === "integrationIssues") return {issues:[],complete:true};
            if (action === "integrationMergeRequests") return mrDef ? mrDef.promise : mrAnswer;
            if (action === "integrationLimitSave") return limitDef!.promise;
            if (action === "integrationConnectionSave") return connDef!.promise;
            if (action === "integrationTokenSet") return {};
            return {};
        });
        const {mount} = await import("../../web/integrations/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(80);

        // Integ #3: Type "5", click 적용 (held), revert input to "3" mid-flight, resolve save with server limit=5 -> input MUST stay "3"!
        const limitIn = root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number" && (e as unknown as {value: string}).value === "3") as unknown as HTMLInputElement & StandInElement;
        limitIn.value = "5";
        limitIn.dispatchEvent(new Event("input",{bubbles:true}));
        limitDef = deferred();
        click(root.querySelector('[data-key="apply-limit"]')!);
        await settle(20);
        limitIn.value = "3";
        limitIn.dispatchEvent(new Event("input",{bubbles:true}));
        stateData.limit = 5;
        limitDef.resolve({});
        await settle(60);
        expect(limitIn.value).toBe("3");
        expect(root.textContent).toContain("개발 중 0 / 5");

        // Integ #1: Open MR drawer, switch to 연결 tab, fail MR lookup -> global toast again() re-opens MR drawer and renders PR #77!
        mrDef = deferred();
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!);
        await settle(20);
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("연결"))!);
        await settle(20);
        const failsBefore = failed.mock.calls.length;
        mrDef.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(50);
        expect(failed.mock.calls.length).toBe(failsBefore + 1);
        const retryFn = failed.mock.calls.at(-1)?.[1]?.again as (() => Promise<void>) | undefined;
        expect(typeof retryFn).toBe("function");
        mrDef = undefined;
        await retryFn!();
        await settle(50);
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("이슈"))!);
        await settle(30);
        expect(root.textContent).toContain("#77");

        // Integ #2: On 연결 tab, click 연결 추가, start save (held) -> service combobox MUST be disabled and ignore changes -> failure re-enables!
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("연결"))!);
        await settle(20);
        click(root.querySelector('[data-key="add-connection"]')!);
        await settle(20);
        const svcBtn = root.querySelector('[data-key="service"]') as unknown as HTMLButtonElement & StandInElement;
        expect(svcBtn.disabled).toBe(false);
        connDef = deferred();
        const saveBtn = root.all.find(e => e.tag === "button" && e.dataset.key?.startsWith("save-connection:"))!;
        click(saveBtn);
        await settle(20);
        expect(svcBtn.disabled).toBe(true);
        connDef.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(50);
        expect(svcBtn.disabled).toBe(false);

        // Retry save and resolve -> created d.id keeps service disabled!
        connDef = deferred();
        click(saveBtn);
        await settle(20);
        expect(svcBtn.disabled).toBe(true);
        connDef.resolve({id:"c-new",kind:"jira-cloud",name:"Jira",baseUrl:"https://x.atlassian.net",token:false,tracks:true});
        await settle(50);
        // After clean save, form closes (edit(undefined)); verify integrationConnectionSave was called with kind="jira-cloud"!
        const lastSave = calls.filter(c => c.action === "integrationConnectionSave").at(-1);
        expect(lastSave?.params.kind).toBe("jira-cloud");
        panel.dispose();
    });

    it("Boards #1: focused setup action button has stable data-key and does not freeze mountIssues redraw on recovery",async () => {
        const {body} = setupDom();
        let connState = {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:false,tracks:true}],watches:[]};
        const {app,emit} = makeApp(action => {
            if (action === "integrationState") return connState;
            if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"A-1",title:"복구 이슈",status:"Open",url:"https://x/A-1"}]};
            if (action === "boardProgress") return {progress:{}};
            return {};
        });
        const {mountIssues} = await import("../../web/boards/list.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const content = mountIssues(root as unknown as HTMLElement,app,
            {id:"w1",type:"ccc.issues",rect:[0,0,6,4],automationId:"a1",settings:{connection:"c1",query:"project = P"}},
            {automations:[{id:"a1",title:"자동",enabled:true}],projects:[{id:"p1",name:"가게"}],widgets:[],panels:[]} as Catalog,"h1");
        content.setVisible(true);
        await settle(60);

        const setupBtn = root.querySelector('[data-key="setup-integrations"]')!;
        expect(setupBtn).toBeTruthy();
        setupBtn.focus();
        expect(document.activeElement).toBe(setupBtn);

        // Connection gains token while setup button is focused -> mountIssues MUST redraw immediately (not frozen)!
        connState = {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}],watches:[]};
        emit("integration.changed",{});
        await settle(260);
        expect(root.textContent).toContain("복구 이슈");
        expect(document.activeElement).toBe(root.querySelector(".dash-content"));
        content.dispose();
    });

    it("Asst #1, #2 & #3: search enforces 200-char UTF-16 safe cap, retry older unsure keeps scrollTop, and markdown bare-URL excludes delimiters while keeping IPv6",async () => {
        const {body} = setupDom();

        // Asst #3: markdown() bare-URL matrix
        const {markdown} = await import("../../web/assistant/markdown.js");
        const linksOf = (src: string) => {
            const box = inPage(document.createElement("div"));
            for (const n of markdown(src)) box.append(n as unknown as StandInElement);
            return box.all.filter(e => e.tag === "a").map(a => (a as unknown as {href?: string}).href ?? a.getAttribute("href"));
        };
        expect(linksOf("[참고: https://example.com/docs]")).toEqual(["https://example.com/docs"]);
        expect(linksOf("{https://example.com/a} https://example.com/b|다음 https://example.com/c^2 https://example.com/d\\x")).toEqual([
            "https://example.com/a","https://example.com/b","https://example.com/c","https://example.com/d",
        ]);
        expect(linksOf("서버 http://[::1]:8080/health 그리고 [참고: http://[2001:db8::1]/p]")).toEqual([
            "http://[::1]:8080/health","http://[2001:db8::1]/p",
        ]);
        expect(linksOf("[참고: https://api.example.com/items?filter[status]=open&a[]=1]")).toEqual([
            "https://api.example.com/items?filter[status]=open&a[]=1",
        ]);
        expect(linksOf("(https://en.wikipedia.org/wiki/Foo_(bar)) https://example.com에서")).toEqual([
            "https://en.wikipedia.org/wiki/Foo_(bar)","https://example.com",
        ]);

        // Asst #1 & #2: mountAssistant
        const uOlder = {id:"e-u0",kind:"user",at:1,text:"옛 메시지",reach:"unsure"};
        const newer = {id:"e-new",kind:"answer",at:2,text:"최신 답"};
        const {app,calls,failed} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,seen:"e-new",missed:{done:0,attention:0,questions:0,answers:0},entries:[uOlder,newer],more:false,work:{},rules:{}};
            if (action === "assistantSearch") return {entries:[newer],more:false,work:{},rules:{}};
            if (action === "assistantSay") return new Promise(() => undefined);
            return {};
        });
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app);
        panel.setVisible(true);
        await settle(80);

        // Asst #2: Scrolled-up retry of older unsure entry MUST keep log.scrollTop === 100!
        const log = root.querySelector(".talk-log") as unknown as {scrollHeight: number; clientHeight: number; scrollTop: number};
        log.scrollHeight = 2000;
        log.clientHeight = 400;
        log.scrollTop = 100;
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "다시 보내기")!);
        await settle(40);
        expect(log.scrollTop).toBe(100);

        // Asst #1: Search input has maxLength 200 and programmatic >200-char string with emoji boundary clips cleanly!
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!);
        const sInput = root.querySelector(".talk-search")!.querySelector("input") as unknown as HTMLInputElement & StandInElement;
        expect(sInput.maxLength).toBe(200);
        sInput.value = "a".repeat(199) + "😀" + "b".repeat(40);
        sInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(300);
        const searchCall = calls.find(c => c.action === "assistantSearch");
        expect(searchCall).toBeTruthy();
        const sentWords = String(searchCall!.params.words);
        expect(sentWords.length).toBeLessThanOrEqual(200);
        expect(sentWords).toBe("a".repeat(199));
        expect(failed).not.toHaveBeenCalled();
        panel.dispose();
    });

    it("Dash #1 & #2: arrangement entries() preserves offline/unconfirmed dock saves, and review() ignores stale check failures after leave()",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");

        // Dash #1: Offline (waiting=true) AND unconfirmed (pendingSent.length>0) preserved across returning plugin entries()!
        const {connectArrangement} = await import("../../web/dashboard/arrangement.js");
        const doc0 = {schemaVersion:1 as const,id:"l1",root:{split:"row" as const,children:[{tabs:["files"]},{tabs:["plugin:p"]}],sizes:[50,50]}};
        const doc1Root = {tabs:["files","git"]};
        let saveMode: "offline" | "unconfirmed" | "ok" = "offline";
        let titles = new Map([["files","파일"],["git","Git"]]);
        let currentDockRoot: unknown = doc0.root;
        const applied: unknown[] = [];
        let savedServerDoc: unknown = doc0;
        let savedRev = 1;
        const {app:aApp,emit:aEmit} = makeApp((action,params) => {
            if (action === "dashboardList") return {items:[{id:"l1",revision:savedRev,builtin:false,doc:savedServerDoc}],selected:"l1",standard:doc0};
            if (action === "dashboardSave") {
                if (saveMode === "offline") return Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
                if (saveMode === "unconfirmed") {
                    savedServerDoc = params.doc;
                    savedRev++;
                    return Promise.reject(new RequestError("unconfirmed","확인 안 됨",undefined,{kind:"unsure"}));
                }
                savedServerDoc = params.doc;
                savedRev++;
                return {item:{id:"l1",revision:savedRev,builtin:false,doc:params.doc}};
            }
            return {};
        });
        const arr = connectArrangement(aApp,{
            titles:() => titles,
            state:() => currentDockRoot as never,
            apply:(r: unknown) => { currentDockRoot = r; applied.push(r); },
        });
        await arr.load();
        // Offline case: user drags dock -> offline save fails (waiting=true) -> plugin returns -> entries() MUST NOT revert dock!
        currentDockRoot = doc1Root;
        arr.changed();
        await settle(700);
        const appliedBeforeOffline = applied.length;
        titles = new Map([["files","파일"],["git","Git"],["plugin:p","플러그인"]]);
        arr.entries();
        expect(applied.length).toBe(appliedBeforeOffline);
        expect(currentDockRoot).toEqual(doc1Root);

        // Reconnect triggers save + flushes missed -> saves dragged layout with returning plugin restored!
        saveMode = "ok";
        aEmit("dashboard.changed",{},true);
        await settle(100);
        expect(JSON.stringify(savedServerDoc)).toContain("git");
        expect(JSON.stringify(savedServerDoc)).toContain("plugin:p");

        // Unconfirmed case: plugin goes absent again -> user edits -> save rejects unconfirmed (pendingSent=1) -> plugin returns -> entries() MUST NOT revert dock!
        titles = new Map([["files","파일"],["git","Git"]]);
        arr.entries();
        const doc2Root = {tabs:["git"]};
        currentDockRoot = doc2Root;
        saveMode = "unconfirmed";
        arr.changed();
        await settle(700);
        const appliedBeforeUnc = applied.length;
        titles = new Map([["files","파일"],["git","Git"],["plugin:p","플러그인"]]);
        arr.entries();
        expect(applied.length).toBe(appliedBeforeUnc);
        expect(currentDockRoot).toEqual(doc2Root);
        arr.dispose();

        // Dash #2: dashboard panel review() suppresses stale dashboardCheck rejection after leave() and guards toast again()!
        let checkDef = deferred<{problems: unknown[]}>();
        const dDoc1 = {schemaVersion:1,id:"d1",title:"대시1",columns:12,widgets:[]};
        const dDoc2 = {schemaVersion:1,id:"d2",title:"대시2",columns:12,widgets:[]};
        const {app:dApp,failed:dFailed,calls:dCalls} = makeApp(action => {
            if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:dDoc1},{id:"d2",revision:1,builtin:false,doc:dDoc2}],selected:"d1",standard:dDoc1};
            if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
            if (action === "dashboardCheck") return checkDef.promise;
            return {};
        });
        const {mount} = await import("../../web/dashboard/panel.js");
        const dRoot = inPage(document.createElement("div"));
        body.append(dRoot);
        const dPanel = mount(dRoot as unknown as HTMLElement,dApp,{});
        dPanel.setVisible(true);
        await settle(60);

        const editTitle = (val: string) => {
            const inp = dRoot.all.find(e => e.tag === "input") as unknown as HTMLInputElement & StandInElement;
            inp.value = val;
            inp.dispatchEvent(new Event("input",{bubbles:true}));
        };
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집")!);
        await settle(40);
        editTitle("대시1 수정");
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "변경 검토")!);
        await settle(20);
        // Leave edit mode while dashboardCheck is still in flight -> reject -> MUST NOT call app.failed!
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집 끝내기")!);
        await settle(40);
        checkDef.reject(new RequestError("offline","늦은 실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(dFailed).not.toHaveBeenCalled();

        // Fail while still on d1 -> toast again captured -> leave d1 -> edit again (new draft) -> stale toast again() MUST NOT fire dashboardCheck!
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집")!);
        await settle(40);
        editTitle("대시1 재수정");
        checkDef = deferred();
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "변경 검토")!);
        await settle(20);
        checkDef.reject(new RequestError("offline","실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(dFailed).toHaveBeenCalledTimes(1);
        const staleAgain = dFailed.mock.calls[0][1]?.again as (() => unknown) | undefined;
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집 끝내기")!);
        await settle(40);
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집")!);
        await settle(40);
        editTitle("새 초안");
        const checksBefore = dCalls.filter(c => c.action === "dashboardCheck").length;
        await staleAgain?.();
        await settle(30);
        expect(dCalls.filter(c => c.action === "dashboardCheck").length).toBe(checksBefore);
        dPanel.dispose();
    });
});
