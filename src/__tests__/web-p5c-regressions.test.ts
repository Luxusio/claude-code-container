import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edgeBend, layoutGraph, node } from "../dashboard/domain/graph-layout.js";
import type { Graph } from "../dashboard/domain/graph.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { choicesFrom } from "../../web/automation/choices.js";
import type { Catalog, RuleDetail } from "../../web/automation/model.js";
import { mount as mountAutomation } from "../../web/automation/panel.js";
import { drawGraph } from "../../web/graph/draw.js";
import { mount as mountTiles } from "../../web/home/tiles.js";
import { issuesView } from "../../web/integrations/issues.js";
import type { State as IntegrationState } from "../../web/integrations/model.js";
import type { Host } from "../../web/integrations/panel.js";
import type { List as PluginList, Plugin } from "../../web/plugins/model.js";
import { mount as mountPlugins } from "../../web/plugins/panel.js";
import { mount as mountTools } from "../../web/tools/panel.js";
import { clock } from "../../web/ui/molecules/clock.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

function setupDom() {
    standInPage();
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
    vi.stubGlobal("location",{origin:"http://localhost:3000",pathname:"/",hash:"#v/automation"});
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    const docTarget = new EventTarget();
    Object.assign(document,{
        hidden:false,
        activeElement:document.body,
        addEventListener:docTarget.addEventListener.bind(docTarget),
        removeEventListener:docTarget.removeEventListener.bind(docTarget),
        dispatchEvent:docTarget.dispatchEvent.bind(docTarget),
        querySelector:(sel: string) => inPage(document.body).querySelector(sel),
        querySelectorAll:(sel: string) => inPage(document.body).querySelectorAll(sel),
    });
    const enhance = (el: StandInElement) => {
        const nodeEl = el as StandInElement & {
            value?: string;
            type?: string;
            checked?: boolean;
            disabled?: boolean;
            open?: boolean;
            validity?: {badInput: boolean};
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            setSelectionRange?: () => void;
            popoverTargetElement?: StandInElement | null;
            replaceWith?: (...items: (StandInElement | string)[]) => void;
        };
        const matchSimple = (el: StandInElement, sel: string) => {
            const s = sel.trim();
            if (s.startsWith(".")) return el.className.split(" ").includes(s.slice(1));
            if (s.startsWith("[") && s.endsWith("]")) return el.hasAttribute(s.slice(1,-1));
            return el.tag === s;
        };
        nodeEl.querySelectorAll = (sel: string) => {
            const parts = sel.split(",").map(s => s.trim()).filter(Boolean);
            return nodeEl.all.filter(el => parts.some(p => matchSimple(el,p)));
        };
        const origSetAttr = nodeEl.setAttribute.bind(nodeEl);
        nodeEl.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") nodeEl.className = value;
            else if (name.startsWith("data-")) nodeEl.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        Object.defineProperty(nodeEl,"childNodes",{get:() => nodeEl.children,configurable:true});
        Object.defineProperty(nodeEl,"parentElement",{get:() => (nodeEl as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(nodeEl,"tagName",{get:() => nodeEl.tag.toUpperCase(),configurable:true});
        Object.defineProperty(nodeEl,"isConnected",{get:() => inPage(document.body).contains(nodeEl),set() {},configurable:true});
        Object.defineProperty(nodeEl,"classList",{get:() => {
            const names = () => nodeEl.className.split(" ").filter(Boolean);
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
        nodeEl.value = "";
        nodeEl.validity = {badInput:false};
        nodeEl.scrollIntoView = vi.fn();
        nodeEl.checkVisibility = () => {
            let cur: StandInElement | undefined = nodeEl;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        nodeEl.setSelectionRange = () => undefined;
        (nodeEl as unknown as {compareDocumentPosition: () => number}).compareDocumentPosition = () => 4;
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
        const origReplace = nodeEl.replaceChildren.bind(nodeEl);
        nodeEl.replaceChildren = (...items: (StandInElement | string)[]) => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && ae !== nodeEl && nodeEl.contains(ae) && !items.some(i => i instanceof StandInElement && i.contains(ae))) {
                (document as unknown as {activeElement: unknown}).activeElement = document.body;
            }
            origReplace(...items);
        };
        nodeEl.replaceWith = (...items: (StandInElement | string)[]) => {
            const parent = (nodeEl as unknown as {parent?: StandInElement}).parent;
            if (!parent) return;
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && nodeEl.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            const idx = parent.children.indexOf(nodeEl);
            if (idx < 0) return;
            (nodeEl as unknown as {parent?: StandInElement}).parent = undefined;
            const added = items.filter((i): i is StandInElement => i instanceof StandInElement);
            for (const a of added) (a as unknown as {parent?: StandInElement}).parent = parent;
            parent.children.splice(idx,1,...added);
        };
        const origDispatch = nodeEl.dispatchEvent.bind(nodeEl);
        nodeEl.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (nodeEl as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(nodeEl,ev);
            return res;
        };
        (nodeEl as unknown as {requestSubmit: () => void}).requestSubmit = () => {
            nodeEl.dispatchEvent(new Event("submit",{cancelable:true}));
        };
        (nodeEl as unknown as {click: () => void}).click = () => {
            nodeEl.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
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
}

beforeEach(() => { setupDom(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Step 4 Wave P5-C regressions", () => {
    it("P5C-1: layoutGraph & drawGraph shift column-0 left-curving edges inside viewBox without shifting normal created trees", () => {
        const s = (id: string, title: string) => ({id,title,project:"p",state:"running" as const,runtime:"claude",phase:"open" as const,completed:false,external:false,subagents:[]});
        const view = {kinds:new Set(["created","talks","uses"] as const),hideEnded:false,search:"",projects:new Map([["p","가게"]])};

        const talksGraph: Graph = {
            sessions:[s("s1","첫째"),s("s2","둘째")],
            checkouts:[],
            edges:[{kind:"talks",from:"s1",to:"s2"}],
        };
        const drawing = layoutGraph(talksGraph,view);
        expect(edgeBend).toBe(46);
        expect(drawing.nodes[0].x).toBeGreaterThanOrEqual(51);
        expect(drawing.headers[0].x).toBe(drawing.nodes[0].x);
        for (const n of drawing.nodes) expect(n.x + node.width).toBeLessThanOrEqual(drawing.width);

        const {svg} = drawGraph(talksGraph,view);
        const pathEl = inPage(svg).all.find(e => e.tag === "path" && e.className.split(" ").includes("edge"))!;
        const d = pathEl.getAttribute("d")!;
        const match = /^M([\d.-]+) ([\d.-]+)C([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)$/.exec(d);
        expect(match).not.toBeNull();
        const [,x1s,,cx1s,,cx2s,,x2s] = match!;
        const bxMid = 0.125 * Number(x1s) + 0.375 * Number(cx1s) + 0.375 * Number(cx2s) + 0.125 * Number(x2s);
        expect(bxMid - 1.1).toBeGreaterThan(0);
        expect(bxMid).toBeLessThan(drawing.width);

        const treeGraph: Graph = {
            sessions:[s("p1","부모"),s("c1","자식")],
            checkouts:[],
            edges:[{kind:"created",from:"p1",to:"c1"}],
        };
        const treeDrawing = layoutGraph(treeGraph,view);
        expect(treeDrawing.nodes.find(n => n.session?.id === "p1")!.x).toBe(16);
    });

    it("P5C-2: collapsing an expanded home tile falls back to restFocus(tile) when .tile-open is not visible", async () => {
        const homeDoc = {
            version:1 as const,
            title:"내 홈",
            columns:6,
            widgets:[],
            home:{order:["notices"],hidden:["work","todo","reviews","plan"],sizes:{notices:"small" as const}},
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") return {items:[{id:"h1",title:"내 홈",revision:1,builtin:false,doc:homeDoc}],selected:"h1"};
                if (action === "dashboardWidgets") return {widgets:[]};
                if (action === "appletList") return {applets:[]};
                if (action === "inboxList") return {notices:[{id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"내용",at:1,project:"p",feature:"agent",attention:true,answerable:true,reply:true,read:false}]};
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "dashboardQuery") return {rows:[]};
                if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({
            app,
            store:{
                home:() => ({id:"h1",elsewhere:[]}),
                view:() => ({page:"home"}),
                projects:() => [{id:"p",name:"가게",checkouts:[]}],
                project:() => ({id:"p",name:"가게",checkouts:[]}),
                sessions:() => [],
                session:() => undefined,
                on:() => () => undefined,
                options:() => ({defaultTool:"claude",missing:[]}),
            },
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountTiles(root,app,{});
        panel.setVisible(true);
        const tileOf = () => inPage(root).all.find(e => e.dataset.part === "notices");
        await vi.waitFor(() => expect(tileOf() && inPage(tileOf()!).all.some(e => e.className.split(" ").includes("tile-open"))).toBe(true));

        const tile = tileOf()!;
        const openBtn = inPage(tile).all.find(e => e.className.split(" ").includes("tile-open")) as unknown as StandInElement & {checkVisibility: () => boolean};
        const closeBtn = inPage(tile).all.find(e => e.className.split(" ").includes("tile-close")) as unknown as StandInElement & {checkVisibility: () => boolean};

        click(openBtn);
        expect(tile.hasAttribute("data-open")).toBe(true);
        click(closeBtn);
        expect(document.activeElement).toBe(openBtn);

        click(openBtn);
        openBtn.checkVisibility = () => false;
        (document as unknown as {activeElement: unknown}).activeElement = document.body;
        click(closeBtn);
        expect(document.activeElement).toBe(tile);
        expect((tile as unknown as {tabIndex?: number}).tabIndex).toBe(-1);
        panel.dispose();
    });

    it("P5C-3: clock does not prematurely emit 13:23 on 3-digit '오후 123', emits 12:30 on '오후 1230', and commits '오후 930' on change", () => {
        const emitted: string[] = [];
        const el = clock({value:"09:00",label:"시각",oninput:v => emitted.push(v)});
        const inp = el as unknown as StandInElement & {value: string};
        for (const partial of ["오후 1","오후 12","오후 123"]) {
            inp.value = partial;
            inp.dispatchEvent(new Event("input",{bubbles:true}));
        }
        expect(emitted).toEqual([]);
        inp.value = "오후 1230";
        inp.dispatchEvent(new Event("input",{bubbles:true}));
        expect(emitted).toEqual(["12:30"]);

        emitted.length = 0;
        inp.value = "오후 930";
        inp.dispatchEvent(new Event("input",{bubbles:true}));
        expect(emitted).toEqual([]);
        inp.dispatchEvent(new Event("change",{bubbles:true}));
        expect(emitted).toEqual(["21:30"]);
    });

    it("P5C-6: automation drawHead refreshes webhookPart when reread observes external webhook change", async () => {
        let onRules: (() => void) | undefined;
        let currentRule: RuleDetail = {
            id:"r1",name:"웹훅 자동화",enabled:true,revision:1,active:1,versions:[],reviewed:[],since:0,problems:[],unread:[],
            definition:{trigger:{type:"webhook",settings:{}},steps:[],limit:3},
            webhook:{url:"http://127.0.0.1:8888/hooks/automation/r1",ready:false},
        } as unknown as RuleDetail;
        const catalog: Catalog = {
            operations:[],
            triggers:[{id:"webhook",title:"웹훅",output:{}},{id:"manual",title:"직접",output:{}}],
            events:[],
            codeError:null,
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") return catalog;
                if (action === "automationList") return {rules:[{id:"r1",name:"웹훅 자동화",enabled:true,trigger:"webhook"}]};
                if (action === "automationRead") return structuredClone(currentRule);
                if (action === "automationChoices") return {checkouts:[],repositories:[],profiles:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "projectList") return {projects:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "pageSettings") return {defaultTool:"claude"};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(events: string[], cb: () => void) => {
                if (events.includes("automation.rules")) onRules = cb;
                return () => {};
            },
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountAutomation(root,app,{automation:"r1"});
        panel.setVisible(true);
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("http://127.0.0.1:8888/hooks/automation/r1"));
        expect(inPage(root).textContent).toContain("비밀 값 만들기");

        currentRule = {
            ...structuredClone(currentRule),
            revision:2,
            webhook:{url:"http://127.0.0.1:9999/hooks/automation/r1",ready:true,before:"http://127.0.0.1:8888/hooks/automation/r1"},
        };
        onRules?.();
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("http://127.0.0.1:9999/hooks/automation/r1"));
        expect(inPage(root).textContent).toContain("주소가 바뀌었습니다");
        expect(inPage(root).textContent).toContain("비밀 값 다시 만들기");

        // P5C-4 race guard: edit name while automationEnable's follow-up automationList is in flight -> panel replaced() re-checks edited(w) and preserves edit as conflict instead of overwriting!
        let resolveEnableList!: (v: unknown) => void;
        let holdNextList = false;
        const origReq = app.request as ReturnType<typeof vi.fn>;
        const baseImpl = origReq.getMockImplementation() as (action: string, params?: unknown) => Promise<unknown>;
        origReq.mockImplementation(async (action: string, params?: unknown) => {
            if (action === "automationEnable") return {...structuredClone(currentRule),revision:5,name:"서버가 바꾼 이름",enabled:false};
            if (action === "automationList" && holdNextList) { holdNextList = false; return new Promise(resolve => { resolveEnableList = resolve; }); }
            return baseImpl(action,params);
        });
        holdNextList = true;
        const toggleBox = inPage(root).all.find(e => e.tag === "input" && e.getAttribute("role") === "switch") as unknown as StandInElement & {checked: boolean};
        toggleBox.checked = false;
        toggleBox.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(resolveEnableList).toBeDefined());
        // User types a local edit while list(send) is still awaiting:
        const findNameInput = () => inPage(root).all.find(e => e.tag === "input" && ((e as unknown as {ariaLabel?: string}).ariaLabel === "자동화 이름" || e.getAttribute("aria-label") === "자동화 이름")) as unknown as StandInElement & {value: string};
        const nameInput = findNameInput();
        nameInput.value = "내가 고친 이름";
        nameInput.dispatchEvent(new Event("input",{bubbles:true}));
        resolveEnableList({rules:[{id:"r1",name:"서버가 바꾼 이름",enabled:false,trigger:"webhook"}]});
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("다른 곳에서 이 자동화를 바꿨습니다"));
        expect(findNameInput().value).toBe("내가 고친 이름");
        panel.dispose();
    });

    it("P5C-7: automation choices.loadAccounts() returns true when last account is deleted and false when unchanged", async () => {
        let accounts: Array<{id: string; alias: string; runtime: string}> = [];
        const app = {
            request:vi.fn(async () => ({accounts,profiles:[{name:"work",accounts:["a1"]}]})),
        } as unknown as App;
        const choices = choicesFrom(app);

        expect(await choices.loadAccounts()).toBe(false);
        choices.forgetAccounts();
        accounts = [{id:"a1",alias:"회사",runtime:"claude"}];
        expect(await choices.loadAccounts()).toBe(true);
        expect((await choices.of()).accounts).toEqual([{id:"a1",label:"회사 · Claude · work"}]);

        choices.forgetAccounts();
        expect(await choices.loadAccounts()).toBe(false);

        choices.forgetAccounts();
        accounts = [];
        expect(await choices.loadAccounts()).toBe(true);
        expect((await choices.of()).accounts).toEqual([]);
    });

    it("P5C-8: tools panel sends toolChoose through app.change (never app.request) and survives dispose", async () => {
        let resolveChoose!: (v: unknown) => void;
        const changed: string[] = [];
        const request = vi.fn(async (action: string) => {
            if (action === "toolList") return {tools:[{tool:"claude",looked:[{source:"chosen",where:"/custom/claude"}],found:{file:"/custom/claude",args:[],path:"/custom/claude",source:"chosen",version:"1.0.0"}}]};
            return {};
        });
        const change = vi.fn(async ({run,done}: {run: (send: App["request"]) => Promise<unknown>; done: () => string}) => {
            const value = await run(((action: string) => {
                changed.push(action);
                return new Promise(resolve => { resolveChoose = resolve; });
            }) as unknown as App["request"]);
            return {value,told:false,message:done()};
        });
        const app = {
            request,
            change,
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountTools(root,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(inPage(root).all.some(e => e.tag === "button" && e.textContent === "자동으로 찾기")).toBe(true));

        const autoBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "자동으로 찾기")!;
        click(autoBtn);
        await vi.waitFor(() => expect(resolveChoose).toBeDefined());
        expect(changed).toEqual(["toolChoose"]);
        expect(request.mock.calls.some(([a]) => a === "toolChoose")).toBe(false);

        panel.dispose();
        resolveChoose({});
        await new Promise(done => setTimeout(done,10));
        expect(app.failed).not.toHaveBeenCalled();
    });

    it("P5C-9 & P5C-10: integrations choose() invalidates stale search & clears problem, and linked() restores focus on MR create & re-check", async () => {
        const searchCalls: Array<{resolve: (v: unknown) => void; reject: (e: unknown) => void}> = [];
        const mergeCreateCalls: Array<{resolve: (v: unknown) => void; reject: (e: unknown) => void}> = [];
        let linkResult: unknown = {repositories:[{checkout:"c1",kind:"github",connection:"c-ok",repository:"org/repo",source:"feat",target:"main",requests:[]}]};
        const app = {
            request:vi.fn((action: string) => {
                if (action === "integrationIssues") return new Promise((resolve,reject) => { searchCalls.push({resolve,reject}); });
                if (action === "integrationMergeRequests") return Promise.resolve(linkResult);
                if (action === "integrationMergeCreate") return new Promise((resolve,reject) => { mergeCreateCalls.push({resolve,reject}); });
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        const makeState = (watches: unknown[], records: unknown[] = []): IntegrationState => ({
            limit:3,revision:1,kinds:[],
            connections:[
                {id:"c-ok",kind:"github",name:"GH",baseUrl:"https://github.com",token:true,tracks:true},
                {id:"c-no",kind:"github",name:"GH-no-token",baseUrl:"https://github.com",token:false,tracks:true},
            ],
            watches,
            records,
            mapping:{solutionField:"s",cycleField:"c",runtime:"claude",environment:"local",profile:"default",solutions:[]},
        } as unknown as IntegrationState);
        const w1 = {id:"w1",connection:"c-ok",query:"is:open",everySeconds:300,enabled:true,autoStart:false};
        const w2 = {id:"w2",connection:"c-no",query:"is:open",everySeconds:300,enabled:false,autoStart:false};
        const rec1 = {id:"run1",connection:"c-ok",key:"GH-1",state:"started",main:"running",at:1,checkouts:[{checkout:"c1",repository:"org/repo"}]};
        let state = makeState([w1,w2],[rec1]);
        const host = {
            app,
            request:(action: string, params?: object) => app.request(action as never,params as never),
            change:app.change,
            projects:() => [],
            state:() => state,
            alive:() => true,
            visible:() => true,
            signal:() => new AbortController().signal,
            refresh:async () => true,
            reload:async () => true,
            act:async (run: () => Promise<unknown>, opts?: {place?: HTMLElement; again?: () => unknown; check?: () => unknown}) => {
                opts?.place?.replaceChildren();
                try { return await run(); }
                catch {
                    if (opts?.place) {
                        const btn = document.createElement("button");
                        btn.textContent = "상태 확인";
                        btn.addEventListener("click",() => void (opts.check ?? opts.again)?.());
                        opts.place.replaceChildren(btn);
                    }
                    return undefined;
                }
            },
            carryOut:async (_about: string, _done: string, run: (send: App["request"]) => Promise<unknown>) => run(app.request),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
            wrong:vi.fn((place: HTMLElement, text: string) => { place.textContent = text; }),
            show:vi.fn(),
            select:vi.fn(),
            explain:vi.fn(),
        } as unknown as Host;

        const view = issuesView(host);
        document.body.append(view.element);
        view.update(state);
        // P5C-9(a): First search rejects -> problem shows notice -> removing w1 calls choose(w2) where !usable(w2) -> MUST clear stale problem directly!
        await vi.waitFor(() => expect(searchCalls).toHaveLength(1));
        searchCalls[0].reject(new RequestError("offline","offline",undefined,{kind:"outside"}));
        await vi.waitFor(() => expect(inPage(view.element).all.some(e => e.className.split(" ").includes("ig-problem") && e.textContent.includes("상태 확인"))).toBe(true));
        state = makeState([w2],[rec1]);
        view.update(state);
        expect(inPage(view.element).all.some(e => e.className.split(" ").includes("ig-problem") && e.textContent.includes("상태 확인"))).toBe(false);

        // P5C-9(b): Switch back to w1, start search #2, then remove w1 before search #2 resolves -> stale issues must NOT render into w2!
        state = makeState([w1],[rec1]);
        view.update(state);
        await vi.waitFor(() => expect(searchCalls).toHaveLength(2));
        state = makeState([w2],[rec1]);
        view.update(state);
        searchCalls[1].resolve({issues:[{key:"GH-99",title:"오래된 이슈",status:"Open",url:"https://github.com/org/repo/issues/99",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        await new Promise(done => setTimeout(done,10));
        expect(inPage(view.element).textContent).not.toContain("오래된 이슈");

        // P5C-10: Open MR card for rec1 -> test create() & look() focus restoration!
        const mrBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "병합 요청")!;
        click(mrBtn);
        await vi.waitFor(() => expect(inPage(view.element).all.some(e => e.tag === "button" && e.textContent === "PR 만들기")).toBe(true));
        const createBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "PR 만들기")!;
        const box1 = createBtn.closest(".ig-card")!;
        createBtn.focus();
        click(createBtn);
        await vi.waitFor(() => expect(mergeCreateCalls).toHaveLength(1));
        mergeCreateCalls[0].resolve({id:"42",url:"https://github.com/org/repo/pull/42",state:"open",source:"feat",target:"main"});
        await vi.waitFor(() => expect(inPage(view.element).textContent).toContain("PR #42"));
        expect(document.activeElement).toBe(box1);
        expect((box1 as unknown as {tabIndex?: number}).tabIndex).toBe(-1);

        // Toggle MR panel closed and reopen to test look() replacing box with next when "상태 확인" is focused:
        click(mrBtn);
        linkResult = {repositories:[{checkout:"c1",kind:"github",connection:"c-ok",repository:"org/repo",source:"feat",target:"main",requests:[]}]};
        click(mrBtn);
        await vi.waitFor(() => expect(inPage(view.element).all.some(e => e.tag === "button" && e.textContent === "PR 만들기")).toBe(true));
        const createBtn2 = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "PR 만들기")!;
        click(createBtn2);
        await vi.waitFor(() => expect(mergeCreateCalls).toHaveLength(2));
        mergeCreateCalls[1].reject(new RequestError("unconfirmed","unsure",undefined,{kind:"unsure"}));
        await vi.waitFor(() => expect(inPage(view.element).all.some(e => e.tag === "button" && e.textContent === "상태 확인")).toBe(true));
        const checkBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "상태 확인")!;
        const oldBox = checkBtn.closest(".ig-card")!;
        checkBtn.focus();
        linkResult = {repositories:[{checkout:"c1",kind:"github",connection:"c-ok",repository:"org/repo",source:"feat",target:"main",requests:[{id:"43",url:"https://github.com/org/repo/pull/43",state:"open",source:"feat",target:"main"}]}]};
        click(checkBtn);
        await vi.waitFor(() => expect(inPage(view.element).textContent).toContain("PR #43"));
        const newBox = inPage(view.element).all.find(e => e.className.split(" ").includes("ig-card") && e.textContent.includes("PR #43"))!;
        expect(newBox).not.toBe(oldBox);
        expect(document.activeElement).toBe(newBox);
        expect((newBox as unknown as {tabIndex?: number}).tabIndex).toBe(-1);
    });

    it("P5C-11: plugins panel updates default project pre-selection on setScope while preserving explicit user choice", async () => {
        const enableCalls: Array<Record<string,unknown>> = [];
        const plugin: Plugin = {
            id:"p-ext",name:"메모 플러그인",state:"review",source:{type:"folder",path:"/ext/memo"},follow:true,projects:[],
            omitted:[],doubtful:[],versions:[],settings:[],
            waiting:{revision:"rev1",version:"1.0.0",approved:false,permissions:[],provides:[],domains:[],servers:[{name:"s",runs:"cmd"}],skills:[],views:[],automations:[],needs:[],files:[],added:{main:false,servers:false,provides:[],permissions:[],domains:[]}},
        } as unknown as Plugin;
        const data: PluginList = {
            plugins:[plugin],
            shipped:[],
            builtin:[],
            projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
        };
        const app = {
            request:vi.fn(async (action: string) => action === "pluginList" ? structuredClone(data) : {}),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({
                value:await run(((action: string, params: Record<string,unknown>) => {
                    if (action === "pluginApprove") enableCalls.push(params);
                    return Promise.resolve(structuredClone(data));
                }) as unknown as App["request"]),
                told:false,
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountPlugins(root,app,{project:"p1"});
        panel.setVisible(true);
        const boxes = () => inPage(root).all.filter(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox" && (e as unknown as {name?: string}).name !== "project/all") as unknown as Array<StandInElement & {checked: boolean}>;
        await vi.waitFor(() => expect(boxes()).toHaveLength(2));
        expect(boxes().map(b => b.checked)).toEqual([true,false]);

        panel.setVisible(false);
        panel.setScope?.({project:"p2"});
        panel.setVisible(true);
        expect(boxes().map(b => b.checked)).toEqual([false,true]);

        panel.setScope?.({});
        expect(boxes().map(b => b.checked)).toEqual([false,false]);
        const approve = () => inPage(root).all.find(e => e.dataset.acts?.startsWith("approve/"))!;
        expect(approve().getAttribute("aria-disabled")).toBe("true");

        panel.setScope?.({project:"p2"});
        expect(boxes().map(b => b.checked)).toEqual([false,true]);
        click(approve());
        await vi.waitFor(() => expect(enableCalls).toHaveLength(1));
        expect(enableCalls[0]).toMatchObject({plugin:"p-ext",projects:["p2"]});

        // Explicit user pick (wanted) is NOT overwritten by subsequent setScope:
        const [p1Box] = boxes();
        p1Box.checked = true;
        p1Box.dispatchEvent(new Event("change",{bubbles:true}));
        panel.setScope?.({project:"p1"});
        expect(boxes().map(b => b.checked)).toEqual([true,true]);
        panel.dispose();
    });
});
