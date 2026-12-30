import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, PanelEntry } from "../../web/app/contract.js";
import type { Store } from "../../web/app/store.js";
import type { Rows, Words } from "../../web/app/written-rows.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 2000) {
    const end = performance.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (performance.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
    }
}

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
        visibilityState:"visible",
        hasFocus:() => true,
        title:"CCC",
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
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("addEventListener",win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener",win.removeEventListener.bind(win));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());

    const enhance = (el: StandInElement): StandInElement => {
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...new Set([...names(),...m])].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        el.remove = () => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (p) {
                p.children = p.children.filter(c => c !== el);
                (el as unknown as {parent?: StandInElement}).parent = undefined;
            }
        };
        Object.assign(el.style,{
            setProperty:(k: string, v: string) => { el.style[k] = v; },
            removeProperty:(k: string) => { delete el.style[k]; },
        });
        el.focus = () => { (document as unknown as {activeElement: StandInElement}).activeElement = el; };
        return el;
    };
    enhance(body);
    enhance(htmlEl);
    const origCreate = document.createElement.bind(document);
    document.createElement = ((tag: string) => enhance(inPage(origCreate(tag)))) as typeof document.createElement;
    document.createElementNS = ((_ns: string, tag: string) => enhance(inPage(origCreate(tag)))) as typeof document.createElementNS;
    return {body,win};
}

