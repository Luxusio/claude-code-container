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

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:0,selectionStart:0,selectionEnd:0});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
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
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === "[data-entry]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.dataset.entry !== undefined) return cur;
                }
                return null;
            }
            if (sel === ".auto-group-of") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("auto-group-of")) return cur;
                }
                return null;
            }
            if (sel === "[data-key]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.dataset.key !== undefined) return cur;
                }
                return null;
            }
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
            if (sel === "input,textarea") return el.all.filter(c => c.tag === "input" || c.tag === "textarea");
            if (sel === "[data-key]") return el.all.filter(c => c.dataset.key !== undefined);
            return origQsa(sel);
        };
        if (el.tag === "input" && !(el as unknown as {type?: string}).type) (el as unknown as {type: string}).type = "text";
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
        const origRemove = el.remove.bind(el);
        el.remove = () => {
            if (document.activeElement && el.contains(document.activeElement)) {
                (document as unknown as {activeElement: unknown}).activeElement = body;
            }
            origRemove();
        };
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
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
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

describe("Pass 16 Wave C regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.doUnmock("../../web/home/homes");
        vi.doUnmock("../../web/automation/condition");
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("threads #1, #2 & #3 (threads/view.ts): resetMain guards failed/stale refresh, ensureRead(fresh) enforces readDone advance & dispose abort, and applyRead refreshes at.seen", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {createProjectTalk} = await import("../../web/threads/view.js");

        const proj = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        let threadReads: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        let sayCalls: Record<string,unknown>[] = [];
        const app = {
            request:vi.fn((action: string, params?: {wait?: number}, signal?: AbortSignal) => {
                if (action === "threadRead") return new Promise((resolve,reject) => { threadReads.push({resolve,reject}); });
                if (action === "threadReset") return Promise.resolve({});
                if (action === "threadSay") {
                    sayCalls.push((params ?? {}) as Record<string,unknown>);
                    if (sayCalls.length === 1) return Promise.reject(new RequestError("changed","바뀜",undefined,{kind:"state"}));
                    return Promise.resolve({session:"s-new",project:"p1"});
                }
                if (action === "threadTalk") return Promise.resolve({entries:[]});
                if (action === "talkRead") return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","취소")),{once:true}); });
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

        // #1: Gone Codex main -> click "새 대화 시작" -> threadReset succeeds but trailing threadRead fails -> MUST NOT stick at.tool = "codex"!
        threadReads.shift()!.resolve({
            main:{conversation:"cv-gone",tool:"codex",runs:false,gone:true},
            turns:1,stopped:false,most:3,
            threads:[{id:"s-tmp",session:"s-tmp",title:"원래 제목",tool:"claude",at:1,state:"resting",runs:false}],
            decisions:[],
        });
        await settle();
        const resetBtn = byAll(pt.root).find(e => e.tag === "button" && e.textContent.trim() === "새 대화 시작") as unknown as HTMLButtonElement;
        expect(resetBtn).toBeTruthy();
        click(resetBtn);
        await settle();
        expect(threadReads.length).toBeGreaterThanOrEqual(1);
        threadReads.shift()!.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle();
        // Now next read shows a Claude main -> picker MUST show "claude" (at.tool was NOT pinned to "codex" on failed refresh!)
        pt.setVisible(false);
        pt.setVisible(true);
        await settle();
        threadReads.shift()!.resolve({
            main:{session:"s-cl",conversation:"cv-cl",tool:"claude",runs:true},
            turns:1,stopped:false,most:3,
            threads:[{id:"th-real",session:"s-tmp",title:"바뀐 제목",tool:"claude",at:2,state:"resting",runs:false}],
            decisions:[],
        });
        await settle();
        const mainPicker = byAll(byClass(pt.root,"thread-main")!).find(e => e.className.includes("ui-select")) as unknown as {value: string};
        expect(mainPicker.value).toBe("claude");

        // #3: Open thread th-real (resting), write a draft so it stays open when removed, then threadRead updates its title & removes it -> at.seen has the fresh "최신 스레드 제목"!
        const rowBtn = byAll(pt.root).find(e => e.dataset.thread === "th-real") as unknown as HTMLButtonElement;
        expect(rowBtn).toBeTruthy();
        click(rowBtn);
        await settle();
        const besideTa = byAll(byClass(pt.root,"thread-open")!).find(e => e.tag === "textarea") as unknown as HTMLTextAreaElement;
        besideTa.value = "남긴 초안";
        besideTa.dispatchEvent(new Event("input",{bubbles:true}));
        pt.setVisible(false);
        pt.setVisible(true);
        await settle();
        threadReads.shift()!.resolve({
            main:{session:"s-cl",conversation:"cv-cl",tool:"claude",runs:true},
            turns:1,stopped:false,most:3,
            threads:[{id:"th-real",session:"s-tmp",title:"최신 스레드 제목",tool:"claude",at:3,state:"resting",runs:false}],
            decisions:[],
        });
        await settle();
        pt.setVisible(false);
        pt.setVisible(true);
        await settle();
        threadReads.shift()!.resolve({
            main:{session:"s-cl",conversation:"cv-cl",tool:"claude",runs:true},
            turns:1,stopped:false,most:3,
            threads:[],
            decisions:[],
        });
        await settle();
        expect(byClass(pt.root,"thread-head")!.textContent).toContain("최신 스레드 제목");
        pt.dispose();

        // #2: ensureRead(of, true) skips stale pre-call readDone & rejects immediately on dispose()!
        const reads2: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        let sayCount2 = 0;
        let rejectSay!: (e: unknown) => void;
        const app2 = {
            request:vi.fn((action: string, _p?: object, signal?: AbortSignal) => {
                if (action === "threadRead") return new Promise((resolve,reject) => { reads2.push({resolve,reject}); });
                if (action === "threadSay") {
                    sayCount2++;
                    if (sayCount2 === 1) return new Promise((_,reject) => { rejectSay = reject; });
                    return Promise.resolve({session:"s-fresh",project:"p1"});
                }
                if (action === "talkRead") return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","취소")),{once:true}); });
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
            store:{projects:() => [proj],project:() => proj,sessions:() => [],session:() => undefined,options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined} as never,
            connection:{online:() => true,onChange:() => () => undefined} as never,
        } as never);
        const pt2 = createProjectTalk(app2 as unknown as App,() => document.createElement("div"));
        document.body.append(pt2.root);
        pt2.setVisible(true);
        pt2.show(proj as never,true);
        await settle();
        reads2.shift()!.resolve({main:undefined,turns:0,stopped:false,most:3,threads:[],decisions:[]});
        await settle();
        // Send message -> hide panel while threadSay is in-flight -> reject with "main-changed" -> triggers ensureRead(of, true)!
        const mainTa = byAll(byClass(pt2.root,"thread-main")!).find(e => e.tag === "textarea") as unknown as HTMLTextAreaElement;
        mainTa.value = "신선한 읽기 확인";
        mainTa.dispatchEvent(new Event("input",{bubbles:true}));
        click(byClass(byClass(pt2.root,"thread-main")!,"talk-send")!);
        await settle();
        expect(sayCount2).toBe(1);
        pt2.setVisible(false);
        rejectSay(new RequestError("main-changed","바뀜",undefined,{kind:"state"}));
        await settle();
        // ensureRead(of, true) fired a fresh threadRead (#1) even though pre-call readDone was already 1
        expect(reads2.length).toBe(1);
        // Dispose while fresh ensureRead is pending -> must NOT leak or loop!
        pt2.dispose();
        reads2.shift()!.resolve({main:{session:"s-new",tool:"claude",runs:true},turns:1,stopped:false,most:3,threads:[],decisions:[]});
        await settle();
        expect(sayCount2).toBe(1);
    });

    it("home #1 (home/tiles.ts): replacing a focused tile sets restored=true so post-loop fallback does not clobber async back(tile, at)", async () => {
        setupDom();
        let readyResolve!: () => void;
        let widgetMountCount = 0;
        vi.doMock("../../web/app/host",() => ({
            createHost:(entry: {id?: string}, root: HTMLElement) => {
                if (entry.id === "home-assistant") {
                    return {ready:Promise.resolve(),setScope:vi.fn(),setVisible:vi.fn(),dirty:() => false,dispose:vi.fn()};
                }
                if (entry.id === "home-widget:w0") {
                    return {ready:Promise.resolve(),setScope:vi.fn(),setVisible:vi.fn(),dirty:() => false,dispose:vi.fn()};
                }
                widgetMountCount++;
                const n = widgetMountCount;
                const btn = document.createElement("button");
                btn.dataset.key = "keep-me";
                btn.textContent = "버튼 " + n;
                root.append(btn);
                const ready = n === 1 ? Promise.resolve() : new Promise<void>(r => { readyResolve = r; });
                return {ready,setScope:vi.fn(),setVisible:vi.fn(),dirty:() => false,dispose:vi.fn()};
            },
        }));
        vi.doMock("../../web/home/homes",() => {
            let currentDoc = {
                schemaVersion:1,id:"h1",title:"홈",columns:12,
                widgets:[{id:"w1",type:"ccc.usage",rect:[0,0,6,3],settings:{label:"v1"}}],
                home:{order:["widget:w1"],hidden:["assistant","notices","work","todo","plan","reviews","issues"]},
            };
            const listeners = new Set<() => void>();
            return {
                homes:() => ({
                    current:() => ({id:"h1",doc:currentDoc,revision:1}),
                    all:() => [{id:"h1",doc:currentDoc,revision:1}],
                    key:() => "h1",
                    shows:() => true,
                    settings:() => currentDoc.home,
                    editor:vi.fn(),
                    offer:vi.fn(),
                    lock:vi.fn(),
                    load:async () => undefined,
                    on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
                    setDoc:(next: typeof currentDoc) => { currentDoc = next; for (const fn of listeners) fn(); },
                }),
            };
        });
        const {setPage} = await import("../../web/app/page.js");
        const {homes} = await import("../../web/home/homes.js");
        const {mount} = await import("../../web/home/tiles.js");
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardCatalog") return {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
                if (action === "appletList") return {applets:[]};
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);

        const view = mount(root,app as unknown as App,{});
        view.setVisible(true);
        await settle();

        const firstBtn = byKey(root,"keep-me")!;
        expect(firstBtn).toBeTruthy();
        firstBtn.focus();
        expect(document.activeElement).toBe(firstBtn);

        // Mutate widget settings AND reorder another ready tile into slot 0 while w1 is focused & its new host.ready is pending!
        // Without restored=true, post-loop fallback back(next=w0, undefined) resolves immediately and steals focus before w1's async back(tile, at)!
        (homes() as unknown as {setDoc: (d: unknown) => void}).setDoc({
            schemaVersion:1,id:"h1",title:"홈",columns:12,
            widgets:[
                {id:"w0",type:"ccc.usage",rect:[0,0,6,3],settings:{label:"other"}},
                {id:"w1",type:"ccc.usage",rect:[6,0,6,3],settings:{label:"v2"}},
            ],
            home:{order:["widget:w0","widget:w1"],hidden:["assistant","notices","work","todo","plan","reviews","issues"]},
        });
        await settle();
        // Now resolve host.ready #2 -> focus MUST land on the exact [data-key="keep-me"] button (not tile container from fallback back(next, undefined))!
        readyResolve();
        await settle();
        expect((document.activeElement as unknown as StandInElement).dataset.key).toBe("keep-me");
        expect(document.activeElement?.textContent).toBe("버튼 2");
        view.dispose();
        vi.doUnmock("../../web/app/host");
        vi.doUnmock("../../web/home/homes");
    });

    it("assistant #1 & #2 (assistant/entry.ts & panel.ts): offer enforces 500-char wish limit, ignores untouched synthetic input, and cancels IME cleanly with remote draft", async () => {
        setupDom();
        const {draw} = await import("../../web/assistant/entry.js");
        const {createTexts} = await import("../../web/app/drafts.js");

        const written = createTexts("p16c-offer");
        const setSpy = vi.spyOn(written,"set");
        const longText = "가".repeat(501);
        const card = draw({id:"off-1",kind:"offer",at:1,text:longText,before:[{at:1,text:"a"}]} as never,{isLast:true,busy:false},{
            open:vi.fn(),again:vi.fn(),answer:vi.fn(),decide:vi.fn(),automation:vi.fn(),resume:vi.fn(),next:() => false,written,
        });
        const makeBtn = byAll(card).find(e => e.tag === "button" && e.textContent.trim() === "자동화로 만들기")!;
        expect(makeBtn.getAttribute("aria-disabled")).toBe("true");

        const okCard = draw({id:"off-2",kind:"offer",at:2,text:"매일 요약",before:[{at:1,text:"a"}]} as never,{isLast:true,busy:false},{
            open:vi.fn(),again:vi.fn(),answer:vi.fn(),decide:vi.fn(),automation:vi.fn(),resume:vi.fn(),next:() => false,written,
        });
        const ta = byAll(okCard).find(e => e.tag === "textarea") as unknown as HTMLTextAreaElement;
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        expect(setSpy).not.toHaveBeenCalled();
        expect(written.known("off-2")).toBeUndefined();
        written.end();

        // #2: IME cancel on untouched offer card during remote draft does NOT concatenate default text
        const {leaveValue} = await import("../../web/app/written.js");
        const {setPage} = await import("../../web/app/page.js");
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "assistantRead") {
                    return {
                        agreed:true,
                        status:{state:"idle"},
                        working:0,
                        missed:{done:0,attention:0,questions:0,answers:0},
                        entries:[{id:"o1",kind:"offer",at:1,text:"매일 요약",before:[{at:1,text:"a"}]}],
                        more:false,work:{},rules:{},
                    };
                }
                if (action === "projectList") return {projects:[]};
                return {};
            }),
            onEvents:() => () => undefined,
            change:vi.fn(),
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);
        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountAssistant(root,app as unknown as App);
        panel.setVisible(true);
        await settle();

        const editBtn = byAll(root).find(e => e.tag === "button" && e.textContent.trim() === "고치기") as unknown as HTMLButtonElement;
        expect(editBtn).toBeTruthy();
        click(editBtn);
        const offerTa = byAll(root).find(e => e.tag === "textarea" && !e.hidden && (e as unknown as HTMLTextAreaElement).value === "매일 요약") as unknown as HTMLTextAreaElement;
        expect(offerTa).toBeTruthy();
        expect(offerTa.value).toBe("매일 요약");

        // Cancel IME without remote change -> does NOT dirty panel
        offerTa.dispatchEvent(new Event("compositionstart",{bubbles:true}));
        offerTa.dispatchEvent(new Event("compositionend",{bubbles:true}));
        expect(panel.dirty?.()).toBe(false);

        // Start IME on untouched offer -> remote draft arrives -> cancel IME -> adopts remote draft verbatim (NO "\n\n매일 요약"!)
        offerTa.dispatchEvent(new Event("compositionstart",{bubbles:true}));
        leaveValue("assistant-answer o1","주간 보고");
        offerTa.dispatchEvent(new Event("compositionend",{bubbles:true}));
        expect(offerTa.value).toBe("주간 보고");
        panel.dispose();
    });

    it("applet #1 (applet/make.ts): mountMaking buttons scope data-key by session id", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mountMaking} = await import("../../web/applet/make.js");

        const app = {
            request:vi.fn(async () => ({state:"completed",draft:{name:"앱",icon:"spark",project:"p1",runtime:"claude",work:{task:"일"},inputs:[]}})),
            onEvents:() => () => undefined,
            change:vi.fn(),
            failed:vi.fn(),
            select:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{options:() => ({defaultTool:"claude",missing:[]}),on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const r1 = document.createElement("div"), r2 = document.createElement("div");
        document.body.append(r1,r2);
        const p1 = mountMaking(r1,app as unknown as App,{project:"p1",session:"s1",text:"하나"},{replace:vi.fn(),remove:vi.fn()});
        const p2 = mountMaking(r2,app as unknown as App,{project:"p1",session:"s2",text:"둘"},{replace:vi.fn(),remove:vi.fn()});
        p1.setVisible(true);
        p2.setVisible(true);
        await settle();

        expect(byKey(r1,"making:s1:add")).toBeTruthy();
        expect(byKey(r1,"making:s1:drop")).toBeTruthy();
        expect(byKey(r1,"making:s1:edit")).toBeTruthy();
        expect(byKey(r2,"making:s2:add")).toBeTruthy();
        expect(byKey(r2,"making:s2:drop")).toBeTruthy();
        expect(byKey(r1,"drop")).toBeUndefined();
        p1.dispose();
        p2.dispose();
    });

    it("boards #1 (boards/form.ts): saving an existing board whose widget was deleted rejects with not-found instead of recreating it", async () => {
        setupDom();
        let savedDoc: {widgets: {id: string}[]} = {widgets:[]};
        vi.doMock("../../web/home/homes",() => ({
            homes:() => ({
                current:() => ({id:"home-1"}),
                save:async (_send: unknown, mutate: (doc: {columns: number; widgets: {id: string; type: string}[]}) => unknown) => {
                    savedDoc = mutate({columns:12,widgets:[]}) as typeof savedDoc;
                    return savedDoc;
                },
            }),
        }));
        const {setPage} = await import("../../web/app/page.js");
        const {editBoard} = await import("../../web/boards/form.js");

        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://a.atlassian.net",token:true,tracks:true}],kinds:[],watches:[],limit:3,mapping:{solutionField:"fixVersions",cycleField:"labels",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]},revision:1,records:[]};
                if (action === "dashboardCatalog") return {automations:[{id:"a1",title:"자동화",enabled:true}],projects:[],widgets:[]};
                if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
                return {};
            }),
            change:vi.fn(async (opts: {run: (s: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => ({
                value:await opts.run(async <R>() => ({} as R)),told:false,
            })),
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            confirm:vi.fn(async () => false),
        };
        setPage({app:app as unknown as App,store:{on:() => () => undefined} as never} as never);

        const done = editBoard(app as unknown as App,{id:"issues-1",type:"ccc.issues",automationId:"a1",rect:[0,0,6,4],settings:{connection:"c1",query:"assignee = currentUser()"}} as never,"home-1");
        await settle();

        const dlg = openDialogs()[0]!;
        expect(dlg).toBeTruthy();
        byAll(dlg as unknown as HTMLElement).find(e => e.tag === "form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();

        expect(savedDoc.widgets.length).toBe(0);
        expect(dlg.textContent).toContain("이 위젯은 그 사이 삭제되었습니다");
        (dlg as unknown as HTMLDialogElement).close();
        await done;
    });

    it("tasks #1 & #2 (tasks/item.ts & tasks/panel.ts): item deduplicates changed file paths, and list create dialog aborts on dispose and passes project scope + shown:true", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const {mount} = await import("../../web/tasks/panel.js");

        const changeOpts: {of?: unknown; shown?: () => boolean}[] = [];
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "taskList") return {tasks:[{id:"t1",project:"p1",title:"일1",changed:100,session:"s1",steps:[],shown:{state:"doing"}}],unread:[]};
                if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
                if (action === "taskRead") return {task:{id:"t1",project:"p1",title:"일1",revision:1,session:"s1",steps:[],pieces:[],log:[],changed:100,shown:{state:"doing"}}};
                if (action === "boardOf") return {};
                if (action === "sessionList") return {sessions:[{id:"s1",project:"p1",source:"ccc",state:"running",refs:{runtime:"claude",cwdRef:"c1"}}]};
                if (action === "gitStatus") return {changes:[{path:"src/a.ts"},{path:"src/a.ts"},{path:"src/b.ts"}]};
                if (action === "liveList") return {screens:[]};
                if (action === "inboxList") return {notices:[]};
                return {};
            }),
            change:vi.fn(async (opts: {of?: unknown; shown?: () => boolean; run: (s: <R>(a: string, p?: object) => Promise<R>) => Promise<unknown>}) => {
                changeOpts.push({of:opts.of,shown:opts.shown});
                return {value:await opts.run(async <R>() => ({} as R)),told:false};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
        };
        setPage({app:app as unknown as App,store:{projects:() => [{id:"p1",name:"가게"}],on:() => () => undefined} as never,connection:{online:() => true,onChange:() => () => undefined} as never} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mount(root,app as unknown as App,{});
        panel.setVisible(true);
        await settle();

        const addBtn = byAll(root).find(e => e.tag === "button" && e.textContent.includes("작업 추가")) as unknown as HTMLButtonElement;
        click(addBtn);
        await settle();
        const dlg = openDialogs()[0]!;
        const titleInput = byAll(dlg as unknown as HTMLElement).find(e => e.tag === "input") as unknown as HTMLInputElement;
        titleInput.value = "새 작업";
        titleInput.dispatchEvent(new Event("input",{bubbles:true}));
        byAll(dlg as unknown as HTMLElement).find(e => e.tag === "form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle();
        expect(changeOpts.at(-1)?.of).toEqual({project:"p1"});
        expect(changeOpts.at(-1)?.shown?.()).toBe(true);

        panel.setScope?.({task:"t1"});
        await settle();
        const aMatches = root.textContent.match(/src\/a\.ts/g) ?? [];
        expect(aMatches.length).toBe(1);
        expect(root.textContent).toContain("src/b.ts");

        panel.setScope?.({});
        await settle();
        click(addBtn);
        await settle();
        expect(openDialogs().length).toBe(1);
        panel.dispose();
        expect(openDialogs().length).toBe(0);
    });

    it("automation #1 & #2 (automation/flow.ts & blocks.ts): strips 〔〕 on whole-step wording tokens and defers AI judge mutation until block insertion", async () => {
        setupDom();
        const {wording} = await import("../../web/automation/blocks.js");
        const step = {id:"s1",type:"session.delegate",title:"〔특수〕 작업",input:{}};
        const def = {version:1,trigger:{type:"manual"},steps:[step]} as never;
        const catalog = {operations:[{id:"session.delegate",title:"작업",effect:"write",input:{},output:{}}],triggers:[]} as never;
        const w = wording([{path:"steps.s1",label:"작업",schema:{type:"object"}}],def,catalog);
        const shown = w.shown("결과: {{steps.s1}}");
        expect(shown).toBe("결과: 〔특수 작업〕");
        expect(w.stored(shown)).toBe("결과: {{steps.s1}}");

        vi.doMock("../../web/automation/condition",() => ({
            askCondition:vi.fn(async () => ({phrase:"오류가 있으면",when:[]})),
        }));
        const {flowView} = await import("../../web/automation/flow.js");
        const draft = {
            version:1,
            trigger:{type:"manual"},
            steps:[{id:"s1",type:"session.delegate",title:"분석",input:{runtime:"claude",environment:"local",prompt:"분석해"}}],
        };
        const work = {draft,project:"p1",problems:[],formats:new Map()} as {draft: typeof draft; project: string; problems: unknown[]; formats: Map<unknown,string>};
        const keepSpy = vi.fn();
        const bar = document.createElement("div");
        const view = flowView(work as never,bar,{
            catalog:{
                triggers:[{id:"manual",title:"직접 시작",output:{}}],
                operations:[
                    {id:"session.delegate",title:"AI 작업",effect:"write",input:{properties:{prompt:{type:"string"}}},output:{}},
                    {id:"delay",title:"기다리기",effect:"read",input:{properties:{minutes:{type:"number"}}},output:{}},
                ],
            } as never,
            choices:() => ({profiles:[],connections:[],repositories:[]}) as never,
            projects:[{id:"p1",name:"가게"}] as never,
            title:() => "테스트",
            lacks:() => undefined,
            crew:() => ({runtime:"claude",environment:"local"}),
            keep:keepSpy,
            moved:vi.fn(),
            skills:vi.fn(async () => []),
            open:vi.fn(),
            failed:vi.fn(),
            calm:fn => fn(),
            advanced:vi.fn(),
            preview:vi.fn(),
            history:vi.fn(),
            attempt:vi.fn(async () => undefined),
            apply:vi.fn(async () => undefined),
            ran:() => false,
        });
        document.body.append(view.root);

        // Add pending AI-judgement condition -> draft step s1.input.fields is NOT mutated yet and 0 keeps!
        const adderBtn = byKey(view.root,"add-steps")!;
        const adderPop = adderBtn.popoverTargetElement as unknown as StandInElement & {showPopover(): void};
        adderPop.showPopover();
        click(byAll(adderPop as unknown as HTMLElement).find(e => e.tag === "button" && e.textContent.includes("조건")) as unknown as HTMLButtonElement);
        await settle();

        expect(view.root.textContent).toContain("오류가 있으면");
        expect((draft.steps[0].input as Record<string,unknown>).fields).toBeUndefined();
        expect(keepSpy).toHaveBeenCalledTimes(0);

        // Deleting judge step drops pending AI condition; undo restores BOTH judge step and pending AI condition!
        const stepMenuBtn = byAll(view.root).find(e => e.tag === "button" && e.getAttribute("aria-label")?.includes("메뉴")) as unknown as HTMLButtonElement;
        const stepMenuPop = stepMenuBtn.popoverTargetElement as unknown as StandInElement & {showPopover(): void};
        stepMenuPop.showPopover();
        click(byAll(stepMenuPop as unknown as HTMLElement).find(e => e.tag === "button" && e.textContent.trim() === "지우기") as unknown as HTMLButtonElement);
        await settle();
        expect(view.root.textContent).not.toContain("오류가 있으면");
        const undoBtn = byAll(document.body).find(e => e.tag === "button" && e.textContent.trim() === "되돌리기") as unknown as HTMLButtonElement;
        expect(undoBtn).toBeTruthy();
        click(undoBtn);
        await settle();
        expect(view.root.textContent).toContain("오류가 있으면");
        expect((work.draft.steps[0].input as Record<string,unknown>).fields).toBeUndefined();

        // Clicking "조건 지우기" removes pending condition with 0 additional keeps and 0 draft mutations!
        const keepsBeforeClear = keepSpy.mock.calls.length;
        const removeCond = byAll(view.root).find(e => e.tag === "button" && e.getAttribute("aria-label") === "오류가 있으면 조건 지우기") as unknown as HTMLButtonElement;
        click(removeCond);
        await settle();
        expect(view.root.textContent).not.toContain("오류가 있으면");
        expect(keepSpy).toHaveBeenCalledTimes(keepsBeforeClear);
        expect((work.draft.steps[0].input as Record<string,unknown>).fields).toBeUndefined();

        // Re-add condition -> insert first block inside pending condition -> materializes judge fields & group!
        const adderBtn2 = byKey(view.root,"add-steps")!;
        (adderBtn2.popoverTargetElement as unknown as {showPopover(): void}).showPopover();
        click(byAll(adderBtn2.popoverTargetElement as HTMLElement).find(e => e.tag === "button" && e.textContent.includes("조건")) as unknown as HTMLButtonElement);
        await settle();
        const waitAdder = byKey(view.root,"add-steps-waiting")!;
        (waitAdder.popoverTargetElement as unknown as {showPopover(): void}).showPopover();
        click(byAll(waitAdder.popoverTargetElement as HTMLElement).find(e => e.tag === "button" && e.textContent.includes("기다리기")) as unknown as HTMLButtonElement);
        await settle();

        expect(Array.isArray((work.draft.steps[0].input as Record<string,unknown>).fields)).toBe(true);
        expect(work.draft.steps.length).toBe(2);
        expect(keepSpy).toHaveBeenCalledTimes(keepsBeforeClear + 1);
        view.dispose();
    });

    it("integrations #1 (integrations/mapping.ts): failed integrationRepositories suppresses redraw storms, skips deleted projects, and retries on explicit action", async () => {
        setupDom();
        const {mappingView} = await import("../../web/integrations/mapping.js");

        let repoCalls = 0;
        let failRepo = true;
        let lastAgain: (() => unknown) | undefined;
        const projects = [{id:"p1",name:"가게",checkouts:[]},{id:"p2",name:"작업",checkouts:[]}];
        const host = {
            alive:() => true,
            projects:() => projects,
            request:vi.fn(async (action: string, params?: {project?: string}) => {
                if (action === "integrationRepositories") {
                    repoCalls++;
                    if (failRepo) throw new Error("repo fail");
                    return {repositories:[{id:"r1",name:params?.project + "-repo"}],fork:true};
                }
                return {};
            }),
            act:vi.fn(async (run: () => Promise<unknown>, opts?: {again?: () => unknown}) => {
                lastAgain = opts?.again;
                try { return await run(); } catch { return undefined; }
            }),
            carryOut:vi.fn(),
            reload:vi.fn(),
            wrong:vi.fn(),
        };
        const view = mappingView(host as never);
        document.body.append(view.element);
        view.update({
            revision:1,
            connections:[],
            watches:[],
            mapping:{
                solutionField:"fixVersions",
                cycleField:"labels",
                profile:"default",
                solutions:[
                    {id:"sol1",name:"S1",match:["1.*"],project:"p1",repositories:[]},
                    {id:"sol-gone",name:"Gone",match:["2.*"],project:"p-deleted",repositories:[]},
                ],
            },
        } as never,false);
        await settle();

        expect(repoCalls).toBe(1);
        click(byKey(view.element,"add-solution"));
        await settle();
        expect(repoCalls).toBe(1);

        failRepo = false;
        await lastAgain?.();
        await settle();
        expect(repoCalls).toBe(2);
    });
});
