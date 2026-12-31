import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,25));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;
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
        (el as unknown as {setSelectionRange: (s: number, e: number) => void}).setSelectionRange = (s: number, e: number) => {
            (el as unknown as {selectionStart: number; selectionEnd: number}).selectionStart = s;
            (el as unknown as {selectionStart: number; selectionEnd: number}).selectionEnd = e;
        };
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
        if (el.tag === "dialog") {
            const dlg = el as StandInElement & {open: boolean; returnValue: string; showModal: () => void; close: (v?: string) => void};
            dlg.open = false;
            dlg.returnValue = "";
            dlg.showModal = () => { dlg.open = true; dlg.setAttribute("open",""); };
            dlg.close = (v = "") => { dlg.open = false; dlg.returnValue = v; dlg.removeAttribute("open"); dlg.dispatchEvent(new Event("close")); };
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

describe("Pass 15 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.doUnmock("../../web/live/view"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("live #1, #2 & #3 (live/panel.ts & panel.css): focus recovery from .live-ended and collapsing screens select + narrow container wrap", async () => {
        setupDom();
        const liveCss = readFileSync(resolve(process.cwd(),"web/live/panel.css"),"utf8");
        expect(liveCss).toContain(".live-write{container-type:inline-size}");
        expect(liveCss).toContain("@container (max-width:260px){.live-write>div{flex-wrap:wrap}");

        let lastHandlers: {failed?: (e: unknown) => void; ready?: (v: unknown) => void} | undefined;
        vi.doMock("../../web/live/view",() => ({
            openView:(_app: unknown, _of: unknown, _id: string, _canvas: unknown, handlers: typeof lastHandlers) => {
                lastHandlers = handlers;
                return {stop:vi.fn(),send:vi.fn(),size:vi.fn(),spot:vi.fn(async () => null)};
            },
        }));
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/live/panel.js");

        let onOnlineCb: ((s: {online: boolean}) => void) | undefined;
        let screensData = [{id:"s1",kind:"web",title:"앱1",address:"http://a"},{id:"s2",kind:"web",title:"앱2",address:"http://b"}];
        const eventCbs: (() => void)[] = [];
        const app = {
            request:vi.fn(async (action: string) => action === "liveList" ? {screens:screensData} : {}),
            onEvents:vi.fn((_e: string[], cb: () => void) => { eventCbs.push(cb); return () => undefined; }),
            failed:vi.fn(),
            open:vi.fn(),
        };
        setPage({
            app:app as unknown as App,
            store:{sessions:() => [],on:() => () => undefined} as never,
            connection:{online:() => true,onChange:(cb: (s: {online: boolean}) => void) => { onOnlineCb = cb; return () => undefined; }} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",session:"sess1"});
        panel.setVisible?.(true);
        await settle();

        // #1: fail offline -> focus "다시 열기" inside .live-ended -> online recovery moves focus to .live-ground (NOT body)!
        lastHandlers!.failed!(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        const endedEl = byClass(root,"live-ended")!;
        const againBtn = endedEl.querySelector("button") as HTMLButtonElement;
        againBtn.focus();
        expect(document.activeElement).toBe(againBtn);
        onOnlineCb!({online:true});
        expect(endedEl.hidden).toBe(true);
        expect((document.activeElement as HTMLElement).className).toContain("live-ground");

        // #2: 2 screens -> open screens select popover & focus option -> shrink to 1 screen -> closes popover & focuses .live-name (NOT body)!
        const barEl = byClass(root,"live-bar")!;
        const screensBtn = byClass(barEl,"ui-select")! as HTMLElement & {popoverTargetElement: StandInElement & {showPopover: () => void; hidePopover: () => void; _popoverOpen?: boolean}};
        screensBtn.popoverTargetElement.showPopover();
        const opt = screensBtn.popoverTargetElement.querySelector("button");
        expect(opt).toBeTruthy();
        (opt as unknown as HTMLElement).focus();
        screensData = [{id:"s1",kind:"web",title:"앱1",address:"http://a"}];
        for (const cb of eventCbs) cb();
        await settle();
        expect(screensBtn.hidden).toBe(true);
        expect(screensBtn.getAttribute("aria-expanded")).toBe("false");
        expect((document.activeElement as HTMLElement).className).toContain("live-name");
        panel.dispose?.();
    });

    it("files #1 (editor-panel.ts): setVisible(true) does not retry folder-missing on ready checkout until state/path actually recovers", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {openFile} = await import("../../web/files/selection.js");
        const {mount} = await import("../../web/files/editor-panel.js");

        let checkoutState = "ready";
        let fileReads = 0;
        let failOpen = true;
        const listeners = new Set<() => void>();
        const store = {
            scope:() => ({project:"p1",checkout:"c1"}),
            project:() => ({id:"p1",name:"가게",checkouts:[{id:"c1",path:"/repo",state:checkoutState}]}),
            on:(fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "fileRead") {
                    fileReads++;
                    if (failOpen) throw new RequestError("folder-missing","폴더 없음",undefined,{kind:"state"});
                    return {mode:420,revision:"r1",text:"hello"};
                }
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:store as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",checkout:"c1"});
        panel.setVisible?.(true);
        openFile({project:"p1",checkout:"c1",path:"a.txt",from:{project:"p1",checkout:"c1"}});
        await settle();
        expect(fileReads).toBe(1);

        panel.setVisible?.(false);
        panel.setVisible?.(true);
        await settle();
        expect(fileReads).toBe(1);

        panel.setVisible?.(false);
        checkoutState = "away";
        for (const fn of listeners) fn();
        checkoutState = "ready";
        failOpen = false;
        for (const fn of listeners) fn();
        expect(fileReads).toBe(1);
        panel.setVisible?.(true);
        await settle();
        expect(fileReads).toBe(2);
        panel.dispose?.();
    });

    it("files #2 & #3 (files/panel.ts): collapsing ancestor suppresses nested refresh error, and metadata poll keeps copies menu open", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/files/panel.js");

        let checkoutMeta = {branch:"main",state:"ready"};
        let holdNested = false;
        let rejectNested!: (e: unknown) => void;
        const listeners = new Set<() => void>();
        const store = {
            scope:() => ({project:"p1",checkout:"c1"}),
            project:() => ({id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1/a",...checkoutMeta},{id:"c2",path:"/p1/b",state:"ready",branch:"main"}]}),
            on:(fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
        };
        const app = {
            request:vi.fn(async (action: string, params: {folder?: string}) => {
                if (action === "fileList") {
                    if (params.folder === "") return {entries:[{kind:"folder",name:"a"}],truncated:false};
                    if (params.folder === "a") return {entries:[{kind:"folder",name:"b"}],truncated:false};
                    if (params.folder === "a/b") {
                        if (holdNested) return new Promise((_,reject) => { rejectNested = reject; });
                        return {entries:[{kind:"file",name:"x.txt"}],truncated:false};
                    }
                }
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
        };
        setPage({app:app as unknown as App,store:store as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",checkout:"c1"});
        panel.setVisible?.(true);
        await settle();

        // #3: open copies dropdown -> unrelated metadata change must NOT close it!
        const copies = byClass(root,"ui-select")! as HTMLElement & {popoverTargetElement: StandInElement & {showPopover: () => void; _popoverOpen?: boolean}};
        copies.popoverTargetElement.showPopover();
        expect(copies.getAttribute("aria-expanded")).toBe("true");
        expect(copies.popoverTargetElement.matches(":popover-open")).toBe(true);
        checkoutMeta = {branch:"feat",state:"away"};
        for (const fn of listeners) fn();
        expect(copies.getAttribute("aria-expanded")).toBe("true");
        expect(copies.popoverTargetElement.matches(":popover-open")).toBe(true);

        // #2: expand a -> expand a/b -> trigger refresh holding a/b -> collapse a -> reject a/b -> 0 notices in .file-problem!
        const folderA = byAll(root).find(e => e.dataset.path === "a") as unknown as HTMLButtonElement;
        click(folderA);
        await settle();
        const folderB = byAll(root).find(e => e.dataset.path === "a/b") as unknown as HTMLButtonElement;
        click(folderB);
        await settle();

        holdNested = true;
        const refreshBtn = [...root.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "파일 목록 새로고침") as HTMLButtonElement;
        click(refreshBtn);
        await settle();
        click(folderA);
        rejectNested(new RequestError("folder-missing","폴더 없음",undefined,{kind:"state"}));
        await settle();
        expect(byClass(root,"file-problem")!.children).toHaveLength(0);
        panel.dispose?.();
    });

    it("git #1 (git/sheet.ts): sets closedby=none on enclosing dialog while host.run is busy and clears on settle", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {leaveDialog} = await import("../../web/ui/organisms/held.js");
        const {openSheet} = await import("../../web/git/sheet.js");

        let rejectRun!: (e: unknown) => void;
        let resolveRun!: (v: unknown) => void;
        const host = {
            about:"repo",
            preview:vi.fn(async () => ({ids:{HEAD:"1"},facts:{},warnings:[]})),
            run:vi.fn(() => new Promise((resolve,reject) => { resolveRun = resolve; rejectRun = reject; })),
            allow:vi.fn(async () => undefined),
            author:vi.fn(async () => undefined),
            diff:vi.fn(async () => []),
            after:vi.fn(async () => undefined),
            failed:vi.fn(),
        };
        openSheet(host as never,{title:"Push",action:"Push",request:() => ({kind:"push"}) as never});
        await settle();
        const dlg = document.body.querySelector("dialog")!;
        const form = dlg.querySelector("form")!;

        form.dispatchEvent(new Event("submit"));
        await settle();
        expect(dlg.getAttribute("closedby")).toBe("none");
        expect(leaveDialog(form)).toBe(false);

        rejectRun(new RequestError("push-refused","거부됨",undefined,{kind:"state"}));
        await settle();
        expect(dlg.getAttribute("closedby")).toBeNull();
        expect(leaveDialog(form)).toBe(true);

        openSheet(host as never,{title:"Push",action:"Push",request:() => ({kind:"push"}) as never});
        await settle();
        const dlg2 = document.body.querySelector("dialog")!;
        dlg2.querySelector("form")!.dispatchEvent(new Event("submit"));
        await settle();
        expect(dlg2.getAttribute("closedby")).toBe("none");
        resolveRun({kind:"push"});
        await settle();
        expect(dlg2.getAttribute("closedby")).toBeNull();
    });

    it("talk #1 & #2 (talk/view.ts & threads/view.ts): hidden talkMark uses quiet:true with retry, and closing running main keeps notice, reopen button, and AI picker", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {createChange} = await import("../../web/app/change.js");
        const {wasTold} = await import("../../web/app/errors.js");
        const {leaveValue} = await import("../../web/app/written.js");
        const {setPage} = await import("../../web/app/page.js");
        const {createTalk} = await import("../../web/talk/view.js");
        const {createProjectTalk} = await import("../../web/threads/view.js");

        let markCalls = 0;
        let markShouldFail: "offline" | "not-found" | false = "offline";
        const readOnce = new Set<string>();
        const failedCalls: {error: unknown; opts: {key?: string; again?: () => void; onTold?: (c: () => void) => void}}[] = [];
        const backgroundTells: unknown[] = [];
        const closeToast = vi.fn();
        const send = vi.fn((action: string, params?: {session?: string; wait?: number}, signal?: AbortSignal) => {
            if (action === "talkRead") {
                if (params?.session === "s-cl" || (params?.wait ?? 0) > 0 || readOnce.has(params?.session ?? "")) {
                    return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","취소")),{once:true}); });
                }
                readOnce.add(params?.session ?? "");
                return Promise.resolve({state:"1",entries:[],listens:true,busy:false,said:[],entered:[]});
            }
            if (action === "talkMark") {
                markCalls++;
                if (markShouldFail === "offline") return Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
                if (markShouldFail === "not-found") return Promise.reject(new RequestError("not-found","없음",undefined,{kind:"state"}));
                return Promise.resolve({});
            }
            return Promise.resolve({state:"1",entries:[],listens:true,busy:false,said:[],entered:[]});
        });
        const failHandler = vi.fn((error: unknown, opts: {key?: string; again?: () => void; onTold?: (c: () => void) => void} = {}) => {
            if (wasTold(error)) return undefined;
            failedCalls.push({error,opts});
            opts.onTold?.(closeToast);
            return closeToast;
        });
        const realChange = createChange({
            send:send as never,
            isRead:() => false,
            allow:async () => false,
            failed:failHandler as never,
            say:vi.fn(),
            projectName:() => "p1",
            tell:(content: unknown) => { backgroundTells.push(content); },
        });
        const app1 = {
            request:send,
            // Wrap realChange like createHost() when the panel is hidden (visible: () => false) so this test fails if quiet: true is removed!
            change:((c: Parameters<typeof realChange>[0]) => realChange({...c,visible:() => false})) as typeof realChange,
            onEvents:() => () => undefined,
            failed:failHandler,
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app:app1 as unknown as App,store:{sessions:() => [],projects:() => [],project:() => undefined,options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);
        const talkA = createTalk(app1 as unknown as App,{terminal:() => undefined,changed:() => undefined,session:() => undefined});
        talkA.setVisible(true);
        const closingSess = {id:"s-cl",project:"p1",title:"닫히는 세션",state:"running",closed:Date.now(),source:"ccc",refs:{runtime:"claude"}};
        talkA.show(closingSess as never,true,false);
        expect(byClass(talkA.root,"talk-compose")!.hidden).toBe(true);

        // #1: persisted mark flushed via talkRead on s-m1 -> offline failure while hidden uses quiet:true (0 background tell) and surfaces retry toast via app.failed!
        leaveValue("talk s-m1",{draft:"",files:[],own:[],marks:[{file:"f1",of:{project:"p1",session:"s-m1"},pins:[{x:10,y:10,text:"수정"}]}]});
        const markSess1 = {id:"s-m1",project:"p1",title:"마크1",state:"running",source:"ccc",refs:{runtime:"claude"}};
        talkA.show(markSess1 as never,true,false);
        await settle();
        expect(markCalls).toBe(1);
        expect(backgroundTells).toHaveLength(0);
        expect(failedCalls).toHaveLength(1);
        expect(wasTold(failedCalls[0].error)).toBe(false);
        expect(failedCalls[0].opts.key).toBe("talk-mark:f1");
        expect(typeof failedCalls[0].opts.again).toBe("function");
        markShouldFail = false;
        failedCalls[0].opts.again!();
        await settle();
        expect(markCalls).toBe(2);
        expect(closeToast).toHaveBeenCalledTimes(1);

        // #1 permanent failure (not-found): silently drops mark without notifying app.failed!
        leaveValue("talk s-m2",{draft:"",files:[],own:[],marks:[{file:"f2",of:{project:"p1",session:"s-m2"},pins:[{x:10,y:10,text:"수정"}]}]});
        markShouldFail = "not-found";
        const markSess2 = {id:"s-m2",project:"p1",title:"마크2",state:"running",source:"ccc",refs:{runtime:"claude"}};
        talkA.show(markSess2 as never,true,false);
        await settle();
        expect(markCalls).toBe(3);
        expect(failedCalls).toHaveLength(1);
        talkA.dispose();

        const mainSess = {id:"sm1",project:"p1",title:"메인",state:"running",closed:Date.now(),source:"ccc",refs:{runtime:"claude"}};
        const proj = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const app2 = {
            request:vi.fn((action: string, params?: {wait?: number}, signal?: AbortSignal) => {
                if (action === "threadRead") return Promise.resolve({main:{session:"sm1",tool:"claude",runs:true},turns:0,stopped:false,most:3,threads:[],decisions:[]});
                if (action === "talkRead") {
                    if ((params?.wait ?? 0) > 0) return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","취소")),{once:true}); });
                    return Promise.resolve({state:"1",entries:[],listens:true,busy:false,said:[],entered:[]});
                }
                return Promise.resolve({});
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app2.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({
            app:app2 as unknown as App,
            store:{projects:() => [proj],project:() => proj,sessions:() => [mainSess],session:(_p: string, id: string) => id === "sm1" ? mainSess : undefined,options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);
        const pt = createProjectTalk(app2 as unknown as App,() => document.createElement("div"));
        document.body.append(pt.root);
        pt.setVisible(true);
        pt.show(proj as never,true);
        await settle();
        const threadMain = byClass(pt.root,"thread-main")!;
        const closedEl = byClass(threadMain,"talk-closed")!;
        expect(closedEl.hidden).toBe(false);
        expect(closedEl.textContent).toContain("닫는 중인 메인 대화입니다");
        expect(closedEl.textContent).toContain("되살리기");
        const pickerBtn = byClass(closedEl,"ui-select") as HTMLElement & {popoverTargetElement: StandInElement & {showPopover: () => void}};
        expect(pickerBtn).toBeTruthy();
        // Cold-Eyes Wave B #4: switching AI tool while closing reveals compose + warning instead of staying stuck behind .talk-closed!
        pickerBtn.popoverTargetElement.showPopover();
        const codexOpt = [...pickerBtn.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent.includes("Codex")) as unknown as HTMLButtonElement;
        expect(codexOpt).toBeTruthy();
        click(codexOpt);
        await settle();
        expect(closedEl.hidden).toBe(true);
        expect(byClass(threadMain,"talk-compose")!.hidden).toBe(false);
        expect(threadMain.textContent).toContain("Codex로 새 메인 대화가 시작됩니다");
        pt.dispose();
    });

    it("assistant #1 & #2 (assistant/panel.ts): cross-tab sync does not re-persist cleared offer draft, and loadOlder preserves fresher work/rules", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {leaveValue} = await import("../../web/app/written.js");
        const {mountAssistant} = await import("../../web/assistant/panel.js");

        let olderResolve!: (v: unknown) => void;
        const app = {
            request:vi.fn(async (action: string, params?: {before?: string}) => {
                if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
                if (action === "assistantRead") {
                    if (params?.before) return new Promise(r => { olderResolve = r; });
                    return {
                        agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},
                        entries:[
                            {id:"e2",kind:"work",at:2,project:"p1",session:"s1",what:"started",text:"일1"},
                            {id:"e3",kind:"automation",at:3,rule:"r1",text:"규칙1"},
                            {id:"off1",kind:"offer",at:4,text:"원래 규칙 내용",before:[{at:1,text:"지난 부탁"}]},
                        ],
                        more:true,
                        work:{s1:{state:"done",text:"완료됨"}},
                        rules:{},
                    };
                }
                return {};
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountAssistant(root,app as unknown as App);
        panel.setVisible?.(true);
        await settle();

        // #1: edit offer textarea -> focus inside card -> external clear resets ta.value to item.text WITHOUT marking panel dirty!
        const editOfferBtn = [...root.querySelectorAll("button")].find(b => b.textContent.includes("고치기")) as HTMLButtonElement;
        click(editOfferBtn);
        const ta = root.querySelector("textarea") as HTMLTextAreaElement;
        ta.focus();
        ta.value = "수정한 내용";
        ta.dispatchEvent(new Event("input"));
        expect(panel.dirty?.()).toBe(true);
        const {createTexts} = await import("../../web/app/drafts.js");
        const peer = createTexts("assistant-answer");
        peer.set("off1","수정한 내용");
        peer.end();
        peer.forget("off1",v => v === "수정한 내용");
        leaveValue("assistant-answer off1",undefined,{},true);
        expect(ta.value).toBe("원래 규칙 내용");
        expect(panel.dirty?.()).toBe(false);

        // #2: loadOlder() returns stale work[s1]="doing" and stale rules={r1:true, r2:true} -> s1 stays "done", r1 stays deleted, r2 added!
        const olderBtn = byClass(root,"talk-older") as HTMLButtonElement;
        click(olderBtn);
        await settle();
        olderResolve({
            entries:[
                {id:"e0",kind:"work",at:0,project:"p1",session:"s1",what:"started",text:"일1"},
                {id:"e1",kind:"automation",at:1,rule:"r2",text:"규칙2"},
            ],
            more:false,
            work:{s1:{state:"doing",text:"옛날 진행중"}},
            rules:{r1:true,r2:true},
        });
        await settle();
        const logText = byClass(root,"talk-log")!.textContent;
        expect(logText).toContain("새로 맡김 · 가게 · 완료");
        expect(logText).not.toContain("진행 중");
        expect(logText).toContain("삭제한 자동화");
        expect(logText).toContain("자동화 켜짐");
        panel.dispose?.();
    });

    it("threads #1, #2 & #3 (threads/model.ts & view.ts): ensureRead propagates read error, hidden-tab mainSettings holds saved values, and matchesMain accepts session.restored", async () => {
        setupDom();
        const {matchesMain} = await import("../../web/threads/model.js");

        const main = {session:"s2",tool:"claude",runs:true};
        expect(matchesMain(main,"s1",undefined,"s1")).toBe(true);
        expect(matchesMain(main,"other","s1","s1")).toBe(true);
        expect(matchesMain({...main,runs:false},"other","s1","s1")).toBe(false);
        expect(matchesMain({...main,session:undefined},"s1","s1","s1")).toBe(false);

        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {createProjectTalk} = await import("../../web/threads/view.js");

        const unhandled: unknown[] = [];
        const onUnhandled = (e: unknown) => { unhandled.push(e); };
        process.on("unhandledRejection",onUnhandled);
        try {
            const proj = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
            const threadReads: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
            let resolveLimit!: () => void;
            let resolveStop!: () => void;
            let threadSayCalls = 0;
            const app = {
                request:vi.fn((action: string) => {
                    if (action === "threadRead") return new Promise((resolve,reject) => { threadReads.push({resolve,reject}); });
                    if (action === "threadSay") { threadSayCalls++; return Promise.resolve({session:"s1",project:"p1"}); }
                    if (action === "threadLimit") return new Promise(r => { resolveLimit = () => r({}); });
                    if (action === "threadStop") return new Promise(r => { resolveStop = () => r({}); });
                    return Promise.resolve({});
                }),
                change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
                onEvents:() => () => undefined,
                failed:vi.fn(),
                select:vi.fn(),
                open:vi.fn(),
                say:vi.fn(),
            };
            setPage({
                app:app as unknown as App,
                store:{projects:() => [proj],project:() => proj,sessions:() => [],session:() => undefined,options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined} as never,
                connection:{online:() => true,onChange:() => () => undefined} as never,
            } as never);

            const pt = createProjectTalk(app as unknown as App,() => document.createElement("div"));
            document.body.append(pt.root);
            pt.setVisible(true);
            pt.show(proj as never,true);
            await settle();
            expect(threadReads).toHaveLength(1);
            threadReads[0].reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
            await settle();

            // #1: say() -> ensureRead (#2) superseded by reader refresh (#3) -> #2 resolves, #3 rejects -> 0 threadSay calls & 0 unhandledRejection!
            const mainPane = byClass(pt.root,"thread-main")!;
            const ta = mainPane.querySelector("textarea") as HTMLTextAreaElement;
            ta.value = "안녕";
            ta.dispatchEvent(new Event("input"));
            const sendBtn = byClass(mainPane,"talk-send") as HTMLButtonElement;
            click(sendBtn);
            await settle();
            expect(threadReads).toHaveLength(2);
            pt.setVisible(false);
            pt.setVisible(true);
            await settle();
            expect(threadReads).toHaveLength(3);
            threadReads[1].resolve({main:{session:"s-old",tool:"claude",runs:true},turns:0,stopped:false,most:3,threads:[],decisions:[]});
            await settle();
            threadReads[2].reject(new RequestError("offline","끊김2",undefined,{kind:"outside"}));
            await settle();
            expect(threadSayCalls).toBe(0);
            expect(unhandled).toHaveLength(0);

            // #2: resolve read -> about tab -> change most=5 & goesOn=false -> setVisible(false) mid-request -> resolve -> keeps saved values across setVisible(true)!
            pt.setVisible(false);
            pt.setVisible(true);
            await settle();
            threadReads.at(-1)!.resolve({main:undefined,turns:0,stopped:false,most:3,threads:[],decisions:[]});
            await settle();
            const aboutTab = byAll(pt.root).find(e => e.getAttribute("role") === "tab" && e.textContent === "정보") as unknown as HTMLButtonElement;
            click(aboutTab);
            await settle();
            const aboutPane = byClass(pt.root,"thread-about")!;
            const mostSel = byClass(aboutPane,"ui-select")! as HTMLElement & {value: string; popoverTargetElement: StandInElement & {showPopover: () => void}};
            const goesOnInput = byAll(aboutPane).find(e => e.tag === "input") as unknown as HTMLInputElement;
            mostSel.popoverTargetElement.showPopover();
            const opt5 = mostSel.popoverTargetElement.querySelectorAll("button").find(b => b.textContent === "5개") as unknown as HTMLButtonElement;
            click(opt5);
            goesOnInput.checked = false;
            goesOnInput.dispatchEvent(new Event("change"));
            await settle();
            pt.setVisible(false);
            resolveLimit();
            resolveStop();
            await settle();
            expect(mostSel.value).toBe("5");
            expect(goesOnInput.checked).toBe(false);
            pt.setVisible(true);
            await settle();
            expect(mostSel.value).toBe("5");
            expect(goesOnInput.checked).toBe(false);
            threadReads.at(-1)!.resolve({main:undefined,turns:0,stopped:true,most:5,threads:[],decisions:[]});
            await settle();
            expect(mostSel.value).toBe("5");
            expect(goesOnInput.checked).toBe(false);

            // Cold-Eyes Wave B #2: hidden-tab write reverted by another window to identical pre-write threadRead JSON still syncs UI back to server value!
            mostSel.popoverTargetElement.showPopover();
            const opt3 = [...mostSel.popoverTargetElement.querySelectorAll("button")].find(b => b.textContent === "3개") as unknown as HTMLButtonElement;
            click(opt3);
            await settle();
            pt.setVisible(false);
            resolveLimit();
            await settle();
            expect(mostSel.value).toBe("3");
            pt.setVisible(true);
            await settle();
            // Server returns identical JSON as before ({stopped:true, most:5}) so reading.ts skips draw() — microtask must still clear heldMost!
            threadReads.at(-1)!.resolve({main:undefined,turns:0,stopped:true,most:5,threads:[],decisions:[]});
            await settle();
            expect(mostSel.value).toBe("5");

            // Cold-Eyes Wave B #3: dispose() while ensureRead is superseded by readingFor must NOT fire an extra unabortable threadRead!
            const pt2 = createProjectTalk(app as unknown as App,() => document.createElement("div"));
            document.body.append(pt2.root);
            pt2.setVisible(true);
            pt2.show(proj as never,true);
            await settle();
            threadReads.at(-1)!.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
            await settle();
            const mainPane2 = byClass(pt2.root,"thread-main")!;
            const ta2 = mainPane2.querySelector("textarea") as HTMLTextAreaElement;
            ta2.value = "취소 테스트";
            ta2.dispatchEvent(new Event("input"));
            click(byClass(mainPane2,"talk-send") as HTMLButtonElement);
            await settle();
            const ensureIdx = threadReads.length - 1;
            pt2.setVisible(false);
            pt2.setVisible(true);
            await settle();
            // Resolve superseded ensureRead (#ensureIdx) while newer readingFor is still pending, then dispose() to abort readingFor:
            const countBeforeDispose = threadReads.length;
            threadReads[ensureIdx].resolve({main:undefined,turns:0,stopped:false,most:3,threads:[],decisions:[]});
            await Promise.resolve();
            pt2.dispose();
            await settle();
            expect(threadReads.length).toBe(countBeforeDispose);
            expect(unhandled).toHaveLength(0);
            pt.dispose();
        } finally {
            process.off("unhandledRejection",onUnhandled);
        }
    });
});
