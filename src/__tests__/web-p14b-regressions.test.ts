import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:0});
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
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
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
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => setTimeout(cb,0));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    return {body};
}

function mockXterm() {
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => setTimeout(cb,0));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    vi.stubGlobal("IntersectionObserver",class {
        constructor(private readonly tell: (entries: {isIntersecting: boolean}[]) => void) {}
        observe() { setTimeout(() => { this.tell([{isIntersecting:true}]); },0); }
        disconnect() {}
    });
    let onDataCb: ((data: string) => void) | undefined;
    vi.doMock("@xterm/xterm",() => ({
        Terminal:class {
            cols = 80; rows = 24; options = {disableStdin:false}; modes = {}; unicode = {activeVersion:"6"};
            parser = {registerCsiHandler:() => undefined};
            open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
            loadAddon() {}
            write(_data: string, cb?: () => void) { cb?.(); }
            paste() {}
            onData(cb: (data: string) => void) { onDataCb = cb; return {dispose() {}}; }
            onResize() { return {dispose() {}}; }
            onScroll() { return {dispose() {}}; }
            onTitleChange() { return {dispose() {}}; }
            onBinary() { return {dispose() {}}; }
            attachCustomKeyEventHandler() {}
            registerLinkProvider() { return {dispose() {}}; }
            resize() {}
            dispose() {}
            focus() {}
            blur() {}
            buffer = {active:{type:"normal",baseY:0,viewportY:0,length:1,getLine:() => ({translateToString:() => ""})}};
        },
    }));
    vi.doMock("@xterm/addon-fit",() => ({FitAddon:class { fit() {} proposeDimensions() { return undefined; } }}));
    vi.doMock("@xterm/addon-unicode11",() => ({Unicode11Addon:class {}}));
    vi.doMock("@xterm/addon-web-links",() => ({WebLinksAddon:class {}}));
    vi.doMock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
    vi.doMock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));
    return {emitData:(d: string) => onDataCb?.(d)};
}

