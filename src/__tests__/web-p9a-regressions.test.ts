import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App, type PanelEntry, type Scope } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 1500) {
    const end = Date.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (Date.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
    }
}

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const docListenerCounts = new Map<string,number>();
    const origAdd = docEvents.addEventListener.bind(docEvents);
    const origRemove = docEvents.removeEventListener.bind(docEvents);
    const addSpy = vi.fn((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        docListenerCounts.set(type,(docListenerCounts.get(type) ?? 0) + 1);
        const signal = typeof opts === "object" && opts ? opts.signal : undefined;
        if (signal) signal.addEventListener("abort",() => { docListenerCounts.set(type,Math.max(0,(docListenerCounts.get(type) ?? 1) - 1)); },{once:true});
        origAdd(type,listener,opts);
    });
    const removeSpy = vi.fn((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
        docListenerCounts.set(type,Math.max(0,(docListenerCounts.get(type) ?? 1) - 1));
        origRemove(type,listener,opts);
    });
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:addSpy,
        removeEventListener:removeSpy,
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
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("MutationObserver",class {
        observe() {}
        disconnect() {}
    });
    vi.stubGlobal("ResizeObserver",class {
        observe() {}
        disconnect() {}
    });
    const win = Object.assign(new EventTarget(),{setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),innerWidth:1000,innerHeight:800});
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
        Object.defineProperty(el,"scrollWidth",{get:() => 10,configurable:true});
        Object.defineProperty(el,"clientWidth",{get:() => 10,configurable:true});
        (el as unknown as {value: string}).value = "";
        (el as unknown as {inert: boolean}).inert = false;
        (el as unknown as {open: boolean}).open = false;
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:10,top:10,right:50,bottom:30,width:40,height:20,x:10,y:10,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => { el.setAttribute("data-popover-open","1"); };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { el.removeAttribute("data-popover-open"); };
        (el as unknown as {showModal: () => void}).showModal = () => {
            (el as unknown as {open: boolean}).open = true;
            el.setAttribute("open","");
            el.setAttribute("data-modal","1");
        };
        (el as unknown as {close: () => void}).close = () => {
            (el as unknown as {open: boolean}).open = false;
            el.removeAttribute("open");
            el.removeAttribute("data-modal");
            el.dispatchEvent(new Event("close"));
        };
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
            el.children.unshift(...nodes);
        };
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => {
            if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(el,ev);
            return res;
        };
        (el as unknown as {click: () => void}).click = () => {
            const ev = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            if (!ev.defaultPrevented && el.tag === "button" && (el as unknown as {type?: string}).type === "submit") {
                let cur: StandInElement | undefined = el;
                while (cur) {
                    if (cur.tag === "form") { cur.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); break; }
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
            }
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => sel.split(",").map(s => s.trim()).some(part => {
            if (part === ":popover-open") return el.getAttribute("data-popover-open") === "1";
            if (part === ":focus-visible") return (document.activeElement as unknown) === el;
            if (part === "dialog[open]") return el.tag === "dialog" && el.getAttribute("open") !== null;
            if (part === "dialog:modal") return el.tag === "dialog" && el.getAttribute("data-modal") === "1";
            if (part === "button:focus-visible") return el.tag === "button" && (document.activeElement as unknown) === el;
            if (part === ".ui-menu:popover-open") return el.className.split(/\s+/).includes("ui-menu") && el.getAttribute("data-popover-open") === "1";
            if (part === "[data-tip]") return el.dataset.tip !== undefined;
            if (part === ".term-screen" || part === ".cm-editor" || part === ".live-keys") return false;
            if (part.startsWith(".")) return el.className.split(/\s+/).includes(part.slice(1));
            const attrMatch = /^([a-z0-9-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(part);
            if (attrMatch) {
                const [,tag,attr,val] = attrMatch;
                if (tag && el.tag !== tag) return false;
                return val === undefined ? el.hasAttribute(attr) : el.getAttribute(attr) === val;
            }
            return el.tag === part || origMatches(part);
        });
        el.closest = (sel: string): StandInElement | null => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.matches(sel)) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return null;
        };
        el.querySelectorAll = (sel: string) => {
            const found: StandInElement[] = [];
            const walk = (node: StandInElement) => {
                for (const c of node.children) if (c instanceof StandInElement) {
                    if (c.matches(sel)) found.push(c);
                    walk(c);
                }
            };
            walk(el);
            return found;
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        return el;
    };
    enhance(body);
    enhance(htmlEl);
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    const baseCreateNS = document.createElementNS;
    vi.spyOn(document,"createElementNS").mockImplementation(((ns: string, tag: string) => enhance(baseCreateNS(ns,tag) as unknown as StandInElement) as unknown as Element) as typeof document.createElementNS);
    return {body,win,docListenerCounts};
}

