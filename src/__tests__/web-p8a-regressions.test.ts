import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { dismissFloats } from "../../web/ui/molecules/float.js";
import { mount as mountArchive } from "../../web/sessions/archive.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("dockview-core",() => ({
    themeDark:{},
    createDockview:() => {
        const noop = () => ({dispose() {}});
        return {
            panels:[],groups:[],activePanel:undefined,
            getPanel:() => undefined,addPanel:() => undefined,removePanel:() => undefined,
            toJSON:() => ({grid:{root:{type:"branch",data:[]},width:0,height:0,orientation:"HORIZONTAL"},panels:{}}),
            fromJSON:() => undefined,layout:() => undefined,clear:() => undefined,
            hasMaximizedGroup:() => false,getGroup:() => undefined,exitMaximizedGroup:() => undefined,
            onDidLayoutChange:noop,onDidActivePanelChange:noop,onDidAddPanel:noop,onDidRemovePanel:noop,
            onDidMaximizedGroupChange:noop,onDidAddGroup:noop,onDidRemoveGroup:noop,
            component:{overlayRenderContainer:{positionCache:{cache:new Map(),getPosition:() => ({width:0})}}},
        };
    },
}));
vi.mock("../../web/dashboard/arrangement",() => ({
    connectArrangement:() => ({entries() {},save() {},read() {},dispose() {}}),
}));

const settle = () => new Promise(r => setTimeout(r,20));

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    Object.assign(document,{
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:() => null,
        activeElement:document.body,
    });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("HTMLIFrameElement",class {});
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800}));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    const enhance = (el: StandInElement): StandInElement => {
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...names(),...m].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"ariaLabel",{
            get() { return el.getAttribute("aria-label") ?? ""; },
            set(v: string) { if (v) el.setAttribute("aria-label",v); else el.removeAttribute("aria-label"); },
            configurable:true,
        });
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                const body = inPage(document.body);
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        (el as unknown as {value: string}).value = "";
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        (el as unknown as {showPopover: () => void}).showPopover = () => { el.setAttribute("data-popover-open","1"); };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { el.removeAttribute("data-popover-open"); };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => {
            if (sel === ":popover-open") return el.getAttribute("data-popover-open") === "1";
            if (sel === ":hover,:focus-within") return false;
            return origMatches(sel);
        };
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:100,bottom:40,width:100,height:40,x:0,y:0,toJSON() {}} as DOMRect);
        return el;
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    (document as unknown as {createElementNS: (ns: string, tag: string) => HTMLElement}).createElementNS = (_ns: string, tag: string) => enhance(new StandInElement(tag)) as unknown as HTMLElement;
    const body = inPage(document.body);
    enhance(body);
}

