import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import type { DashboardDocument, LayoutDocument, LayoutNode } from "../dashboard/domain/index.js";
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
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1});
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
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === "dialog") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.tag === "dialog") return cur;
                }
                return null;
            }
            if (sel === ".tile" || sel === ".tile-body") {
                const cls = sel.slice(1);
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes(cls)) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".dash-group") return el.all.filter(c => c.className.split(" ").includes("dash-group"));
            if (sel.startsWith('.dash-chip[data-panel="')) {
                const panel = sel.slice('.dash-chip[data-panel="'.length,-2);
                return el.all.filter(c => c.className.split(" ").includes("dash-chip") && c.dataset.panel === panel);
            }
            if (sel.startsWith('[data-key="')) {
                const key = sel.slice('[data-key="'.length,-2).replace('"]:not(:disabled)',"");
                return el.all.filter(c => c.dataset.key === key && !(c as unknown as {disabled?: boolean}).disabled);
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
        if (el.tag === "dialog") {
            const dlg = el as StandInElement & {open: boolean; returnValue: string; showModal: () => void; close: (v?: string) => void};
            dlg.open = false;
            dlg.returnValue = "";
            dlg.showModal = () => { dlg.open = true; dlg.setAttribute("open",""); };
            dlg.close = (v?: string) => {
                if (v !== undefined) dlg.returnValue = v;
                dlg.open = false;
                dlg.removeAttribute("open");
                dlg.dispatchEvent(new Event("close"));
            };
        }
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
    }));
    return {body};
}

