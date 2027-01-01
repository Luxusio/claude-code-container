import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import type { DashboardDocument } from "../dashboard/domain/index.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,30));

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
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" ? 0 : -1});
        el.focus = () => {
            if (!el.isConnected) return;
            (document as unknown as {activeElement: unknown}).activeElement = el;
        };
        (el as unknown as {blur: () => void}).blur = () => {
            if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {setPointerCapture: () => void}).setPointerCapture = () => undefined;
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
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
            if (sel === ":modal") return el.tag === "dialog" && (el as unknown as {open?: boolean}).open === true;
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === ".dash-narrow") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("dash-narrow")) return cur;
                }
                return null;
            }
            if (sel === "input,textarea") return ["input","textarea"].includes(el.tag) ? el : null;
            if (sel.includes("dialog,.page")) {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.tag === "dialog" || cur.className.split(" ").includes("page")) return cur;
                }
                return null;
            }
            if (sel.startsWith("a[href]")) return el.tag === "button" ? el : null;
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".ui-select") return el.all.filter(c => c.className.split(" ").includes("ui-select"));
            if (sel === '.ui-select[aria-expanded="true"]') return el.all.filter(c => c.className.split(" ").includes("ui-select") && c.getAttribute("aria-expanded") === "true");
            if (sel.startsWith('[data-key="')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith("a[href]")) return el.all.filter(c => c.tag === "button" && !(c as unknown as {disabled?: boolean}).disabled);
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
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        getElementById:(id: string) => body.all.find(e => (e as unknown as {id?: string}).id === id) ?? null,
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

