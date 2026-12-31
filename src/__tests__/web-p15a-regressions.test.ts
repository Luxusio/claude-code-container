import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,25));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;
const byKey = (root: HTMLElement, key: string) => byAll(root).find(e => e.dataset.key === key) as unknown as HTMLButtonElement | undefined;
const byAction = (root: HTMLElement, action: string) => byAll(root).find(e => e.dataset.action === action) as unknown as HTMLButtonElement | undefined;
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
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"lastChild",{get() { return el.children[el.children.length - 1] ?? null; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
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
            if (sel === "[popover=auto]:popover-open") return ((el as unknown as {popover?: string}).popover === "auto" || el.getAttribute("popover") === "auto") && (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            return origMatches(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "[popover=auto]:popover-open") {
                return el.all.filter(c => ((c as unknown as {popover?: string}).popover === "auto" || c.getAttribute("popover") === "auto") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            }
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
        title:"CCC",
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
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

describe("Pass 15 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.doUnmock("../../web/terminal/surface"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("ui #1 (dialog.ts): programmatic dialog close silently hides [popover=auto] menus, resets aria-expanded, fires onclose, and leaves [popover=manual] untouched", async () => {
        setupDom();
        const {dialog} = await import("../../web/ui/organisms/dialog.js");
        const {select} = await import("../../web/ui/molecules/select.js");
        const {h} = await import("../../web/ui/element.js");

        let oncloseCalls = 0;
        let picker!: ReturnType<typeof select>;
        const manualToastHost = h("div",{class:"ui-toasts",attrs:{popover:"manual"}});
        (manualToastHost as unknown as {showPopover: () => void}).showPopover();

        const ac = new AbortController();
        const done = dialog("테스트",() => {
            picker = select([{value:"a",label:"하나"},{value:"b",label:"둘"}],{label:"항목",onclose:() => { oncloseCalls++; }});
            return [picker,manualToastHost];
        },{signal:ac.signal});

        const pop = picker.popoverTargetElement as unknown as StandInElement & {showPopover: () => void; hidePopover: () => void; _popoverOpen?: boolean};
        // Simulate real browser open (menu.ts:63 appends list as sibling of picker inside <dialog> on click/pointerdown):
        picker.after(pop as unknown as HTMLElement);
        const hideSpy = vi.spyOn(pop,"hidePopover");
        const manualHideSpy = vi.spyOn(manualToastHost as unknown as {hidePopover: () => void},"hidePopover");
        pop.showPopover();
        expect(picker.getAttribute("aria-expanded")).toBe("true");
        expect(pop._popoverOpen).toBe(true);

        ac.abort();
        await done;

        expect(hideSpy).toHaveBeenCalledTimes(1);
        expect(pop._popoverOpen).toBe(false);
        expect(picker.getAttribute("aria-expanded")).toBe("false");
        expect(oncloseCalls).toBe(1);
        expect(manualHideSpy).not.toHaveBeenCalled();
    });

    it("ui #2 & #3 (tabs.css, layout.css, motion.css, button.ts): clean .ui-table CSS, checked toggle translate:13px, and button pre-await keyed redraw", async () => {
        setupDom();
        const tabsCss = readFileSync(resolve(process.cwd(),"web/ui/molecules/tabs.css"),"utf8");
        const layoutCss = readFileSync(resolve(process.cwd(),"web/ui/molecules/layout.css"),"utf8");
        const motionCss = readFileSync(resolve(process.cwd(),"web/ui/motion.css"),"utf8");
        expect(tabsCss).not.toContain(".ui-table");
        expect(layoutCss).toContain(".ui-table:focus-visible{outline:2px solid var(--focus)}");
        expect(motionCss).toContain(":checked:after{translate:13px}");
        expect(motionCss).not.toContain(":checked:after{translate:9px}");

        const {button} = await import("../../web/ui/atoms/button.js");
        let resolveRun!: () => void;
        let replacement!: HTMLButtonElement;
        const first = button("실행",() => {
            replacement = button("실행",() => undefined,{data:{key:"k-async"}});
            return new Promise<void>(r => { resolveRun = r; });
        },{data:{key:"k-async"}});
        click(first);
        expect(first.getAttribute("aria-busy")).toBe("true");
        expect(replacement.getAttribute("aria-busy")).toBe("true");
        resolveRun();
        await settle();
        expect(first.getAttribute("aria-busy")).toBeNull();
        expect(replacement.getAttribute("aria-busy")).toBeNull();

        let syncReplacement!: HTMLButtonElement;
        const syncBtn = button("동기",() => {
            syncReplacement = button("동기",() => undefined,{busy:true,data:{key:"k-sync"}});
        },{data:{key:"k-sync"}});
        click(syncBtn);
        expect(syncReplacement.getAttribute("aria-busy")).toBe("true");

        let throws = true, runsCount = 0;
        const throwBtn = button("오류",() => {
            runsCount++;
            if (throws) throw new Error("boom");
        },{data:{key:"k-throw"}});
        expect(() => click(throwBtn)).toThrow("boom");
        throws = false;
        click(throwBtn);
        expect(runsCount).toBe(2);
    });

    it("app #1 (main.ts) & graph #1 (contrast.css / draw.css): externalTurn bumped on resetExternal/replaced and graph forced-colors lives strictly in contrast.css", () => {
        const mainTs = readFileSync(resolve(process.cwd(),"web/app/main.ts"),"utf8");
        expect(mainTs).toContain("else { externalTurn++; externalOf = undefined; }");
        expect(mainTs).toContain("if (replaced) { externalTurn++; externalOf = undefined; }");

        const contrastCss = readFileSync(resolve(process.cwd(),"web/ui/contrast.css"),"utf8");
        const drawCss = readFileSync(resolve(process.cwd(),"web/graph/draw.css"),"utf8");
        expect(contrastCss).toContain(":root:root:root .graph-canvas .node rect{forced-color-adjust:none;fill:Canvas;stroke:CanvasText}");
        expect(contrastCss).toContain(":root:root:root .graph-canvas :where(.picked) .node:where(:not(.near)) rect,:root:root:root .graph-canvas .node:where(.faint) rect{stroke:GrayText}");
        expect(contrastCss).toContain(":root:root:root .graph-canvas .node.own rect{stroke:CanvasText;stroke-width:2}");
        expect(contrastCss).toContain(":root:root:root .graph-canvas .node:is(:focus-visible,.selected) rect{forced-color-adjust:none;fill:Canvas;stroke:Highlight;stroke-width:2}");
        expect(contrastCss).toContain(":root:root:root .graph-canvas .state:is(.good,.wait,.new,.bad){fill:Highlight;stroke:Highlight}");
        expect(drawCss).not.toMatch(/\b(Canvas|CanvasText|ButtonText|GrayText|Highlight|HighlightText|Mark|MarkText)\b/);
    });

    it("app #2 (drafts.ts): ended draft store forget() and handOver() follow continued() chain across live and un-renamed rows", async () => {
        setupDom();
        const {continued,createTexts} = await import("../../web/app/drafts.js");

        // Case 1: live second store receives continued("old1","new1") -> ended first.forget("old1", same) clears second's "new1"!
        const movedEvents: [string,string][] = [];
        const first = createTexts("p15-a");
        first.set("old1","hello");
        first.end();
        const second = createTexts("p15-a",(from,to) => { movedEvents.push([from,to]); });
        continued("old1","new1");
        expect(second.known("new1")).toBe("hello");
        first.forget("old1",t => t === "hello");
        expect(second.known("new1")).toBeUndefined();
        expect(movedEvents.some(([,to]) => to === "new1")).toBe(true);
        second.end();

        // Case 2: if second already edited "new1b", forget with same predicate keeps edited draft!
        const firstB = createTexts("p15-b");
        firstB.set("old1b","hello");
        firstB.end();
        const secondB = createTexts("p15-b");
        continued("old1b","new1b");
        secondB.set("new1b","hello + edit");
        firstB.forget("old1b",t => t === "hello");
        expect(secondB.known("new1b")).toBe("hello + edit");
        secondB.end();

        // Case 3: NO live store when continued("old2","new2") runs -> ended first.forget("old2") prevents resurrection!
        const firstC = createTexts("p15-c");
        firstC.set("old2","sent");
        firstC.end();
        continued("old2","new2");
        firstC.forget("old2",t => t === "sent");
        const thirdC = createTexts("p15-c");
        expect(thirdC.known("new2")).toBeUndefined();
        thirdC.end();

        // Case 4a: ended empty store writes late after continued("old3","new3") -> delivers live to secondD watching "new3"!
        const firstD = createTexts("p15-d");
        firstD.end();
        const movedD: [string,string][] = [];
        const secondD = createTexts("p15-d",(from,to) => { movedD.push([from,to]); });
        secondD.known("new3");
        continued("old3","new3");
        firstD.set("old3","late");
        expect(secondD.known("new3")).toBe("late");
        expect(movedD.some(([,to]) => to === "new3")).toBe(true);
        secondD.end();

        // Case 4b: ended store with un-taken handed row updated after continued("old4","new4") replaces in place without doubling!
        const firstE = createTexts("p15-e");
        firstE.set("old4","v1");
        firstE.end();
        continued("old4","new4");
        firstE.set("old4","v2");
        const thirdE = createTexts("p15-e");
        expect(thirdE.known("new4")).toBe("v2");
        thirdE.end();

        // Case 5 (Cold-Eyes #1): ended store owning BOTH "a" and "b" across continued("a","b") — clearing or updating "a" MUST preserve "b"!
        const dual1 = createTexts("p15-f");
        dual1.set("a5","old-msg");
        dual1.set("b5","new-draft");
        dual1.end();
        continued("a5","b5");
        dual1.set("a5","");
        const readerF = createTexts("p15-f");
        expect(readerF.known("b5")).toBe("new-draft");
        readerF.end();

        const dual2 = createTexts("p15-g");
        dual2.set("a6","old-v1");
        dual2.set("b6","keep-b");
        dual2.end();
        continued("a6","b6");
        dual2.set("a6","old-v2");
        const readerG = createTexts("p15-g");
        expect(readerG.known("b6")).toContain("keep-b");
        expect(readerG.known("b6")).toContain("old-v2");
        readerG.end();

        // Case 6 (Cold-Eyes #2): ended store owning BOTH "a" and "b" across continued("a","b") — forget("a", same) drops ONLY "a", preserving "b"!
        const dual3 = createTexts("p15-h");
        dual3.set("a7","sent-a");
        dual3.set("b7","keep-b-draft");
        dual3.end();
        continued("a7","b7");
        dual3.forget("a7",t => t === "sent-a");
        const readerH = createTexts("p15-h");
        expect(readerH.known("b7")).toBe("keep-b-draft");
        readerH.end();

        // Case 7 (Cold-Eyes #3): multi-hop chain x -> y -> z across ended store forget() and set()!
        const hop1 = createTexts("p15-hop");
        hop1.set("x1","hop-old");
        hop1.end();
        continued("x1","y1");
        continued("y1","z1");
        hop1.set("x1","hop-new");
        const hopReader = createTexts("p15-hop");
        expect(hopReader.known("z1")).toBe("hop-new");
        hopReader.end();

        const hop2 = createTexts("p15-hop2");
        hop2.set("x2","hop-gone");
        hop2.end();
        continued("x2","y2");
        continued("y2","z2");
        hop2.forget("x2",t => t === "hop-gone");
        const hopReader2 = createTexts("p15-hop2");
        expect(hopReader2.known("z2")).toBeUndefined();
        hopReader2.end();

        // Case 8 (Cold-Eyes Round-2 #1): redirect away from prev.at (a -> b, set("a","v2"), then continued("a","c"), set("a","v3")) moves ONLY ownerA to c while leaving b's own draft intact and allowing later clear!
        const redir = createTexts("p15-redir");
        redir.set("ra","v1");
        redir.set("rb","b-keep");
        redir.end();
        continued("ra","rb");
        redir.set("ra","v2");
        continued("ra","rc");
        redir.set("ra","v3");
        const readB = createTexts("p15-redir");
        expect(readB.known("rb")).toBe("b-keep");
        expect(readB.known("rc")).toBe("v3");
        readB.end();

        const redirClear = createTexts("p15-redir2");
        redirClear.set("ra2","v1");
        redirClear.end();
        continued("ra2","rb2");
        redirClear.set("ra2","v2");
        continued("ra2","rc2");
        redirClear.set("ra2","v3");
        redirClear.set("ra2","");
        const readC2 = createTexts("p15-redir2");
        expect(readC2.known("rb2")).toBeUndefined();
        expect(readC2.known("rc2")).toBeUndefined();
        readC2.end();

        // Case 9 (Cold-Eyes Round-3 #1): redirect away from prev.at followed by same-text set()/save() still relocates ownerA to rc without stranding it at rb!
        const redirSame = createTexts("p15-redir-same");
        redirSame.set("rs-a","v1");
        redirSame.set("rs-b","b-keep");
        redirSame.end();
        continued("rs-a","rs-b");
        redirSame.set("rs-a","v2");
        continued("rs-a","rs-c");
        redirSame.set("rs-a","v2");
        const readSame = createTexts("p15-redir-same");
        expect(readSame.known("rs-c")).toBe("v2");
        expect(readSame.known("rs-b")).toBe("b-keep");
        readSame.end();

        // Case 10 (Cold-Eyes Round-4 #1): when a live store already took "rb", redirecting "ra" -> "rc" + same-text set() must NOT clobber prev.at, so forget("ra", same) still clears live store's "rb"!
        const taken1 = createTexts("p15-taken");
        taken1.set("tk-a","v1");
        taken1.end();
        continued("tk-a","tk-b");
        taken1.set("tk-a","v2");
        const takenLive = createTexts("p15-taken");
        expect(takenLive.known("tk-b")).toBe("v2");
        continued("tk-a","tk-c");
        taken1.set("tk-a","v2");
        taken1.forget("tk-a",t => t === "v2");
        expect(takenLive.known("tk-b")).toBeUndefined();
        takenLive.end();

        // Case 11 (Cold-Eyes Round-4 #2): relocating via renameOwned notifies live store already watching target with FINAL text (both same-text and changed-text)!
        const watch1 = createTexts("p15-watch-same");
        watch1.set("ws-a","v1");
        watch1.end();
        continued("ws-a","ws-b");
        watch1.set("ws-a","v2");
        const movedWS: [string,string][] = [];
        const liveWS = createTexts("p15-watch-same",(from,to) => { movedWS.push([from,to]); });
        expect(liveWS.known("ws-c")).toBeUndefined();
        continued("ws-a","ws-c");
        watch1.set("ws-a","v2");
        expect(liveWS.known("ws-c")).toBe("v2");
        expect(movedWS.some(([,to]) => to === "ws-c")).toBe(true);
        liveWS.end();

        const watch2 = createTexts("p15-watch-chg");
        watch2.set("wc-a","v1");
        watch2.end();
        continued("wc-a","wc-b");
        watch2.set("wc-a","v2");
        const movedWC: [string,string][] = [];
        const liveWC = createTexts("p15-watch-chg",(from,to) => { movedWC.push([from,to]); });
        expect(liveWC.known("wc-c")).toBeUndefined();
        continued("wc-a","wc-c");
        watch2.set("wc-a","v3");
        expect(liveWC.known("wc-c")).toBe("v3");
        expect(movedWC.some(([,to]) => to === "wc-c")).toBe(true);
        liveWC.end();

        // Case 12 (Cold-Eyes Round-5 #1): external rename() via follow() moves ended row to "b" before continued("a","c") overwrites goesOn -> set() and forget(same) still find & relocate/clear "b"!
        const ext1 = createTexts("p15-ext-set");
        ext1.set("ea","v1");
        ext1.end();
        continued("ea","eb");
        const mover1 = createTexts("p15-ext-set");
        mover1.end();
        continued("ea","ec");
        ext1.set("ea","v2");
        const readExt1 = createTexts("p15-ext-set");
        expect(readExt1.known("ec")).toBe("v2");
        expect(readExt1.known("eb")).toBeUndefined();
        readExt1.end();

        const ext2 = createTexts("p15-ext-fgt");
        ext2.set("fa","v1");
        ext2.end();
        continued("fa","fb");
        const liveExt2 = createTexts("p15-ext-fgt");
        expect(liveExt2.known("fb")).toBe("v1");
        continued("fa","fc");
        ext2.forget("fa",t => t === "v1");
        expect(liveExt2.known("fb")).toBeUndefined();
        liveExt2.end();

        // Bounce-back after external rename() (a -> b renamed, then continued("b","a")) + same-text set() relocates back to "a"!
        const bnc = createTexts("p15-ext-bnc");
        bnc.set("ba","v1");
        bnc.end();
        continued("ba","bb");
        const moverBnc = createTexts("p15-ext-bnc");
        moverBnc.end();
        continued("bb","ba");
        bnc.set("ba","v1");
        const readBnc = createTexts("p15-ext-bnc");
        expect(readBnc.known("ba")).toBe("v1");
        expect(readBnc.known("bb")).toBeUndefined();
        readBnc.end();

        // Mid-chain revert (a -> b -> c, then continued("b","a")) keeps goesOn strictly acyclic so "a" is the sink!
        const mid = createTexts("p15-mid-rev");
        mid.set("ma","v1");
        mid.end();
        continued("ma","mb");
        continued("mb","mc");
        continued("mb","ma");
        mid.set("ma","v2");
        const readMid = createTexts("p15-mid-rev");
        expect(readMid.known("ma")).toBe("v2");
        expect(readMid.known("mb")).toBeUndefined();
        expect(readMid.known("mc")).toBeUndefined();
        readMid.end();
    });

    it("sessions #1 (shells.ts): decided failure clears cached wanted checkout, while undecided keeps requestId only for same checkout", async () => {
        setupDom();
        vi.doMock("../../web/terminal/surface",() => ({
            createSurface:() => ({nodes:[document.createElement("div")],show:vi.fn(),setVisible:vi.fn(),typing:() => false,dispose:vi.fn()}),
        }));
        const {RequestError} = await import("../../web/app/contract.js");
        await import("../../web/app/messages.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/sessions/shells.js");

        const startedCalls: Record<string,unknown>[] = [];
        let mode: "decided" | "undecided" | "ok" = "decided";
        const store = {
            sessions:() => [],
            visits:() => 1,
            on:() => () => undefined,
            loadSessions:async () => undefined,
        };
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown>) => {
                if (action === "sessionStart") {
                    startedCalls.push(params);
                    if (mode === "decided") throw new RequestError("folder-missing","폴더 없음",undefined,{kind:"state"});
                    if (mode === "undecided") throw new RequestError("unconfirmed","확인 불가",undefined,{kind:"unsure"});
                    return {session:{id:"sh1",project:"p1",parent:"s1",title:"터미널",state:"running",source:"ccc",refs:{runtime:"shell",cwdRef:params.checkout}}};
                }
                return {};
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            failed:vi.fn(),
            onEvents:() => () => undefined,
            say:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
        };
        setPage({app:app as unknown as App,store:store as never,terminal:{client:"c"} as never,connection:{online:() => true,onChange:() => () => undefined,request:app.request as never} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1",checkout:"c1",session:"s1"});
        panel.setVisible?.(true);
        const addBtn = byAction(root,"start")!;

        click(addBtn);
        await settle();
        expect(startedCalls).toHaveLength(1);
        expect(startedCalls[0].checkout).toBe("c1");

        panel.setScope?.({project:"p1",checkout:"c2",session:"s1"});
        mode = "undecided";
        click(addBtn);
        await settle();
        expect(startedCalls).toHaveLength(2);
        expect(startedCalls[1].checkout).toBe("c2");
        expect(startedCalls[1].requestId).not.toBe(startedCalls[0].requestId);

        click(addBtn);
        await settle();
        expect(startedCalls).toHaveLength(3);
        expect(startedCalls[2].checkout).toBe("c2");
        expect(startedCalls[2].requestId).toBe(startedCalls[1].requestId);

        panel.setScope?.({project:"p1",checkout:"c3",session:"s1"});
        mode = "ok";
        click(addBtn);
        await settle();
        expect(startedCalls).toHaveLength(4);
        expect(startedCalls[3].checkout).toBe("c3");
        expect(startedCalls[3].requestId).not.toBe(startedCalls[2].requestId);
        panel.dispose?.();
    });

    it("sessions minor (archive.ts): hiding tools or disposing closes open project select silently and resets aria-expanded", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/sessions/archive.js");

        let archivedSessions = [{id:"s1",project:"p1",title:"대화1",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}}];
        const listeners = new Set<() => void>();
        const store = {
            projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]}],
            project:() => ({id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]}),
            sessions:() => archivedSessions,
            on:(fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
        };
        const app = {
            request:vi.fn(async () => ({folders:[],incomplete:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
        };
        setPage({app:app as unknown as App,store:store as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible?.(true);
        await settle();

        const picker = byClass(root,"ui-select")! as HTMLElement & {popoverTargetElement: StandInElement & {showPopover: () => void; hidePopover: () => void; _popoverOpen?: boolean}};
        const pop = picker.popoverTargetElement;
        const hideSpy = vi.spyOn(pop,"hidePopover");
        pop.showPopover();
        expect(picker.getAttribute("aria-expanded")).toBe("true");

        archivedSessions = [];
        for (const fn of listeners) fn();
        expect(hideSpy).toHaveBeenCalledTimes(1);
        expect(picker.getAttribute("aria-expanded")).toBe("false");
        panel.dispose?.();
    });

    it("messages #1 & #2 (messages/panel.ts): post-dispose delegatePermit skips DOM/say/stalePermit, and main.draw session change aborts open confirm", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/messages/panel.js");

        let mainSession = "s1";
        let resolvePermit!: (v: {reduced: boolean}) => void;
        const confirmSignals: AbortSignal[] = [];
        const eventHandlers: Record<string,((e: unknown[]) => void)[]> = {};
        const makeView = (id: string) => ({
            session:{id,receives:true,queued:0,delegates:true,environment:"docker",create:{enabled:true,depth:2,children:4,runtimes:["claude"],environments:["docker"]}},
            messages:[],
            others:[{id:"c1",relation:"child",linked:false,receives:true}],
            elsewhere:[],
        });
        const sessions = [
            {id:"s1",project:"p1",title:"메인1",state:"running",source:"ccc",refs:{runtime:"claude"}},
            {id:"s2",project:"p1",title:"메인2",state:"running",source:"ccc",refs:{runtime:"claude"}},
            {id:"c1",project:"p1",title:"자식1",state:"running",mode:"pipe",origin:"agent",agent:{phase:"running"},source:"ccc",refs:{runtime:"claude"}},
        ];
        const store = {
            projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[]}],
            sessions:() => sessions,
            session:(_p: string, id: string) => sessions.find(s => s.id === id),
            on:() => () => undefined,
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "threadRead") return {main:{session:mainSession}};
                if (action === "messageList") return makeView(mainSession);
                if (action === "delegatePermit") return new Promise<{reduced: boolean}>(r => { resolvePermit = r; });
                return {};
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            onEvents:vi.fn((names: string[], cb: (e: unknown[]) => void) => {
                for (const n of names) (eventHandlers[n] ??= []).push(cb);
                return () => undefined;
            }),
            confirm:vi.fn(({signal}: {signal?: AbortSignal}) => {
                if (signal) confirmSignals.push(signal);
                return new Promise<boolean>(() => undefined);
            }),
            say:vi.fn(),
            failed:vi.fn(),
            select:vi.fn(),
            sessionName:() => "메인",
        };
        setPage({app:app as unknown as App,store:store as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p1"});
        panel.setVisible?.(true);
        await settle();

        // #2: open cancel confirm on s1 -> same-session refresh keeps signal active -> switching main to s2 aborts confirm!
        const cancelBtn = byKey(root,"cancel:s1:c1")!;
        click(cancelBtn);
        await settle();
        expect(confirmSignals).toHaveLength(1);
        expect(confirmSignals[0].aborted).toBe(false);

        for (const cb of eventHandlers["thread.changed"] ?? []) cb([{type:"thread.changed",project:"p1"}]);
        await new Promise(r => setTimeout(r,260));
        expect(confirmSignals[0].aborted).toBe(false);

        mainSession = "s2";
        for (const cb of eventHandlers["thread.changed"] ?? []) cb([{type:"thread.changed",project:"p1"}]);
        await new Promise(r => setTimeout(r,260));
        expect(confirmSignals[0].aborted).toBe(true);

        // #1: edit a permit field so saveBtn is enabled, start delegatePermit, dispose panel mid-flight, then resolve reduced:true -> clears draft dirty(), does NOT call app.say, does NOT mutate root!
        const depthInput = byAll(root).find(e => e.tag === "input" && ((e as unknown as HTMLInputElement).type === "number" || e.getAttribute("type") === "number")) as unknown as HTMLInputElement;
        depthInput.value = "1";
        depthInput.dispatchEvent(new Event("input",{bubbles:true}));
        const saveBtn = [...root.querySelectorAll("button")].find(b => b.textContent.includes("권한 저장")) as HTMLButtonElement;
        click(saveBtn);
        await settle();
        panel.dispose?.();
        expect(root.children).toHaveLength(0);
        resolvePermit({reduced:true});
        await settle();
        expect(app.say).not.toHaveBeenCalled();
        expect(panel.dirty?.()).toBe(false);
        expect(root.children).toHaveLength(0);
    });

    it("accounts #1 & #2 (accounts/panel.ts): empty refresh unblocks probe(), and recheck() falls back on profile-missing with updated error scope", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        await import("../../web/app/messages.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/accounts/panel.js");

        const blockedAccount = {id:"a1",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"changed"}};
        let realList: unknown[] = [{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true}];
        let accountsList: unknown[] = [blockedAccount];
        let profiles: unknown[] = [{name:"work",accounts:["a1"],blocked:{claude:{reason:"changed"}}}];
        let readyHandler: (p: string) => Promise<unknown> = async p => p === "work" ? {ready:false,reason:"profile-missing"} : {ready:true};
        const applied: unknown[] = [];
        const started: unknown[] = [];
        const store = {
            projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]}],
            options:() => ({defaultTool:"claude",missing:[],profiles:[]}),
            load:async () => undefined,
            loadOptions:async () => undefined,
            on:() => () => undefined,
        };
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown>) => {
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
                if (action === "accountList") return {real:realList,accounts:accountsList,logins:[],profiles};
                if (action === "accountPreview") return {stamp:"1",effects:[]};
                if (action === "environmentList") return {effective:{environment:"docker",profile:"default"},standard:{environment:"docker",profile:"default"},profiles:(profiles as {name: string}[]).map(p => p.name)};
                if (action === "environmentReady") return readyHandler(String(params.profile));
                if (action === "accountApply") { applied.push(params.change); return {}; }
                if (action === "sessionStart") { started.push(params); return {id:"s-login"}; }
                return {};
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:store as never,terminal:{client:"c"} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible?.(true);
        await settle();

        // #1: probe() hits profile-missing on "work", accountList refresh succeeds with [] -> proceeds to create claude-2 instead of blocking!
        const apartBtn = [...root.querySelectorAll("button")].find(b => b.textContent.includes("새 프로필에 로그인")) as HTMLButtonElement;
        click(apartBtn);
        await settle();
        const dlg1 = document.body.querySelector("dialog")!;
        readyHandler = async p => {
            if (p === "work") { realList = []; accountsList = []; profiles = []; return {ready:false,reason:"profile-missing"}; }
            return {ready:true};
        };
        dlg1.querySelector("form")!.dispatchEvent(new Event("submit"));
        await settle();
        expect(dlg1.textContent).not.toContain("이 프로필이 없습니다");
        expect(applied.length).toBe(1);
        expect(started.length).toBe(1);

        // #2: probe() gets unavailable on "default" -> "default" deleted, "work" remains -> clicking "다시 확인" falls back to "work" and reports scope.profile="work" on error!
        realList = [{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true}];
        accountsList = [blockedAccount];
        profiles = [{name:"default",accounts:[]},{name:"work",accounts:["a1"],blocked:{claude:{reason:"changed"}}}];
        readyHandler = async () => ({ready:false,reason:"unavailable",code:"engine-unavailable"});
        panel.setVisible?.(false);
        panel.setVisible?.(true);
        await settle();
        const apartBtn2 = [...root.querySelectorAll("button")].find(b => b.textContent.includes("새 프로필에 로그인")) as HTMLButtonElement;
        click(apartBtn2);
        await settle();
        const dlg2 = document.body.querySelector("dialog")!;
        dlg2.querySelector("form")!.dispatchEvent(new Event("submit"));
        await settle();
        const recheckBtn = byAction(dlg2,"check")!;
        expect(recheckBtn).toBeTruthy();

        const probed: string[] = [];
        profiles = [{name:"work",accounts:[]}];
        readyHandler = async p => {
            probed.push(p);
            if (p === "default") return {ready:false,reason:"profile-missing"};
            throw new RequestError("engine-unavailable","Docker 꺼짐",undefined,{kind:"outside"});
        };
        click(recheckBtn);
        await new Promise(r => setTimeout(r,650));
        expect(probed).toEqual(["default","work"]);
        const nextBtn = [...dlg2.querySelectorAll("button")].find(b => b.textContent.includes("실행 환경 열기")) as HTMLButtonElement | undefined;
        expect(nextBtn).toBeTruthy();
        click(nextBtn);
        expect(app.open).toHaveBeenCalledWith("environments",expect.objectContaining({profile:"work"}));
        panel.dispose?.();
    });

    it("env #1, #2, #3 (environments/panel.ts): canonical checkout busy/repair, profile-independent socketBusy, and load-before-unlock", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/environments/panel.js");

        const projects = [
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"q1",path:"/q/1",state:"ready"}]},
        ];
        let resolvePrepare!: (v: unknown) => void;
        let resolveSocket!: (v: unknown) => void;
        let holdState = false;
        let resolveHeldState!: (v: unknown) => void;
        let socketVal = true;
        const makeState = () => ({container:{state:"stopped",id:"ct1",kept:false,empty:false},newSocket:socketVal,socketAlways:false,operation:null,folders:[]});
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects};
                if (action === "environmentList") return {environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"}};
                if (action === "environmentLeft") return {containers:[]};
                if (action === "environmentState") {
                    if (holdState) return new Promise(r => { resolveHeldState = r; });
                    return makeState();
                }
                if (action === "environmentPrepare") return new Promise(r => { resolvePrepare = r; });
                if (action === "environmentSocket") return new Promise(r => { resolveSocket = r; });
                return {};
            }),
            change:vi.fn(async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request as unknown as App["request"]),told:false})),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{project:"p"});
        panel.setVisible?.(true);
        await settle();

        // #1: start prepare on implicit {project:"p"} (c1), switch to c2 (idle), switch explicitly to {project:"p",checkout:"c1"} (busy restored)!
        const prepBtn = byKey(root,"prepare")!;
        click(prepBtn);
        await settle();
        expect(prepBtn.getAttribute("aria-busy")).toBe("true");
        panel.setScope?.({project:"p",checkout:"c2"});
        await settle();
        expect(prepBtn.getAttribute("aria-busy")).toBeNull();
        panel.setScope?.({project:"p",checkout:"c1"});
        await settle();
        expect(prepBtn.getAttribute("aria-busy")).toBe("true");
        resolvePrepare({});
        await settle();
        expect(prepBtn.getAttribute("aria-busy")).toBeNull();

        // #2: allowSocket(false) on (p, c1, default) disables Docker switch on (p, c1, work), while (p, c2, work) stays enabled!
        const accessEl = byClass(root,"env-access")!;
        const dockerInput = byAll(accessEl).find(e => e.tag === "input") as unknown as HTMLInputElement;
        expect(dockerInput.checked).toBe(true);
        dockerInput.checked = false;
        dockerInput.dispatchEvent(new Event("change"));
        await settle();
        panel.setScope?.({project:"p",checkout:"c1",profile:"work"});
        await settle();
        expect(dockerInput.disabled).toBe(true);
        panel.setScope?.({project:"p",checkout:"c2",profile:"work"});
        await settle();
        expect(dockerInput.disabled).toBe(false);

        // #3: return to (p, c1, default), hold environmentState, resolve environmentSocket -> switch stays disabled until load() finishes!
        panel.setScope?.({project:"p",checkout:"c1",profile:"default"});
        await settle();
        expect(dockerInput.disabled).toBe(true);
        holdState = true;
        socketVal = false;
        resolveSocket({});
        await settle();
        expect(dockerInput.disabled).toBe(true);
        holdState = false;
        resolveHeldState(makeState());
        await settle();
        expect(dockerInput.disabled).toBe(false);
        expect(dockerInput.checked).toBe(false);
        panel.dispose?.();
    });
});
