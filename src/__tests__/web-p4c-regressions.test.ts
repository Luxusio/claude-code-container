import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutGraph } from "../dashboard/domain/graph-layout.js";
import type { Graph } from "../dashboard/domain/graph.js";
import { agentNotices } from "../inbox/adapters/agents.js";
import { createInbox } from "../inbox/application/inbox.js";
import type { Notice as ServerNotice } from "../inbox/domain/index.js";
import type { Notice } from "../../web/app/answers.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountApplet } from "../../web/applet/widget.js";
import { editBoard } from "../../web/boards/form.js";
import { createIssues } from "../../web/boards/source.js";
import { mountStage } from "../../web/boards/stage.js";
import { mount as mountGraph } from "../../web/graph/panel.js";
import { editHome } from "../../web/home/edit.js";
import { mountItem } from "../../web/tasks/item.js";
import { hideTip, showTip } from "../../web/ui/atoms/tip.js";
import { clock } from "../../web/ui/molecules/clock.js";
import { code } from "../../web/ui/molecules/code.js";
import { beside } from "../../web/ui/molecules/float.js";
import { movingMenu } from "../../web/ui/molecules/menu.js";
import { form } from "../../web/ui/organisms/form.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const observerCallbacks: Array<{cb: (records?: MutationRecord[]) => void; opts: MutationObserverInit[]}> = [];
let dashboardListMock: () => unknown = () => ({items:[],selected:""});
const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

function setupDom() {
    standInPage();
    observerCallbacks.length = 0;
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
    vi.stubGlobal("MutationObserver",class {
        entry: {cb: (records?: MutationRecord[]) => void; opts: MutationObserverInit[]};
        constructor(cb: (records?: MutationRecord[]) => void) {
            this.entry = {cb,opts:[]};
            observerCallbacks.push(this.entry);
        }
        observe(_t: unknown, opts: MutationObserverInit) { this.entry.opts.push(opts); }
        disconnect() {}
    });
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    Object.assign(document,{
        hidden:false,
        activeElement:null,
        removeEventListener:vi.fn(),
        querySelector:(sel: string) => inPage(document.body).querySelector(sel),
        querySelectorAll:(sel: string) => inPage(document.body).querySelectorAll(sel),
    });
    const enhance = (node: StandInElement) => {
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        Object.defineProperty(node,"childNodes",{get:() => node.children,configurable:true});
        Object.defineProperty(node,"parentElement",{get:() => (node as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(node,"tagName",{get:() => node.tag.toUpperCase(),configurable:true});
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    node.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        let popoverOpen = false;
        (node as unknown as {showPopover: () => void}).showPopover = () => {
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
            node.dispatchEvent(before);
            if (before.defaultPrevented) return;
            popoverOpen = true;
            node.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open"}));
        };
        (node as unknown as {hidePopover: () => void}).hidePopover = () => {
            popoverOpen = false;
            node.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        };
        let dialogOpen = false;
        Object.defineProperty(node,"open",{get:() => dialogOpen,set(v: boolean) { dialogOpen = v; },configurable:true});
        (node as unknown as {showModal: () => void}).showModal = () => { dialogOpen = true; };
        (node as unknown as {close: () => void}).close = () => {
            dialogOpen = false;
            node.dispatchEvent(new Event("close"));
        };
        (node as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = node;
            node.children.unshift(...nodes);
        };
        (node as unknown as {requestSubmit: () => void}).requestSubmit = () => {
            node.dispatchEvent(new Event("submit",{cancelable:true}));
        };
        const origDispatch = node.dispatchEvent.bind(node);
        node.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (node as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(node,ev);
            return res;
        };
        const origMatches = node.matches.bind(node);
        node.matches = (sel?: string) => {
            if (sel === ":popover-open") return popoverOpen;
            if (sel === ":modal") return node.tag === "dialog" && dialogOpen;
            return origMatches(sel);
        };
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        (node as unknown as {blur: () => void}).blur = () => {
            if ((document.activeElement as unknown) === node) (document as unknown as {activeElement?: unknown}).activeElement = document.body;
        };
        (node as unknown as {click: () => void}).click = () => {
            node.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
        };
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.className.split(" ").includes(sel.slice(1))) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.hidden) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        (node as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !node.closest("[hidden]");
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel === "dialog:modal") return node.all.filter(e => e.tag === "dialog" && e.matches(":modal"));
            if (sel === ".ui-menu:popover-open") return node.all.filter(e => e.className.split(" ").includes("ui-menu") && e.matches(":popover-open"));
            if (sel === "[data-key]") return node.all.filter(e => e.dataset.key !== undefined);
            if (sel.startsWith(".")) return node.all.filter(e => e.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        const origQs = node.querySelector.bind(node);
        node.querySelector = (sel: string) => {
            if (sel.startsWith('.node[data-id="')) {
                const m = /"([^"]+)"/.exec(sel);
                return node.all.find(e => e.className.split(" ").includes("node") && e.dataset.id === m?.[1]) ?? null;
            }
            if (sel.startsWith(".")) return node.all.find(e => e.className.split(" ").includes(sel.slice(1))) ?? null;
            return origQs(sel);
        };
    };
    enhance(inPage(document.body));
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            scrollTo?: () => void;
            offsetWidth?: number;
            offsetHeight?: number;
            offsetLeft?: number;
            getBoundingClientRect?: () => DOMRect;
        };
        enhance(node);
        node.value = "";
        node.offsetWidth = 140;
        node.offsetHeight = 90;
        node.offsetLeft = 0;
        node.scrollIntoView = vi.fn();
        node.scrollTo = () => undefined;
        node.getBoundingClientRect = () => ({left:10,top:10,right:110,bottom:40,width:100,height:30,x:10,y:10,toJSON:() => ({})} as DOMRect);
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const baseCreateNS = document.createElementNS;
    vi.spyOn(document,"createElementNS").mockImplementation(((_ns: string, tag: string) => {
        const node = baseCreateNS(_ns,tag) as unknown as StandInElement;
        enhance(node);
        return node as unknown as Element;
    }) as typeof document.createElementNS);
}