describe("Pass 14 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.doUnmock("../../web/talk/viewer"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("terminal #2 (surface.ts): switching from session A with busy claim button to session B builds fresh non-busy button", async () => {
        const {body} = setupDom();
        const claims = new Map<string,() => void>();
        const mkView = (id: string) => {
            const root = inPage(document.createElement("div"));
            return {
                root,
                target:{project:"p",id},
                status:() => ({state:"running" as const,owner:false,connected:true,answered:true}),
                onStatus:() => () => undefined,
                onSent:() => () => undefined,
                onPrinted:() => () => undefined,
                screen:() => ({text:"",end:0}),
                setVisible:() => undefined,
                wake:() => undefined,
                focus:() => undefined,
                typing:() => false,
                begun:() => false,
                claim:() => new Promise<void>(r => { claims.set(id,r); }),
                stop:async () => undefined,
                known:() => undefined,
                busy:() => false,
                disposed:() => false,
                dispose:() => undefined,
            };
        };
        const views = new Map([["sA",mkView("sA")],["sB",mkView("sB")]]);
        vi.doMock("../../web/terminal/pool",() => ({terminalFor:(_p: string, id: string) => views.get(id)!}));
        const {setPage} = await import("../../web/app/page.js");
        setPage({terminal:{},connection:{start:() => undefined}} as never);
        const {createSurface} = await import("../../web/terminal/surface.js");

        const app = {failed:vi.fn()} as unknown as App;
        const surf = createSurface(app);
        for (const n of surf.nodes) body.append(inPage(n));
        surf.setVisible(true);
        const sess = (id: string) => ({id,project:"p",title:"S-" + id,state:"running",mode:"pty",source:"ccc",refs:{runtime:"claude"}} as never);

        surf.show(sess("sA"));
        const noteEl = inPage(surf.nodes[1]);
        const btnA = noteEl.all.find(e => e.tag === "button" && e.dataset.action === "claim")!;
        expect(btnA).toBeTruthy();
        btnA.press();
        await settle();
        expect(btnA.getAttribute("aria-busy")).toBe("true");

        // Switch to sB while sA claim is still in flight -> fresh non-busy claim button!
        surf.show(sess("sB"));
        const btnB = noteEl.all.find(e => e.tag === "button" && e.dataset.action === "claim")!;
        expect(btnB).not.toBe(btnA);
        expect(btnB.getAttribute("aria-busy")).not.toBe("true");
        claims.get("sA")?.();
        surf.dispose();
    });

    it("terminal #3 (terminal.ts): async pasteUntold ignores clipboard image when terminal was hidden while read waited", async () => {
        const {body} = setupDom();
        mockXterm();
        let resolveClip!: (items: unknown[]) => void;
        vi.stubGlobal("navigator",{
            platform:"Win32",
            clipboard:{read:vi.fn(() => new Promise(r => { resolveClip = r; }))},
        });
        const {openTerminal} = await import("../../web/terminal/terminal.js");
        const uploaded: unknown[] = [];
        const ports = {
            client:"c1",
            image:vi.fn(async (_p: string, _s: string, img: unknown) => { uploaded.push(img); return {path:"/tmp/x.png"}; }),
            ended:vi.fn(),
            request:vi.fn(async (action: string) => action === "sessionRead"
                ? {owner:true,lease:1,cursor:0,gap:false,exited:false,state:"running",data:"",cols:80,rows:24}
                : {}),
        };
        const term = openTerminal({project:"p",id:"s-clip"},ports as never,true);
        try {
            Object.assign(term.root,{clientHeight:100,clientWidth:100});
            body.append(inPage(term.root));
            term.setVisible(true);
            await vi.waitFor(() => expect(term.status().state).toBe("running"));

            const paste = Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{
                clipboardData:{files:[],getData:() => ""},
            });
            inPage(term.root).dispatchEvent(paste);
            // Hide then even re-show while clipboard.read() is still pending -> aborted looking signal drops stale paste!
            term.setVisible(false);
            term.setVisible(true);
            const blob = {type:"image/png"} as Blob;
            resolveClip([{types:["image/png"],getType:async () => blob}]);
            await settle();
            expect(uploaded).toHaveLength(0);
        } finally {
            term.dispose();
        }
    });

    it("terminal #4 (terminal.ts): dropping non-image file during offline/checking preserves reconnect undelivered and checking notices", async () => {
        const {body} = setupDom();
        const {emitData} = mockXterm();
        const {RequestError} = await import("../../web/app/contract.js");
        const {openTerminal} = await import("../../web/terminal/terminal.js");

        let readMode: "ok" | "offline" = "ok";
        let inputMode: "offline" | "unsure" = "offline";
        let resolveFence!: (v: unknown) => void;
        const ports = {
            client:"c1",
            image:vi.fn(async () => ({path:"/tmp/a.png"})),
            ended:vi.fn(),
            request:vi.fn((action: string) => {
                if (action === "sessionRead") {
                    if (readMode === "offline") return Promise.reject(new RequestError("offline","끊김"));
                    return Promise.resolve({owner:true,lease:1,cursor:0,gap:false,exited:false,state:"running",data:"",cols:80,rows:24});
                }
                if (action === "sessionInput") {
                    return Promise.reject(new RequestError(inputMode === "offline" ? "offline" : "unconfirmed","err"));
                }
                if (action === "sessionFence") {
                    return new Promise(r => { resolveFence = r; });
                }
                return Promise.resolve({});
            }),
        };
        const term = openTerminal({project:"p",id:"s-note"},ports as never,true);
        try {
            Object.assign(term.root,{clientHeight:100,clientWidth:100});
            body.append(inPage(term.root));
            term.setVisible(true);
            await vi.waitFor(() => expect(term.status().owner).toBe(true));

            // 1) Offline input failure -> drop non-image .txt -> reconnect must still report undelivered!
            readMode = "offline";
            inputMode = "offline";
            emitData("a");
            await vi.waitFor(() => expect(term.status().note?.text).toContain("연결"));
            const pdf = {name:"note.txt",type:"text/plain"} as File;
            inPage(term.root).dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{
                dataTransfer:{files:[pdf],types:["Files"]},
            }));
            expect(term.status().note?.text).toContain("그림만");
            readMode = "ok";
            term.wake();
            await vi.waitFor(() => expect(term.status().note?.text).toContain("전달되지 않았"));

            // 2) Uncertain input (checking) -> drop non-image .txt must NOT clobber checking while sessionFence runs!
            inputMode = "unsure";
            emitData("b");
            await vi.waitFor(() => expect(term.status().note?.text).toContain("확인하는 중"));
            inPage(term.root).dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{
                dataTransfer:{files:[pdf],types:["Files"]},
            }));
            expect(term.status().note?.text).toContain("확인하는 중");
            resolveFence({lease:1,arrived:true});
            await vi.waitFor(() => expect(term.status().note).toBeUndefined());
        } finally {
            term.dispose();
        }
    });

    it("git #14 (changes.ts): multi-page unstage refresh failure reports '스테이징 해제' instead of '스테이징'", async () => {
        setupDom();
        const {Changes} = await import("../../web/git/changes.js");
        const failed = vi.fn();
        const stagedRows = Array.from({length:1000},(_,i) => ({id:`s${i}`,path:`f${i}.txt`,code:"M",layer:"staged" as const}));
        const folder = {
            target:() => ({project:"p",checkout:"c"}),
            status:{changes:stagedRows,head:"main",ahead:0,behind:0},
            visible:false,
            blocked:"",
            locked:() => false,
            isAt:() => true,
            now:vi.fn(async () => { throw new Error("net"); }),
            run:vi.fn(async () => ({})),
        };
        const git = {
            full:true,
            folder,
            choices:{now:() => () => true},
            compare:{showsRow:() => false,openRow:vi.fn()},
            stashes:{takeBack:vi.fn(),create:vi.fn()},
            message:{say:vi.fn()},
            failed,
            menu:vi.fn(),
            runAll:vi.fn(async () => true),
        };
        const changes = new Changes(git as never);
        changes.draw();
        // Trigger group action button for staged ("모두 해제", index 1 after empty unstaged header) via Space:
        const keyEvt = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:" "});
        (changes as unknown as {list: {at: number}}).list.at = 1;
        inPage(changes.body).dispatchEvent(keyEvt);
        await vi.waitFor(() => expect(failed).toHaveBeenCalled());
        expect(failed.mock.calls[0][2]).toBe("스테이징 해제");
        changes.dispose();
    });

    it("talk #19, #20 & Cold-Eyes [P14B-1..3] (view.ts): mark failure toast survives partial dispose & partial retry, closes on final clear/dispose; follow() confirmation resolves say() true without false error", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        let capturedReceiver: {send(pic: {key: string; name: string; shown: boolean}, pins: {x: number; y: number; text: string}[], marked?: Blob): Promise<{confirmed: Promise<boolean>} | void>} | undefined;
        vi.doMock("../../web/talk/viewer",() => ({
            pinMark:() => document.createElement("span"),
            openFile:vi.fn(),
            openPictures:(_app: unknown, _all: unknown, _index: unknown, to: typeof capturedReceiver) => { capturedReceiver = to; },
        }));

        const toastClosers: ReturnType<typeof vi.fn>[] = [];
        let capturedAgain: (() => unknown) | undefined;
        let markMode: ("fail" | "ok")[] = [];
        let markCalls = 0;
        let rejectSay!: (e: unknown) => void;
        let sayRequestId: string | undefined;
        let resolveRead!: (v: unknown) => void;
        let readCount = 0;
        const sourceSay = vi.fn(async () => undefined);

        const app = {
            request:vi.fn((action: string) => {
                if (action === "talkRead") {
                    readCount++;
                    if (readCount === 1) return Promise.resolve({
                        state:"1",
                        entries:[{kind:"answer",id:"a1",at:1,text:"결과"}],
                        shown:[
                            {id:"sh-src",at:1,by:"th1",files:[{id:"f1",name:"src.png",pins:[]}]},
                            {id:"sh-loc",at:2,files:[{id:"f2",name:"loc.png",pins:[]}]},
                        ],
                        listens:true,busy:false,said:[],entered:[],
                    });
                    return new Promise(r => { resolveRead = r; });
                }
                if (action === "talkPicture") return Promise.resolve({data:"AA=="});
                return Promise.resolve({});
            }),
            change:vi.fn(async (opts: {quiet?: () => boolean; run: (send: (a: string, p: unknown) => Promise<unknown>) => Promise<unknown>}) => {
                const value = await opts.run(async (action: string, params: unknown) => {
                    if (action === "talkMark") {
                        markCalls++;
                        const next = markMode.shift() ?? "ok";
                        if (next === "fail") throw new RequestError("offline","끊김");
                        return {};
                    }
                    if (action === "talkSay") {
                        sayRequestId = (params as {requestId?: string})?.requestId;
                        return new Promise((_,rej) => { rejectSay = rej; });
                    }
                    return {};
                });
                return {value,told:false};
            }),
            failed:vi.fn((_err: unknown, opts?: {onTold?: (c: () => void) => void; again?: () => unknown}) => {
                const close = vi.fn();
                toastClosers.push(close);
                opts?.onTold?.(close);
                capturedAgain = opts?.again;
            }),
            say:vi.fn(),
            select:vi.fn(),
            sessionName:() => "S",
        };
        setPage({app:app as unknown as App,store:{session:() => undefined,loadSessions:async () => undefined},connection:{file:async () => ({path:"/p"})}} as never);
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:() => undefined,removeItem:() => undefined});
        vi.spyOn(URL,"createObjectURL").mockReturnValue("blob:pic");
        vi.spyOn(URL,"revokeObjectURL").mockImplementation(() => undefined);
        const {createTalk} = await import("../../web/talk/view.js");

        const talkA = createTalk(app as unknown as App,{terminal:() => undefined,changed:() => undefined,source:id => id === "th1" ? {title:"스레드",say:sourceSay} : undefined});
        const talkB = createTalk(app as unknown as App,{terminal:() => undefined,changed:() => undefined});
        body.append(inPage(talkA.root));
        const sess = {id:"s1",project:"p",title:"S",state:"running",source:"ccc",refs:{runtime:"claude"}} as never;
        talkA.setVisible(true);
        talkA.show(sess,true);
        await vi.waitFor(() => expect(inPage(talkA.root).all.filter(e => e.className.includes("talk-picture") && e.all.some(c => c.tag === "img")).length).toBe(2));

        // 1) talk #19 & [P14B-2]: trigger TWO failing source-thread marks on the same file "f1":
        const pics = inPage(talkA.root).all.filter(e => e.className.includes("talk-picture"));
        pics[0].press();
        await vi.waitFor(() => expect(capturedReceiver).toBeDefined());
        const srcReceiver = capturedReceiver!;
        markMode = ["fail","fail"];
        await srcReceiver.send({key:"f1/src.png",name:"src.png",shown:true},[{x:0.1,y:0.1,text:"첫 핀"}]);
        await srcReceiver.send({key:"f1/src.png",name:"src.png",shown:true},[{x:0.2,y:0.2,text:"둘째 핀"}]);
        await vi.waitFor(() => expect(markCalls).toBe(2));
        await settle();
        const activeCloser = toastClosers.at(-1)!;
        expect(activeCloser).not.toHaveBeenCalled();

        // Disposing talkA while talkB stays mounted MUST NOT kill markToasts or drop retryability:
        talkA.dispose();
        expect(activeCloser).not.toHaveBeenCalled();

        // Retry where mark #1 fails (re-arming toast) and mark #2 succeeds -> [P14B-2] dropMark MUST NOT close the toast while mark #1 is still failed!
        markMode = ["fail","ok"];
        capturedAgain?.();
        await vi.waitFor(() => expect(markCalls).toBe(4));
        await settle();
        const survivingCloser = toastClosers.at(-1)!;
        expect(survivingCloser).not.toHaveBeenCalled();

        // Retry remaining mark #1 -> succeeds -> dropMark closes the toast!
        markMode = ["ok"];
        capturedAgain?.();
        await vi.waitFor(() => expect(markCalls).toBe(5));
        await settle();
        expect(survivingCloser).toHaveBeenCalledTimes(1);

        // 2) talk #20 & [P14B-3]: local picture comment -> follow() confirms via said[] before talkSay rejects -> quiet()===true, NO failed bubble, AND confirmed resolves TRUE!
        const talkC = createTalk(app as unknown as App,{terminal:() => undefined,changed:() => undefined});
        body.append(inPage(talkC.root));
        talkC.setVisible(true);
        readCount = 0;
        talkC.show(sess,true);
        await vi.waitFor(() => expect(inPage(talkC.root).all.filter(e => e.className.includes("talk-picture") && e.all.some(c => c.tag === "img")).length).toBe(2));
        capturedReceiver = undefined;
        const locPics = inPage(talkC.root).all.filter(e => e.className.includes("talk-picture"));
        locPics[1].press();
        await vi.waitFor(() => expect(capturedReceiver).toBeDefined());
        const out = await capturedReceiver!.send({key:"f2/loc.png",name:"loc.png",shown:true},[{x:0.5,y:0.5,text:"안녕 핀"}]);
        expect(out && "confirmed" in out).toBe(true);
        await vi.waitFor(() => expect(rejectSay).toBeTypeOf("function"));
        const sayCall = (app.change as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0];
        expect(sayRequestId).toBeTruthy();
        resolveRead({state:"2",entries:[{kind:"user",id:"u1",at:Date.now(),text:"안녕"}],listens:true,busy:false,said:[{id:sayRequestId!,text:"안녕",at:Date.now(),reach:"waiting"}],entered:[]});
        await settle();
        expect(sayCall.quiet()).toBe(true);
        rejectSay(new RequestError("offline","끊김"));
        expect(await (out as {confirmed: Promise<boolean>}).confirmed).toBe(true);
        expect(inPage(talkC.root).textContent).not.toContain("보내지 못했습니다");

        // Final dispose closes any remaining markToasts cleanly:
        talkB.dispose();
        talkC.dispose();
    });

    it("assistant #25-#28 (panel.ts & entry.ts): older rules/work refresh, search race/cancel, system terminal guard, and finder ARIA", async () => {
        const {body} = setupDom();
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:() => undefined,removeItem:() => undefined});
        const {mountAssistant} = await import("../../web/assistant/panel.js");

        let ruleEnabled: boolean | undefined = true;
        let sessionState: "doing" | "done" = "doing";
        let statusSession: {project: string; session: string} | undefined = undefined;
        let statusKind: "off" | "idle" = "off";
        let searchCount = 0;
        const searchResolvers: ((v: unknown) => void)[] = [];
        let eventCb: ((events: {type: string}[], gap: boolean) => void) | undefined;

        const newestEntries = Array.from({length:40},(_,i) => ({id:`n${i}`,at:100 + i,kind:"answer",text:`new ${i}`}));
        const olderEntries = [
            {id:"old-auto",at:1,kind:"automation",rule:"r1",text:"아침 정리"},
            {id:"old-work",at:2,kind:"work",project:"p1",session:"s1",what:"started",text:"작업"},
        ];
        const app = {
            request:vi.fn((action: string, params?: Record<string,unknown>) => {
                if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"가게"}]});
                if (action === "assistantRead") {
                    if (params?.before === "n0") {
                        return Promise.resolve({
                            entries:olderEntries,more:false,
                            work:{s1:{project:"p1",session:"s1",state:sessionState,asks:false,tasks:[]}},
                            rules:ruleEnabled === undefined ? {} : {r1:ruleEnabled},
                        });
                    }
                    return Promise.resolve({
                        agreed:true,status:{state:statusKind,...(statusSession ? {session:statusSession} : {})},
                        working:0,missed:{done:0,attention:0,questions:0,answers:0},seen:"n39",more:true,
                        entries:[...newestEntries,{id:"sys-err",at:200,kind:"system",what:"failed"}],
                        work:{},
                        rules:{},
                    });
                }
                if (action === "assistantSearch") {
                    searchCount++;
                    return new Promise(r => { searchResolvers.push(r); });
                }
                return Promise.resolve({});
            }),
            onEvents:vi.fn((_ev: string[], cb: (events: {type: string}[], gap: boolean) => void) => { eventCb = cb; return () => undefined; }),
            failed:vi.fn(),
            say:vi.fn(),
            select:vi.fn(),
            open:vi.fn(),
            change:vi.fn(async () => ({value:undefined,told:false})),
            sessionName:() => "세션1",
        };

        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app as unknown as App);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("Claude가 답하지 못했습니다"));

        // #28: finder has initial aria-expanded="false" and aria-controls matching search.id
        const finder = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!;
        const searchBox = root.all.find(e => e.className.includes("talk-search"))!;
        expect(finder.getAttribute("aria-expanded")).toBe("false");
        expect(finder.getAttribute("aria-controls")).toBe(searchBox.getAttribute("id") ?? (searchBox as unknown as {id?: string}).id);

        // #27: system failure card omits dead "터미널 열기" when status.session is undefined / state === "off"
        const sysCard = root.all.find(e => e.dataset.entry === "sys-err")!;
        expect(sysCard.textContent).not.toContain("터미널 열기");

        // #25: load older page -> then delete rule & finish work -> background event refreshes older entries!
        const olderBtn = root.all.find(e => e.tag === "button" && e.textContent.includes("이전 대화 보기"))!;
        olderBtn.press();
        await vi.waitFor(() => expect(root.textContent).toContain("아침 정리"));
        expect(root.textContent).toContain("자동화 켜짐");

        ruleEnabled = undefined;
        sessionState = "done";
        statusSession = {project:"p1",session:"s-main"};
        statusKind = "idle";
        eventCb?.([{type:"automation.rules"}],false);
        await vi.waitFor(() => expect(root.textContent).toContain("삭제한 자동화"));
        // And now that status.session is active, system failure card shows "터미널 열기"!
        expect(root.all.find(e => e.dataset.entry === "sys-err")!.textContent).toContain("터미널 열기");

        // #26: overlapping search responses ignore stale #1 when #2 resolves first!
        finder.press();
        const searchInput = searchBox.all.find(e => e.tag === "input")! as StandInElement & {value: string; oninput?: () => void};
        searchInput.value = "foo";
        searchInput.dispatchEvent(new Event("input"));
        await new Promise(r => setTimeout(r,280));
        expect(searchCount).toBe(1);
        // Close and reopen search and run "foo" again:
        finder.press();
        finder.press();
        searchInput.value = "foo";
        searchInput.dispatchEvent(new Event("input"));
        await new Promise(r => setTimeout(r,280));
        expect(searchCount).toBe(2);
        // Newer #2 resolves first with "NEW-MATCH", stale #1 resolves later with "STALE-MATCH":
        searchResolvers[1]({entries:[{id:"m2",at:1,kind:"answer",text:"NEW-MATCH"}],more:false,work:{},rules:{}});
        await settle();
        expect(root.textContent).toContain("NEW-MATCH");
        searchResolvers[0]({entries:[{id:"m1",at:1,kind:"answer",text:"STALE-MATCH"}],more:false,work:{},rules:{}});
        await settle();
        expect(root.textContent).toContain("NEW-MATCH");
        expect(root.textContent).not.toContain("STALE-MATCH");

        panel.dispose();
    });
});
