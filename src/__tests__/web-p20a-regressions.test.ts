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
        (el as unknown as {setPointerCapture: () => void}).setPointerCapture = () => undefined;
        (el as unknown as {releasePointerCapture: () => void}).releasePointerCapture = () => undefined;
        (el as unknown as {hasPointerCapture: () => boolean}).hasPointerCapture = () => false;
        (el as unknown as {getContext: () => {clearRect: () => void; drawImage: () => void}}).getContext = () => ({clearRect:() => undefined,drawImage:() => undefined});
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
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
            if (sel === ".ui-menu:popover-open") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("ui-menu") && (cur as unknown as {_popoverOpen?: boolean})._popoverOpen === true) return cur;
                }
                return null;
            }
            if (sel === ".git-list") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("git-list")) return cur;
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

describe("Pass 20 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); setupDom(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("live #1 & #2: defers hiding nothing while pointer is held on action button, and recovers focus off BODY when nothing hides or replaces children", async () => {
        const {setPage} = await import("../../web/app/page.js");
        setPage({
            store:{sessions:() => [{id:"s1",project:"p1",title:"세션",state:"running",source:"ccc",refs:{runtime:"claude"}}]},
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const {mount} = await import("../../web/live/panel.js");
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        let listAnswer: {screens: {id: string; kind: string; title: string; address: string}[]; reason?: string} = {screens:[],reason:"older"};
        const request = vi.fn(async (action: string, _params?: unknown, signal?: AbortSignal) => {
            if (action === "liveList") return listAnswer;
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") return new Promise((resolve) => { signal?.addEventListener("abort",() => resolve({items:[]}),{once:true}); });
            return {};
        });
        const open = vi.fn();
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open,select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await settle(50);

        const nothing = inPage(root).querySelector(".live-nothing")!;
        const actionBtn = nothing.all.find(e => e.tag === "button" && e.textContent === "실행 환경 열기")!;
        expect(actionBtn).toBeDefined();
        expect(nothing.hidden).toBe(false);

        // #1: Hold pointer down inside nothing -> screen arrives via session.* event -> nothing stays visible and chosen is NOT mutated prematurely!
        actionBtn.focus();
        nothing.dispatchEvent(new Event("pointerdown",{bubbles:true}));
        listAnswer = {screens:[{id:"scr1",kind:"web",title:"앱 1",address:"http://a"}]};
        for (const fn of listeners) fn([ev("session.changed",{project:"p1"})]);
        await settle(260);
        expect(nothing.hidden).toBe(false);
        expect(actionBtn.isConnected).toBe(true);
        click(actionBtn);
        expect(open).toHaveBeenCalledWith("environments",expect.objectContaining({project:"p1"}));

        // #2: Releasing pointer applies deferred screen -> nothing hides, body shows, and focus moves to ground (NOT document.body)!
        window.dispatchEvent(new Event("pointerup"));
        await settle(50);
        expect(nothing.hidden).toBe(true);
        expect(document.activeElement).not.toBe(document.body);
        expect(inPage(root).contains(document.activeElement)).toBe(true);

        // #2b: When nothing replaces its own children while focused (older -> ended), focus stays inside nothing (NOT document.body)!
        listAnswer = {screens:[],reason:"older"};
        for (const fn of listeners) fn([ev("session.changed",{project:"p1"})]);
        await settle(260);
        const actionBtn2 = nothing.all.find(e => e.tag === "button" && e.textContent === "실행 환경 열기")!;
        actionBtn2.focus();
        listAnswer = {screens:[],reason:"ended"};
        for (const fn of listeners) fn([ev("session.changed",{project:"p1"})]);
        await settle(260);
        expect(nothing.hidden).toBe(false);
        expect(document.activeElement).not.toBe(document.body);
        expect(nothing.contains(document.activeElement)).toBe(true);

        panel.dispose();
    });

    it("system #3: stale pre-restart systemState (resolved or rejected) cannot overwrite post-restart state or wipe restart confirmation", async () => {
        const {mount} = await import("../../web/system/panel.js");
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const now = Date.now();
        const s1 = {id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running" as const,release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off" as const};
        const s2 = {...s1,id:"s2",pid:2};
        const staleState = deferred<typeof s1>();
        let stateCall = 0;
        const request = vi.fn(async (action: string) => {
            if (action === "systemState") {
                stateCall++;
                if (stateCall === 1) return s1;
                if (stateCall === 2) return staleState.promise; // pre-restart refresh (ignores signal on purpose)
                return s2; // post-restart poll
            }
            if (action === "systemRestart") return {};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle(40);

        // Trigger pre-restart system.update -> launches systemState #2 (held)
        for (const fn of listeners) fn([ev("system.update")]);
        await settle(250);
        expect(stateCall).toBe(2);

        // User confirms restart -> completes on s2 with "서버를 다시 시작했습니다."
        const restartBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 시작")!;
        click(restartBtn);
        await vi.waitFor(() => expect(inPage(root).querySelector(".sys-status")?.textContent).toContain("서버를 다시 시작했습니다."));

        // Now resolve the stale pre-restart systemState with OLD s1!
        staleState.resolve(s1);
        await settle(50);
        expect(inPage(root).querySelector(".sys-status")?.textContent).toContain("서버를 다시 시작했습니다.");
        expect(inPage(root).textContent).toContain("PID 2");
        expect(inPage(root).textContent).not.toContain("PID 1");
        expect(inPage(root).querySelectorAll(".ui-notice").length).toBe(0);

        // Also verify rejecting a pre-restart systemState after restart starts emits 0 error notices!
        const staleErr = deferred<typeof s1>();
        stateCall = 10;
        const {RequestError} = await import("../../web/app/contract.js");
        const s3 = {...s2,id:"s3",pid:3};
        let phase = 0;
        request.mockImplementation(async (action: string) => {
            if (action === "systemState") {
                phase++;
                if (phase === 1) return staleErr.promise;
                return s3;
            }
            if (action === "systemRestart") return {};
            return {};
        });
        for (const fn of listeners) fn([ev("system.update")]);
        await settle(250);
        click(restartBtn);
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("PID 3"));
        staleErr.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(50);
        expect(inPage(root).querySelector(".sys-status")?.textContent).toContain("서버를 다시 시작했습니다.");
        expect(inPage(root).querySelectorAll(".ui-notice").length).toBe(0);

        panel.dispose();
    });

    it("git #4 & #6: Drag clears stale source on missing dataTransfer and clear(), and showTab() closes open rowMenu with focus restoration", async () => {
        const {Drag} = await import("../../web/git/drag.js");
        const openedMenu = vi.fn();
        const fakeGit = {
            branchActions:{merge:vi.fn(),rebase:vi.fn(),switchTo:vi.fn()},
            menu:openedMenu,
        };
        const drag = new Drag(fakeGit as never);
        const branchA = {name:"feat",ref:"refs/heads/feat",sha:"1".repeat(40),current:false,at:1,subject:"f"};
        const branchB = {name:"main",ref:"refs/heads/main",sha:"2".repeat(40),current:true,at:1,subject:"m"};
        const nodeA = document.createElement("div");
        const nodeB = document.createElement("div");
        drag.join(nodeA,() => ({branch:branchA,remote:false}));
        drag.join(nodeB,() => ({branch:branchB,remote:false}));

        const makeTransfer = () => {
            const types: string[] = [];
            return {effectAllowed:"",dropEffect:"",types,setData:(t: string) => { if (!types.includes(t)) types.push(t); }};
        };
        // #6a: dragstart with missing dataTransfer leaves source cleared so subsequent drop offers nothing!
        nodeA.dispatchEvent(Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:null}));
        nodeB.dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{dataTransfer:{types:["application/x-ccc-branch"]}}));
        expect(openedMenu).not.toHaveBeenCalled();

        // #6b: dragstart with valid dataTransfer followed by drag.clear() clears source before drop!
        const dt = makeTransfer();
        nodeA.dispatchEvent(Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        drag.clear();
        nodeB.dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        expect(openedMenu).not.toHaveBeenCalled();

        // #6c: without clear(), drop works normally and opens menu!
        nodeA.dispatchEvent(Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        nodeB.dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{dataTransfer:dt}));
        expect(openedMenu).toHaveBeenCalledTimes(1);

        // #4: GitPanel.showTab() closes open rowMenu and restores focus off BODY!
        const {mount} = await import("../../web/git/panel.js");
        const request = vi.fn(async (action: string) => {
            if (action === "gitRepositories") return {repositories:[{checkout:"c1",name:"one",path:"/p",common:"one",branch:"main",head:"1".repeat(40),changes:1,truncated:false}]};
            if (action === "gitStatus") return {checkout:"c1",common:"one",branch:"main",detached:false,head:"1".repeat(40),refs:"r1",changes:[{path:"a.txt",staged:false,unstaged:true,kind:"modified",conflict:false}],truncated:false,running:false,ahead:0,behind:0};
            if (action === "gitReferences") return {branches:[branchB,branchA],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false};
            if (action === "gitGraph") return {graph:"g1",total:1,capped:false,from:0,rows:[{sha:"1".repeat(40),subject:"초기",author:"kim",at:1,parents:[],refs:[],through:[],into:[],lane:0,out:[]}]};
            if (action === "gitPoints") return {points:[]};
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
        const panel = mount(root,app,{project:"p1",checkout:"c1"}) as unknown as {setVisible(v: boolean): void; dispose(): void; showTab(tab: "work" | "graph" | "refs"): void; menu(at: HTMLElement, items: {label: string; run(): void}[]): void};
        panel.setVisible(true);
        await settle(50);

        const graphSection = inPage(root).querySelector(".git-graph")!;
        panel.showTab("graph");
        panel.menu(graphSection as unknown as HTMLElement,[{label:"임시 항목",run:vi.fn()}]);
        const menuItem = document.querySelector('[role="menuitem"]') as HTMLElement;
        expect(menuItem).not.toBeNull();
        menuItem.focus();
        expect(document.querySelector(".ui-menu:popover-open")).not.toBeNull();

        // Programmatic tab switch (as conflict -> history.toChanges() -> showTab("work") does)
        panel.showTab("work");
        expect(document.querySelector(".ui-menu:popover-open")).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(inPage(root).contains(document.activeElement)).toBe(true);

        panel.dispose();
    });

    it("environments #7 & #8: implicit checkout removal re-reads states/progress for c2 and does not bleed folder close aria-busy from c1 to c2", async () => {
        const {mount} = await import("../../web/environments/panel.js");
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        let checkouts = [{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}];
        const stateCalls: unknown[] = [];
        const closeCalls: unknown[] = [];
        const closeC1 = deferred<unknown>();
        const request = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "projectList") return {projects:[{id:"p",name:"가게",archived:false,checkouts}]};
            if (action === "environmentList") return {
                environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],
                profiles:["default"],standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"},
            };
            if (action === "environmentLeft") return {containers:[]};
            if (action === "environmentState") {
                stateCalls.push(params);
                const active = checkouts[0].id;
                return {
                    container:{id:"ct-" + active,state:"running",kept:false,image:"ccc:latest"},
                    sessions:[],mise:null,newSocket:false,
                    folders:[{path:"/shared",readonly:false,leaving:false}],
                    operation:active === "c1" ? {id:"op-c1",action:"prepare",state:"running",phase:"setup",at:1} : null,
                };
            }
            if (action === "environmentOperation") return {operation:checkouts[0].id === "c1" ? {id:"op-c1",action:"prepare",state:"running",phase:"setup",at:1} : null};
            if (action === "environmentFolderClose") {
                closeCalls.push(params);
                if (params?.checkout === "c1") return closeC1.promise;
                return {};
            }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{project:"p"});
        panel.setVisible(true);
        await settle(50);

        const folderBtn = () => inPage(root).all.find(e => e.dataset.key === 'folder-{"project":"p","profile":"default"}-/shared')!;
        expect(folderBtn()).toBeDefined();
        // Start folder close on implicit c1 (held!)
        click(folderBtn());
        await settle(30);
        expect(closeCalls).toEqual([{project:"p",checkout:"c1",profile:"default",path:"/shared"}]);
        expect(folderBtn().getAttribute("aria-busy")).toBe("true");

        const statesBeforeRemoval = stateCalls.length;
        // Remove c1 from checkouts leaving [c2] -> states & progress MUST re-read for c2 (sending implicit checkout:undefined), AND c2's folder button must NOT inherit aria-busy!
        checkouts = [{id:"c2",path:"/p/2",state:"ready"}];
        for (const fn of listeners) fn([ev("project.changed",{project:"p"})]);
        await settle(260);
        expect(stateCalls.length).toBeGreaterThan(statesBeforeRemoval);
        expect((stateCalls.at(-1) as {checkout?: string}).checkout).toBeUndefined();
        expect(folderBtn().getAttribute("aria-busy")).toBeNull();

        // Clicking c2's folder close button works immediately and targets checkout:"c2"!
        click(folderBtn());
        await settle(30);
        expect(closeCalls.at(-1)).toEqual({project:"p",checkout:"c2",profile:"default",path:"/shared"});

        closeC1.resolve({});
        panel.dispose();
    });

    it("plugins #9: initial running -> failed crash suppresses extra pluginOpen while failed -> running enable and version change still reload", async () => {
        const {mountPluginView} = await import("../../web/plugins/view.js");
        const {RequestError} = await import("../../web/app/contract.js");
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        let pluginInfo: Record<string,unknown> = {id:"notes",state:"running",active:"1"};
        let openResult: "fail" | "ok" = "fail";
        const openCalls: unknown[] = [];
        const request = vi.fn(async (action: string, params?: unknown) => {
            if (action === "pluginList") return {plugins:[pluginInfo]};
            if (action === "pluginOpen") {
                openCalls.push(params);
                if (openResult === "fail") throw new RequestError("crashed","실패",undefined,{kind:"state"});
                return {revision:String(pluginInfo.active),address:"http://127.0.0.1/p",html:"<p>ok</p>",tool:{name:"t"},result:{},state:[],reading:[],title:"메모"};
            }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountPluginView(root,app,{plugin:"notes",view:"main",title:"메모"},{project:"p1"});
        panel.setVisible(true);
        await settle(40);
        expect(openCalls.length).toBe(1);

        // Plugin crashes -> state flips running -> failed with same config/active:"1" -> must NOT call pluginOpen a second time!
        pluginInfo = {id:"notes",state:"failed",active:"1",problem:{code:"crashed",revision:"1"}};
        for (const fn of listeners) fn([ev("plugin.changed",{data:{plugin:"notes"}})]);
        await settle(40);
        expect(openCalls.length).toBe(1);

        // User enables plugin -> state flips failed -> running -> MUST call pluginOpen!
        openResult = "ok";
        pluginInfo = {id:"notes",state:"running",active:"1"};
        for (const fn of listeners) fn([ev("plugin.changed",{data:{plugin:"notes"}})]);
        await settle(40);
        expect(openCalls.length).toBe(2);

        // Plugin updates active:"1" -> "2" even if problem is present -> MUST call pluginOpen!
        pluginInfo = {id:"notes",state:"failed",active:"2",problem:{code:"crashed",revision:"1"}};
        for (const fn of listeners) fn([ev("plugin.changed",{data:{plugin:"notes"}})]);
        await settle(40);
        expect(openCalls.length).toBe(3);

        panel.dispose();
    });

    it("automation #10: stale openWork loadChoices().then() does not tear down view switched before choices arrive", async () => {
        const {mount} = await import("../../web/automation/panel.js");
        const listeners: ((events: ServerEvent[], gap?: boolean) => void)[] = [];
        const readGate = deferred<ReturnType<typeof makeRule>>();
        let holdRead = false;
        const choicesGate = deferred<unknown>();
        let holdChoices = false;
        let rev = 1;
        const makeRule = () => ({
            id:"r1",name:"규칙 " + rev,project:"p1",enabled:false,revision:rev,active:0,problems:[],unread:[],versions:[],reviewed:[],since:0,
            definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[]},
        });
        const runSummary = {id:"run-1",rule:"r1",name:"규칙 1",event:{type:"manual"},status:"done",createdAt:1,endedAt:2,sessions:[]};
        const runDetail = {...runSummary,steps:[]};
        const request = vi.fn(async (action: string) => {
            if (action === "automationCatalog") return {triggers:[{id:"manual",title:"직접",output:{type:"object",properties:{}}}],events:[],operations:[],lists:[]};
            if (action === "automationList") return {rules:[{id:"r1",name:"규칙 " + rev,project:"p1",enabled:false,active:0}]};
            if (action === "automationRead") return holdRead ? readGate.promise : makeRule();
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "pluginAutomations") return {automations:[]};
            if (action === "accountList") return {real:[],accounts:[],logins:[],profiles:[]};
            if (action === "integrationState") return {connections:[],watches:[],mapping:{solutions:[],fields:[],environment:"docker"}};
            if (action === "environmentList") return {effective:{environment:"local"}};
            if (action === "automationChoices") return holdChoices ? choicesGate.promise : {checkouts:[],repositories:[],profiles:[],accounts:[]};
            if (action === "automationRuns") return {runs:[runSummary]};
            if (action === "automationRun") return runDetail;
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_topics: string[], fn: (events: ServerEvent[], gap?: boolean) => void) => { listeners.push(fn); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app,{automation:"r1"});
        panel.setVisible(true);
        await settle(80);

        // Open 고급 -> 실행 기록 -> open run-1 inside .auto-body so work===w and keepRun="run-1" is active!
        const advBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "고급")!;
        expect(advBtn).toBeDefined();
        click(advBtn);
        await settle(40);
        const runsTab = inPage(root).all.find(e => e.getAttribute("role") === "tab" && e.textContent === "실행 기록")!;
        expect(runsTab).toBeDefined();
        click(runsTab);
        await settle(50);
        const body = inPage(root).querySelector(".auto-body")!;
        const runRow = inPage(body).all.find(e => e.tag === "button")!;
        expect(runRow).toBeDefined();
        click(runRow);
        await settle(50);

        // Hold reread()'s automationRead so read()'s own loadChoices() finishes first; then hold automationChoices before resolving automationRead so ONLY openWork()'s loadChoices() is held!
        holdRead = true;
        rev = 2;
        const readsBefore = request.mock.calls.filter(([a]) => a === "automationRead").length;
        for (const fn of listeners) fn([ev("automation.rules")]);
        await vi.waitFor(() => expect(request.mock.calls.filter(([a]) => a === "automationRead").length).toBeGreaterThan(readsBefore));

        holdChoices = true;
        const choicesBefore = request.mock.calls.filter(([a]) => a === "automationChoices").length;
        readGate.resolve(makeRule());
        await vi.waitFor(() => expect(request.mock.calls.filter(([a]) => a === "automationChoices").length).toBeGreaterThan(choicesBefore));

        // While openWork's loadChoices() is pending, user clicks "블록" tab -> increments turn while keeping SAME work===w!
        const blocksTab = inPage(root).all.find(e => e.getAttribute("role") === "tab" && e.textContent === "블록")!;
        expect(blocksTab).toBeDefined();
        click(blocksTab);
        await settle(50);

        const marker = document.createElement("span");
        marker.dataset.keep = "mounted-blocks";
        body.append(inPage(marker));

        // Now resolve stale openWork loadChoices() -> turn !== openTurn must skip draw() and keep marker intact!
        choicesGate.resolve({checkouts:[],repositories:[],profiles:[],accounts:[]});
        await settle(40);
        expect(inPage(body).all.some(e => e.dataset.keep === "mounted-blocks")).toBe(true);

        panel.dispose();
    });
});
