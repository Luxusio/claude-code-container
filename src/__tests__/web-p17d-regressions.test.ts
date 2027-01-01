import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { RequestError } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,35));

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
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
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === '.ui-select[aria-expanded="true"]') return el.all.filter(c => c.className.split(" ").includes("ui-select") && c.getAttribute("aria-expanded") === "true");
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open",oldState:"closed"});
            el.dispatchEvent(before);
            if (before.defaultPrevented) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (!(el as unknown as {_popoverOpen?: boolean})._popoverOpen) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed",oldState:"open"}));
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        };
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        if (el.tag === "dialog") {
            const dlg = el as StandInElement & {open: boolean; returnValue: string; showModal: () => void; close: (v?: string) => void};
            dlg.open = false;
            dlg.returnValue = "";
            dlg.showModal = () => { dlg.open = true; dlg.setAttribute("open",""); };
            dlg.close = (v?: string) => {
                if (v !== undefined) dlg.returnValue = v;
                dlg.open = false;
                dlg.removeAttribute("open");
                dlg.dispatchEvent(new Event("close"));
            };
        }
        return el;
    };
    enhance(body);
    const origCreate = document.createElement.bind(document);
    const docEvents = new EventTarget();
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(origCreate(tag) as unknown as StandInElement),
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("location",{origin:"http://127.0.0.1:1234"});
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{innerWidth:1280,innerHeight:800,setTimeout:globalThis.setTimeout.bind(globalThis),clearTimeout:globalThis.clearTimeout.bind(globalThis)}));
    return {body};
}

describe("Pass 17 Wave 3B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("system #1: silent error (explain -> undefined) during restart clears stuck status text", async () => {
        const {body} = setupDom();
        const root = document.createElement("div");
        body.append(inPage(root));
        let rejectRestart!: (e: unknown) => void;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "systemState") {
                    return {
                        id:"srv-1",release:"1.0.0",startedAt:Date.now() - 60000,now:Date.now(),
                        pid:100,node:"24.0.0",system:"win32",owner:{state:"absent"},sessions:[],ended:0,login:"off",
                    };
                }
                return {};
            }),
            change:vi.fn(async ({run}: {run: (s: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => {
                const value = await run(() => new Promise((_res,rej) => { rejectRestart = rej; }));
                return {value,told:false};
            }),
            confirm:vi.fn(async () => true),
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
            onOnline:vi.fn(() => () => undefined),
            online:() => true,
        } as unknown as App;

        const {mount} = await import("../../web/system/panel.js");
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle();

        const restartBtn = (root as unknown as StandInElement).all.find(el => el.tag === "button" && el.textContent.trim() === "다시 시작");
        expect(restartBtn).toBeDefined();
        (restartBtn as unknown as HTMLElement).click();
        await settle();
        const statusEl = (root as unknown as StandInElement).all.find(el => el.getAttribute("role") === "status");
        expect(statusEl?.textContent).toContain("다시 시작하는 중");

        // Reject with a silent aborted error (explain() returns undefined): status text must clear instead of staying stuck!
        rejectRestart(new RequestError("aborted","Aborted"));
        await settle();
        expect(statusEl?.textContent).toBe("");
        panel.dispose();
    });

    it("integrations #1: agreed() aborts auto-start confirmation if panel hides while integrationIssues or confirm is in flight", async () => {
        const {body} = setupDom();
        const root = document.createElement("div");
        body.append(inPage(root));
        let holdIssues = false, heldIssuesCalls = 0;
        let resolveIssues: ((v: unknown) => void) | undefined;
        let resolveConfirm: ((v: boolean) => void) | undefined;
        const confirm = vi.fn(() => new Promise<boolean>(res => { resolveConfirm = res; }));
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") {
                    return {
                        kinds:[{kind:"jira-cloud",title:"Jira",tracker:true,provider:false,settings:[]}],
                        connections:[{id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://a.atlassian.net",token:true,tracks:true,settings:{}}],
                        watches:[{id:"w1",connection:"c1",query:"project = P",everySeconds:300,enabled:true,autoStart:true}],
                        records:[],
                        mapping:{solutions:[],fields:[],environment:"docker"},
                        limit:2,
                    };
                }
                if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
                if (action === "integrationIssues") {
                    if (!holdIssues) return {issues:[],complete:true};
                    heldIssuesCalls++;
                    return new Promise(res => { resolveIssues = res; });
                }
                return {};
            }),
            change:vi.fn(async ({run}: {run: (s: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => {
                const value = await run(async () => ({id:"w1"}));
                return {value,told:false};
            }),
            confirm,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
            onOnline:vi.fn(() => () => undefined),
            online:() => true,
        } as unknown as App;

        const {mount} = await import("../../web/integrations/panel.js");
        const panel = mount(root,app,{});
        panel.setVisible(true);
        await settle();

        // Gate holding integrationIssues strictly AFTER initial search() completed so we isolate agreed()!
        holdIssues = true;
        resolveIssues = undefined;
        const saveBtn = (root as unknown as StandInElement).all.find(el => el.tag === "button" && el.textContent.trim() === "조건 저장");
        expect(saveBtn).toBeDefined();
        (saveBtn as unknown as HTMLElement).click();
        await settle();
        expect(heldIssuesCalls).toBe(1);
        expect(resolveIssues).toBeDefined();

        // Case A: Hide panel while integrationIssues is still in flight -> must NOT pop confirm or call integrationWatchSave!
        panel.setVisible(false);
        resolveIssues!({issues:[{key:"P-1",title:"이슈",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        await settle();
        expect(confirm).not.toHaveBeenCalled();
        expect(app.change).not.toHaveBeenCalled();

        // Case B: Show panel, click Save, let integrationIssues resolve so confirm opens, then hide panel before confirm resolves true -> must NOT call integrationWatchSave!
        panel.setVisible(true);
        await settle();
        resolveIssues = undefined;
        resolveConfirm = undefined;
        const saveBtn2 = (root as unknown as StandInElement).all.find(el => el.tag === "button" && el.textContent.trim() === "조건 저장");
        expect(saveBtn2).toBeDefined();
        (saveBtn2 as unknown as HTMLElement).click();
        await settle();
        expect(heldIssuesCalls).toBe(2);
        resolveIssues!({issues:[{key:"P-1",title:"이슈",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        await settle();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(resolveConfirm).toBeDefined();
        panel.setVisible(false);
        resolveConfirm!(true);
        await settle();
        expect(app.change).not.toHaveBeenCalled();
        panel.dispose();
    });
});
