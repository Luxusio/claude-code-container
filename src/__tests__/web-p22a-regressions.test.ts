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
            if (sel === "details") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.tag === "details") return cur;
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
            if (sel === ".plugin-projects,.plugin-files,.plugin-output") {
                return el.all.filter(c => {
                    const cls = c.className.split(" ");
                    return cls.includes("plugin-projects") || cls.includes("plugin-files") || cls.includes("plugin-output");
                });
            }
            if (sel === "input,select,button,summary") return el.all.filter(c => ["input","select","button","summary"].includes(c.tag));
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
        open:vi.fn(),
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

describe("Pass 22 Wave A regressions (live, git, environments, integrations, plugins)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("Live #1, #2 & #3: 1->2 screen transition keeps focus off BODY, offOnline refreshes offline liveList, and .live-ended has role=status",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        let onOnline: ((s: {online: boolean}) => void) | undefined;
        setPage({
            app:{} as App,
            store:{sessions:() => [{id:"s1",project:"p1",title:"s",state:"running",source:"ccc",refs:{runtime:"claude"}}],on:() => () => undefined} as never,
            connection:{onChange(fn: (s: {online: boolean}) => void) { onOnline = fn; return () => undefined; }} as never,
        } as never);

        let listOffline = true;
        let screens = [{id:"1",kind:"web",title:"첫째 앱",address:"http://a"}];
        const readDef = deferred<{items: unknown[]}>();
        let readCalls = 0;
        const {app,calls,emit} = makeApp(action => {
            if (action === "liveList") {
                if (listOffline) return Promise.reject(new RequestError("offline","오프라인",undefined,{kind:"outside"}));
                return {screens};
            }
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") {
                readCalls++;
                if (readCalls === 1) return {items:[{number:1,event:{type:"ready",kind:"web",width:800,height:600,resize:true,inspect:true}}]};
                return readDef.promise;
            }
            return {};
        });

        const {mount} = await import("../../web/live/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await settle(50);

        // Live #2: offline initial liveList recovers immediately on online event without waiting 15s!
        const beforeReconnect = calls.filter(c => c.action === "liveList").length;
        listOffline = false;
        onOnline?.({online:true});
        await settle(60);
        expect(calls.filter(c => c.action === "liveList").length).toBeGreaterThan(beforeReconnect);

        // Live #1: focus .live-name (only) when 1 screen is active -> 2nd screen arrives -> focus moves to .live-bar .ui-select (NOT body)!
        const only = root.querySelector(".live-name")!;
        const screensSel = root.querySelector(".ui-select")!;
        (only as unknown as {tabIndex: number}).tabIndex = -1;
        only.focus();
        expect(document.activeElement).toBe(only);
        screens = [
            {id:"1",kind:"web",title:"첫째 앱",address:"http://a"},
            {id:"2",kind:"web",title:"둘째 앱",address:"http://b"},
        ];
        emit("session.changed",{project:"p1",session:"s1"});
        await settle(260);
        expect(only.hidden).toBe(true);
        expect(document.activeElement).toBe(screensSel);

        // Live #3: .live-ended has role="status" and shows reason on ended event!
        const endedEl = root.querySelector(".live-ended")!;
        expect(endedEl.getAttribute("role")).toBe("status");
        readDef.resolve({items:[{number:2,event:{type:"ended",reason:"closed"}}]});
        await settle(60);
        expect(endedEl.hidden).toBe(false);
        expect(endedEl.textContent).toContain("연결이 끊겼습니다");

        // Hidden panel must NOT fire liveList on online event when offline!
        panel.setVisible(false);
        listOffline = true;
        const hiddenCount = calls.filter(c => c.action === "liveList").length;
        onOnline?.({online:true});
        await settle(40);
        expect(calls.filter(c => c.action === "liveList").length).toBe(hiddenCount);
        panel.dispose();
    });

    it("Git #1: confirm retry for conflict A after switching to dirty conflict B does not giveBack B's edits as A's",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({
            app:{} as App,
            store:{options:() => ({git:{full:true}}),on:() => () => undefined} as never,
        } as never);

        const firstRun = deferred<unknown>();
        let runIdx = 0;
        const conflictA = {id:"ca",path:"a.txt",layer:"conflict",code:"UU",seen:"sa"};
        const conflictB = {id:"cb",path:"b.txt",layer:"conflict",code:"UU",seen:"sb"};
        const {app,confirm} = makeApp((action,params) => {
            if (action === "gitRepositories") return {repositories:[{checkout:"co1",name:"one",path:"/p",common:"co1",sessions:0}]};
            if (action === "pluginContributed") return {contributions:{}};
            if (action === "gitPointList") return {points:[]};
            if (action === "gitStatus") {
                return {
                    repository:"co1",common:"co1",root:"/p",head:"1".repeat(40),index:"i",branch:"main",detached:false,ahead:0,behind:0,refs:"r1",stamp:"s1",
                    state:"merge",conflicts:2,truncated:false,changes:[conflictA,conflictB],
                };
            }
            if (action === "gitConflict") {
                const isA = params.id === "ca";
                return {
                    id:isA ? "ca" : "cb",path:isA ? "a.txt" : "b.txt",seen:isA ? "sa" : "sb",kind:"both-modified",
                    ours:{label:"현재",exists:true,text:"ours"},theirs:{label:"들어오는",exists:true,text:"theirs"},base:{label:"기준",exists:true,text:"base"},
                    result:{label:"결과",exists:true,text:isA ? "A 초기" : "B 초기",editable:true,crlf:false},
                };
            }
            if (action === "gitRun") {
                runIdx++;
                if (runIdx === 1) return firstRun.promise;
                return {state:"done"};
            }
            if (action === "gitGraph") return {graph:"g1",total:0,capped:false,from:0,rows:[]};
            if (action === "gitReferences") return {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
            return {};
        });

        const {mount} = await import("../../web/git/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",checkout:"co1"});
        panel.setVisible(true);
        await settle(80);

        // Open conflict A
        const rowA = root.all.find(el => el.getAttribute("role") === "option" && el.textContent.includes("a.txt"))!;
        expect(rowA).toBeTruthy();
        click(rowA);
        await settle(60);

        // Click "이쪽 전체 사용" on conflict A (in flight)
        const oursBtn = root.all.find(el => el.tag === "button" && el.textContent.trim() === "이쪽 전체 사용")!;
        expect(oursBtn).toBeTruthy();
        click(oursBtn);
        await settle(40);
        expect(runIdx).toBe(1);

        // Switch to conflict B while A's gitRun is in flight, and type edits into B's result textarea!
        const rowB = root.all.find(el => el.getAttribute("role") === "option" && el.textContent.includes("b.txt"))!;
        click(rowB);
        await settle(60);
        const editorB = root.all.find(el => el.tag === "textarea" && (el as unknown as {value: string}).value === "B 초기")!;
        expect(editorB).toBeTruthy();
        (editorB as unknown as {value: string}).value = "B에서 직접 고친 내용";
        editorB.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(20);

        // Reject A's gitRun with confirm error -> confirm dialog returns true -> retry succeeds!
        firstRun.reject(new RequestError("confirm","충돌 표시",undefined,{kind:"state"}));
        await settle(80);
        expect(confirm).toHaveBeenCalled();
        expect(runIdx).toBe(2);

        // B's edits must NOT be shown in .git-returned as discarded edits of a.txt!
        const returned = root.querySelector(".git-returned");
        expect(returned?.textContent ?? "").not.toContain("B에서 직접 고친 내용");
        expect((editorB as unknown as {value: string}).value).toBe("B에서 직접 고친 내용");
        panel.dispose();
    });

    it("Git #2: simple-mode remark relocation skips dual-layer files while still relocating single-layer files",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({
            app:{} as App,
            store:{options:() => ({git:{full:false}}),on:() => () => undefined} as never,
        } as never);

        let singleLine = 3;
        const stagedDual = {id:"d-s",path:"dual.ts",layer:"staged",code:"M"};
        const unstagedDual = {id:"d-u",path:"dual.ts",layer:"unstaged",code:"M"};
        const singleFile = {id:"s-u",path:"single.ts",layer:"unstaged",code:"M"};
        const {app} = makeApp((action,params) => {
            if (action === "gitRepositories") return {repositories:[{checkout:"co1",name:"one",path:"/p",common:"co1",sessions:0}]};
            if (action === "pluginContributed") return {contributions:{}};
            if (action === "gitPointList") return {points:[]};
            if (action === "gitStatus") {
                return {
                    repository:"co1",common:"co1",root:"/p",head:"1".repeat(40),index:"i",branch:"main",detached:false,ahead:0,behind:0,refs:"r1",stamp:"s1",
                    state:"clean",conflicts:0,truncated:false,changes:[stagedDual,unstagedDual,singleFile],
                };
            }
            if (action === "gitDiff") {
                if (params.id === "d-s") {
                    return {binary:false,truncated:false,patch:"",partial:false,lines:["@@ -1,0 +2,1 @@","+return x;"]};
                }
                if (params.id === "d-u") {
                    return {binary:false,truncated:false,patch:"",partial:false,lines:["@@ -19,0 +20,1 @@","+return x;"]};
                }
                return {binary:false,truncated:false,patch:"",partial:false,lines:[`@@ -${singleLine},0 +${singleLine},1 @@`,"+const moved = 1;"]};
            }
            if (action === "gitGraph") return {graph:"g1",total:0,capped:false,from:0,rows:[]};
            if (action === "gitReferences") return {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
            return {};
        });

        const {mount} = await import("../../web/git/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",checkout:"co1"});
        panel.setVisible(true);
        await settle(80);

        // Open dual.ts staged row and add a remark on line 2!
        const dualRows = root.all.filter(el => el.getAttribute("role") === "option" && el.textContent.includes("dual.ts"));
        expect(dualRows.length).toBe(2);
        click(dualRows[0]);
        await settle(50);
        const addRemark = (words: string) => {
            const gutter = root.all.find(el => el.className.split(" ").includes("talk"))!;
            expect(gutter).toBeTruthy();
            click(gutter);
            const remarkTa = body.all.find(el => el.tag === "textarea" && ((el as unknown as {ariaLabel?: string}).ariaLabel === "의견" || el.getAttribute("aria-label") === "의견"))!;
            expect(remarkTa).toBeTruthy();
            (remarkTa as unknown as {value: string}).value = words;
            remarkTa.dispatchEvent(new Event("input",{bubbles:true}));
            const addBtn = body.all.find(el => el.tag === "button" && el.textContent.trim() === "의견 추가")!;
            click(addBtn);
        };
        addRemark("듀얼 메모");
        await settle(40);
        expect(root.querySelector(".git-remarks")?.textContent).toContain("dual.ts 2행");

        // Switch to dual.ts unstaged row (same code at line 20) -> remark MUST stay at line 2!
        click(dualRows[1]);
        await settle(50);
        expect(root.querySelector(".git-remarks")?.textContent).toContain("dual.ts 2행");
        expect(root.querySelector(".git-remarks")?.textContent).not.toContain("dual.ts 20행");

        // Single-layer file still relocates from line 3 -> line 9!
        const singleRow = root.all.find(el => el.getAttribute("role") === "option" && el.textContent.includes("single.ts"))!;
        click(singleRow);
        await settle(50);
        addRemark("단일 메모");
        await settle(40);
        expect(root.querySelector(".git-remarks")?.textContent).toContain("single.ts 3행");

        singleLine = 9;
        click(dualRows[0]);
        await settle(40);
        click(singleRow);
        await settle(50);
        expect(root.querySelector(".git-remarks")?.textContent).toContain("single.ts 9행");
        panel.dispose();
    });

    it("Env #1, #2, #3 & #4: stop rejects stopped container, leftDue survives move(), folderBusy shares across profiles, choiceRow error keeps unrelated DOM",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        let reviewRes = {container:{state:"stopped",id:"ct-stopped"},sessions:[]};
        let leftContainers: unknown[] = [];
        let folderCloseDef = deferred<unknown>();
        let failChoose = false;
        const {app,calls,emit,say} = makeApp(action => {
            if (action === "projectList") return {projects:[
                {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},
                {id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]},
            ]};
            if (action === "environmentList") {
                return {
                    environments:[{id:"local",title:"로컬"},{id:"docker",title:"Docker"}],
                    profiles:["default","work"],
                    standard:{environment:"docker",profile:"default"},
                    project:{environment:"docker",profile:"default"},
                    effective:{environment:"docker",profile:"default"},
                };
            }
            if (action === "environmentState") {
                return {
                    container:{state:"running",id:"ct-run",kept:false,socket:false},
                    sessions:[],newSocket:false,socketAlways:false,
                    folders:[{path:"/tmp/shared",readonly:false,leaving:false}],
                };
            }
            if (action === "environmentLeft") return {containers:leftContainers};
            if (action === "environmentReview") return reviewRes;
            if (action === "environmentStop") return Promise.reject(new RequestError("changed","바뀜",undefined,{kind:"state"}));
            if (action === "environmentFolderClose") return folderCloseDef.promise;
            if (action === "environmentChoose") {
                if (failChoose) return Promise.reject(new RequestError("busy","실패",undefined,{kind:"outside"}));
                return {};
            }
            return {};
        });

        const {mount} = await import("../../web/environments/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await settle(80);

        // Env #1 (part A): Clicking "중지" when environmentReview returns stopped container must NOT open dialog and refreshes state!
        const statesBefore = calls.filter(c => c.action === "environmentState").length;
        click(root.querySelector('[data-key="stop"]')!);
        await settle(60);
        expect(body.querySelectorAll("dialog:modal").length).toBe(0);
        expect(calls.filter(c => c.action === "environmentState").length).toBeGreaterThan(statesBefore);

        // Env #1 (part B): Open stop dialog for running ct-1, fail with changed while review returns stopped ct-2 -> shown stays ct-1 (never submits ct-2)!
        reviewRes = {container:{state:"running",id:"ct-1"},sessions:[]};
        click(root.querySelector('[data-key="stop"]')!);
        await settle(60);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        expect(dlg).toBeTruthy();
        reviewRes = {container:{state:"stopped",id:"ct-2"},sessions:[]};
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        expect(calls.filter(c => c.action === "environmentStop").at(-1)?.params.container).toBe("ct-1");
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        expect(calls.filter(c => c.action === "environmentStop").at(-1)?.params.container).toBe("ct-1");
        // Close dialog
        const cancelBtn = dlg.all.find(el => el.tag === "button" && el.textContent.trim() === "취소")!;
        click(cancelBtn);
        await settle(40);

        // Env #4: choiceRow.save() failure must NOT recreate unrelated DOM (open <details> in notes stays open)!
        const notesDetails = root.all.find(el => el.tag === "details")!;
        (notesDetails as unknown as {open: boolean}).open = true;
        const notesEl = root.querySelector(".env-body")!;
        failChoose = true;
        const envSel = root.querySelector('[data-key="standard-environment"]')!;
        click(envSel);
        const localOpt = (envSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("이 컴퓨터"))!;
        click(localOpt);
        await settle(60);
        expect((notesDetails as unknown as {open: boolean}).open).toBe(true);
        expect(notesEl.isConnected).toBe(true);

        // Env #3: folderBusy & completion guards share across profiles on same (project, checkout)!
        const getFolderBtn = () => root.all.find(e => e.tag === "button" && e.dataset.key?.startsWith("folder-") && e.textContent.trim() === "거두기")!;
        click(getFolderBtn());
        await settle(40);
        expect(getFolderBtn().getAttribute("aria-busy")).toBe("true");
        // Switch profile to "work"
        const profSel = root.querySelector('[data-key="profile"]')!;
        click(profSel);
        const workOpt = (profSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("work"))!;
        click(workOpt);
        await settle(60);
        const folderBtnWork = root.all.find(e => e.tag === "button" && e.dataset.key?.startsWith("folder-") && e.textContent.trim() === "거두기")!;
        expect(folderBtnWork.getAttribute("aria-busy")).toBe("true");
        click(folderBtnWork);
        await settle(30);
        expect(calls.filter(c => c.action === "environmentFolderClose").length).toBe(1);
        const statesBeforeClose = calls.filter(c => c.action === "environmentState").length;
        const sayBefore = say.mock.calls.length;
        folderCloseDef.resolve({});
        await settle(60);
        expect(calls.filter(c => c.action === "environmentState").length).toBeGreaterThan(statesBeforeClose);
        expect(say.mock.calls.length).toBe(sayBefore);

        // Env #2: leftDue survives move() during held pointerdown and flushes on pointerup!
        const view = root.querySelector(".environments")!;
        view.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true}),{button:0,pointerId:1}));
        leftContainers = [{name:"left-p22",path:"/gone/p22",profile:"default",container:{state:"running",id:"lc-1",kept:false},sessions:[],operation:null}];
        emit("environment.changed",{});
        await settle(260);
        expect(root.textContent).not.toContain("/gone/p22");
        panel.setScope?.({project:"p2"});
        await settle(50);
        window.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerId:1}));
        await settle(60);
        expect(root.textContent).toContain("/gone/p22");

        panel.dispose();
    });

    it("Integ #1-#6: MR loading text, hidden-tab toast fallback, undo during mapping save, dirty mapping updates, removeToken saved sync, and problems/merges pruning",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");

        let projects = [{id:"p1",name:"가게",checkouts:[{id:"co1",path:"/p1"}]}];
        let stateData = {
            revision:1,limit:3,
            kinds:[{kind:"kit/sec",title:"SecretPlugin",settings:[{key:"apiKey",title:"API 키",type:"secret"}]}],
            connections:[
                {id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://j.example",email:"a@b.c",token:true,tracks:true},
                {id:"c2",kind:"kit/sec",name:"플러그인",baseUrl:"",token:true,tracks:false,saved:["apiKey"]},
            ],
            watches:[{id:"w1",connection:"c1",query:"project = P",everySeconds:300,enabled:true,autoStart:false}],
            mapping:{solutionField:"fixVersions",cycleField:"sprint",runtime:"claude",profile:"default",environment:"docker",prompt:"",solutions:[{id:"s1",name:"솔",match:["v1"],project:"p1",repositories:[]}]},
            records:[
                {id:"r1",connection:"c1",key:"BUG-1",title:"이슈 1",state:"started",at:10,plan:{project:"p1",repositories:[]},checkouts:[{checkout:"co1",repository:"repo1",branch:"feat",base:"main"}]},
            ],
        };
        let mrDef = deferred<{repositories: unknown[]}>();
        let issuesHandler: () => Promise<unknown> = async () => ({issues:[{key:"BUG-1",title:"이슈 1",status:"open",fields:{},decision:{state:"ready",explanation:[]}},{key:"BUG-2",title:"이슈 2",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        let mapSaveDef = deferred<{revision: number}>();
        let startDef = deferred<unknown>();
        let startHandler: (params: Record<string,unknown>) => Promise<unknown> = () => startDef.promise;
        let tokenSetDef: ReturnType<typeof deferred<unknown>> | undefined;

        const {app,failed,emit} = makeApp((action,params) => {
            if (action === "projectList") return {projects};
            if (action === "integrationState") return structuredClone(stateData);
            if (action === "integrationIssues") return issuesHandler();
            if (action === "integrationMergeRequests") return mrDef.promise;
            if (action === "integrationMappingSave") return mapSaveDef.promise;
            if (action === "integrationIssueStart") return startHandler(params);
            if (action === "integrationTokenSet") return tokenSetDef ? tokenSetDef.promise : {};
            if (action === "integrationConnectionSave") return {id:"c2",baseUrl:"",place:""};
            if (action === "repositoryList") return {repositories:[]};
            return {};
        });

        const {mount} = await import("../../web/integrations/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(80);

        // Integ #1: clicking "병합 요청" keeps "확인하는 중" visible while in flight!
        const mrBtn = root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!;
        expect(mrBtn).toBeTruthy();
        click(mrBtn);
        await settle(20);
        expect(root.textContent).toContain("확인하는 중");

        // Integ #2: switching tab while MR request is in flight causes rejection to call app.failed (NOT hide inline) & cleans up merges!
        const connTab = root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("연결"))!;
        click(connTab);
        await settle(20);
        mrDef.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(40);
        expect(failed).toHaveBeenCalled();

        // Integ #5: open 수정 on plugin connection c2 -> click 비밀값 삭제 -> placeholder clears from "바꿀 때만 입력" to ""!
        const editC2 = root.querySelector('[data-key="edit:c2"]')!;
        click(editC2);
        await settle(30);
        const secretInput = () => root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "password") as unknown as HTMLInputElement;
        expect(secretInput().placeholder).toBe("바꿀 때만 입력");
        const clearBtn = root.querySelector('[data-key="clear:c2"]')!;
        clearBtn.focus();
        root.querySelector('[data-key="form"]')?.dispatchEvent(new Event("focusout",{bubbles:true}));
        stateData.connections[1].saved = [];
        click(clearBtn);
        await settle(60);
        expect(secretInput().placeholder).toBe("");
        // Also verify saving a new secret still closes form if integration.changed updates saved mid-save!
        secretInput().value = "new-secret";
        (secretInput() as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        tokenSetDef = deferred<unknown>();
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "저장")!);
        await settle(30);
        stateData.connections[1].saved = ["apiKey"];
        emit("integration.changed",{});
        await settle(40);
        tokenSetDef.resolve({});
        await settle(60);
        expect(root.querySelector('[data-key="add-connection"]')).toBeTruthy();

        // Integ #3 & #4: Mapping tab — undo while save is in flight + dirty update refreshes projects & watch-blocked!
        const mapTab = root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("솔루션 매핑"))!;
        click(mapTab);
        await settle(40);
        const solField = () => root.all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "fixVersions" || (e as unknown as {value: string}).value === "labels") as unknown as HTMLInputElement;
        solField().value = "labels";
        (solField() as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        expect(panel.dirty?.()).toBe(true);
        // Click "매핑 저장" (in flight), then click "되돌리기"!
        click(root.querySelector('[data-key="save-mapping"]')!);
        await settle(20);
        click(root.querySelector('[data-key="undo-mapping"]')!);
        await settle(20);
        expect(solField().value).toBe("fixVersions");
        stateData.revision = 2;
        stateData.mapping.solutionField = "labels";
        mapSaveDef.resolve({revision:2});
        await settle(80);
        expect(solField().value).toBe("labels");
        expect(panel.dirty?.()).toBe(false);

        // Integ #4: Edit solutionField (dirty) & blur -> add project p2 & remove watches -> dropdown gets p2 and preview-issues updates!
        const sf = solField();
        sf.value = "customField";
        (sf as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        (sf as unknown as {blur(): void}).blur();
        projects = [...projects,{id:"p2",name:"새 창고",checkouts:[]}];
        stateData.watches = [];
        emit("project.changed",{});
        await settle(60);
        expect(root.querySelector('[data-key="preview-issues"]')?.getAttribute("aria-disabled")).toBe("true");
        const projSel = root.all.find(e => e.className.split(" ").includes("ui-select") && e.textContent.includes("가게"))!;
        click(projSel);
        const projMenu = (projSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        expect(projMenu.textContent).toContain("새 창고");
        expect(root.all.some(e => e.tag === "input" && (e as unknown as {value: string}).value === "customField")).toBe(true);

        // Integ #6: Dismissing r1 from rest prunes merges; dismissed search result with checkouts keeps working 병합 요청 and prunes on search change; vanished unrecorded issues prune problems while busy preserves!
        const issuesTab = root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("이슈"))!;
        click(issuesTab);
        await settle(40);
        const searchBtn = () => root.all.find(e => e.tag === "button" && e.textContent.trim() === "조회")!;
        const findRow = (key: string) => root.all.find(e => e.className.split(" ").includes("ig-item") && e.textContent.includes(key));
        // Move r1 into `rest` (not in `found.issues`) by searching for BUG-3 only!
        issuesHandler = async () => ({issues:[{key:"BUG-3",title:"이슈 3",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        click(searchBtn());
        await settle(50);
        mrDef = deferred<{repositories: unknown[]}>();
        const mrBtn2 = findRow("BUG-1")!.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!;
        expect(mrBtn2).toBeTruthy();
        click(mrBtn2);
        await settle(20);
        // Dismiss r1 while in `rest` (not in `found.issues`) -> r1 leaves `rest` -> !lines.has("r1") -> merges.delete("r1") runs and late rejection is ignored!
        stateData.records = [{...stateData.records[0],state:"dismissed"}];
        emit("integration.changed",{});
        await settle(60);
        const failedBeforeDismiss = failed.mock.calls.length;
        mrDef.reject(new RequestError("offline","늦은 실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(failed.mock.calls.length).toBe(failedBeforeDismiss);

        // Search returning dismissed BUG-1 (with checkouts) + unrecorded BUG-2 + unrecorded BUG-4!
        issuesHandler = async () => ({issues:[
            {key:"BUG-1",title:"이슈 1",status:"open",fields:{},decision:{state:"ready",explanation:[]}},
            {key:"BUG-2",title:"이슈 2",status:"open",fields:{},decision:{state:"ready",explanation:[]}},
            {key:"BUG-4",title:"이슈 4",status:"open",fields:{},decision:{state:"ready",explanation:[]}},
        ],complete:true});
        click(searchBtn());
        await settle(50);

        // Dismissed BUG-1 still in found.issues with checkouts MUST still have a working "병합 요청" button!
        mrDef = deferred<{repositories: unknown[]}>();
        const bug1MrBtn = findRow("BUG-1")!.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!;
        expect(bug1MrBtn).toBeTruthy();
        click(bug1MrBtn);
        await settle(20);
        expect(findRow("BUG-1")!.textContent).toContain("확인하는 중");

        // Trigger inline error into problems for unrecorded BUG-2, and hold unrecorded BUG-4 busy via startDef!
        startDef = deferred<unknown>();
        startHandler = params => params.key === "BUG-2"
            ? Promise.reject(new RequestError("invalid","입력 오류 B2",undefined,{kind:"input"}))
            : startDef.promise;
        const bug2ProblemBefore = findRow("BUG-2")!.querySelector(".ig-problem")!;
        const bug4ProblemBefore = findRow("BUG-4")!.querySelector(".ig-problem")!;
        click(findRow("BUG-2")!.all.find(e => e.tag === "button" && e.textContent.trim() === "시작")!);
        await settle(40);
        expect(findRow("BUG-2")!.textContent).toContain("입력 오류 B2");
        click(findRow("BUG-4")!.all.find(e => e.tag === "button" && e.textContent.trim() === "시작")!);
        await settle(20);

        // Re-search with only BUG-3 -> BUG-1, BUG-2, BUG-4 vanish:
        // - BUG-1 merges pruned (late reject ignored)
        // - BUG-2 problems pruned (not busy)
        // - BUG-4 problems PRESERVED (still busy!)
        issuesHandler = async () => ({issues:[{key:"BUG-3",title:"이슈 3",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        click(searchBtn());
        await settle(50);
        const failedBeforeVanishMr = failed.mock.calls.length;
        mrDef.reject(new RequestError("offline","사라진 MR 실패",undefined,{kind:"outside"}));
        await settle(30);
        expect(failed.mock.calls.length).toBe(failedBeforeVanishMr);

        // Return BUG-2 and BUG-4 while BUG-4 is STILL busy -> BUG-2 lost stale error & got fresh problem node; BUG-4 kept exact same problem node!
        issuesHandler = async () => ({issues:[
            {key:"BUG-2",title:"이슈 2",status:"open",fields:{},decision:{state:"ready",explanation:[]}},
            {key:"BUG-4",title:"이슈 4",status:"open",fields:{},decision:{state:"ready",explanation:[]}},
        ],complete:true});
        click(searchBtn());
        await settle(50);
        expect(findRow("BUG-2")!.textContent).not.toContain("입력 오류 B2");
        expect(findRow("BUG-2")!.querySelector(".ig-problem")).not.toBe(bug2ProblemBefore);
        expect(findRow("BUG-4")!.querySelector(".ig-problem")).toBe(bug4ProblemBefore);

        // Settle BUG-4 (no longer busy), vanish it, then return it -> BUG-4 problem node is now pruned!
        startDef.reject(new RequestError("invalid","입력 오류 B4",undefined,{kind:"input"}));
        await settle(40);
        expect(findRow("BUG-4")!.textContent).toContain("입력 오류 B4");
        issuesHandler = async () => ({issues:[{key:"BUG-3",title:"이슈 3",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        click(searchBtn());
        await settle(50);
        issuesHandler = async () => ({issues:[{key:"BUG-4",title:"이슈 4",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        click(searchBtn());
        await settle(50);
        expect(findRow("BUG-4")!.textContent).not.toContain("입력 오류 B4");
        expect(findRow("BUG-4")!.querySelector(".ig-problem")).not.toBe(bug4ProblemBefore);

        // Integ #2 (hidden panel): hide panel while search is in flight -> rejection calls app.failed!
        const failBeforeHide = failed.mock.calls.length;
        const hiddenSearch = deferred<unknown>();
        issuesHandler = () => hiddenSearch.promise;
        expect(searchBtn()).toBeTruthy();
        click(searchBtn());
        panel.setVisible(false);
        hiddenSearch.reject(new RequestError("offline","숨김 실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(failed.mock.calls.length).toBeGreaterThan(failBeforeHide);

        panel.dispose();
    });

    it("Plugins #1, #2 & #3: wasTold failure does not send 취소했습니다., Refused skips defect creation, and trailing-dot localhost. is loopback",async () => {
        const {body,winTarget} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {markTold} = await import("../../web/app/errors.js");

        const posted: unknown[] = [];
        const fakeWin = {postMessage:(msg: unknown) => { posted.push(msg); }};
        let changeHandler: () => Promise<unknown> = async () => ({});
        const {app,confirm} = makeApp(action => {
            if (action === "pluginOpen") {
                return {revision:"v1",address:"http://plugin.local/v",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"};
            }
            if (action === "pluginList") return {plugins:[{id:"notes",state:"running",active:"v1",versions:[{id:"v1",version:"1.0.0"}]}]};
            if (action === "pluginChange") return changeHandler();
            return {};
        });
        // Real app.change marks error told when !visible; emulate exact markTold contract!
        let changeReject: unknown;
        app.change = async () => {
            const err = changeReject ?? await changeHandler();
            markTold(err);
            throw err;
        };

        const {mountPluginView} = await import("../../web/plugins/view.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"notes",view:"main",title:"메모"},{project:"p1"});
        panel.setVisible(true);
        await settle(60);

        const iframe = root.querySelector("iframe")!;
        Object.defineProperty(iframe,"contentWindow",{value:fakeWin,configurable:true});
        const sendRpc = (data: object) => winTarget.dispatchEvent(Object.assign(new Event("message"),{source:fakeWin,origin:"http://plugin.local",data:{jsonrpc:"2.0",...data}}));
        sendRpc({method:"ui/notifications/sandbox-proxy-ready"});
        await settle(20);

        // Plugins #2 & #3: Refused errors (unknown method & trailing-dot loopback) MUST NOT call crypto.getRandomValues (defectOf)!
        const randSpy = vi.spyOn(crypto,"getRandomValues");
        sendRpc({id:1,method:"unknown/method"});
        sendRpc({id:2,method:"ui/open-link",params:{url:"http://localhost.:3000/"}});
        sendRpc({id:3,method:"ui/open-link",params:{url:"http://api.localhost.:8080/x"}});
        await settle(40);
        expect(randSpy).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        const err2 = posted.find(m => (m as {id?: number}).id === 2) as {error?: {message?: string}};
        const err3 = posted.find(m => (m as {id?: number}).id === 3) as {error?: {message?: string}};
        expect(err2?.error?.message).toBe("작업 컴퓨터에서만 열립니다.");
        expect(err3?.error?.message).toBe("작업 컴퓨터에서만 열립니다.");

        // Non-loopback localhost.example.com DOES prompt confirm!
        sendRpc({id:4,method:"ui/open-link",params:{url:"https://localhost.example.com/"}});
        await settle(30);
        expect(confirm).toHaveBeenCalledTimes(1);

        // Plugins #1: wasTold RequestError("busy") after hiding view sends real message (NOT "취소했습니다.")!
        const held = deferred<unknown>();
        changeHandler = () => held.promise;
        changeReject = undefined;
        app.change = async ({run}) => {
            try { return {value:await run((a,p) => app.request(a,p)),told:false}; }
            catch (error) { markTold(error); throw error; }
        };
        sendRpc({id:5,method:"tools/call",params:{name:"mutate",arguments:{}}});
        await settle(20);
        panel.setVisible(false);
        held.reject(new RequestError("busy","지금은 할 수 없습니다.",undefined,{kind:"outside"}));
        await settle(40);
        const err5 = posted.find(m => (m as {id?: number}).id === 5) as {error?: {message?: string}};
        expect(err5?.error?.message).toContain("지금은 할 수 없습니다");
        expect(err5?.error?.message).not.toBe("취소했습니다.");

        // Genuine RequestError("aborted") still reports "취소했습니다."!
        panel.setVisible(true);
        const heldAbort = deferred<unknown>();
        changeHandler = () => heldAbort.promise;
        sendRpc({id:6,method:"tools/call",params:{name:"mutate",arguments:{}}});
        await settle(20);
        heldAbort.reject(new RequestError("aborted","취소"));
        await settle(40);
        const err6 = posted.find(m => (m as {id?: number}).id === 6) as {error?: {message?: string}};
        expect(err6?.error?.message).toBe("취소했습니다.");

        panel.dispose();
    });

    it("Plugins #4: card redraw preserves keyboard focus and scrollTop on .plugin-output and .plugin-files",async () => {
        const {body} = setupDom();
        let outputText = "line 1\nline 2";
        let waitingFiles = ["a.js","b.js"];
        const {app,emit} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "pluginList") {
                return {
                    shipped:[],
                    builtin:[],
                    projects:[{id:"p1",name:"가게"}],
                    plugins:[{
                        id:"notes",name:"메모",description:"",source:{type:"folder",path:"/plugins/notes"},state:"review",active:"v1",follow:false,
                        omitted:[],doubtful:[],output:outputText,contributions:[],inUse:0,
                        waiting:{
                            revision:"v2",version:"2.0.0",at:2,approved:false,ran:false,from:"v1",added:{kind:"folder",path:"/plugins/notes"},
                            domains:[],needs:[],skills:[],servers:[],views:[],provides:[],automations:[],permissions:[],
                            files:waitingFiles.map(path => ({path,change:"changed",doubtful:false})),
                        },
                        versions:[{
                            revision:"v1",version:"1.0.0",at:1,approved:true,ran:true,added:{kind:"folder",path:"/plugins/notes"},
                            domains:[],needs:[],skills:[],servers:[],views:[],provides:[],automations:[],permissions:[],
                        }],
                        settings:[],projects:["p1"],
                    }],
                };
            }
            return {};
        });

        const {mount} = await import("../../web/plugins/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(80);

        // Focus pre.plugin-output, scroll to 42, emit plugin.changed with appended output -> focus stays on new pre.plugin-output!
        const out1 = root.querySelector(".plugin-output")!;
        expect(out1).toBeTruthy();
        out1.focus();
        (out1 as unknown as {scrollTop: number}).scrollTop = 42;
        expect(document.activeElement).toBe(out1);

        outputText = "line 1\nline 2\nline 3";
        emit("plugin.changed",{});
        await settle(260);
        const out2 = root.querySelector(".plugin-output")!;
        expect(out2).not.toBe(out1);
        expect(document.activeElement).toBe(out2);
        expect((out2 as unknown as {scrollTop: number}).scrollTop).toBe(42);

        // Focus ul.plugin-files, update waiting files -> focus stays on new ul.plugin-files!
        const files1 = root.querySelector(".plugin-files")!;
        expect(files1).toBeTruthy();
        files1.focus();
        (files1 as unknown as {scrollTop: number}).scrollTop = 18;
        waitingFiles = ["a.js","b.js","c.js"];
        emit("plugin.changed",{});
        await settle(260);
        const files2 = root.querySelector(".plugin-files")!;
        expect(files2).not.toBe(files1);
        expect(document.activeElement).toBe(files2);
        expect((files2 as unknown as {scrollTop: number}).scrollTop).toBe(18);

        // Removing output while focused falls back cleanly to <h3>!
        const out3 = root.querySelector(".plugin-output")!;
        out3.focus();
        expect(document.activeElement).toBe(out3);
        outputText = "";
        emit("plugin.changed",{});
        await settle(260);
        expect((document.activeElement as unknown as StandInElement).tag).toBe("h3");

        panel.dispose();
    });
});
