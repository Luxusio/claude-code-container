import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "../../web/app/answers.js";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountApplet } from "../../web/applet/widget.js";
import { mountWidget, type Catalog } from "../../web/dashboard/widgets.js";
import { mountNotices } from "../../web/inbox/panel.js";
import { mountItem } from "../../web/tasks/item.js";
import { drawPieces } from "../../web/tasks/pieces.js";
import { button, setButton } from "../../web/ui/atoms/button.js";
import { icon } from "../../web/ui/atoms/icon.js";
import { showTip } from "../../web/ui/atoms/tip.js";
import { contextMenu } from "../../web/ui/context.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("SVGElement",StandInElement);
    Object.assign(document,{
        hidden:false,
        activeElement:null,
        removeEventListener:vi.fn(),
        querySelector:() => null,
        querySelectorAll:() => [],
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
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on: boolean) => { node.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel.startsWith(".")) return node.all.filter(el => el.className.split(" ").includes(sel.slice(1)));
            if (sel === "[data-key]") return node.all.filter(el => el.dataset.key !== undefined);
            if (sel === '[aria-busy="true"]') return node.all.filter(el => el.getAttribute("aria-busy") === "true");
            return origQsa(sel);
        };
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            scrollIntoView?: (opts?: unknown) => void;
            checkVisibility?: () => boolean;
            scrollTo?: () => void;
        };
        enhance(node);
        node.value = "";
        node.scrollIntoView = vi.fn();
        node.checkVisibility = () => !node.hidden;
        node.scrollTo = () => undefined;
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.includes(",")) {
                for (const part of sel.split(",").map(s => s.trim())) {
                    const hit = node.closest(part);
                    if (hit) return hit;
                }
                return null;
            }
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) {
                    if (cur.className.split(" ").includes(sel.slice(1))) return cur;
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
                return null;
            }
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = node;
                while (cur) {
                    if (cur.hidden) return cur;
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
                return null;
            }
            return origClosest(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
    const baseCreateNS = document.createElementNS;
    vi.spyOn(document,"createElementNS").mockImplementation(((_ns: string, tag: string) => {
        const node = baseCreateNS(_ns,tag) as unknown as StandInElement;
        enhance(node);
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) {
                    if (cur.className.split(" ").includes(sel.slice(1))) return cur;
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
                return null;
            }
            return origClosest(sel);
        };
        return node as unknown as Element;
    }) as typeof document.createElementNS);
}

