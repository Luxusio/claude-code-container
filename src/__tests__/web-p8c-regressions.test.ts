import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mount as mountAccounts } from "../../web/accounts/panel.js";
import { flowView } from "../../web/automation/flow.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { mount as mountAutomation } from "../../web/automation/panel.js";
import { begin as beginWork } from "../../web/automation/work.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { mount as mountIntegrations } from "../../web/integrations/panel.js";
import { mount as mountTasks } from "../../web/tasks/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

type ControlEl = StandInElement & {
    value: string;
    type: string;
    checked: boolean;
    disabled?: boolean;
    validity: {badInput: boolean};
    checkVisibility: () => boolean;
    click: () => void;
};
const asCtrl = (el: StandInElement) => el as unknown as ControlEl;
const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 1500) {
    const end = Date.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (Date.now() >= end) throw err; await new Promise(r => setTimeout(r,20)); }
    }
}

function setupDom() {
    standInPage();
    (document as unknown as {removeEventListener?: unknown}).removeEventListener = vi.fn();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("SVGElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800}));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    const enhance = (el: StandInElement): StandInElement => {
        const ctrl = asCtrl(el);
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...names(),...m].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"ariaLabel",{
            get() { return el.getAttribute("aria-label") ?? ""; },
            set(v: string) { if (v) el.setAttribute("aria-label",v); else el.removeAttribute("aria-label"); },
            configurable:true,
        });
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                const body = inPage(document.body);
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        ctrl.value = "";
        ctrl.validity = {badInput:false};
        ctrl.checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        ctrl.click = () => {
            if (ctrl.disabled) return;
            if (el.tag === "input" && ctrl.type === "checkbox") {
                ctrl.checked = !ctrl.checked;
                el.dispatchEvent(new Event("change",{bubbles:true}));
                return;
            }
            const ev = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            const pop = (el as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (!ev.defaultPrevented && pop) {
                if (!inPage(document.body).contains(pop)) el.after(pop);
                pop.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
                pop.showPopover();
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
        let popOpen = false, dlgOpen = false;
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(el,ev);
            return res;
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {scrollTo: () => void}).scrollTo = vi.fn();
        (el as unknown as {showPopover: () => void}).showPopover = () => { popOpen = true; };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { popOpen = false; };
        Object.defineProperty(el,"open",{get:() => dlgOpen,set(v: boolean) { dlgOpen = v; },configurable:true});
        (el as unknown as {showModal: () => void}).showModal = () => { dlgOpen = true; el.setAttribute("open",""); };
        (el as unknown as {close: () => void}).close = () => { dlgOpen = false; el.removeAttribute("open"); el.dispatchEvent(new Event("close")); };
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        const origInsertBefore = el.insertBefore.bind(el);
        el.insertBefore = (node: StandInElement, next: StandInElement | null) => {
            const oldParent = (node as unknown as {parent?: StandInElement}).parent;
            if (oldParent && oldParent !== el) oldParent.children = oldParent.children.filter(c => c !== node);
            return origInsertBefore(node,next);
        };
        const origAppend = el.append.bind(el);
        el.append = (...nodes: (StandInElement | string)[]) => {
            for (const n of nodes) if (typeof n !== "string") {
                const oldParent = (n as unknown as {parent?: StandInElement}).parent;
                if (oldParent && oldParent !== el) oldParent.children = oldParent.children.filter(c => c !== n);
            }
            origAppend(...nodes);
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel?: string) => sel === ":popover-open" ? popOpen : origMatches(sel ?? "");
        const origQ = el.querySelector.bind(el);
        el.querySelector = (sel: string) => {
            if (sel === ".ui-menu:popover-open") return el.all.find(e => e.className.includes("ui-menu") && e.matches(":popover-open")) ?? null;
            const m = /^\[data-key="([^"]+)"\]$/.exec(sel);
            if (m) return el.all.find(e => e !== el && e.dataset.key === m[1]) ?? null;
            return origQ(sel);
        };
        el.querySelectorAll = (sel: string) => {
            const parts = sel.split(",").map(s => s.trim());
            return el.all.filter(e => e !== el && parts.some(p => p.startsWith(".") ? e.className.split(" ").includes(p.slice(1)) : e.tag === p));
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:100,bottom:30,width:100,height:30,x:0,y:0,toJSON() {}} as DOMRect);
        return el;
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    (document as unknown as {createElementNS: (ns: string, tag: string) => HTMLElement}).createElementNS = (_ns: string, tag: string) => enhance(new StandInElement(tag)) as unknown as HTMLElement;
    enhance(inPage(document.body));
}

