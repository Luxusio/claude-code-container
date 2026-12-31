import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom(opts?: {onDialogClose?: () => void}) {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const orig = origDispatch(ev);
            const prop = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof prop === "function") (prop as (e: Event) => void)(ev);
            return orig;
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
            dlg.close = (v = "") => { opts?.onDialogClose?.(); dlg.open = false; dlg.returnValue = v; dlg.removeAttribute("open"); dlg.dispatchEvent(new Event("close")); };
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
        navigator:{platform:"Win32"},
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

describe("Pass 14 Wave A regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.doUnmock("../../web/ui/molecules/menu"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("app #6 (attention.ts): aborting hidden-tab leader during 3s error backoff releases ccc-attention lock immediately", async () => {
        const {docEvents} = setupDom();
        let releaseLockResolve!: () => void;
        let lockReleased = false;
        const lockRequest = vi.fn((_name: string, opts: {signal?: AbortSignal; mode?: string}, cb: () => Promise<void> | void) => {
            if (_name === "ccc-attention") {
                const p = Promise.resolve(cb()).finally(() => { lockReleased = true; releaseLockResolve?.(); });
                return p;
            }
            return Promise.resolve(cb());
        });
        vi.stubGlobal("navigator",{platform:"Win32",locks:{request:lockRequest}});
        vi.stubGlobal("BroadcastChannel",class {
            addEventListener() {}
            postMessage() {}
            close() {}
        });
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:() => undefined,removeItem:() => undefined});
        const {setPage} = await import("../../web/app/page.js");
        const {createAttention} = await import("../../web/app/attention.js");

        let failCount = 0;
        let firstFailed!: () => void;
        const failedOnce = new Promise<void>(r => { firstFailed = r; });
        const connection = {
            request:vi.fn(async () => {
                failCount++;
                if (failCount === 1) queueMicrotask(firstFailed);
                throw new Error("offline");
            }),
        };
        const listeners = new Set<() => void>();
        const store = {
            view:() => ({}),
            projects:() => [{id:"p",name:"P",checkouts:[]}],
            sessions:() => [{id:"s",project:"p",title:"S",state:"running",source:"ccc",refs:{runtime:"claude"}}],
            on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
            load:vi.fn(async () => undefined),
            loadSessions:vi.fn(async () => undefined),
        };
        const app = {onEvents:vi.fn(() => () => undefined)};
        setPage({app:app as unknown as App,store,connection} as never);

        Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
        const released = new Promise<void>(r => { releaseLockResolve = r; });
        createAttention(app as unknown as App,store as never);
        await failedOnce;
        await new Promise(r => setTimeout(r,20));
        expect(lockReleased).toBe(false);

        const t0 = Date.now();
        Object.defineProperty(document,"hidden",{configurable:true,get:() => false});
        docEvents.dispatchEvent(new Event("visibilitychange"));
        await released;
        expect(Date.now() - t0).toBeLessThan(500);
        expect(lockReleased).toBe(true);
    });

    it("app #7 (events.ts): aborted eventList poll retries immediately on visibilitychange/replace without 1000ms sleep", async () => {
        const {docEvents} = setupDom();
        const {createEvents} = await import("../../web/app/events.js");

        let onChangeCb: ((s: {online: boolean; replaced?: boolean}) => void) | undefined;
        let callTimes: number[] = [];
        let firstSignal: AbortSignal | undefined;
        let firstPending!: () => void;
        const firstReady = new Promise<void>(r => { firstPending = r; });
        let secondSeen!: () => void;
        const secondReady = new Promise<void>(r => { secondSeen = r; });

        const connection = {
            online:() => true,
            happened:() => 1,
            onChange:(fn: (s: {online: boolean; replaced?: boolean}) => void) => { onChangeCb = fn; },
            request:vi.fn((_action: string, _params: unknown, signal?: AbortSignal) => {
                callTimes.push(Date.now());
                if (callTimes.length === 1) {
                    firstSignal = signal;
                    firstPending();
                    return new Promise((_,reject) => {
                        signal?.addEventListener("abort",() => reject(new Error("aborted")),{once:true});
                    });
                }
                if (callTimes.length === 2) secondSeen();
                return new Promise(() => undefined);
            }),
        };

        const ev = createEvents(connection as never);
        ev.start();
        await firstReady;
        expect(firstSignal?.aborted).toBe(false);

        const t0 = Date.now();
        onChangeCb?.({online:true,replaced:true});
        await secondReady;
        expect(callTimes).toHaveLength(2);
        expect(callTimes[1] - t0).toBeLessThan(400);

        // Cleanly silence background loop
        Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
        docEvents.dispatchEvent(new Event("visibilitychange"));
    });

    it("app #13 (folders.ts): stale go(undefined) does not overwrite home/used after a newer go() supersedes it", async () => {
        const {body} = setupDom();
        const {createFolders} = await import("../../web/app/folders.js");

        let resolveFirstBrowse!: (v: unknown) => void;
        let resolveFirstConv!: (v: unknown) => void;
        let browseCalls = 0;
        const app = {
            request:vi.fn((action: string, params?: {path?: string}) => {
                if (action === "folderBrowse") {
                    browseCalls++;
                    if (browseCalls === 1) return new Promise(r => { resolveFirstBrowse = r; });
                    if (params?.path === undefined) return Promise.resolve({path:"/fresh-home",parent:undefined,entries:[]});
                    return Promise.resolve({path:params.path,parent:"/",entries:[]});
                }
                if (action === "conversationFolders") {
                    if (browseCalls === 1) return new Promise(r => { resolveFirstConv = r; });
                    return Promise.resolve({folders:[{path:"/fresh-home/good",count:3,at:Date.now()}]});
                }
                return Promise.resolve({});
            }),
        };

        const picker = createFolders(app as unknown as App,() => undefined);
        body.append(inPage(picker.root));
        const inputEl = inPage(picker.root).all.find(e => e.tag === "input")! as StandInElement & {value: string; oninput?: () => void};
        inputEl.value = "/other";
        inputEl.dispatchEvent(new Event("input"));
        await vi.waitFor(() => expect(browseCalls).toBe(2));

        // Now resolve stale #1 with "/stale-home" and stale used folder:
        resolveFirstBrowse({path:"/stale-home",parent:undefined,entries:[]});
        resolveFirstConv({folders:[{path:"/stale-home/stale-used",count:1,at:1}]});
        await new Promise(r => setTimeout(r,20));

        // Rendered folder list must still show "/other" and NOT "/stale-home/stale-used" (and `home` must NOT have been set to "/stale-home"!)
        expect(inPage(picker.root).textContent).not.toContain("stale-used");
        expect(inPage(picker.root).textContent).not.toContain("stale-home");
        inputEl.value = "~";
        expect(picker.choice()).toHaveProperty("blocked");
    });

    it("app #5 (commands.ts): repeated Ctrl+K and Ctrl+Shift+K do not close open command palette", async () => {
        let closedCount = 0;
        const {body} = setupDom({onDialogClose:() => { closedCount++; }});
        const {openCommands} = await import("../../web/app/commands.js");

        openCommands([{label:"테스트",hint:"h",run:() => undefined}],body as unknown as Element);
        const dlg = body.querySelector("dialog")!;
        expect(dlg).toBeTruthy();

        // Held repeat Ctrl+K must NOT close dialog (and must call preventDefault):
        const rep = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"k",code:"KeyK",ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,repeat:true});
        dlg.dispatchEvent(rep);
        expect(rep.defaultPrevented).toBe(true);
        expect(closedCount).toBe(0);

        // Ctrl+Shift+K must NOT close dialog:
        const shifted = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"K",code:"KeyK",ctrlKey:true,metaKey:false,altKey:false,shiftKey:true,repeat:false});
        dlg.dispatchEvent(shifted);
        expect(closedCount).toBe(0);

        // Fresh non-repeat Ctrl+K closes cleanly:
        const fresh = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"k",code:"KeyK",ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,repeat:false});
        dlg.dispatchEvent(fresh);
        expect(closedCount).toBe(1);
    });

    it("ui #1 & #2 (menu.ts & context.ts): movingMenu closes & cleans up on host modal dialog close, and link row restores focus to a[href]", async () => {
        const {body,win} = setupDom();
        const modal = inPage(document.createElement("dialog")) as StandInElement & {matches: (s: string) => boolean};
        let isModal = true;
        modal.matches = (sel: string) => sel === "dialog:modal" || sel === ":modal" ? isModal : false;
        body.append(modal);
        // Stub querySelectorAll("dialog:modal")
        const origQsa = document.querySelectorAll.bind(document);
        (document as unknown as {querySelectorAll: (s: string) => unknown}).querySelectorAll = (sel: string) =>
            sel === "dialog:modal" ? (isModal && modal.isConnected ? [modal] : []) : origQsa(sel);

        const addSpy = vi.spyOn(win,"addEventListener");
        const removeSpy = vi.spyOn(win,"removeEventListener");
        const {movingMenu} = await import("../../web/ui/molecules/menu.js");
        const mm = movingMenu();

        // Patch popover open/close on created list
        const origOpen = mm.open.bind(mm);
        let listEl: (StandInElement & {popoverOpen?: boolean; showPopover?: () => void; hidePopover?: () => void; matches?: (s: string) => boolean}) | undefined;
        const origAppend = modal.append.bind(modal);
        modal.append = (...nodes: (StandInElement | string)[]) => {
            origAppend(...nodes);
            for (const n of nodes) if (n instanceof StandInElement && n.className.includes("ui-menu")) {
                listEl = n as typeof listEl;
                listEl!.popoverOpen = false;
                listEl!.matches = (sel: string) => sel === ":popover-open" ? !!listEl!.popoverOpen : false;
                listEl!.showPopover = () => {
                    const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
                    listEl!.dispatchEvent(before);
                    if (before.defaultPrevented) return;
                    listEl!.popoverOpen = true;
                    listEl!.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open"}));
                };
                listEl!.hidePopover = () => {
                    listEl!.popoverOpen = false;
                    listEl!.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
                };
            }
        };

        const openerBtn = inPage(document.createElement("button"));
        (openerBtn as unknown as {tabIndex: number}).tabIndex = 0;
        modal.append(openerBtn);
        origOpen({left:10,top:10,width:10,height:10},[{label:"실행",run:() => undefined}],() => openerBtn as unknown as HTMLElement);
        expect(listEl?.popoverOpen).toBe(true);
        const resizeAdded = addSpy.mock.calls.filter(c => c[0] === "resize").length;
        expect(resizeAdded).toBeGreaterThan(0);

        // Modal closes -> movingMenu immediately closes popover, cleans up resize/dismiss listeners, and detaches from modal!
        isModal = false;
        modal.dispatchEvent(new Event("close"));
        expect(listEl?.popoverOpen).toBe(false);
        expect(modal.contains(listEl! as unknown as Node)).toBe(false);
        const resizeRemoved = removeSpy.mock.calls.filter(c => c[0] === "resize").length;
        expect(resizeRemoved).toBeGreaterThanOrEqual(resizeAdded);

        // #2: contextMenu on a link row (row({href})) returns focus to a[href], NOT the unfocusable div wrapper!
        const {contextMenu} = await import("../../web/ui/context.js");
        const openSpy = vi.fn();
        vi.doMock("../../web/ui/molecules/menu",() => ({rowMenu:() => ({open:openSpy})}));
        const rowDiv = inPage(document.createElement("div"));
        rowDiv.className = "ui-row";
        rowDiv.setAttribute("tabindex","-1");
        (rowDiv as unknown as {tabIndex: number}).tabIndex = -1;
        const link = inPage(document.createElement("a"));
        link.setAttribute("href","https://example.com");
        (link as unknown as {tabIndex: number}).tabIndex = 0;
        rowDiv.append(link);
        body.append(rowDiv);
        // Simulate querySelectorAll matching a[href]
        rowDiv.querySelectorAll = () => [link] as never;
        contextMenu(rowDiv as unknown as HTMLElement,() => [{label:"복사",run:() => undefined}]);
        const ev = Object.assign(new Event("contextmenu",{bubbles:true,cancelable:true}),{clientX:5,clientY:5});
        Object.defineProperty(ev,"target",{value:rowDiv});
        rowDiv.dispatchEvent(ev);
        await vi.waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
        expect(openSpy.mock.calls[0][2]()).toBe(link);
    });

    it("app #8 (usage.ts): hiding #usage closes #quota and restores focus off BODY when focused, without stealing external focus", async () => {
        const {body} = setupDom();
        const {createUsage} = await import("../../web/app/usage.js");
        const footer = inPage(document.createElement("footer"));
        const other = inPage(document.createElement("button"));
        (other as unknown as {tabIndex: number}).tabIndex = 0;
        body.append(other,footer);

        let reply: unknown = {runtime:"claude",at:Date.now(),warningPercent:20,account:"me",accounts:[{profile:"default",state:"ready",windows:[{label:"5시간",remaining:80}]}]};
        const app = {request:vi.fn(async () => reply)};
        const u = createUsage(app as unknown as App);
        const opener = inPage(u.nodes[0]);
        const details = inPage(u.nodes[1]) as StandInElement & {open?: boolean; matches?: (s: string) => boolean; hidePopover?: () => void};
        details.open = false;
        details.matches = (s: string) => s === ":popover-open" ? !!details.open : false;
        details.hidePopover = () => { details.open = false; };
        footer.append(opener,details);

        u.show("p1","s1","claude");
        await vi.waitFor(() => expect(opener.hidden).toBe(false));
        details.open = true;
        (document as unknown as {activeElement: unknown}).activeElement = opener;

        // Switching away hides #usage -> closes #quota and rests focus on footer (NOT BODY)!
        u.show();
        expect(details.open).toBe(false);
        expect(opener.hidden).toBe(true);
        expect(document.activeElement).toBe(footer);

        // When focus is on an unrelated button (`other`), draw() hiding #usage MUST NOT steal focus!
        u.show("p1","s2","claude");
        await vi.waitFor(() => expect(opener.hidden).toBe(false));
        (document as unknown as {activeElement: unknown}).activeElement = other;
        reply = {runtime:"claude",at:Date.now(),warningPercent:20,accounts:[]};
        u.show("p1","s3","claude");
        await vi.waitFor(() => expect(opener.hidden).toBe(true));
        expect(document.activeElement).toBe(other);
    });

    it("Cold-Eyes [P14A-1] & [P14A-3]: aborted messageList preserves stalePermit on reduced:true; system event during restarting keeps server.failure() clean", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        // [P14A-1]: delegatePermit returns reduced:true -> post-write messageList fails -> next messageList settles AFTER reader abort -> stalePermit stays set so returning does not clobber form!
        let listCalls = 0;
        let resolveAbortedList!: (v: unknown) => void;
        let listSignal: AbortSignal | undefined;
        let failList = false;
        const baseView = {
            session:{id:"s1",receives:true,queued:0,delegates:true,parentMissing:false,create:{enabled:true,depth:2,children:3,runtimes:["claude"],environments:["local"]}},
            others:[],elsewhere:[],messages:[],
        };
        const msgApp = {
            request:vi.fn((action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "messageList") {
                    listCalls++;
                    listSignal = signal;
                    if (failList) return Promise.reject(new RequestError("offline","끊김"));
                    if (listCalls === 1) return Promise.resolve(baseView);
                    return new Promise(r => { resolveAbortedList = r; });
                }
                if (action === "delegatePermit") return Promise.resolve({reduced:true});
                return Promise.resolve({});
            }),
            change:vi.fn(async (o: {run: (send: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => ({
                value:await o.run((a,p) => msgApp.request(a,p)),
                told:false,
            })),
            onEvents:vi.fn(() => () => undefined),
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        const sess1 = {id:"s1",project:"p1",title:"세션1",state:"running",source:"ccc",refs:{runtime:"claude"}};
        setPage({app:msgApp as unknown as App,store:{projects:() => [{id:"p1",name:"가게",checkouts:[]}],sessions:() => [sess1],session:(_p: string, id: string) => id === "s1" ? sess1 : undefined,on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as never);
        const {mount:mountMessages} = await import("../../web/messages/panel.js");
        const mRoot = inPage(document.createElement("div"));
        body.append(mRoot);
        const mPanel = mountMessages(mRoot as unknown as HTMLElement,msgApp as unknown as App,{project:"p1",session:"s1"});
        mPanel.setVisible(true);
        await vi.waitFor(() => expect(mRoot.all.some(e => e.tag === "button" && e.textContent === "권한 저장")).toBe(true));
        const numInputs = mRoot.all.filter(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number") as (StandInElement & {value: string})[];
        const maxInput = numInputs[1];
        expect(maxInput).toBeTruthy();
        maxInput.value = "5";
        maxInput.dispatchEvent(new Event("input"));
        failList = true;
        const saveBtn = mRoot.all.find(e => e.tag === "button" && e.textContent === "권한 저장")!;
        saveBtn.press();
        await vi.waitFor(() => expect(listCalls).toBe(2));
        await new Promise(r => setTimeout(r,20));
        // Now trigger a fresh messageList (#3) while visible, then hide panel to abort its signal, THEN resolve the aborted promise with stale maxChildren=3:
        failList = false;
        mPanel.setVisible(false);
        mPanel.setVisible(true);
        await vi.waitFor(() => expect(listCalls).toBe(3));
        mPanel.setVisible(false);
        expect(listSignal?.aborted).toBe(true);
        resolveAbortedList(baseView);
        await new Promise(r => setTimeout(r,20));
        // Re-show with held list (#4): stalePermit must STILL block overwriting the user's edited value "5" with stale baseView "3"!
        mPanel.setVisible(true);
        await new Promise(r => setTimeout(r,20));
        expect(maxInput.value).toBe("5");
        mPanel.dispose();

        // [P14A-3]: system.update event arriving while restarting===true must NOT call systemState or leave failure notice behind!
        let sysEvents: ((e: {type: string}[], gap: boolean) => void) | undefined;
        let sysStateCalls = 0;
        let resolveRestart!: () => void;
        const sysState = {id:"s1",release:"1.0.0",startedAt:1,now:1,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"on"};
        const sysApp = {
            request:vi.fn((action: string) => {
                if (action === "systemState") { sysStateCalls++; return Promise.resolve(sysState); }
                if (action === "systemRestart") return new Promise(r => { resolveRestart = () => r({}); });
                return Promise.resolve({});
            }),
            change:vi.fn(async (o: {run: (send: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => ({
                value:await o.run(a => sysApp.request(a)),
                told:false,
            })),
            onEvents:vi.fn((_ev: string[], cb: (e: {type: string}[], gap: boolean) => void) => { sysEvents = cb; return () => undefined; }),
            confirm:vi.fn(async () => true),
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
        };
        const {mount:mountSystem} = await import("../../web/system/panel.js");
        const sRoot = inPage(document.createElement("div"));
        body.append(sRoot);
        const sPanel = mountSystem(sRoot as unknown as HTMLElement,sysApp as unknown as App,{});
        sPanel.setVisible(true);
        await vi.waitFor(() => expect(sysStateCalls).toBe(1));
        const restartBtn = sRoot.all.find(e => e.tag === "button" && e.textContent === "다시 시작")!;
        restartBtn.press();
        await vi.waitFor(() => expect(resolveRestart).toBeTypeOf("function"));
        const callsDuringRestart = sysStateCalls;
        sysEvents?.([{type:"system.update"}],false);
        await new Promise(r => setTimeout(r,260));
        expect(sysStateCalls).toBe(callsDuringRestart);
        // No error notice should have been written to problem!
        expect(sRoot.textContent).not.toContain("오류");
        sPanel.dispose();
        resolveRestart();
    });
});
