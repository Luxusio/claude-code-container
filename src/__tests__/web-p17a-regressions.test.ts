import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { RequestError } from "../../web/app/contract.js";
import { continued } from "../../web/app/drafts.js";
import type { Page } from "../../web/app/page.js";
import type { Preview } from "../git/domain/model.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,35));
const byAll = (root: HTMLElement) => (root as unknown as StandInElement).all;

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:0,clientWidth:1000,selectionStart:0,selectionEnd:0});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {checkValidity: () => boolean}).checkValidity = () => true;
        (el as unknown as {validity: {badInput: boolean}}).validity = {badInput:false};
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
            if (sel === "input:not([type=checkbox],[type=radio],[type=file]),textarea,select") {
                if (el.tag === "textarea" || el.tag === "select") return true;
                if (el.tag === "input") return !["checkbox","radio","file"].includes((el as unknown as {type?: string}).type ?? "text");
                return false;
            }
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === "[inert]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if ((cur as unknown as {inert?: boolean}).inert || cur.hasAttribute("inert")) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".dash-code>textarea") {
                return el.all.filter(c => c.tag === "textarea" && ((c as unknown as {parent?: StandInElement}).parent?.className.split(" ").includes("dash-code") ?? false));
            }
            if (sel === ".dash-code>div") {
                return el.all.filter(c => c.tag === "div" && ((c as unknown as {parent?: StandInElement}).parent?.className.split(" ").includes("dash-code") ?? false));
            }
            if (sel.startsWith(':scope>[data-id="')) {
                const id = sel.slice(':scope>[data-id="'.length,-2);
                return el.children.filter((c): c is StandInElement => typeof c !== "string" && c.dataset.id === id);
            }
            if (sel === "input,select,button,summary") return el.all.filter(c => ["input","select","button","summary"].includes(c.tag));
            if (sel === ".plugin-projects,.plugin-files,.plugin-output") {
                return el.all.filter(c => ["plugin-projects","plugin-files","plugin-output"].some(cls => c.className.split(" ").includes(cls)));
            }
            if (sel === "[data-key]") return el.all.filter(c => c.dataset.key !== undefined);
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        if (el.tag === "input" && !(el as unknown as {type?: string}).type) (el as unknown as {type: string}).type = "text";
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open",oldState:"closed"});
            el.dispatchEvent(before);
            if (before.defaultPrevented) { (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false; return; }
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
    const docEvents = new EventTarget();
    const winTarget = new EventTarget();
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
    vi.stubGlobal("HTMLIFrameElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("getComputedStyle",() => ({colorScheme:"dark",fontFamily:"sans-serif",overflow:"",overflowY:"",overflowX:"",getPropertyValue:() => ""}));
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("window",Object.assign(winTarget,{
        innerWidth:1280,
        innerHeight:800,
        setTimeout:globalThis.setTimeout.bind(globalThis),
        clearTimeout:globalThis.clearTimeout.bind(globalThis),
        open:vi.fn(),
    }));
    return {body};
}

describe("Pass 17 Wave 1 regressions", () => {
    beforeEach(() => { setupDom(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("git #1: askAuthor guards Enter against key repeat and concurrent in-flight gitAuthor calls", async () => {
        const {openSheet} = await import("../../web/git/sheet.js");
        let resolveAuthor!: () => void, rejectAuthor!: (e: unknown) => void;
        let authorCalls = 0;
        const host = {
            about:"/w",
            preview:async () => ({ids:{},facts:{},warnings:[],blocked:{code:"no-author",message:"이름이 없습니다"}}) as unknown as Preview,
            run:async () => ({state:"done"}),
            allow:async () => undefined,
            author:() => {
                authorCalls++;
                return new Promise<void>((res,rej) => { resolveAuthor = res; rejectAuthor = rej; });
            },
            diff:async () => [],
            after:async () => undefined,
            failed:vi.fn(),
        };
        const sheet = openSheet(host as never,{title:"커밋",action:"커밋",request:() => ({kind:"commit",message:"hi"})});
        await settle();
        const authorBox = inPage(document.body).all.find(e => e.className === "git-author")!;
        const inputs = authorBox.querySelectorAll("input");
        (inputs[0] as unknown as HTMLInputElement).value = "Kim";
        (inputs[1] as unknown as HTMLInputElement).value = "kim@example.com";
        const fireEnter = (repeat: boolean) => {
            const ev = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter",repeat,isComposing:false,keyCode:13});
            Object.defineProperty(ev,"target",{value:inputs[0]});
            authorBox.dispatchEvent(ev);
            return ev;
        };
        // Repeat Enter must preventDefault and NOT invoke host.author.
        const rep = fireEnter(true);
        expect(rep.defaultPrevented).toBe(true);
        expect(authorCalls).toBe(0);
        // First non-repeat Enter starts host.author; second concurrent Enter is ignored.
        fireEnter(false);
        fireEnter(false);
        expect(authorCalls).toBe(1);
        // Failure resets saving so user can retry with Enter.
        rejectAuthor(new RequestError("offline","offline",{},{kind:"outside"}));
        await settle();
        fireEnter(false);
        expect(authorCalls).toBe(2);
        resolveAuthor();
        await settle();
        sheet.close();
    });

    it("git #2 & #4: createMenu suppresses background open while modal dialog is active and tracks opener scroll container", async () => {
        const {createMenu} = await import("../../web/git/menu.js");
        const scroller = inPage(document.createElement("div"));
        const anchor = inPage(document.createElement("button"));
        scroller.append(anchor);
        document.body.append(scroller as unknown as Node);
        const modal = inPage(document.createElement("dialog")) as StandInElement & {showModal: () => void; close: () => void};
        const insideBtn = inPage(document.createElement("button"));
        modal.append(insideBtn);
        document.body.append(modal as unknown as Node);

        const m = createMenu();
        // #2: Modal open -> opening menu on background anchor is suppressed.
        modal.showModal();
        m.open(anchor as unknown as HTMLElement,[{label:"항목",run:() => undefined}]);
        expect(inPage(document.body).querySelectorAll(".ui-menu:popover-open")).toHaveLength(0);
        // Opening menu on element inside modal still works!
        m.open(insideBtn as unknown as HTMLElement,[{label:"모달 항목",run:() => undefined}]);
        expect(inPage(document.body).querySelectorAll(".ui-menu:popover-open")).toHaveLength(1);
        modal.close();

        // #4: Scrolling ancestor of `at` closes menu even when activeElement was document.body!
        (document as unknown as {activeElement: unknown}).activeElement = document.body;
        m.open(anchor as unknown as HTMLElement,[{label:"복구 항목",run:() => undefined}]);
        expect(inPage(document.body).querySelectorAll(".ui-menu:popover-open")).toHaveLength(1);
        const scrollEv = new Event("scroll");
        Object.defineProperty(scrollEv,"target",{value:scroller});
        document.dispatchEvent(scrollEv);
        expect(inPage(document.body).querySelectorAll(".ui-menu:popover-open")).toHaveLength(0);
        m.close();
    });

    it("git #3: multi-select copy-path clipboard failure announces all selected paths", async () => {
        const {Changes} = await import("../../web/git/changes.js");
        const said: string[] = [];
        let openedItems: {label: string; run(): unknown}[] = [];
        const rows = [
            {id:"unstageda.txt",seen:"1",path:"a.txt",code:"M",layer:"unstaged"},
            {id:"unstagedb.txt",seen:"1",path:"b.txt",code:"M",layer:"unstaged"},
        ];
        const git = {
            full:true,
            folder:{status:{changes:rows,conflicts:0,truncated:false},changes:2,blocked:"",locked:() => false,checkout:"c1"},
            compare:{showsRow:() => false,openRow:vi.fn()},
            stashes:{create:vi.fn(),takeBack:vi.fn()},
            message:{say:(t: string) => said.push(t)},
            menu:(_at: HTMLElement, items: {label: string; run(): unknown}[]) => { openedItems = items; },
        };
        const writeText = vi.fn(() => Promise.reject(new Error("denied")));
        vi.stubGlobal("navigator",{clipboard:{writeText}});
        const changes = new Changes(git as never);
        changes.draw();
        // Pick both rows via private set and trigger right-click menu on first row.
        (changes as unknown as {picked: Set<string>}).picked.add("unstageda.txt");
        (changes as unknown as {picked: Set<string>}).picked.add("unstagedb.txt");
        (changes as unknown as {menu(r: unknown, at: HTMLElement): void}).menu(rows[0],document.createElement("div"));
        const copyItem = openedItems.find(i => i.label === "경로 복사")!;
        await copyItem.run();
        expect(writeText).toHaveBeenCalledWith("a.txt\nb.txt");
        expect(said).toEqual(["a.txt\nb.txt"]);
        changes.dispose();
    });

    it("dashboard #5, #8, #9, #10: code textarea sizing, read-only scheme aria-description, non-object JSON error, and dirty() flush", async () => {
        const css = readFileSync(resolve(process.cwd(),"web/dashboard/panel.css"),"utf8");
        const rule = /\.dash-code>textarea\{([^}]+)\}/.exec(css)?.[1] ?? "";
        expect(rule).toContain("min-height:260px");
        expect(rule).toContain("max-height:none");
        expect(rule).toContain("field-sizing:fixed");

        // #8: createScheme omits aria-description when read-only and includes it when editable.
        const {createScheme} = await import("../../web/dashboard/scheme.js");
        const layoutDoc = {schemaVersion:1 as const,id:"l1",root:{tabs:["session"]}};
        const ro = createScheme(new Map([["session","대화"]]));
        ro.draw(layoutDoc);
        const roChip = byAll(ro.element).find(e => e.className.includes("dash-chip"))!;
        expect(roChip.getAttribute("aria-description")).toBeNull();
        const rw = createScheme(new Map([["session","대화"]]),() => undefined);
        rw.draw(layoutDoc);
        const rwChip = byAll(rw.element).find(e => e.className.includes("dash-chip"))!;
        expect(rwChip.getAttribute("aria-description")).toContain("화살표");

        // #5, #9, #10: dashboard code view minHeight reset, non-object JSON single error, and dirty() flushing UI immediately.
        const {mount} = await import("../../web/dashboard/panel.js");
        const dashDoc = {schemaVersion:1 as const,id:"one",title:"홈",columns:12,widgets:[]};
        const app: Partial<App> = {
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
            change:vi.fn(async () => ({value:{},told:false})) as unknown as App["change"],
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") return {items:[{id:"one",revision:1,builtin:false,doc:dashDoc}],selected:"one",standard:dashDoc};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                return {};
            }) as unknown as App["request"],
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mount(root as unknown as HTMLElement,app as App,{});
        panel.setVisible(true);
        await settle();
        const codeBtn = root.all.find(e => e.tag === "button" && e.textContent === "코드")!;
        codeBtn.press();
        await settle();
        const ta = root.querySelector(".dash-code>textarea") as unknown as HTMLTextAreaElement;
        expect(ta.style.minHeight).toBe("");
        // Type non-object JSON `[]` and immediately invoke dirty() BEFORE 250ms debounce fires!
        ta.value = "[]";
        (ta as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        expect(panel.dirty?.()).toBe(true);
        // #10: problem list is immediately updated by dirty()!
        const problemText = root.querySelector(".dash-code>div")!.textContent;
        expect(problemText).toContain("중괄호로 시작하는 설정이어야 합니다.");
        // #9: must NOT emit spurious ID mismatch error for non-object JSON!
        expect(problemText).not.toContain("ID는 여기서 바꿀 수 없습니다");
        panel.dispose();
    });

    it("dashboard #7: settings-file import button returns Promise for aria-busy and deduplicates clicks", async () => {
        const {mount} = await import("../../web/dashboard/review.js");
        let resolveCatalog!: (v: unknown) => void;
        let catalogCalls = 0;
        const app: Partial<App> = {
            failed:vi.fn(),
            say:vi.fn(),
            request:vi.fn(() => {
                catalogCalls++;
                return new Promise(r => { resolveCatalog = r; });
            }) as unknown as App["request"],
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mount(root as unknown as HTMLElement,app as App);
        const importBtn = root.all.find(e => e.tag === "button" && e.textContent === "파일 가져오기")!;
        importBtn.press();
        importBtn.press();
        expect(catalogCalls).toBe(1);
        expect(importBtn.getAttribute("aria-busy")).toBe("true");
        panel.dispose();
        resolveCatalog({widgets:[],automations:[],projects:[],panels:[]});
        await settle();
    });

    it("plugins #11, #12, #15, #16, #17: preserves targeted updates across composition, guards hidden pack/refresh, links boolean description, and sets tabIndex=0 on scrollable outputs/files", async () => {
        const {mount} = await import("../../web/plugins/panel.js");
        let rejectList: ((e: unknown) => void) | undefined;
        let resolveFiles: ((v: unknown) => void) | undefined;
        let resolveEnable: ((v: unknown) => void) | undefined;
        const makePlugin = (id: string, name: string, more: Record<string,unknown> = {}) => ({
            id,name,description:"",follow:true,active:"r1",state:"running",projects:["p0"],source:{type:"folder",path:"/" + id},
            versions:[{revision:"r1",version:"1.0.0",at:1,approved:true,ran:true,added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]}],
            settings:[],contributions:[],output:"out-" + id,inUse:0,omitted:[],doubtful:[],...more,
        });
        const baseList = {
            shipped:[],builtin:[],projects:[{id:"p0",name:"가게"}],
            plugins:[
                makePlugin("a","알파"),
                makePlugin("b","베타",{
                    settings:[
                        {key:"flag",title:"켜기 옵션",type:"boolean",value:false,description:"불리언 설명"},
                        {key:"lbl",title:"이름",type:"text",value:"초기"},
                    ],
                    problem:{code:"crashed",message:"오류",at:1,output:"err-out"},
                    waiting:{revision:"r2",version:"2.0.0",at:2,approved:false,ran:false,from:"1.0.0",base:"r1",files:[{path:"a.js",change:"added",doubtful:false}],added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]},
                }),
            ],
        };
        let listCount = 0;
        const app: Partial<App> = {
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            confirm:vi.fn(async () => true),
            change:vi.fn(async ({run}: {run(send: App["request"]): Promise<unknown>}) => {
                const value = await run((() => new Promise(r => { resolveEnable = r; })) as unknown as App["request"]);
                return {value,told:false};
            }) as unknown as App["change"],
            request:vi.fn((action: string) => {
                if (action === "pluginList") {
                    listCount++;
                    if (listCount === 1) return Promise.resolve(baseList);
                    return new Promise((_res,rej) => { rejectList = rej; });
                }
                if (action === "pluginFiles") return new Promise(res => { resolveFiles = res; });
                return Promise.resolve({});
            }) as unknown as App["request"],
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mount(root as unknown as HTMLElement,app as App,{project:"p0"});
        panel.setVisible(true);
        await settle();

        // #16: boolean setting description linked via aria-describedby.
        const boolInput = root.all.find(e => e.tag === "input" && (e as unknown as HTMLInputElement).name === "b/flag")!;
        const descId = boolInput.getAttribute("aria-describedby");
        expect(descId).toBeTruthy();
        const descEl = root.all.find(e => (e as unknown as HTMLElement).id === descId);
        expect(descEl?.textContent).toBe("불리언 설명");

        // #17: scrollable .plugin-output <pre> and .plugin-files <ul> have tabIndex === 0.
        const outputs = root.all.filter(e => e.className.split(" ").includes("plugin-output"));
        expect(outputs.length).toBeGreaterThanOrEqual(2);
        for (const out of outputs) expect((out as unknown as HTMLElement).tabIndex).toBe(0);
        const fileLists = root.all.filter(e => e.className.split(" ").includes("plugin-files"));
        expect(fileLists.length).toBeGreaterThanOrEqual(1);
        for (const ul of fileLists) expect((ul as unknown as HTMLElement).tabIndex).toBe(0);

        // #11: composition in Plugin B while Plugin A act() completes -> compositionend updates A without clobbering B!
        const cardList = root.all.find(e => e.className === "plugin-list")!;
        const bInput = root.all.find(e => e.tag === "input" && (e as unknown as HTMLInputElement).name === "b/lbl")!;
        bInput.focus();
        cardList.dispatchEvent(new Event("compositionstart",{bubbles:true}));
        const aDisable = root.all.find(e => e.dataset.id === "a")!.all.find(e => e.tag === "button" && e.textContent === "끄기")!;
        aDisable.press();
        const updatedList = {
            ...baseList,
            plugins:[
                makePlugin("a","알파",{state:"disabled"}),
                makePlugin("b","베타 변경됨",{settings:baseList.plugins[1].settings}),
            ],
        };
        resolveEnable!(updatedList);
        await settle();
        // End composition while focus stays inside bInput -> Plugin A updates to 켜기, Plugin B keeps exact bInput node and old heading until blur!
        cardList.dispatchEvent(new Event("compositionend",{bubbles:true}));
        await settle();
        expect(root.all.find(e => e.dataset.id === "a")!.textContent).toContain("켜기");
        expect(root.all.find(e => e.dataset.id === "b")!.querySelectorAll("h3")[0].textContent).toBe("베타");
        expect(root.all.find(e => e.tag === "input" && (e as unknown as HTMLInputElement).name === "b/lbl")).toBe(bInput);
        // Blurring bInput flushes deferred Plugin B update.
        (bInput as unknown as {blur(): void}).blur();
        cardList.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle();
        expect(root.all.find(e => e.dataset.id === "b")!.querySelectorAll("h3")[0].textContent).toBe("베타 변경됨");

        // #12 & #15: hide panel while pluginFiles and pluginList are in flight -> neither opens dialog nor renders stale error!
        const packBtn = root.all.find(e => e.dataset.id === "a")!.all.find(e => e.tag === "button" && e.textContent === "파일로 저장")!;
        packBtn.press();
        await settle();
        panel.setVisible(false);
        expect(resolveFiles).toBeTypeOf("function");
        expect(rejectList).toBeTypeOf("function");
        resolveFiles!({files:[{path:"plugin.json",size:10,doubtful:false}]});
        rejectList!(new RequestError("offline","offline",{},{kind:"outside"}));
        await settle();
        expect(inPage(document.body).querySelectorAll("dialog:modal")).toHaveLength(0);
        expect(root.all.filter(e => e.className.split(" ").includes("ui-notice")).length).toBe(0);
        panel.dispose();
    });

    it("plugins #14: pluginView ignores hidden pluginOpen settlement without tearing down or locking stopped state", async () => {
        const {mountPluginView} = await import("../../web/plugins/view.js");
        let openCalls = 0;
        let rejectOpen!: (e: unknown) => void;
        const said: string[] = [];
        const app: Partial<App> = {
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:(t: string) => said.push(t),
            open:vi.fn(),
            confirm:vi.fn(async () => false),
            request:vi.fn((action: string) => {
                if (action === "pluginList") return Promise.resolve({plugins:[{id:"notes",state:"running",active:"v1"}]});
                if (action === "pluginOpen") {
                    openCalls++;
                    return new Promise((_,rej) => { rejectOpen = rej; });
                }
                return Promise.resolve({});
            }) as unknown as App["request"],
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mountPluginView(root as unknown as HTMLElement,app as App,{plugin:"notes",view:"main",title:"메모"},{project:"p0"});
        panel.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        // Hide while pluginOpen is in flight, then reject with crashed -> must NOT render failed notice or latch stopped=true!
        panel.setVisible(false);
        rejectOpen(new RequestError("crashed","중단됨",{},{kind:"state"}));
        await settle();
        expect(root.all.filter(e => e.className === "panel-failed")).toHaveLength(0);
        expect(said).toEqual([]);
        // Re-showing MUST retry pluginOpen cleanly (not stuck behind stopped=true)!
        panel.setVisible(true);
        await settle();
        expect(openCalls).toBe(2);
        panel.dispose();
    });

    it("messages #18, #19, #20, #21: trims sent payloads, clears moved drafts after continued() without clobbering joined choice, closes all select popovers on hide, and sets tabIndex=0 on .msgs-body", async () => {
        const {mount} = await import("../../web/messages/panel.js");
        const {setPage} = await import("../../web/app/page.js");
        const listed = [
            {id:"p17-s1",title:"세션 1",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}},
            {id:"p17-s2",title:"세션 2",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}},
            {id:"p17-j1",title:"조인 1",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}},
            {id:"p17-j2",title:"조인 2",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}},
            {id:"p17-c1",title:"자식 1",state:"exited",refs:{runtime:"codex"},agent:{phase:"completed",job:true,queued:0}},
        ];
        setPage({store:{on:() => () => undefined,projects:() => [],session:(_p: string, id: string) => listed.find(s => s.id === id)}} as unknown as Page);
        const sentPayloads: {action: string; params: Record<string,unknown>}[] = [];
        const pendingResolvers: (() => void)[] = [];
        const app: Partial<App> = {
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            change:vi.fn(async ({run}: {run(send: App["request"]): Promise<unknown>}) => {
                const value = await run(((action: string, params: Record<string,unknown>) => {
                    sentPayloads.push({action,params});
                    return new Promise<void>(r => { pendingResolvers.push(r); });
                }) as unknown as App["request"]);
                return {value,told:false};
            }) as unknown as App["change"],
            request:vi.fn(async (action: string, params: {session?: string}) => {
                if (action === "messageList") {
                    return {
                        session:{id:params.session,receives:true,queued:0,delegates:false,parentMissing:false},
                        others:[{id:"p17-c1",receives:false,linked:false,relation:"child"}],
                        elsewhere:[],
                        messages:[{id:"m1",from:"operator",to:params.session,state:"received",at:1,text:"긴 본문"}],
                    };
                }
                if (action === "delegateResult") return {result:"완료 결과"};
                return {};
            }) as unknown as App["request"],
        };
        const root = inPage(document.createElement("div"));
        document.body.append(root as unknown as Node);
        const panel = mount(root as unknown as HTMLElement,app as App,{project:"p",session:"p17-s1"});
        panel.setVisible(true);
        await settle();

        // #21: message .msgs-body and child result .msgs-body both have tabIndex === 0.
        const resultBtn = root.all.find(e => e.tag === "button" && e.textContent === "결과")!;
        resultBtn.press();
        await settle();
        const bodies = root.all.filter(e => e.className === "msgs-body");
        expect(bodies).toHaveLength(2);
        for (const b of bodies) expect((b as unknown as HTMLElement).tabIndex).toBe(0);

        // #18 & #19: padded 8192-char message sends trimmed 8192 chars, and clears moved draft after continued("p17-s1", "p17-s2")!
        const msgBox = root.all.find(e => e.tag === "textarea" && (e as unknown as HTMLElement).ariaLabel === "보낼 메시지") as unknown as HTMLTextAreaElement;
        const sendBtn = root.all.find(e => e.tag === "button" && e.textContent === "보내기")!;
        const exactMax = "a".repeat(8192);
        msgBox.value = "  " + exactMax + "  ";
        (msgBox as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        expect(sendBtn.getAttribute("aria-disabled")).toBeNull();
        sendBtn.press();
        await settle();
        expect(sentPayloads[0].action).toBe("messageSend");
        expect(sentPayloads[0].params.text).toBe(exactMax);
        // Session continues from p17-s1 -> p17-s2 while messageSend is in flight!
        continued("p17-s1","p17-s2");
        panel.setScope!({project:"p",session:"p17-s2"});
        await settle();
        expect(msgBox.value).toBe("  " + exactMax + "  ");
        pendingResolvers.shift()!();
        await settle();
        expect(msgBox.value).toBe("");
        expect(panel.dirty?.()).toBe(false);

        // #19 Cold-Eyes: joined draft choice protection — p17-j1 starts delegateStart with claude/job while p17-j2 already started with codex/terminal; continued("p17-j1","p17-j2") + p17-j1 resolving must NOT wipe p17-j2's choice!
        const taskBox = root.all.find(e => e.tag === "textarea" && (e as unknown as HTMLElement).ariaLabel === "자식 세션이 할 일") as unknown as HTMLTextAreaElement;
        const startBtn = root.all.find(e => e.tag === "button" && e.textContent === "자식 만들기")!;
        const runtimeSel = root.all.find(e => e.tag === "button" && (e as unknown as HTMLElement).ariaLabel === "도구")! as unknown as HTMLButtonElement & {value: string};
        const modeSel = root.all.find(e => e.tag === "button" && (e as unknown as HTMLElement).ariaLabel === "방식")! as unknown as HTMLButtonElement & {value: string};
        panel.setScope!({project:"p",session:"p17-j1"});
        await settle();
        taskBox.value = "첫 작업";
        (taskBox as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        startBtn.press();
        await settle();
        panel.setScope!({project:"p",session:"p17-j2"});
        await settle();
        runtimeSel.value = "codex";
        modeSel.value = "terminal";
        taskBox.value = "둘째 작업";
        (taskBox as unknown as StandInElement).dispatchEvent(new Event("input",{bubbles:true}));
        startBtn.press();
        await settle();
        continued("p17-j1","p17-j2");
        await settle();
        // Resolve p17-j1's delegateStart first -> p17-j2's choice (codex/terminal) must stay intact!
        pendingResolvers.shift()!();
        await settle();
        panel.setScope!({project:"p",session:"p17-s2"});
        await settle();
        panel.setScope!({project:"p",session:"p17-j2"});
        await settle();
        expect(runtimeSel.value).toBe("codex");
        expect(modeSel.value).toBe("terminal");
        expect(taskBox.value).toBe("첫 작업\n\n둘째 작업");
        // Resolve p17-j2's delegateStart cleanly.
        pendingResolvers.shift()!();
        await settle();

        // #20: setVisible(false) closes ALL 4 open select popovers (peer, runtime, mode, place)!
        for (const label of ["연결할 세션","도구","방식","실행 위치"]) {
            panel.setVisible(true);
            await settle();
            const selBtn = root.all.find(e => e.tag === "button" && (e as unknown as HTMLElement).ariaLabel === label)!;
            const selList = (selBtn as unknown as {popoverTargetElement: StandInElement & {showPopover(): void}}).popoverTargetElement;
            selList.showPopover();
            selBtn.setAttribute("aria-expanded","true");
            expect(selList.matches(":popover-open")).toBe(true);
            panel.setVisible(false);
            expect(selList.matches(":popover-open")).toBe(false);
            expect(selBtn.getAttribute("aria-expanded")).toBe("false");
        }
        panel.dispose();
    });
});