describe("Pass-8 Wave P8-C regressions", () => {
    beforeEach(() => setupDom());
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("tasks #1: clears and hides live banner when shown task is deleted or missing", async () => {
        const eventCbs: ((events: {type: string}[], gap?: boolean) => void)[] = [];
        let taskPresent = true;
        const t1 = {id:"t1",project:"p1",title:"라이브 작업",state:"running",revision:1,changed:1,session:"s1",steps:[],log:[],shown:{state:"doing"},evidence:[],pieces:[]};
        setPage({
            store:{
                on:() => () => undefined,
                projects:() => [{id:"p1",name:"가게",checkouts:[]}],
                project:() => ({id:"p1",name:"가게",checkouts:[]}),
                sessions:() => [{id:"s1",project:"p1",title:"세션",state:"running",refs:{runtime:"claude",environment:"local"}}],
                session:() => ({id:"s1",project:"p1",title:"세션",state:"running",refs:{runtime:"claude",environment:"local"}}),
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
                if (action === "sessionList") return {sessions:[{id:"s1",project:"p1",title:"세션",state:"running",refs:{runtime:"claude",environment:"local"}}]};
                if (action === "taskList") return {tasks:taskPresent ? [t1] : []};
                if (action === "taskRead") return {task:taskPresent ? t1 : undefined};
                if (action === "liveList") return {screens:[{title:"앱",address:"http://127.0.0.1:3000"}]};
                if (action === "inboxList") return {notices:[]};
                if (action === "boardOf") return {};
                return {};
            }),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_types: string[], cb: (events: {type: string}[], gap?: boolean) => void) => { eventCbs.push(cb); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountTasks(root as unknown as HTMLElement,app,{task:"t1"});
        panel.setVisible(true);
        await waitUntil(() => expect(root.textContent).toContain("라이브 작업"));
        // Trigger session event so screens reader picks up liveList on the loaded task:
        for (const cb of eventCbs) cb([{type:"session.started"}],false);
        await waitUntil(() => expect(app.request).toHaveBeenCalledWith("liveList",expect.anything(),expect.anything()));
        await waitUntil(() => expect(root.all.some(e => e.className.includes("item-live") && !e.hidden)).toBe(true));

        // Delete task remotely -> drawAll({}) clears and hides the live banner so stale links never linger!
        taskPresent = false;
        for (const cb of eventCbs) cb([{type:"task.changed"}],false);
        await waitUntil(() => expect(root.textContent).toContain("삭제된 작업입니다"));
        const liveEl = root.all.find(e => e.className.includes("item-live"))!;
        expect(liveEl.hidden).toBe(true);
        expect(liveEl.textContent).toBe("");
        panel.dispose();
    });

    it("automation #1 & #2: preserves run in runs view on remote rule edit, exposes project:true for inProject steps, and blocks missing project on git.summary/code grants", async () => {
        // #2a: Real behavioral check — createAutomations().describe() marks inProject steps with project:true and leaves non-project steps without it:
        const home = temporaryHome();
        vi.stubEnv("HOME",home);
        mkdirSync(join(home,"app"));
        const projects = nativeProjects();
        projects.open(join(home,"app"));
        const plugins = localRegistry();
        plugins.registerBuiltin("fake","1",{steps:[{id:"fake/write",title:"외부",effect:"write",input:{type:"object"},output:{type:"object"},execute:async () => ({output:{}})}]});
        const server = createAutomations({
            projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,
            events:createEvents(() => 1000,vi.fn()),origin:() => "",report:vi.fn(),
            sessions:{list:async () => ({sessions:[]}),start:async () => { throw new Error("unused"); }} as never,
            services:{contributions:plugins as never,inbox:{raise:() => "",close:() => undefined,onAnswer:() => undefined}},
        },() => 1000);
        try {
            const described = server.describe();
            const byId = new Map(described.operations.map(o => [o.id,o]));
            expect(byId.get("git.summary")?.project).toBe(true);
            expect(byId.get("git.push")?.project).toBe(true);
            expect(byId.get("session.delegate")?.project).toBe(true);
            expect(byId.get("fake/write")?.project).toBeUndefined();
            expect(byId.get("code")?.project).toBeUndefined();
        } finally {
            server.stop();
            await server.engine.idle();
            vi.unstubAllEnvs();
            rmSync(home,{recursive:true,force:true});
        }

        // #2b: flowView missingPlace & tryBlocked detect non-delegate project-requiring steps (git.summary) AND code step grants!
        const catalog: Catalog = {
            operations:[
                {id:"git.summary",title:"Git 요약",effect:"read",input:{},output:{},project:true},
                {id:"code",title:"코드",effect:"write",input:{},output:{}},
                {id:"note",title:"메모",effect:"read",input:{},output:{}},
            ],
            triggers:[{id:"schedule",title:"정해진 시각",output:{}},{id:"manual",title:"직접",output:{}}],
            events:[],codeError:null,
        };
        const makeFlow = (def: Definition) => {
            const bar = inPage(document.createElement("div"));
            const w = beginWork({name:"규칙",project:undefined,draft:def});
            const v = flowView(w,bar as unknown as HTMLElement,{
                catalog,projects:[{id:"p1",name:"가게"}],choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
                crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,
                ran:() => false,skills:async () => [],moved:() => undefined,open:() => undefined,
                advanced:() => undefined,history:() => undefined,preview:() => undefined,
                keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
                calm:fn => fn(),failed:() => undefined,
            });
            return {bar,v};
        };

        // Schedule trigger + git.summary without project -> "켜기" blocked with "프로젝트를 고르세요."!
        const schedGit = makeFlow({trigger:{type:"schedule",settings:{}},limit:1,steps:[{id:"s1",type:"git.summary",input:{}}]});
        const enableBtn = schedGit.bar.all.find(e => e.tag === "button" && e.textContent === "켜기")!;
        expect(enableBtn.getAttribute("aria-disabled")).toBe("true");
        schedGit.v.dispose();

        // Manual trigger + code step with grants:["git.summary"] without project -> "한 번 실행해 보기" blocked, "켜기" allowed!
        const manualCode = makeFlow({trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"s1",type:"code",grants:["git.summary"],input:{code:"return 1"}}]});
        const tryBtn = manualCode.bar.all.find(e => e.tag === "button" && e.textContent === "한 번 실행해 보기")!;
        const onBtn = manualCode.bar.all.find(e => e.tag === "button" && e.textContent === "켜기")!;
        expect(tryBtn.getAttribute("aria-disabled")).toBe("true");
        expect(onBtn.getAttribute("aria-disabled")).not.toBe("true");
        manualCode.v.dispose();

        // #1: Remote rename/edit of rule R while viewing run detail in "runs" tab keeps run detail open!
        const autoEvents: (() => void)[] = [];
        let ruleRev = 1, ruleName = "원래 이름";
        const baseRule = () => ({
            id:"r1",name:ruleName,revision:ruleRev,enabled:true,active:1,problems:[],unread:[],
            definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"s1",type:"note",input:{}}]},
        });
        const runDetail = {id:"run-1",rule:"r1",status:"done",createdAt:100,endedAt:200,event:{},steps:[]};
        setPage({
            store:{on:() => () => undefined,projects:() => [{id:"p1",name:"가게",checkouts:[]}],sessions:() => [],session:() => undefined},
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        const autoApp = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") return catalog;
                if (action === "automationList") return {rules:[{id:"r1",name:ruleName,enabled:true,changed:false,open:0,failed:0,last:{id:"run-1",at:100,status:"done"}}]};
                if (action === "automationRead") return baseRule();
                if (action === "automationRuns") return {runs:[runDetail]};
                if (action === "automationRun") return runDetail;
                if (action === "projectList") return {projects:[]};
                if (action === "automationPrepared") return {items:[]};
                if (action === "accountList") return {accounts:[],profiles:[],logins:[],real:[]};
                if (action === "integrationState") return {connections:[],kinds:[],mapping:{solutions:[],fields:[]},watches:[],records:[],limit:1,revision:1};
                if (action === "environmentList") return {environments:[],profiles:[],standard:{environment:"local"},project:null,effective:{environment:"local"}};
                if (action === "repositoryList") return {repositories:[]};
                if (action === "pageConfig") return {defaultTool:"claude"};
                return {};
            }),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(autoApp.request),told:false}),
            onEvents:(_types: string[], cb: () => void) => { autoEvents.push(cb); return () => undefined; },
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountAutomation(root as unknown as HTMLElement,autoApp,{automation:"r1"});
        panel.setVisible(true);
        await waitUntil(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "실행 기록")).toBe(true));
        asCtrl(root.all.find(e => e.tag === "button" && e.textContent === "실행 기록")!).click();
        await waitUntil(() => expect(root.all.some(e => e.tag === "button" && e.textContent.includes("완료"))).toBe(true));
        asCtrl(root.all.find(e => e.tag === "button" && e.textContent.includes("완료"))!).click();
        await waitUntil(() => expect(autoApp.request).toHaveBeenCalledWith("automationRun",{run:"run-1"}));

        // Remote edit bumps rule revision -> automationRead returns rev 2 -> run detail ("run-1") MUST stay open without clearing run!
        ruleRev = 2;
        ruleName = "바뀐 이름";
        for (const cb of autoEvents) cb();
        await waitUntil(() => expect(root.textContent).toContain("바뀐 이름"));
        await settle();
        expect(root.textContent).toContain("run-1");
        expect(root.all.some(e => e.tag === "button" && e.textContent.includes("← 목록"))).toBe(true);
        panel.dispose();
    });

    it("accounts #1: '새 프로필에 로그인' (add with apart=true) skips default even when default has no login for that runtime", async () => {
        const applied: unknown[] = [];
        const started: unknown[] = [];
        const app = {
            request:vi.fn(async (action: string, params?: unknown) => {
                if (action === "accountList") {
                    return {
                        real:[{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true}],
                        accounts:[{id:"a1",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"changed"}}],
                        logins:[],
                        profiles:[{name:"default",accounts:[]},{name:"work",accounts:["a1"],blocked:{claude:{reason:"changed"}}}],
                    };
                }
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
                if (action === "environmentList") return {
                    environments:[{id:"local",title:"이 컴퓨터",source:"ccc",prepares:false},{id:"docker",title:"Docker",source:"ccc",prepares:true}],
                    standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"},profiles:["default","work"],
                };
                if (action === "environmentReady") return {ready:true};
                if (action === "environmentState") return {container:{state:"running",id:"c",kept:true},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null};
                if (action === "accountPreview") return {effects:[],stamp:"st1"};
                if (action === "accountApply") { applied.push(params); return {}; }
                if (action === "sessionStart") { started.push(params); return {id:"s-login",project:"p1",title:"로그인",state:"running",source:"ccc",refs:{runtime:"claude",environment:"docker",profile:"claude-2",cwdRef:"c1"}}; }
                return {};
            }),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;
        setPage({
            store:{on:() => () => undefined,projects:() => [],sessions:() => [],session:() => undefined,add:vi.fn(),loadSessions:vi.fn(async () => undefined)},
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined,request:app.request},
            terminal:{client:"c"},
        } as never);

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountAccounts(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await waitUntil(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "새 프로필에 로그인")).toBe(true));

        // Click "새 프로필에 로그인" (default has NO claude login, yet apart=true MUST pick claude-2, NOT default!):
        root.all.find(e => e.tag === "button" && e.textContent === "새 프로필에 로그인")!.press();
        await waitUntil(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && e.getAttribute("open") !== null)).toBe(true));
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog" && e.getAttribute("open") !== null)!;
        expect(dlg.textContent).toContain("프로필 claude-2");
        const submitBtn = dlg.all.find(e => e.tag === "button" && e.textContent === "로그인 화면 열기")!;
        asCtrl(submitBtn).click();
        await waitUntil(() => {
            expect(app.failed).not.toHaveBeenCalled();
            expect(started.length).toBe(1);
        });
        expect(applied).toContainEqual({change:{kind:"create",profile:"claude-2"},stamp:"st1",requestId:expect.any(String)});
        expect(started[0]).toMatchObject({profile:"claude-2",runtime:"claude"});
        panel.dispose();
    });

    it("projects #1 & #2: progress reader does not abort slow post-completion environmentState refresh, and open profile dropdown handles null/local safely", async () => {
        vi.useFakeTimers();
        try {
            let stateCalls = 0, abortedStates = 0;
            let resolveSlowState!: (v: unknown) => void;
            let rejectSlowState!: (e: Error) => void;
            let opRunning = true;
            let envList = {
                environments:[{id:"local",title:"이 컴퓨터",source:"ccc",prepares:false},{id:"docker",title:"Docker",source:"ccc",prepares:true}],
                standard:{environment:"docker",profile:"default"},
                project:{environment:"docker",profile:"default"} as {environment: string; profile?: string | null} | null,
                effective:{environment:"docker",profile:"default"},
                profiles:["default","work"],
            };
            const chooses: unknown[] = [];
            const envEvents: ((events: {type: string}[], gap?: boolean) => void)[] = [];
            setPage({
                store:{on:() => () => undefined,projects:() => [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}],sessions:() => [],session:() => undefined},
                connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
            } as never);
            const app = {
                request:vi.fn(async (action: string, params?: unknown, signal?: AbortSignal) => {
                    if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
                    if (action === "environmentList") return envList;
                    if (action === "environmentLeft") return {containers:[]};
                    if (action === "environmentOperation") return {operation:opRunning ? {id:"op1",action:"prepare",state:"running",phase:"build"} : {id:"op1",action:"prepare",state:"done",phase:"done"}};
                    if (action === "environmentState") {
                        stateCalls++;
                        if (stateCalls === 1) return {container:{state:"stopped",id:"c",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:{id:"op1",action:"prepare",state:"running",phase:"build"}};
                        return new Promise((resolve,reject) => {
                            resolveSlowState = resolve;
                            rejectSlowState = reject;
                            signal?.addEventListener("abort",() => { abortedStates++; reject(new DOMException("aborted","AbortError")); },{once:true});
                        });
                    }
                    if (action === "environmentChoose") { chooses.push(params); return {}; }
                    return {};
                }),
                change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
                onEvents:(_types: string[], cb: (events: {type: string}[], gap?: boolean) => void) => { envEvents.push(cb); return () => undefined; },
                failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
            } as unknown as App;

            const root = inPage(document.createElement("div"));
            inPage(document.body).append(root);
            const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"p1"});
            panel.setVisible(true);
            await vi.advanceTimersByTimeAsync(50);
            expect(stateCalls).toBe(1);

            // Operation finishes -> progress poll triggers states.refresh() (which takes >3s!).
            // Next 1s progress polls MUST NOT abort that in-flight environmentState!
            opRunning = false;
            await vi.advanceTimersByTimeAsync(1100);
            expect(stateCalls).toBe(2);
            await vi.advanceTimersByTimeAsync(3500);
            expect(stateCalls).toBe(2);
            expect(abortedStates).toBe(0);

            // If that post-completion environmentState transiently fails, endingRefresh clears and the NEXT 1s progress poll MUST retry it (never stuck running)!
            rejectSlowState(new RequestError("offline","끊김",undefined,{kind:"outside"}));
            await vi.advanceTimersByTimeAsync(1100);
            expect(stateCalls).toBe(3);
            expect(abortedStates).toBe(0);
            resolveSlowState({container:{state:"running",id:"c",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null});
            await vi.advanceTimersByTimeAsync(50);

            // #2: Open project profile dropdown while offered.project is externally cleared to null -> clicking option must NOT throw TypeError or call environmentChoose!
            const ownProfile = root.all.find(e => e.dataset.key === "own-profile")!;
            asCtrl(ownProfile).click();
            expect(ownProfile.getAttribute("aria-expanded")).toBe("true");
            envList = {...envList,project:null};
            for (const cb of envEvents) cb([{type:"environment.chosen"}],false);
            await vi.advanceTimersByTimeAsync(250);
            const workOpt = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent === "work")!;
            expect(() => asCtrl(workOpt).click()).not.toThrow();
            await vi.advanceTimersByTimeAsync(50);
            expect(chooses).toEqual([]);
            panel.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it("plugins/integrations #1, #2, #3: issues tab does not hijack selection when hidden during reload, preserves badInput interval, and skips search when deleted watch falls back to new", async () => {
        const w1 = {id:"w1",connection:"c1",query:"project = ONE",everySeconds:300,enabled:true,autoStart:false};
        const w2 = {id:"w2",connection:"c1",query:"project = TWO",everySeconds:300,enabled:true,autoStart:false};
        let watches = [w1,w2];
        let releaseReload!: (v: unknown) => void;
        let holdNextState = false;
        let issuesCalls = 0;
        const selectSpy = vi.fn(), saySpy = vi.fn();
        const makeState = () => ({
            connections:[
                {id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://j.example",token:true,tracks:true,settings:{},saved:[]},
                {id:"c2",kind:"jira-cloud",name:"두 번째 Jira",baseUrl:"https://j2.example",token:true,tracks:true,settings:{},saved:[]},
            ],
            kinds:[],mapping:{solutions:[],fields:[]},watches,records:[],limit:3,revision:1,
        });
        setPage({
            store:{on:() => () => undefined,projects:() => [{id:"p1",name:"가게",checkouts:[]}],sessions:() => [],session:() => undefined},
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        let confirmResolve!: (v: boolean) => void;
        const igEvents: ((events: {type: string}[], gap?: boolean) => void)[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") {
                    if (holdNextState) { holdNextState = false; return new Promise(r => { releaseReload = r; }); }
                    return makeState();
                }
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
                if (action === "integrationIssues") {
                    issuesCalls++;
                    return {issues:[{key:"BUG-1",title:"테스트",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true};
                }
                if (action === "integrationIssueStart") return {id:"rec1",connection:"c1",key:"BUG-1",state:"started",plan:{project:"p1"},session:"s-bug",at:1};
                return {};
            }),
            change:async ({run}: {run: (send: unknown) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_types: string[], cb: (events: {type: string}[], gap?: boolean) => void) => { igEvents.push(cb); return () => undefined; },failed:vi.fn(),say:saySpy,open:vi.fn(),select:selectSpy,
            confirm:vi.fn(() => new Promise<boolean>(r => { confirmResolve = r; })),
        } as unknown as App;

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountIntegrations(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("BUG-1"));

        // #1: Start BUG-1 -> hide panel during await host.reload() -> must NOT hijack navigation via app.select, announces via app.say instead!
        holdNextState = true;
        const startBtn = root.all.find(e => e.tag === "button" && e.textContent === "시작")!;
        startBtn.press();
        await vi.waitFor(() => expect(releaseReload).toBeTypeOf("function"));
        panel.setVisible(false);
        releaseReload(makeState());
        await settle();
        expect(selectSpy).not.toHaveBeenCalled();
        expect(saySpy).toHaveBeenCalledWith("BUG-1 이슈: 세션을 시작했습니다.");
        panel.setVisible(true);
        await settle();

        // #2: Typing badInput into "확인 간격 (분)" survives drawForm() redraw (same DOM node kept) and blocks save!
        const everyInput = root.all.find(e => e.dataset.key === "watch-every")!;
        asCtrl(everyInput).validity = {badInput:true};
        (everyInput as unknown as {oninput?: () => void}).oninput?.();
        const saveWatchBtn = root.all.find(e => e.tag === "button" && e.textContent === "조건 저장")!;
        saveWatchBtn.press();
        expect(root.textContent).toContain("0.5분에서 1440분 사이로 입력하세요.");
        // Trigger a real drawForm() redraw via switching connection select to c2 -> same badInput DOM node & error message MUST survive!
        const connSel = root.all.find(e => e.className.includes("ui-select") && e.dataset.key !== "watch")!;
        asCtrl(connSel).click();
        const c2Opt = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent === "두 번째 Jira")!;
        asCtrl(c2Opt).click();
        await settle();
        expect(connSel.textContent).not.toBe("");
        const beforeCount = (app.request as ReturnType<typeof vi.fn>).mock.calls.filter(([a]) => a === "integrationWatchSave").length;
        expect(beforeCount).toBe(0);
        expect(root.all.find(e => e.dataset.key === "watch-every")).toBe(everyInput);
        expect(root.textContent).toContain("0.5분에서 1440분 사이로 입력하세요.");

        // #3: Switch condition dropdown to w2 while dirty -> while confirm dialog is open, w2 is deleted from state -> confirm discard -> must NOT run search()!
        const condSel = root.all.find(e => e.dataset.key === "watch")!;
        asCtrl(condSel).click();
        const w2Opt = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent.includes("project = TWO"))!;
        const issuesBeforeSwitch = issuesCalls;
        asCtrl(w2Opt).click();
        await vi.waitFor(() => expect(confirmResolve).toBeTypeOf("function"),{timeout:2000});
        watches = [w1];
        // Trigger background state refresh removing w2 before user confirms discard:
        for (const cb of igEvents) cb([{type:"integration.changed"}],false);
        await settle();
        confirmResolve(true);
        await settle();
        expect(issuesCalls).toBe(issuesBeforeSwitch);
        panel.dispose();
    });
});
