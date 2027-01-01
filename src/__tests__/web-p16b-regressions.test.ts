import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,35));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;
const byKey = (root: HTMLElement, key: string) => byAll(root).find(e => e.dataset.key === key) as unknown as HTMLButtonElement | undefined;
const byClass = (root: HTMLElement, cls: string) => byAll(root).find(e => e.className.split(" ").includes(cls)) as unknown as HTMLElement | undefined;
const click = (el: HTMLElement | undefined) => {
    if (!el) throw new Error("missing element to click");
    el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
};

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        Object.defineProperty(el,"nextElementSibling",{get() {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return null;
            const elems = p.children.filter((c): c is StandInElement => typeof c !== "string");
            return elems[elems.indexOf(el) + 1] ?? null;
        },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:0,selectionStart:0,selectionEnd:0});
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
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
            return origMatches(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === '[aria-expanded="true"]') return el.all.filter(c => c.getAttribute("aria-expanded") === "true");
            return origQsa(sel);
        };
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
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
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        if (el.tag === "canvas") {
            (el as unknown as {width: number; height: number; getContext: () => unknown}).width = 1280;
            (el as unknown as {width: number; height: number; getContext: () => unknown}).height = 800;
            (el as unknown as {getContext: () => unknown}).getContext = () => ({clearRect:vi.fn(),drawImage:vi.fn()});
        }
        return el;
    };
    enhance(body);
    const htmlEl = enhance(inPage(document.createElement("html")));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
        hasFocus:() => true,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("matchMedia",() => ({matches:true,addEventListener:() => undefined,removeEventListener:() => undefined}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(inPage(baseCreate(tag))) as unknown as HTMLElement) as typeof document.createElement);
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32",userAgent:"Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    vi.stubGlobal("addEventListener",(...a: Parameters<typeof win.addEventListener>) => win.addEventListener(...a));
    vi.stubGlobal("removeEventListener",(...a: Parameters<typeof win.removeEventListener>) => win.removeEventListener(...a));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => setTimeout(cb,0));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    return {body};
}

