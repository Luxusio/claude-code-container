import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const editorState = vi.hoisted(() => ({
    instances:[] as Array<{text: string; onChange: () => void; setText(next: string): void; disposed: boolean; readOnly: boolean}>,
}));
const surfaceState = vi.hoisted(() => ({
    stage:undefined as StandInElement | undefined,
    note:undefined as StandInElement | undefined,
    show:vi.fn(),
}));
const liveViewState = vi.hoisted(() => ({
    callbacks:[] as Array<{
        screen: string;
        ready(info: {resize: boolean; inspect: boolean; width: number; height: number}): void;
        question(q: {kind: string; message: string} | null): void;
        ended(reason: string): void;
        failed(error: unknown): void;
        stop: ReturnType<typeof vi.fn>;
    }>,
}));
const dockState = vi.hoisted(() => ({
    activePanel:undefined as {id: string; title: string; api: {isVisible: boolean; isMaximized: () => boolean; setActive: () => void; maximize: () => void; exitMaximized: () => void}; setTitle: (t: string) => void; group: {activePanel?: {id: string}}} | undefined,
    panels:new Map<string,{id: string; title: string; place: HTMLElement; api: {isVisible: boolean; isMaximized: () => boolean; setActive: () => void; maximize: () => void; exitMaximized: () => void}; setTitle: (t: string) => void; group: {activePanel?: {id: string}}}>(),
}));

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
vi.mock("../../web/sessions/view",() => ({
    mount(el: HTMLElement) {
        const btn = document.createElement("button");
        btn.textContent = "세션";
        el.append(btn);
        return {setVisible() {},dispose() { el.replaceChildren(); }};
    },
}));
vi.mock("../../web/terminal/surface",() => ({
    createSurface() {
        const stage = document.createElement("div") as unknown as StandInElement;
        const note = document.createElement("div") as unknown as StandInElement;
        surfaceState.stage = stage;
        surfaceState.note = note;
        return {
            nodes:[stage,note],
            show:(...args: unknown[]) => {
                surfaceState.show(...args);
                if (!args[0]) note.hidden = true;
            },
            typing:() => false,
            asks:() => false,
            setVisible() {},
            dispose() {},
        };
    },
}));
vi.mock("../../web/live/view",() => ({
    openView(_app: unknown, _of: unknown, screen: string, _canvas: unknown, cb: {
        ready(info: {resize: boolean; inspect: boolean; width: number; height: number}): void;
        question(q: {kind: string; message: string} | null): void;
        ended(reason: string): void;
        failed(error: unknown): void;
    }) {
        const stop = vi.fn();
        liveViewState.callbacks.push({screen,...cb,stop});
        return {
            stop,
            resize:vi.fn(),
            inspect:vi.fn(async () => null),
            answer:vi.fn(),
            send:vi.fn(),
            pointer:vi.fn(),
            wheel:vi.fn(),
            key:vi.fn(),
            text:vi.fn(),
        };
    },
}));
vi.mock("dockview-core",() => ({
    themeDark:{},
    createDockview(root: HTMLElement, opts: {
        createComponent(args: {id: string}): {element: HTMLElement; init(): void};
    }) {
        dockState.panels.clear();
        dockState.activePanel = undefined;
        const group = {activePanel:undefined as {id: string} | undefined,element:root,api:{setSize() {},isMaximized:() => false,maximize() {},exitMaximized() {}},width:1200,height:800};
        const onActive: Array<() => void> = [];
        const notifyActive = () => { for (const cb of [...onActive]) cb(); };
        const api = {
            get panels() { return [...dockState.panels.values()]; },
            get groups() { return [group]; },
            get activePanel() { return dockState.activePanel; },
            getPanel(id: string) { return dockState.panels.get(id); },
            addPanel({id,title}: {id: string; title: string}) {
                const comp = opts.createComponent({id});
                root.append(comp.element);
                const panel = {
                    id,title,place:comp.element,group,
                    setTitle(t: string) { panel.title = t; },
                    api:{
                        isVisible:true,
                        isMaximized:() => false,
                        setActive() { dockState.activePanel = panel; group.activePanel = panel; notifyActive(); },
                        maximize() {},
                        exitMaximized() {},
                    },
                };
                dockState.panels.set(id,panel);
                dockState.activePanel = panel;
                group.activePanel = panel;
                notifyActive();
                return panel;
            },
            removePanel(panel: {id: string; place: HTMLElement}) {
                panel.place.remove();
                dockState.panels.delete(panel.id);
                if (dockState.activePanel?.id === panel.id) {
                    const next = [...dockState.panels.values()][0];
                    dockState.activePanel = next;
                    group.activePanel = next;
                }
                notifyActive();
            },
            layout() {},
            clear() { for (const p of [...dockState.panels.values()]) api.removePanel(p); },
            toJSON() { return {grid:{root:{type:"branch",data:[]},width:1200,height:800,orientation:0},panels:{}}; },
            fromJSON(state?: {panels?: Record<string,{id: string; title: string}>}) {
                for (const p of Object.values(state?.panels ?? {})) api.addPanel({id:p.id,title:p.title});
            },
            hasMaximizedGroup:() => false,
            exitMaximizedGroup() {},
            onDidAddGroup:() => ({dispose() {}}),
            onDidRemoveGroup:() => ({dispose() {}}),
            onDidMaximizedGroupChange:() => ({dispose() {}}),
            onDidActivePanelChange:(cb: () => void) => { onActive.push(cb); return {dispose() { const i = onActive.indexOf(cb); if (i >= 0) onActive.splice(i,1); }}; },
            onDidLayoutChange:() => ({dispose() {}}),
        };
        return api;
    },
}));
vi.mock("../../web/dashboard/arrangement",() => ({
    connectArrangement:() => ({load:async () => {},entries() {},save() {}}),
}));