beforeEach(() => {
    setupDom();
    setPage({
        store:{
            on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,
            home:() => ({id:"h1"}),setHome() {},
            options:() => ({defaultTool:"claude",missing:[]}),
        },
        connection:{online:() => true,onChange:() => () => undefined},
    } as never);
});
afterEach(() => {
    hideTip();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Wave P4-C: inbox & tasks regressions", () => {
    it("P4C-1: agentNotices reconcile keeps delivering state when coordinator is not loaded yet and avoids duplicate respond", async () => {
        const notices: ServerNotice[] = [{
            id:"n1",revision:1,key:"agent:a1",kind:"question",state:"delivering",project:"p1",session:"s1",
            title:"Claude에서 답변을 기다립니다",at:1,read:true,
            reply:true,source:{feature:"agent",id:"a1"},answer:{request:"req1",text:"yes"},
        }];
        const scheduled: Array<() => void> = [];
        const report = vi.fn();
        const inbox = createInbox({
            store:{read:() => notices,update:fn => fn(notices)},
            now:() => 100,id:() => "id1",changed() {},marked() {},
            later:(_ms,task) => { scheduled.push(task); },
            refuse:(code,msg) => Object.assign(new Error(msg),{code}),
            report,
        });
        const respond = vi.fn();
        let deliveryState: string | undefined = "received";
        let agents: Array<{project: string; registry: unknown}> = [];
        agentNotices(inbox,() => agents as never,async () => true);

        inbox.start();
        await vi.waitFor(() => expect(scheduled.length).toBe(1));
        // Notice stays "delivering" (NOT downgraded to "answered"), and respond was NOT called:
        expect(notices[0].state).toBe("delivering");
        expect(respond).not.toHaveBeenCalled();

        // Coordinator loads and reports "received" -> retry reconciles directly to "delivered" without calling respond!
        agents = [{project:"p1",registry:{delivery:() => deliveryState,respond,restore() {},watch:() => () => undefined,list:() => [{id:"s1",phase:"running"}],notifications:() => [],result:() => ({})}}];
        scheduled.shift()!();
        await vi.waitFor(() => expect(notices[0].state).toBe("delivered"));
        expect(respond).not.toHaveBeenCalled();

        // Case 2: delivering notice whose project is missing settles as undelivered (no infinite retry):
        notices.push({
            id:"n2",revision:1,key:"agent:a2",kind:"question",state:"delivering",session:"s2",
            title:"없는 프로젝트",at:3,read:true,
            reply:true,source:{feature:"agent",id:"a2"},answer:{request:"req2",text:"ok"},
        });
        const inbox2 = createInbox({
            store:{read:() => notices,update:fn => fn(notices)},
            now:() => 100,id:() => "id2",changed() {},marked() {},
            later:() => undefined,refuse:(code,msg) => Object.assign(new Error(msg),{code}),report,
        });
        agentNotices(inbox2,() => [] as never,async () => false);
        inbox2.start();
        await vi.waitFor(() => expect(notices[1].state).toBe("undelivered"));
    });

    it("P4C-2 & P4C-3: tasks item hides stale blocked reason on non-blocked why and suppresses duplicate needs banner for conflict/limit notices", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let task: Record<string,unknown> = {
            id:"t1",project:"p1",title:"작업 1",state:"waiting",session:"s1",reason:"오래된 막힘 이유",
            steps:[],log:[],pieces:[],shown:{state:"attention",why:"waiting"},
        };
        let notices: Notice[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "taskList") return {tasks:[{id:String(task.id),project:"p1"}]};
                if (action === "projectList") return {projects:[{id:"p1",name:"P1",archived:false}]};
                if (action === "boardOf") return {};
                if (action === "sessionList") return {sessions:[{id:String(task.session),project:"p1",state:"running",refs:{runtime:"claude"}}]};
                if (action === "taskRead") return {task};
                if (action === "inboxList") return {notices};
                if (action === "liveList") return {screens:[]};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const item = mountItem(root as unknown as HTMLElement,app,vi.fn());
        item.setVisible(true);
        item.show("t1");
        await vi.waitFor(() => expect(root.textContent).toContain("작업 1"));
        const needsEl = root.all.find(e => e.className.includes("item-needs"))!;
        expect(needsEl.hidden).toBe(false);
        // P4C-2: why === "waiting" does NOT append stale t.reason:
        expect(needsEl.textContent).not.toContain("오래된 막힘 이유");

        // Switch to why === "blocked" -> DOES show t.reason:
        task = {...task,id:"t2",session:"s2",shown:{state:"attention",why:"blocked"}};
        item.show("t2");
        await vi.waitFor(() => expect(needsEl.textContent).toContain("오래된 막힘 이유"));

        // P4C-3: why === "question" with open answerable conflict or limit notice suppresses duplicate .item-needs banner:
        notices = [{id:"nc",kind:"conflict",state:"open",title:"충돌",text:"충돌 해결",at:1,attention:true,answerable:true,project:"p1",session:"s3"} as unknown as Notice];
        task = {...task,id:"t3",session:"s3",shown:{state:"attention",why:"question"}};
        item.show("t3");
        await vi.waitFor(() => expect(root.textContent).toContain("충돌"));
        expect(needsEl.hidden).toBe(true);

        notices = [{id:"nl",kind:"limit",state:"open",title:"한도 도달",text:"한도 확인",at:2,attention:true,answerable:true,project:"p1",session:"s4"} as unknown as Notice];
        task = {...task,id:"t4",session:"s4",shown:{state:"attention",why:"question"}};
        item.show("t4");
        await vi.waitFor(() => expect(root.textContent).toContain("한도 도달"));
        expect(needsEl.hidden).toBe(true);
        item.dispose();
    });
});

