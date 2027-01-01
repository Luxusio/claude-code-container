import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = (ms = 35) => new Promise(r => setTimeout(r,ms));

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
        el.remove = () => { origRemove(); (el as unknown as {parent?: StandInElement}).parent = undefined; };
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
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("getComputedStyle",() => ({colorScheme:"dark",fontFamily:"sans-serif",overflow:"",overflowY:"",overflowX:"",getPropertyValue:() => ""}));
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("window",Object.assign(winTarget,{
        innerWidth:1280,innerHeight:800,
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
        history:{state:{},replaceState:() => undefined},
    }));
    vi.stubGlobal("history",{state:{},replaceState:() => undefined});
    vi.stubGlobal("location",{origin:"http://localhost:3000",host:"localhost:3000",href:"http://localhost:3000/"});
    return {body};
}

describe("Pass 19 Wave A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.doUnmock("../../web/app/page.js");
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("live #1: setScope hiding .live-ended via wanted===shown branch moves focus from 다시 열기 to .live-ground", async () => {
        const {body} = setupDom();
        const stateSnapshot = {
            projects:[{id:"p",name:"가게",checkouts:[]}],
            sessions:[
                {id:"a",project:"p",title:"A",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"b",project:"p",title:"B",state:"running",source:"ccc",refs:{runtime:"claude"}},
            ],
        };
        vi.doMock("../../web/app/page.js", () => ({
            page:() => ({store:{sessions:() => stateSnapshot.sessions,on:() => () => undefined}}),
        }));
        const {RequestError} = await import("../../web/app/contract.js");
        const {mount} = await import("../../web/live/panel.js");
        const request = async <T = unknown>(action: string): Promise<T> => {
            if (action === "liveList") return {screens:[{id:"1",kind:"web",title:"앱",address:"http://a"}]} as T;
            if (action === "liveOpen") throw new RequestError("offline","끊김",undefined,{kind:"outside"});
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            onOnline:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,app,{project:"p",session:"a"});
        panel.setVisible(true);
        await settle(50);

        const ended = inPage(root).querySelector(".live-ended")!;
        const againBtn = ended.all.find(e => e.tag === "button" && e.textContent === "다시 열기")!;
        expect(ended.hidden).toBe(false);
        againBtn.focus();
        expect(document.activeElement).toBe(againBtn);

        // setScope clears chosen = over = "" and calls look() where wanted === shown === "" -> drawState() bridges focus to ground, then reading.moved() hides body and moves focus to root (NOT BODY)!
        panel.setScope?.({project:"p",session:"b"});
        expect(ended.hidden).toBe(true);
        expect(document.activeElement).not.toBe(body);
        expect(document.activeElement === root || inPage(root).contains(document.activeElement as unknown as Node)).toBe(true);
        panel.dispose();
    });

    it("system #2: lost(error) inside app.change run suppresses off-screen failure toast while reusing requestId and still reporting non-lost errors", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {createChange} = await import("../../web/app/change.js");
        const {mount} = await import("../../web/system/panel.js");
        const toastCalls: unknown[] = [];
        const restartRequestIds: string[] = [];
        let restartBehavior: "unsure" | "busy" = "unsure";
        let releaseRestart!: () => void;

        const baseState = {id:"srv-1",release:"1.0.0",startedAt:1,now:1,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        const request = async <T = unknown>(action: string, params: Record<string,unknown> = {}): Promise<T> => {
            if (action === "systemState") return baseState as T;
            if (action === "systemRestart") {
                restartRequestIds.push(String(params.requestId));
                await new Promise<void>(r => { releaseRestart = r; });
                if (restartBehavior === "unsure") throw new RequestError("unconfirmed","전달 확인 불가",undefined,{kind:"unsure"});
                throw new RequestError("busy","바쁨",undefined,{kind:"state"});
            }
            return {} as T;
        };
        const change = createChange({
            send:request as App["request"],
            isRead:action => action === "systemState",
            allow:async () => true,
            failed:(err: unknown) => { toastCalls.push(err); },
            say:vi.fn(),
            tell:(notice: unknown) => { toastCalls.push(notice); },
            projectName:() => undefined,
        });
        const app = {
            request,
            change,
            onEvents:() => () => undefined,
            confirm:async () => true,
            failed:vi.fn(),
            say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle();

        // 1) Start restart -> navigate away (setVisible(false)) -> systemRestart fails with unsure -> 0 failure toasts!
        const restartBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "다시 시작")!;
        (restartBtn as unknown as HTMLButtonElement).click();
        await settle();
        panel.setVisible(false);
        releaseRestart();
        await settle();
        expect(toastCalls).toHaveLength(0);
        expect(restartRequestIds).toHaveLength(1);

        // 2) Return and restart again on same server id with non-lost error -> reuses requestId AND reports off-screen failure toast!
        panel.setVisible(true);
        await settle();
        restartBehavior = "busy";
        (restartBtn as unknown as HTMLButtonElement).click();
        await settle();
        panel.setVisible(false);
        releaseRestart();
        await settle();
        expect(restartRequestIds).toHaveLength(2);
        expect(restartRequestIds[1]).toBe(restartRequestIds[0]);
        expect(toastCalls).toHaveLength(1);
        panel.dispose();
    });

    it("git #3 & #4: createMenu().close() detects only its own open menu, and labels +N delayed submenu skips when hidden", async () => {
        const {body} = setupDom();
        const {createMenu} = await import("../../web/git/menu.js");
        const {drawLabels} = await import("../../web/git/labels.js");

        // #3: createMenu().close()
        const list = document.createElement("div");
        list.className = "git-list";
        const trigger = document.createElement("button");
        list.append(trigger);
        body.append(inPage(list));
        trigger.focus();

        const m = createMenu();
        expect(m.close()).toBeNull();
        m.open(trigger,[{label:"열기",run:() => undefined}]);
        const openItem = inPage(body).all.find(e => e.getAttribute("role") === "menuitem")!;
        openItem.focus();
        const closed = m.close();
        expect(closed).toEqual({back:list});

        // Unrelated open menu keeps focus and close() returns null!
        const foreignMenu = document.createElement("div");
        foreignMenu.className = "ui-menu";
        (foreignMenu as unknown as {_popoverOpen: boolean})._popoverOpen = true;
        const foreignItem = document.createElement("button");
        foreignMenu.append(foreignItem);
        body.append(inPage(foreignMenu));
        foreignItem.focus();
        expect(m.close()).toBeNull();
        expect(document.activeElement).toBe(foreignItem);

        // #4: delayed +N ref submenu must NOT open when git.folder.visible becomes false or button hides before setTimeout fires!
        vi.useFakeTimers();
        const branchMenuSpy = vi.fn();
        let capturedItems: {label: string; run?: () => void}[] = [];
        const git = {
            folder:{visible:true,refs:{remoteNames:[]}},
            choices:{now:() => () => true},
            menu:(_at: HTMLElement, items: {label: string; run?: () => void}[]) => { capturedItems = items; },
            branches:{find:(_k: string, name: string) => ({name}),menu:branchMenuSpy,open:vi.fn()},
            drag:{join:() => undefined},
        };
        const refs = [
            {name:"main",kind:"head" as const,current:true},
            {name:"feat-1",kind:"head" as const,current:false},
            {name:"feat-2",kind:"head" as const,current:false},
            {name:"feat-3",kind:"head" as const,current:false},
        ];
        const nodes = drawLabels(git as unknown as Parameters<typeof drawLabels>[0],refs,2);
        const strip = document.createElement("div");
        strip.append(...nodes);
        body.append(inPage(strip));
        const more = inPage(strip).all.find(e => e.className.split(" ").includes("rest"))!;
        (more as unknown as HTMLButtonElement).click();
        expect(capturedItems.length).toBeGreaterThan(0);

        // Hide git panel before setTimeout fires -> branchMenuSpy must NOT be called!
        capturedItems[0].run?.();
        git.folder.visible = false;
        vi.runAllTimers();
        expect(branchMenuSpy).not.toHaveBeenCalled();

        // Hide button via hidden=true before setTimeout fires -> branchMenuSpy must NOT be called!
        git.folder.visible = true;
        capturedItems[0].run?.();
        more.hidden = true;
        vi.runAllTimers();
        expect(branchMenuSpy).not.toHaveBeenCalled();

        // When visible, connected, and checkVisibility() === true -> branchMenuSpy IS called!
        more.hidden = false;
        capturedItems[0].run?.();
        vi.runAllTimers();
        expect(branchMenuSpy).toHaveBeenCalledTimes(1);
    });

    it("environments #5 & #6: pins canonical checkout on implicit first checkout and closes open select on move() with focus recovery", async () => {
        const {body} = setupDom();
        const {mount} = await import("../../web/environments/panel.js");
        const calls: {action: string; params: Record<string,unknown>}[] = [];
        const projects = [
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"q1",path:"/q/1",state:"ready"}]},
        ];
        const envState = {
            container:{state:"running",id:"ct1",kept:false},
            sessions:[],mise:null,newSocket:false,socketAlways:false,
            folders:[{path:"/shared",readonly:false,leaving:false}],operation:null,
        };
        const request = async <T = unknown>(action: string, params: Record<string,unknown> = {}): Promise<T> => {
            calls.push({action,params});
            if (action === "projectList") return {projects} as T;
            if (action === "environmentList") return {environments:[{id:"docker",title:"Docker"}],profiles:["default"],standard:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}} as T;
            if (action === "environmentLeft") return {containers:[]} as T;
            if (action === "environmentState") return envState as T;
            if (action === "environmentReview") return {container:{id:""},sessions:[],operations:[]} as T;
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,app,{project:"p"});
        panel.setVisible(true);
        await settle(50);

        // #5: implicit checkout -> folder close button preserves implicit data-key while RPC pins checkout: "c1"!
        const folderBtn = inPage(root).all.find(e => e.tag === "button" && e.dataset.key === 'folder-{"project":"p","profile":"default"}-/shared')!;
        expect(folderBtn).toBeTruthy();
        (folderBtn as unknown as HTMLButtonElement).click();
        await settle();
        expect(calls.find(c => c.action === "environmentFolderClose")?.params).toMatchObject({project:"p",checkout:"c1",path:"/shared"});

        // environmentReview ("중지") also pins checkout: "c1"!
        const stopBtn = inPage(root).all.find(e => e.tag === "button" && e.dataset.key === "stop")!;
        (stopBtn as unknown as HTMLButtonElement).click();
        await settle();
        expect(calls.find(c => c.action === "environmentReview")?.params).toMatchObject({project:"p",checkout:"c1",purpose:"stop"});

        // #6: open checkout select popover, focus option inside popover, switch scope to 1-checkout project q -> closes popover and recovers focus off BODY!
        const checkoutSelect = inPage(root).all.find(e => e.dataset.key === "checkout")!;
        (checkoutSelect as unknown as HTMLButtonElement).click();
        const menu = (checkoutSelect as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        expect(menu.matches(":popover-open")).toBe(true);
        const opt = menu.all.find(e => e.getAttribute("role") === "option")!;
        opt.focus();
        panel.setScope?.({project:"q"});
        await settle();
        expect(menu.matches(":popover-open")).toBe(false);
        expect(document.activeElement).not.toBe(body);
        panel.dispose();
    });

    it("integrations #7: non-finite watch interval (1e999 & 1e307) with badInput=false stays finite, survives drawForm, and blocks save", async () => {
        const {body} = setupDom();
        const {issuesView} = await import("../../web/integrations/issues.js");
        const act = vi.fn(async (fn: () => Promise<unknown>) => fn());
        const request = vi.fn(async () => ({issues:[],complete:true}));
        const view = issuesView({
            app:{request,open:vi.fn(),failed:vi.fn(),say:vi.fn(),confirm:vi.fn()} as unknown as App,
            request,
            act,
            carryOut:vi.fn(async () => true),
            reload:async () => undefined,
            alive:() => true,
            visible:() => true,
            show:vi.fn(),
            confirm:async () => true,
            sample:vi.fn(),
            onTab:() => true,
        } as unknown as Parameters<typeof issuesView>[0]);
        body.append(inPage(view.element));
        const st = {
            connections:[
                {id:"c1",kind:"jira-cloud",name:"Jira 1",baseUrl:"https://a",token:true,tracks:true,settings:{}},
                {id:"c2",kind:"jira-cloud",name:"Jira 2",baseUrl:"https://b",token:true,tracks:true,settings:{}},
            ],
            kinds:[],
            watches:[{id:"w1",connection:"c1",query:"project = A",enabled:true,everySeconds:300,autoStart:false}],
            records:[],
            mapping:{solutions:[],fields:[],environment:"docker"},
            projects:[],
            limit:3,
        } as unknown as Parameters<typeof view.update>[0];
        view.update(st);
        await settle(20);
        act.mockClear();

        for (const [idx,badVal] of (["1e999","1e307"] as const).entries()) {
            const everyEl = inPage(view.element).all.find(e => e.dataset.key === "watch-every")! as unknown as HTMLInputElement;
            (everyEl as unknown as {validity: {badInput: boolean}}).validity = {badInput:false};
            everyEl.value = badVal;
            everyEl.dispatchEvent(new Event("input",{bubbles:true}));
            const saveBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "조건 저장")!;
            (saveBtn as unknown as HTMLButtonElement).click();
            await settle(20);
            expect(act).not.toHaveBeenCalled();
            expect(inPage(view.element).textContent).toContain("0.5분에서 1440분 사이로 입력하세요.");

            // Alternate connection on each iteration so onchange genuinely fires drawForm() for BOTH "1e999" and "1e307"!
            const targetConn = idx % 2 === 0 ? "Jira 2" : "Jira 1";
            const connSelect = inPage(view.element).all.find(e => e.dataset.key === "watch-connection")!;
            (connSelect as unknown as HTMLButtonElement).click();
            const opt = inPage(body).all.find(e => e.getAttribute("role") === "option" && e.textContent === targetConn);
            expect(opt).toBeTruthy();
            (opt as unknown as HTMLButtonElement).click();
            await settle(20);
            const afterEl = inPage(view.element).all.find(e => e.dataset.key === "watch-every")!;
            expect(afterEl).toBe(everyEl);
            expect((afterEl as unknown as HTMLInputElement).value).toBe(badVal);
            expect(afterEl.getAttribute("aria-invalid")).toBe("true");
            expect(inPage(view.element).textContent).toContain("0.5분에서 1440분 사이로 입력하세요.");
        }
    });

    it("plugins #8: accept() prunes stale choice draft removed from setting.choices so unrelated save succeeds", async () => {
        const {body} = setupDom();
        const {mount} = await import("../../web/plugins/panel.js");
        let onPluginEvent: ((events: ServerEvent[], gap: boolean) => void) | undefined;
        let currentChoices = ["alpha","beta"];
        const savedPayloads: Record<string,unknown>[] = [];
        const makeList = () => ({
            shipped:[],
            builtin:[],
            projects:[{id:"p0",name:"가게"}],
            plugins:[{
                id:"notes",name:"메모",description:"",follow:true,state:"running",active:"v1",projects:["p0"],
                source:{type:"folder",path:"/w/notes"},
                versions:[{revision:"v1",version:"1.0.0",at:1,approved:true,ran:true,added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]}],
                settings:[
                    {key:"mode",title:"모드",type:"choice",choices:currentChoices,value:"alpha"},
                    {key:"label",title:"라벨",type:"text",value:"old"},
                ],
                contributions:[],output:"",inUse:0,omitted:[],doubtful:[],
            }],
        });
        const request = async <T = unknown>(action: string, params: Record<string,unknown> = {}): Promise<T> => {
            if (action === "pluginList") return makeList() as T;
            if (action === "pluginSettings") {
                savedPayloads.push(params.values as Record<string,unknown>);
                return makeList() as T;
            }
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:(_names: string[], cb: (events: ServerEvent[], gap: boolean) => void) => { onPluginEvent = cb; return () => undefined; },
            failed:vi.fn(),
            say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle(50);

        // Pick "beta" on choice setting, and edit "label" to "new":
        const byName = (n: string) => inPage(root).all.find(e => (e as unknown as {name?: string}).name === n || e.getAttribute("name") === n)!;
        const modeSelect = byName("notes/mode");
        (modeSelect as unknown as HTMLButtonElement).click();
        const betaOpt = inPage(body).all.find(e => e.getAttribute("role") === "option" && e.textContent === "beta")!;
        (betaOpt as unknown as HTMLButtonElement).click();
        const labelInput = byName("notes/label") as unknown as HTMLInputElement;
        labelInput.value = "new";
        labelInput.dispatchEvent(new Event("input",{bubbles:true}));
        labelInput.blur();

        // Plugin updates and removes "beta" from choices -> stale choice draft must be pruned!
        currentChoices = ["alpha","gamma"];
        onPluginEvent?.([{type:"plugin.changed",sequence:1,at:1,data:{}}],false);
        await settle(50);

        const settingsForm = inPage(root).querySelector(".plugin-settings")!;
        settingsForm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(50);
        expect(savedPayloads).toHaveLength(1);
        expect(savedPayloads[0]).toEqual({label:"new"});
        panel.dispose();
    });

    it("assistant #9: confirmed resend of unsure user/question/offer entries clears stale reach in known and found even when assistantRead fails offline", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        let readOnline = true;
        const baseRead = {
            agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},
            entries:[
                {id:"u1",kind:"user",at:1,text:"다시 보낼 말",reach:"unsure"},
                {id:"q1",kind:"question",at:2,text:"확인?",choices:[],answer:"예",reach:"unsure"},
                {id:"o1",kind:"offer",at:3,text:"초안",before:[],answer:"yes",reach:"unsure"},
            ],
            more:false,work:{},rules:{},projects:[],
        };
        const request = async <T = unknown>(action: string): Promise<T> => {
            if (action === "projectList") return {projects:[]} as T;
            if (action === "assistantRead") {
                if (!readOnline) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                return baseRead as T;
            }
            if (action === "assistantSearch") return {entries:[...baseRead.entries],more:false,work:{},rules:{},projects:[]} as T;
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:async () => true,
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mountAssistant(root,app);
        panel.setVisible(true);
        await settle(50);

        // Open search so found.entries also holds u1/q1/o1:
        const findBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!;
        (findBtn as unknown as HTMLButtonElement).click();
        const searchInput = inPage(root).all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "search")! as unknown as HTMLInputElement;
        searchInput.value = "다시";
        searchInput.dispatchEvent(new Event("input",{bubbles:true}));
        await settle(320);
        expect(inPage(root).textContent).toContain("전달됐는지 확인하지 못했습니다.");

        // Make follow-up assistantRead fail offline, then click "다시 보내기" on u1, q1, o1!
        readOnline = false;
        const resendButtons = () => inPage(root).all.filter(e => e.tag === "button" && e.textContent === "다시 보내기");
        expect(resendButtons().length).toBeGreaterThanOrEqual(1);
        // Resend all visible unsure entries one by one:
        for (let guard = 0; guard < 5 && resendButtons().length > 0; guard++) {
            (resendButtons()[0] as unknown as HTMLButtonElement).click();
            await settle(50);
        }
        expect(resendButtons()).toHaveLength(0);
        expect(inPage(root).textContent).not.toContain("전달됐는지 확인하지 못했습니다.");
        // Close search -> known entries MUST also have cleared reach: "unsure"!
        (findBtn as unknown as HTMLButtonElement).click();
        await settle(30);
        expect(inPage(root).textContent).not.toContain("전달됐는지 확인하지 못했습니다.");
        panel.dispose();
    });
});