import { RequestError, type App } from "../../web/app/contract.js";
import { mountDock } from "../../web/app/dock.js";
import { setPage } from "../../web/app/page.js";
import { mount as mountSettings } from "../../web/app/settings.js";
import type { Project, Session } from "../../web/app/store.js";
import { chooseTheme } from "../../web/app/theme.js";
import { mount as mountEditor } from "../../web/files/editor-panel.js";
import { openFile as triggerOpenFile } from "../../web/files/selection.js";
import { Choices } from "../../web/git/choices.js";
import { Conflicts } from "../../web/git/conflicts.js";
import { Operation } from "../../web/git/operation.js";
import { Remotes } from "../../web/git/remotes.js";
import { mount as mountLive } from "../../web/live/panel.js";
import { createSession } from "../../web/sessions/create.js";
import { mount as mountShells } from "../../web/sessions/shells.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

function setupDom() {
    standInPage();
    editorState.instances.length = 0;
    liveViewState.callbacks.length = 0;
    surfaceState.show.mockClear();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLCanvasElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("HTMLIFrameElement",class {});
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("PointerEvent",Event);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        matchMedia:() => ({matches:false,addEventListener() {},removeEventListener() {}}),
        innerWidth:1200,innerHeight:800,
    }));
    vi.stubGlobal("matchMedia",() => ({matches:false,addEventListener() {},removeEventListener() {}}));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} unobserve() {} disconnect() {} });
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
        documentElement:new StandInElement("html"),
        activeElement:document.body,
        hasFocus:() => true,
        addEventListener:docTarget.addEventListener.bind(docTarget),
        removeEventListener:docTarget.removeEventListener.bind(docTarget),
        dispatchEvent:docTarget.dispatchEvent.bind(docTarget),
        querySelector:(sel: string) => inPage(document.body).querySelector(sel),
        querySelectorAll:(sel: string) => inPage(document.body).querySelectorAll(sel),
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            valueAsNumber?: number;
            type?: string;
            checked?: boolean;
            disabled?: boolean;
            open?: boolean;
            inert?: boolean;
            width?: number;
            height?: number;
            clientWidth?: number;
            clientHeight?: number;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            checkValidity?: () => boolean;
            validity?: {badInput: boolean};
            getContext?: () => {clearRect: () => void};
        };
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        node.value = "";
        node.checked = false;
        node.disabled = false;
        node.open = false;
        node.width = 1280;
        node.height = 800;
        node.clientWidth = 1200;
        node.clientHeight = 800;
        node.validity = {badInput:false};
        node.scrollIntoView = () => undefined;
        node.checkValidity = () => true;
        node.getContext = () => ({clearRect:() => undefined});
        let hiddenVal = false;
        Object.defineProperty(node,"hidden",{
            get:() => hiddenVal,
            set(v: boolean) {
                hiddenVal = Boolean(v);
                const ae = document.activeElement as unknown as StandInElement | null;
                if (hiddenVal && ae && node.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            },
            configurable:true,
        });
        let inertVal = false;
        Object.defineProperty(node,"inert",{
            get:() => inertVal,
            set(v: boolean) {
                inertVal = Boolean(v);
                const ae = document.activeElement as unknown as StandInElement | null;
                if (inertVal && ae && node.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            },
            configurable:true,
        });
        node.checkVisibility = () => {
            let cur: StandInElement | undefined = node;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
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
        (node as unknown as {showModal: () => void}).showModal = () => { node.open = true; };
        (node as unknown as {close: () => void}).close = () => { node.open = false; node.dispatchEvent(new Event("close")); };
        node.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = node; };
        (node as unknown as {blur: () => void}).blur = () => {
            if (document.activeElement === (node as unknown)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
        };
        const origRemove = node.remove.bind(node);
        node.remove = () => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && node.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            origRemove();
        };
        const origReplace = node.replaceChildren.bind(node);
        node.replaceChildren = (...items: (StandInElement | string)[]) => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && ae !== node && node.contains(ae) && !items.some(i => i instanceof StandInElement && i.contains(ae))) {
                (document as unknown as {activeElement: unknown}).activeElement = document.body;
            }
            origReplace(...items);
        };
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
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.hidden) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.className.split(" ").includes(sel.slice(1))) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => { setupDom(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Step 4 Wave P5-A regressions", () => {
    it("P5A-1, P5A-2, P5A-3: live panel hydrates reopened draft, clears across tabs via dropIf + drawWrite, preserves edits, and restores focus on finish()/look()", async () => {
        const sendCalls: Array<{resolve: (v: unknown) => void}> = [];
        let screens = [{id:"sc1",kind:"web",title:"첫 앱",address:"http://localhost:3000"}];
        let onEv: (() => void) | undefined;
        const sess: Session = {id:"s1",project:"p",title:"s1",state:"running",source:"ccc",refs:{runtime:"claude",environment:"docker",profile:"default"}} as unknown as Session;
        setPage({
            store:{sessions:() => [sess],project:() => ({id:"p",name:"p",checkouts:[]}),on:() => () => undefined},
            connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined},
        } as never);
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "liveList") return {screens:[...screens]};
                if (action === "messageSend") return new Promise(resolve => { sendCalls.push({resolve}); });
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_e: string[], cb: () => void) => { onEv = cb; return () => {}; },
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;

        const findWriteArea = (root: HTMLElement) => inPage(root).all.find(e => e.tag === "textarea" && !e.className.includes("live-keys")) as unknown as StandInElement & {value: string};
        const findSend = (root: HTMLElement) => inPage(root).all.find(e => e.className.split(" ").includes("live-send"))!;

        // Mount panel 1, type draft, send (held), dispose panel 1, mount panel 2 on SAME session s1:
        const root1 = document.createElement("div");
        document.body.append(root1);
        const panel1 = mountLive(root1,app,{project:"p",session:"s1"});
        panel1.setVisible(true);
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(1));
        liveViewState.callbacks[0].ready({resize:true,inspect:true,width:1280,height:800});
        const words1 = findWriteArea(root1);
        words1.value = "버튼 고쳐줘";
        words1.dispatchEvent(new Event("input",{bubbles:true}));
        click(findSend(root1));
        await vi.waitFor(() => expect(sendCalls).toHaveLength(1));
        panel1.dispose();

        // Mount panel 2 on s1 -> must hydrate "버튼 고쳐줘" on initial mount and enable send button!
        const root2 = document.createElement("div");
        document.body.append(root2);
        const panel2 = mountLive(root2,app,{project:"p",session:"s1"});
        panel2.setVisible(true);
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(2));
        liveViewState.callbacks[1].ready({resize:true,inspect:true,width:1280,height:800});
        const words2 = findWriteArea(root2);
        const send2 = findSend(root2);
        expect(words2.value).toBe("버튼 고쳐줘");
        expect(send2.getAttribute("aria-disabled")).not.toBe("true");

        // Resolve panel 1's in-flight send -> dropIf clears panel 2's unchanged draft AND moved() calls drawWrite()!
        sendCalls[0].resolve({});
        await vi.waitFor(() => expect(words2.value).toBe(""));
        expect(send2.getAttribute("aria-disabled")).toBe("true");

        // Repeat with user editing panel 3 before send resolves -> preserves newer edit!
        words2.value = "첫 문장";
        words2.dispatchEvent(new Event("input",{bubbles:true}));
        click(send2);
        await vi.waitFor(() => expect(sendCalls).toHaveLength(2));
        panel2.dispose();
        const root3 = document.createElement("div");
        document.body.append(root3);
        const panel3 = mountLive(root3,app,{project:"p",session:"s1"});
        panel3.setVisible(true);
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(3));
        liveViewState.callbacks[2].ready({resize:true,inspect:true,width:1280,height:800});
        const words3 = findWriteArea(root3);
        const send3 = findSend(root3);
        words3.value = "새 요청";
        words3.dispatchEvent(new Event("input",{bubbles:true}));
        sendCalls[1].resolve({});
        await new Promise(done => setTimeout(done,10));
        expect(words3.value).toBe("새 요청");
        expect(send3.getAttribute("aria-disabled")).not.toBe("true");

        // P5A-3(a): Focus .live-keys inside surface -> ended("page-closed") sets surface.inert=true and focuses ground (NOT body or again)!
        const ground = inPage(root3).all.find(e => e.className.split(" ").includes("live-ground"))!;
        const liveKeys = inPage(root3).all.find(e => e.className.split(" ").includes("live-keys"))!;
        liveKeys.focus();
        liveViewState.callbacks[2].ended("page-closed");
        expect(document.activeElement).toBe(ground);

        // P5A-3(b): Reopen, focus size button (컴퓨터) -> ended("page-closed") hides size and focuses ground!
        click(inPage(root3).all.find(e => e.tag === "button" && e.textContent === "다시 열기")!);
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(4));
        liveViewState.callbacks[3].ready({resize:true,inspect:true,width:1280,height:800});
        const compBtn = inPage(root3).all.find(e => e.tag === "button" && e.textContent.trim() === "컴퓨터")!;
        compBtn.focus();
        liveViewState.callbacks[3].ended("page-closed");
        expect(document.activeElement).toBe(ground);

        // P5A-3(c): Reopen, focus .live-keys -> swap screen sc1 -> sc2 via look() -> focuses ground!
        click(inPage(root3).all.find(e => e.tag === "button" && e.textContent === "다시 열기")!);
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(5));
        liveViewState.callbacks[4].ready({resize:true,inspect:true,width:1280,height:800});
        liveKeys.focus();
        screens = [{id:"sc2",kind:"web",title:"둘째 앱",address:"http://localhost:3001"}];
        onEv?.();
        await vi.waitFor(() => expect(liveViewState.callbacks).toHaveLength(6));
        expect(document.activeElement).toBe(ground);
        panel3.dispose();
    });

    it("P5A-4 & P5A-5: settings guards theme undo state from in-flight/queued server saves and restores focus when controls become inert", async () => {
        const applyCalls: Array<{params: Record<string,unknown>; resolve: (v: unknown) => void}> = [];
        let stored = {
            version:1,defaultTool:"claude",
            inbox:{showRead:false,refreshSeconds:10},
            usage:{warningPercent:20},
            sessions:{nameFromPrompt:true,restore:true,commit:true,terminal:true},
            problem:undefined as string | undefined,
        };
        let failLoad = false;
        let onEv: (() => void) | undefined;
        setPage({store:{view:() => ({page:"settings"}),show:vi.fn(),loadOptions:async () => {},on:() => () => undefined},connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined}} as never);
        const app = {
            request:vi.fn((action: string, params?: Record<string,unknown>) => {
                if (action === "pageSettings") return failLoad ? Promise.reject(new RequestError("offline","offline",undefined,{kind:"outside"})) : Promise.resolve(structuredClone(stored));
                if (action === "pageSettingsApply") return new Promise(resolve => { applyCalls.push({params:structuredClone(params ?? {}),resolve}); });
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_e: string[], cb: () => void) => { onEv = cb; return () => {}; },
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        chooseTheme("system");

        const panel = mountSettings(root,app,{});
        panel.setVisible(true);
        const controlsOf = () => inPage(root).all.filter(e => e.className.split(" ").includes("controls"))[1] as unknown as (StandInElement & {inert: boolean}) | undefined;
        await vi.waitFor(() => expect(controlsOf()?.hidden).toBe(false));
        const h2 = inPage(root).all.find(e => e.tag === "h2")!;

        // P5A-4(a): Hold server save for names + queue restore; change theme to dark -> neither save clobbers theme undo!
        const checkboxes = inPage(root).all.filter(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox") as unknown as Array<StandInElement & {checked: boolean; parentElement?: StandInElement | null}>;
        const namesBox = checkboxes.find(e => e.parentElement?.textContent.includes("세션 이름"))!;
        const restoreBox = checkboxes.find(e => e.parentElement?.textContent.includes("되살리기"))!;
        namesBox.checked = false;
        namesBox.dispatchEvent(new Event("change",{bubbles:true}));
        restoreBox.checked = false;
        restoreBox.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(applyCalls).toHaveLength(1));

        // Change theme to dark while names is in flight and restore is queued:
        const lookSel = inPage(root).all.find(e => e.tag === "button" && (e as unknown as {name?: string}).name === "theme") as unknown as StandInElement & {value: string};
        lookSel.value = "dark";
        lookSel.dispatchEvent(new Event("change",{bubbles:true}));
        const status = inPage(root).all.find(e => e.className.split(" ").includes("saved"))!;
        expect(status.textContent).toContain("화면 테마");

        // Resolve names & queued restore:
        stored = {...stored,sessions:{...stored.sessions,nameFromPrompt:false}};
        applyCalls[0].resolve(structuredClone(stored));
        await vi.waitFor(() => expect(applyCalls).toHaveLength(2));
        stored = {...stored,sessions:{...stored.sessions,restore:false}};
        applyCalls[1].resolve(structuredClone(stored));
        await new Promise(done => setTimeout(done,10));
        expect(namesBox.checked).toBe(false);
        expect(restoreBox.checked).toBe(false);
        expect(status.textContent).toContain("화면 테마");

        // P5A-4(b): Start another server save, undo theme back to system (last === undefined), then resolve server save -> must NOT resurrect Undo!
        namesBox.checked = true;
        namesBox.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(applyCalls).toHaveLength(3));
        const undoBtn = inPage(status).all.find(e => e.tag === "button" && e.textContent === "되돌리기")!;
        click(undoBtn);
        expect(status.textContent).toContain("되돌렸습니다");
        expect(undoBtn.hidden).toBe(true);
        stored = {...stored,sessions:{...stored.sessions,nameFromPrompt:true}};
        applyCalls[2].resolve(structuredClone(stored));
        await new Promise(done => setTimeout(done,10));
        expect(status.textContent).toContain("되돌렸습니다");
        expect(undoBtn.hidden).toBe(true);

        // P5A-4(c): Cross-tab theme change while server save is in flight and last?.name !== "theme" must NOT swallow server save confirmation/Undo!
        restoreBox.checked = true;
        restoreBox.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(applyCalls).toHaveLength(4));
        chooseTheme("light");
        stored = {...stored,sessions:{...stored.sessions,restore:true}};
        applyCalls[3].resolve(structuredClone(stored));
        await vi.waitFor(() => expect(status.textContent).toContain("세션 복원"));
        expect(undoBtn.hidden).toBe(false);

        // P5A-5(a): Focus control inside controls -> settings.changed returns stored.problem -> controls.inert=true and focus lands on h2!
        namesBox.focus();
        stored = {...stored,problem:"설정 파일 손상"};
        onEv?.();
        await vi.waitFor(() => expect(controlsOf()!.inert).toBe(true));
        expect(document.activeElement).toBe(h2);

        // P5A-5(b): Recover, focus control -> load() fails -> controls.inert=true and focus lands on h2!
        stored = {...stored,problem:undefined};
        onEv?.();
        await vi.waitFor(() => expect(controlsOf()!.inert).toBe(false));
        namesBox.focus();
        failLoad = true;
        onEv?.();
        await vi.waitFor(() => expect(controlsOf()!.inert).toBe(true));
        expect(document.activeElement).toBe(h2);
        panel.dispose();
    });

    it("P5A-6: dock setEntries restores focus to active panel when removing focused plugin panel, and never steals focus while hidden", async () => {
        setPage({store:{session:() => undefined},connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined}} as never);
        const app = {
            request:vi.fn(async () => ({})),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        } as unknown as App;
        let pluginBtn!: HTMLElement;
        const pluginEntry = {
            id:"ext:p1",title:"플러그인",place:"right" as const,entry:"session" as const,
            load:async () => ({mount(el: HTMLElement) {
                pluginBtn = document.createElement("button");
                pluginBtn.textContent = "실행";
                el.append(pluginBtn);
                return {setVisible() {},dispose() { el.replaceChildren(); }};
            }}),
        };
        const root = document.createElement("div");
        document.body.append(root);
        const dock = mountDock(root,app,[pluginEntry],vi.fn());
        dock.show({project:"p",session:"s1"},true);
        dock.open("ext:p1");
        await vi.waitFor(() => expect(pluginBtn).toBeDefined());
        pluginBtn.focus();
        expect(document.activeElement).toBe(pluginBtn);

        // Removing active focused plugin panel moves focus to surviving session .dock-panel (NOT body):
        dock.setEntries([]);
        expect((document.activeElement as unknown as StandInElement)?.dataset?.panel).toBe("session");

        // When dock is hidden, setEntries([]) must NOT steal focus from an external button:
        const pluginEntry2 = {...pluginEntry,id:"ext:p2"};
        dock.setEntries([pluginEntry2]);
        dock.open("ext:p2");
        await vi.waitFor(() => expect(inPage(root).all.some(e => e.dataset.panel === "ext:p2" && inPage(e).all.some(b => b.tag === "button"))).toBe(true));
        dock.hide();
        const outside = document.createElement("button");
        document.body.append(outside);
        outside.focus();
        dock.setEntries([]);
        expect(document.activeElement).toBe(outside);
    });

    it("P5A-7: createSession restores focus to further when async draw() hides focused profile/settings or folders", async () => {
        const readyCalls: Array<{resolve: (v: unknown) => void}> = [];
        let onTools: (() => void) | undefined;
        let missingTools: string[] = [];
        const proj: Project = {
            id:"p",name:"가게",
            checkouts:[{id:"c1",path:"/p/one",state:"ready"},{id:"c2",path:"/p/two",state:"ready"}],
        } as unknown as Project;
        setPage({
            store:{
                project:() => proj,
                projects:() => [proj],
                sessions:() => [],
                on:() => () => undefined,
                options:() => ({defaultTool:"claude",missing:[...missingTools],profiles:[{id:"default",name:"기본",available:true}]}),
                loadOptions:async () => ({defaultTool:"claude",missing:[...missingTools],profiles:[{id:"default",name:"기본",available:true}]}),
            },
            plugins:{runtimes:() => [],environments:() => []},
            connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined},
        } as never);
        const app = {
            request:vi.fn((action: string) => {
                if (action === "environmentList") return Promise.resolve({effective:{environment:"docker",profile:"default"}});
                if (action === "environmentReady") return new Promise(resolve => { readyCalls.push({resolve}); });
                if (action === "accountList") return Promise.resolve({accounts:[],profiles:[],logins:[]});
                if (action === "pluginList") return Promise.resolve({plugins:[],builtin:[],shipped:[],projects:[]});
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(events: string[], cb: () => void) => {
                if (events.includes("tools.changed")) onTools = cb;
                return () => {};
            },
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;

        const running = createSession(app,"p");
        await vi.waitFor(() => expect(readyCalls).toHaveLength(1));
        const dialog = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const further = inPage(dialog).all.find(e => e.tag === "details") as unknown as StandInElement & {open: boolean};
        further.open = true;

        // 1) Focus profile inside further -> environmentReady returns blocked (falls back to local, hiding profileRow & settings) -> focus rests on further!
        const profileSel = inPage(further).all.find(e => e.tag === "button" && (e as unknown as {name?: string}).name === "profile")!;
        profileSel.focus();
        readyCalls[0].resolve({ready:false,reason:"blocked",code:"engine-unavailable"});
        await vi.waitFor(() => expect(profileSel.closest(".ui-field")!.hidden).toBe(true));
        expect(document.activeElement).toBe(further);

        // 2) Now on local with 2 checkouts and claude -> focus extra folder checkbox -> tools.changed marks all agents missing (switches to shell, hiding folders) -> focus rests on further!
        const folderBox = inPage(further).all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox")!;
        expect(folderBox).toBeDefined();
        folderBox.focus();
        missingTools = ["claude","codex","antigravity","gemini","opencode"];
        onTools?.();
        await vi.waitFor(() => expect(folderBox.closest("fieldset")!.hidden).toBe(true));
        expect(document.activeElement).toBe(further);

        (dialog as unknown as {close(): void}).close();
        await running;
    });

    it("P5A-8: shells panel restores focus to empty when last shell disappears while focus is inside surface .note", () => {
        let onStore: (() => void) | undefined;
        let sessions: Session[] = [{id:"sh1",project:"p",title:"터미널 1",state:"running",source:"ccc",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c1"}} as unknown as Session];
        setPage({
            store:{
                sessions:() => sessions,
                project:() => ({id:"p",name:"p",checkouts:[{id:"c1",path:"/p",state:"ready"}]}),
                on:(cb: () => void) => { onStore = cb; return () => {}; },
            },
            connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined},
        } as never);
        const app = {request:vi.fn(),change:vi.fn(),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn()} as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountShells(root,app,{project:"p",checkout:"c1",session:"s1"});
        panel.setVisible(true);
        const noteBtn = document.createElement("button") as unknown as StandInElement;
        noteBtn.textContent = "여기서 입력하기";
        surfaceState.note!.append(noteBtn);
        noteBtn.focus();

        sessions = [];
        onStore?.();
        const emptyEl = inPage(root).all.find(e => e.className.split(" ").includes("ui-empty"))!;
        expect(document.activeElement).toBe(emptyEl);
        panel.dispose();
    });

    it("P5A-9 & P5A-10: editor-panel guards reread retry toast lifecycle/snapshots and keeps polling covered clean docs while viewing detached doc", async () => {
        const scope = {project:"p",checkout:"c1",session:"s1"};
        let checkouts = [{id:"c1",path:"/p/c1",state:"ready"},{id:"c_old",path:"/p/old",state:"ready"},{id:"c2",path:"/p/c2",state:"ready"}];
        let onStore: (() => void) | undefined;
        let currentScope = {...scope};
        setPage({
            store:{
                scope:() => currentScope,
                project:(id?: string) => id === "p" ? {id:"p",name:"가게",checkouts} : undefined,
                on:(cb: () => void) => { onStore = cb; return () => {}; },
                known:() => true,
            },
            connection:{online:() => true,reachable:async () => {},onChange:() => () => undefined},
            open:vi.fn(),
        } as never);

        const failedCalls: Array<{error: unknown; opts: {about?: string; key?: string; again?: () => Promise<void>; onTold?: (close: () => void) => void}}> = [];
        let fileReadImpl = async (_params: {checkout: string; path: string; known?: string}): Promise<unknown> => ({revision:"r1",mode:420,text:"hello"});
        const readLog: Array<{checkout: string; path: string}> = [];
        const app = {
            request:vi.fn((action: string, params: {checkout: string; path: string; known?: string}) => {
                if (action === "fileRead") { readLog.push({checkout:params.checkout,path:params.path}); return fileReadImpl(params); }
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn((error: unknown, opts: {about?: string; key?: string; again?: () => Promise<void>; onTold?: (close: () => void) => void} = {}) => {
                failedCalls.push({error,opts});
            }),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        } as unknown as App;

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountEditor(root,app,currentScope);
        panel.setVisible(true);

        // Open a.ts in c1 and make it dirty + conflict (outside="r2"):
        triggerOpenFile({project:"p",checkout:"c1",path:"a.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances).toHaveLength(1));
        const instA = editorState.instances[0];
        instA.setText("edited");
        vi.useFakeTimers();
        fileReadImpl = async () => ({revision:"r2",mode:420,text:"disk-v2"});
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(4100);
        const findReread = () => inPage(root).all.find(e => e.dataset.action === "reread");
        expect(findReread()).toBeDefined();

        // Fail reread() with disk error -> app.failed gets about/key/again/onTold:
        const closeToast = vi.fn();
        fileReadImpl = async () => { throw new RequestError("disk","디스크 오류",undefined,{kind:"outside"}); };
        click(findReread()!);
        await vi.advanceTimersByTimeAsync(10);
        expect(failedCalls).toHaveLength(1);
        expect(failedCalls[0].opts.about).toContain("a.ts");
        expect(failedCalls[0].opts.key).toContain("a.ts");
        failedCalls[0].opts.onTold?.(closeToast);

        // Edit a.ts -> closes toast immediately AND captured again() is a strict no-op (never overwrites newer edit)!
        instA.setText("newer-unsaved");
        expect(closeToast).toHaveBeenCalledTimes(1);
        const readsBeforeStaleRetry = readLog.length;
        fileReadImpl = async () => ({revision:"r2",mode:420,text:"disk-v2"});
        await failedCalls[0].opts.again!();
        expect(readLog.length).toBe(readsBeforeStaleRetry);
        expect(instA.text).toBe("newer-unsaved");

        // Trigger reread failure again without editing -> untouched retry reloads disk-v2!
        fileReadImpl = async () => { throw new RequestError("disk","디스크 오류",undefined,{kind:"outside"}); };
        click(findReread()!);
        await vi.advanceTimersByTimeAsync(10);
        expect(failedCalls).toHaveLength(2);
        fileReadImpl = async () => ({revision:"r2",mode:420,text:"disk-v2"});
        await failedCalls[1].opts.again!();
        expect(instA.text).toBe("disk-v2");
        expect(panel.dirty?.()).toBe(false);

        // P5A-10: Open dirty b.ts in c_old, detach c_old, return to c1 (clean a.ts), click "내용 보기" on b.ts (viewing = b)!
        vi.useRealTimers();
        fileReadImpl = async ({checkout}) => checkout === "c_old"
            ? {revision:"b1",mode:420,text:"b-orig"}
            : {revision:"r2",mode:420,text:"disk-v2"};
        currentScope = {project:"p",checkout:"c_old",session:"s1"};
        panel.setScope?.(currentScope);
        triggerOpenFile({project:"p",checkout:"c_old",path:"b.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances).toHaveLength(2));
        editorState.instances[1].setText("b-dirty");

        currentScope = {project:"p",checkout:"c1",session:"s1"};
        panel.setScope?.(currentScope);
        triggerOpenFile({project:"p",checkout:"c1",path:"a.ts",from:currentScope});
        await vi.waitFor(() => expect(editorState.instances).toHaveLength(3));
        checkouts = [{id:"c1",path:"/p/c1",state:"ready"},{id:"c2",path:"/p/c2",state:"ready"}];
        onStore?.();

        vi.useFakeTimers();
        const viewDetachedBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "내용 보기")!;
        click(viewDetachedBtn);
        // Re-arm polling timer under fake timers (viewDetachedBtn didn't restart existing real timer):
        panel.setVisible(false);
        panel.setVisible(true);
        fileReadImpl = async ({checkout}) => {
            if (checkout === "c1") throw new RequestError("file-missing","없음",undefined,{kind:"state"});
            return {revision:"b1",mode:420,text:"b-orig"};
        };
        await vi.advanceTimersByTimeAsync(4500);
        click(inPage(root).all.find(e => e.tag === "button" && e.textContent === "변경 버리기")!);
        await vi.advanceTimersByTimeAsync(10);
        expect(panel.dirty?.()).toBe(true);

        // Verify document.hidden stops polling:
        (document as unknown as {hidden: boolean}).hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        const readsWhenHidden = readLog.length;
        await vi.advanceTimersByTimeAsync(9000);
        expect(readLog.length).toBe(readsWhenHidden);
        panel.dispose();
    });

    it("P5A-11, P5A-12, P5A-13: git Operation.step, Remotes.pull, and Conflicts.resolve guard stale clicks and preserve discarded drafts across folder switches", async () => {
        // P5A-11: Operation.step guards cleared status/operation, changed kind, and conflicts under lateDrawing!
        const askSpy = vi.fn();
        const opStatus: {status?: {operation?: {kind: "rebase" | "merge"; branch: string}; conflicts: number; running: boolean; untrusted: boolean; index: string; head: string}} = {
            status:{operation:{kind:"rebase",branch:"main"},conflicts:0,running:false,untrusted:false,index:"i",head:"h"},
        };
        const op = new Operation({folder:opStatus,full:true,held:(fn: () => void) => fn(),ask:askSpy} as never);
        document.body.append(op.root);
        op.draw();
        const contBtn = inPage(op.root).all.find(e => e.dataset.key === "continue")!;
        const abortBtn = inPage(op.root).all.find(e => e.dataset.key === "abort")!;
        contBtn.dispatchEvent(new Event("pointerdown",{bubbles:true}));
        opStatus.status!.operation = undefined;
        op.draw();
        click(contBtn);
        expect(askSpy).not.toHaveBeenCalled();

        opStatus.status!.operation = {kind:"merge",branch:"main"};
        click(abortBtn);
        expect(askSpy).not.toHaveBeenCalled();
        opStatus.status = {operation:{kind:"rebase",branch:"main"},conflicts:1,running:false,untrusted:false,index:"i",head:"h"};
        click(contBtn);
        expect(askSpy).not.toHaveBeenCalled();
        opStatus.status = undefined;
        click(contBtn);
        expect(askSpy).not.toHaveBeenCalled();

        // P5A-12: Remotes.pull guards stale menu item clicks when upstream/follows/operation changed:
        let capturedMenu: Array<{label: string; run: () => void}> = [];
        const changeSpy = vi.fn();
        const mergeSpy = vi.fn();
        const tellSpy = vi.fn();
        const remFolder = {
            status:{branch:"main",upstream:"origin/main",operation:undefined as unknown} as {branch: string; upstream?: string; operation?: unknown},
            refs:{remoteNames:["origin"]},
            checkout:"c1",
            scope:{project:"p"},
            target:() => ({project:"p",checkout:"c1"}),
            locked:() => false,
            isBusy:() => false,
            waits:() => new Map(),
            isShown:() => true,
            change:changeSpy,
        };
        const remotes = new Remotes({
            folder:remFolder,
            branchActions:{merge:mergeSpy},
            tell:tellSpy,
            menu:(_btn: unknown, items: Array<{label: string; run: () => void}>) => { capturedMenu = items; },
        } as never);
        remotes.draw();
        click(remotes.buttons[2] as unknown as StandInElement);
        expect(capturedMenu.length).toBeGreaterThan(0);
        remFolder.status.upstream = undefined;
        capturedMenu[0].run();
        remFolder.status.upstream = "local-main";
        capturedMenu[0].run();
        remFolder.status.upstream = "origin/main";
        remFolder.status.operation = {kind:"rebase"};
        capturedMenu[0].run();
        await new Promise(done => setTimeout(done,10));
        expect(changeSpy).not.toHaveBeenCalled();
        expect(mergeSpy).not.toHaveBeenCalled();
        expect(tellSpy).not.toHaveBeenCalled();

        // P5A-13: Conflicts.resolve preserves typed & later edits via git.tell when user switches folder mid-flight!
        const choices = new Choices(() => {});
        const writeCalls: Array<{resolve: () => void}> = [];
        const conflictTell = vi.fn();
        const giveBack = vi.fn();
        let shownCheckout = "c1";
        const conflictData = {
            id:"c.txt",seen:"1",path:"c.txt",kind:"양쪽에서 수정",
            base:{label:"base",exists:true,text:"0\n"},
            ours:{label:"ours",exists:true,text:"1\n"},
            theirs:{label:"theirs",exists:true,text:"2\n"},
            result:{label:"file",exists:true,editable:true,crlf:false,text:"<<<<<<<\n1\n=======\n2\n>>>>>>>\n"},
        };
        const conflicts = new Conflicts({
            app:{confirm:vi.fn(async () => true)},
            choices,
            folder:{
                get checkout() { return shownCheckout; },
                status:{changes:[]},
                target:() => ({project:"p",checkout:shownCheckout}),
                isShown:(t: {checkout: string}) => t.checkout === shownCheckout,
                read:async () => conflictData,
                write:() => new Promise<void>(resolve => { writeCalls.push({resolve}); }),
            },
            message:{done:vi.fn(),giveBack},
            compare:{close:vi.fn()},
            held:(fn: () => void) => fn(),
            tell:conflictTell,
            failed:vi.fn(),
        } as never);
        document.body.append(conflicts.root);

        await conflicts.load({id:"c.txt",path:"c.txt",seen:"1",code:"UU",layer:"conflict"} as never,choices.now("file"));
        const area = inPage(conflicts.root).all.find(e => e.tag === "textarea") as unknown as StandInElement & {value: string};
        area.value = "my custom merge";
        area.dispatchEvent(new Event("input",{bubbles:true}));
        click(inPage(conflicts.root).all.find(e => e.tag === "button" && e.textContent === "이쪽 전체 사용")!);
        await vi.waitFor(() => expect(writeCalls).toHaveLength(1));
        conflicts.put();
        shownCheckout = "c2";
        choices.change("folder");
        writeCalls[0].resolve();
        await vi.waitFor(() => expect(conflictTell).toHaveBeenCalledTimes(1));
        expect(conflictTell).toHaveBeenLastCalledWith(
            {project:"p",checkout:"c1"},
            "충돌 해결",
            expect.stringContaining("c.txt"),
            {output:"my custom merge",kind:"state"},
        );
        expect(conflicts.dirty).toBe(false);
        expect(giveBack).not.toHaveBeenCalled();

        shownCheckout = "c1";
        await conflicts.load({id:"c.txt",path:"c.txt",seen:"1",code:"UU",layer:"conflict"} as never,choices.now("file"));
        area.value = "first version";
        area.dispatchEvent(new Event("input",{bubbles:true}));
        click(inPage(conflicts.root).all.find(e => e.tag === "button" && e.textContent === "이 내용으로 해결")!);
        await vi.waitFor(() => expect(writeCalls).toHaveLength(2));
        area.value = "even later edit";
        area.dispatchEvent(new Event("input",{bubbles:true}));
        conflicts.put();
        shownCheckout = "c2";
        choices.change("folder");
        writeCalls[1].resolve();
        await vi.waitFor(() => expect(conflictTell).toHaveBeenCalledTimes(2));
        expect(conflictTell).toHaveBeenLastCalledWith(
            {project:"p",checkout:"c1"},
            "충돌 해결",
            expect.stringContaining("c.txt"),
            {output:"even later edit",kind:"state"},
        );
        expect(conflicts.dirty).toBe(false);
        conflicts.end();
    });
});