describe("Pass 18 Wave A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.doUnmock("../../web/ui/molecules/menu.js");
        vi.doUnmock("../../web/dashboard/widgets.js");
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("ui #1: contrast.css resets opacity:1 on disabled buttons and blocked toolbar tools under forced-colors", () => {
        const css = readFileSync(resolve(process.cwd(),"web/ui/contrast.css"),"utf8");
        expect(css).toContain(":root:root button:disabled,:root:root .tools .tool[aria-disabled=true]{opacity:1}");
        expect(css).toContain(":root:root .ui-button[aria-disabled=true]{border-color:GrayText;color:GrayText;opacity:1}");
    });

    it("ui #2: closed select() typeahead ignores keydown when disabled, aria-disabled, or aria-busy", async () => {
        const {body} = setupDom();
        const {select} = await import("../../web/ui/molecules/select.js");
        let changes = 0;
        const s = select([{value:"claude",label:"Claude"},{value:"codex",label:"Codex"}],{value:"claude",onchange:() => { changes++; }});
        body.append(inPage(s));

        const press = (key: string) => s.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key,isComposing:false,keyCode:0,ctrlKey:false,metaKey:false,altKey:false}));

        s.disabled = true;
        press("c");
        expect(s.value).toBe("claude");
        expect(changes).toBe(0);
        s.disabled = false;

        s.setAttribute("aria-disabled","true");
        press("c");
        expect(s.value).toBe("claude");
        expect(changes).toBe(0);
        s.removeAttribute("aria-disabled");

        s.setAttribute("aria-busy","true");
        press("c");
        expect(s.value).toBe("claude");
        expect(changes).toBe(0);
        s.removeAttribute("aria-busy");

        press("c");
        expect(s.value).toBe("codex");
        expect(changes).toBe(1);
    });

    it("ui #3: pending async contextMenu cancels on Tab and outside focusin, but preserves same-key redraw replacement", async () => {
        const {body} = setupDom();
        const openSpy = vi.fn();
        vi.doMock("../../web/ui/molecules/menu.js", () => ({rowMenu: () => ({open: openSpy})}));
        const {contextMenu} = await import("../../web/ui/context.js");

        const page = document.createElement("div");
        page.className = "page";
        const row = document.createElement("div");
        row.dataset.key = "row-1";
        const btn = document.createElement("button");
        row.append(btn);
        const other = document.createElement("button");
        page.append(row,other);
        body.append(inPage(page));

        let resolveItems!: (items: {label: string; run(): void}[]) => void;
        contextMenu(row,() => new Promise(r => { resolveItems = r; }));

        const triggerKey = () => {
            const ev = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"F10",shiftKey:true});
            Object.defineProperty(ev,"target",{value:btn});
            row.dispatchEvent(ev);
        };

        // 1. Tab cancels pending async contextMenu
        btn.focus();
        triggerKey();
        document.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true}),{key:"Tab",isComposing:false,keyCode:9}));
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).not.toHaveBeenCalled();

        // 2. Outside focusin cancels pending async contextMenu
        btn.focus();
        triggerKey();
        const outEv = new Event("focusin",{bubbles:true});
        Object.defineProperty(outEv,"target",{value:other});
        document.dispatchEvent(outEv);
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).not.toHaveBeenCalled();

        // 3. Benign redraw replacing element with same data-key inside same scope keeps menu open
        btn.focus();
        triggerKey();
        row.remove();
        const replaced = document.createElement("div");
        replaced.dataset.key = "row-1";
        const replacedBtn = document.createElement("button");
        replaced.append(replacedBtn);
        page.append(replaced);
        const inEv = new Event("focusin",{bubbles:true});
        Object.defineProperty(inEv,"target",{value:replacedBtn});
        document.dispatchEvent(inEv);
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it("git #4 & #6: Branches.syncBlocked updates switch button when folder.blocked changes, and aborted Review.refresh preserves receivers/loadFailed", async () => {
        const {body} = setupDom();
        const {Branches} = await import("../../web/git/branches.js");
        const {Review} = await import("../../web/git/review.js");

        // #4: Branches.syncBlocked()
        let blocked = "Git이 이 폴더에서 아직 작업 중입니다.";
        const folder = {
            get blocked() { return blocked; },
            refs:{
                branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true},{name:"feat",ref:"refs/heads/feat",sha:"2".repeat(40),current:false}],
                remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false,
            },
            visible:true,
            scope:{project:"p",session:"s1"},
            checkout:"one",
            signal:new AbortController().signal,
        };
        const branches = new Branches({folder,drag:{join:() => undefined}} as unknown as ConstructorParameters<typeof Branches>[0]);
        body.append(inPage(branches.root));
        branches.draw();
        const switchBtn = () => inPage(branches.root).all.find(e => e.className.split(" ").includes("git-switch"));
        expect(switchBtn()?.getAttribute("aria-disabled")).toBe("true");
        // Calling syncBlocked with unchanged blocked does nothing; clearing blocked re-enables switch!
        branches.syncBlocked();
        expect(switchBtn()?.getAttribute("aria-disabled")).toBe("true");
        blocked = "";
        branches.syncBlocked();
        expect(switchBtn()?.getAttribute("aria-disabled")).toBeNull();

        // #6: Aborted Review.refresh() preserves prior receivers and loadFailed without clearing or redrawing!
        const ac = new AbortController();
        let rejectMsg!: (err: unknown) => void;
        let markCalls = 0;
        const reviewFolder = {
            visible:true,
            scope:{project:"p",session:"s1"},
            checkout:"one",
            get signal() { return ac.signal; },
        };
        const reviewGit = {
            app:{
                request:() => new Promise((_res,rej) => { rejectMsg = rej; }),
                failed:vi.fn(),
                say:vi.fn(),
            },
            folder:reviewFolder,
            compare:{mark:() => { markCalls++; }},
            history:{toChanges:vi.fn()},
        };
        const review = new Review(reviewGit as unknown as ConstructorParameters<typeof Review>[0]);
        const reviewPriv = review as unknown as {folder: string; drafts: {set(id: string, v: unknown): void; end(): void}; receivers: string[] | undefined; loadFailed: boolean};
        reviewPriv.drafts.set(reviewPriv.folder,{notes:[{version:"v",path:"a.txt",line:1,removed:false,code:"x",words:"메모"}]});
        reviewPriv.receivers = ["s1"];
        reviewPriv.loadFailed = true;
        markCalls = 0;
        const pending = review.refresh();
        ac.abort();
        rejectMsg(new Error("aborted"));
        await pending;
        expect(reviewPriv.receivers).toEqual(["s1"]);
        expect(reviewPriv.loadFailed).toBe(true);
        expect(markCalls).toBe(0);
        reviewPriv.drafts.end();
    });

    it("talk #10 & #11: wrapped() splits distinct senders/kinds and suppresses raw uds:/local_/session_ quoted IDs", async () => {
        setupDom();
        const {wrapped} = await import("../../web/talk/wrapped.js");

        // Distinct senders split into separate .talk-told blocks
        const multi = wrapped('<cross-session-message from-name="검색">첫 말</cross-session-message><cross-session-message from-name="빌드">둘째 말</cross-session-message>',"given",t => [t]);
        const multiBlocks = multi.filter(el => el.className.split(" ").includes("talk-told"));
        expect(multiBlocks).toHaveLength(2);
        expect(inPage(multiBlocks[0]).querySelector(".talk-from")?.textContent).toBe("‘검색’의 메시지");
        expect(inPage(multiBlocks[1]).querySelector(".talk-from")?.textContent).toBe("‘빌드’의 메시지");

        // Same name but different kind (cross-session vs subagent) split cleanly
        const kinds = wrapped('<cross-session-message from-name="a1">일반</cross-session-message><agent-message from="a1">보고</agent-message>',"given",t => [t]);
        const kindBlocks = kinds.filter(el => el.className.split(" ").includes("talk-told"));
        expect(kindBlocks).toHaveLength(2);
        expect(inPage(kindBlocks[0]).querySelector(".talk-from")?.textContent).toBe("‘a1’의 메시지");
        expect(inPage(kindBlocks[1]).querySelector(".talk-from")?.textContent).toBe("하위 에이전트 ‘a1’의 보고");

        // Quoted raw internal address is suppressed (no uds: leak, no empty .talk-from)
        const relaySecret = wrapped('<relay from="coordinator"><cited author="uds:12345">인용</cited><note>답</note></relay>',"given",t => [t]);
        const secretBlocks = relaySecret.filter(el => el.className.split(" ").includes("talk-told"));
        expect(secretBlocks).toHaveLength(1);
        expect(inPage(secretBlocks[0]).querySelector(".talk-from")?.textContent).toBe("총괄 대화의 메시지");
        const secretQuote = inPage(secretBlocks[0]).querySelector(".talk-quote")!;
        expect(secretQuote.querySelector(".talk-from")).toBeNull();
        expect(secretQuote.textContent).not.toContain("uds:12345");

        // Quoted human sender name is still displayed
        const relayHuman = wrapped('<relay from="coordinator"><cited author="alice">인용</cited><note>답</note></relay>',"given",t => [t]);
        const humanQuote = inPage(relayHuman[0]).querySelector(".talk-quote")!;
        expect(humanQuote.querySelector(".talk-from")?.textContent).toBe("alice");
    });

    it("dashboard #12 & #13: second pointer drag cleans up first widget drag, and boolean setting links description via aria-describedby", async () => {
        const {body} = setupDom();
        vi.doMock("../../web/dashboard/widgets.js", () => ({
            mountWidget: () => ({setVisible() {}, setScope() {}, dispose() {}}),
        }));
        const {createGrid} = await import("../../web/dashboard/grid.js");
        const {askWidget} = await import("../../web/dashboard/widget-form.js");

        const doc: DashboardDocument = {
            schemaVersion:1,id:"d1",title:"테스트",columns:12,
            widgets:[
                {id:"w1",type:"plug.flag",rect:[0,0,6,2],settings:{}},
                {id:"w2",type:"plug.flag",rect:[6,0,6,2],settings:{}},
            ],
            home:{order:["widget:w1","widget:w2"],hidden:[]},
        };
        const catalog: Catalog = {
            widgets:[{
                id:"plug.flag",title:"플래그",minimum:[3,2],available:true,
                source:{view:"v"},
                settings:[
                    {key:"auto",type:"boolean",title:"자동 실행",description:"변경 시 자동으로 실행합니다."},
                    {key:"plain",type:"boolean",title:"설명 없음"},
                ],
            }],
            automations:[],projects:[],panels:[],
        };
        const app = {} as unknown as App;
        const grid = createGrid(app,{mode:"edit"});
        body.append(inPage(grid.element));
        grid.draw(doc,catalog);

        const w1 = inPage(grid.element).all.find(e => e.dataset.id === "w1")!;
        const w2 = inPage(grid.element).all.find(e => e.dataset.id === "w2")!;
        const h1 = w1.querySelector("header")!;
        const h2 = w2.querySelector("header")!;
        const origArea = w1.style.gridArea;

        // Start drag on w1 and move it
        const down1 = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:1,clientX:10,clientY:10});
        Object.defineProperty(down1,"currentTarget",{value:h1});
        h1.dispatchEvent(down1);
        expect(w1.className.split(" ").includes("dash-moving")).toBe(true);
        const move1 = Object.assign(new Event("pointermove",{bubbles:true}),{pointerId:1,clientX:260,clientY:180});
        h1.dispatchEvent(move1);
        expect(w1.style.gridArea).not.toBe(origArea);

        // Start second drag on w2 -> w1 must lose .dash-moving and restore original gridArea!
        const down2 = Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:2,clientX:500,clientY:10});
        Object.defineProperty(down2,"currentTarget",{value:h2});
        h2.dispatchEvent(down2);
        expect(w1.className.split(" ").includes("dash-moving")).toBe(false);
        expect(w1.style.gridArea).toBe(origArea);
        expect(w2.className.split(" ").includes("dash-moving")).toBe(true);

        // dispose() during active drag cleans up .dash-moving without throwing
        grid.dispose();
        expect(w2.className.split(" ").includes("dash-moving")).toBe(false);

        // #13: askWidget links boolean description via aria-describedby (and omits when absent)
        const ac = new AbortController();
        const formPromise = askWidget(doc.widgets[0],catalog,"d1",{signal:ac.signal});
        const dlg = inPage(body.querySelector("dialog")!);
        const switches = dlg.all.filter(e => e.tag === "input" && e.getAttribute("role") === "switch");
        expect(switches).toHaveLength(2);
        const descId = switches[0].getAttribute("aria-describedby");
        expect(descId).toBeTruthy();
        expect(document.getElementById(descId!)?.textContent).toBe("변경 시 자동으로 실행합니다.");
        expect(switches[1].getAttribute("aria-describedby")).toBeNull();
        ac.abort();
        await formPromise;
    });
});