describe("Wave P4-C: boards, graph, home, applet regressions", () => {
    it("P4C-4: boards/source does not overwrite fresher boardProgress with stale boardStart response", async () => {
        const snapshots: Array<Array<{key: string; state?: string; why?: string}>> = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",tracks:true,token:true}],watches:[{id:"w1",connection:"c1",query:"assignee=me"}]};
                if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"A-1",title:"Issue 1",status:"Open",url:"https://x/A-1"}]};
                if (action === "boardStart") return {progress:{state:"doing",run:"r1"}};
                if (action === "boardProgress") return {progress:{"A-1":{state:"attention",why:"failed",run:"r1"}}};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const problem = document.createElement("div");
        const issues = createIssues(app,{id:"w1",type:"ccc.issues",automationId:"auto1",settings:{connection:"c1",query:"q"}} as never,
            {automations:[{id:"auto1",title:"A",enabled:true}],projects:[],widgets:[]} as never,problem,
            now => {
                if (now && "issues" in now) snapshots.push(now.issues.map(i => ({key:i.key,state:i.progress?.state,why:i.progress?.why})));
            },"h1");
        const panel = issues.reading.panel({});
        panel.setVisible(true);
        await vi.waitFor(() => expect(snapshots.length).toBeGreaterThanOrEqual(1));
        await issues.start({key:"A-1",title:"Issue 1",status:"Open",url:"https://x/A-1"});
        expect(snapshots.at(-1)).toEqual([{key:"A-1",state:"attention",why:"failed"}]);
        issues.stop();
        panel.dispose();

        // Race case: an in-flight boardProgress completes with unchanged JSON WHILE boardStart is running,
        // then boardStart succeeds optimistically (doing), and the post-boardStart refresh FAILS -> must keep optimistic doing!
        const snapshots2: Array<Array<{key: string; state?: string; why?: string}>> = [];
        let progressCalls = 0;
        let resolveStaleProgress!: (v: unknown) => void;
        let resolveStart!: (v: unknown) => void;
        let emitBoardEvent: ((events: unknown[], gap: boolean) => void) | undefined;
        const app2 = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",tracks:true,token:true}],watches:[{id:"w1",connection:"c1",query:"assignee=me"}]};
                if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"A-1",title:"Issue 1",status:"Open",url:"https://x/A-1",progress:{state:"attention",why:"failed",run:"r0"}}]};
                if (action === "boardStart") return new Promise(r => { resolveStart = r; });
                if (action === "boardProgress") {
                    progressCalls++;
                    if (progressCalls === 1) return {progress:{"A-1":{state:"attention",why:"failed",run:"r0"}}};
                    if (progressCalls === 2) return new Promise(r => { resolveStaleProgress = r; });
                    throw new RequestError("offline","offline",undefined,{kind:"outside"});
                }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app2.request),told:false}),
            onEvents:(types: string[], cb: (events: unknown[], gap: boolean) => void) => {
                if (types.includes("board.changed")) emitBoardEvent = cb;
                return () => undefined;
            },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const issues2 = createIssues(app2,{id:"w2",type:"ccc.issues",automationId:"auto1",settings:{connection:"c1",query:"q"}} as never,
            {automations:[{id:"auto1",title:"A",enabled:true}],projects:[],widgets:[]} as never,document.createElement("div"),
            now => {
                if (now && "issues" in now) snapshots2.push(now.issues.map(i => ({key:i.key,state:i.progress?.state,why:i.progress?.why})));
            },"h1");
        const panel2 = issues2.reading.panel({});
        panel2.setVisible(true);
        await vi.waitFor(() => expect(progressCalls).toBe(1));
        // Trigger an in-flight boardProgress (call #2) right before start() begins:
        emitBoardEvent?.([{type:"board.changed"}],false);
        await vi.waitFor(() => expect(resolveStaleProgress).toBeTypeOf("function"));
        const starting = issues2.start({key:"A-1",title:"Issue 1",status:"Open",url:"https://x/A-1"});
        await vi.waitFor(() => expect(resolveStart).toBeTypeOf("function"));
        // Earlier in-flight boardProgress finishes with identical JSON while boardStart is running:
        resolveStaleProgress({progress:{"A-1":{state:"attention",why:"failed",run:"r0"}}});
        await new Promise(r => setTimeout(r,10));
        // Now boardStart resolves with optimistic doing, and post-boardStart refresh (#3) fails offline:
        resolveStart({progress:{state:"doing",run:"r1"}});
        await starting;
        expect(progressCalls).toBe(3);
        expect(snapshots2.at(-1)).toEqual([{key:"A-1",state:"doing",why:undefined}]);
        issues2.stop();
        panel2.dispose();
    });

    it("P4C-5 & P4C-6: editBoard cleans up orphaned auto-created rule after switching to existing automation; mountStage initializes aria-expanded='false'", async () => {
        // P4C-6: mountStage initial aria-expanded="false"
        const stageRoot = document.createElement("div") as unknown as StandInElement;
        document.body.append(stageRoot as unknown as Node);
        const stageApp = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {connections:[],watches:[]};
                if (action === "inboxList") return {notices:[]};
                return {};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const stage = mountStage(stageRoot as unknown as HTMLElement,stageApp,{id:"w1",type:"ccc.issues"} as never,{automations:[],projects:[],widgets:[]} as never,{covers() {},home:"h1"});
        const finder = stageRoot.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "이슈 찾기")!;
        expect(finder.getAttribute("aria-expanded")).toBe("false");
        click(finder);
        expect(finder.getAttribute("aria-expanded")).toBe("true");
        click(finder);
        expect(finder.getAttribute("aria-expanded")).toBe("false");
        stage.dispose();

        // P4C-5: editBoard creates r-new, dashboardSave fails definitely -> user switches to existing rule & saves -> r-new is deleted!
        let saveAttempts = 0;
        const deletedRules: string[] = [];
        dashboardListMock = () => ({items:[{id:"h1",revision:1,builtin:false,doc:{schemaVersion:1,id:"h1",title:"내 홈",columns:12,widgets:[]}}],selected:"h1"});
        const boardApp = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "integrationState") return {connections:[{id:"c1",name:"Jira",kind:"jira-cloud",tracks:true,token:true}],watches:[]};
                if (action === "dashboardCatalog") return {automations:[{id:"r-existing",title:"기존 자동화",enabled:true}],projects:[],widgets:[]};
                if (action === "projectList") return {projects:[{id:"p1",name:"P1",loose:false}]};
                if (action === "environmentList") return {effective:{environment:"local"}};
                if (action === "repositoryList") return {repositories:[]};
                if (action === "automationCreate") return {id:"r-new"};
                if (action === "automationRead") return {id:"r-new",revision:1,active:undefined,problems:[],unread:[]};
                if (action === "automationActivate") return {};
                if (action === "dashboardList") return dashboardListMock();
                if (action === "dashboardSave") {
                    saveAttempts++;
                    if (saveAttempts === 1) throw new RequestError("invalid","bad",undefined,{kind:"input"});
                    return {revision:2};
                }
                if (action === "automationDelete") { deletedRules.push(String(params?.rule)); return {}; }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(boardApp.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        setPage({
            app:boardApp,
            store:{
                on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,
                home:() => ({id:"h1"}),setHome() {},
            },
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const editing = editBoard(boardApp,undefined,"h1");
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog")).toBe(true));
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const formEl = dlg.all.find(e => e.tag === "form") as StandInElement & {requestSubmit(): void};
        // First submit: makes new:claude ("r-new"), then dashboardSave fails definitely -> dialog stays open.
        formEl.requestSubmit();
        await vi.waitFor(() => expect(saveAttempts).toBe(1),{timeout:1500});
        await vi.waitFor(() => expect(dlg.all.find(e => e.tag === "button" && e.textContent === "만들기")?.getAttribute("aria-busy")).not.toBe("true"),{timeout:1500});
        // Switch action select to r-existing and submit again -> succeeds -> deletes orphaned r-new!
        const actionSelect = dlg.all.find(e => e.className.includes("ui-select") && e.textContent.includes("개발 시작")) as StandInElement & {popoverTargetElement: StandInElement};
        actionSelect.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        const existingOpt = actionSelect.popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("기존 자동화"))!;
        click(existingOpt);
        formEl.requestSubmit();
        await editing;
        expect(deletedRules).toEqual(["r-new"]);
    });

    it("P4C-7 & P4C-9: graph side filters out hidden nodes, rests focus on close, and layoutGraph places cross-project checkouts regardless of project order", async () => {
        // P4C-9: cross-project checkout when project B has no roots of its own
        const g1: Graph = {
            sessions:[
                {id:"pA",project:"A",title:"Parent A",runtime:"claude",state:"running",external:false,completed:false},
                {id:"cB",project:"B",title:"Child B",runtime:"claude",state:"running",external:false,completed:false},
            ],
            checkouts:[{id:"chkB",project:"B",name:"repo-b",path:"/b"}],
            edges:[
                {kind:"created",from:"pA",to:"cB"},
                {kind:"uses",from:"cB",to:"chkB"},
            ],
        };
        const d1 = layoutGraph(g1,{kinds:new Set(["created","uses"]),hideEnded:true,search:"",projects:new Map([["A","Proj A"],["B","Proj B"]])});
        expect(d1.nodes.some(n => n.id === "chkB")).toBe(true);
        expect(d1.edges.some(e => e.kind === "uses" && e.from.id === "cB" && e.to.id === "chkB")).toBe(true);

        // Reverse order: B listed before A, B has its own root rB (chkB2), A has pA -> cB (chkB) AND both use shared chkShared
        const g2: Graph = {
            sessions:[
                {id:"rB",project:"B",title:"Root B",runtime:"claude",state:"running",external:false,completed:false},
                {id:"pA",project:"A",title:"Parent A",runtime:"claude",state:"running",external:false,completed:false},
                {id:"cB",project:"B",title:"Child B",runtime:"claude",state:"running",external:false,completed:false},
            ],
            checkouts:[
                {id:"chkB2",project:"B",name:"repo-b2",path:"/b2"},
                {id:"chkB",project:"B",name:"repo-b",path:"/b"},
                {id:"chkShared",project:"B",name:"shared",path:"/sh"},
            ],
            edges:[
                {kind:"created",from:"pA",to:"cB"},
                {kind:"uses",from:"rB",to:"chkB2"},
                {kind:"uses",from:"cB",to:"chkB"},
                {kind:"uses",from:"rB",to:"chkShared"},
                {kind:"uses",from:"cB",to:"chkShared"},
            ],
        };
        const d2 = layoutGraph(g2,{kinds:new Set(["created","uses"]),hideEnded:true,search:"",projects:new Map([["A","Proj A"],["B","Proj B"]])});
        expect(d2.nodes.filter(n => n.id === "chkShared").length).toBe(1);
        expect(d2.nodes.some(n => n.id === "chkB")).toBe(true);
        expect(d2.nodes.some(n => n.id === "chkB2")).toBe(true);
        expect(d2.edges.filter(e => e.kind === "uses").length).toBe(4);

        // P4C-7: graph side panel hides off-graph ended children and hidden checkouts, and close button rests focus on canvas if node missing
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const graphData: Graph = {
            sessions:[
                {id:"p1",project:"A",title:"Running Parent",runtime:"claude",state:"running",external:false,completed:false},
                {id:"c1",project:"A",title:"Ended Child",runtime:"claude",state:"exited",external:false,completed:false},
            ],
            checkouts:[{id:"chk1",project:"A",name:"repo-1",path:"/r1"}],
            edges:[
                {kind:"created",from:"p1",to:"c1"},
                {kind:"uses",from:"p1",to:"chk1"},
            ],
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"A",name:"Proj A"}]};
                if (action === "dashboardQuery") return graphData;
                return {};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountGraph(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.className.includes("node") && e.dataset.id === "p1")).toBe(true));
        const p1Node = root.all.find(e => e.className.includes("node") && e.dataset.id === "p1")!;
        const canvas = root.all.find(e => e.className.includes("graph-canvas"))!;
        (canvas as unknown as {onclick?: (e: {target: unknown}) => void}).onclick?.({target:p1Node});
        const side = root.all.find(e => e.className.includes("graph-side"))!;
        expect(side.hidden).toBe(false);
        expect(side.textContent).not.toContain("Ended Child");
        expect(side.textContent).not.toContain("repo-1");
        // Remove p1Node from DOM and click close -> focus rests on canvas (not body):
        p1Node.remove();
        const closeBtn = side.all.find(e => e.dataset.key === "close")!;
        click(closeBtn);
        expect(document.activeElement).toBe(canvas);
        panel.dispose();
    });

    it("P4C-8 & P4C-10: home edit restores hidden board when widgets exist, hides it when empty, and tiles.css prevents narrow close overlap", async () => {
        const css = readFileSync(join(process.cwd(),"web/home/tiles.css"),"utf8");
        expect(css).toContain(".tile[data-open] header{padding-right:34px}");
        expect(css).toMatch(/@container \(max-width:560px\)\{[^\n]*\.tile\[data-open\]>\.tile-close\{right:8px;top:13px\}/);

        for (const hasWidgets of [true,false]) {
            const doc = {
                schemaVersion:1,id:"h1",title:"내 홈",columns:12,
                widgets:hasWidgets ? [{id:"w1",type:"ccc.issues",rect:[0,0,6,4]}] : [],
                home:{main:"assistant",hidden:["board"],order:["assistant","work","board"]},
            };
            dashboardListMock = () => ({items:[{id:"h1",revision:1,builtin:false,doc}],selected:"h1"});
            const app = {
                request:vi.fn(async (action: string) => {
                    if (action === "dashboardCatalog") return {automations:[],projects:[],widgets:[]};
                    if (action === "dashboardList") return dashboardListMock();
                    return {};
                }),
                onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
            } as unknown as App;
            setPage({
                app,
                store:{on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,home:() => ({id:"h1"}),setHome() {}},
                connection:{online:() => true,onChange:() => () => undefined},
            } as never);
            const homeWrap = document.createElement("div") as unknown as StandInElement;
            const pageEl = document.createElement("div") as unknown as StandInElement;
            const foot = document.createElement("div") as unknown as StandInElement;
            const boardEl = document.createElement("div") as unknown as StandInElement;
            const assistEl = document.createElement("div") as unknown as StandInElement;
            homeWrap.append(pageEl);
            pageEl.append(assistEl,boardEl,foot);
            document.body.append(homeWrap as unknown as Node);
            const ac = new AbortController();
            const done = editHome({
                app,
                page:pageEl as unknown as HTMLElement,
                foot:foot as unknown as HTMLElement,
                parts:[
                    {id:"assistant",title:"어시스턴트",element:assistEl as unknown as HTMLElement},
                    {id:"board",title:"내 위젯",element:boardEl as unknown as HTMLElement},
                ],
                signal:ac.signal,
                saved:() => undefined,
            });
            await vi.waitFor(() => expect(pageEl.all.some(e => e.dataset.action === "add")).toBe(true));
            const addBtn = pageEl.all.find(e => e.dataset.action === "add") as StandInElement & {popoverTargetElement: StandInElement};
            addBtn.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
            const boardOption = addBtn.popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("내 위젯"));
            expect(Boolean(boardOption)).toBe(hasWidgets);
            if (boardOption) {
                click(boardOption);
                expect(boardEl.hidden).toBe(false);
            }
            ac.abort();
            await done;
            homeWrap.remove();
        }
    });

    it("P4C-12: applet dirty() resolves default choices[0] for required choice inputs on unrun applets", () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const app = {
            request:vi.fn(async () => ({runs:[],notices:[]})),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountApplet(root as unknown as HTMLElement,app,{
            id:"ap1",rule:"r1",name:"배포",enabled:true,
            inputs:[
                {name:"브랜치",kind:"choice",choices:["main","dev"]},
                {name:"메모",kind:"text",optional:true},
            ],
        } as never,{covers() {},open() {},edit() {},remove() {}});
        expect(panel.dirty?.()).toBe(false);
        const memo = root.all.find(e => e.tag === "input") as StandInElement & {value: string};
        memo.value = "x";
        memo.dispatchEvent(new Event("input"));
        expect(panel.dirty?.()).toBe(true);
        memo.value = "";
        memo.dispatchEvent(new Event("input"));
        expect(panel.dirty?.()).toBe(false);

        const sel = root.all.find(e => e.className.includes("ui-select")) as StandInElement & {popoverTargetElement: StandInElement};
        sel.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        click(sel.popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("dev"))!);
        expect(panel.dirty?.()).toBe(true);
        sel.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        click(sel.popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("main"))!);
        expect(panel.dirty?.()).toBe(false);
        panel.dispose();
    });
});