describe("Pass 19 Wave B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.doUnmock("../../web/home/homes.js");
        vi.doUnmock("../../web/app/host.js");
        vi.doUnmock("../../web/app/page.js");
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("applet #10: disposed widget's in-flight appletRun never forgets a newer draft typed in a remounted widget", async () => {
        const {body} = setupDom();
        const {mountApplet} = await import("../../web/applet/widget.js");
        let resolveRun!: (v: {run: string}) => void;
        const request = async <T = unknown>(action: string): Promise<T> => {
            if (action === "appletRun") return new Promise(r => { resolveRun = r as (v: {run: string}) => void; });
            if (action === "automationRuns") return {runs:[]} as T;
            if (action === "inboxList") return {notices:[]} as T;
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        const applet = {id:"ap-1",revision:1,at:1,name:"요약",icon:"spark" as const,project:"p",runtime:"claude" as const,rule:"r1",enabled:true,inputs:[{name:"주제",kind:"text" as const}],work:{task:"요약"}};
        const around = {covers:() => undefined,open:() => undefined,edit:() => undefined,remove:() => undefined};

        const rootA = document.createElement("div");
        body.append(inPage(rootA));
        const panelA = mountApplet(rootA,app,applet,around);
        panelA.setVisible(true);
        const inputA = inPage(rootA).all.find(e => e.tag === "input")! as unknown as HTMLInputElement;
        inputA.value = "old";
        inputA.dispatchEvent(new Event("input",{bubbles:true}));
        inPage(rootA).querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(20);
        panelA.dispose();

        // Remount widget B and type "new" into shared drafts while mount A's appletRun is still in flight!
        const rootB = document.createElement("div");
        body.append(inPage(rootB));
        const panelB = mountApplet(rootB,app,applet,around);
        const inputB = inPage(rootB).all.find(e => e.tag === "input")! as unknown as HTMLInputElement;
        expect(inputB.value).toBe("old");
        inputB.value = "new";
        inputB.dispatchEvent(new Event("input",{bubbles:true}));

        // Resolve mount A's appletRun -> must NOT wipe "new"!
        resolveRun({run:"run-1"});
        await settle(30);
        expect(panelB.dirty?.()).toBe(true);
        panelB.dispose();

        // Remount widget C -> must still hydrate "new"!
        const rootC = document.createElement("div");
        body.append(inPage(rootC));
        const panelC = mountApplet(rootC,app,applet,around);
        expect((inPage(rootC).all.find(e => e.tag === "input")! as unknown as HTMLInputElement).value).toBe("new");
        panelC.dispose();
    });

    it("applet #11: hidden choices input firing oninput while kind !== choice does not attach choices to non-choice input", async () => {
        const {body} = setupDom();
        const {editApplet} = await import("../../web/applet/edit.js");
        let savedDraft: {inputs: {kind: string; choices?: string[]}[]} | undefined;
        const ac = new AbortController();
        const done = editApplet(
            {failed:vi.fn(),say:vi.fn()} as unknown as App,
            {name:"테스트 앱",icon:"spark",project:"p",runtime:"claude",inputs:[{name:"입력",kind:"text"}],work:{task:"할 일"}},
            {title:"편집",about:"a",action:"저장",open:true,signal:ac.signal,save:async d => { savedDraft = d; }},
        );
        const dlg = inPage(body.querySelector("dialog")!);
        const hiddenChoices = dlg.all.find(e => e.tag === "input" && e.hidden)! as unknown as HTMLInputElement;
        expect(hiddenChoices).toBeTruthy();
        hiddenChoices.value = "하나, 둘";
        hiddenChoices.dispatchEvent(new Event("input",{bubbles:true}));
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        expect(await done).toBe(true);
        expect(savedDraft?.inputs[0].kind).toBe("text");
        expect(savedDraft?.inputs[0].choices).toBeUndefined();
    });

    it("applet #12: makeApplet locks words/at/samples/list during submit without dropping focus to BODY", async () => {
        const {body} = setupDom();
        vi.doMock("../../web/home/homes.js", () => ({
            homes:() => ({settings:() => ({projects:["p1"]}),save:async () => undefined}),
        }));
        vi.doMock("../../web/app/page.js", () => ({
            page:() => ({store:{options:() => ({defaultTool:"claude",missing:[]})}}),
        }));
        const {makeApplet} = await import("../../web/applet/make.js");
        let resolveSetup!: (v: {session: string}) => void;
        const request = async <T = unknown>(action: string): Promise<T> => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]} as T;
            if (action === "pluginSkills") return {skills:[]} as T;
            if (action === "appletSetup") return new Promise(r => { resolveSetup = r as (v: {session: string}) => void; });
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            failed:vi.fn(),
            say:vi.fn(),
        } as unknown as App;
        const ac = new AbortController();
        const making = makeApplet(app,"초기 문장",ac.signal);
        await settle(30);

        const dlg = inPage(body.querySelector("dialog")!);
        const words = dlg.all.find(e => e.tag === "textarea")! as unknown as HTMLTextAreaElement;
        const at = dlg.all.find(e => e.className.split(" ").includes("ui-select"))! as unknown as HTMLButtonElement;
        const samples = dlg.querySelector(".applet-examples")!;
        const sampleBtn = samples.all.find(e => e.tag === "button")! as unknown as HTMLButtonElement;
        const list = dlg.querySelector(".applet-skills")!;

        // Open project select popover and focus an option inside it, then submit -> closeSelect must NOT drop focus to BODY!
        at.click();
        const atMenu = (at as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        expect(atMenu.matches(":popover-open")).toBe(true);
        const atOpt = atMenu.all.find(e => e.getAttribute("role") === "option")!;
        atOpt.focus();
        expect(document.activeElement).toBe(atOpt);
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(20);
        expect(atMenu.matches(":popover-open")).toBe(false);
        expect(words.readOnly).toBe(true);
        expect(at.disabled).toBe(true);
        expect((samples as unknown as {inert: boolean}).inert).toBe(true);
        expect((list as unknown as {inert: boolean}).inert).toBe(true);
        expect(document.activeElement).not.toBe(body);
        expect((document.activeElement as unknown as StandInElement).textContent).toBe("만들기");

        // Clicking an example button while submitting must NOT overwrite words.value!
        sampleBtn.click();
        expect(words.value).toBe("초기 문장");

        resolveSetup({session:"s1"});
        expect(await making).toBe(true);
    });

    it("boards #13: setup updates defer while pointer pressed, preserve focus via keepAt, and keep DOM stable on unrelated draw()", async () => {
        const {body} = setupDom();
        const {mountStage} = await import("../../web/boards/stage.js");
        let onIntegrationEvent: ((events: unknown[], gap: boolean) => void) | undefined;
        let hasConn = true;
        const app = {
            request:async (action: string) => {
                if (action === "integrationState") return {connections:hasConn ? [{id:"c1",name:"Jira",kind:"jira-cloud",token:true,tracks:true}] : [],watches:[]};
                if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"A-1",title:"알파",status:"Open",url:"https://x"}]};
                if (action === "boardProgress") return {progress:{}};
                if (action === "inboxList") return {notices:[]};
                return {};
            },
            onEvents:(names: string[], cb: (events: unknown[], gap: boolean) => void) => { if (names.includes("integration.changed")) onIntegrationEvent = cb; return () => undefined; },
            open:vi.fn(),
            failed:vi.fn(),
        } as unknown as App;
        const catalog: Catalog = {widgets:[],automations:[],projects:[],panels:[]};
        const root = document.createElement("div");
        body.append(inPage(root));
        const stage = mountStage(root,app,{id:"w",type:"ccc.issues",rect:[0,0,6,4],settings:{query:"q"}},catalog,{covers:() => undefined,home:undefined});
        stage.setVisible(true);
        await settle(50);

        // Press down on body -> integration becomes missing ({setup}) -> must defer replacing content until pointerup!
        const startBtn = inPage(root).all.find(e => e.dataset.key === "A-1:start")!;
        const stageBody = inPage(root).children.at(-1) as StandInElement;
        startBtn.focus();
        stageBody.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true}),{button:0,pointerId:1}));
        hasConn = false;
        onIntegrationEvent?.([{type:"integration.changed",sequence:1,at:1}],true);
        await settle(400);
        // Still holding pointer -> issue button must still be connected (not destroyed mid-press)!
        expect(startBtn.isConnected).toBe(true);
        window.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerId:1,pointerType:"mouse"}));
        await settle(60);

        // Now setup notice rendered via drawParts() inside keepAt() -> focus recovered off BODY onto setup action button or body!
        const setupBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "연동 설정 열기")!;
        expect(setupBtn).toBeTruthy();
        expect(document.activeElement).not.toBe(body);

        // Focus setupBtn and trigger unrelated search input -> same setupBtn node stays intact!
        setupBtn.focus();
        const finder = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "이슈 찾기")!;
        (finder as unknown as HTMLButtonElement).click();
        const search = inPage(root).all.find(e => e.tag === "input")! as unknown as HTMLInputElement;
        search.value = "x";
        search.dispatchEvent(new Event("input",{bubbles:true}));
        expect(inPage(root).all.find(e => e.tag === "button" && e.textContent === "연동 설정 열기")).toBe(setupBtn);
        stage.dispose();
    });

    it("home #14: setScope() updates local scope so subsequent layout() propagates new scope instead of stale initial scope", async () => {
        const {body} = setupDom();
        let homeListener: (() => void) | undefined;
        let currentHomeId = "h1";
        vi.doMock("../../web/home/homes.js", () => ({
            homes:() => ({
                settings:() => ({main:"assistant",order:[],hidden:[]}),
                current:() => ({id:currentHomeId}),
                key:() => currentHomeId,
                shows:() => true,
                on:(cb: () => void) => { homeListener = cb; return () => undefined; },
                lock:() => undefined,
                editor:() => undefined,
            }),
        }));
        const recordedScopes: unknown[] = [];
        vi.doMock("../../web/app/host.js", () => ({
            createHost:() => ({
                ready:Promise.resolve(),
                setVisible:() => undefined,
                setScope:(s: unknown) => { recordedScopes.push(s); },
                dirty:() => false,
                dispose:() => undefined,
            }),
        }));
        const {mount} = await import("../../web/home/panel.js");
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,{open:vi.fn(),failed:vi.fn()} as unknown as App,{project:"p1"});
        recordedScopes.length = 0;

        panel.setScope?.({project:"p2"});
        expect(recordedScopes.every(s => (s as {project?: string}).project === "p2")).toBe(true);
        recordedScopes.length = 0;

        // Switching home triggers layout() -> MUST pass {project:"p2"}, never stale {project:"p1"}!
        currentHomeId = "h2";
        homeListener?.();
        expect(recordedScopes.length).toBeGreaterThan(0);
        expect(recordedScopes.every(s => (s as {project?: string}).project === "p2")).toBe(true);
        panel.dispose();
    });

    it("dashboard #15: concurrent review() via retry toast and save button never stacks dialogs or double-saves", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {mount} = await import("../../web/dashboard/panel.js");
        let checkCount = 0;
        let failFirstCheck = true;
        let resolveCheck!: (v: {problems: unknown[]}) => void;
        let retryAgain: (() => void) | undefined;
        const baseDoc: DashboardDocument = {schemaVersion:1,id:"d1",title:"대시보드",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const app = {
            request:async (action: string) => {
                if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:baseDoc}],selected:"d1",standard:baseDoc};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                if (action === "dashboardCheck") {
                    checkCount++;
                    if (failFirstCheck) { failFirstCheck = false; throw new RequestError("offline","끊김",undefined,{kind:"outside"}); }
                    return new Promise(r => { resolveCheck = r; });
                }
                return {};
            },
            change:async () => ({value:{revision:2},told:false}),
            onEvents:() => () => undefined,
            failed:(_err: unknown, opts?: {again?: () => void}) => { retryAgain = opts?.again; },
            say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        body.append(inPage(root));
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle(50);

        const editBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "편집")!;
        (editBtn as unknown as HTMLButtonElement).click();
        const nameInput = inPage(root).all.find(e => e.tag === "input")! as unknown as HTMLInputElement;
        nameInput.value = "바뀐 이름";
        nameInput.dispatchEvent(new Event("input",{bubbles:true}));

        // First review() fails -> captures again: review
        const reviewBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "변경 검토")!;
        (reviewBtn as unknown as HTMLButtonElement).click();
        await settle(30);
        expect(checkCount).toBe(1);
        expect(retryAgain).toBeTypeOf("function");

        // Trigger retryAgain TWICE concurrently AND click reviewBtn -> dashboardCheck must be called only ONCE more!
        retryAgain!();
        retryAgain!();
        (reviewBtn as unknown as HTMLButtonElement).click();
        await settle(20);
        expect(checkCount).toBe(2);

        resolveCheck({problems:[]});
        await settle(30);
        expect(body.querySelectorAll("dialog:modal")).toHaveLength(1);
        panel.dispose();
    });

    it("dashboard #16 & #17: scheme cancels active drag on second pointer, Escape, draw(), and dispose(); panel.css resets narrow edit header cursor/touch-action", async () => {
        const {body} = setupDom();
        const {createScheme} = await import("../../web/dashboard/scheme.js");

        const css = readFileSync(resolve(process.cwd(),"web/dashboard/panel.css"),"utf8");
        expect(css).toContain(".dash-narrow .dash-edit .dash-widget>header{cursor:default;touch-action:auto;user-select:auto}");

        const doc: LayoutDocument = {schemaVersion:1,id:"l1",root:{split:"row",children:[{tabs:["session"]},{tabs:["files"]}]}};
        const scheme = createScheme(new Map([["session","대화"],["files","파일"]]),() => undefined);
        body.append(inPage(scheme.element));
        scheme.draw(doc);

        const chips = inPage(scheme.element).querySelectorAll(".dash-chip");
        const groups = inPage(scheme.element).querySelectorAll(".dash-group");
        // 1) Drag chip 1 -> start drag on chip 2 -> chip 1's pointer capture & drop target are cleaned up!
        const down1 = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:1,clientX:10,clientY:10});
        Object.defineProperty(down1,"currentTarget",{value:chips[0]});
        chips[0].dispatchEvent(down1);
        expect((chips[0] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(1)).toBe(true);
        chips[0].dispatchEvent(Object.assign(new Event("pointermove",{bubbles:true}),{pointerId:1,clientX:100,clientY:100}));
        expect(groups.some(g => g.dataset.drop !== undefined)).toBe(true);

        const down2 = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:2,clientX:10,clientY:10});
        Object.defineProperty(down2,"currentTarget",{value:chips[1]});
        chips[1].dispatchEvent(down2);
        expect((chips[0] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(1)).toBe(false);
        expect((chips[1] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(2)).toBe(true);

        // 2) Escape prevents default and releases pointer capture!
        const esc = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape"});
        window.dispatchEvent(esc);
        expect(esc.defaultPrevented).toBe(true);
        expect((chips[1] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(2)).toBe(false);

        // 3) draw() during active drag cancels drag and releases pointer capture!
        const downDraw = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:3,clientX:10,clientY:10});
        Object.defineProperty(downDraw,"currentTarget",{value:chips[0]});
        chips[0].dispatchEvent(downDraw);
        chips[0].dispatchEvent(Object.assign(new Event("pointermove",{bubbles:true}),{pointerId:3,clientX:100,clientY:100}));
        expect(groups.some(g => g.dataset.drop !== undefined)).toBe(true);
        expect((chips[0] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(3)).toBe(true);
        scheme.draw(doc);
        expect((chips[0] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(3)).toBe(false);

        // 4) dispose() cancels active drag and clears drop marker!
        const chipsAfter = inPage(scheme.element).querySelectorAll(".dash-chip");
        const groupsAfter = inPage(scheme.element).querySelectorAll(".dash-group");
        const down4 = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:4,clientX:10,clientY:10});
        Object.defineProperty(down4,"currentTarget",{value:chipsAfter[0]});
        chipsAfter[0].dispatchEvent(down4);
        chipsAfter[0].dispatchEvent(Object.assign(new Event("pointermove",{bubbles:true}),{pointerId:4,clientX:100,clientY:100}));
        expect(groupsAfter.some(g => g.dataset.drop !== undefined)).toBe(true);
        scheme.dispose();
        expect(groupsAfter.some(g => g.dataset.drop !== undefined)).toBe(false);
        expect((chipsAfter[0] as unknown as {hasPointerCapture(id: number): boolean}).hasPointerCapture(4)).toBe(false);
    });

    it("dashboard #18: arrangement recovers silently from lost own save (same doc and further edit) while reverting genuine foreign conflict", async () => {
        setupDom();
        vi.useFakeTimers();
        const {RequestError} = await import("../../web/app/contract.js");
        const {connectArrangement} = await import("../../web/dashboard/arrangement.js");
        const r1: LayoutNode = {tabs:["session","files"]};
        const r2: LayoutNode = {split:"row",children:[{tabs:["session"]},{tabs:["files"]}]};
        const r3: LayoutNode = {split:"column",children:[{tabs:["session"]},{tabs:["files"]}]};
        const rOther: LayoutNode = {split:"row",children:[{tabs:["files"]},{tabs:["session"]}]};

        let serverItem = {id:"l1",revision:1,doc:{schemaVersion:1,id:"l1",root:r1} as LayoutDocument};
        let dockState: LayoutNode = r1;
        let saveMode: "unsure-landed" | "normal" = "normal";
        const applied: LayoutNode[] = [];
        const said: string[] = [];
        const saveBases: number[] = [];

        const request = async <T = unknown>(action: string, params: Record<string,unknown> = {}): Promise<T> => {
            if (action === "dashboardList") return {items:[serverItem],selected:"l1"} as T;
            if (action === "dashboardSave") {
                saveBases.push(params.base as number);
                if ((params.base as number) !== serverItem.revision) {
                    throw new RequestError("changed","충돌",undefined,{kind:"state"});
                }
                const nextRev = serverItem.revision + 1;
                serverItem = {id:"l1",revision:nextRev,doc:params.doc as LayoutDocument};
                if (saveMode === "unsure-landed") {
                    saveMode = "normal";
                    throw new RequestError("unconfirmed","전달 확인 불가",undefined,{kind:"unsure"});
                }
                return {revision:nextRev} as T;
            }
            return {} as T;
        };
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:(text: string) => { said.push(text); },
        } as unknown as App;
        const dock = {
            titles:() => new Map([["session","대화"],["files","파일"]]),
            state:() => dockState,
            apply:(root: LayoutNode) => { applied.push(root); dockState = root; },
        };

        const arr = connectArrangement(app,dock);
        await arr.load();
        applied.length = 0;

        // Case A: R2 lands on server (rev 2) but client gets unsure -> retry R2 -> hits changed -> matches server's R2 -> silent advance, NO conflict toast or revert!
        saveMode = "unsure-landed";
        dockState = r2;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(serverItem.revision).toBe(2);
        // Trigger retry via failed's again callback:
        const againA = (app.failed as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]?.again as () => void;
        againA();
        await vi.advanceTimersByTimeAsync(50);
        expect(said).toHaveLength(0);
        expect(applied).toHaveLength(0);

        // Case B: R3 lands on server (rev 3) with unsure, THEN user changes dock to R1 before retry -> save(R1, base:2) hits changed -> latest is R3 (in pendingSent!) -> rebases and saves R1 at base:3 silently!
        saveMode = "unsure-landed";
        dockState = r3;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(serverItem.revision).toBe(3);
        dockState = r1;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(serverItem.revision).toBe(4);
        expect(serverItem.doc.root).toEqual(r1);
        expect(said).toHaveLength(0);
        expect(applied).toHaveLength(0);

        // Case C: Revert back to base.doc (R1) after unconfirmed save of R2 -> must reconcile via latest() and save R1 on top of rev 5 (NOT short-circuit leaving server on R2)!
        saveMode = "unsure-landed";
        dockState = r2;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(serverItem.revision).toBe(5);
        expect(serverItem.doc.root).toEqual(r2);
        dockState = r1;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(serverItem.revision).toBe(6);
        expect(serverItem.doc.root).toEqual(r1);
        expect(said).toHaveLength(0);
        expect(applied).toHaveLength(0);

        // Case D: Genuine concurrent edit by another window (rOther at rev 7) -> reverts via dock.apply(rOther) and shows conflict toast!
        serverItem = {id:"l1",revision:7,doc:{schemaVersion:1,id:"l1",root:rOther}};
        dockState = r2;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        expect(applied).toEqual([rOther]);
        expect(said).toEqual(["다른 창에서 화면 배치를 먼저 바꿔서 그 배치를 불러왔습니다."]);

        // Case E: dispose() while awaiting latest() on a foreign conflict must NOT emit a false conflict toast!
        said.length = 0;
        applied.length = 0;
        let resolveLateList!: (v: unknown) => void;
        let holdList = false;
        const origReq = app.request;
        app.request = (async (action: string, params: Record<string,unknown> = {}) => {
            if (action === "dashboardList" && holdList) return new Promise(r => { resolveLateList = r; });
            return origReq(action as never,params as never);
        }) as unknown as App["request"];
        serverItem = {id:"l1",revision:8,doc:{schemaVersion:1,id:"l1",root:r3}};
        holdList = true;
        dockState = r2;
        arr.changed();
        await vi.advanceTimersByTimeAsync(700);
        arr.dispose();
        resolveLateList({items:[serverItem],selected:"l1"});
        await vi.advanceTimersByTimeAsync(50);
        expect(said).toHaveLength(0);
        expect(applied).toHaveLength(0);
    });
});
