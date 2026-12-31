import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Ask } from "../../src/agent/application/asks.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));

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
        hasFocus:() => true,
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
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    return {body};
}

describe("Pass 12 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("terminal #1: queued early input is never flushed via sessionInput when first sessionRead returns exited:true", async () => {
        const {body} = setupDom();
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
                cols = 80; rows = 24; options = {}; modes = {}; unicode = {activeVersion:"6"};
                parser = {registerCsiHandler:() => undefined};
                open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
                loadAddon() {}
                write(_data: string, cb?: () => void) { cb?.(); }
                onData(fn: (data: string) => void) { onDataCb = fn; return {dispose() {}}; }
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

        const {openTerminal} = await import("../../web/terminal/terminal.js");
        let resolveRead!: (v: unknown) => void;
        const sentActions: string[] = [];
        const ports = {
            client:"c1",
            image:vi.fn(async () => ({path:""})),
            ended:vi.fn(),
            request:vi.fn((action: string) => {
                sentActions.push(action);
                if (action === "sessionRead") return new Promise(r => { resolveRead = r; });
                return Promise.resolve({});
            }),
        };
        const term = openTerminal({project:"p",id:"s-exit"},ports as never,true);
        Object.assign(term.root,{clientHeight:100,clientWidth:100});
        body.append(inPage(term.root));
        term.setVisible(true);
        await vi.waitFor(() => expect(sentActions).toContain("sessionRead"));

        // Queue early input while connecting before first sessionRead returns:
        onDataCb?.("ls\r");
        await settle();
        expect(sentActions.filter(a => a === "sessionInput")).toHaveLength(0);

        // First sessionRead returns owner:true + lease:1 + exited:true -> MUST NOT flush sessionInput!
        resolveRead({owner:true,lease:1,cursor:6,gap:false,exited:true,state:"exited",data:"done\r\n",cols:80,rows:24});
        await settle();
        expect(sentActions.filter(a => a === "sessionInput")).toHaveLength(0);
        term.dispose();
    });

    it("live #2 & #4: takeInput.reset() clears held/keys/touch across view switches, and touch focuses field on tap only (not drag-scroll)", async () => {
        const {body} = setupDom();
        const {takeInput} = await import("../../web/live/input.js");
        const surface = inPage(document.createElement("div"));
        const field = inPage(document.createElement("textarea")) as StandInElement & {value: string};
        field.value = "";
        body.append(surface,field);
        const sent: unknown[] = [];
        const releasedCaptures: number[] = [];
        (surface as unknown as {setPointerCapture: (id: number) => void}).setPointerCapture = () => undefined;
        (surface as unknown as {hasPointerCapture: (id: number) => boolean}).hasPointerCapture = () => true;
        (surface as unknown as {releasePointerCapture: (id: number) => void}).releasePointerCapture = id => { releasedCaptures.push(id); };

        let focusCount = 0;
        const origFocus = field.focus.bind(field);
        field.focus = () => { focusCount++; origFocus(); };

        const {reset} = takeInput(surface as unknown as HTMLElement,field as unknown as HTMLTextAreaElement,{
            send:(...items) => sent.push(...items),
            at:e => ({x:e.clientX,y:e.clientY}),
            picks:() => false,
        });

        // #4: Touch drag-scroll MUST NOT focus field on pointerdown or pointerup!
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{pointerType:"touch",pointerId:10,button:0,isPrimary:true,clientX:10,clientY:10}));
        expect(focusCount).toBe(0);
        surface.dispatchEvent(Object.assign(new Event("pointermove",{bubbles:true}),{pointerType:"touch",pointerId:10,clientX:10,clientY:90}));
        surface.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerType:"touch",pointerId:10,clientX:10,clientY:90}));
        expect(focusCount).toBe(0);
        expect(sent.some(i => (i as {type: string}).type === "wheel")).toBe(true);
        expect(sent.some(i => (i as {type: string}).type === "press")).toBe(false);

        // #4: Touch tap (!moved) focuses field and sends press + release on pointerup!
        sent.length = 0;
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{pointerType:"touch",pointerId:11,button:0,isPrimary:true,clientX:20,clientY:20}));
        expect(focusCount).toBe(0);
        surface.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerType:"touch",pointerId:11,clientX:21,clientY:21}));
        expect(focusCount).toBe(1);
        expect(sent).toEqual([{type:"press",x:21,y:21,button:"left"},{type:"release",x:21,y:21,button:"left"}]);

        // #2: Hold mouse button + key + pending touch + field.value, call reset(), then fire pointerup/lostpointercapture/blur -> ZERO stray events!
        sent.length = 0;
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{pointerType:"mouse",pointerId:3,button:0,clientX:50,clientY:50}));
        field.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"a",code:"KeyA",getModifierState:() => false}));
        surface.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{pointerType:"touch",pointerId:12,button:0,isPrimary:true,clientX:30,clientY:30}));
        field.value = "pending-ime";
        sent.length = 0;

        reset();
        expect(releasedCaptures).toEqual([3]);
        expect(field.value).toBe("");
        surface.dispatchEvent(Object.assign(new Event("lostpointercapture",{bubbles:true}),{pointerType:"mouse",pointerId:3,button:-1,clientX:0,clientY:0}));
        surface.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerType:"mouse",pointerId:3,button:0,clientX:50,clientY:50}));
        surface.dispatchEvent(Object.assign(new Event("pointerup",{bubbles:true}),{pointerType:"touch",pointerId:12,clientX:30,clientY:30}));
        field.dispatchEvent(new Event("blur"));
        expect(sent).toEqual([]);
    });

    it("git #2: stale/unchanged/failed poll() does not clear Folder.own before post-write poll delivers Status", async () => {
        setupDom();
        const {Folder} = await import("../../web/git/folder.js");
        const {Choices} = await import("../../web/git/choices.js");

        const statusOwnFlags: boolean[] = [];
        const pollResolvers: {resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        let writeResolve!: (v: unknown) => void;

        const app = {
            request:vi.fn((action: string) => {
                if (action === "gitRepositories") return Promise.resolve({repositories:[{checkout:"c1",name:"repo",path:"/repo"}]});
                if (action === "gitStatus") return new Promise((resolve,reject) => { pollResolvers.push({resolve,reject}); });
                return Promise.resolve({});
            }),
            change:vi.fn(async ({run}: {run: (send: (a: string, p: object) => Promise<unknown>) => Promise<unknown>}) => {
                const value = await run(() => new Promise(r => { writeResolve = r; }));
                return {value,told:false};
            }),
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
        };
        const folder = new Folder(app as unknown as App,{project:"p",checkout:"c1"},new Choices(() => undefined),{
            draw:vi.fn(),
            status:async (_before,own) => { statusOwnFlags.push(own); },
            references:vi.fn(),
            same:vi.fn(async () => undefined),
            readable:vi.fn(),
            failed:vi.fn(),
            gone:vi.fn(),
            attempt:vi.fn(async (_a,w) => w(() => true)),
            none:vi.fn(),
        });
        folder.show(true);
        await vi.waitFor(() => expect(pollResolvers.length).toBeGreaterThanOrEqual(1));
        // Initial poll succeeds (own = false):
        pollResolvers.shift()!.resolve({stamp:"s0",head:"1".repeat(40),changes:[],refs:"r0",conflicts:0,running:false,untrusted:false});
        await vi.waitFor(() => expect(statusOwnFlags).toEqual([false]));

        // Start write -> while write is in flight, background poll #1 starts:
        const writing = folder.write([{request:{kind:"stage",files:["a.txt"]},seen:{}}],{done:() => undefined});
        await settle();
        const poll1 = folder.poll();
        await settle();
        expect(pollResolvers).toHaveLength(1);

        // Write finishes -> post-write poll #2 starts:
        writeResolve({state:"done"});
        await writing;
        const poll2 = folder.poll();
        await settle();
        expect(pollResolvers).toHaveLength(2);

        // Mid-write poll #1 resolves first with {unchanged:true} -> MUST NOT clear `own`!
        pollResolvers.shift()!.resolve({unchanged:true});
        await poll1;

        // Post-write poll #2 delivers new Status -> MUST still have own === true!
        pollResolvers.shift()!.resolve({stamp:"s1",head:"1".repeat(40),changes:[],refs:"r1",conflicts:0,running:false,untrusted:false});
        await poll2;
        expect(statusOwnFlags).toEqual([false,true]);

        // Subsequent external poll #3 sees own === false (cleared after post-write poll #2 succeeded):
        const poll3 = folder.poll();
        await settle();
        pollResolvers.shift()!.resolve({stamp:"s2",head:"1".repeat(40),changes:[],refs:"r2",conflicts:0,running:false,untrusted:false});
        await poll3;
        expect(statusOwnFlags).toEqual([false,true,false]);
        folder.dispose();
    });

    it("threads #1: closing and elsewhere-held waiting threads are excluded from drawAsks, waiting count, and .thread-waits", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const listeners = new Set<() => void>();
        let sessions = [
            {id:"s-wait",project:"p",source:"ccc" as const,title:"진짜 대기",state:"running" as const,refs:{runtime:"claude"}},
            {id:"s-close",project:"p",source:"ccc" as const,title:"닫히는 대기",state:"running" as const,closed:undefined as number | undefined,refs:{runtime:"claude"}},
        ];
        const proj = {id:"p",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p",state:"ready" as const}]};
        const store = {
            projects:() => [proj],
            project:(id: string) => id === "p" ? proj : undefined,
            sessions:(id: string) => id === "p" ? sessions : [],
            session:(p: string, id: string) => p === "p" ? sessions.find(s => s.id === id) : undefined,
            options:() => ({defaultTool:"claude",missing:[]}),
            listed:() => "read" as const,
            loadSessions:vi.fn(async () => undefined),
            on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
        };
        const readAnswer = {
            turns:1,stopped:false,most:3,decisions:[],
            threads:[
                {id:"th-wait",project:"p",session:"s-wait",tool:"claude",title:"진짜 대기",state:"waiting",runs:true,at:1,asks:[{id:"a1",tool:"Bash",about:{command:"ls"}} as Ask]},
                {id:"th-close",project:"p",session:"s-close",tool:"claude",title:"닫히는 대기",state:"waiting",runs:true,at:2,asks:[{id:"a2",tool:"Bash",about:{command:"pwd"}} as Ask]},
                {id:"th-else",project:"p",tool:"claude",title:"외부 대기",state:"waiting",runs:false,open:true,at:3},
            ],
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "threadRead") return readAnswer;
                if (action === "talkRead") return {state:"1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return {};
            }),
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
            change:vi.fn(),
        };
        setPage({app:app as unknown as App,store:store as never,connection:{online:() => true,onChange:() => () => undefined} as never,terminal:{client:"c"} as never,newSession:vi.fn(),open:vi.fn(),failed:vi.fn()});
        const {createProjectTalk} = await import("../../web/threads/view.js");
        const view = createProjectTalk(app as unknown as App,() => document.createElement("div"));
        body.append(inPage(view.root));
        view.setVisible(true);
        view.show(proj as never,true);
        await settle();

        // Initially th-wait and th-close are waiting (th-else is open && !runs -> elsewhere, excluded from asks and waiting count!):
        const askCount = () => inPage(view.root).all.filter(e => e.className.split(" ").includes("thread-ask")).length;
        const sideToggleText = () => inPage(view.root).all.find(e => e.dataset.action === "threads")?.textContent ?? "";
        expect(askCount()).toBe(2);
        expect(sideToggleText()).toContain("답변 필요 2");

        // Local store marks s-close closed BEFORE next threadRead -> ask card drops to 1 and badge drops to "답변 필요 1"!
        sessions = [sessions[0],{...sessions[1],closed:Date.now()}];
        for (const fn of listeners) fn();
        await settle();
        expect(askCount()).toBe(1);
        expect(sideToggleText()).toContain("답변 필요 1");
        view.dispose();
    });

    it("assistant #2: cross-tab draft arriving on collapsed focused offer card reveals textarea and moves focus off hidden 고치기 button", async () => {
        const {body} = setupDom();
        // Distinct HTMLTextAreaElement class so a focused button (StandInElement) is NOT treated as an HTMLTextAreaElement!
        vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
        vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
        vi.stubGlobal("cancelAnimationFrame",vi.fn());
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
        const {setPage} = await import("../../web/app/page.js");
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);
        const written = await import("../../web/app/written.js");
        const onLeftCbs: (() => void)[] = [];
        const leftData = new Map<string,unknown[]>();
        vi.spyOn(written,"onLeft").mockImplementation(fn => { onLeftCbs.push(fn); return () => undefined; });
        vi.spyOn(written,"take").mockImplementation(name => {
            const list = leftData.get(name) ?? [];
            leftData.delete(name);
            return list;
        });
        vi.spyOn(written,"keep").mockImplementation(() => undefined);

        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const offerEntry = {
            id:"off-1",kind:"offer" as const,at:1,text:"매일 테스트 실행",
            before:[{at:1,text:"테스트 실행해 줘"}],
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[offerEntry],more:false,work:{},rules:{}};
                if (action === "projectList") return {projects:[]};
                return {};
            }),
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            onEvents:vi.fn(() => () => undefined),
            change:vi.fn(),
        };
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app as unknown as App);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "고치기")).toBe(true));

        const editBtn = root.all.find(e => e.tag === "button" && e.textContent === "고치기")!;
        const card = root.all.find(e => e.contains(editBtn) && !!e.querySelector("textarea"))!;
        const ta = card.querySelector("textarea")! as StandInElement & {value: string};
        ta.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = ta; };
        editBtn.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = editBtn; };
        expect(ta.hidden).toBe(true);

        // Focus "고치기" button on the collapsed card, then receive cross-tab draft from closed Tab B:
        editBtn.focus();
        expect(document.activeElement).toBe(editBtn);
        leftData.set("assistant-answer off-1",["매일 빌드 및 테스트 실행"]);
        for (const cb of onLeftCbs) cb();

        // Textarea MUST become visible with the synced text, "고치기" hidden, and focus moved cleanly onto textarea!
        expect(ta.hidden).toBe(false);
        expect(editBtn.hidden).toBe(true);
        expect(ta.value).toBe("매일 빌드 및 테스트 실행");
        expect(document.activeElement).toBe(ta);
        panel.dispose();
    });
});