beforeEach(() => {
    setupDom();
    setPage({store:{on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,options:() => ({defaultTool:"claude",missing:[]})},connection:{online:() => true,onChange:() => () => undefined}} as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Wave P3-B: tasks & inbox regressions", () => {
    it("P3B-1, P3B-2, P3B-4: task item uses per-task give key, skips inboxList without session, keeps blocked reason on non-question notices", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let inboxCalls = 0;
        let currentTask: Record<string,unknown> = {
            id:"t1",project:"p1",title:"세션 없는 작업",state:"todo",steps:[],log:[],pieces:[],
            shown:{state:"todo"},
        };
        let notices: Notice[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "taskList") return {tasks:[{id:String(currentTask.id),project:"p1"}]};
                if (action === "projectList") return {projects:[{id:"p1",name:"프로젝트 1",archived:false}]};
                if (action === "boardOf") return {};
                if (action === "sessionList") return {sessions:currentTask.session ? [{id:String(currentTask.session),project:"p1",state:"running",refs:{runtime:"claude"}}] : []};
                if (action === "taskRead") return {task:currentTask,project:"프로젝트 1"};
                if (action === "inboxList") { inboxCalls++; return {notices}; }
                if (action === "liveList") return {screens:[]};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const item = mountItem(root as unknown as HTMLElement,app,vi.fn());
        item.setVisible(true);
        item.show("t1");
        await vi.waitFor(() => expect(root.textContent).toContain("세션 없는 작업"));

        // P3B-1: give button carries unique per-task data-key="give:t1"
        const giveBtn1 = root.all.find(e => e.tag === "button" && e.textContent.includes("맡기기"))!;
        expect(giveBtn1.dataset.key).toBe("give:t1");
        // P3B-4: sessionless task makes ZERO inboxList calls!
        expect(inboxCalls).toBe(0);

        // Switch to second sessionless task t2 -> data-key="give:t2" (no collision with t1)
        currentTask = {id:"t2",project:"p1",title:"두번째 작업",state:"todo",steps:[],log:[],pieces:[],shown:{state:"todo"}};
        item.show("t2");
        await vi.waitFor(() => expect(root.textContent).toContain("두번째 작업"));
        const giveBtn2 = root.all.find(e => e.tag === "button" && e.textContent.includes("맡기기"))!;
        expect(giveBtn2.dataset.key).toBe("give:t2");
        expect(inboxCalls).toBe(0);

        // P3B-2: blocked task with a non-question attention notice (e.g. failed) STILL displays t.reason and does NOT mislabel notice as "답을 기다립니다"!
        notices = [{id:"n1",kind:"failed",state:"open",title:"오류 발생",text:"실패",at:1,attention:true,answerable:false,project:"p1",session:"s3"} as unknown as Notice];
        currentTask = {
            id:"t3",project:"p1",title:"막힌 작업",state:"blocked",session:"s3",reason:"토큰 만료",
            steps:[],log:[],pieces:[],shown:{state:"attention",why:"blocked"},
        };
        item.show("t3");
        await vi.waitFor(() => expect(inboxCalls).toBe(1));
        await vi.waitFor(() => expect(root.textContent).toContain("토큰 만료"));
        expect(root.textContent).toContain("오류 발생");
        expect(root.textContent).not.toContain("답을 기다립니다");

        // When why==="question" AND an open answerable question notice exists, duplicate needs banner is suppressed and notice uses "답을 기다립니다":
        notices = [{id:"n2",kind:"question",state:"open",title:"질문",text:"진행할까요?",at:2,attention:true,answerable:true,project:"p1",session:"s4"} as unknown as Notice];
        currentTask = {
            id:"t4",project:"p1",title:"질문 작업",state:"waiting",session:"s4",reason:"확인 필요",
            steps:[],log:[],pieces:[],shown:{state:"attention",why:"question"},
        };
        item.show("t4");
        await vi.waitFor(() => expect(root.textContent).toContain("답을 기다립니다"));
        const needsEl = root.all.find(e => e.className.includes("item-needs"))!;
        expect(needsEl.hidden).toBe(true);
        item.dispose();
    });

    it("P3B-3 & P3B-5: icon(name,label) exposes a11y label, checks piece labels pass/fail, and concurrent taskImage loads deduplicate", async () => {
        const labeled = icon("check","확인됨") as unknown as StandInElement;
        expect(labeled.getAttribute("aria-hidden")).toBeNull();
        expect(labeled.getAttribute("role")).toBe("img");
        expect(labeled.getAttribute("aria-label")).toBe("확인됨");

        const decorative = icon("check") as unknown as StandInElement;
        expect(decorative.getAttribute("aria-hidden")).toBe("true");
        expect(decorative.getAttribute("role")).toBeNull();

        let imgCalls = 0;
        let resolveImg!: (v: {type: string; data: string}) => void;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "taskImage") {
                    imgCalls++;
                    return new Promise<{type: string; data: string}>(done => { resolveImg = done; });
                }
                return {};
            }),
        } as unknown as App;
        const createUrl = vi.spyOn(URL,"createObjectURL").mockReturnValue("blob:img-1");
        const kept = new Map<string,string>();
        const ac = new AbortController();
        const sections = drawPieces(app,"p1",[
            {type:"checks",items:[{text:"테스트 통과",ok:true},{text:"린트 미확인",ok:false}]},
            {type:"images",images:[{image:"same.png",caption:"첫째"},{image:"same.png",caption:"둘째"}]},
        ],kept,ac.signal);
        const checkSection = inPage(sections[0]);
        expect(checkSection.all.some(e => e.getAttribute("aria-label") === "확인됨")).toBe(true);
        expect(checkSection.all.some(e => e.getAttribute("aria-label") === "확인 안 됨")).toBe(true);

        // Concurrent requests for same image deduplicate into 1 RPC and 1 ObjectURL:
        expect(imgCalls).toBe(1);
        resolveImg({type:"image/png",data:btoa("png")});
        await vi.waitFor(() => expect(kept.get("same.png")).toBe("blob:img-1"));
        expect(createUrl).toHaveBeenCalledTimes(1);
        const imgs = inPage(sections[1]).all.filter(e => e.tag === "img") as unknown as {src?: string}[];
        expect(imgs.map(i => i.src)).toEqual(["blob:img-1","blob:img-1"]);
    });

    it("P3B-8: mountNotices passes undefined shown while loading and array after load so small tile never flashes 0", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let resolveInbox!: (v: {notices: Notice[]}) => void;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[]};
                if (action === "inboxList") return new Promise<{notices: Notice[]}>(done => { resolveInbox = done; });
                return {};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const calls: Array<{number: number; hasShown: boolean}> = [];
        const panel = mountNotices(root as unknown as HTMLElement,app,{
            shows:() => true,
            key:() => "all",
            count(number,_sessions,_visible,shown) { calls.push({number,hasShown:shown !== undefined}); },
        });
        panel.setVisible(true);
        await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
        expect(calls[0]).toEqual({number:0,hasShown:false});
        resolveInbox({notices:[{id:"n1",kind:"question",state:"open",title:"질문",text:"?",at:1,attention:true,answerable:true} as unknown as Notice]});
        await vi.waitFor(() => expect(calls.at(-1)).toEqual({number:1,hasShown:true}));
        panel.dispose();
    });
});

