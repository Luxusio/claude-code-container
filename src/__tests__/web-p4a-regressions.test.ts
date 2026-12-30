import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const editorState = vi.hoisted(() => ({
    instances:[] as Array<{text: string; onChange: () => void; setText(next: string): void; disposed: boolean; readOnly: boolean}>,
}));
const surfaceShow = vi.hoisted(() => vi.fn());
const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

vi.mock("../../web/editor",() => ({
    edit(_el: HTMLElement, _path: string, initial: string, onChange: () => void) {
        const inst = {
            text:initial,
            onChange,
            disposed:false,
            readOnly:false,
            setText(next: string) { inst.text = next; onChange(); },
        };
        editorState.instances.push(inst);
        return {
            text:() => inst.text,
            replace(next: string) { inst.text = next; },
            focus() {},
            setReadOnly(ro: boolean) { inst.readOnly = ro; },
            dispose() { inst.disposed = true; },
        };
    },
}));
vi.mock("../../web/terminal/surface",() => ({
    createSurface() {
        const stage = document.createElement("div");
        const note = document.createElement("div");
        return {
            nodes:[stage,note],
            show:surfaceShow,
            typing:() => false,
            asks:() => false,
            setVisible() {},
            dispose() {},
        };
    },
}));

import { landed } from "../git/adapters/branches.js";
import { openRepository as openRepo, snapshot } from "../git/adapters/repository.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { hasPlace, placeOfNext } from "../../web/app/errors.js";
import { createHost } from "../../web/app/host.js";
import { setPage } from "../../web/app/page.js";
import { mount as mountSettings } from "../../web/app/settings.js";
import { createSidebar } from "../../web/app/sidebar.js";
import { createStore, type Project, type Session } from "../../web/app/store.js";
import { mount as mountEditor } from "../../web/files/editor-panel.js";
import { mount as mountFiles } from "../../web/files/panel.js";
import { openFile as triggerOpenFile } from "../../web/files/selection.js";
import { Review } from "../../web/git/review.js";
import { Stashes } from "../../web/git/stash.js";
import { takeInput } from "../../web/live/input.js";
import { mount as mountLive } from "../../web/live/panel.js";
import { openView } from "../../web/live/view.js";
import { mount as mountArchive } from "../../web/sessions/archive.js";
import { folderMenu, talkMenu } from "../../web/sessions/menu.js";
import { mount as mountShells } from "../../web/sessions/shells.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLCanvasElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("location",{hash:""});
    vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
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
        activeElement:null,
        hasFocus:() => true,
        addEventListener:docTarget.addEventListener.bind(docTarget),
        removeEventListener:docTarget.removeEventListener.bind(docTarget),
        dispatchEvent:docTarget.dispatchEvent.bind(docTarget),
        querySelector:() => null,
        querySelectorAll:() => [],
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            valueAsNumber?: number;
            type?: string;
            checked?: boolean;
            open?: boolean;
            width?: number;
            height?: number;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            checkValidity?: () => boolean;
            getContext?: () => {clearRect(): void; drawImage(): void};
            setPointerCapture?: (id: number) => void;
            hasPointerCapture?: (id: number) => boolean;
        };
        node.value = "";
        node.open = false;
        node.width = 1280;
        node.height = 800;
        node.scrollIntoView = () => undefined;
        node.checkVisibility = () => !node.hidden;
        node.checkValidity = () => true;
        node.getContext = () => ({clearRect() {},drawImage() {}});
        const captured = new Set<number>();
        node.setPointerCapture = (id: number) => { captured.add(id); };
        node.hasPointerCapture = (id: number) => captured.has(id);
        Object.defineProperty(node,"valueAsNumber",{get:() => Number(node.value),configurable:true});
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
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        const origDispatch = node.dispatchEvent.bind(node);
        node.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (node as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(node,ev);
            return res;
        };
        (node as unknown as {click: () => void}).click = () => {
            node.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
        };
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
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel === '[aria-expanded="true"]') return node.all.filter(e => e.getAttribute("aria-expanded") === "true");
            if (sel.startsWith(".")) return node.all.filter(e => e.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        const origQs = node.querySelector.bind(node);
        node.querySelector = (sel: string) => {
            if (sel.startsWith("[data-session=")) {
                const m = /"([^"]+)"/.exec(sel);
                return node.all.find(e => e.dataset.session === m?.[1]) ?? null;
            }
            if (sel.startsWith(".")) return node.all.find(e => e.className.split(" ").includes(sel.slice(1))) ?? null;
            return origQs(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => {
    editorState.instances.length = 0;
    surfaceShow.mockReset();
    setupDom();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Wave P4-A: app regressions", () => {
    it("P4A-1: placeOfNext and hasPlace preserve asked scope when outer scope omits or leaves project undefined", () => {
        const next = {label:"실행 환경 열기",panel:"environments",scope:{project:"p1",checkout:"c1",profile:"work"}};
        expect(placeOfNext(next,{})).toEqual({project:"p1",checkout:"c1",profile:"work"});
        expect(placeOfNext(next,{project:undefined,checkout:undefined})).toEqual({project:"p1",checkout:"c1",profile:"work"});
        expect(placeOfNext(next,{project:"p1",session:"s1"})).toEqual({project:"p1",checkout:"c1",profile:"work",session:"s1"});
        expect(placeOfNext(next,{project:"p2"})).toEqual({project:"p2"});
        expect(hasPlace(next,new RequestError("fail","fail",undefined,{action:"environmentState"}),{})).toBe(true);
    });

    it("P4A-2: settings takeBack focuses enclosing closed details summary instead of hidden control", async () => {
        const listeners: (() => void)[] = [];
        let view: {page: string} = {page:"settings"};
        setPage({
            store:{
                view:() => view,
                show(next: {page: string}) { view = next; for (const fn of listeners) fn(); },
                on(fn: () => void) { listeners.push(fn); return () => undefined; },
                projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,
                options:() => ({defaultTool:"claude",missing:[]}),
                loadOptions:async () => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as never);
        let stored = {version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:30},usage:{warningPercent:20},sessions:{nameFromPrompt:true,restore:true,commit:true,terminal:true}};
        const app = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "pageSettings") return structuredClone(stored);
                if (action === "pageSettingsApply") { stored = structuredClone(params?.candidate as typeof stored); return structuredClone(stored); }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountSettings(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(app.request).toHaveBeenCalledWith("pageSettings",undefined,expect.anything()),{timeout:1500});

        const detailsEl = root.all.find(e => e.tag === "details" && e.textContent.includes("확인한 알림도 목록에 표시")) as StandInElement & {open: boolean};
        const summaryEl = detailsEl.all.find(e => e.tag === "summary")!;
        const showReadInput = detailsEl.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox") as StandInElement & {checked: boolean};
        const undoBtn = root.all.find(e => e.tag === "button" && e.textContent === "되돌리기")!;

        // Open details, toggle setting, then close details and click undo -> focus lands on summary!
        detailsEl.open = true;
        showReadInput.checked = true;
        showReadInput.dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(undoBtn.hidden).toBe(false),{timeout:1500});
        detailsEl.open = false;
        click(undoBtn);
        expect(document.activeElement).toBe(summaryEl);

        // When details is open, undo focuses the control itself:
        await vi.waitFor(() => expect(stored.inbox.showRead).toBe(false),{timeout:1500});
        detailsEl.open = true;
        showReadInput.checked = true;
        showReadInput.dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(undoBtn.hidden).toBe(false),{timeout:1500});
        click(undoBtn);
        expect(document.activeElement).toBe(showReadInput);
        panel.dispose();
    });

    it("P4A-3: sidebar shows project-list failure text during search when store.listed() === 'failed'", () => {
        const app = {
            request:vi.fn(async () => ({folders:[]})),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const store = {
            on:() => () => undefined,
            projects:() => [],
            project:() => undefined,
            sessions:() => [],
            session:() => undefined,
            view:() => ({page:"home"}),
            home:() => ({elsewhere:[]}),
            listed:() => "failed" as const,
            show:vi.fn(),
            rows:() => ({active:[],archived:[]}),
            load:vi.fn(async () => undefined),
        };
        const bar = createSidebar(app,store as never,{newProject:vi.fn(),newSession:vi.fn()});
        const search = inPage(bar.root).all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "search") as StandInElement & {value: string};
        search.value = "foo";
        search.dispatchEvent(new Event("input"));
        expect(bar.root.textContent).toContain("프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다.");
        expect(bar.root.textContent).not.toContain("찾는 프로젝트나 세션이 없습니다.");
    });

    it("P4A-4: main.ts prepends talk toggle only inside if (!toolbar)", () => {
        const src = readFileSync(join(process.cwd(),"web/app/main.ts"),"utf8");
        const start = src.indexOf("if (!toolbar)");
        const end = src.indexOf("const bar = toolbar;",start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        expect(src.slice(start,end)).toContain("toolbar.root.prepend(screen.createTalkToggle());");
        expect((src.match(/createTalkToggle\(\)/g) ?? []).length).toBe(1);
    });

    it("P4A-5: createHost clears say and ceiling timers on dispose and early panel.ready resolution", async () => {
        vi.useFakeTimers();
        setPage({store:{session:() => undefined},connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined}} as never);
        let resolveReady!: () => void;
        const panelReady = new Promise<void>(r => { resolveReady = r; });
        const app = {
            request:vi.fn(),change:vi.fn(),onEvents:() => () => undefined,failed:vi.fn(),
        } as unknown as App;
        const root1 = document.createElement("div") as unknown as StandInElement;
        const host1 = createHost({id:"tasks",load:async () => ({mount:() => ({ready:panelReady,setVisible() {},dispose() {}})})},root1 as unknown as HTMLElement,app,{});
        host1.setVisible(true);
        for (let i = 0; i < 6; i++) await Promise.resolve();
        // Both say (400ms) and limit (3000ms) timers are active:
        expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2);
        host1.dispose();
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(4000);
        expect(root1.all.some(e => e.className.includes("settling-note"))).toBe(false);

        // Early panel.ready resolution clears limit timer too:
        const root2 = document.createElement("div") as unknown as StandInElement;
        let resolveReady2!: () => void;
        const panelReady2 = new Promise<void>(r => { resolveReady2 = r; });
        const host2 = createHost({id:"tasks",load:async () => ({mount:() => ({ready:panelReady2,setVisible() {},dispose() {}})})},root2 as unknown as HTMLElement,app,{});
        host2.setVisible(true);
        for (let i = 0; i < 6; i++) await Promise.resolve();
        resolveReady2();
        await host2.ready;
        expect(vi.getTimerCount()).toBe(0);
        host2.dispose();
    });
});