describe("Pass 16 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.doUnmock("../../web/live/view");
        vi.doUnmock("../../web/editor");
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("live #1 (live/view.ts): spot sweeps skipped earlier inspect IDs and refused inspect resolves waiting promise with null", async () => {
        setupDom();
        const {openView} = await import("../../web/live/view.js");
        const queue: ((v: {items: unknown[]}) => void)[] = [];
        let num = 0;
        const app = {
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string) => {
                    if (action === "liveOpen") return {view:"v1"} as R;
                    return {} as R;
                }),
                told:false,
            })),
            request:vi.fn((action: string) => {
                if (action === "liveRead") return new Promise<{items: unknown[]}>(r => { queue.push(r); });
                return Promise.resolve({});
            }),
        };
        const canvas = document.createElement("canvas") as unknown as HTMLCanvasElement;
        const view = openView(app as unknown as App,{project:"p1",session:"s1"},"sc1",canvas,{
            ready:vi.fn(),question:vi.fn(),ended:vi.fn(),failed:vi.fn(),
        });
        await settle();

        // 1) Two inspect calls -> server responds with spot id=2 -> id=1 settles null, id=2 settles spot
        const p1 = view.inspect({x:10,y:10});
        const p2 = view.inspect({x:20,y:20});
        queue.shift()!({items:[{number:++num,event:{type:"spot",id:2,spot:{role:"button",name:"확인",address:""}}}]});
        expect(await p1).toBeNull();
        expect(await p2).toEqual({role:"button",name:"확인",address:""});

        // 2) Inspect #3 refused without id -> resolves oldest waiting inspect (#3) with null
        await settle();
        const p3 = view.inspect({x:30,y:30});
        queue.shift()!({items:[{number:++num,event:{type:"refused",request:"inspect",reason:"unsupported"}}]});
        expect(await p3).toBeNull();

        // 3) Inspect #4 and #5 -> refused with explicit id=5 -> #5 resolves null while #4 still awaits its spot
        await settle();
        const p4 = view.inspect({x:40,y:40});
        const p5 = view.inspect({x:50,y:50});
        queue.shift()!({items:[{number:++num,event:{type:"refused",request:"inspect",id:5,reason:"busy"}}]});
        expect(await p5).toBeNull();
        await settle();
        queue.shift()!({items:[{number:++num,event:{type:"spot",id:4,spot:{role:"link",name:"홈",address:"http://a"}}}]});
        expect(await p4).toEqual({role:"link",name:"홈",address:"http://a"});
        view.stop();
    });

    it("live #2 (live/panel.ts): caps escaped metadata and typed words within 8192 chars without splitting surrogate pairs", async () => {
        setupDom();
        // Each \u0000 JSON-escapes to 6 chars (300 -> 1802 uncapped), so 2 fields + 6000 typed > 9600 without maxJson=900 cap!
        const controlHeavy = "\u0000".repeat(300);
        const roleEdge = "r".repeat(59) + "😀";
        const emojiEdge = "a".repeat(299) + "😀";
        vi.doMock("../../web/live/view",() => ({
            openView:(_app: unknown, _of: unknown, _id: string, _canvas: unknown, shows: {ready(v: unknown): void}) => {
                queueMicrotask(() => shows.ready({kind:"web",width:1280,height:800,resize:true,inspect:true}));
                return {stop:vi.fn(),send:vi.fn(),inspect:vi.fn(async () => ({role:roleEdge,name:controlHeavy,address:controlHeavy}))};
            },
        }));
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/live/panel.js");

        const sentTexts: string[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "liveList") return {screens:[{id:"sc1",kind:"web",title:controlHeavy,address:emojiEdge}]};
                return {};
            }),
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string, params?: object) => {
                    const p = params as Record<string,unknown> | undefined;
                    if (action === "messageSend") sentTexts.push(String(p?.text ?? ""));
                    return {} as R;
                }),
                told:false,
            })),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
        };
        setPage({
            app:app as unknown as App,
            store:{sessions:() => [{id:"s1",project:"p1",refs:{runtime:"claude"}}]} as never,
            connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await settle();

        const words = byAll(root).find(e => e.tag === "textarea" && !e.className.includes("live-keys")) as unknown as HTMLTextAreaElement;
        const sendBtn = byClass(root,"live-send") as unknown as HTMLButtonElement;
        words.value = "가".repeat(6000);
        words.dispatchEvent(new Event("input",{bubbles:true}));
        expect(sendBtn.getAttribute("aria-disabled")).not.toBe("true");
        click(sendBtn);
        await settle();

        // Also test picked spot with surrogate pair straddling role index 59/60 AND 2x controlHeavy fields (uncapped > 9600 chars)
        const pointBtn = byAll(root).find(e => e.tag === "button" && e.getAttribute("aria-label") === "화면에서 고칠 곳 고르기") as unknown as HTMLButtonElement;
        click(pointBtn);
        const surface = byClass(root,"live-screen")!;
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerType:"mouse",clientX:20,clientY:20}));
        await settle();
        words.value = "나".repeat(6000);
        words.dispatchEvent(new Event("input",{bubbles:true}));
        expect(sendBtn.getAttribute("aria-disabled")).not.toBe("true");
        click(sendBtn);
        await settle();

        expect(sentTexts.length).toBe(2);
        for (const text of sentTexts) {
            expect(text.length).toBeLessThanOrEqual(8192);
            for (let i = 0; i < text.length; i++) {
                const code = text.charCodeAt(i);
                if (code >= 0xd800 && code <= 0xdbff) {
                    const next = text.charCodeAt(i + 1);
                    expect(next).toBeGreaterThanOrEqual(0xdc00);
                    expect(next).toBeLessThanOrEqual(0xdfff);
                    i++;
                } else {
                    expect(code < 0xdc00 || code > 0xdfff).toBe(true);
                }
            }
        }
        panel.dispose();
    });

    it("files #1 & #2 (files/editor-panel.ts): clean undo after external change preserves lost/unsettled conflict state and status banner defers rebuild while pressed", async () => {
        setupDom();
        let editorText = "v1";
        let onEditorChange: (() => void) | undefined;
        const mockEditor = () => ({
            edit:(_el: HTMLElement, _path: string, initial: string, onChange: () => void) => {
                editorText = initial;
                onEditorChange = onChange;
                return {
                    text:() => editorText,
                    replace:(next: string) => { editorText = next; },
                    focus:vi.fn(),
                    dispose:vi.fn(),
                    setReadOnly:vi.fn(),
                };
            },
        });
        vi.doMock("../../web/editor",mockEditor);
        vi.doMock("../../web/editor.js",mockEditor);
        vi.doMock("../../web/editor/index.js",mockEditor);
        const {setPage} = await import("../../web/app/page.js");
        const {openFile} = await import("../../web/files/selection.js");
        const {mount} = await import("../../web/files/editor-panel.js");

        let disk = {revision:"rev-1",mode:0o644,text:"v1"};
        const app = {
            request:vi.fn(async (action: string, params?: {known?: string}) => {
                if (action === "fileRead") {
                    if (params?.known && params.known === disk.revision) return {revision:disk.revision,mode:disk.mode};
                    return {...disk};
                }
                return {};
            }),
            change:vi.fn(),
            confirm:vi.fn(async () => false),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
        };
        const scope = {project:"p1",checkout:"c1",session:"s1"};
        setPage({
            app:app as unknown as App,
            store:{scope:() => scope,project:() => ({id:"p1",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}),on:() => () => undefined} as never,
            connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined} as never,
            open:vi.fn(),
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,scope);
        panel.setVisible(true);
        openFile({project:"p1",checkout:"c1",path:"a.txt",from:scope});
        await settle();

        editorText = "edited";
        onEditorChange?.();
        disk = {revision:"rev-2",mode:0o644,text:"outside"};
        panel.setVisible(true);
        await settle();
        expect(root.textContent).toContain("다른 프로그램이 이 파일을 바꿨습니다");

        editorText = "v1";
        onEditorChange?.();
        expect(panel.dirty?.()).toBe(true);
        expect(panel.closeQuestion?.()).toBeTruthy();
        const saveBtn = byAll(root).find(e => e.dataset.action === "save")!;
        expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
        panel.setVisible(true);
        await settle();
        expect(editorText).toBe("v1");
        expect(root.textContent).toContain("에디터에는 이전 내용이 남아 있고");

        // #2: pointerdown inside .file-status defers tell() rebuild until pointerup!
        const statusEl = byAll(root).filter(e => e.className.includes("file-status")).at(-1)!;
        const beforeChild = statusEl.children[0];
        statusEl.dispatchEvent(new Event("pointerdown",{bubbles:true}));
        disk = {revision:"rev-1",mode:0o644,text:"v1"};
        panel.setVisible(true);
        await settle();
        expect(statusEl.children[0]).toBe(beforeChild);

        window.dispatchEvent(new Event("pointerup"));
        await settle();
        expect(statusEl.children[0]).not.toBe(beforeChild);
        panel.dispose();
    });

    it("files #3, #4 & #5 (files/panel.ts): refresh skips actively opening folder, setVisible/dispose close copies popover, and defect errors bubble without thrash", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/files/panel.js");

        let subReads = 0;
        let resolveSub!: (v: {entries: {name: string; kind: "file"}[]; truncated: boolean}) => void;
        let throwDefectOnRoot = false;
        const app = {
            request:vi.fn(async (action: string, params?: {folder?: string}) => {
                if (action === "fileList") {
                    if (!params?.folder) {
                        if (throwDefectOnRoot) throw new Error("boom");
                        return {entries:[{name:"src",kind:"folder"}],truncated:false};
                    }
                    subReads++;
                    return await new Promise(r => { resolveSub = r; });
                }
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            open:vi.fn(),
        };
        const project = {id:"p1",checkouts:[{id:"c1",path:"/p1/a",state:"ready"},{id:"c2",path:"/p1/b",state:"ready"}]};
        setPage({
            app:app as unknown as App,
            store:{project:() => project,scope:() => ({project:"p1",checkout:"c1"}),on:() => () => undefined} as never,
            connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined} as never,
            open:vi.fn(),
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",checkout:"c1"});
        panel.setVisible(true);
        await settle();

        const srcBtn = byAll(root).find(e => e.dataset.path === "src") as unknown as HTMLButtonElement;
        click(srcBtn);
        await settle();
        expect(subReads).toBe(1);
        const reloadBtn = byAll(root).find(e => e.tag === "button" && e.getAttribute("aria-label") === "파일 목록 새로고침") as unknown as HTMLButtonElement;
        click(reloadBtn);
        await settle();
        expect(subReads).toBe(1);
        resolveSub({entries:[{name:"a.ts",kind:"file"}],truncated:false});
        await settle();
        expect(root.textContent).toContain("a.ts");

        throwDefectOnRoot = true;
        click(reloadBtn);
        await settle();
        const problemEl = byClass(root,"file-problem")!;
        expect(problemEl.dataset.code).toBeTruthy();
        expect(problemEl.childElementCount).toBe(1);
        const firstNotice = problemEl.children[0];
        click(reloadBtn);
        await settle();
        expect(problemEl.children[0]).toBe(firstNotice);

        const copies = byAll(root).find(e => e.className.includes("ui-select")) as unknown as HTMLButtonElement;
        const pop = copies.popoverTargetElement as unknown as StandInElement & {showPopover(): void; hidePopover(): void};
        const hideSpy = vi.spyOn(pop,"hidePopover");
        pop.showPopover();
        expect(copies.getAttribute("aria-expanded")).toBe("true");
        panel.setVisible(false);
        expect(hideSpy).toHaveBeenCalledTimes(1);
        expect(copies.getAttribute("aria-expanded")).toBe("false");

        panel.setVisible(true);
        pop.showPopover();
        panel.dispose();
        expect(hideSpy).toHaveBeenCalledTimes(2);
        expect(copies.getAttribute("aria-expanded")).toBe("false");
    });

    it("talk #1, #2, #3, #4 & #5 (talk/view.ts, ask.ts, wrapped.ts): takeBack guards, exited !now composer, multi-card askCard, cross-room mark toasts, and safe senderOf", async () => {
        setupDom();
        // #5: prototype property names in senderOf / wrapped
        const {senderOf,wrapped} = await import("../../web/talk/wrapped.js");
        expect(senderOf({who:"constructor"},true)).toBe("‘constructor’의 메시지");
        expect(senderOf({who:"toString"},true)).toBe("‘toString’의 메시지");
        expect(senderOf({who:"coordinator"},true)).toBe("총괄 대화의 메시지");
        const nodes = wrapped("<ccc-message from=\"main\">안녕</ccc-message>",undefined,t => [t]);
        expect(nodes.length).toBeGreaterThan(0);

        // #3: two connected askCards with same ask.id both receive cross-tab draft updates via leaveValue!
        const {leaveValue} = await import("../../web/app/written.js");
        const {askCard} = await import("../../web/talk/ask.js");
        const ask = {id:"ask-dup",tool:"AskUserQuestion",about:{},choices:[
            {question:"선택1?",options:[{label:"A"}],many:false},
            {question:"선택2?",options:[{label:"B"}],many:false},
        ]};
        const card1 = askCard(ask as never,{decide:vi.fn(async () => false),terminal:vi.fn()});
        const card2 = askCard(ask as never,{decide:vi.fn(async () => false),terminal:vi.fn()});
        document.body.append(card1,card2);
        const [inp1a,inp1b] = byAll(card1).filter(e => e.tag === "input") as unknown as HTMLInputElement[];
        const [inp2a,inp2b] = byAll(card2).filter(e => e.tag === "input") as unknown as HTMLInputElement[];
        leaveValue("ask ask-dup",[["선택1?",{picked:[],own:"양쪽 반영"}]]);
        await settle();
        expect(inp1a.value).toBe("양쪽 반영");
        expect(inp2a.value).toBe("양쪽 반영");
        card1.remove();
        leaveValue("ask ask-dup",[["선택2?",{picked:[],own:"둘째만 반영"}]]);
        await settle();
        expect(inp2b.value).toBe("둘째만 반영");
        expect(inp1b.value).toBe("");
        card2.remove();

        // #1, #2 & #4 on createTalk
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {createTalk} = await import("../../web/talk/view.js");

        const readOnce = new Set<string>();
        const failedCalls: {error: unknown; opts?: {key?: string; again?: () => void; onTold?: (c: () => void) => void}}[] = [];
        const sayMsgs: string[] = [];
        const closeToasts: ReturnType<typeof vi.fn>[] = [];
        let markBehavior: Record<string,"offline" | "unconfirmed" | "ok"> = {};
        const markSent: {file: string; pins: number}[] = [];
        let unsayBehavior: "older-server" | "not-taken" = "older-server";
        const sessions: Record<string,unknown> = {
            "s-dead":{id:"s-dead",project:"p1",source:"ccc",state:"exited",createdAt:1,refs:{runtime:"claude"}},
            "s-prev":{id:"s-prev",project:"p1",source:"ccc",state:"running",createdAt:1,refs:{runtime:"claude"}},
            "s-cur":{id:"s-cur",project:"p1",source:"ccc",state:"running",createdAt:2,refs:{runtime:"claude"}},
            "s-m1":{id:"s-m1",project:"p1",source:"ccc",state:"running",createdAt:1,refs:{runtime:"claude"}},
            "s-m2":{id:"s-m2",project:"p1",source:"ccc",state:"running",createdAt:2,refs:{runtime:"claude"}},
        };
        const app = {
            request:vi.fn((action: string, params?: {session?: string; wait?: number}, signal?: AbortSignal) => {
                if (action === "talkRead") {
                    const sid = params?.session ?? "";
                    if (sid === "s-dead-pending" || (params?.wait ?? 0) > 0) {
                        return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","취소")),{once:true}); });
                    }
                    if (!readOnce.has(sid)) {
                        readOnce.add(sid);
                        if (sid === "s-dead") return Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]});
                        if (sid === "s-prev") return Promise.resolve({state:"1",entries:[],listens:true,busy:false,said:[{id:"m-prev",text:"이전말",at:1,reach:"refused"}],entered:[]});
                        return Promise.resolve({state:"1",entries:[],listens:true,busy:false,said:[],entered:[]});
                    }
                    if (params?.wait === 0) {
                        if (sid === "s-dead") return Promise.resolve({state:"2",entries:[],listens:false,busy:false,said:[{id:"m-dead",text:"죽은말",at:1,reach:"refused"}],entered:[]});
                        if (sid === "s-prev") return Promise.resolve({state:"2",entries:[],listens:true,busy:false,said:[{id:"m-prev",text:"이전말",at:1,reach:"refused"}],entered:[]});
                        return Promise.resolve({state:"2",entries:[],listens:true,busy:false,said:[],entered:[]});
                    }
                    return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","취소")),{once:true}); });
                }
                return Promise.resolve({});
            }),
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string, params?: object) => {
                    const p = params as Record<string,unknown> | undefined;
                    if (action === "talkUnsay") {
                        if (unsayBehavior === "older-server") throw new RequestError("older-server","구버전",undefined,{kind:"state"});
                        return {taken:false} as R;
                    }
                    if (action === "talkMark") {
                        const file = String(p?.file ?? "");
                        const pins = (p?.pins as {text: string}[]) ?? [];
                        const firstText = pins[0]?.text ?? "";
                        markSent.push({file,pins:pins.length});
                        const mode = markBehavior[firstText] ?? "ok";
                        if (mode === "offline") throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                        if (mode === "unconfirmed") throw new RequestError("unconfirmed","미확인",undefined,{kind:"unsure"});
                        return {} as R;
                    }
                    return {} as R;
                }),
                told:false,
            })),
            onEvents:() => () => undefined,
            failed:vi.fn((error: unknown, opts?: {key?: string; again?: () => void; onTold?: (c: () => void) => void}) => {
                const close = vi.fn();
                closeToasts.push(close);
                failedCalls.push({error,opts});
                opts?.onTold?.(close);
            }),
            say:vi.fn((m: string) => { sayMsgs.push(m); }),
            select:vi.fn(),
        };
        setPage({
            app:app as unknown as App,
            store:{session:(_p: string, id: string) => sessions[id],listed:() => "read",on:() => () => undefined} as never,
            connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined} as never,
        } as never);

        const talk = createTalk(app as unknown as App,{terminal:vi.fn(),changed:vi.fn()});
        document.body.append(talk.root);
        talk.setVisible(true);

        // #2: exited session while talkRead is pending (!now) -> compose must stay hidden!
        talk.show({id:"s-dead-pending",project:"p1",source:"ccc",state:"exited",createdAt:1,refs:{runtime:"claude"}} as never,true);
        expect(byClass(talk.root,"talk-compose")!.hidden).toBe(true);

        // #1a: ended session with pending own still in latest.said -> takeBack refuses local delete!
        leaveValue("talk s-dead",{draft:"",files:[],own:[{id:"m-dead",text:"죽은말",at:1,sent:false,session:"s-dead",unsure:true}]});
        unsayBehavior = "not-taken";
        talk.show(sessions["s-dead"] as never,true);
        await settle();
        const dropDead = byKey(talk.root,"drop m-dead")!;
        expect(dropDead).toBeTruthy();
        click(dropDead);
        await settle();
        expect(sayMsgs.at(-1)).toBe("그 사이에 전달되어 지울 수 없습니다.");
        expect(byKey(talk.root,"drop m-dead")).toBeTruthy();

        // #1b: other session where prevOf returns older-server on talkUnsay and answer exists -> throws older-server (does NOT delete!)
        leaveValue("talk s-cur",{draft:"",files:[],own:[{id:"m-prev",text:"이전말",at:1,sent:false,session:"s-prev",unsure:true}]});
        unsayBehavior = "older-server";
        talk.show(sessions["s-cur"] as never,true);
        await settle();
        const dropPrev = byKey(talk.root,"drop m-prev")!;
        expect(dropPrev).toBeTruthy();
        const failsBefore = failedCalls.length;
        click(dropPrev);
        await settle();
        expect(failedCalls.length).toBe(failsBefore + 1);
        expect((failedCalls.at(-1)?.error as {code?: string}).code).toBe("older-server");
        expect(byKey(talk.root,"drop m-prev")).toBeTruthy();

        // #1c: other session where talkUnsay returns {taken:false} and answer.said still holds own.id -> refuses delete!
        unsayBehavior = "not-taken";
        click(byKey(talk.root,"drop m-prev")!);
        await settle();
        expect(sayMsgs.at(-1)).toBe("그 사이에 전달되어 지울 수 없습니다.");
        expect(byKey(talk.root,"drop m-prev")).toBeTruthy();

        // #4: Room s-m1 has failed mark on f1; Room s-m2 sends mark on f1 -> fails with mayBeDone (unconfirmed) -> toast MUST stay retryable & retry s-m1 across rooms!
        markBehavior = {"room1-pin":"offline","room2-pin":"unconfirmed"};
        leaveValue("talk s-m1",{draft:"",files:[],own:[],marks:[{file:"f1",of:{project:"p1",session:"s-m1"},pins:[{x:1,y:1,text:"room1-pin"}]}]});
        talk.show(sessions["s-m1"] as never,true);
        await settle();
        const toast1Close = closeToasts.at(-1)!;
        expect(failedCalls.at(-1)?.opts?.key).toBe("talk-mark:f1");
        expect(typeof failedCalls.at(-1)?.opts?.again).toBe("function");

        leaveValue("talk s-m2",{draft:"",files:[],own:[],marks:[{file:"f1",of:{project:"p1",session:"s-m2"},pins:[{x:2,y:2,text:"room2-pin"}]}]});
        talk.show(sessions["s-m2"] as never,true);
        await settle();
        // Room 1's failed toast must NOT have been prematurely closed by Room 2 starting!
        expect(toast1Close).not.toHaveBeenCalled();
        // Room 2 failed with unconfirmed (mayBeDone), YET toast MUST remain retryable because Room 1 still has failed mark on f1!
        const sharedAgain = failedCalls.at(-1)?.opts?.again;
        expect(typeof sharedAgain).toBe("function");
        const countBeforeRetry = markSent.length;
        markBehavior["room1-pin"] = "ok";
        sharedAgain!();
        await settle();
        expect(markSent.length).toBe(countBeforeRetry + 1);
        expect(closeToasts.at(-1)).toHaveBeenCalled();
        talk.dispose();
    });
});