describe("Pass-9 Wave P9-A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("ui #2: blocked iconButton keeps blocked-reason tooltip across hover + focusin + child pointerover", async () => {
        const {body} = setupDom();
        const {iconButton,setButton} = await import("../../web/ui/atoms/button.js");
        const btn = iconButton("plus","추가",() => undefined);
        body.append(inPage(btn));

        // 1) Hover while enabled -> sets tip.ts internal `over = btn`
        const pointerOver = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:20,clientY:20});
        Object.defineProperty(pointerOver,"target",{value:btn});
        document.dispatchEvent(pointerOver);

        // 2) Dynamically block button, then keyboard-focus it (focus fires before focusin)
        setButton(btn,{blocked:"지금은 막혀 있습니다."});
        btn.focus();
        btn.dispatchEvent(new Event("focus"));
        const focusIn = new Event("focusin",{bubbles:true});
        Object.defineProperty(focusIn,"target",{value:btn});
        document.dispatchEvent(focusIn);

        const tip = body.querySelector(".ui-tip");
        expect(tip).toBeTruthy();
        expect(tip!.matches(":popover-open")).toBe(true);
        expect(tip!.textContent).toBe("추가\n지금은 막혀 있습니다.");

        // 3) Moving pointer onto child <svg> inside blocked button must NOT hide blocked-reason tip
        const svg = btn.children[0];
        const childOver = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:22,clientY:22});
        Object.defineProperty(childOver,"target",{value:svg});
        document.dispatchEvent(childOver);
        expect(tip!.matches(":popover-open")).toBe(true);
        expect(tip!.textContent).toBe("추가\n지금은 막혀 있습니다.");

        // 4) Cold-Eyes #6: tabbing to blocked B cancels pending hover timer on enabled A AND clears stale `over`, so hovering A again opens A's tip!
        vi.useFakeTimers();
        try {
            const btnA = iconButton("copy","복사",() => undefined);
            body.append(inPage(btnA));
            const overA = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:40,clientY:40});
            Object.defineProperty(overA,"target",{value:btnA});
            document.dispatchEvent(overA);
            // Tab to blocked `btn` before A's hover timer fires:
            btn.focus();
            btn.dispatchEvent(new Event("focus"));
            const focusInB = new Event("focusin",{bubbles:true});
            Object.defineProperty(focusInB,"target",{value:btn});
            document.dispatchEvent(focusInB);
            vi.advanceTimersByTime(700);
            expect(tip!.textContent).toBe("추가\n지금은 막혀 있습니다.");
            // Hover A again -> must not be swallowed by stale `over === btnA`:
            const overA2 = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:41,clientY:40});
            Object.defineProperty(overA2,"target",{value:btnA});
            document.dispatchEvent(overA2);
            vi.advanceTimersByTime(700);
            expect(tip!.matches(":popover-open")).toBe(true);
            expect(tip!.textContent).toBe("복사");
        } finally {
            vi.useRealTimers();
        }
    });

    it("ui #3: form() clears sendingNow tooltip when submit fails after Escape or backdrop press", async () => {
        const {body} = setupDom();
        const {form} = await import("../../web/ui/organisms/form.js");
        let rejectSubmit!: (e: Error) => void;
        const done = form({
            title:"확인 양식",
            about:"test-form",
            action:"저장",
            body:[],
            submit:() => new Promise((_,rej) => { rejectSubmit = rej; }),
            failed:() => undefined,
        });
        await settle();
        const dlg = body.querySelector("dialog")!;
        const save = dlg.querySelectorAll("button").find(b => b.textContent === "저장")! as unknown as {click(): void};
        save.click();
        await settle();
        expect(dlg.getAttribute("closedby")).toBe("none");

        // Trigger sendingNow tooltip via cancel event (Escape while submitting)
        dlg.dispatchEvent(new Event("cancel",{cancelable:true}));
        const tip = body.querySelector(".ui-tip")!;
        expect(tip.matches(":popover-open")).toBe(true);
        expect(tip.textContent).toContain("끝날 때까지");

        // Reject submit -> sending(false) hides sendingNow tip anchored to accept/box
        rejectSubmit(new Error("boom"));
        await settle();
        expect(tip.matches(":popover-open")).toBe(false);
        expect(dlg.getAttribute("closedby")).toBeNull();

        // Also verify backdrop click sendingNow tip clears on failure
        save.click();
        await settle();
        const pdown = Object.assign(new Event("pointerdown",{bubbles:true}),{clientX:0,clientY:0,button:0});
        Object.defineProperty(pdown,"target",{value:dlg});
        dlg.dispatchEvent(pdown);
        const click = Object.assign(new Event("click",{bubbles:true}),{clientX:0,clientY:0});
        Object.defineProperty(click,"target",{value:dlg});
        dlg.dispatchEvent(click);
        expect(tip.matches(":popover-open")).toBe(true);
        rejectSubmit(new Error("boom2"));
        await settle();
        expect(tip.matches(":popover-open")).toBe(false);

        (dlg as unknown as {close(): void}).close();
        await done;
    });

    it("ui #4: deferred async contextMenu cancels on Escape and pointerdown and removes capture listeners even on rejection", async () => {
        const {body,docListenerCounts} = setupDom();
        const openSpy = vi.fn();
        vi.doMock("../../web/ui/molecules/menu",() => ({rowMenu:() => ({open:openSpy})}));
        const {contextMenu} = await import("../../web/ui/context.js");

        let resolveItems!: (v: {label: string; run(): void}[]) => void;
        let rejectItems!: (e: Error) => void;
        const host = inPage(document.createElement("div"));
        const btn = inPage(document.createElement("button"));
        host.append(btn);
        body.append(host);
        contextMenu(host as unknown as HTMLElement,() => new Promise((res,rej) => {
            resolveItems = res;
            rejectItems = rej;
        }));

        const trigger = () => {
            const ev = Object.assign(new Event("contextmenu",{bubbles:true,cancelable:true}),{clientX:30,clientY:30});
            Object.defineProperty(ev,"target",{value:btn});
            host.dispatchEvent(ev);
        };

        // 1) Escape cancels pending async contextMenu and removes both capture listeners
        const baseKey = docListenerCounts.get("keydown") ?? 0;
        const basePtr = docListenerCounts.get("pointerdown") ?? 0;
        trigger();
        expect(docListenerCounts.get("keydown")).toBe(baseKey + 1);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr + 1);
        document.dispatchEvent(Object.assign(new Event("keydown"),{key:"Escape",isComposing:false,keyCode:27}));
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).not.toHaveBeenCalled();
        expect(docListenerCounts.get("keydown")).toBe(baseKey);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr);

        // 2) pointerdown elsewhere cancels pending async contextMenu and removes both capture listeners
        trigger();
        expect(docListenerCounts.get("keydown")).toBe(baseKey + 1);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr + 1);
        document.dispatchEvent(new Event("pointerdown"));
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).not.toHaveBeenCalled();
        expect(docListenerCounts.get("keydown")).toBe(baseKey);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr);

        // 3) Normal completion also cleans up both capture listeners cleanly
        trigger();
        expect(docListenerCounts.get("keydown")).toBe(baseKey + 1);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr + 1);
        resolveItems([{label:"항목",run:() => undefined}]);
        await settle();
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(docListenerCounts.get("keydown")).toBe(baseKey);
        expect(docListenerCounts.get("pointerdown")).toBe(basePtr);

        // 4) Rejection also runs finally cleanup and removes both capture listeners (intercept unhandledRejection cleanly)
        const existingRejection = process.listeners("unhandledRejection") as ((reason: unknown) => void)[];
        const caught: unknown[] = [];
        for (const fn of existingRejection) process.removeListener("unhandledRejection",fn);
        const onRej = (err: unknown) => { caught.push(err); };
        process.on("unhandledRejection",onRej);
        try {
            trigger();
            expect(docListenerCounts.get("keydown")).toBe(baseKey + 1);
            expect(docListenerCounts.get("pointerdown")).toBe(basePtr + 1);
            rejectItems(new Error("menu load failed"));
            await settle();
            expect(docListenerCounts.get("keydown")).toBe(baseKey);
            expect(docListenerCounts.get("pointerdown")).toBe(basePtr);
            expect(caught.some(e => e instanceof Error && e.message === "menu load failed")).toBe(true);
        } finally {
            process.removeListener("unhandledRejection",onRej);
            for (const fn of existingRejection) process.on("unhandledRejection",fn);
        }
    });

    it("app #4: settings.ts threads real ask flag without clobbering Host explicit scope on unasked store polls", async () => {
        const {body} = setupDom();
        const setScopes: Scope[] = [];
        let releaseLoad!: () => void;
        const slowPanel = {
            id:"environments",
            title:"실행 환경",
            entry:"settings",
            load:() => new Promise(done => {
                releaseLoad = () => done({
                    mount:(_root: HTMLElement,_app: App,first: Scope) => {
                        setScopes.push(first);
                        return {
                            setScope(next: Scope) { setScopes.push(next); },
                            setVisible() {},
                            dispose() {},
                        };
                    },
                });
            }),
        } as unknown as PanelEntry;
        vi.doMock("../../web/app/panels",() => ({panels:[slowPanel],staysDark:new Set()}));
        const storeListeners = new Set<() => void>();
        let currentView: {page: string} = {page:"environments"};
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            store:{
                view:() => currentView,
                on:(fn: () => void) => { storeListeners.add(fn); return () => storeListeners.delete(fn); },
                show:(v: {page: string}) => { currentView = v; for (const fn of storeListeners) fn(); },
                session:() => undefined,
            },
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/app/settings.js");
        let asked = false;
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,{} as App,{project:"p1"},() => { const w = asked; asked = false; return w; });
        panel.setVisible(true);
        await waitUntil(() => expect(releaseLoad).toBeDefined());

        // Explicit navigation arrives while section is still loading -> sets Host's explicit scope to {project: "p2"}
        asked = true;
        panel.setScope?.({project:"p2"});
        // Now an unasked store poll delivers a fresh clone {project: "p1"} (ask === false) -> must NOT clobber explicit "p2"!
        asked = false;
        panel.setScope?.({project:"p1"});
        releaseLoad();
        await waitUntil(() => expect(setScopes.length).toBeGreaterThanOrEqual(1));
        expect(setScopes.at(-1)).toEqual({project:"p2"});

        // Once loaded, an unasked real scope change {project: "p3"} (M16 case) still applies, and explicit re-ask {project: "p3"} also delivers!
        asked = false;
        panel.setScope?.({project:"p3"});
        expect(setScopes.at(-1)).toEqual({project:"p3"});
        const beforeReask = setScopes.length;
        asked = true;
        panel.setScope?.({project:"p3"});
        expect(setScopes.length).toBe(beforeReask + 1);
        panel.dispose();
    });

    it("app #5: openRows fires onClosed on versionchange and written.ts drops rows on onClosed or all() failure then recovers", async () => {
        // Part A: real openRows() with fake IDBDatabase fires onClosed on onversionchange
        let fakeDb!: {
            onversionchange?: () => void;
            onclose?: () => void;
            close: ReturnType<typeof vi.fn>;
            transaction: ReturnType<typeof vi.fn>;
        };
        fakeDb = {
            close:vi.fn(),
            transaction:vi.fn(),
        };
        vi.stubGlobal("indexedDB",{
            open:() => {
                const req: {result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void; onerror?: () => void} = {};
                queueMicrotask(() => {
                    req.result = fakeDb;
                    req.onsuccess?.();
                });
                return req;
            },
        });
        const {openRows} = await import("../../web/app/written-rows.js");
        const opened = await openRows("00112233445566778899aabbccddeeff");
        const onClosedSpy = vi.fn();
        opened.onClosed?.(onClosedSpy);
        fakeDb.onversionchange?.();
        expect(fakeDb.close).toHaveBeenCalledTimes(1);
        expect(onClosedSpy).toHaveBeenCalledTimes(1);

        // Part B: written.ts marks isSafe() false on onClosed and on lookForLeft all() failure, then reopens cleanly
        vi.resetModules();
        vi.stubGlobal("navigator",{locks:{query:() => Promise.resolve({held:[{name:"ccc-client-t1"}]})}});
        const written = await import("../../web/app/written.js");
        let closeTrigger: (() => void) | undefined;
        let failAll = false;
        let openCount = 0;
        const writtenDisk = new Map<string,string>();
        const makeRows = () => {
            openCount++;
            const closed = vi.fn();
            const listeners = new Set<() => void>();
            closeTrigger = () => { for (const fn of listeners) fn(); };
            return {
                all:() => failAll ? Promise.reject(new Error("InvalidStateError")) : Promise.resolve([]),
                put:(_c: string, list: readonly {key: string; at: number; text: string | undefined}[]) => {
                    for (const r of list) if (r.text !== undefined) writtenDisk.set(r.key,r.text);
                    return Promise.resolve();
                },
                claim:() => Promise.resolve([]),
                onClosed:(fn: () => void) => { listeners.add(fn); },
                close:closed,
            };
        };

        await written.lookForLeft("t1",() => Promise.resolve(makeRows()));
        expect(openCount).toBe(1);
        expect(written.isSafe()).toBe(true);

        // Simulate versionchange closing DB while idle -> isSafe() immediately flips false!
        closeTrigger?.();
        expect(written.isSafe()).toBe(false);

        // Queue a draft while closed, then next lookForLeft reopens DB and flushes!
        written.keep("draft-a","hello");
        await written.lookForLeft("t1",() => Promise.resolve(makeRows()));
        expect(openCount).toBe(2);
        await waitUntil(() => expect(written.isSafe()).toBe(true));
        expect([...writtenDisk.values()].some(v => v.includes("hello"))).toBe(true);

        // Now simulate all() throwing inside lookForLeft -> drops rows (isSafe() false), next lookForLeft reopens and succeeds!
        failAll = true;
        await written.lookForLeft("t1",() => Promise.resolve(makeRows()));
        expect(written.isSafe()).toBe(false);
        failAll = false;
        await written.lookForLeft("t1",() => Promise.resolve(makeRows()));
        expect(openCount).toBe(3);
        expect(written.isSafe()).toBe(true);
    });

    it("app #1, #2 & #3: main.ts skips archived openLast wait, single-flights Ctrl+K finder, and clears/backs off failing pluginPanels", async () => {
        setupDom();
        const storage = new Map<string,string>([["ccc-last",JSON.stringify({project:"p-arch",session:"s-old"})]]);
        vi.stubGlobal("localStorage",{
            getItem:(k: string) => storage.get(k) ?? null,
            setItem:(k: string, v: string) => { storage.set(k,v); },
            removeItem:(k: string) => { storage.delete(k); },
            key:() => null,
            length:0,
        });
        const replacedUrls: string[] = [];
        let currentHash = "";
        vi.stubGlobal("location",{
            get hash() { return currentHash; },
            set hash(v: string) { currentHash = v; },
            replace:(u: string) => { replacedUrls.push(u); currentHash = u; },
            reload:vi.fn(),
        });
        vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
        vi.stubGlobal("navigator",{platform:"Win32",userAgent:"Chrome"});

        let storeView: {page: string} | {project: string; session?: string} = {page:"home"};
        let storeVisits = 1;
        let projectsList = [
            {id:"p-arch",name:"보관됨",archived:true,checkouts:[]},
            {id:"p-live",name:"진행 중",archived:false,checkouts:[]},
            {id:"p-other",name:"다른 프로젝트",archived:false,checkouts:[]},
        ];
        let knownReady = true;
        const storeSubs = new Set<() => void>();
        const emitStore = () => { for (const fn of storeSubs) fn(); };
        const fakeStore = {
            view:() => storeView,
            scope:() => "project" in storeView ? {project:storeView.project,session:storeView.session} : {},
            visits:() => storeVisits,
            known:() => knownReady,
            isFresh:() => currentHash === "",
            ready:() => true,
            failing:() => false,
            projects:() => projectsList,
            project:(id?: string) => projectsList.find(p => p.id === id),
            listed:(id?: string) => id === "p-arch" ? "loading" : "read",
            sessions:() => [],
            session:() => undefined,
            home:() => ({title:"홈"}),
            on:(fn: () => void) => { storeSubs.add(fn); return () => storeSubs.delete(fn); },
            show:(next: typeof storeView) => { storeView = next; storeVisits++; emitStore(); },
            load:vi.fn(async () => undefined),
            loadOptions:vi.fn(async () => undefined),
        };
        const eventSubs = new Map<string,Set<(list: unknown[]) => void>>();
        const fakeEvents = {
            start:vi.fn(),
            on:(types: string[], fn: (list: unknown[]) => void) => {
                for (const t of types) {
                    const set = eventSubs.get(t) ?? new Set();
                    set.add(fn);
                    eventSubs.set(t,set);
                }
                return () => undefined;
            },
        };
        const emitEvent = (type: string) => { for (const fn of eventSubs.get(type) ?? []) fn([{type}]); };
        const connSubs = new Set<(s: {online: boolean; replaced?: boolean}) => void>();
        const fakeConn = {
            start:vi.fn(async () => undefined),
            reachable:async () => true,
            isRead:() => false,
            online:() => true,
            onChange:(fn: (s: {online: boolean; replaced?: boolean}) => void) => { connSubs.add(fn); return () => connSubs.delete(fn); },
            request:vi.fn(async (action: string, params?: {project?: string}) => {
                if (action === "inboxList") return {notices:[]};
                if (action === "taskList") return {tasks:[]};
                if (action === "pluginViews") {
                    pluginCalls++;
                    if (params?.project === failPluginsFor) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {views:params?.project === "p-live" ? [{plugin:"a",id:"v",title:"플러그인 A",place:["panel"]}] : []};
                }
                return {};
            }),
            image:vi.fn(),
        };

        const openCommandsSpy = vi.fn();
        let releaseCommands!: () => void;
        let commandsLoads = 0;
        const toolbarPluginsCalls: PanelEntry[][] = [];
        const dockEntriesCalls: PanelEntry[][] = [];
        let failPluginsFor: string | undefined;
        let pluginCalls = 0;

        vi.doMock("../../web/app/client",() => ({tabClient:async () => "client-1"}));
        vi.doMock("../../web/app/written",() => ({lookForLeft:async () => undefined,isSafe:() => true,settled:async () => undefined}));
        vi.doMock("../../web/app/written-rows",() => ({openRows:async () => ({})}));
        vi.doMock("../../web/app/connection",() => ({createConnection:() => fakeConn}));
        vi.doMock("../../web/app/events",() => ({createEvents:() => fakeEvents}));
        vi.doMock("../../web/app/store",() => ({createStore:() => fakeStore}));
        vi.doMock("../../web/app/theme",() => ({startTheme:() => undefined}));
        vi.doMock("../../web/app/questions",() => ({ask:vi.fn(),prepare:async () => undefined}));
        vi.doMock("../../web/app/attend",() => ({attend:() => () => undefined,everySession:() => []}));
        vi.doMock("../../web/app/sidebar",() => ({createSidebar:() => ({root:document.createElement("aside"),notices:vi.fn(),attention:vi.fn(),waiting:vi.fn()})}));
        vi.doMock("../../web/app/panels",() => ({panels:[{id:"home",title:"홈",entry:"page",load:async () => ({mount:() => ({setVisible() {},dispose() {}})})}],staysDark:new Set()}));
        vi.doMock("../../web/app/workspace",() => ({workspacePanels:[]}));
        vi.doMock("../../web/home/switch",() => ({mountSwitch:() => ({root:document.createElement("div"),show:vi.fn()})}));
        const screenMock = () => ({
            pluginPanels:async (appObj: App, project?: string) => {
                if (project === undefined) return [];
                const {views} = await appObj.request<{views: {plugin: string; id: string; title: string; place: string[]}[]}>("pluginViews",{project});
                return views.filter(v => v.place.includes("panel")).map(v => ({id:"plugin:" + v.plugin + "/" + v.id,title:v.title,load:async () => ({mount:() => ({setVisible() {},dispose() {}})})}));
            },
            createToolbar:() => ({
                root:document.createElement("div"),
                plugins:(entries: PanelEntry[]) => { toolbarPluginsCalls.push(entries); },
                front:vi.fn(),
                news:vi.fn(),
                session:vi.fn(),
                related:vi.fn(),
                changes:vi.fn(),
                offers:() => true,
            }),
            createTalkToggle:() => document.createElement("button"),
            createTaskPlace:() => ({root:document.createElement("div"),show:vi.fn()}),
            createUsage:() => ({nodes:[],show:vi.fn()}),
            mountDock:() => ({
                restore:async () => undefined,
                show:vi.fn(),
                hide:vi.fn(),
                open:vi.fn(),
                reset:vi.fn(),
                dirty:() => false,
                setEntries:(entries: PanelEntry[]) => { dockEntriesCalls.push(entries); },
            }),
            followMarked:vi.fn(),
            watchChanges:() => vi.fn(),
            sessionMenu:() => [],
            projectMenu:() => [],
        });
        vi.doMock("../../web/app/screen",screenMock);
        vi.doMock("../../web/app/commands",() => {
            commandsLoads++;
            return new Promise(done => {
                releaseCommands = () => done({
                    openCommands:openCommandsSpy,
                    sessionCommands:() => [],
                    pageCommands:(_app: unknown, opts: unknown) => [opts],
                    archivedCommands:() => [],
                });
            });
        });

        await import("../../web/app/main.js");
        // app #1: openLast skipped waiting on archived p-arch ("loading") and replaced hash to #p/p-live!
        expect(replacedUrls).toEqual(["#p/p-live"]);

        // app #2: Ctrl+K on initial view -> navigate to home -> double Ctrl+K on home before commands resolves -> single load, opens ONCE on home (not dropped across navigation and not opened twice)!
        const sendCtrlK = () => {
            const ev = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,key:"k",code:"KeyK"});
            Object.defineProperty(ev,"target",{value:document.body});
            document.dispatchEvent(ev);
        };
        sendCtrlK();
        await waitUntil(() => expect(commandsLoads).toBe(1));
        fakeStore.show({page:"home"});
        sendCtrlK();
        sendCtrlK();
        releaseCommands();
        await waitUntil(() => expect(openCommandsSpy).toHaveBeenCalledTimes(1));
        await settle();
        expect(openCommandsSpy).toHaveBeenCalledTimes(1);

        // app #3: dock loads Project p-live plugins -> switch to p-other where pluginPanels fails -> stale p-live panel cleared immediately & backoff prevents storm!
        fakeStore.show({project:"p-live"});
        await waitUntil(() => expect(toolbarPluginsCalls.some(l => l.some(p => p.id === "plugin:a/v"))).toBe(true),5000);
        failPluginsFor = "p-other";
        const callsBeforeFail = pluginCalls;
        fakeStore.show({project:"p-other"});
        await waitUntil(() => expect(pluginCalls).toBe(callsBeforeFail + 1));
        await settle();
        expect(toolbarPluginsCalls.at(-1)).toEqual([]);
        expect(dockEntriesCalls.at(-1)).toEqual([]);
        // Repeated store redraws during 30s backoff must NOT re-call pluginPanels!
        emitStore();
        emitStore();
        await settle();
        expect(pluginCalls).toBe(callsBeforeFail + 1);
        // Firing plugin.changed resets backoff and forces reload!
        failPluginsFor = undefined;
        emitEvent("plugin.changed");
        await waitUntil(() => expect(pluginCalls).toBe(callsBeforeFail + 2));

        // Reconnect also resets backoff cleanly!
        failPluginsFor = "p-other";
        emitEvent("plugin.changed");
        await waitUntil(() => expect(pluginCalls).toBe(callsBeforeFail + 3));
        await settle();
        failPluginsFor = undefined;
        for (const fn of connSubs) fn({online:true,replaced:true});
        await waitUntil(() => expect(pluginCalls).toBe(callsBeforeFail + 4));
    });

    it("app #2 (navigate-away): Ctrl+K pending load is cancelled if user navigates away without pressing Ctrl+K again", async () => {
        setupDom();
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
        vi.stubGlobal("location",{hash:"#home",replace:vi.fn(),reload:vi.fn()});
        vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
        vi.stubGlobal("navigator",{platform:"Win32",userAgent:"Chrome"});
        let visits = 1;
        const subs = new Set<() => void>();
        const fakeStore = {
            view:() => ({page:"home"}),
            scope:() => ({}),
            visits:() => visits,
            known:() => true,
            isFresh:() => false,
            ready:() => true,
            failing:() => false,
            projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[]}],
            project:() => undefined,
            listed:() => "read",
            sessions:() => [],
            session:() => undefined,
            home:() => ({title:"홈"}),
            on:(fn: () => void) => { subs.add(fn); return () => subs.delete(fn); },
            show:() => { visits++; for (const fn of subs) fn(); },
            load:vi.fn(async () => undefined),
            loadOptions:vi.fn(async () => undefined),
        };
        const openSpy = vi.fn();
        let release!: () => void;
        vi.doMock("../../web/app/client",() => ({tabClient:async () => "c1"}));
        vi.doMock("../../web/app/written",() => ({lookForLeft:async () => undefined,isSafe:() => true,settled:async () => undefined}));
        vi.doMock("../../web/app/written-rows",() => ({openRows:async () => ({})}));
        vi.doMock("../../web/app/connection",() => ({createConnection:() => ({start:async () => undefined,reachable:async () => true,isRead:() => false,online:() => true,onChange:() => () => undefined,request:async () => ({notices:[],tasks:[]}),image:vi.fn()})}));
        vi.doMock("../../web/app/events",() => ({createEvents:() => ({start:vi.fn(),on:() => () => undefined})}));
        vi.doMock("../../web/app/store",() => ({createStore:() => fakeStore}));
        vi.doMock("../../web/app/theme",() => ({startTheme:() => undefined}));
        vi.doMock("../../web/app/questions",() => ({ask:vi.fn(),prepare:async () => undefined}));
        vi.doMock("../../web/app/attend",() => ({attend:() => () => undefined,everySession:() => []}));
        vi.doMock("../../web/app/sidebar",() => ({createSidebar:() => ({root:document.createElement("aside"),notices:vi.fn(),attention:vi.fn(),waiting:vi.fn()})}));
        vi.doMock("../../web/app/panels",() => ({panels:[{id:"home",title:"홈",entry:"page",load:async () => ({mount:() => ({setVisible() {},dispose() {}})})}],staysDark:new Set()}));
        vi.doMock("../../web/app/workspace",() => ({workspacePanels:[]}));
        vi.doMock("../../web/home/switch",() => ({mountSwitch:() => ({root:document.createElement("div"),show:vi.fn()})}));
        vi.doMock("../../web/app/commands",() => new Promise(done => {
            release = () => done({openCommands:openSpy,sessionCommands:() => [],pageCommands:() => [],archivedCommands:() => []});
        }));
        await import("../../web/app/main.js");
        const ev = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,key:"k",code:"KeyK"});
        Object.defineProperty(ev,"target",{value:document.body});
        document.dispatchEvent(ev);
        await waitUntil(() => expect(release).toBeDefined());
        fakeStore.show();
        release();
        await settle();
        expect(openSpy).not.toHaveBeenCalled();
    });
});