describe("Wave P4-C: UI primitive & contrast regressions", () => {
    it("P4C-14: showTip refuses detached/hidden targets and observes attribute changes while ignoring tip-only mutations", () => {
        const detached = document.createElement("button") as unknown as StandInElement;
        showTip(detached as unknown as Element,"숨김");
        expect(inPage(document.body).all.some(e => e.className.includes("ui-tip") && e.matches(":popover-open"))).toBe(false);

        const visibleEl = document.createElement("button") as unknown as StandInElement;
        document.body.append(visibleEl as unknown as Node);
        showTip(visibleEl as unknown as Element,"보임");
        const tipEl = inPage(document.body).all.find(e => e.className.includes("ui-tip"))!;
        expect(tipEl.matches(":popover-open")).toBe(true);
        const obs = observerCallbacks.at(-1)!;
        expect(obs.opts.at(-1)?.attributes).toBe(true);
        expect(obs.opts.at(-1)?.attributeFilter).toBeUndefined();

        // Calling showTip on another hidden element hides any previously open tip:
        showTip(detached as unknown as Element,"숨김");
        expect(tipEl.matches(":popover-open")).toBe(false);

        // Re-open on visibleEl; mutations targeting only tip itself do not hide tip:
        showTip(visibleEl as unknown as Element,"보임");
        expect(tipEl.matches(":popover-open")).toBe(true);
        visibleEl.hidden = true;
        obs.cb([{target:tipEl as unknown as Node} as MutationRecord]);
        expect(tipEl.matches(":popover-open")).toBe(true);

        // Non-tip attribute mutation hides tip immediately:
        obs.cb([{target:visibleEl as unknown as Node} as MutationRecord]);
        expect(tipEl.matches(":popover-open")).toBe(false);
    });

    it("P4C-15: code() skips DOM/selection/tooltip updates after clipboard settles if detached or hidden", async () => {
        let resolveClip!: () => void;
        let rejectClip!: (e: unknown) => void;
        vi.stubGlobal("navigator",{clipboard:{writeText:vi.fn(() => new Promise<void>((res,rej) => { resolveClip = res; rejectClip = rej; }))}});
        const selectAllChildren = vi.fn();
        vi.stubGlobal("getSelection",() => ({selectAllChildren}));

        const box1 = code("echo 1","명령") as unknown as StandInElement;
        document.body.append(box1 as unknown as Node);
        const copy1 = box1.all.find(e => e.tag === "button")!;
        const said1 = box1.all.find(e => e.className.includes("ui-said"))!;
        click(copy1);
        box1.remove();
        resolveClip();
        await new Promise(r => setTimeout(r,10));
        expect(said1.textContent).toBe("");
        expect(inPage(document.body).all.some(e => e.className.includes("ui-tip") && e.matches(":popover-open"))).toBe(false);

        const box2 = code("echo 2","명령") as unknown as StandInElement;
        document.body.append(box2 as unknown as Node);
        const copy2 = box2.all.find(e => e.tag === "button")!;
        click(copy2);
        box2.remove();
        rejectClip(new Error("denied"));
        await new Promise(r => setTimeout(r,10));
        expect(selectAllChildren).not.toHaveBeenCalled();

        // Hidden (still connected) target also skips DOM/tooltip/selection updates:
        const box3 = code("echo 3","명령") as unknown as StandInElement;
        document.body.append(box3 as unknown as Node);
        const copy3 = box3.all.find(e => e.tag === "button")!;
        const said3 = box3.all.find(e => e.className.includes("ui-said"))!;
        click(copy3);
        box3.hidden = true;
        resolveClip();
        await new Promise(r => setTimeout(r,10));
        expect(said3.textContent).toBe("");
        expect(inPage(document.body).all.some(e => e.className.includes("ui-tip") && e.matches(":popover-open"))).toBe(false);
        box3.remove();

        const box4 = code("echo 4","명령") as unknown as StandInElement;
        document.body.append(box4 as unknown as Node);
        const copy4 = box4.all.find(e => e.tag === "button")!;
        click(copy4);
        box4.hidden = true;
        rejectClip(new Error("denied"));
        await new Promise(r => setTimeout(r,10));
        expect(selectAllChildren).not.toHaveBeenCalled();
        box4.remove();
    });

    it("P4C-16: form() guards begin/submit on closed or blocked dialogs while preserving openPrepared() prepare-then-unblock flow", async () => {
        // 1) begin:true with blocked accept and NO prepare -> submit must NOT run:
        const submit1 = vi.fn();
        const ac1 = new AbortController();
        const p1 = form({title:"잠김",about:"t1",action:"확인",body:[],begin:true,signal:ac1.signal,opened:set => set({blocked:"잠김"}),submit:submit1,failed:() => ""});
        await new Promise(r => setTimeout(r,10));
        expect(submit1).not.toHaveBeenCalled();
        ac1.abort();
        await expect(p1).resolves.toBe(false);

        // 2) begin:true aborted synchronously before microtask -> submit must NOT run:
        const submit2 = vi.fn();
        const ac2 = new AbortController();
        const p2 = form({title:"취소됨",about:"t2",action:"확인",body:[],begin:true,signal:ac2.signal,submit:submit2,failed:() => ""});
        ac2.abort();
        await expect(p2).resolves.toBe(false);
        await new Promise(r => setTimeout(r,10));
        expect(submit2).not.toHaveBeenCalled();

        // 3) openPrepared() flow: begin:true + accept initially blocked + prepare() unblocks accept -> prepare AND submit BOTH run!
        let setMain!: (s: {blocked?: string}) => void;
        const submit3 = vi.fn();
        const p3 = form({
            title:"준비",about:"t3",action:"열기",body:[],begin:true,
            opened:set => { setMain = set; set({blocked:"컨테이너 확인 중"}); },
            async prepare() { setMain({blocked:""}); },
            submit:submit3,failed:() => "",
        });
        await expect(p3).resolves.toBe(true);
        expect(submit3).toHaveBeenCalledTimes(1);

        // 4) begin:true + prepare() resolves while accept is STILL blocked -> submit must NOT run!
        const submit4 = vi.fn();
        const ac4 = new AbortController();
        const p4 = form({
            title:"여전히 잠김",about:"t4",action:"열기",body:[],begin:true,signal:ac4.signal,
            opened:set => set({blocked:"잠김"}),
            async prepare() {},
            submit:submit4,failed:() => "",
        });
        await new Promise(r => setTimeout(r,10));
        expect(submit4).not.toHaveBeenCalled();
        ac4.abort();
        await expect(p4).resolves.toBe(false);
    });

    it("P4C-17: beside() accepts viewport Place directly and movingMenu ignores transformed dialog anchor offset", () => {
        const list = document.createElement("div") as unknown as StandInElement;
        beside(list as unknown as HTMLElement,{left:120,top:80,width:40,height:20});
        expect(list.style.left).toBe("120px");
        expect(list.style.top).toBe("104px");

        const dlg = document.createElement("dialog") as unknown as StandInElement & {showModal(): void};
        document.body.append(dlg as unknown as Node);
        dlg.showModal();
        const mm = movingMenu();
        mm.open({left:120,top:80,width:0,height:0},[{label:"항목",run() {}}],() => null);
        // Simulate transformed dialog shifting anchor's getBoundingClientRect away from viewport coords:
        const anchor = dlg.all.find(e => e.className.includes("ui-menu-anchor"))! as StandInElement & {getBoundingClientRect: () => DOMRect};
        anchor.getBoundingClientRect = () => ({left:500,top:400,right:500,bottom:400,width:0,height:0,x:500,y:400,toJSON:() => ({})} as DOMRect);
        mm.open({left:120,top:80,width:0,height:0},[{label:"항목",run() {}}],() => null);
        const menuEl = dlg.all.find(e => e.className.split(" ").includes("ui-menu"))!;
        expect(menuEl.style.left).toBe("120px");
        expect(menuEl.style.top).toBe("84px");
        mm.close();
        dlg.remove();
    });

    it("P4C-18 & P4C-19: clock delays bare 오전/오후 1-2 digit input until complete or change; contrast.css includes all 7 forced-colors rules", () => {
        const emitted: string[] = [];
        const el = clock({oninput:v => emitted.push(v)}) as unknown as StandInElement & {value: string};
        for (const partial of ["오전 1","오후 1","오후 3","오전 12"]) {
            el.value = partial;
            el.dispatchEvent(new Event("input"));
        }
        expect(emitted).toEqual([]);
        el.value = "오전 10시";
        el.dispatchEvent(new Event("input"));
        expect(emitted).toEqual(["10:00"]);
        el.value = "오전 1";
        el.dispatchEvent(new Event("change"));
        expect(emitted).toEqual(["10:00","01:00"]);

        const css = readFileSync(join(process.cwd(),"web/ui/contrast.css"),"utf8");
        expect(css).toContain(".ui-row-main[aria-disabled=true]");
        expect(css).toContain(".ui-check:has(:disabled,[aria-disabled=true])");
        expect(css).toContain(".live-screen:focus-within canvas");
        expect(css).toContain(".cm-searchMatch.cm-searchMatch-selected");
        expect(css).toContain(".talk-option[aria-pressed=true]");
        expect(css).toContain(".home-ring:before");
        expect(css).toContain(".graph-canvas .node:is(:focus-visible,.selected) rect");
        expect(css).toContain(".auto-block[data-drop]:after");
    });
});