describe("Wave P4-A: live screen regressions", () => {
    it("P4A-6 & P4A-8: live screen restores focus on screen swap during question and isolates messageSend busy/intent per session", async () => {
        const s1: Session = {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",mode:"pty",refs:{runtime:"claude"}} as Session;
        const s2: Session = {id:"s2",project:"p1",title:"S2",state:"running",source:"ccc",mode:"pty",refs:{runtime:"claude"}} as Session;
        setPage({
            store:{sessions:() => [s1,s2],projects:() => [],project:() => undefined,on:() => () => undefined},
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        let screens = [{id:"sc1",kind:"browser",title:"앱1",address:"http://1"}];
        let resolveRead1!: (v: unknown) => void;
        let resolveRead2!: (v: unknown) => void;
        let sendS1Attempt = 0;
        let rejectS1!: (err: unknown) => void;
        const sentIds: Record<string,string[]> = {s1:[],s2:[]};
        let eventCb: ((e: unknown[], gap: boolean) => void) | undefined;
        const app = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "liveList") return {screens};
                if (action === "liveOpen") return {view:"v-" + String(params?.screen)};
                if (action === "liveRead") {
                    if (params?.view === "v-sc1" && params?.after === 0) {
                        return {items:[
                            {number:1,event:{type:"ready",kind:"browser",width:1280,height:800,resize:true,inspect:false}},
                            {number:2,event:{type:"question",question:{kind:"confirm",message:"계속할까요?",value:""}}},
                        ]};
                    }
                    if (params?.view === "v-sc2" && params?.after === 0) {
                        return {items:[
                            {number:1,event:{type:"question",question:{kind:"confirm",message:"로딩 중 질문",value:""}}},
                        ]};
                    }
                    if (params?.view === "v-sc2" && params?.after === 1) {
                        return new Promise(r => { resolveRead2 = r; });
                    }
                    return new Promise(r => { resolveRead1 = r; });
                }
                if (action === "liveClose") return {};
                if (action === "messageSend") {
                    const sid = String(params?.session);
                    sentIds[sid].push(String(params?.requestId));
                    if (sid === "s1") {
                        sendS1Attempt++;
                        if (sendS1Attempt === 1) return new Promise((_,rej) => { rejectS1 = rej; });
                    }
                    return {};
                }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_types: string[], cb: (e: unknown[], gap: boolean) => void) => { eventCb = cb; return () => undefined; },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountLive(root as unknown as HTMLElement,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.className.includes("live-question") && !e.hidden)).toBe(true));

        // P4A-6: focus button inside alertdialog question, then swap screens to sc2 -> focus rests on .live-ground!
        const qBtn = root.all.find(e => e.className.includes("live-question"))!.all.find(e => e.tag === "button")!;
        qBtn.focus();
        expect(document.activeElement).toBe(qBtn);
        screens = [{id:"sc2",kind:"browser",title:"앱2",address:"http://2"}];
        eventCb?.([],true);
        const ground = root.all.find(e => e.className.includes("live-ground"))!;
        await vi.waitFor(() => expect(resolveRead2).toBeTypeOf("function"));
        // Also verify question(null) while surface.inert (before ready on sc2) rests focus on ground, not inert field:
        const qBtn2 = root.all.find(e => e.className.includes("live-question"))!.all.find(e => e.tag === "button")!;
        qBtn2.focus();
        expect(document.activeElement).toBe(qBtn2);
        resolveRead2({items:[{number:2,event:{type:"question",question:null}}]});
        await vi.waitFor(() => expect(document.activeElement).toBe(ground));
        resolveRead1?.({items:[]});

        // P4A-8: start messageSend in s1 (held pending), switch to s2 -> s2 sends independently, then s1 unconfirmed retry keeps s1's requestId!
        const words = root.all.find(e => e.tag === "textarea" && !e.className.includes("live-keys")) as StandInElement & {value: string};
        const sendBtn = root.all.find(e => e.className.includes("live-send"))!;
        words.value = "버튼 고쳐줘";
        words.dispatchEvent(new Event("input"));
        click(sendBtn);
        await vi.waitFor(() => expect(sentIds.s1.length).toBe(1));
        expect(sendBtn.getAttribute("aria-busy")).toBe("true");

        // Switch to s2 -> send button is NOT busy and sends cleanly!
        panel.setScope?.({project:"p1",session:"s2"});
        expect(sendBtn.getAttribute("aria-busy")).not.toBe("true");
        words.value = "색상 바꿔줘";
        words.dispatchEvent(new Event("input"));
        click(sendBtn);
        await vi.waitFor(() => expect(sentIds.s2.length).toBe(1));

        // Reject s1 as unconfirmed, switch back to s1 and retry -> reuses s1's exact requestId!
        rejectS1(new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"}));
        await vi.waitFor(() => expect(app.failed).toHaveBeenCalled());
        panel.setScope?.({project:"p1",session:"s1"});
        click(sendBtn);
        await vi.waitFor(() => expect(sentIds.s1.length).toBe(2));
        expect(sentIds.s1[1]).toBe(sentIds.s1[0]);
        panel.dispose();
    });

    it("P4A-9: openView resolves pending and post-abort inspect() promises with null", async () => {
        let resolveRead!: (v: unknown) => void;
        const app = {
            request:vi.fn((action: string) => {
                if (action === "liveOpen") return Promise.resolve({view:"v1"});
                if (action === "liveRead") return new Promise(r => { resolveRead = r; });
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
        } as unknown as App;
        const canvas = document.createElement("canvas") as unknown as HTMLCanvasElement;
        const view1 = openView(app,{project:"p1",session:"s1"},"sc1",canvas,{ready() {},question() {},ended() {},failed() {}});
        const pending1 = view1.inspect({x:10,y:20});
        await vi.waitFor(() => expect(resolveRead).toBeTypeOf("function"));
        resolveRead({items:[{number:1,event:{type:"ended",reason:"page-closed"}}]});
        await expect(pending1).resolves.toBeNull();
        await expect(view1.inspect({x:5,y:5})).resolves.toBeNull();

        const view2 = openView(app,{project:"p1",session:"s1"},"sc2",canvas,{ready() {},question() {},ended() {},failed() {}});
        const pending2 = view2.inspect({x:15,y:25});
        view2.stop();
        await expect(pending2).resolves.toBeNull();
        await expect(view2.inspect({x:1,y:1})).resolves.toBeNull();
    });

    it("P4A-10: takeInput ignores secondary touch pointerup so primary touch keeps scrolling and tapping", () => {
        const sent: Array<{type: string; [k: string]: unknown}> = [];
        const surface = document.createElement("div") as unknown as StandInElement;
        const field = document.createElement("textarea") as unknown as StandInElement;
        takeInput(surface as unknown as HTMLElement,field as unknown as HTMLTextAreaElement,{
            send:(...items) => sent.push(...items),
            at:e => ({x:e.clientX,y:e.clientY}),
            picks:() => false,
        });
        const emit = (type: string, props: Record<string,unknown>) => {
            const ev = Object.assign(new Event(type),{button:0,pointerType:"touch",isPrimary:true,pointerId:1,clientX:100,clientY:100,...props});
            surface.dispatchEvent(ev);
        };
        // Primary finger down (id 1), secondary finger down & up (id 2), then primary finger moves -> still scrolls!
        emit("pointerdown",{pointerId:1,isPrimary:true,clientX:100,clientY:200});
        emit("pointerdown",{pointerId:2,isPrimary:false,clientX:200,clientY:200});
        emit("pointerup",{pointerId:2,isPrimary:false,clientX:200,clientY:200});
        emit("pointermove",{pointerId:1,isPrimary:true,clientX:100,clientY:100});
        expect(sent.some(i => i.type === "wheel")).toBe(true);
        emit("pointerup",{pointerId:1,isPrimary:true,clientX:100,clientY:100});

        // Tap scenario: primary down (id 3), secondary up (id 4) does NOT fire tap or clear primary, primary up fires press+release!
        sent.length = 0;
        emit("pointerdown",{pointerId:3,isPrimary:true,clientX:50,clientY:50});
        emit("pointerup",{pointerId:4,isPrimary:false,clientX:90,clientY:90});
        expect(sent).toEqual([]);
        emit("pointerup",{pointerId:3,isPrimary:true,clientX:50,clientY:50});
        expect(sent.map(i => i.type)).toEqual(["press","release"]);
    });
});

describe("Wave P4-A: sessions regressions", () => {
    it("P4A-11: copyPath catches missing or rejecting navigator.clipboard without throwing synchronously", async () => {
        vi.stubGlobal("navigator",{});
        const app = {say:vi.fn()} as unknown as App;
        const folderItem = folderMenu(app,"/tmp/proj",{open:vi.fn(),create:vi.fn()}).find(i => i.data?.action === "path")!;
        await expect(Promise.resolve().then(() => folderItem.run())).resolves.toBeUndefined();
        expect(app.say).toHaveBeenCalledWith(expect.stringContaining("/tmp/proj"),"error");

        vi.stubGlobal("navigator",{clipboard:{writeText:vi.fn(async () => { throw new Error("denied"); })}});
        const talkItem = talkMenu(app,{path:"/tmp/t"},{id:"t1",at:1,runtime:"claude",environment:"local",profile:"default"},{open:vi.fn(),archive:vi.fn()}).find(i => i.data?.action === "path")!;
        await talkItem.run();
        expect(app.say).toHaveBeenCalledWith(expect.stringContaining("/tmp/t"),"error");
    });

    it("P4A-12: archive panel subscribes to conversation.archived events and refreshes", async () => {
        setPage({
            store:{projects:() => [],project:() => undefined,sessions:() => [],on:() => () => undefined},
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const subscribed: string[][] = [];
        let emitArchive: ((e: unknown[], gap: boolean) => void) | undefined;
        let folderCalls = 0;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "conversationFolders") { folderCalls++; return {folders:[]}; }
                return {};
            }),
            onEvents:(types: string[], cb: (e: unknown[], gap: boolean) => void) => {
                subscribed.push(types);
                if (types.includes("conversation.archived")) emitArchive = cb;
                return () => undefined;
            },
            failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountArchive(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(folderCalls).toBe(1));
        expect(subscribed.some(types => types.includes("conversation.archived"))).toBe(true);
        emitArchive?.([{type:"conversation.archived"}],false);
        await vi.waitFor(() => expect(folderCalls).toBe(2));
        panel.dispose();
    });

    it("P4A-13: shells tabPicks is isolated per parent session", async () => {
        const shellsByProject: Session[] = [
            {id:"sh-s1-a",project:"p1",parent:"s1",title:"터미널 1",state:"running",source:"ccc",mode:"pty",refs:{runtime:"shell"}} as Session,
            {id:"sh-s2-a",project:"p1",parent:"s2",title:"터미널 A",state:"running",source:"ccc",mode:"pty",refs:{runtime:"shell"}} as Session,
            {id:"sh-s2-b",project:"p1",parent:"s2",title:"터미널 B",state:"running",source:"ccc",mode:"pty",refs:{runtime:"shell"}} as Session,
        ];
        const listeners: (() => void)[] = [];
        let resolveStart!: (s: Session) => void;
        setPage({
            store:{
                sessions:() => shellsByProject,
                project:() => ({id:"p1",name:"P1",checkouts:[{id:"c1",path:"/p1"}]}),
                projects:() => [],
                visits:() => 1,
                add(s: Session) { if (!shellsByProject.some(x => x.id === s.id)) shellsByProject.push(s); },
                loadSessions:vi.fn(async () => undefined),
                on(fn: () => void) { listeners.push(fn); return () => undefined; },
            },
            terminal:{client:"c1"},
            connection:{
                online:() => true,
                onChange:() => () => undefined,
                request:vi.fn(async (action: string) => {
                    if (action === "sessionStart") return new Promise<Session>(r => { resolveStart = r; });
                    return {};
                }),
            },
        } as never);
        const app = {
            request:vi.fn(async () => ({})),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountShells(root as unknown as HTMLElement,app,{project:"p1",checkout:"c1",session:"s1"});
        panel.setVisible(true);
        const addBtn = root.all.find(e => e.tag === "button" && e.dataset.action === "start")!;
        click(addBtn);
        await vi.waitFor(() => expect(resolveStart).toBeTypeOf("function"));

        // Switch to s2 and click a shell tab in s2 while s1's sessionStart is still in flight:
        panel.setScope?.({project:"p1",checkout:"c1",session:"s2"});
        const s2TabA = root.all.find(e => e.tag === "button" && e.dataset.session === "sh-s2-a")!;
        click(s2TabA);

        // Switch back to s1 and finish s1's sessionStart -> s1's new shell becomes active!
        panel.setScope?.({project:"p1",checkout:"c1",session:"s1"});
        const started: Session = {id:"sh-s1-new",project:"p1",parent:"s1",title:"터미널 2",state:"running",source:"ccc",mode:"pty",refs:{runtime:"shell"}} as Session;
        shellsByProject.push(started);
        resolveStart(started);
        await vi.waitFor(() => {
            const activeTab = root.all.find(e => e.tag === "button" && e.dataset.session === "sh-s1-new");
            expect(activeTab?.getAttribute("aria-pressed")).toBe("true");
        });
        panel.dispose();
    });
});

describe("Wave P4-A: files & editor-panel regressions", () => {
    it("P4A-15, P4A-16, P4A-17, P4A-18: ordinalOf scoping & refresh, write refusal retention, concurrent check protection, and clean detached cleanup", async () => {
        let projects: Project[] = [
            {id:"p1",name:"P1",archived:false,checkouts:[{id:"c1",path:"/same",state:"ready"},{id:"c2",path:"/same",state:"ready"}]} as Project,
            {id:"p2",name:"P2",archived:false,checkouts:[{id:"c3",path:"/same",state:"ready"}]} as Project,
        ];
        const baseStore = createStore({
            request:vi.fn(async (action: string) => action === "projectList" ? {projects} : {sessions:[]}),
            online:() => true,onChange:() => () => undefined,reachable:async () => undefined,
        } as never,{on:() => () => undefined} as never,vi.fn());
        let currentScope = {project:"p1",checkout:"c1"};
        const store = {...baseStore,scope:() => currentScope};
        setPage({store,connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined}} as never);
        await store.load();

        let writeBehavior: (params: Record<string,unknown>) => Promise<unknown> = async () => ({path:"a.ts",text:"v1",revision:"r2"});
        let readBehavior: (params: Record<string,unknown>) => Promise<unknown> = async (p) => ({path:String(p.path),text:"v0",revision:"r1"});
        const readLog: Array<Record<string,unknown>> = [];
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown> = {}) => {
                if (action === "fileRead") { readLog.push(params); return readBehavior(params); }
                if (action === "fileWrite") return writeBehavior(params);
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;

        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountEditor(root as unknown as HTMLElement,app,{project:"p1",checkout:"c1"});
        panel.setVisible(true);

        // Open a.ts in p1/c1 (dirty), a.ts in p2/c3 (dirty), and clean.ts in p1/c2 (clean).
        triggerOpenFile({project:"p1",checkout:"c1",path:"a.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(1),{timeout:1500});
        editorState.instances[0].setText("dirty-p1-c1");

        currentScope = {project:"p2",checkout:"c3"};
        panel.setScope?.(currentScope);
        triggerOpenFile({project:"p2",checkout:"c3",path:"a.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(2),{timeout:1500});
        editorState.instances[1].setText("dirty-p2-c3");

        currentScope = {project:"p1",checkout:"c2"};
        panel.setScope?.(currentScope);
        triggerOpenFile({project:"p1",checkout:"c2",path:"clean.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(3),{timeout:1500});
        const cleanInst = editorState.instances[2];

        // Return scope to p1/c1 (keeping dirty a.ts intact) so clean.ts (c2) is outside current view when c1/c2/c3 detach:
        currentScope = {project:"p1",checkout:"c1"};
        panel.setScope?.(currentScope);
        // Detach c1, c2, and c3 from projects -> clean.ts (c2) is immediately disposed (P4A-18),
        // and p1's detached a.ts does NOT get "(1/2)" from p2/c3 (P4A-15a)!
        readLog.length = 0;
        projects = [
            {id:"p1",name:"P1",archived:false,checkouts:[{id:"c-live",path:"/live",state:"ready"}]} as Project,
            {id:"p2",name:"P2",archived:false,checkouts:[{id:"c-live2",path:"/live2",state:"ready"}]} as Project,
        ];
        await store.load();
        expect(cleanInst.disposed).toBe(true);
        expect(readLog.some(p => p.checkout === "c2")).toBe(false);
        currentScope = {project:"p1",checkout:"c-live"};
        panel.setScope?.(currentScope);
        const statuses = () => root.all.filter(e => e.className === "file-status");
        const leftBanner = statuses()[1];
        expect(leftBanner.textContent).toContain("a.ts");
        expect(leftBanner.textContent).not.toContain("(1/2)");

        // P4A-15b: in-place detached ordinal transitions "" -> "(1/2)"/"(2/2)" -> "" as a second same-project detached copy arrives and is discarded:
        projects = [
            {id:"p1",name:"P1",archived:false,checkouts:[{id:"c-live",path:"/live",state:"ready"},{id:"c-re",path:"/same",state:"ready"}]} as Project,
            {id:"p2",name:"P2",archived:false,checkouts:[{id:"c-live2",path:"/live2",state:"ready"}]} as Project,
        ];
        await store.load();
        currentScope = {project:"p1",checkout:"c-re"};
        panel.setScope?.(currentScope);
        triggerOpenFile({project:"p1",checkout:"c-re",path:"a.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(4),{timeout:1500});
        editorState.instances.at(-1)!.setText("dirty-p1-cre");
        projects = [
            {id:"p1",name:"P1",archived:false,checkouts:[{id:"c-live",path:"/live",state:"ready"}]} as Project,
            {id:"p2",name:"P2",archived:false,checkouts:[{id:"c-live2",path:"/live2",state:"ready"}]} as Project,
        ];
        await store.load();
        currentScope = {project:"p1",checkout:"c-live"};
        panel.setScope?.(currentScope);
        expect(leftBanner.textContent).toContain("(1/2)");
        expect(leftBanner.textContent).toContain("(2/2)");
        const discardBtn = leftBanner.all.find(e => e.tag === "button" && e.textContent === "변경 버리기")!;
        click(discardBtn);
        await vi.waitFor(() => expect(leftBanner.textContent).not.toContain("(1/2)"),{timeout:1500});
        expect(leftBanner.textContent).toContain("a.ts");

        // P4A-16: fileWrite fails with changed, follow-up fileRead returns unchanged original revision (text: undefined) -> refusal notice stays visible!
        const beforeRefuse = editorState.instances.length;
        triggerOpenFile({project:"p1",checkout:"c-live",path:"refuse.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(beforeRefuse + 1),{timeout:1500});
        editorState.instances.at(-1)!.setText("edited-refuse");
        writeBehavior = async () => { throw new RequestError("changed","changed",undefined,{kind:"state"}); };
        readBehavior = async (p) => p.known === "r1" ? {path:"refuse.ts",revision:"r1"} : {path:"refuse.ts",text:"v0",revision:"r1"};
        const saveBtn = root.all.find(e => e.tag === "button" && e.textContent === "저장")!;
        click(saveBtn);
        await vi.waitFor(() => {
            const noticeEl = statuses()[2];
            expect(noticeEl.textContent.length).toBeGreaterThan(0);
        },{timeout:1500});

        // P4A-17: concurrent check() (triggered via d.unread "다시 시도" while save is in flight) confirms save -> late fileWrite rejection must NOT clobber confirmed save!
        readBehavior = async (p) => ({path:String(p.path),text:"v0",revision:"r1"});
        const beforeConcurrent = editorState.instances.length;
        triggerOpenFile({project:"p1",checkout:"c-live",path:"concurrent.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(beforeConcurrent + 1),{timeout:1500});
        editorState.instances.at(-1)!.setText("edited-concurrent");
        // Trigger a disk-check failure so d.unread renders its "다시 시도" button (which invokes check(d) directly).
        readBehavior = async () => { throw new RequestError("disk","disk",undefined,{kind:"outside"}); };
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.waitFor(() => {
            expect(statuses()[2].all.some(e => e.tag === "button" && e.textContent === "다시 시도")).toBe(true);
        },{timeout:1500});
        let rejectInflight!: (err: unknown) => void;
        writeBehavior = () => new Promise((_,rej) => { rejectInflight = rej; });
        click(saveBtn);
        await vi.waitFor(() => expect(rejectInflight).toBeTypeOf("function"),{timeout:1500});
        // Disk now has the saved content while fileWrite is still in flight; clicking "다시 시도" runs check(d) concurrently!
        readBehavior = async () => ({path:"concurrent.ts",text:"edited-concurrent",revision:"r2"});
        const retryCheckBtn = statuses()[2].all.find(e => e.tag === "button" && e.textContent === "다시 시도")!;
        click(retryCheckBtn);
        await vi.waitFor(() => expect(statuses()[2].textContent).toContain("저장하고 디스크 내용을 확인했습니다."),{timeout:1500});
        rejectInflight(new RequestError("offline","offline",undefined,{kind:"outside"}));
        await new Promise(r => setTimeout(r,20));
        expect(statuses()[2].textContent).toContain("저장하고 디스크 내용을 확인했습니다.");
        expect(saveBtn.getAttribute("aria-disabled")).toBe("true");

        // P4A-17b: concurrent check() adopts newer typing ("v2") while save("v1") is in flight -> late fileWrite("v1") rejection must NOT clobber adopted clean doc!
        readBehavior = async (p) => ({path:String(p.path),text:"v0",revision:"r1"});
        const beforeAdopt = editorState.instances.length;
        triggerOpenFile({project:"p1",checkout:"c-live",path:"adopted.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(beforeAdopt + 1),{timeout:1500});
        const adoptInst = editorState.instances.at(-1)!;
        adoptInst.setText("v1");
        readBehavior = async () => { throw new RequestError("disk","disk",undefined,{kind:"outside"}); };
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.waitFor(() => {
            expect(statuses()[2].all.some(e => e.tag === "button" && e.textContent === "다시 시도")).toBe(true);
        },{timeout:1500});
        let rejectAdoptSave!: (err: unknown) => void;
        writeBehavior = () => new Promise((_,rej) => { rejectAdoptSave = rej; });
        click(saveBtn);
        await vi.waitFor(() => expect(rejectAdoptSave).toBeTypeOf("function"),{timeout:1500});
        // User types "v2" while save("v1") is in flight, and disk already has "v2" -> concurrent check() calls adopt()!
        adoptInst.setText("v2");
        readBehavior = async () => ({path:"adopted.ts",text:"v2",revision:"r2"});
        click(statuses()[2].all.find(e => e.tag === "button" && e.textContent === "다시 시도")!);
        await vi.waitFor(() => expect(statuses()[2].textContent).toContain("디스크에 같은 내용이 저장되어 있습니다."),{timeout:1500});
        rejectAdoptSave(new RequestError("disk","disk",undefined,{kind:"outside"}));
        await new Promise(r => setTimeout(r,20));
        expect(statuses()[2].textContent).toContain("디스크에 같은 내용이 저장되어 있습니다.");
        expect(saveBtn.getAttribute("aria-disabled")).toBe("true");

        // P4A-17c: concurrent check() adopts newer typing ("v2"/"r3") while post-write `after` read ("v1"/"r2") is in flight -> delayed `after` must NOT regress doc back to dirty!
        readBehavior = async (p) => ({path:String(p.path),text:"v0",revision:"r1"});
        const beforeAfterRace = editorState.instances.length;
        triggerOpenFile({project:"p1",checkout:"c-live",path:"after-race.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances.length).toBe(beforeAfterRace + 1),{timeout:1500});
        const afterRaceInst = editorState.instances.at(-1)!;
        afterRaceInst.setText("v1");
        readBehavior = async () => { throw new RequestError("disk","disk",undefined,{kind:"outside"}); };
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.waitFor(() => {
            expect(statuses()[2].all.some(e => e.tag === "button" && e.textContent === "다시 시도")).toBe(true);
        },{timeout:1500});
        let resolveAfterRead!: (v: unknown) => void;
        let writeDone = false;
        writeBehavior = async () => { writeDone = true; return {path:"after-race.ts",revision:"r2"}; };
        readBehavior = (p) => {
            if (writeDone && p.known === undefined) return new Promise(r => { resolveAfterRead = r; });
            return Promise.resolve({path:"after-race.ts",text:"v2",revision:"r3"});
        };
        click(saveBtn);
        await vi.waitFor(() => expect(resolveAfterRead).toBeTypeOf("function"),{timeout:1500});
        // While `after` read is held, user types "v2" and concurrent check() adopts "v2"/"r3":
        afterRaceInst.setText("v2");
        click(statuses()[2].all.find(e => e.tag === "button" && e.textContent === "다시 시도")!);
        await vi.waitFor(() => expect(statuses()[2].textContent).toContain("디스크에 같은 내용이 저장되어 있습니다."),{timeout:1500});
        // Now delayed `after` resolves with older "v1"/"r2" -> must NOT call stored() or mark doc dirty!
        resolveAfterRead({path:"after-race.ts",text:"v1",revision:"r2"});
        await new Promise(r => setTimeout(r,20));
        expect(statuses()[2].textContent).toContain("디스크에 같은 내용이 저장되어 있습니다.");
        expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
        panel.dispose();
    });

    it("P4A-20: file tree 4s polling pauses while document.hidden and resumes on visibilitychange", async () => {
        vi.useFakeTimers();
        const projects: Project[] = [{id:"p1",name:"P1",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]} as Project];
        const store = createStore({
            request:vi.fn(async (action: string) => action === "projectList" ? {projects} : {sessions:[]}),
            online:() => true,onChange:() => () => undefined,reachable:async () => undefined,
        } as never,{on:() => () => undefined} as never,vi.fn());
        setPage({store,connection:{online:() => true,onChange:() => () => undefined}} as never);
        await store.load();
        let listCalls = 0;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "fileList") { listCalls++; return {entries:[]}; }
                return {};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountFiles(root as unknown as HTMLElement,app,{project:"p1",checkout:"c1"});
        panel.setVisible(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(listCalls).toBe(1);

        // Hide tab -> no polling fires even after 12s!
        (document as unknown as {hidden: boolean}).hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(12_000);
        expect(listCalls).toBe(1);

        // Show tab -> polling resumes on next 4s tick!
        (document as unknown as {hidden: boolean}).hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(4_500);
        expect(listCalls).toBeGreaterThanOrEqual(2);
        panel.dispose();
    });
});

describe("Wave P4-A: git regressions", () => {
    it("P4A-21: takeBack does not unstage a staged rename when another entry exists at r.from", async () => {
        const unstageCalls: unknown[] = [];
        const askCalls: unknown[] = [];
        const status = {
            head:"abc123",
            changes:[
                {id:"t",path:"target.txt",layer:"unstaged",seen:"s1"},
                {id:"ren",path:"new.txt",from:"old.txt",layer:"staged",seen:"s2"},
                {id:"untr",path:"old.txt",layer:"untracked",seen:"s3"},
            ],
        };
        const git = {
            full:true,
            folder:{
                target:() => ({project:"p1",checkout:"c1"}),
                status,
                hold:async <T>(fn: () => Promise<T>) => fn(),
                change:async <T>(_about: string, _done: unknown, fn: (send: App["request"], at: unknown) => Promise<T>) => ({
                    value:await fn(async (action: string) => action === "gitStatus" ? status : {},{project:"p1",checkout:"c1"}),
                }),
                runStep:vi.fn(async (p: unknown) => { unstageCalls.push(p); }),
                poll:vi.fn(async () => undefined),
            },
            ask:vi.fn(async (opts: unknown) => { askCalls.push(opts); return false; }),
            failed:vi.fn(),tell:vi.fn(),
        };
        const stashes = new Stashes(git as never);
        await stashes.takeBack([{id:"t",path:"target.txt",layer:"unstaged",seen:"s1"} as never]);
        expect(unstageCalls).toEqual([]);
        expect(askCalls.length).toBe(1);
    });

    it("P4A-22: Review clears relocated or cloned sent notes, while keeping edited or re-added notes", async () => {
        let resolveSend!: () => void;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "messageList") return {session:{id:"s1",receives:true},others:[]};
                if (action === "messageSend") return new Promise<void>(r => { resolveSend = r; });
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            sessionName:() => "세션 1",
        } as unknown as App;
        const git = {
            app,
            folder:{scope:{project:"p1",checkout:"c1",session:"s1"},checkout:"c1",repositories:[],visible:true,signal:new AbortController().signal,target:() => ({project:"p1",checkout:"c1"})},
            held:(fn: () => void) => fn(),
            compare:{focus() {},mark() {}},
            message:{say:vi.fn()},
            failed:vi.fn(),
        };
        const review = new Review(git as never);
        const addNote = (line: number, code: string, words: string) => {
            review.write({version:"work",path:"a.ts",line,removed:false,code});
            const ta = inPage(review.root).all.find(e => e.tag === "textarea") as StandInElement & {value: string};
            ta.value = words;
            ta.dispatchEvent(new Event("input"));
            const addBtn = inPage(review.root).all.find(e => e.tag === "button" && e.textContent === "의견 추가")!;
            click(addBtn);
        };
        const reviewNotes = () => (review as unknown as {notes: Array<{words: string}>}).notes;
        addNote(10,"const a = 1;","고쳐줘");
        addNote(20,"const b = 2;","여기도");
        addNote(30,"const c = 3;","삭제후재추가");
        await vi.waitFor(() => expect(reviewNotes().length).toBe(3));
        const sendBtn = inPage(review.root).all.find(e => e.tag === "button" && e.textContent.includes("수정 요청"))!;
        await vi.waitFor(() => expect(sendBtn.hidden).toBe(false));
        click(sendBtn);
        await vi.waitFor(() => expect(resolveSend).toBeTypeOf("function"));

        // While send is in flight:
        // 1) relocate shifts line 10 -> 15 (new Note object preserving id);
        review.relocate("work","a.ts",() => [
            {line:15,removed:false,code:"const a = 1;"},
            {line:20,removed:false,code:"const b = 2;"},
            {line:30,removed:false,code:"const c = 3;"},
        ]);
        // 2) user edits note 2 words;
        addNote(20,"const b = 2;","여기도 수정됨");
        // 3) user removes note 3 and adds a fresh note at line 30 with the same code/words!
        const removeBtns = inPage(review.root).all.filter(e => e.tag === "button" && e.getAttribute("aria-label") === "의견 지우기");
        click(removeBtns[2]);
        addNote(30,"const c = 3;","삭제후재추가");

        resolveSend();
        await vi.waitFor(() => expect(reviewNotes().length).toBe(2));
        expect(reviewNotes().map(n => n.words)).toEqual(["여기도 수정됨","삭제후재추가"]);
    });

    it("P4A-23: landed() handles unborn branch (seen.head === '') on rebase without throwing git-failed", async () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(),"ccc-p4a23-")));
        const gitCmd = (...args: string[]) => execFileSync("git",args,{cwd:dir,encoding:"utf8"}).trim();
        try {
            gitCmd("init","-b","main");
            gitCmd("config","user.name","Test");
            gitCmd("config","user.email","test@example.com");
            // Unborn repo snapshot has head === ""
            const repo = await openRepo(dir);
            const unborn = await snapshot(repo);
            expect(unborn.head).toBe("");

            writeFileSync(join(dir,"a.txt"),"one\n");
            gitCmd("add",".");
            gitCmd("commit","-m","c1");
            const c1 = gitCmd("rev-parse","HEAD");
            writeFileSync(join(dir,"b.txt"),"two\n");
            gitCmd("add",".");
            gitCmd("commit","-m","c2");
            const c2 = gitCmd("rev-parse","HEAD");

            const nowSnap = await snapshot(repo);
            // Rebase check with seen.head === "" and now.head (c2) !== target (c1) -> undefined (no throw!)
            await expect(landed(repo,nowSnap,{kind:"rebase",onto:c1},{head:unborn.head,branch:unborn.branch,onto:c1})).resolves.toBeUndefined();
            // When now.head === target (c2) -> done!
            await expect(landed(repo,nowSnap,{kind:"rebase",onto:c2},{head:unborn.head,branch:unborn.branch,onto:c2})).resolves.toEqual({state:"done",head:c2});
        } finally {
            rmSync(dir,{recursive:true,force:true});
        }
    });
});