describe("Wave P3-B: applet & dashboard regressions", () => {
    it("P3B-6: applet covers only currently chosenRun sessions, leaving concurrent runs visible on Home", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const coveredLog: string[][] = [];
        const runs = [
            {id:"run-new",createdAt:200,status:"running",sessions:[{project:"p1",session:"s-new"}]},
            {id:"run-old",createdAt:100,status:"running",sessions:[{project:"p1",session:"s-old"}]},
        ];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "automationRuns") return {runs};
                if (action === "inboxList") return {notices:[]};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountApplet(root as unknown as HTMLElement,app,{id:"ap1",rule:"r1",name:"앱",enabled:true,inputs:[]} as never,{
            covers(sessions) { coveredLog.push([...sessions]); },
            open:() => undefined,edit:() => undefined,remove:() => undefined,
        });
        panel.setVisible(true);
        await vi.waitFor(() => expect(coveredLog.at(-1)).toEqual(["s-new"]));
        // Switching to concurrent run-old in past list updates covers to ["s-old"] only:
        const oldBtn = root.all.find(e => e.tag === "button" && e.dataset.run === "run-old")!;
        oldBtn.press();
        expect(coveredLog.at(-1)).toEqual(["s-old"]);
        panel.dispose();
        expect(coveredLog.at(-1)).toEqual([]);
    });

    it("P3B-7 & P3B-9: changedRepositories reports failed checks accurately and graph nodes activate on Space", async () => {
        const catalog: Catalog = {
            widgets:[
                {id:"ccc.changedRepositories",title:"변경 저장소",available:true,source:{query:"changedRepositories"}} as never,
                {id:"ccc.sessionGraph",title:"세션 관계",available:true,source:{query:"graph"}} as never,
            ],
            automations:[],projects:[{id:"p1",name:"프로젝트 1"}],
        };

        // P3B-7: failed > 0 with checked === 0 -> full view says "작업 사본 2개를 확인하지 못했습니다.", small tile receives undefined.
        const body1 = document.createElement("div") as unknown as StandInElement;
        document.body.append(body1 as unknown as Node);
        const figures: unknown[] = [];
        let repoAnswer: Record<string,unknown> = {rows:[],total:0,checked:0,failed:2};
        const app1 = {
            request:vi.fn(async () => repoAnswer),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const w1 = mountWidget(body1 as unknown as HTMLElement,app1,{id:"w1",type:"ccc.changedRepositories"} as never,catalog,{},false,undefined,f => figures.push(f));
        w1.setVisible(true);
        await vi.waitFor(() => expect(body1.textContent).toContain("작업 사본 2개를 확인하지 못했습니다."));
        expect(figures.at(-1)).toBeUndefined();
        w1.dispose();

        // P3B-7 partial failure (checked > 0, failed > 0) -> small tile caption includes "일부 확인 못 함":
        const body2 = document.createElement("div") as unknown as StandInElement;
        document.body.append(body2 as unknown as Node);
        const figures2: unknown[] = [];
        repoAnswer = {rows:[{name:"r1",branch:"main",project:"p1",checkout:"c1"}],total:1,checked:2,failed:1};
        const w2 = mountWidget(body2 as unknown as HTMLElement,app1,{id:"w2",type:"ccc.changedRepositories"} as never,catalog,{},false,undefined,f => figures2.push(f));
        w2.setVisible(true);
        await vi.waitFor(() => expect(figures2.at(-1)).toEqual({value:"1",caption:"변경이 있는 저장소 · 일부 확인 못 함"}));
        w2.dispose();

        // P3B-9: Space key on .node activates session selection and calls preventDefault():
        const body3 = document.createElement("div") as unknown as StandInElement;
        document.body.append(body3 as unknown as Node);
        const select = vi.fn();
        const app3 = {
            request:vi.fn(async () => ({
                sessions:[{id:"s1",project:"p1",title:"작업",runtime:"claude",state:"running",completed:false,external:false}],
                checkouts:[],edges:[],
            })),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select,say:vi.fn(),
        } as unknown as App;
        const w3 = mountWidget(body3 as unknown as HTMLElement,app3,{id:"w3",type:"ccc.sessionGraph"} as never,catalog,{},false,undefined);
        w3.setVisible(true);
        await vi.waitFor(() => expect(body3.all.some(e => e.className.includes("node"))).toBe(true));
        const canvas = body3.all.find(e => e.className.includes("graph-canvas"))! as StandInElement & {onkeydown?(e: KeyboardEvent): void};
        const nodeEl = body3.all.find(e => e.className.includes("node"))!;
        const preventDefault = vi.fn();
        canvas.onkeydown?.({key:" ",target:nodeEl,preventDefault} as unknown as KeyboardEvent);
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(select).toHaveBeenCalledWith({project:"p1",session:"s1"});
        w3.dispose();
    });
});

