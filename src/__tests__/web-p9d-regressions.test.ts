import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { flowView } from "../../web/automation/flow.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { begin as beginWork } from "../../web/automation/work.js";
import { mount as mountAccounts } from "../../web/accounts/panel.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { mount as mountIntegrations } from "../../web/integrations/panel.js";
import { mount as mountSystem } from "../../web/system/panel.js";
import { mount as mountTasks } from "../../web/tasks/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 1500) {
    const end = performance.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (performance.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
    }
}

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    let docHidden = false;
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
    });
    Object.defineProperty(document,"hidden",{get:() => docHidden,configurable:true});
    const setHidden = (v: boolean) => { docHidden = v; docEvents.dispatchEvent(new Event("visibilitychange")); };
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("location",{origin:"http://localhost:3000",href:"http://localhost:3000"});

    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("HTMLIFrameElement",StandInElement);
    vi.stubGlobal("SVGElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
    const historyReplace = vi.fn((state: unknown) => { hist.state = state; });
    const hist: {state: unknown; replaceState: typeof historyReplace; pushState: ReturnType<typeof vi.fn>} = {
        state:null,
        replaceState:historyReplace,
        pushState:vi.fn(),
    };
    vi.stubGlobal("history",hist);
    const win = Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800});
    vi.stubGlobal("window",win);
    vi.stubGlobal("addEventListener",win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener",win.removeEventListener.bind(win));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());

    const enhance = (el: StandInElement): StandInElement => {
        const ctrl = el as unknown as StandInElement & {
            value: string; type: string; checked: boolean; disabled?: boolean;
            validity: {badInput: boolean}; checkVisibility: () => boolean; click: () => void;
            setSelectionRange: (a: number, b: number) => void;
        };
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...new Set([...names(),...m])].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        ctrl.value = "";
        ctrl.checked = false;
        ctrl.validity = {badInput:false};
        ctrl.setSelectionRange = () => undefined;
        ctrl.checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:0,top:0,right:100,bottom:30,width:100,height:30,x:0,y:0,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => { el.setAttribute("data-popover-open","1"); };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { el.removeAttribute("data-popover-open"); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(el,ev);
            return res;
        };
        ctrl.click = () => {
            if (ctrl.disabled) return;
            const ev = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            if (!ev.defaultPrevented && el.tag === "input" && ctrl.type === "checkbox") {
                ctrl.checked = !ctrl.checked;
                el.dispatchEvent(new Event("change",{bubbles:true}));
                return;
            }
            const pop = (el as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (!ev.defaultPrevented && pop) {
                if (!body.contains(pop)) el.after(pop);
                pop.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
                (pop as unknown as {showPopover(): void}).showPopover();
                pop.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
            }
            if (!ev.defaultPrevented && el.tag === "button" && ctrl.type === "submit") {
                let cur: StandInElement | undefined = el;
                while (cur) {
                    if (cur.tag === "form") { cur.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); break; }
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
            }
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => sel.split(",").map(s => s.trim()).some(part => {
            if (part === ":popover-open") return el.getAttribute("data-popover-open") === "1";
            if (part === ".ui-menu:popover-open") return el.className.split(/\s+/).includes("ui-menu") && el.getAttribute("data-popover-open") === "1";
            if (part.startsWith(".")) return el.className.split(/\s+/).includes(part.slice(1));
            const attrMatch = /^([a-z0-9-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(part);
            if (attrMatch) {
                const [,tag,attr,val] = attrMatch;
                if (tag && el.tag !== tag) return false;
                return val === undefined ? el.hasAttribute(attr) : el.getAttribute(attr) === val;
            }
            return el.tag === part || origMatches(part);
        });
        el.closest = (sel: string): StandInElement | null => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.matches(sel)) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return null;
        };
        el.querySelectorAll = (sel: string) => {
            const found: StandInElement[] = [];
            const walk = (n: StandInElement) => { for (const c of n.children) if (c instanceof StandInElement) { if (c.matches(sel)) found.push(c); walk(c); } };
            walk(el);
            return found;
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        return el;
    };
    enhance(body);
    enhance(htmlEl);
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    const baseCreateNS = document.createElementNS;
    vi.spyOn(document,"createElementNS").mockImplementation(((ns: string, tag: string) => enhance(baseCreateNS(ns,tag) as unknown as StandInElement) as unknown as Element) as typeof document.createElementNS);
    return {body,setHidden,hist,historyReplace};
}

describe("Pass-9 Wave P9-D regressions", () => {
    const cleanups: (() => void)[] = [];
    afterEach(() => {
        for (const fn of cleanups.splice(0)) fn();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("automation #1: real createAutomations().describe().triggers matches flowView missingPlace for issue triggers", async () => {
        const home = temporaryHome();
        vi.stubEnv("HOME",home);
        mkdirSync(join(home,"app"),{recursive:true});
        const projects = nativeProjects();
        projects.open(join(home,"app"));
        const plugins = localRegistry();
        plugins.registerBuiltin("issue","1",{
            triggers:[{id:"issue.assigned",title:"이슈 배정",output:{type:"object",properties:{}},settings:[],subscribe:() => () => undefined} as never],
        });
        const server = createAutomations({
            projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,
            events:createEvents(() => 1000,vi.fn()),origin:() => "",report:vi.fn(),
            sessions:{list:async () => ({sessions:[]}),start:async () => { throw new Error("unused"); }} as never,
            services:{contributions:plugins as never,inbox:{raise:() => "",close:() => undefined,onAnswer:() => undefined}},
        },() => 1000);
        let described!: ReturnType<typeof server.describe>;
        try {
            described = server.describe();
            const projOf = (t: (typeof described.triggers)[number] | undefined) => t && "project" in t ? t.project : undefined;
            expect(projOf(described.triggers.find(t => t.id === "manual"))).toBe(true);
            expect(projOf(described.triggers.find(t => t.id === "event"))).toBe(true);
            expect(projOf(described.triggers.find(t => t.id === "schedule"))).toBeUndefined();
            expect(projOf(described.triggers.find(t => t.id === "issue.assigned"))).toBeUndefined();
        } finally {
            server.stop();
            await server.engine.idle();
            vi.unstubAllEnvs();
            rmSync(home,{recursive:true,force:true});
        }

        setupDom();
        const catalog: Catalog = {
            operations:[
                {id:"session.delegate",title:"AI에게 맡기기",effect:"write",project:true,input:{type:"object",properties:{prompt:{type:"string"}}},output:{}},
                {id:"issue.start",title:"이슈 시작",effect:"write",input:{type:"object",properties:{}},output:{}},
            ],
            triggers:described.triggers.map(t => ({id:t.id,title:t.title,output:t.output as Catalog["triggers"][number]["output"],...("project" in t && t.project !== undefined ? {project:t.project} : {})})),
            events:[],
            codeError:null,
        };
        const bar1 = inPage(document.createElement("div"));
        const def1: Definition = {trigger:{type:"issue.assigned",settings:{}},limit:1,steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"분석"}}]};
        const view1 = flowView(beginWork({name:"규칙1",project:undefined,draft:def1}),bar1 as unknown as HTMLElement,{
            catalog,choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),projects:[{id:"p1",name:"가게"}],
            crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,
            preview:() => undefined,keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
            calm:fn => fn(),failed:() => undefined,
        });
        const onBtn1 = bar1.querySelectorAll("button").find(b => b.textContent === "켜기")!;
        expect(onBtn1.getAttribute("aria-disabled")).toBe("true");
        expect(inPage(view1.root).textContent).toContain("프로젝트를 고르세요");
        view1.dispose();

        // issue.assigned + issue.start (needsPlace === false) stays enabled without project!
        const bar2 = inPage(document.createElement("div"));
        const def2: Definition = {trigger:{type:"issue.assigned",settings:{}},limit:1,steps:[{id:"s1",type:"issue.start",input:{}}]};
        const view2 = flowView(beginWork({name:"규칙2",project:undefined,draft:def2}),bar2 as unknown as HTMLElement,{
            catalog,choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),projects:[{id:"p1",name:"가게"}],
            crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,
            preview:() => undefined,keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
            calm:fn => fn(),failed:() => undefined,
        });
        const onBtn2 = bar2.querySelectorAll("button").find(b => b.textContent === "켜기")!;
        expect(onBtn2.getAttribute("aria-disabled")).toBeNull();
        view2.dispose();
    });

    it("automation #3: flowView defers opening step card while choicesReady() is false and opens on renew() once ready", () => {
        const {body} = setupDom();
        let ready = false;
        let currentChoices = {checkouts:[{id:"c1",label:"p1-old"}],repositories:[],profiles:[],accounts:[]};
        const catalog: Catalog = {
            operations:[{id:"git.summary",title:"변경 요약",effect:"read",project:true,input:{type:"object",properties:{checkout:{type:"string",title:"사본","x-ccc-choices":"checkouts"}}},output:{}}],
            triggers:[{id:"manual",title:"직접",output:{},project:true}],
            events:[],
            codeError:null,
        };
        const bar = inPage(document.createElement("div"));
        const w = beginWork({name:"사본 확인",project:"p2",draft:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"g1",type:"git.summary",input:{}}]}});
        const view = flowView(w,bar as unknown as HTMLElement,{
            catalog,
            choices:() => currentChoices,
            choicesReady:() => ready,
            projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
            crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,
            preview:() => undefined,keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
            calm:fn => fn(),failed:() => undefined,
        });
        body.append(inPage(view.root));

        // Click g1 while choicesReady() === false -> does NOT open with stale p1-old choices!
        const g1Block = () => inPage(view.root).all.find(e => e.dataset.block === "g1")!;
        const g1Face = g1Block().querySelector(".auto-face")! as unknown as {click(): void};
        g1Face.click();
        expect(g1Block().querySelector(".auto-open")).toBeNull();

        // Mark p2 choices ready and call renew() -> g1 opens automatically with fresh p2-new!
        currentChoices = {checkouts:[{id:"c2",label:"p2-new"}],repositories:[],profiles:[],accounts:[]};
        ready = true;
        view.renew();
        const opened = g1Block().querySelector(".auto-open");
        expect(opened).toBeTruthy();
        view.dispose();
    });

    it("system #1, #2 & #3: hidden-tab keeps restart polling, login toggle keeps focus via aria-disabled, and retry blocks restart buttons", async () => {
        const {body,setHidden} = setupDom();
        let currentState = {id:"s1",release:"1.0.0",startedAt:1,now:1,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        let releaseLogin!: () => void;
        let restartResolve!: () => void;
        let holdRestart = false;
        let clockJump = false;
        const origNow = Date.now;
        let nowOffset = 0;
        vi.spyOn(Date,"now").mockImplementation(() => origNow() + nowOffset);
        let loginCalls = 0;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "systemState") {
                    if (clockJump) { clockJump = false; nowOffset += 45_000; }
                    return currentState;
                }
                if (action === "systemLogin") { loginCalls++; return new Promise(res => { releaseLogin = () => res({login:"on"}); }); }
                if (action === "systemRestart") return holdRestart ? new Promise(res => { restartResolve = () => res({}); }) : {};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountSystem(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await waitUntil(() => expect(root.querySelector('input[role="switch"]')).toBeTruthy());

        // system #2: login toggle uses aria-busy (NOT native disabled or self aria-disabled), preserves focus, and prevents clicks while running!
        const loginBox = root.querySelector('input[role="switch"]') as unknown as StandInElement & {checked: boolean; disabled?: boolean; click(): void};
        loginBox.focus();
        loginBox.click();
        await waitUntil(() => expect(releaseLogin).toBeDefined());
        expect(loginBox.getAttribute("aria-busy")).toBe("true");
        expect(loginBox.getAttribute("aria-disabled")).toBeNull();
        expect(loginBox.disabled).toBeFalsy();
        expect(document.activeElement).toBe(loginBox);
        // Clicking / toggling while aria-busy="true" must not flip checked or send a second systemLogin!
        const beforeChecked = loginBox.checked;
        const clickEv = new Event("click",{bubbles:true,cancelable:true});
        loginBox.dispatchEvent(clickEv);
        expect(clickEv.defaultPrevented).toBe(true);
        loginBox.dispatchEvent(new Event("change",{bubbles:true}));
        expect(loginBox.checked).toBe(beforeChecked);
        expect(loginCalls).toBe(1);
        releaseLogin();
        await waitUntil(() => expect(loginBox.getAttribute("aria-busy")).toBeNull());

        // system #3 & #1: trigger unchanged-server timeout -> click "다시 시도" -> plain "다시 시작" becomes aria-disabled="true", AND document.hidden=true + setVisible(false) preserves poll until new server id arrives!
        clockJump = true;
        (root.querySelectorAll("button").find(b => b.textContent === "다시 시작")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(root.textContent).toContain("서버가 바뀌지 않았습니다"));

        holdRestart = true;
        const retryBtn = root.querySelectorAll("button").find(b => b.textContent === "다시 시도")! as unknown as {click(): void};
        retryBtn.click();
        await waitUntil(() => expect(restartResolve).toBeDefined());
        const plainBtn = root.querySelectorAll("button").find(b => b.textContent === "다시 시작")!;
        expect(plainBtn.getAttribute("aria-disabled")).toBe("true");

        // Browser tab goes hidden -> pauses polling without aborting restart, then resumes on visibility return to land completion!
        setHidden(true);
        panel.setVisible(false);
        currentState = {...currentState,id:"s2"};
        restartResolve();
        await new Promise(r => setTimeout(r,40));
        expect(root.textContent).toContain("다시 시작하는 중입니다.");
        expect(root.textContent).not.toContain("서버를 다시 시작했습니다.");
        setHidden(false);
        panel.setVisible(true);
        await waitUntil(() => expect(root.textContent).toContain("서버를 다시 시작했습니다."));
        panel.dispose();
    });

    it("accounts #5: settings.changed refreshes accountList/settingsRead and updates .usage-window.low", async () => {
        const {body} = setupDom();
        let warnPct = 20;
        let onEv: (() => void) | undefined;
        let settingsReads = 0;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "settingsRead") { settingsReads++; return {usage:{warningPercent:warnPct}}; }
                if (action === "accountList") return {
                    real:[{key:"k1",runtime:"claude",account:"a1",email:"me@x.com",places:["default"],identified:true,usage:{state:"ready",windows:[{label:"5시간",remaining:25,reset:Date.now() + 3600_000}]}}],
                    accounts:[{id:"a1",runtime:"claude",alias:"회사",places:["default"]}],
                    logins:[{profile:"default",connected:true}],
                    profiles:[{id:"default",name:"기본",accounts:["a1"]}],
                };
                if (action === "projectList") return {projects:[]};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((events,fn) => { if (events.includes("settings.changed")) onEv = () => fn([],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAccounts(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        const lowWindows = () => root.querySelectorAll(".usage-window").filter(e => e.className.split(/\s+/).includes("low"));
        await waitUntil(() => expect(root.querySelectorAll(".usage-window").length).toBeGreaterThanOrEqual(1));
        expect(lowWindows().length).toBe(0);
        const before = settingsReads;
        warnPct = 30;
        expect(onEv).toBeDefined();
        onEv?.();
        await waitUntil(() => expect(settingsReads).toBeGreaterThan(before));
        await waitUntil(() => expect(lowWindows().length).toBeGreaterThanOrEqual(1));
        panel.dispose();
    });

    it("projects #1-#4: environments clears stuck status on read error, cleans stale checkout history, re-enables socket, and scopes repair handoff", async () => {
        const {body,hist,historyReplace} = setupDom();
        hist.state = {scope:{project:"p",checkout:"c2"}};
        let failState = true;
        let checkoutsP = [{id:"c1",path:"/p",state:"ready"},{id:"c2",path:"/p2",state:"ready"}];
        let releaseSocket!: () => void;
        let releaseRepair!: () => void;
        const select = vi.fn();
        const eventCbs: Array<{events: string[]; fn: () => void}> = [];
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:checkoutsP},{id:"q",name:"창고",checkouts:[{id:"d1",path:"/q",state:"ready"}]}]};
                if (action === "environmentList") return {environments:[{id:"docker",title:"Docker",source:"docker",prepares:true}],profiles:["default"],standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"}};
                if (action === "environmentLeft") return {containers:[]};
                if (action === "environmentState") {
                    if (failState) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {container:{state:"running",id:"c1",kept:false},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:null};
                }
                if (action === "environmentSocket") return new Promise((_res,rej) => { releaseSocket = () => rej(new RequestError("offline","끊김",undefined,{kind:"outside"})); });
                if (action === "environmentRepair") return new Promise(res => { releaseRepair = () => res({session:"s-rep"}); });
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:c.shown ? !c.shown() : false})) as App["change"],
            onEvents:((events,fn) => { eventCbs.push({events,fn:() => fn([{type:"project.changed",sequence:1,at:1}],false)}); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select,
            open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"p",checkout:"c2"});
        panel.setVisible(true);
        // projects #2: initial environmentState failure updates status text to "확인하지 못했습니다."!
        await waitUntil(() => expect(root.textContent).toContain("확인하지 못했습니다."));
        expect(root.textContent).not.toContain("확인하는 중입니다.");

        // projects #4: removing disconnected checkout c2 calls history.replaceState without checkout!
        failState = false;
        checkoutsP = [{id:"c1",path:"/p",state:"ready"}];
        for (const e of eventCbs) if (e.events.some(n => n.startsWith("project"))) e.fn();
        await waitUntil(() => expect(historyReplace).toHaveBeenCalled());
        expect((hist.state as {scope?: {checkout?: string}})?.scope?.checkout).toBeUndefined();

        // projects #1: toggle Docker socket -> switch p -> q -> p -> fail -> switch re-enables immediately!
        await waitUntil(() => expect(root.querySelector('input[role="switch"]')).toBeTruthy());
        const sw = root.querySelector('input[role="switch"]') as unknown as StandInElement & {disabled?: boolean; click(): void};
        sw.click();
        await waitUntil(() => expect(releaseSocket).toBeDefined());
        expect(sw.getAttribute("aria-busy")).toBe("true");
        panel.setScope?.({project:"q"});
        panel.setScope?.({project:"p"});
        await waitUntil(() => expect(sw.disabled).toBe(true));
        releaseSocket();
        await waitUntil(() => expect(sw.disabled).toBe(false));

        // projects #3: repair handoff respects in-panel scope guard!
        const {repairs} = await import("../../web/environments/repair.js");
        let currentProj = "q";
        const runRepair = repairs(app,at => at.project === currentProj);
        const pRepair = runRepair("q");
        await waitUntil(() => expect(releaseRepair).toBeDefined());
        currentProj = "p"; // switched away in-panel before resolve
        releaseRepair();
        await pRepair;
        expect(select).not.toHaveBeenCalled();
        panel.dispose();
    });

    it("plugins #1 & #2: dispose stops pluginOutcome polling immediately and failed initial pluginList avoids spurious reload", async () => {
        const {body} = setupDom();
        vi.useFakeTimers();
        let failList = true;
        let listVersion = "v1";
        let openCount = 0;
        let outcomeCount = 0;
        let onPluginChanged: (() => void) | undefined;
        let postFromFrame: ((ev: MessageEvent) => void) | undefined;
        const winOrigAdd = window.addEventListener.bind(window);
        vi.spyOn(window,"addEventListener").mockImplementation(((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
            if (type === "message" && typeof fn === "function") postFromFrame = fn as (ev: MessageEvent) => void;
            return winOrigAdd(type,fn,opts);
        }) as typeof window.addEventListener);

        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") {
                    if (failList) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {plugins:[{id:"notes",versions:[{id:listVersion,active:true}],...(listVersion === "v1" ? {problem:{code:"crashed",message:"중단됨",at:1,revision:"a"}} : {})}]};
                }
                if (action === "pluginOpen") {
                    openCount++;
                    if (openCount === 1) throw new RequestError("crashed","중단됨",undefined,{kind:"state"});
                    return {html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"화면",address:"http://localhost/v1"};
                }
                if (action === "pluginChange") throw new RequestError("unconfirmed","확인 필요",undefined,{kind:"unsure"});
                if (action === "pluginOutcome") {
                    outcomeCount++;
                    throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((events,fn) => { if (events.includes("plugin.changed")) onPluginChanged = () => fn([{type:"plugin.changed",sequence:1,at:1}],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;

        const {mountPluginView} = await import("../../web/plugins/view.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"notes",view:"main",title:"화면"},{project:"p0"});
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(50);
        expect(openCount).toBe(1);

        // plugins #2: pluginList now succeeds -> records baseline version WITHOUT spurious 2nd pluginOpen!
        failList = false;
        onPluginChanged?.();
        await vi.advanceTimersByTimeAsync(50);
        expect(openCount).toBe(1);

        // Real version bump v1 -> v2 DOES trigger reload (openCount becomes 2)!
        listVersion = "v2";
        onPluginChanged?.();
        await vi.advanceTimersByTimeAsync(50);
        expect(openCount).toBe(2);

        // plugins #1: trigger pluginChange -> unconfirmed -> offline pluginOutcome polling -> dispose() stops polling cleanly!
        const iframe = root.querySelector("iframe") as unknown as StandInElement & {contentWindow?: object};
        const fakeWin = {postMessage:vi.fn()};
        iframe.contentWindow = fakeWin;
        postFromFrame?.({source:fakeWin,origin:"http://localhost",data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"write",arguments:{}}}} as unknown as MessageEvent);
        await vi.advanceTimersByTimeAsync(50);
        expect(outcomeCount).toBeGreaterThanOrEqual(1);
        const countAtDispose = outcomeCount;
        panel.dispose();
        await vi.advanceTimersByTimeAsync(5000);
        expect(outcomeCount).toBe(countAtDispose);
    });

    it("integrations #3, #4 & #5: choice error clears on change, takeOver clears preview & drops late reply, and watch delete updates immediately", async () => {
        const {body} = setupDom();
        let releaseReload!: () => void;
        let holdState = false;
        let previewCount = 0;
        let releaseLatePreview!: () => void;
        const baseState = {
            kinds:[{kind:"kit/choice",title:"ChoicePlugin",tracker:true,provider:false,settings:[{key:"mode",title:"모드",type:"choice",choices:["a","b"]}]}],
            connections:[
                {id:"j",kind:"jira-cloud",name:"Jira",baseUrl:"https://j.example",token:true,tracks:true,provides:false},
                {id:"c-choice",kind:"kit/choice",name:"ChoiceConn",settings:{mode:"a"},secrets:[],tracks:true,provides:false},
            ],
            watches:[
                {id:"w1",connection:"j",query:"project = ONE",every:5,enabled:true},
                {id:"w2",connection:"j",query:"project = TWO",every:5,enabled:true},
            ],
            records:[],
            mapping:{revision:1,solutionField:"labels",cycleField:"cycle",runtime:"claude",environment:"local",profile:"default",solutions:[]},
            limit:2,
        };
        let stateNow = baseState;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return holdState ? new Promise(res => { releaseReload = () => res(stateNow); }) : stateNow;
                if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[]}]};
                if (action === "integrationIssues") return {issues:[{key:"ONE-1",title:"이슈1",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true};
                if (action === "integrationWatchRemove") return {};
                if (action === "integrationConnectionSave") throw new RequestError("bad-choice","잘못된 모드입니다.",{field:"settings.mode"},{kind:"input"});
                if (action === "integrationPreview") {
                    previewCount++;
                    if (previewCount === 1) return {samples:[{solution:["s1"],cycle:["c1"],decision:{state:"waiting",explanation:["초기 미리보기 결과"]}}],issues:[]};
                    return new Promise(res => { releaseLatePreview = () => res({samples:[{solution:["s2"],cycle:["c2"],decision:{state:"waiting",explanation:["지연된 결과"]}}],issues:[]}); });
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountIntegrations(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => b.textContent === "조건 삭제")).toBe(true));

        // integrations #5: hold reload after watch delete -> form immediately switches from ONE to TWO before reload finishes!
        holdState = true;
        stateNow = {...baseState,watches:[baseState.watches[1]]};
        (root.querySelectorAll("button").find(b => b.textContent === "조건 삭제")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(releaseReload).toBeDefined());
        const queryInput = root.querySelectorAll("textarea").find(i => (i as unknown as {value: string}).value === "project = TWO");
        expect(queryInput).toBeTruthy();
        expect(root.textContent).not.toContain("연결된 이슈 서비스가 없습니다.");
        holdState = false;
        releaseReload();
        await settle();

        // integrations #3: open 연결 tab, edit ChoiceConn, fail save with settings.mode field error -> dispatching change on choice select clears error!
        const clickBtn = (el: StandInElement) => (el as unknown as {click(): void}).click();
        clickBtn(root.querySelectorAll("button").find(b => b.textContent === "연결")!);
        await waitUntil(() => expect(root.all.find(e => e.dataset.key === "edit:c-choice")).toBeTruthy());
        clickBtn(root.all.find(e => e.dataset.key === "edit:c-choice")!);
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => b.textContent === "저장")).toBe(true));
        clickBtn(root.querySelectorAll("button").find(b => b.textContent === "저장")!);
        await waitUntil(() => expect(root.textContent).toContain("잘못된 모드입니다."));
        const modeField = root.all.find(e => e.textContent.includes("잘못된 모드입니다.") && e.className.includes("ui-field"))!;
        const modeSelect = modeField.querySelector(".ui-select")!;
        // Simulate select() bubbling change event up to field container:
        const chEv = new Event("change",{bubbles:true});
        Object.defineProperty(chEv,"target",{value:modeSelect});
        modeField.dispatchEvent(chEv);
        expect(root.textContent).not.toContain("잘못된 모드입니다.");

        // integrations #4: open 솔루션 매핑 tab -> run preview 1 (shows result) -> start held preview 2 -> click 되돌리기 (takeOver) -> result clears & late preview 2 is dropped!
        clickBtn(root.querySelectorAll("button").find(b => b.textContent === "솔루션 매핑")!);
        await waitUntil(() => expect(root.all.find(e => e.dataset.key === "preview-values")).toBeTruthy());
        clickBtn(root.all.find(e => e.dataset.key === "preview-values")!);
        await waitUntil(() => expect(root.textContent).toContain("초기 미리보기 결과"));
        clickBtn(root.all.find(e => e.dataset.key === "preview-values")!);
        await waitUntil(() => expect(releaseLatePreview).toBeDefined());
        clickBtn(root.all.find(e => e.dataset.key === "undo-mapping")!);
        expect(root.textContent).not.toContain("초기 미리보기 결과");
        releaseLatePreview();
        await settle();
        expect(root.textContent).not.toContain("지연된 결과");
        panel.dispose();
    });

    it("tasks #1 & #2: step tick and menu mutation serialize with latest revision, delete drops row immediately, and focus moves to 작업 heading", async () => {
        const {body} = setupDom();
        let t1 = {id:"t1",project:"p",title:"작업 1",revision:1,state:"doing",steps:[{id:"s1",title:"하나",done:false}],changed:1,log:[],pieces:[],shown:{state:"doing"}};
        const t2 = {id:"t2",project:"p",title:"작업 2",revision:1,state:"doing",steps:[],changed:2,log:[],pieces:[],shown:{state:"doing"}};
        const opened: unknown[] = [];
        let holdList = false;
        let releaseStep!: () => void;
        const taskUpdateRevs: number[] = [];
        const app: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "taskList") return holdList ? new Promise(() => undefined) : {tasks:[t1,t2]};
                if (action === "taskRead") return {task:t1};
                if (action === "taskChange") {
                    const rev = (params as {revision?: number})?.revision ?? 0;
                    taskUpdateRevs.push(rev);
                    if ((params as {steps?: unknown[]})?.steps) {
                        return new Promise(res => {
                            releaseStep = () => {
                                t1 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true}]};
                                res({task:t1});
                            };
                        });
                    }
                    t1 = {...t1,revision:rev + 1,state:"done"};
                    return {task:t1};
                }
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "inboxList") return {notices:[]};
                if (action === "boardOf") return {};
                if (action === "sessionList") return {sessions:[]};
                if (action === "taskRemove") return {};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn((...args: unknown[]) => { opened.push(args); }),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountTasks(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await waitUntil(() => expect(root.all.find(e => e.dataset.key === "task-t1")).toBeTruthy());

        panel.setScope?.({task:"t1"});
        await waitUntil(() => expect(root.querySelectorAll("h2").some(h => h.textContent === "작업 1")).toBe(true));

        // tasks #1: tick step s1 (holds revision:1 taskUpdate) -> while in flight, click menu "완료로 표시" -> must queue behind step tick and send revision:2!
        const stepBox = root.all.find(e => e.dataset.key === "step-s1")! as unknown as StandInElement & {checked: boolean};
        stepBox.checked = true;
        stepBox.dispatchEvent(new Event("change",{bubbles:true}));
        await waitUntil(() => expect(releaseStep).toBeDefined());
        expect(taskUpdateRevs).toEqual([1]);

        const menuBtn = root.querySelectorAll("button").find(b => b.getAttribute("aria-label") === "작업 메뉴")! as unknown as StandInElement & {click(): void};
        menuBtn.focus();
        menuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "완료로 표시")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "완료로 표시")! as unknown as {click(): void}).click();
        await settle();
        // Menu mutation MUST wait until step tick finishes!
        expect(taskUpdateRevs).toEqual([1]);
        releaseStep();
        await waitUntil(() => expect(taskUpdateRevs).toEqual([1,2]));
        await waitUntil(() => expect(menuBtn.getAttribute("aria-busy")).toBeNull());

        // tasks #2: open menu & click 삭제 -> drops cached t1 immediately before taskList refresh and restores focus onto 작업 heading (not body)!
        holdList = true;
        menuBtn.focus();
        menuBtn.click();
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "삭제")).toBe(true));
        (body.querySelectorAll("button").find(b => b.textContent === "삭제")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(opened.length).toBeGreaterThanOrEqual(1));

        panel.setScope?.({});
        expect(root.all.find(e => e.dataset.key === "task-t1")).toBeUndefined();
        expect(root.all.find(e => e.dataset.key === "task-t2")).toBeTruthy();
        const heading = root.querySelectorAll("h2").find(h => h.textContent === "작업");
        expect(document.activeElement).toBe(heading);
        panel.dispose();
    });
});