describe("Pass 11 Wave A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("app #1: main.ts stops spinning on loose-only failed sessionList and shows sessionsFailed instead of projects spinner", async () => {
        const {body} = setupDom();
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
        vi.stubGlobal("location",{hash:"",replace:vi.fn(),reload:vi.fn()});
        vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
        vi.stubGlobal("navigator",{platform:"Win32",userAgent:"Chrome"});

        let looseListed: "loading" | "read" | "failed" = "loading";
        const storeSubs = new Set<() => void>();
        const emitStore = () => { for (const fn of storeSubs) fn(); };

        vi.doMock("../../web/app/client",() => ({tabClient:async () => "c1"}));
        vi.doMock("../../web/app/written",() => ({lookForLeft:async () => undefined,isSafe:() => true,settled:async () => undefined}));
        vi.doMock("../../web/app/written-rows",() => ({openRows:async () => ({})}));
        vi.doMock("../../web/app/connection",() => ({createConnection:() => ({
            start:async () => undefined,reachable:async () => true,isRead:() => false,online:() => true,
            onChange:() => () => undefined,request:async () => ({}),image:vi.fn(),
        })}));
        vi.doMock("../../web/app/events",() => ({createEvents:() => ({start:vi.fn(),on:() => () => undefined})}));
        vi.doMock("../../web/app/store",() => ({createStore:() => ({
            view:() => ({page:"home"}),scope:() => ({}),visits:() => 1,
            known:(id?: string) => id ? false : true,
            isFresh:() => true,ready:() => true,failing:() => false,
            projects:() => [{id:"L1",name:"임시",archived:false,loose:true,checkouts:[]}],
            project:(id?: string) => id === "L1" ? {id:"L1",name:"임시",archived:false,loose:true,checkouts:[]} : undefined,
            listed:(id?: string) => id === "L1" ? looseListed : "read",
            sessions:() => [],session:() => undefined,home:() => ({title:"홈"}),
            on:(fn: () => void) => { storeSubs.add(fn); return () => { storeSubs.delete(fn); }; },
            show:vi.fn(),load:vi.fn(async () => undefined),loadOptions:vi.fn(async () => undefined),
        })}));
        vi.doMock("../../web/app/theme",() => ({startTheme:() => undefined}));
        vi.doMock("../../web/app/questions",() => ({ask:vi.fn(),prepare:async () => undefined}));
        vi.doMock("../../web/app/attend",() => ({attend:() => () => undefined,everySession:() => []}));
        vi.doMock("../../web/app/sidebar",() => ({createSidebar:() => ({root:document.createElement("aside"),notices:vi.fn(),attention:vi.fn(),waiting:vi.fn()})}));
        vi.doMock("../../web/app/panels",() => ({panels:[{id:"home",title:"홈",entry:"page",load:async () => ({mount:() => ({setVisible() {},dispose() {}})})}] as unknown as PanelEntry[],staysDark:new Set()}));
        vi.doMock("../../web/app/workspace",() => ({workspacePanels:[]}));
        vi.doMock("../../web/home/switch",() => ({mountSwitch:() => ({root:document.createElement("div"),show:vi.fn()})}));

        try {
            await import("../../web/app/main.js");
            const welcome = body.querySelector(".empty")!;
            expect(welcome.hidden).toBe(false);
            // While L1's sessionList is still loading, welcome shows the loading spinner.
            expect(welcome.textContent).toContain("프로젝트를 불러오는 중");
            expect(welcome.querySelector(".ui-loading")).not.toBeNull();

            // Once L1's sessionList fails, welcome must stop spinning and show the session-list failure text (never stuck spinner or wrong "이 프로젝트를 찾을 수 없습니다").
            looseListed = "failed";
            emitStore();
            expect(welcome.hidden).toBe(false);
            expect(welcome.querySelector(".ui-loading")).toBeNull();
            expect(welcome.textContent).toBe("세션 목록을 읽지 못했습니다. 자동으로 다시 읽습니다.");
        } finally {
            for (const m of ["../../web/app/client","../../web/app/written","../../web/app/written-rows","../../web/app/connection",
                "../../web/app/events","../../web/app/store","../../web/app/theme","../../web/app/questions","../../web/app/attend",
                "../../web/app/sidebar","../../web/app/panels","../../web/app/workspace","../../web/home/switch"]) vi.doUnmock(m);
        }
    });

    it("app #2: written.ts releases claimed keys when atomic IDB claim() rejects so drafts recover on reopen", async () => {
        vi.doMock("../../web/app/client",() => ({openTabs:async () => ["tab-b"]}));
        try {
            const written = await import("../../web/app/written.js");
            const row: Words = {key:"gone 1",client:"tab-a",at:10,text:JSON.stringify(["task t1",JSON.stringify("미저장 초안")])};
            let failClaim = true;
            const makeRows = (): Rows => ({
                all:async () => [row],
                put:async () => undefined,
                claim:async (_client,rows) => {
                    if (failClaim) { failClaim = false; throw new DOMException("aborted","AbortError"); }
                    return [...rows];
                },
                close:vi.fn(),
            });

            // 1) Initial lookForLeft discovers closed-tab draft row.
            await written.lookForLeft("tab-b",async () => makeRows());
            // 2) First claim fails atomically (IDB AbortError) -> must drop row from claimed set!
            await written.claim("task t1");
            expect(written.take("task t1")).toEqual([]);

            // 3) Window regains focus -> lookForLeft reopens IDB and sees the un-claimed row again!
            await written.lookForLeft("tab-b",async () => makeRows());
            const recovered = await written.fetched("task t1");
            expect(recovered).toEqual(["미저장 초안"]);
        } finally {
            vi.doUnmock("../../web/app/client");
        }
    });

    it("app #3: attention.ts avoids offline 3s /probe loops, stops permanent refusals, backs off transient failures, and retries on reconnect", async () => {
        vi.useFakeTimers();
        setupDom();
        vi.stubGlobal("BroadcastChannel",class {
            onmessage: ((e: {data: unknown}) => void) | null = null;
            postMessage() {}
        });
        vi.stubGlobal("Notification",Object.assign(function Notification() {},{permission:"denied"}));
        vi.stubGlobal("navigator",{locks:{query:async () => ({held:[]}),request:async () => undefined}});

        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const connListeners = new Set<(c: {online: boolean; replaced: boolean; outdated: boolean; missing: boolean}) => void>();
        let isOnline = true;
        setPage({connection:{
            online:() => isOnline,
            onChange:(fn: (c: {online: boolean; replaced: boolean; outdated: boolean; missing: boolean}) => void) => {
                connListeners.add(fn);
                return () => { connListeners.delete(fn); };
            },
        }} as never);
        const setOnline = (next: boolean) => {
            isOnline = next;
            for (const fn of connListeners) fn({online:next,replaced:false,outdated:false,missing:false});
        };

        const storeListeners: (() => void)[] = [];
        const all = new Map<string,unknown>();
        let nextError: unknown;
        const calls: string[] = [];
        const app = {request:vi.fn(async (_action: string, params: {session: string}) => {
            calls.push(params.session);
            if (nextError !== undefined) throw nextError;
            return {};
        })} as unknown as App;
        const store = {
            projects:() => [{id:"p",name:"shop",archived:false}],
            project:() => ({name:"shop"}),
            sessions:() => [...all.values()],
            session:(_p: string, id: string) => all.get(id),
            view:() => ({project:"p",session:"s1"}),
            show:vi.fn(),
            on(fn: () => void) { storeListeners.push(fn); return () => undefined; },
        };
        const emitStore = () => { for (const fn of storeListeners) fn(); };

        const {createAttention} = await import("../../web/app/attention.js");

        // 1) Offline failure must NOT spin a 3s retry loop, must NOT fire on focus while offline, and MUST retry immediately on reconnect!
        nextError = new RequestError("offline","끊김",undefined,{kind:"outside"});
        all.set("s1",{id:"s1",project:"p",title:"s1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:100}});
        createAttention(app,store as unknown as Store);
        await Promise.resolve();
        await Promise.resolve();
        expect(calls).toEqual(["s1"]);

        isOnline = false;
        await vi.advanceTimersByTimeAsync(30_000);
        window.dispatchEvent(new Event("focus"));
        emitStore();
        await Promise.resolve();
        expect(calls).toEqual(["s1"]);

        nextError = undefined;
        setOnline(true);
        await Promise.resolve();
        expect(calls).toEqual(["s1","s1"]);

        // 2) Permanent refusal (not-found / state) must NOT retry in a 3s loop!
        calls.length = 0;
        nextError = new RequestError("not-found","없음",undefined,{kind:"state"});
        all.set("s1",{id:"s1",project:"p",title:"s1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:200}});
        emitStore();
        await Promise.resolve();
        await Promise.resolve();
        expect(calls).toEqual(["s1"]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(calls).toEqual(["s1"]);

        // 3) Transient busy failure backs off exponentially (3s, 6s, 12s, 24s) and stops after maxRetries (4 retries = 5 total attempts)!
        calls.length = 0;
        nextError = new RequestError("busy","바쁨",undefined,{kind:"state"});
        all.set("s1",{id:"s1",project:"p",title:"s1",source:"ccc",state:"running",refs:{runtime:"claude"},activity:{state:"ready",since:300}});
        emitStore();
        await Promise.resolve();
        await Promise.resolve();
        expect(calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls).toHaveLength(2); // 6s backoff not elapsed yet
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(12_000);
        expect(calls).toHaveLength(4);
        await vi.advanceTimersByTimeAsync(24_000);
        expect(calls).toHaveLength(5);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(calls).toHaveLength(5); // capped at maxRetries=4, no infinite loop!
    });

    it("sessions #5: workWords() separates running and waiting counts and sessionRow/workToggle expose spaced accessible names", async () => {
        setupDom();
        const {sessionRow,workWords} = await import("../../web/sessions/parts/session.js");
        const {workToggle} = await import("../../web/sessions/parts/work.js");

        const parts = workWords({running:2,waiting:1});
        expect(parts).toContain(" ");

        const session = {id:"s1",project:"p",title:"작업방",state:"running",source:"ccc",refs:{runtime:"claude"}} as never;
        const rows = sessionRow(session,{depth:0,work:{running:2,waiting:1},project:"p",open:vi.fn(),rename:vi.fn(),openWork:vi.fn()});
        expect(rows).toHaveLength(2);
        const below = rows[1] as unknown as StandInElement & {ariaLabel: string};
        expect(below.textContent).toBe("하위 작업 2 답변 필요 1");
        expect(below.ariaLabel).toBe("작업방, 하위 작업 2, 답변 필요 1");

        const toggle = workToggle({running:2,waiting:1},false,vi.fn()) as unknown as StandInElement;
        expect(toggle.textContent).toContain("하위 작업 2 답변 필요 1");
        await settle();
    });
});