describe("Pass-8 Wave P8-A regressions", () => {
    beforeEach(() => setupDom());
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("archive moves focus to own when last archived item disappears while focus is in search tools, and defers background redraw during pointer press (sessions #3 & #4)", async () => {
        let storeCb: (() => void) | undefined;
        let archivedSessions = [{id:"s1",project:"p1",title:"오래된 대화",state:"exited",completed:true,createdAt:10,refs:{runtime:"claude",environment:"local"}}];
        setPage({
            store:{
                on:(cb: () => void) => { storeCb = cb; return () => undefined; },
                projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1"}]}],
                project:(id?: string) => id === "p1" ? {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1"}]} : undefined,
                sessions:() => archivedSessions,
                loadSessions:vi.fn(),
            },
            connection:{online:() => true,onChange:() => () => undefined,reachable:async () => undefined},
        } as unknown as App & {store: unknown; connection: unknown} as never);
        const app = {
            request:vi.fn(async (action: string) => action === "conversationFolders" ? {folders:[],incomplete:false} : {}),
            onEvents:() => () => undefined,
            failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
        } as unknown as App;

        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const panel = mountArchive(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("오래된 대화"));

        // #4: While pointer is down on list, background store update defers redraw so clicked row stays alive until pointerup!
        const listEl = root.all.find(e => e.className.includes("put-list"))!;
        const unarchiveBtn = root.all.find(e => e.tag === "button" && e.textContent === "보관 해제")!;
        listEl.dispatchEvent(new Event("pointerdown"));
        archivedSessions = [{id:"s1",project:"p1",title:"바뀐 대화",state:"exited",completed:true,createdAt:10,refs:{runtime:"claude",environment:"local"}}];
        storeCb?.();
        expect(root.textContent).toContain("오래된 대화");
        expect(root.textContent).not.toContain("바뀐 대화");
        expect(unarchiveBtn.isConnected).toBe(true);
        // Immediate user search input still redraws right away, and pointerup flushes deferred redraw:
        window.dispatchEvent(new Event("pointerup"));
        await settle();
        expect(root.textContent).toContain("바뀐 대화");

        // #3: Focus search input inside tools, then remove last archived session -> tools hides and focus moves to .put-page (own), NOT document.body!
        const searchInput = root.all.find(e => e.tag === "input")!;
        searchInput.focus();
        expect(document.activeElement).toBe(searchInput);
        archivedSessions = [];
        storeCb?.();
        const toolsEl = root.all.find(e => e.className.includes("put-tools"))!;
        const ownEl = root.all.find(e => e.className.includes("put-page"))!;
        expect(toolsEl.hidden).toBe(true);
        expect(document.activeElement).toBe(ownEl);
        panel.dispose();
    });

    it("CSS & source contracts cover forced-colors active row/menu/commands/settings/dock-tabs, own graph node focus precedence, and external plugin heading (ui #2/#3, app #2/#3/#4/#5, graph #1)", () => {
        const root = join(import.meta.dirname,"..","..");
        const contrast = readFileSync(join(root,"web/ui/contrast.css"),"utf8");
        const menuCss = readFileSync(join(root,"web/ui/molecules/menu.css"),"utf8");
        const drawCss = readFileSync(join(root,"web/graph/draw.css"),"utf8");
        const mainTs = readFileSync(join(root,"web/app/main.ts"),"utf8");

        expect(contrast).toContain(".ui-dialog.commands li[aria-selected=true]");
        expect(contrast).toContain(".sections button[aria-pressed=true]");
        expect(contrast).toContain(".ui-row-main[aria-current][aria-expanded]:before{border-color:HighlightText}");
        expect(contrast).toContain(".ui-row-main[aria-current] .ui-dot{border-color:HighlightText;background:HighlightText}");
        expect(contrast).toContain(".ui-row-main[aria-current] .ui-dot.off{background:Highlight}");
        expect(contrast).toContain(":root:root #docks .dv-active-tab>.dv-default-tab{forced-color-adjust:none;background:Highlight;color:HighlightText}");

        expect(menuCss).toContain("height:0;border-top:1px solid var(--border-faint)");
        expect(menuCss).not.toContain("height:1px;background:var(--border-faint)");

        const ownIdx = drawCss.indexOf(".graph-canvas .node.own rect");
        const selIdx = drawCss.indexOf(".graph-canvas .node:is(:focus-visible,.selected) rect");
        expect(ownIdx).toBeGreaterThan(-1);
        expect(selIdx).toBeGreaterThan(ownIdx);

        expect(mainTs).toContain('Object.hasOwn(runtimes,session.refs.runtime) ? runtimes[session.refs.runtime] : "플러그인"');
    });

    it("dock closes .dv-tabs-overflow-container on dismissFloats(), hide(), session switch, and active-only Escape (app #1)", async () => {
        const {mountDock} = await import("../../web/app/dock.js");
        vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
        const root = inPage(document.createElement("div"));
        inPage(document.body).append(root);
        const overflow = inPage(document.createElement("div"));
        overflow.className = "dv-tabs-overflow-container";
        const origQuery = root.querySelector.bind(root);
        root.querySelector = (sel: string) => sel === ".dv-tabs-overflow-container"
            ? (root.all.find(e => e.className.includes("dv-tabs-overflow-container")) ?? null)
            : origQuery(sel);
        const app = {request:vi.fn(async () => ({})),onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),confirm:vi.fn(async () => true)} as unknown as App;
        const dock = mountDock(root as unknown as HTMLElement,app,[],() => undefined);

        let bodyDowns = 0;
        inPage(document.body).addEventListener("pointerdown",() => { bodyDowns++; overflow.remove(); });
        const openOverflow = () => { root.append(overflow); };

        // 1) Inactive Escape does NOT swallow Escape or dispatch pointerdown:
        openOverflow();
        const escInactive = Object.assign(new Event("keydown",{cancelable:true}),{key:"Escape",isComposing:false,keyCode:27});
        document.dispatchEvent(escInactive);
        expect(escInactive.defaultPrevented).toBe(false);
        expect(bodyDowns).toBe(0);
        overflow.remove();

        // 2) Active Escape closes overflow and prevents default:
        dock.show({project:"p1",session:"s1"},false);
        openOverflow();
        const escActive = Object.assign(new Event("keydown",{cancelable:true}),{key:"Escape",isComposing:false,keyCode:27});
        document.dispatchEvent(escActive);
        expect(escActive.defaultPrevented).toBe(true);
        expect(bodyDowns).toBe(1);

        // 3) dismissFloats() closes overflow (covers keyboard/palette/history nav):
        openOverflow();
        dismissFloats();
        expect(bodyDowns).toBe(2);

        // 4) Switching session in dock.show() closes overflow:
        openOverflow();
        dock.show({project:"p1",session:"s2"},false);
        expect(bodyDowns).toBe(3);

        // 5) dock.hide() closes overflow:
        openOverflow();
        dock.hide();
        expect(bodyDowns).toBe(4);
    });
});
