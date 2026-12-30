import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mount as mountAccounts } from "../../web/accounts/panel.js";
import { detailOf, lookOf } from "../../web/automation/blockview.js";
import { visualEditor } from "../../web/automation/editor.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { mount as mountGraph } from "../../web/graph/panel.js";
import { connectionsView } from "../../web/integrations/connections.js";
import { issuesView } from "../../web/integrations/issues.js";
import type { AddedKind, State as IntegrationState } from "../../web/integrations/model.js";
import type { Host } from "../../web/integrations/panel.js";
import { mount as mountRepositories } from "../../web/repositories/panel.js";
import { mountItem } from "../../web/tasks/item.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

type ControlEl = StandInElement & {
    value: string;
    type: string;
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
        change:vi.fn(async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false})),
    };
    return {app:app as unknown as App,failed,say,open,select,emit};
}

beforeEach(() => { setupDom(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Step 4 Pass 6 Wave P6-C regressions", () => {
    it("P6C-1 & P6C-2: graph restores focus from empty-state '끝난 세션 표시' button and does not poison setScope for new projects", async () => {
        let projectList = [{id:"p1",name:"가게"}];
        const queries: Array<Record<string,unknown>> = [];
        const {app,emit} = makeApp(async (action,params) => {
            if (action === "projectList") return {projects:projectList};
            if (action === "dashboardQuery") {
                queries.push(params ?? {});
                return {sessions:[{id:"s1",title:"지난 작업",project:"p1",state:"exited",runtime:"claude",phase:"completed",completed:false,external:false,subagents:[]}],checkouts:[],edges:[],unread:[]};
            }
            return {};
        });
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mountGraph(root as unknown as HTMLElement,app,{});
        try {
            panel.setVisible(true);
            await vi.waitFor(() => expect(root.all.find(e => e.tag === "button" && e.textContent === "끝난 세션 표시")).toBeDefined());

            // P6C-1: Clicking focused "끝난 세션 표시" button must NOT drop focus to document.body!
            const showEndedBtn = root.all.find(e => e.tag === "button" && e.textContent === "끝난 세션 표시")!;
            showEndedBtn.focus();
            expect(document.activeElement).toBe(showEndedBtn);
            click(showEndedBtn);
            const canvas = root.all.find(e => e.className.includes("graph-canvas"))!;
            expect(document.activeElement).not.toBe(document.body);
            expect(document.activeElement).toBe(canvas);
            expect(asCtrl(canvas).tabIndex).toBe(-1);

            // P6C-2: setScope({project:"p2"}) before p2 exists must NOT poison future setScope({project:"p2"}) once p2 arrives!
            panel.setScope!({project:"p2"});
            projectList = [{id:"p1",name:"가게"},{id:"p2",name:"새프로젝트"}];
            emit("project.changed","p2");
            await vi.waitFor(() => expect(queries.length).toBeGreaterThanOrEqual(2),{timeout:2000});
            await settle();
            queries.length = 0;
            panel.setScope!({project:"p2"});
            await vi.waitFor(() => expect(queries.some(q => q.project === "p2")).toBe(true));
        } finally {
            panel.dispose();
        }
    });

    it("P6C-3: tasks item preserves saved step checkbox and revision visually when post-write taskRead fails", async () => {
        const baseTask = {
            id:"t1",title:"할 일",state:"todo",revision:1,at:1,project:"p",
            shown:{state:"todo"},
            steps:[{id:"s1",title:"첫 단계",done:false}],log:[],pieces:[],
        };
        let failRead = false;
        const changeCalls: Array<Record<string,unknown>> = [];
        const {app} = makeApp(async (action,params) => {
            if (action === "taskList") return {tasks:[baseTask]};
            if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[]}]};
            if (action === "taskRead") {
                if (failRead) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                return {task:baseTask};
            }
            if (action === "taskChange") {
                changeCalls.push(params ?? {});
                const nextSteps = (params?.steps as typeof baseTask.steps) ?? baseTask.steps;
                return {task:{...baseTask,revision:(params?.revision as number) + 1,steps:nextSteps}};
            }
            return {};
        });
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const item = mountItem(root as unknown as HTMLElement,app,() => undefined);
        try {
            item.setVisible(true);
            item.show("t1");
            await vi.waitFor(() => expect(root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")).toBeDefined());

            // Make post-write taskRead fail offline -> checkbox MUST stay checked and counter "1/1"!
            failRead = true;
            const box1 = root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!;
            click(box1);
            await vi.waitFor(() => expect(changeCalls).toHaveLength(1));
            await settle();
            const boxAfter = root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!;
            expect(asCtrl(boxAfter).checked).toBe(true);
            expect(root.textContent).toContain("1/1");
            // Second click sends revision: 2 (from cached saved task), NOT stale revision 1!
            click(boxAfter);
            await vi.waitFor(() => expect(changeCalls).toHaveLength(2));
            expect(changeCalls[1].revision).toBe(2);
        } finally {
            item.dispose();
        }

        // Sub-case 2 (Cold-Eyes P6-C): taskChange returns {} (no task object) + post-write taskRead fails -> exercises savedTicks!
        let serverTask = {...baseTask,id:"t2",revision:1,steps:[{id:"s1",title:"첫 단계",done:false}]};
        let failRead2 = false;
        const changeCalls2: Array<Record<string,unknown>> = [];
        const {app:app2,emit:emit2} = makeApp(async (action,params) => {
            if (action === "taskList") return {tasks:[serverTask]};
            if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[]}]};
            if (action === "taskRead") {
                if (failRead2) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                return {task:serverTask};
            }
            if (action === "taskChange") {
                changeCalls2.push(params ?? {});
                const nextSteps = (params?.steps as typeof serverTask.steps) ?? serverTask.steps;
                serverTask = {...serverTask,revision:serverTask.revision + 1,steps:nextSteps};
                return {};
            }
            return {};
        });
        const root2 = inPage(document.createElement("div"));
        document.body.append(root2 as unknown as Node);
        const item2 = mountItem(root2 as unknown as HTMLElement,app2,() => undefined);
        try {
            item2.setVisible(true);
            item2.show("t2");
            await vi.waitFor(() => expect(root2.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")).toBeDefined());
            failRead2 = true;
            click(root2.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!);
            await vi.waitFor(() => expect(changeCalls2).toHaveLength(1));
            await settle();
            const boxSaved = root2.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!;
            expect(asCtrl(boxSaved).checked).toBe(true);
            expect(root2.textContent).toContain("1/1");
            // Recovery: taskRead succeeds with server revision 2 (unchecking step externally -> revision 3 catches up & clears savedTicks):
            failRead2 = false;
            serverTask = {...serverTask,revision:3,steps:[{id:"s1",title:"첫 단계",done:false}]};
            emit2("task.changed","p");
            await vi.waitFor(() => expect(asCtrl(root2.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!).checked).toBe(false));
        } finally {
            item2.dispose();
        }
    });

    it("P6C-4 & P6C-5: visualEditor avoids d.failed step ID collisions and delay block omits bare '분' when minutes is empty", () => {
        const catalog: Catalog = {
            triggers:[{id:"manual",title:"직접 실행",input:{}}],
            events:[],
            operations:[{id:"delay",title:"기다리기",effect:"read",input:{type:"object",required:["minutes"],properties:{minutes:{type:"number",title:"분"}}}}],
            projects:[],environments:[],profiles:[],connections:[],
        } as unknown as Catalog;
        // P6C-5: detailOf for delay block
        const look = lookOf({trigger:{type:"manual",settings:{}},steps:[],limit:1} as Definition,[],catalog,[]);
        expect(detailOf({id:"d1",type:"delay",input:{}},look)).toBe("");
        expect(detailOf({id:"d2",type:"delay",input:{minutes:""}},look)).toBe("");
        expect(detailOf({id:"d3",type:"delay",input:{minutes:5}},look)).toBe("5분");
        expect(detailOf({id:"d4",type:"delay",input:{minutes:0}},look)).toBe("0분");

        // P6C-4: visualEditor add() checks d.failed IDs too!
        const def: Definition = {
            trigger:{type:"manual",settings:{}},
            steps:[],
            failed:[{id:"delay",type:"delay",input:{minutes:5}}],
            limit:1,
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const ed = visualEditor(root as unknown as HTMLElement,def,{catalog,choices:{projects:[],environments:[],profiles:[],connections:[]} as never,problems:[],formats:new Map(),changed:() => undefined});
        try {
            const addBtn = root.all.find(e => (e as unknown as {ariaLabel?: string}).ariaLabel === "단계 추가" || e.getAttribute("aria-label") === "단계 추가")!;
            click(addBtn);
            const delayOpt = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent === "기다리기")!;
            click(delayOpt);
            expect(def.steps).toHaveLength(1);
            expect(def.steps[0].id).toBe("delay-2");
        } finally {
            ed.dispose();
        }
    });

    it("P6C-6: accounts '계정 추가' dialog rejects silently switching to a different profile when accounts changed while open", async () => {
        let accountData = {
            real:[{key:"k1",runtime:"claude",email:"a@b.c",account:"a1",places:["default"],identified:true}],
            accounts:[{id:"a1",runtime:"claude",alias:"기본",places:["default"]}],
            profiles:[{name:"default",separate:false,accounts:["a1"]}],
            logins:[{source:"default",runtime:"claude",email:"a@b.c",stable:true,connected:true}],
        };
        const applies: unknown[] = [];
        const {app,emit} = makeApp(async (action,params) => {
            if (action === "accountList") return structuredClone(accountData);
            if (action === "settingsRead") return {usage:{warningPercent:20}};
            if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]}]};
            if (action === "environmentList") return {effective:{environment:"docker",profile:"default"},profiles:["default"],standard:{environment:"docker",profile:"default"}};
            if (action === "accountPreview") return {stamp:"st1",effects:[]};
            if (action === "accountApply") { applies.push(params); return {}; }
            if (action === "sessionStart") return {id:"s-login"};
            return {};
        });
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mountAccounts(root as unknown as HTMLElement,app,{project:"p"});
        try {
            panel.setVisible(true);
            await vi.waitFor(() => expect(root.textContent).toContain("기본"));

            click(root.all.find(e => e.tag === "button" && e.textContent === "계정 추가")!);
            await vi.waitFor(() => expect(inPage(document.body).all.find(e => e.tag === "dialog" && e.open)).toBeDefined());
            const dlg = inPage(document.body).all.find(e => e.tag === "dialog" && e.open)!;
            expect(dlg.textContent).toContain("claude-2");

            // Another window takes claude-2 before submit!
            accountData = {
                real:[
                    {key:"k1",runtime:"claude",email:"a@b.c",account:"a1",places:["default"],identified:true},
                    {key:"k2",runtime:"claude",email:"b@b.c",account:"a2",places:["claude-2"],identified:true},
                ],
                accounts:[
                    {id:"a1",runtime:"claude",alias:"기본",places:["default"]},
                    {id:"a2",runtime:"claude",alias:"둘째",places:["claude-2"]},
                ],
                profiles:[
                    {name:"default",separate:false,accounts:["a1"]},
                    {name:"claude-2",separate:false,accounts:["a2"]},
                ],
                logins:[
                    {source:"default",runtime:"claude",email:"a@b.c",stable:true,connected:true},
                    {source:"claude-2",runtime:"claude",email:"b@b.c",stable:true,connected:true},
                ],
            };
            emit("account.changed");
            await vi.waitFor(() => expect(root.textContent).toContain("둘째"),{timeout:2000});

            // First click MUST NOT silently create claude-3; it updates dialog to claude-3 and explains why!
            const submitBtn = dlg.all.find(e => e.tag === "button" && e.textContent === "로그인 화면 열기")!;
            click(submitBtn);
            await vi.waitFor(() => expect(dlg.textContent).toContain("프로필이 달라졌습니다"));
            expect(applies).toHaveLength(0);
            expect(dlg.open).toBe(true);
            expect(dlg.textContent).toContain("claude-3");
        } finally {
            panel.dispose();
        }
    });

    it("P6C-8, P6C-9, P6C-11: environments unblocks Docker toggle on project switch, avoids unknown-profile in local mode, and passes checkout to environmentRepair", async () => {
        let releaseSocket!: () => void;
        const stateCalls: Array<Record<string,unknown>> = [];
        const repairCalls: Array<Record<string,unknown>> = [];
        const environments = [{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"이 컴퓨터",source:"ccc",prepares:false}];
        const listByProject: Record<string,unknown> = {
            pA:{environments,profiles:["default"],standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"}},
            pB:{environments,profiles:["default"],standard:{environment:"docker",profile:"default"},project:{environment:"local"},effective:{environment:"local",profile:"deleted-work"}},
        };
        const stateByProject: Record<string,unknown> = {
            pA:{container:{state:"running"},sessions:[],mise:null,newSocket:true,socketAlways:false,operation:null},
            pB:{container:{state:"unavailable",reason:"engine-missing"},sessions:[],mise:null,newSocket:false,socketAlways:false,operation:null},
        };
        const {app} = makeApp(async (action,params) => {
            if (action === "projectList") return {projects:[
                {id:"pA",name:"A",checkouts:[{id:"cA",name:"main",path:"/a",state:"ready"}]},
                {id:"pB",name:"B",checkouts:[{id:"cB0",name:"main",path:"/b0",state:"missing"},{id:"cB1",name:"wt",path:"/b1",state:"ready"}]},
            ]};
            if (action === "environmentLeft") return {containers:[]};
            if (action === "environmentList") return listByProject[String(params?.project)];
            if (action === "environmentState") {
                stateCalls.push(params ?? {});
                if (params?.profile === "deleted-work") throw new RequestError("unknown-profile","이 프로필이 없습니다.",undefined,{kind:"state"});
                return stateByProject[String(params?.project)];
            }
            if (action === "environmentSocket") return new Promise<object>(r => { releaseSocket = () => r({}); });
            if (action === "environmentRepair") { repairCalls.push(params ?? {}); return {session:"s-rep"}; }
            return {};
        });
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"pA"});
        try {
            panel.setVisible(true);
            await vi.waitFor(() => expect(root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox" && asCtrl(e).checked)).toBeDefined());

            // P6C-8: Toggle Docker OFF on pA (held), then switch to pB -> toggle must NOT be stuck aria-busy on pB, and pA settling must NOT trigger extra pB load!
            const dockerToggle = root.all.find(e => e.tag === "input" && asCtrl(e).type === "checkbox")!;
            click(dockerToggle);
            await vi.waitFor(() => expect(typeof releaseSocket).toBe("function"));
            stateCalls.length = 0;
            panel.setScope!({project:"pB",checkout:"cB1"});
            await vi.waitFor(() => expect(stateCalls.some(c => c.project === "pB")).toBe(true));
            await settle();
            expect(dockerToggle.getAttribute("aria-busy")).not.toBe("true");
            // P6C-9: Deleted profile in local mode falls back to "default" (never sends "deleted-work"!)
            expect(stateCalls.some(c => c.profile === "deleted-work")).toBe(false);
            expect(stateCalls.some(c => c.project === "pB" && c.profile === "default")).toBe(true);
            const pBCallsBefore = stateCalls.filter(c => c.project === "pB").length;
            releaseSocket();
            await settle();
            expect(stateCalls.filter(c => c.project === "pB").length).toBe(pBCallsBefore);

            // P6C-11: Clicking repair button sends selected checkout cB1!
            const repairBtn = root.all.find(e => e.tag === "button" && e.textContent.includes("Docker 문제를 AI에게 맡기기"))!;
            expect(repairBtn).toBeDefined();
            click(repairBtn);
            await vi.waitFor(() => expect(repairCalls).toHaveLength(1));
            expect(repairCalls[0]).toMatchObject({project:"pB",checkout:"cB1"});
        } finally {
            panel.dispose();
        }
    });

    it("P6C-10: repositories scopes working lock per project and never locks pure navigation 'Git 열기'", async () => {
        let releaseClone!: () => void;
        const {app,open} = makeApp(async (action,params) => {
            if (action === "repositoryProviders") return {providers:[]};
            if (action === "repositoryList") {
                const p = String(params?.project);
                return {
                    folders:[{checkout:"c-" + p,path:"/" + p,state:"ready",repository:"r-" + p,sessions:0}],
                    repositories:[{id:"r-" + p,kind:"managed",url:"https://example.com/a.git",name:"repo"}],
                    others:[],
                };
            }
            if (action === "repositoryAdd") return new Promise<object>(r => { releaseClone = () => r({name:"new"}); });
            return {};
        });
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mountRepositories(root as unknown as HTMLElement,app,{project:"pA"});
        try {
            panel.setVisible(true);
            await vi.waitFor(() => expect(root.all.find(e => e.tag === "button" && e.textContent === "Git 열기")).toBeDefined());

            // Start slow clone on Project A:
            click(root.all.find(e => e.tag === "button" && e.textContent === "원격 저장소 추가")!);
            const urlInput = asCtrl(root.all.find(e => e.tag === "input" && asCtrl(e).type !== "checkbox")!);
            urlInput.value = "https://example.com/new.git";
            urlInput.dispatchEvent(new Event("input"));
            click(root.all.find(e => e.tag === "button" && e.textContent === "추가")!);
            await vi.waitFor(() => expect(typeof releaseClone).toBe("function"));

            // On Project A: mutating buttons are locked, BUT pure navigation "Git 열기" is NOT locked!
            const gitBtnA = root.all.find(e => e.tag === "button" && e.textContent === "Git 열기")!;
            expect(gitBtnA.getAttribute("aria-disabled")).not.toBe("true");
            click(gitBtnA);
            expect(open).toHaveBeenCalledWith("git",{project:"pA",checkout:"c-pA"});

            // Switch to Project B while A's clone is still running -> B buttons AND shared addForm submit are unlocked!
            panel.setScope!({project:"pB"});
            await vi.waitFor(() => expect(root.all.find(e => e.tag === "button" && e.textContent === "원격 저장소 추가")?.getAttribute("aria-disabled")).not.toBe("true"));
            expect(root.all.find(e => e.tag === "button" && e.textContent === "내 폴더 연결")?.getAttribute("aria-disabled")).not.toBe("true");
            click(root.all.find(e => e.tag === "button" && e.textContent === "원격 저장소 추가")!);
            const submitB = root.all.find(e => e.tag === "button" && e.textContent === "추가")!;
            expect(submitB.getAttribute("aria-busy")).not.toBe("true");
            expect(submitB.getAttribute("aria-disabled")).not.toBe("true");
            releaseClone();
            await settle();
        } finally {
            panel.dispose();
        }
    });

    it("P6C-12, P6C-13, P6C-14: integrations preserves number badInput across redraws and excludes watch-queued records from holds(r)", async () => {
        // P6C-14 server recordFields check:
        const compSrc = readFileSync(join(process.cwd(),"src/integration/composition/integration.ts"),"utf8");
        expect(compSrc).toMatch(/recordFields\s*=\s*\[[^\]]*"watch"/);

        const saves: string[] = [];
        const selected: Array<[string,string]> = [];
        const request = vi.fn(async () => ({issues:[{key:"PROJ-1",title:"이슈 1",url:"https://x/1",status:"open",fields:{},decision:{state:"ready",explanation:[]},elsewhere:{session:{project:"p1",session:"s1"}}}],complete:true}));
        const host: Host = {
            request,
            carryOut:vi.fn(async (about,_done,run) => { saves.push(about); return await run(vi.fn(async () => ({}))); }),
            act:vi.fn(async fn => await fn()),
            change:vi.fn(async ({run}) => ({value:await run(request),told:false})),
            reload:vi.fn(async () => undefined),
            select:(p: string, s: string) => { selected.push([p,s]); },
            show:vi.fn(),
            explain:vi.fn(),
            wrong:vi.fn(),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
            alive:() => true,
            projects:() => [{id:"p1",name:"가게",checkouts:[]}],
        } as unknown as Host;

        // P6C-12: limit number input keeps same DOM node & badInput across background state.update + blur!
        const iv = issuesView(host);
        document.body.append(iv.element as unknown as Node);
        const baseState = {
            limit:3,
            connections:[{id:"c1",kind:"github",name:"GH",baseUrl:"https://api.github.com",token:true,tracks:true,settings:{}}],
            mapping:{solutionField:"fixVersions",cycleField:"주기",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]},
            revision:1,
            watches:[],
            records:[],
            kinds:[],
        } as unknown as IntegrationState;
        iv.update(baseState);
        const ivRoot = inPage(iv.element);
        const limitInput = asCtrl(ivRoot.all.find(e => e.tag === "input" && asCtrl(e).type === "number")!);
        limitInput.focus();
        limitInput.validity = {badInput:true};
        limitInput.value = "";
        limitInput.dispatchEvent(new Event("input"));
        // Background update arrives while badInput is active, then user tabs to "적용":
        iv.update({...baseState,records:[{id:"r1",connection:"c1",key:"PROJ-1",title:"이슈 1",origin:"auto",watch:"w1",state:"waiting",reason:"limit",at:1}] as never});
        const applyBtn = ivRoot.all.find(e => e.tag === "button" && e.textContent === "적용")!;
        applyBtn.focus();
        limitInput.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle();
        expect(ivRoot.all.find(e => e.tag === "input" && asCtrl(e).type === "number")).toBe(limitInput);
        expect(limitInput.validity.badInput).toBe(true);
        click(applyBtn);
        await settle();
        expect(saves).toHaveLength(0);
        expect(ivRoot.textContent).toContain("1에서 50 사이로 입력하세요.");

        // P6C-14 UI check: search PROJ-1 with watch-queued waiting record -> MUST show "홈에서 시작한 작업이 진행 중입니다." & "세션 열기"!
        const searchBtn = ivRoot.all.find(e => e.tag === "button" && e.textContent === "조회")!;
        click(searchBtn);
        await vi.waitFor(() => expect(ivRoot.textContent).toContain("홈에서 시작한 작업이 진행 중입니다."));
        const openSessionBtn = ivRoot.all.find(e => e.tag === "button" && e.textContent === "세션 열기")!;
        expect(openSessionBtn).toBeDefined();
        click(openSessionBtn);
        expect(selected).toEqual([["p1","s1"]]);

        // Counter-case: automation-queued waiting record WITHOUT watch suppresses elsewhere!
        iv.update({...baseState,records:[{id:"r2",connection:"c1",key:"PROJ-1",title:"이슈 1",origin:"auto",state:"waiting",reason:"limit",at:1}] as never});
        await settle();
        expect(ivRoot.textContent).not.toContain("홈에서 시작한 작업이 진행 중입니다.");

        // P6C-13: connectionsView preserves plugin number setting badInput across kinds update + blur and refuses Save!
        const kind1: AddedKind = {
            kind:"plugin/svc",title:"내 서비스",
            settings:[{key:"port",title:"포트",type:"number"}],
        };
        const kind2: AddedKind = {
            kind:"plugin/svc",title:"내 서비스",
            settings:[{key:"port",title:"포트",type:"number"},{key:"extra",title:"메모",type:"text"}],
        };
        const cv = connectionsView(host);
        document.body.append(cv.element as unknown as Node);
        const connState = {...baseState,connections:[{id:"k1",kind:"plugin/svc",name:"내 서비스",baseUrl:"",token:true,tracks:false,settings:{port:8080}}],kinds:[kind1]} as unknown as IntegrationState;
        cv.update(connState);
        const cvRoot = inPage(cv.element);
        click(cvRoot.all.find(e => e.tag === "button" && e.textContent === "수정")!);
        const portInput = asCtrl(cvRoot.all.find(e => e.tag === "input" && asCtrl(e).type === "number")!);
        portInput.focus();
        portInput.validity = {badInput:true};
        portInput.value = "";
        portInput.dispatchEvent(new Event("input"));
        // Plugin kinds update arrives, then user tabs to "저장":
        cv.update({...connState,kinds:[kind2]} as unknown as IntegrationState);
        const saveBtn = cvRoot.all.find(e => e.tag === "button" && e.textContent === "저장")!;
        saveBtn.focus();
        portInput.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle();
        expect(cvRoot.all.find(e => e.tag === "input" && asCtrl(e).type === "number")).toBe(portInput);
        expect(portInput.validity.badInput).toBe(true);
        click(saveBtn);
        await settle();
        expect(saves).toHaveLength(0);
        expect(cvRoot.textContent).toContain("유효한 숫자를 입력하세요.");
    });
});