describe("Wave P3-B: ui context, button tooltip & CSS regressions", () => {
    it("P3B-10 & P3B-12: ContextMenu key inside input does not suppress native contextmenu, and async menu aborts behind dialog:modal", async () => {
        const docListeners: Array<{type: string; fn: EventListener}> = [];
        vi.spyOn(document,"addEventListener").mockImplementation(((type: string, fn: EventListener) => {
            docListeners.push({type,fn});
        }) as typeof document.addEventListener);

        const rowEl = document.createElement("div") as unknown as StandInElement;
        const inputEl = document.createElement("input") as unknown as StandInElement;
        rowEl.append(inputEl);
        document.body.append(rowEl as unknown as Node);
        const itemsSpy = vi.fn(() => [{label:"항목",run:() => undefined}]);
        contextMenu(rowEl as unknown as HTMLElement,itemsSpy);

        // P3B-10: ContextMenu key dispatched with target inside <input> must NOT install quiet() capture contextmenu suppressor!
        const keyEv = Object.assign(new Event("keydown",{cancelable:true}),{key:"ContextMenu"});
        Object.defineProperty(keyEv,"target",{value:inputEl});
        rowEl.dispatchEvent(keyEv);
        expect(keyEv.defaultPrevented).toBe(false);
        expect(docListeners.some(l => l.type === "contextmenu")).toBe(false);
        expect(itemsSpy).not.toHaveBeenCalled();

        // P3B-12: Async contextMenu aborts when a modal dialog opens before items() resolves.
        let resolveItems!: (v: {label: string; run(): void}[]) => void;
        const host = document.createElement("div") as unknown as StandInElement;
        document.body.append(host as unknown as Node);
        contextMenu(host as unknown as HTMLElement,() => new Promise(done => { resolveItems = done; }));
        const ctxEv = Object.assign(new Event("contextmenu",{cancelable:true}),{clientX:10,clientY:10});
        Object.defineProperty(ctxEv,"target",{value:host});
        host.dispatchEvent(ctxEv);
        await vi.waitFor(() => expect(resolveItems).toBeDefined());
        const modal = document.createElement("dialog") as unknown as StandInElement;
        modal.open = true;
        document.body.append(modal as unknown as Node);
        Object.assign(document,{querySelectorAll:(sel: string) => sel === "dialog:modal" ? [modal] : []});
        resolveItems([{label:"열기",run:() => undefined}]);
        await new Promise(r => setTimeout(r,20));
        // Menu must NOT have opened in body OR inside the modal dialog (prevents detached-modal false positive):
        expect(inPage(document.body).all.some(e => e.className.includes("ui-menu"))).toBe(false);
        expect(modal.all.some(e => e.className.includes("ui-menu"))).toBe(false);
    });

    it("P3B-13: setButton updates live tooltip and tip hover timer suppresses dataset.tip once button becomes blocked", async () => {
        const btn = button("저장",() => undefined,{tip:"변경 저장"}) as unknown as HTMLElement;
        document.body.append(btn);
        // Simulate live tooltip currently shown for this button:
        showTip(btn,"변경 저장");
        const tipEl = inPage(document.body).all.find(e => e.className.includes("ui-tip"))!;
        expect(tipEl.textContent).toBe("변경 저장");

        // Button transitions to blocked -> live tooltip immediately updates to blocked reason!
        setButton(btn as HTMLButtonElement,{blocked:"먼저 입력을 채우세요."});
        expect(tipEl.textContent).toBe("먼저 입력을 채우세요.");

        // Blocked reason changes -> live tooltip immediately updates again!
        setButton(btn as HTMLButtonElement,{blocked:"다른 작업이 진행 중입니다."});
        expect(tipEl.textContent).toBe("다른 작업이 진행 중입니다.");

        // Cold-Eyes R1: verify delayed hover timer in tip.ts:94 does NOT fire dataset.tip if button becomes blocked before delay elapses!
        vi.resetModules();
        vi.useFakeTimers();
        try {
            const docTarget = new EventTarget();
            Object.assign(document,{
                addEventListener:docTarget.addEventListener.bind(docTarget),
                removeEventListener:docTarget.removeEventListener.bind(docTarget),
                dispatchEvent:docTarget.dispatchEvent.bind(docTarget),
            });
            const [{button: freshButton, setButton: freshSetButton}] = await Promise.all([
                import("../../web/ui/atoms/button.js"),
            ]);
            const el = freshButton("실행",() => undefined,{tip:"실행 팁"}) as unknown as StandInElement;
            const origClosest = el.closest.bind(el);
            el.closest = (sel: string) => sel === "[data-tip]" ? (el.dataset.tip ? el : null) : origClosest(sel);
            document.body.append(el as unknown as Node);

            // Positive control: hovering an UNBLOCKED button DOES open dataset.tip after 550ms!
            const okBtn = freshButton("열기",() => undefined,{tip:"열기 팁"}) as unknown as StandInElement;
            const origOkClosest = okBtn.closest.bind(okBtn);
            okBtn.closest = (sel: string) => sel === "[data-tip]" ? (okBtn.dataset.tip ? okBtn : null) : origOkClosest(sel);
            document.body.append(okBtn as unknown as Node);
            const okOver = Object.assign(new Event("pointerover"),{pointerType:"mouse"});
            Object.defineProperty(okOver,"target",{value:okBtn});
            docTarget.dispatchEvent(okOver);
            vi.advanceTimersByTime(600);
            expect(inPage(document.body).all.some(e => e.className.includes("ui-tip") && e.textContent === "열기 팁")).toBe(true);

            // Negative case (P3B-13): hovering a button that becomes blocked BEFORE 550ms suppresses dataset.tip!
            const overEv = Object.assign(new Event("pointerover"),{pointerType:"mouse"});
            Object.defineProperty(overEv,"target",{value:el});
            docTarget.dispatchEvent(overEv);

            // Before timer fires, button transitions to blocked:
            freshSetButton(el as unknown as HTMLButtonElement,{blocked:"진행 불가 사유"});
            vi.advanceTimersByTime(600);
            const tips = inPage(document.body).all.filter(e => e.className.includes("ui-tip") && e.textContent === "실행 팁");
            expect(tips).toHaveLength(0);
        } finally {
            vi.useRealTimers();
            vi.resetModules();
        }
    });

    it("P3B-11, P3B-14, P3B-15: contrast.css, menu.css, and checkbox.css contain forced-colors and aria-disabled guards", () => {
        const contrast = readFileSync(join(process.cwd(),"web/ui/contrast.css"),"utf8");
        const menuCss = readFileSync(join(process.cwd(),"web/ui/molecules/menu.css"),"utf8");
        const checkboxCss = readFileSync(join(process.cwd(),"web/ui/atoms/checkbox.css"),"utf8");
        expect(contrast).toContain("::-webkit-search-cancel-button");
        expect(contrast).toContain("forced-color-adjust:none");
        expect(contrast).toContain("[aria-disabled=true]");
        expect(menuCss).toContain(".ui-menu button.danger:not([aria-disabled=true])");
        expect(checkboxCss).toContain("[aria-disabled=true]");
    });
});
