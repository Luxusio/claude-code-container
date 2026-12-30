import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mount as mountAccounts } from "../../web/accounts/panel.js";
import { visualEditor } from "../../web/automation/editor.js";
import { flowView } from "../../web/automation/flow.js";
import { workHead } from "../../web/automation/head.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { begin as beginWork } from "../../web/automation/work.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { mount as mountIntegrations } from "../../web/integrations/panel.js";
import { mount as mountPlugins } from "../../web/plugins/panel.js";
import type { List as PluginList, Plugin } from "../../web/plugins/model.js";
import { mount as mountTasks } from "../../web/tasks/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

type ControlEl = StandInElement & {
    value: string;
    type: string;
    name?: string;
    checked: boolean;
    disabled?: boolean;
    tabIndex: number;
    validity: {badInput: boolean};
    scrollIntoView: () => void;
    checkVisibility: () => boolean;
    click: () => void;
};
const asCtrl = (el: StandInElement) => el as unknown as ControlEl;
const click = (el: StandInElement) => asCtrl(el).click();
const settle = () => new Promise(r => setTimeout(r,20));

function setupDom() {
    standInPage();
    (document as unknown as {removeEventListener: () => void}).removeEventListener = vi.fn();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("SVGElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
    vi.stubGlobal("location",{origin:"http://localhost:3000",pathname:"/",hash:"#v/home"});
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    const enhance = (nodeEl: StandInElement): StandInElement => {
        const ctrl = asCtrl(nodeEl);
        Object.defineProperty(nodeEl,"classList",{get() {
            const names = () => (nodeEl.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { nodeEl.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { nodeEl.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    nodeEl.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(nodeEl,"ariaLabel",{
            get() { return nodeEl.getAttribute("aria-label") ?? ""; },
            set(v: string) { if (v) nodeEl.setAttribute("aria-label",v); else nodeEl.removeAttribute("aria-label"); },
            configurable:true,
        });
        Object.defineProperty(nodeEl,"isConnected",{
            get() {
                let cur: StandInElement | undefined = nodeEl;
                const body = inPage(document.body);
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() { /* derived from ancestor chain */ },
            configurable:true,
        });
        (nodeEl.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        ctrl.value = "";
        ctrl.validity = {badInput:false};
        ctrl.scrollIntoView = vi.fn();
        (nodeEl as unknown as {scrollTo: () => void}).scrollTo = vi.fn();
        ctrl.checkVisibility = () => {
            let cur: StandInElement | undefined = nodeEl;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        let open = false;
        nodeEl.showPopover = () => { open = true; };
        nodeEl.hidePopover = () => { open = false; };
        let dialogOpen = false;
        Object.defineProperty(nodeEl,"open",{get:() => dialogOpen,set(v: boolean) { dialogOpen = v; },configurable:true});
        (nodeEl as unknown as {showModal: () => void}).showModal = () => { dialogOpen = true; };
        (nodeEl as unknown as {close: () => void}).close = () => { dialogOpen = false; nodeEl.dispatchEvent(new Event("close")); };
        nodeEl.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = nodeEl; };
        const origRemove = nodeEl.remove.bind(nodeEl);
        nodeEl.remove = () => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && nodeEl.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            origRemove();
        };
        Object.defineProperty(nodeEl,"parentNode",{get:() => (nodeEl as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(nodeEl,"parentElement",{get:() => (nodeEl as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(nodeEl,"childNodes",{get:() => nodeEl.children,configurable:true});
        Object.defineProperty(nodeEl,"lastChild",{get:() => nodeEl.children.at(-1) ?? null,configurable:true});
        (nodeEl as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = nodeEl;
            nodeEl.children.unshift(...nodes);
        };
        const origInsertBefore = nodeEl.insertBefore.bind(nodeEl);
        nodeEl.insertBefore = (node: StandInElement, next: StandInElement | null) => {
            const oldParent = (node as unknown as {parent?: StandInElement}).parent;
            if (oldParent && oldParent !== nodeEl) oldParent.children = oldParent.children.filter(c => c !== node);
            node.isConnected = true;
            return origInsertBefore(node,next);
        };
        const origAppend = nodeEl.append.bind(nodeEl);
        nodeEl.append = (...nodes: (StandInElement | string)[]) => {
            for (const n of nodes) if (typeof n !== "string") {
                const oldParent = (n as unknown as {parent?: StandInElement}).parent;
                if (oldParent && oldParent !== nodeEl) oldParent.children = oldParent.children.filter(c => c !== n);
                n.isConnected = true;
            }
            origAppend(...nodes);
        };
        const origReplace = nodeEl.replaceChildren.bind(nodeEl);
        nodeEl.replaceChildren = (...items: (StandInElement | string)[]) => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && ae !== nodeEl && nodeEl.contains(ae) && !items.some(i => i instanceof StandInElement && i.contains(ae))) {
                (document as unknown as {activeElement: unknown}).activeElement = document.body;
            }
            origReplace(...items);
        };
        const origMatches = nodeEl.matches.bind(nodeEl);
        nodeEl.matches = (sel?: string) => sel === ":popover-open" ? open : origMatches(sel);
        const origDispatch = nodeEl.dispatchEvent.bind(nodeEl);
        nodeEl.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (nodeEl as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(nodeEl,ev);
            return res;
        };
        ctrl.click = () => {
            if (ctrl.disabled) return;
            if (nodeEl.tag === "input" && ctrl.type === "checkbox") {
                ctrl.checked = !ctrl.checked;
                nodeEl.dispatchEvent(new Event("change",{bubbles:true}));
                return;
            }
            const ev = new Event("click",{bubbles:true,cancelable:true});
            nodeEl.dispatchEvent(ev);
            const pop = (nodeEl as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (!ev.defaultPrevented && pop) {
                if (!inPage(document.body).contains(pop)) nodeEl.after(pop);
                pop.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
                pop.showPopover();
            }
            if (!ev.defaultPrevented && nodeEl.tag === "button" && ctrl.type === "submit") {
                let cur: StandInElement | undefined = nodeEl;
                while (cur) {
                    if (cur.tag === "form") { cur.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); break; }
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
            }
        };
        const origClosest = nodeEl.closest.bind(nodeEl);
        const origQuery = nodeEl.querySelector.bind(nodeEl);
        nodeEl.querySelector = (sel: string) => {
            const m = /^\[data-key="([^"]+)"\]$/.exec(sel);
            if (m) return nodeEl.all.find(e => e !== nodeEl && e.dataset.key === m[1]) ?? null;
            return origQuery(sel);
        };
        nodeEl.querySelectorAll = (sel: string) => {
            const parts = sel.split(",").map(s => s.trim());
            return nodeEl.all.filter(e => e !== nodeEl && parts.some(p => p.startsWith(".") ? e.className.split(" ").includes(p.slice(1)) : e.tag === p));
        };
        nodeEl.closest = (sel: string): StandInElement | null => {
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = nodeEl;
                while (cur) { if (cur.hidden) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = nodeEl;
                while (cur) { if (cur.className.split(" ").includes(sel.slice(1))) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        return nodeEl;
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    (document as unknown as {createElementNS: (ns: string, tag: string) => HTMLElement}).createElementNS = (_ns: string, tag: string) => enhance(new StandInElement(tag)) as unknown as HTMLElement;
    setPage({
        store:{on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,listed:() => "read",visits:() => 0,options:() => ({defaultTool:"claude",missing:[]}),load:async () => undefined,loadSessions:async () => undefined,loadOptions:async () => ({defaultTool:"claude",missing:[]})},
        connection:{online:() => true,onChange:() => () => undefined,file:vi.fn()},
        open:vi.fn(),newSession:vi.fn(),failed:vi.fn(),
    } as never);
}

function makeApp(request: (action: string, params?: Record<string,unknown>, signal?: AbortSignal) => Promise<unknown>) {
    const failed = vi.fn();
    const say = vi.fn();
    const open = vi.fn();
    const select = vi.fn();
    const listeners = new Set<(events: {sequence: number; at: number; type: string; project?: string}[], gap: boolean) => void>();
    const emit = (type: string, project?: string) => { for (const h of [...listeners]) h([{sequence:1,at:Date.now(),type,...(project ? {project} : {})}],false); };
    const app = {
        request:vi.fn(request),
        say,failed,open,select,
        confirm:vi.fn(async () => true),
        sessionName:() => undefined,
        onEvents:(_types: string[], handle: (events: {sequence: number; at: number; type: string; project?: string}[], gap: boolean) => void) => {
            listeners.add(handle);
            return () => { listeners.delete(handle); };
        },
        change:vi.fn(async ({run,done,shown}: {run: (send: App["request"]) => Promise<unknown>; done?: (v: unknown) => string | undefined; shown?: () => boolean}) => {
            const value = await run(app.request as unknown as App["request"]);
            const text = done?.(value);
            if (text && (!shown || !shown())) say(text);
            return {value,told:false};
        }),
    } as unknown as App;
    return {app,failed,say,open,select,emit};
}

describe("Step 4 Pass 7 Wave P7-C regressions", () => {
    beforeEach(() => setupDom());
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("tasks #1 & #2: item menu & 맡기기 use latest revision after failed taskRead, and unread projects show notice without marking open task removed", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const taskId = "00000000-0000-4000-8000-000000000001";
        const baseTask = {id:taskId,project:"q",title:"창고 작업",revision:1,state:"todo",steps:[{id:"s1",title:"하나",done:false}],changed:1,log:[],pieces:[],shown:{state:"todo"}};
        let qUnreadable = false;
        let failRead = false;
        const sentRevs: {action: string; revision: number}[] = [];
        const {app,emit} = makeApp(async (action,params) => {
            if (action === "projectList") return {projects:[{id:"p",name:"가게"},{id:"q",name:"창고"}]};
            if (action === "taskList") {
                if (params?.project === "q" && qUnreadable) throw new RequestError("state-unreadable","읽지 못했습니다.",{},{kind:"state"});
                if (qUnreadable) return {tasks:[],unread:["q"]};
                return {tasks:[baseTask]};
            }
            if (action === "taskRead") {
                if (failRead) throw new RequestError("offline","offline",{},{kind:"outside"});
                return {task:baseTask};
            }
            if (action === "taskChange") {
                sentRevs.push({action,revision:params?.revision as number});
                return {task:{...baseTask,revision:(params?.revision as number) + 1,steps:[{id:"s1",title:"하나",done:true}]}};
            }
            if (action === "taskGive") {
                sentRevs.push({action,revision:params?.revision as number});
                throw new RequestError("offline","offline",{},{kind:"outside"});
            }
            if (action === "inboxList") return {notices:[]};
            if (action === "boardOf") return {};
            if (action === "sessionList") return {sessions:[]};
            return {};
        });
        // Direct open of a task whose project is unread must surface read error (not "삭제된 작업입니다")!
        qUnreadable = true;
        const directRoot = document.createElement("div") as unknown as StandInElement;
        document.body.append(directRoot as unknown as Node);
        const directPanel = mountTasks(directRoot as unknown as HTMLElement,app,{task:taskId});
        directPanel.setVisible(true);
        await vi.waitFor(() => expect(directRoot.textContent).toContain("읽지 못했습니다."));
        expect(directRoot.textContent).not.toContain("삭제된 작업입니다");
        directPanel.dispose();

        // List with unread project shows notice banner, AND previously opened task in unread project "q" is NOT marked removed!
        qUnreadable = false;
        const panel = mountTasks(root as unknown as HTMLElement,app,{task:taskId});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("창고 작업"));
        qUnreadable = true;
        panel.setScope?.({});
        emit("task.changed");
        await vi.waitFor(() => expect(root.textContent).toContain("일부 프로젝트의 작업을 읽지 못했습니다: 창고"));
        expect(root.textContent).toContain("읽은 프로젝트에는 작업이 없습니다.");

        // Re-open task belonging to unread project "q": list's unread exclusion did NOT mark it removed!
        panel.setScope?.({task:taskId});
        await vi.waitFor(() => expect(root.textContent).toContain("창고 작업"));
        expect(root.textContent).not.toContain("삭제된 작업입니다");

        // Toggle step -> revision advances to 2 while follow-up taskRead fails -> both 맡기기 and 작업 메뉴 use revision 2!
        failRead = true;
        const stepBox = root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!;
        click(stepBox);
        await vi.waitFor(() => expect(sentRevs).toEqual([{action:"taskChange",revision:1}]));
        await settle();

        const giveBtn = root.all.find(e => e.tag === "button" && e.dataset.key === "give:" + taskId)!;
        click(giveBtn);
        await vi.waitFor(() => expect(sentRevs).toContainEqual({action:"taskGive",revision:2}));

        const menuBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "작업 메뉴")!;
        click(menuBtn);
        const doneItem = inPage(document.body).all.find(e => e.getAttribute("role") === "menuitem" && e.textContent.includes("완료로 표시"))!;
        click(doneItem);
        await vi.waitFor(() => expect(sentRevs).toContainEqual({action:"taskChange",revision:2}));
        panel.dispose();
    });

    it("automation #1, #2 & #4: manual all-projects enables 켜기 while blocking direct run, runs head is read-only, and exists->equals initializes to", () => {
        const catalog: Catalog = {
            codeError:null,events:[],
            triggers:[{id:"manual",title:"직접",output:{}},{id:"schedule",title:"정한 시각",output:{}}],
            operations:[{id:"session.delegate",title:"AI에게 맡기기",effect:"write",input:{type:"object",properties:{prompt:{type:"string"}}},output:{}}],
        };
        const def: Definition = {trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"요약"}}]};
        const work = beginWork({name:"긴이름",project:undefined,draft:def});
        const bar = document.createElement("div") as unknown as StandInElement;
        const flow = flowView(work,bar as unknown as HTMLElement,{
            catalog,projects:[{id:"p",name:"가게"}],choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),
            crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,
            ran:() => false,skills:async () => [],moved:() => undefined,open:() => undefined,
            advanced:() => undefined,history:() => undefined,preview:() => undefined,
            keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
            calm:fn => fn(),failed:() => undefined,
        });
        const enableBtn = bar.all.find(e => e.tag === "button" && e.textContent === "켜기")!;
        const tryBtn = bar.all.find(e => e.tag === "button" && e.textContent === "한 번 실행해 보기")!;
        expect(enableBtn.getAttribute("aria-disabled")).toBeNull();
        expect(tryBtn.getAttribute("aria-disabled")).toBe("true");
        expect(tryBtn.getAttribute("aria-description")).toContain("프로젝트가 정해지지 않아");
        // Switching trigger to schedule blocks BOTH 켜기 and 한 번 실행해 보기!
        def.trigger.type = "schedule";
        flow.follow();
        expect(bar.all.find(e => e.tag === "button" && e.textContent === "켜기")!.getAttribute("aria-disabled")).toBe("true");
        expect(bar.all.find(e => e.tag === "button" && e.textContent === "한 번 실행해 보기")!.getAttribute("aria-disabled")).toBe("true");
        flow.dispose();

        // automation #2: workHead in "runs" view renders read-only h2 + placeName without editable inputs; CSS wraps h2.
        const head = workHead({
            panel:document.createElement("div"),
            now:() => ({work,view:"runs",importing:false,projects:[{id:"p",name:"가게"}]}),
            back:() => undefined,moved:() => undefined,renamed:() => undefined,turnTo:() => undefined,runList:() => undefined,
            save:async () => undefined,apply:async () => undefined,enable:async () => undefined,start:async () => undefined,
            share:() => undefined,remove:() => undefined,
        });
        head.draw();
        const headEl = head.root as unknown as StandInElement;
        expect(headEl.all.find(e => e.tag === "h2")?.textContent).toBe("긴이름");
        expect(headEl.textContent).toContain("모든 프로젝트");
        expect(headEl.all.some(e => e.tag === "input")).toBe(false);
        expect(headEl.all.some(e => e.className.includes("ui-select"))).toBe(false);
        const autoCss = readFileSync(join(process.cwd(),"web/automation/panel.css"),"utf8");
        expect(autoCss).toMatch(/\.auto-top h2\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/);

        // automation #4: visualEditor switching condition operator from exists -> equals immediately sets test.to = "".
        const edRoot = document.createElement("div") as unknown as StandInElement;
        document.body.append(edRoot as unknown as Node);
        const condDef: Definition = {trigger:{type:"manual",settings:{}},limit:1,when:[{value:"{{event.type}}",is:"exists"}],steps:[]};
        visualEditor(edRoot as unknown as HTMLElement,condDef,{
            catalog,choices:{checkouts:[],repositories:[],profiles:[],accounts:[]},problems:[],formats:new Map(),
            changed:vi.fn(),
        });
        const cmpSelect = edRoot.all.find(e => e.getAttribute("aria-label") === "비교")!;
        click(cmpSelect);
        const eqOption = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent === "같음")!;
        click(eqOption);
        expect(condDef.when?.[0]).toEqual({value:"{{event.type}}",is:"equals",to:""});
    });

    it("accounts #1 & #2: add-account disables service picker while submitting, and CSS uses @container (max-width:580px)", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let rejectApply!: (err: unknown) => void;
        const {app} = makeApp(async action => {
            if (action === "projectList") return {projects:[{id:"q",name:"가게",checkouts:[{id:"qc",state:"ready"}]}]};
            if (action === "settingsRead") return {};
            if (action === "environmentList") return {effective:{environment:"docker",profile:"default"}};
            if (action === "accountList") return {real:[{key:"k1",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[{runtime:"claude",source:"default",stable:true,connected:true,email:"me@example.com"}],profiles:[{name:"default",accounts:[],separate:false,connected:[]}]};
            if (action === "accountPreview") return {stamp:"1",effects:[]};
            if (action === "accountApply") return new Promise((_r,rej) => { rejectApply = rej; });
            return {};
        });
        const panel = mountAccounts(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("me@example.com"));
        click(root.all.find(e => e.tag === "button" && e.textContent === "계정 추가")!);
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog")).toBe(true));
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const serviceSel = dlg.all.find(e => e.className.includes("ui-select"))!;
        const submitBtn = dlg.all.find(e => e.tag === "button" && e.textContent === "로그인 화면 열기")!;
        expect(asCtrl(serviceSel).disabled).toBeFalsy();
        click(submitBtn);
        await vi.waitFor(() => expect(rejectApply).toBeTypeOf("function"));
        expect(asCtrl(serviceSel).disabled).toBe(true);
        rejectApply(new RequestError("offline","offline",{},{kind:"outside"}));
        await vi.waitFor(() => expect(asCtrl(serviceSel).disabled).toBe(false));
        panel.dispose();

        const panelCss = readFileSync(join(process.cwd(),"web/accounts/panel.css"),"utf8");
        const rowCss = readFileSync(join(process.cwd(),"web/accounts/parts/row.css"),"utf8");
        expect(panelCss).toContain("container-type:inline-size");
        expect(rowCss).toContain("@container (max-width:580px)");
        expect(rowCss).not.toContain("@media(max-width:700px)");
    });

    it("projects #1, #2 & #3: per-target actionBusy + aborted review, target-scoped folder close, and backoff looks reset on project switch", async () => {
        vi.useFakeTimers();
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const stateCalls: string[] = [];
        let reviewSignal: AbortSignal | undefined;
        let resolveClose!: (v: unknown) => void;
        const {app,emit} = makeApp(async (action,params,signal) => {
            if (action === "projectList") return {projects:[
                {id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},
                {id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]},
            ]};
            if (action === "environmentList") return {
                environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true}],
                profiles:["default"],standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"},
            };
            if (action === "environmentLeft") return {containers:[]};
            if (action === "environmentState") {
                stateCalls.push(String(params?.project));
                return {container:{state:"running",id:"c".repeat(64),kept:true},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[{path:"/shared"}],operation:null};
            }
            if (action === "environmentReview") {
                reviewSignal = signal;
                return new Promise((_r,rej) => { signal?.addEventListener("abort",() => rej(new DOMException("aborted","AbortError")),{once:true}); });
            }
            if (action === "environmentFolderClose") {
                return new Promise(r => { resolveClose = r; });
            }
            return {};
        });
        const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"p"});
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(10);
        expect(stateCalls).toEqual(["p"]);

        // projects #3: trigger repeated environment.changed on project p to build backoff (looks >= 3 -> delay > 5s), then switch to q -> looks resets to 0 so event on q refreshes within 300ms!
        for (let i = 0; i < 4; i++) {
            emit("environment.changed","p");
            await vi.advanceTimersByTimeAsync(10000);
        }
        panel.setScope?.({project:"q"});
        await vi.advanceTimersByTimeAsync(10);
        const qBefore = stateCalls.filter(x => x === "q").length;
        emit("environment.changed","q");
        await vi.advanceTimersByTimeAsync(300);
        expect(stateCalls.filter(x => x === "q").length).toBeGreaterThan(qBefore);

        // projects #1: clicking 중지 passes AbortSignal to environmentReview and sets busy; switching to p aborts q's review and clears busy!
        const stopBtn = root.all.find(e => e.dataset.key === "stop")!;
        click(stopBtn);
        await vi.advanceTimersByTimeAsync(10);
        expect(reviewSignal?.aborted).toBe(false);
        expect(stopBtn.getAttribute("aria-busy")).toBe("true");
        panel.setScope?.({project:"p"});
        await vi.advanceTimersByTimeAsync(10);
        expect(reviewSignal?.aborted).toBe(true);
        expect(stopBtn.getAttribute("aria-busy")).not.toBe("true");

        // projects #2: folder button key is target-scoped and switching away before folder close finishes does not trigger extra reload for q!
        const folderP = root.all.find(e => e.dataset.key === 'folder-{"project":"p","profile":"default"}-/shared')!;
        expect(folderP).toBeDefined();
        click(folderP);
        await vi.advanceTimersByTimeAsync(10);
        panel.setScope?.({project:"q"});
        await vi.advanceTimersByTimeAsync(10);
        const qAfterSwitch = stateCalls.filter(x => x === "q").length;
        resolveClose({});
        await vi.advanceTimersByTimeAsync(10);
        expect(stateCalls.filter(x => x === "q").length).toBe(qAfterSwitch);
        panel.dispose();
    });

    it("plugins #1, #2 & #3: plugin connection login uses 비밀값 다시 입력 + focuses missing secret, ig-limit stacks at <=300px, and plugins panel preserves focused badInput node with rebound oninput", async () => {
        // plugins #2 CSS check
        const igCss = readFileSync(join(process.cwd(),"web/integrations/panel.css"),"utf8");
        expect(igCss).toContain("@container (max-width:300px){.ig-limit{flex-direction:column;gap:4px}");

        // plugins #1: plugin connection login failure renders 비밀값 다시 입력 and focuses unsaved secret input.
        const igRoot = document.createElement("div") as unknown as StandInElement;
        document.body.append(igRoot as unknown as Node);
        const {app:igApp} = makeApp(async action => {
            if (action === "integrationState") return {
                connections:[{id:"psec",kind:"kit/sec",name:"비밀 플러그인",baseUrl:"",token:true,tracks:false,settings:{},saved:["apiKey"]}],
                kinds:[{kind:"kit/sec",title:"SecretPlugin",settings:[{key:"apiKey",title:"API 키",type:"secret"},{key:"webhookSecret",title:"웹훅 비밀값",type:"secret"}]}],
                watches:[],limit:3,mapping:{solutionField:"",cycleField:"",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]},revision:1,records:[],
            };
            if (action === "projectList") return {projects:[]};
            if (action === "integrationIssues") return {issues:[],complete:true};
            if (action === "integrationRepositories") return {fork:false,repositories:[]};
            if (action === "integrationConnectionTest") throw new RequestError("login","인증 실패",{},{kind:"state"});
            return {};
        });
        const igPanel = mountIntegrations(igRoot as unknown as HTMLElement,igApp,{});
        igPanel.setVisible(true);
        await vi.waitFor(() => expect(igRoot.all.some(e => e.getAttribute("role") === "tab" && e.textContent === "연결")).toBe(true));
        click(igRoot.all.find(e => e.getAttribute("role") === "tab" && e.textContent === "연결")!);
        await vi.waitFor(() => expect(igRoot.all.some(e => e.tag === "button" && e.textContent === "연결 확인")).toBe(true));
        click(igRoot.all.find(e => e.tag === "button" && e.textContent === "연결 확인")!);
        await vi.waitFor(() => expect(igRoot.all.some(e => e.tag === "button" && e.textContent === "비밀값 다시 입력")).toBe(true));
        expect(igRoot.all.some(e => e.tag === "button" && e.textContent === "토큰 다시 입력")).toBe(false);
        click(igRoot.all.find(e => e.tag === "button" && e.textContent === "비밀값 다시 입력")!);
        const secretLabels = igRoot.all.filter(e => e.tag === "label");
        const webhookLabel = secretLabels.find(l => l.textContent === "웹훅 비밀값")!;
        const webhookInput = igRoot.all.find(e => e.tag === "input" && (e as unknown as {id?: string}).id === (webhookLabel as unknown as {htmlFor?: string}).htmlFor)!;
        expect(document.activeElement).toBe(webhookInput);
        igPanel.dispose();

        // plugins #3: focused badInput number node survives forced same-card redraw with focus intact AND rebound oninput clears error/updates save button!
        const pRoot = document.createElement("div") as unknown as StandInElement;
        document.body.append(pRoot as unknown as Node);
        const makePlugin = (state: Plugin["state"], secretSaved: boolean, settingType: "number" | "text" = "number"): Plugin => ({
            id:"p1",name:"메모",description:"설명",follow:true,state,projects:"all",source:{type:"folder",path:"/p1"},
            versions:[{revision:"a".repeat(64),version:"1.0.0",at:1,approved:true,ran:true,added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]}],
            active:"a".repeat(64),
            settings:[{key:"port",title:"포트",type:settingType,value:settingType === "number" ? 8080 : "8080"},{key:"token",title:"토큰",type:"secret",saved:secretSaved}],
            contributions:[],output:"",inUse:0,omitted:[],doubtful:[],
        });
        let cur: PluginList = {builtin:[],projects:[],shipped:[],plugins:[makePlugin("running",true)]};
        const {app:pApp,emit:pEmit} = makeApp(async action => {
            if (action === "pluginList") return structuredClone(cur);
            if (action === "pluginSettings") {
                cur = {...cur,plugins:[makePlugin("running",false)]};
                return structuredClone(cur);
            }
            return {};
        });
        const pPanel = mountPlugins(pRoot as unknown as HTMLElement,pApp,{});
        pPanel.setVisible(true);
        await vi.waitFor(() => expect(pRoot.all.some(e => e.dataset.id === "p1")).toBe(true));
        const portInput = pRoot.all.find(e => e.tag === "input" && asCtrl(e).name === "p1/port")!;
        asCtrl(portInput).validity.badInput = true;
        asCtrl(portInput).value = "";
        portInput.dispatchEvent(new Event("input",{bubbles:true}));
        // Click 설정 저장 to attach inline validation error on draft
        click(pRoot.all.find(e => e.dataset.acts === "save")!);
        await settle();
        expect(pRoot.textContent).toContain("입력할 수 있는 숫자를 입력하세요.");
        // Re-focus portInput, then click 지우기 on secret -> forced same-card redraw clears 지우기 immediately, preserves exact portInput & focus!
        portInput.focus();
        click(pRoot.all.find(e => e.dataset.acts === "forget/token")!);
        await vi.waitFor(() => expect(pRoot.all.some(e => e.dataset.acts === "forget/token")).toBe(false));
        const cardAfter = pRoot.all.find(e => e.dataset.id === "p1")!;
        expect(cardAfter.all.find(e => e.tag === "input" && asCtrl(e).name === "p1/port")).toBe(portInput);
        expect(document.activeElement).toBe(portInput);
        expect(cardAfter.textContent).toContain("입력할 수 있는 숫자를 입력하세요.");

        // Rebound oninput on reused portInput clears inline error and restores save button state on the NEW form!
        asCtrl(portInput).validity.badInput = false;
        asCtrl(portInput).value = "8080";
        portInput.dispatchEvent(new Event("input",{bubbles:true}));
        expect(cardAfter.textContent).not.toContain("입력할 수 있는 숫자를 입력하세요.");
        expect(cardAfter.all.find(e => e.dataset.acts === "save")!.getAttribute("aria-disabled")).toBe("true");

        // Changing setting meaning (number -> text) drops old keptNumbers entry cleanly!
        asCtrl(portInput).validity.badInput = true;
        (document as unknown as {activeElement: unknown}).activeElement = document.body;
        cur = {...cur,plugins:[makePlugin("running",false,"text")]};
        pEmit("plugin.changed");
        await vi.waitFor(() => expect(asCtrl(pRoot.all.find(e => e.tag === "input" && asCtrl(e).name === "p1/port")!).type).toBe("text"));
        expect(pRoot.all.find(e => e.tag === "input" && asCtrl(e).name === "p1/port")).not.toBe(portInput);
        pPanel.dispose();
    });
});
