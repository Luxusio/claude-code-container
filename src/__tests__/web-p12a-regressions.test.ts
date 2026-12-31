import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    return {body};
}

describe("Pass 12 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("ui #4: firstField skips hidden, type=hidden, disabled, aria-disabled, inert/hidden ancestors, and closed details", async () => {
        setupDom();
        const {firstField} = await import("../../web/ui/organisms/dialog.js");
        const wireParent = (el: StandInElement) => {
            Object.defineProperty(el,"parentElement",{
                get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },
                configurable:true,
            });
            return el;
        };

        const root = wireParent(inPage(document.createElement("div")));
        const hiddenInput = wireParent(inPage(document.createElement("input")));
        (hiddenInput as unknown as {type: string}).type = "hidden";
        const disabledInput = wireParent(inPage(document.createElement("input")));
        (disabledInput as unknown as {disabled: boolean}).disabled = true;
        const ariaDisabledInput = wireParent(inPage(document.createElement("input")));
        ariaDisabledInput.setAttribute("aria-disabled","true");

        const inertBox = wireParent(inPage(document.createElement("div")));
        (inertBox as unknown as {inert: boolean}).inert = true;
        const inertInput = wireParent(inPage(document.createElement("input")));
        inertBox.append(inertInput);

        const closedDetails = wireParent(inPage(document.createElement("details")));
        const firstSummary = wireParent(inPage(document.createElement("summary")));
        const secondSummary = wireParent(inPage(document.createElement("summary")));
        const secondSummaryInput = wireParent(inPage(document.createElement("input")));
        secondSummary.append(secondSummaryInput);
        const detailsInput = wireParent(inPage(document.createElement("input")));
        closedDetails.append(firstSummary,secondSummary,detailsInput);

        const disabledFieldset = wireParent(inPage(document.createElement("fieldset")));
        (disabledFieldset as unknown as {disabled: boolean}).disabled = true;
        const firstLegend = wireParent(inPage(document.createElement("legend")));
        const legendInput = wireParent(inPage(document.createElement("input")));
        firstLegend.append(legendInput);
        const fieldsetInput = wireParent(inPage(document.createElement("input")));
        disabledFieldset.append(firstLegend,fieldsetInput);

        const hiddenWrap = wireParent(inPage(document.createElement("div")));
        hiddenWrap.hidden = true;
        const wrappedInput = wireParent(inPage(document.createElement("input")));
        hiddenWrap.append(wrappedInput);

        const styleHiddenWrap = wireParent(inPage(document.createElement("div")));
        styleHiddenWrap.style.display = "none";
        const styleHiddenInput = wireParent(inPage(document.createElement("input")));
        styleHiddenWrap.append(styleHiddenInput);

        const usable = wireParent(inPage(document.createElement("input")));
        (usable as unknown as {type: string}).type = "text";

        root.append(hiddenInput,disabledInput,ariaDisabledInput,inertBox,closedDetails,disabledFieldset,hiddenWrap,styleHiddenWrap,usable);
        const unusableInputs = [hiddenInput,disabledInput,ariaDisabledInput,inertInput,secondSummaryInput,detailsInput,fieldsetInput,wrappedInput,styleHiddenInput];
        (root as unknown as {querySelectorAll: (s: string) => unknown[]}).querySelectorAll = () => [...unusableInputs,usable];
        expect(firstField(root as unknown as Element)).toBe(usable as unknown as HTMLElement);

        // Input inside the first <legend> of a <fieldset disabled> remains usable per HTML spec:
        (root as unknown as {querySelectorAll: (s: string) => unknown[]}).querySelectorAll = () => [...unusableInputs,legendInput,usable];
        expect(firstField(root as unknown as Element)).toBe(legendInput as unknown as HTMLElement);

        // When no usable field exists (all unfocusable), firstField returns undefined:
        (root as unknown as {querySelectorAll: (s: string) => unknown[]}).querySelectorAll = () => unusableInputs;
        expect(firstField(root as unknown as Element)).toBeUndefined();
    });

    it("app #1: clicking promoted graph toolbar button when #more popover is closed opens graph without throwing InvalidStateError", async () => {
        const {body} = setupDom();
        const {createToolbar} = await import("../../web/app/toolbar.js");
        const opened: string[] = [];
        const entry = (id: string, title: string) => ({
            id,
            title,
            place:"right" as const,
            entry:"session" as const,
            load:async () => ({mount:() => ({setVisible() {},dispose() {}})}),
        });
        const bar = createToolbar(
            [entry("git","Git"),entry("files","파일"),entry("terminal","터미널"),entry("graph","세션 관계")],
            {open:id => opened.push(id),reset:() => {},session:() => []},
        );
        body.append(inPage(bar.root));
        bar.root.hidden = false;
        const menu = inPage(bar.root).all.find(e => (e as unknown as {id?: string}).id === "more" || e.getAttribute("id") === "more")!;
        // Match real HTML Popover API: calling hidePopover() while NOT :popover-open throws InvalidStateError!
        (menu as unknown as {matches: (s: string) => boolean}).matches = () => false;
        (menu as unknown as {hidePopover: () => void}).hidePopover = () => {
            throw new DOMException("Popover is not open","InvalidStateError");
        };
        bar.related(true);
        const graphBtn = inPage(bar.root).all.find(e => e.dataset.tool === "graph")!;
        expect(() => graphBtn.press()).not.toThrow();
        expect(opened).toEqual(["graph"]);
    });

    it("app #2: ended Drafts.set() respects handed ownership and equality guard so reopened store never gets duplicate rows", async () => {
        const {createDrafts} = await import("../../web/app/drafts.js");
        const {take} = await import("../../web/app/written.js");

        const kind = {
            fresh:() => "",
            written:(v: string) => !!v,
            join:(a: string, b: string) => a + "|" + b,
            kept:{name:"p12-ended-set",out:(v: string) => v || undefined,in:(v: unknown) => typeof v === "string" ? v : undefined},
        };
        const a = createDrafts<string>(kind);
        a.set("x","v1");
        a.end();

        // Store B mounts and takes ownership of the handed-over draft:
        const b = createDrafts<string>(kind);
        expect(b.of("x")).toBe("v1");
        b.set("x","v2");

        // Late ended-store set() on Store A (including clear -> re-set) must NOT append a duplicate row into `left` or corrupt Store B:
        a.set("x","v1");
        a.set("x","v1-late");
        a.set("x","");
        a.set("x","v1-after-clear");
        expect(take("p12-ended-set x")).toEqual([]);
        expect(b.of("x")).toBe("v2");
        b.end();
        take("p12-ended-set x");
    });

    it("sessions #5: duplicate-basename unconnected folder row sets spaced aria-label without altering textContent", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {createTalks} = await import("../../web/sessions/talks.js");
        const send = vi.fn(async () => ({
            folders:[
                {path:"/work/a/app",talks:[{id:"t1",runtime:"claude",at:1,title:"하나"}]},
                {path:"/work/b/app",talks:[{id:"t2",runtime:"claude",at:2,title:"둘"}]},
            ],
            unplaced:0,
            incomplete:false,
        }));
        const app = {
            request:send,
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
            change:vi.fn(),
        };
        setPage({store:{visits:() => 0,view:() => ({page:"home"}),load:async () => undefined,loadSessions:async () => undefined,add() {},put() {},sessions:() => []},connection:{request:send,reachable:async () => true},terminal:{client:"me"}} as never);
        const talks = createTalks(app as never,() => undefined);
        await talks.read();
        const {blocks} = talks.projects("",[],vi.fn());
        expect(blocks).toHaveLength(2);
        const firstBtn = inPage(blocks[0].rows[0]).all.find(e => e.dataset.key === "f:/work/a/app")!;
        expect(firstBtn.getAttribute("aria-label")).toBe("app · a");
        expect(firstBtn.textContent).toBe("appa");
    });
});
