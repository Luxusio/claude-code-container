import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const docEvents = new EventTarget();
    const winTarget = new EventTarget();
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                for (let cur: StandInElement | undefined = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent) {
                    if (cur === body) return true;
                }
                return false;
            },
            set() { /* derived */ },
            configurable:true,
        });
        const origRemove = el.remove.bind(el);
        el.remove = () => { origRemove(); (el as unknown as {parent?: StandInElement}).parent = undefined; };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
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
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => c.className.split(" ").includes(sel.slice(1)));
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
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            if (!el.isConnected) return false;
            for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                if (cur.hidden) return false;
            }
            return true;
        };
        return el;
    };
    enhance(body);
    const origCreate = document.createElement.bind(document);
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
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("getComputedStyle",() => ({colorScheme:"dark",fontFamily:"sans-serif",overflow:"",overflowY:"",overflowX:"",getPropertyValue:() => ""}));
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("window",Object.assign(winTarget,{innerWidth:1280,innerHeight:800,setTimeout:globalThis.setTimeout.bind(globalThis),clearTimeout:globalThis.clearTimeout.bind(globalThis)}));
    return {body};
}

describe("Pass 18 Wave B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("assistant #15: home panel.css and tiles.css keep .talk-problem:has(.ui-notice) visible in data-aside while hiding loading skeleton", () => {
        const panelCss = readFileSync(resolve(process.cwd(),"web/home/panel.css"),"utf8");
        const tilesCss = readFileSync(resolve(process.cwd(),"web/home/tiles.css"),"utf8");
        expect(panelCss).toContain(".home[data-aside] .assistant[data-aside]>:not(.talk-write,.ui-problem,.talk-problem:has(.ui-notice)){display:none}");
        expect(tilesCss).toContain(".tiles .assistant[data-aside]>:not(.talk-write,.ui-problem,.talk-problem:has(.ui-notice)){display:none}");
    });

    it("applet #16: inputsOf().set() falls back to first choice for required choice inputs while allowing empty on optional choice", async () => {
        const {body} = setupDom();
        const {inputsOf} = await import("../../web/applet/inputs.js");
        const made = inputsOf([
            {name:"형식",kind:"choice",choices:["요약","목록"]},
            {name:"어조",kind:"choice",choices:["차분","간결"],optional:true},
        ]);
        body.append(inPage(made.root));
        expect(made.values["형식"]).toBe("요약");
        expect(made.values["어조"]).toBe("");
        expect(made.ready()).toBe(true);

        // Hydrating a draft with missing or removed choices must keep required choice valid and optional choice empty!
        made.set({형식:"없어진선택지",어조:"없어진어조"});
        expect(made.values["형식"]).toBe("요약");
        expect(made.values["어조"]).toBe("");
        expect(made.ready()).toBe(true);

        made.set({});
        expect(made.values["형식"]).toBe("요약");
        expect(made.values["어조"]).toBe("");
        expect(made.ready()).toBe(true);

        // Hydrating a valid existing choice still selects it accurately.
        made.set({형식:"목록",어조:"간결"});
        expect(made.values["형식"]).toBe("목록");
        expect(made.values["어조"]).toBe("간결");
    });

    it("boards #18: disabled plugin tracker opens plugins settings while missing-token builtin tracker opens integrations", async () => {
        const {body} = setupDom();
        const {createIssues} = await import("../../web/boards/source.js");
        const openSpy = vi.fn();
        let lockedKind = "plg/tracker";
        const app = {
            request:async (action: string) => {
                if (action === "integrationState") {
                    return {
                        connections:[{id:"c-shut",name:"꺼진 연결",kind:lockedKind,token:false,tracks:true}],
                        watches:[],
                    };
                }
                return {};
            },
            onEvents:() => () => undefined,
            open:openSpy,
            failed:vi.fn(),
        } as unknown as App;
        const catalog: Catalog = {widgets:[],automations:[],projects:[],panels:[]};
        const problem = document.createElement("div");
        body.append(inPage(problem));

        let lastSetup: {text: string; action?: {label: string; run(): void}} | undefined;
        const setSetup = (s: {text: string; action?: {label: string; run(): void}} | undefined) => { lastSetup = s; };
        const issues1 = createIssues(app,{id:"w1",type:"ccc.issues",rect:[0,0,6,4],settings:{connection:"c-shut",query:"q"}},catalog,problem,now => {
            if (now && "setup" in now) setSetup(now.setup);
        },undefined);
        const panel1 = issues1.reading.panel({});
        panel1.setVisible(true);
        await new Promise(r => setTimeout(r,30));
        expect(lastSetup?.text).toContain("플러그인이 꺼져 있습니다");
        expect(lastSetup?.action?.label).toBe("플러그인 설정");
        lastSetup?.action?.run();
        expect(openSpy).toHaveBeenCalledWith("plugins");
        panel1.dispose();

        // Builtin missing token still points to integrations!
        openSpy.mockClear();
        lockedKind = "jira-cloud";
        setSetup(undefined);
        const issues2 = createIssues(app,{id:"w2",type:"ccc.issues",rect:[0,0,6,4],settings:{connection:"c-shut",query:"q"}},catalog,problem,now => {
            if (now && "setup" in now) setSetup(now.setup);
        },undefined);
        const panel2 = issues2.reading.panel({});
        panel2.setVisible(true);
        await new Promise(r => setTimeout(r,30));
        expect(lastSetup?.text).toContain("토큰이 없습니다");
        expect(lastSetup?.action?.label).toBe("연동 설정 열기");
        lastSetup?.action?.run();
        expect(openSpy).toHaveBeenCalledWith("integrations");
        panel2.dispose();
    });

    it("boards #20: Escape in board search input closes & clears search, stops propagation, and ignores IME composing Escape", async () => {
        const {body} = setupDom();
        const {mountStage} = await import("../../web/boards/stage.js");
        const app = {
            request:async () => ({connections:[],watches:[],notices:[]}),
            onEvents:() => () => undefined,
            open:vi.fn(),
            failed:vi.fn(),
        } as unknown as App;
        const catalog: Catalog = {widgets:[],automations:[],projects:[],panels:[]};
        const outer = document.createElement("div");
        const root = document.createElement("div");
        outer.append(root);
        body.append(inPage(outer));
        let outerEscapes = 0;
        outer.addEventListener("keydown",e => { if ((e as KeyboardEvent).key === "Escape") outerEscapes++; });

        const stage = mountStage(root,app,{id:"w",type:"ccc.issues",rect:[0,0,6,4],settings:{}},catalog,{
            covers:() => undefined,
            home:undefined,
        });
        const finder = inPage(outer).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "이슈 찾기")!;
        const searchInput = inPage(root).all.find(e => e.tag === "input")! as unknown as HTMLInputElement;
        const searchWrap = inPage(root).querySelector(".board-search")!;

        (finder as unknown as HTMLButtonElement).click();
        expect(searchWrap.hidden).toBe(false);
        expect(finder.getAttribute("aria-expanded")).toBe("true");
        searchInput.value = "버그";

        // IME composing Escape must be ignored
        const imeEsc = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:true,keyCode:229});
        searchInput.dispatchEvent(imeEsc);
        expect(searchWrap.hidden).toBe(false);
        expect(searchInput.value).toBe("버그");

        // Real Escape closes search, clears query, stops propagation, and focuses finder!
        const realEsc = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:false,keyCode:27});
        searchInput.dispatchEvent(realEsc);
        expect(realEsc.defaultPrevented).toBe(true);
        expect(outerEscapes).toBe(0);
        expect(searchWrap.hidden).toBe(true);
        expect(searchInput.value).toBe("");
        expect(finder.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(finder);
        stage.dispose();
    });

    it("integrations #25: non-finite number input with validity.badInput=false (1e999) and its inline error survive kinds redraw", async () => {
        const {body} = setupDom();
        const {connectionsView} = await import("../../web/integrations/connections.js");
        const carryOut = vi.fn(async () => true);
        const view = connectionsView({
            app:{request:vi.fn(),open:vi.fn(),failed:vi.fn(),say:vi.fn(),confirm:vi.fn()} as unknown as App,
            act:(fn: () => Promise<unknown>) => fn(),
            carryOut,
            reload:async () => undefined,
            alive:() => true,
            visible:() => true,
        } as unknown as Parameters<typeof connectionsView>[0]);
        body.append(inPage(view.element));
        const conn = {id:"p1",kind:"kit/num",name:"플러그인",baseUrl:"",token:true,tracks:false,settings:{port:8080},saved:[]};
        const kind1 = {kind:"kit/num",title:"NumPlugin",tracker:false,provider:false,settings:[{key:"port",title:"포트",type:"number" as const}]};
        const kind2 = {kind:"kit/num",title:"NumPlugin v2",tracker:false,provider:false,settings:[{key:"port",title:"포트",type:"number" as const}]};
        const stateOf = (k: typeof kind1) => ({connections:[conn],kinds:[k],watches:[],records:[],mapping:{solutions:[],fields:[],environment:"docker"},projects:[],limit:10}) as unknown as Parameters<typeof view.update>[0];
        view.update(stateOf(kind1));
        const editBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "수정")!;
        (editBtn as unknown as HTMLButtonElement).click();

        const portEl = inPage(view.element).all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")! as unknown as HTMLInputElement;
        (portEl as unknown as {validity: {badInput: boolean}}).validity = {badInput:false};
        portEl.value = "1e999";
        portEl.dispatchEvent(new Event("input",{bubbles:true}));
        const saveBtn = inPage(view.element).all.find(e => e.tag === "button" && e.textContent === "저장")!;
        (saveBtn as unknown as HTMLButtonElement).click();
        await new Promise(r => setTimeout(r,20));
        expect(carryOut).not.toHaveBeenCalled();
        expect(inPage(view.element).textContent).toContain("유효한 숫자를 입력하세요.");

        // Redraw with updated kinds while badInput=false -> exact input element, "1e999", and inline error must survive!
        view.update(stateOf(kind2));
        const portAfter = inPage(view.element).all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")! as unknown as HTMLInputElement;
        expect(portAfter).toBe(portEl);
        expect(portAfter.value).toBe("1e999");
        expect(inPage(view.element).textContent).toContain("유효한 숫자를 입력하세요.");
    });
});
