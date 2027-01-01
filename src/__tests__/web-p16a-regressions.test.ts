import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,35));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;
const byKey = (root: HTMLElement, key: string) => byAll(root).find(e => e.dataset.key === key) as unknown as HTMLButtonElement | undefined;
const byClass = (root: HTMLElement, cls: string) => byAll(root).find(e => e.className.split(" ").includes(cls)) as unknown as HTMLElement | undefined;
const openDialogs = () => byAll(document.body).filter(e => e.tag === "dialog" && (e as unknown as {open?: boolean}).open === true);
const click = (el: HTMLElement | undefined) => {
    if (!el) throw new Error("missing element to click");
    el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
};

function setupDom(options: {specDialogClose?: boolean} = {}) {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"lastChild",{get() { return el.children[el.children.length - 1] ?? null; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"innerText",{get() { return el.textContent; },configurable:true});
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes: (StandInElement | string)[]) => {
            for (const n of nodes.reverse()) {
                if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
                el.children.unshift(n);
            }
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
            if (sel === "[popover=auto]:popover-open") return ((el as unknown as {popover?: string}).popover === "auto" || el.getAttribute("popover") === "auto") && (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            if (sel === "dialog:modal") return el.tag === "dialog" && (el as unknown as {open?: boolean}).open === true;
            if (sel === "[data-group]") return el.dataset.group !== undefined;
            if (sel === "[hidden]") return el.hidden || el.hasAttribute("hidden");
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === "[data-group]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.dataset.group !== undefined) return cur;
                }
                return null;
            }
            if (sel === ".section-panel") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("section-panel")) return cur;
                }
                return null;
            }
            if (sel === "[hidden]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.hidden || cur.hasAttribute("hidden")) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQs = el.querySelector.bind(el);
        el.querySelector = (sel: string) => {
            const gm = /^\[data-group="([^"]+)"\]$/.exec(sel);
            if (gm) return el.all.find(c => c.dataset.group === gm[1]) ?? null;
            return origQs(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "[popover=auto]:popover-open") {
                return el.all.filter(c => ((c as unknown as {popover?: string}).popover === "auto" || c.getAttribute("popover") === "auto") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            }
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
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
            dlg.close = (v = "") => {
                if (options.specDialogClose && !dlg.open) return;
                dlg.open = false; dlg.returnValue = v; dlg.removeAttribute("open"); dlg.dispatchEvent(new Event("close"));
            };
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
        title:"CCC",
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif",overflow:"visible",overflowX:"visible",overflowY:"visible"}));
    vi.stubGlobal("matchMedia",() => ({matches:true,addEventListener:() => undefined,removeEventListener:() => undefined}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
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
    vi.stubGlobal("location",{origin:"http://localhost:3000",pathname:"/",hash:"",search:""});
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("addEventListener",(...a: Parameters<typeof win.addEventListener>) => win.addEventListener(...a));
    vi.stubGlobal("removeEventListener",(...a: Parameters<typeof win.removeEventListener>) => win.removeEventListener(...a));
    return {body,docEvents,win};
}

function keyEvent(key: string, timeStamp: number) {
    const ev = new Event("keydown",{bubbles:true,cancelable:true});
    Object.defineProperties(ev,{
        key:{value:key},
        timeStamp:{value:timeStamp},
        isComposing:{value:false},
        keyCode:{value:0},
        ctrlKey:{value:false},
        metaKey:{value:false},
        altKey:{value:false},
        repeat:{value:false},
    });
    return ev;
}

describe("Pass 16 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.useRealTimers();
        vi.doUnmock("../../web/terminal/surface");
        vi.doUnmock("../../web/talk/view");
        vi.doUnmock("../../web/threads/view");
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("ui #1 (menu.ts): cleanup resets typeahead buffer on reopen, movingMenu retarget, and dismissFloats", async () => {
        setupDom();
        const {menu,movingMenu} = await import("../../web/ui/molecules/menu.js");
        const {dismissFloats} = await import("../../web/ui/molecules/float.js");
        const {h} = await import("../../web/ui/element.js");

        const opener = h("button",{type:"button"},"열기") as unknown as HTMLButtonElement;
        document.body.append(opener);
        const list = menu(opener,() => [
            {label:"Cat",run:() => undefined},
            {label:"Cow",run:() => undefined},
            {label:"Owl",run:() => undefined},
        ]);
        const pop = list as unknown as {showPopover(): void; hidePopover(): void};

        pop.showPopover();
        list.dispatchEvent(keyEvent("c",1000));
        expect(document.activeElement?.textContent).toBe("Cow");
        pop.hidePopover();
        pop.showPopover();
        list.dispatchEvent(keyEvent("o",1100));
        expect(document.activeElement?.textContent).toBe("Owl");

        list.dispatchEvent(keyEvent("c",1200));
        dismissFloats();
        pop.showPopover();
        list.dispatchEvent(keyEvent("o",1250));
        expect(document.activeElement?.textContent).toBe("Owl");
        pop.hidePopover();

        const moving = movingMenu();
        const rect = {left:0,top:0,width:100,height:30};
        moving.open(rect,[{label:"Alpha",run:() => undefined},{label:"Abba",run:() => undefined},{label:"Beta",run:() => undefined}],() => opener);
        const mList = byAll(document.body).filter(e => e.className.includes("ui-menu")).at(-1)!;
        mList.dispatchEvent(keyEvent("a",2000));
        expect(document.activeElement?.textContent).toBe("Abba");
        moving.open(rect,[{label:"Alpha",run:() => undefined},{label:"Abba",run:() => undefined},{label:"Beta",run:() => undefined}],() => opener);
        mList.dispatchEvent(keyEvent("b",2100));
        expect(document.activeElement?.textContent).toBe("Beta");
        moving.close();
    });

    it("ui #2 (dialog.ts): sync close() or abort inside body resolves immediately without sticking modal open", async () => {
        setupDom({specDialogClose:true});
        const {dialog} = await import("../../web/ui/organisms/dialog.js");
        const opener = document.createElement("button");
        document.body.append(opener);
        opener.focus();

        const draftSpy = vi.fn(() => vi.fn());
        const res = await dialog<string>("즉시 닫힘",close => {
            close("first");
            close("second");
            return [];
        },{draft:draftSpy});
        expect(res).toBe("first");
        expect(byAll(document.body).filter(e => e.tag === "dialog").length).toBe(0);
        expect(draftSpy).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(opener);

        const ac = new AbortController();
        const abortedRes = await dialog<string>("중단",() => {
            ac.abort();
            return [];
        },{signal:ac.signal});
        expect(abortedRes).toBeUndefined();
        expect(byAll(document.body).filter(e => e.tag === "dialog").length).toBe(0);
    });

    it("ui #3 (meter.ts): clamps aria-valuemax and aria-valuenow to valid non-negative finite range", async () => {
        setupDom();
        const {meter} = await import("../../web/ui/atoms/meter.js");

        const low = meter(-5,{max:100,label:"낮음"});
        expect(low.getAttribute("aria-valuemax")).toBe("100");
        expect(low.getAttribute("aria-valuenow")).toBe("0");
        expect((low.children[0] as unknown as StandInElement).style.width).toBe("0%");

        const over = meter(150,{max:100,label:"초과"});
        expect(over.getAttribute("aria-valuemax")).toBe("100");
        expect(over.getAttribute("aria-valuenow")).toBe("100");
        expect((over.children[0] as unknown as StandInElement).style.width).toBe("100%");

        const negMax = meter(10,{max:-10,label:"음수최대"});
        expect(negMax.getAttribute("aria-valuemax")).toBe("0");
        expect(negMax.getAttribute("aria-valuenow")).toBe("0");
        expect((negMax.children[0] as unknown as StandInElement).style.width).toBe("0%");

        const zeroMax = meter(5,{max:0,label:"영"});
        expect(zeroMax.getAttribute("aria-valuemax")).toBe("0");
        expect(zeroMax.getAttribute("aria-valuenow")).toBe("0");

        const nanVal = meter(Number.NaN,{max:50,label:"NaN값"});
        expect(nanVal.getAttribute("aria-valuemax")).toBe("50");
        expect(nanVal.getAttribute("aria-valuenow")).toBe("0");

        const nanMax = meter(10,{max:Number.NaN,label:"NaN최대"});
        expect(nanMax.getAttribute("aria-valuemax")).toBe("0");
        expect(nanMax.getAttribute("aria-valuenow")).toBe("0");
    });

    it("app #1 (setting.ts, settings.ts, server settings.ts): broken config never forwards problem to pageSettingsApply and syncs inert/banner/focus", async () => {
        setupDom();
        const {changeSetting} = await import("../../web/app/setting.js");
        const {mount} = await import("../../web/app/settings.js");
        const {setPage} = await import("../../web/app/page.js");

        const base = {version:1 as const,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20},sessions:{nameFromPrompt:true}};
        const broken = {...base,problem:"설정 파일이 손상되었습니다."};

        // 1) changeSetting must abort with not-readable without calling pageSettingsApply
        const calls: string[] = [];
        const unitApp = {
            change:async <T>(opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<T>}) => ({
                value:await opts.run(async <R>(action: string) => {
                    calls.push(action);
                    if (action === "pageSettings") return broken as unknown as R;
                    throw new Error("unexpected " + action);
                }),
                told:false,
            }),
        };
        await expect(changeSetting(unitApp as unknown as Pick<App,"change">,"names",false)).rejects.toMatchObject({code:"not-readable",kind:"state"});
        expect(calls).toEqual(["pageSettings"]);

        // 2) settings panel save() catch syncs problem banner, controls.inert, focus -> h2, and avoids duplicate trouble notice
        let settingsAnswer: typeof base & {problem?: string} = base;
        let applyCalls = 0;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "pageSettings") return settingsAnswer;
                return {};
            }),
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string) => {
                    if (action === "pageSettings") return settingsAnswer as unknown as R;
                    if (action === "pageSettingsApply") { applyCalls++; return settingsAnswer as unknown as R; }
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
            store:{view:() => ({page:"settings"}),on:() => () => undefined,loadOptions:vi.fn(async () => undefined)} as never,
            connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible(true);
        for (let i = 0; i < 6 && !byAll(root).some(e => e.tag === "input" && ((e as unknown as {type?: string}).type === "checkbox" || e.getAttribute("type") === "checkbox")); i++) await settle();
        expect(app.failed).not.toHaveBeenCalled();

        const toggleBox = byAll(root).find(e => e.tag === "input" && ((e as unknown as {type?: string}).type === "checkbox" || e.getAttribute("type") === "checkbox")) as unknown as HTMLInputElement;
        expect(toggleBox).toBeTruthy();
        toggleBox.focus();
        settingsAnswer = broken;
        toggleBox.checked = false;
        toggleBox.dispatchEvent(new Event("change",{bubbles:true}));
        await settle();

        expect(applyCalls).toBe(0);
        const sectionControls = byAll(root).filter(e => e.className === "controls")[1] as unknown as {inert?: boolean};
        expect(sectionControls.inert).toBe(true);
        expect(root.textContent).toContain("설정 파일이 손상되었습니다.");
        expect((document.activeElement as unknown as StandInElement).tag).toBe("h2");
        expect(byAll(root).filter(e => e.className.includes("ui-notice")).length).toBe(0);
        panel.dispose();

        // 3) Server TOCTOU check: applySettings rejects invalid config.json with ServerError("not-readable", {kind:"state"})
        const tmpHome = mkdtempSync(join(tmpdir(),"ccc-p16a-settings-"));
        const prevHome = process.env.HOME, prevProfile = process.env.USERPROFILE, prevTestHome = process.env.CCC_TEST_HOME;
        try {
            mkdirSync(join(tmpHome,".ccc"),{recursive:true});
            writeFileSync(join(tmpHome,".ccc","config.json"),JSON.stringify({defaultTool:"not-a-tool"}),"utf8");
            process.env.HOME = tmpHome;
            process.env.USERPROFILE = tmpHome;
            process.env.CCC_TEST_HOME = tmpHome;
            const serverSettings = await import("../../src/home/presentation/settings.js");
            expect(() => serverSettings.applySettings(base,base)).toThrowError(expect.objectContaining({code:"not-readable",kind:"state"}));
        } finally {
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
            if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
            if (prevTestHome === undefined) delete process.env.CCC_TEST_HOME; else process.env.CCC_TEST_HOME = prevTestHome;
            rmSync(tmpHome,{recursive:true,force:true});
        }
    });

    it("sessions #2 (view.ts + work.ts): hidden/project-view work stops firing delegateResult RPCs and aborts in-flight requests", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {workShown} = await import("../../web/app/tree.js");
        const {createWork} = await import("../../web/sessions/work.js");

        const s1 = {id:"s1",project:"p1",title:"부모",source:"ccc",state:"running",createdAt:100,refs:{runtime:"claude",environment:"local"}};
        const j1 = {id:"j1",project:"p1",title:"하위",source:"ccc",state:"exited",origin:"agent",mode:"pipe",parent:"s1",createdAt:101,refs:{runtime:"claude",environment:"local"}};
        let onDelegate: ((events: {session?: string}[], gap: boolean) => void) | undefined;
        const signals: AbortSignal[] = [];
        const resolvers: ((v: {result: string}) => void)[] = [];
        const app = {
            request:vi.fn((action: string, _p?: object, signal?: AbortSignal) => {
                if (action === "delegateResult") {
                    if (signal) signals.push(signal);
                    return new Promise<{result: string}>(resolve => { resolvers.push(resolve); });
                }
                return Promise.resolve({});
            }),
            onEvents:vi.fn((_ev: string[], fn: (events: {session?: string}[], gap: boolean) => void) => { onDelegate = fn; return () => undefined; }),
            change:vi.fn(),
            failed:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{sessions:() => [s1,j1],loadSessions:vi.fn()} as never} as never);
        workShown.set("s1",true);

        const work = createWork(app as unknown as App);
        document.body.append(work.root);
        work.show(s1 as never);
        expect(app.request).toHaveBeenCalledTimes(1);
        expect(signals[0]?.aborted).toBe(false);

        // setVisible(false) aborts in-flight delegateResult and ignores delegate.changed
        work.setVisible(false);
        expect(signals[0]?.aborted).toBe(true);
        resolvers[0]({result:"늦은 결과"});
        await settle();
        onDelegate?.([{session:"j1"}],false);
        expect(app.request).toHaveBeenCalledTimes(1);

        // setVisible(true) re-fetches and renders
        work.setVisible(true);
        expect(app.request).toHaveBeenCalledTimes(2);
        resolvers[1]({result:"새 결과"});
        await settle();
        expect(work.root.textContent).toContain("새 결과");

        // Switching to project overview clears work.show() -> delegate.changed fires 0 RPCs
        work.show(undefined);
        expect(work.root.hidden).toBe(true);
        onDelegate?.([{session:"j1"}],false);
        expect(app.request).toHaveBeenCalledTimes(2);

        // Re-showing s1 + delegate.changed + dispose() aborts in-flight request cleanly
        work.show(s1 as never);
        expect(app.request).toHaveBeenCalledTimes(3);
        work.dispose();
        expect(signals[2]?.aborted).toBe(true);
        resolvers[2]({result:"사후 결과"});
        await settle();

        // Also verify sessions/view.ts clears work when switching from session -> project overview and when scope changes while hidden
        vi.doMock("../../web/terminal/surface",() => ({
            createSurface:() => ({nodes:[],show:vi.fn(),setVisible:vi.fn(),dispose:vi.fn()}),
        }));
        vi.doMock("../../web/talk/view",() => ({
            createTalk:() => ({root:document.createElement("div"),own:document.createElement("div"),show:vi.fn(),setVisible:vi.fn(),dirty:() => false,listens:() => false,known:() => false,dispose:vi.fn()}),
        }));
        vi.doMock("../../web/threads/view",() => ({
            createProjectTalk:() => ({root:document.createElement("div"),show:vi.fn(),setVisible:vi.fn(),dirty:() => false,dispose:vi.fn()}),
        }));
        const delegateCalls: string[] = [];
        let viewOnDelegate: ((events: {session?: string}[], gap: boolean) => void) | undefined;
        const proj = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const viewApp = {
            request:vi.fn((action: string, params?: {session?: string}) => {
                if (action === "delegateResult") { delegateCalls.push(params?.session ?? ""); return new Promise(() => undefined); }
                return Promise.resolve({});
            }),
            onEvents:vi.fn((evs: string[], fn: (events: {session?: string}[], gap: boolean) => void) => {
                if (evs.includes("delegate.changed")) viewOnDelegate = fn;
                return () => undefined;
            }),
            change:vi.fn(),
            failed:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(),
        };
        setPage({
            app:viewApp as unknown as App,
            store:{
                projects:() => [proj],
                project:() => proj,
                sessions:() => [s1,j1],
                session:(_p: string, id: string) => id === "s1" ? s1 : id === "j1" ? j1 : undefined,
                listed:() => "read",
                visits:() => 1,
                on:() => () => undefined,
            } as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);
        const {mount:mountView} = await import("../../web/sessions/view.js");
        const vRoot = document.createElement("div");
        document.body.append(vRoot);
        const vPanel = mountView(vRoot,viewApp as unknown as App,{project:"p1",session:"s1"});
        // Before setVisible(true), work must not fire delegateResult!
        expect(delegateCalls.length).toBe(0);
        vPanel.setVisible(true);
        expect(delegateCalls).toEqual(["j1"]);
        // Switch to project overview (!scope.session) -> delegate.changed must fire 0 new RPCs!
        vPanel.setScope?.({project:"p1"});
        viewOnDelegate?.([{session:"j1"}],false);
        expect(delegateCalls).toEqual(["j1"]);
        // Switch back to s1 -> hide -> switch to project overview while hidden -> setVisible(true) -> 0 stale s1 RPCs!
        vPanel.setScope?.({project:"p1",session:"s1"});
        vPanel.setVisible(false);
        vPanel.setScope?.({project:"p1"});
        const beforeShow = delegateCalls.length;
        vPanel.setVisible(true);
        expect(delegateCalls.length).toBe(beforeShow);
        vPanel.dispose();
    });

    it("graph #1 (graph/panel.ts): setVisible(false) and dispose() close open project select popover silently", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/graph/panel.js");

        const app = {
            request:vi.fn(async () => ({sessions:[],checkouts:[],edges:[],unread:[],projects:[{id:"p1",name:"가게"}]})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [{id:"p1",name:"가게"}],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible(true);
        await settle();

        const picker = byAll(root).find(e => e.className.includes("ui-select")) as unknown as HTMLButtonElement;
        const pop = picker.popoverTargetElement as unknown as StandInElement & {showPopover(): void; hidePopover(): void; _popoverOpen?: boolean};
        const hideSpy = vi.spyOn(pop,"hidePopover");

        pop.showPopover();
        expect(picker.getAttribute("aria-expanded")).toBe("true");
        panel.setVisible(false);
        expect(hideSpy).toHaveBeenCalledTimes(1);
        expect(picker.getAttribute("aria-expanded")).toBe("false");

        panel.setVisible(true);
        pop.showPopover();
        expect(picker.getAttribute("aria-expanded")).toBe("true");
        panel.dispose();
        expect(hideSpy).toHaveBeenCalledTimes(2);
        expect(picker.getAttribute("aria-expanded")).toBe("false");
    });

    it("accounts #1 & #2 (accounts/panel.ts): create/connect invoke accountPreview once (and skip after leave), and add() retry skips already-created profile", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/accounts/panel.js");

        let previewCount = 0;
        let holdPreview: ((v: {stamp: string; effects: []}) => void) | undefined;
        let applyProfileCount = 0;
        let failListAfterCreate = false;
        let failSessionStartOnce = true;
        const listData = {
            accounts:[{id:"a1",runtime:"claude",alias:"기본",email:"a@b.c",places:["default"]}],
            profiles:[{name:"default",accounts:["a1"]}],
            logins:[
                {runtime:"claude",source:"default",email:"a@b.c",stable:true,connected:true},
                {runtime:"codex",source:"default",email:"c@b.c",stable:true,connected:false},
            ],
            real:[{key:"r1",runtime:"claude",email:"a@b.c",account:"a1",places:["default"]}],
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "accountList") {
                    if (failListAfterCreate) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return listData;
                }
                if (action === "pageSettings") return {version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}};
                if (action === "accountPreview") {
                    previewCount++;
                    if (holdPreview) return await new Promise(r => { const f = holdPreview!; holdPreview = undefined; f(r as never); });
                    return {stamp:"st1",effects:[]};
                }
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
                if (action === "environmentList") return {effective:{environment:"docker"},standard:{environment:"docker"},environments:[{id:"docker",title:"Docker"}],profiles:["default"]};
                if (action === "environmentState") return {container:{state:"running",id:"ct1"}};
                if (action === "environmentReady") return {ready:true};
                return {};
            }),
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string) => {
                    if (action === "accountApply") {
                        applyProfileCount++;
                        failListAfterCreate = true;
                        return {} as R;
                    }
                    if (action === "sessionStart") {
                        if (failSessionStartOnce) {
                            failSessionStartOnce = false;
                            throw new RequestError("offline","세션 시작 실패",undefined,{kind:"outside"});
                        }
                        return {id:"s-login"} as R;
                    }
                    return {} as R;
                }),
                told:false,
            })),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app:app as unknown as App,terminal:{client:"test-client"} as never,store:{projects:() => [],on:() => () => undefined,loadSessions:vi.fn(async () => undefined)} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible(true);
        await settle();

        // #1a: create() step 1 -> step 2 calls accountPreview exactly ONCE
        const createBtn = byAll(root).find(e => e.tag === "button" && e.textContent.includes("프로필 만들기")) as unknown as HTMLButtonElement;
        click(createBtn);
        await settle();
        const dlg1 = openDialogs()[0]!;
        const nameInput = byAll(dlg1 as unknown as HTMLElement).find(e => e.tag === "input") as unknown as HTMLInputElement;
        nameInput.value = "work";
        nameInput.dispatchEvent(new Event("input",{bubbles:true}));
        byAll(dlg1 as unknown as HTMLElement).find(e => e.tag === "form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(previewCount).toBe(1);
        const dlg2 = openDialogs()[0];
        expect(dlg2?.textContent).toContain("work 프로필 만들기");
        (dlg2 as unknown as HTMLDialogElement).close();
        await settle();

        // #1b: connect() step 1 -> step 2 calls accountPreview exactly ONCE
        previewCount = 0;
        const connectBtn = byKey(root,"connect:default")!;
        expect(connectBtn).toBeTruthy();
        click(connectBtn);
        await settle();
        const connDlg = openDialogs()[0]!;
        const aliasInput = byAll(connDlg as unknown as HTMLElement).find(e => e.tag === "input") as unknown as HTMLInputElement;
        aliasInput.value = "회사";
        aliasInput.dispatchEvent(new Event("input",{bubbles:true}));
        byAll(connDlg as unknown as HTMLElement).find(e => e.tag === "form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(previewCount).toBe(1);
        const connReview = openDialogs()[0];
        expect(connReview?.textContent).toContain("회사 계정을 default에 연결");
        (connReview as unknown as HTMLDialogElement).close();
        await settle();

        // #1c: leave panel while step 1 accountPreview is in flight -> 0 extra previews, 0 step-2 dialog
        previewCount = 0;
        let releasePreview!: (v: {stamp: string; effects: []}) => void;
        holdPreview = r => { releasePreview = r as unknown as typeof releasePreview; };
        click(createBtn);
        await settle();
        const dlgA = openDialogs()[0]!;
        const inpA = byAll(dlgA as unknown as HTMLElement).find(e => e.tag === "input") as unknown as HTMLInputElement;
        inpA.value = "work2";
        inpA.dispatchEvent(new Event("input",{bubbles:true}));
        byAll(dlgA as unknown as HTMLElement).find(e => e.tag === "form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(previewCount).toBe(1);
        panel.setVisible(false);
        releasePreview({stamp:"st2",effects:[]});
        await settle();
        expect(previewCount).toBe(1);
        expect(openDialogs().length).toBe(0);

        // #2: add() creates claude-2, trailing accountList refresh fails (stale), sessionStart fails -> retry skips accountApply & succeeds!
        panel.setVisible(true);
        failListAfterCreate = false;
        await settle();
        const addBtn = byAll(root).find(e => e.tag === "button" && e.textContent.includes("계정 추가")) as unknown as HTMLButtonElement;
        click(addBtn);
        await settle();
        const addDlg = openDialogs()[0]!;
        const addForm = byAll(addDlg as unknown as HTMLElement).find(e => e.tag === "form")!;
        addForm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(applyProfileCount).toBe(1);
        addForm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(applyProfileCount).toBe(1);
        expect(app.select).toHaveBeenCalledWith({project:"p1",session:"s-login"});
        panel.dispose();
    });

    it("system #1 & #2 (system/panel.ts): poll aborts stalled systemState within deadline and preserves requestId across unconfirmed retries", async () => {
        vi.useFakeTimers();
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/system/panel.js");

        const restartIds: string[] = [];
        let restartMode: "unconfirmed" | "ok" | "held" = "unconfirmed";
        let stateId = "srv-1";
        let stallState = false;
        let stateCount = 0;

        const makeState = (id: string) => ({
            id,release:"1.0.0",update:false,sessions:[],ended:0,uptimeMs:1000,login:{supported:false,enabled:false},
            owner:{state:"running",release:"1.0.0",pid:1234},
        });
        const app = {
            request:vi.fn((action: string, _p?: object, signal?: AbortSignal) => {
                if (action === "systemState") {
                    stateCount++;
                    if (stallState) {
                        return new Promise((_res,rej) => {
                            signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted")),{once:true});
                        });
                    }
                    return Promise.resolve(makeState(stateId));
                }
                return Promise.resolve({});
            }),
            change:vi.fn(async (opts: {run: (send: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>(action: string, params?: object) => {
                    const p = params as Record<string,unknown> | undefined;
                    if (action === "systemRestart") {
                        restartIds.push(String(p?.requestId ?? ""));
                        if (restartMode === "unconfirmed") throw new RequestError("unconfirmed","lost",undefined,{kind:"unsure"});
                        if (restartMode === "held") throw new RequestError("held","busy",undefined,{kind:"state"});
                        return {} as R;
                    }
                    return {} as R;
                }),
                told:false,
            })),
            confirm:vi.fn(async () => true),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(50);

        const restartBtn = () => byAll(root).find(e => e.tag === "button" && e.textContent.trim() === "다시 시작") as unknown as HTMLButtonElement;

        // 1) Stalled systemState + unconfirmed restart: finishes at 40s deadline (never hangs!)
        stallState = true;
        restartMode = "unconfirmed";
        click(restartBtn());
        await vi.advanceTimersByTimeAsync(45_000);
        expect(root.textContent).toContain("서버가 다시 연결되지 않습니다");
        expect(stateCount).toBeGreaterThanOrEqual(4);
        expect(restartIds.length).toBe(1);

        // 2) Retry after unconfirmed -> MUST send the exact same requestId!
        stallState = false;
        restartMode = "ok";
        click(restartBtn());
        await vi.advanceTimersByTimeAsync(45_000);
        expect(restartIds.length).toBe(2);
        expect(restartIds[1]).toBe(restartIds[0]);

        // 3) Retry after HTTP 200 OK (same server id timed out) -> MUST send a NEW requestId!
        restartMode = "held";
        click(restartBtn());
        await vi.advanceTimersByTimeAsync(50);
        expect(restartIds.length).toBe(3);
        expect(restartIds[2]).not.toBe(restartIds[1]);

        // 4) Retry after decided state failure (held) -> MUST send a NEW requestId! And 1st poll stalls 5s then 2nd returns srv-2 -> recovers in ~5.5s!
        restartMode = "ok";
        let pollAttempt = 0;
        app.request.mockImplementation((action: string, _p?: object, signal?: AbortSignal) => {
            if (action === "systemState") {
                pollAttempt++;
                if (pollAttempt === 1) {
                    return new Promise((_res,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted")),{once:true}); });
                }
                stateId = "srv-2";
                return Promise.resolve(makeState("srv-2"));
            }
            return Promise.resolve({});
        });
        click(restartBtn());
        await vi.advanceTimersByTimeAsync(6000);
        expect(restartIds.length).toBe(4);
        expect(restartIds[3]).not.toBe(restartIds[2]);
        expect(root.textContent).toContain("서버를 다시 시작했습니다");
        panel.dispose();
    });

    it("environments #1 & #2 (environments/panel.ts): inFront tracks visibility properly and open select defers hiding container", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/environments/panel.js");

        let projects = [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1/a",state:"ready"},{id:"c2",path:"/p1/b",state:"ready"}],archived:false}];
        const projHandlers: ((events: {type: string; project?: string}[], gap: boolean) => void)[] = [];
        const shownChecks: boolean[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects};
                if (action === "environmentList") return {effective:{environment:"docker",profile:"default"},standard:{environment:"docker",profile:"default"},environments:[{id:"docker",title:"Docker"},{id:"local",title:"로컬"}],profiles:["default"]};
                if (action === "environmentState") return {container:{state:"stopped",id:"ct1"},newSocket:false,socketAlways:false,folders:[],operation:null,mise:null};
                if (action === "environmentLeft") return {containers:[]};
                return {};
            }),
            change:vi.fn(async (opts: {shown?: () => boolean; run: (s: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => {
                if (opts.shown) shownChecks.push(opts.shown());
                return {value:await opts.run(async <R>() => ({} as R)),told:false};
            }),
            onEvents:vi.fn((evs: string[], fn: (events: {type: string; project?: string}[], gap: boolean) => void) => {
                if (evs.some(e => e.startsWith("project"))) projHandlers.push(fn);
                return () => undefined;
            }),
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        };
        setPage({
            app:app as unknown as App,
            store:{projects:() => projects,project:(id: string) => projects.find(p => p.id === id),on:() => () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1"});
        panel.setVisible(true);
        await settle();

        // #2: open pickCheckout while 2 checkouts exist -> drop to 1 checkout -> folderField stays visible while open
        const pickCheckout = byKey(root,"checkout")!;
        const folderField = pickCheckout.parentElement as unknown as StandInElement;
        expect(folderField.hidden).toBe(false);
        const pop = pickCheckout.popoverTargetElement as unknown as StandInElement & {showPopover(): void; hidePopover(): void};
        pop.showPopover();
        expect(pickCheckout.getAttribute("aria-expanded")).toBe("true");

        projects = [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1/a",state:"ready"}],archived:false}];
        for (const fn of projHandlers) fn([{type:"project.changed",project:"p1"}],false);
        await new Promise(r => setTimeout(r,360));
        expect(folderField.hidden).toBe(false);

        // Close pickCheckout -> flushDue hides folderField and rests focus cleanly (never BODY)
        pickCheckout.focus();
        pop.hidePopover();
        await settle();
        expect(folderField.hidden).toBe(true);
        expect((document.activeElement as unknown as StandInElement).tag).not.toBe("body");

        // #1: leave panel while tab visible -> then hide browser tab -> shown() must stay false!
        panel.setVisible(false);
        (document as unknown as {hidden: boolean}).hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        const prepareBtn = byKey(root,"prepare")!;
        click(prepareBtn);
        await settle();
        expect(shownChecks.at(-1)).toBe(false);

        // Stay on panel -> hide browser tab -> shown() stays true; then return to tab while hidden -> false
        (document as unknown as {hidden: boolean}).hidden = false;
        panel.setVisible(true);
        (document as unknown as {hidden: boolean}).hidden = true;
        panel.setVisible(false);
        click(prepareBtn);
        await settle();
        expect(shownChecks.at(-1)).toBe(true);

        (document as unknown as {hidden: boolean}).hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        click(prepareBtn);
        await settle();
        expect(shownChecks.at(-1)).toBe(false);
        panel.dispose();
    });

    it("repositories #1 (repositories/panel.ts): leaving panel before repositoryInspect finishes preserves outcome.next ('변경 열기') in background toast", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/repositories/panel.js");

        let resolveInspect!: (v: unknown) => void;
        let lastDone: unknown;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "repositoryList") {
                    return {
                        repositories:[{id:"r1",kind:"managed",name:"repo"}],
                        folders:[
                            {checkout:"c1",repository:"r1",path:"/repo",state:"ready",branch:"main",sessions:0},
                            {checkout:"c2",repository:"r1",copy:"cp2",path:"/repo-wt",state:"ready",branch:"feat",sessions:0},
                        ],
                        others:[],
                    };
                }
                if (action === "repositoryProviders") return {providers:[]};
                return {};
            }),
            change:vi.fn(async (opts: {done: (v: unknown) => unknown; run: (s: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => {
                const value = await opts.run(async <R>(action: string) => {
                    if (action === "repositoryInspect") return await new Promise<unknown>(r => { resolveInspect = r; }) as R;
                    return {} as R;
                });
                lastDone = opts.done(value);
                return {value,told:true};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            confirm:vi.fn(async () => true),
        };
        setPage({
            app:app as unknown as App,
            store:{projects:() => [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/repo",state:"ready"},{id:"c2",path:"/repo-wt",state:"ready"}]}],on:() => () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1"});
        panel.setVisible(true);
        await settle();

        const cleanBtn = byAll(root).find(e => e.tag === "button" && e.textContent.trim() === "정리") as unknown as HTMLButtonElement;
        expect(cleanBtn).toBeTruthy();
        click(cleanBtn);
        await settle();

        // Leave panel before repositoryInspect resolves
        panel.setVisible(false);
        resolveInspect({
            path:"/repo-wt",branch:"feat",missing:false,unpushed:0,submoduleWork:[],users:[],unreadable:[],nested:[],
            files:["a.ts"],commits:[],ignored:[],ignoredCount:0,tags:[],contents:"",unlocated:[],
            objections:[{code:"dirty"}],
        });
        await settle();

        const notice = lastDone as {next?: {label: string; run(): void}};
        expect(notice?.next?.label).toBe("변경 열기");
        notice.next!.run();
        expect(app.open).toHaveBeenCalledWith("git",{project:"p1",checkout:"c2"});
        panel.dispose();
    });
});
