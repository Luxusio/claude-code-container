import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const xtermState = vi.hoisted(() => ({
    instances:[] as Array<{options: {disableStdin?: boolean}; type: (data: string) => void}>,
}));
const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

vi.mock("@xterm/xterm",() => ({
    Terminal:class {
        type: (data: string) => void = () => undefined;
        cols = 80; rows = 24; modes = {bracketedPasteMode:false,mouseTrackingMode:"none"};
        buffer = {active:{type:"normal",baseY:0,getLine:() => undefined}};
        unicode = {activeVersion:"6"};
        parser = {registerCsiHandler:() => undefined};
        constructor(public options: {disableStdin?: boolean; theme?: unknown; windowsPty?: unknown}) { xtermState.instances.push(this); }
        loadAddon() {}
        focus() {}
        onData(cb: (data: string) => void) { this.type = cb; }
        attachCustomKeyEventHandler() {}
        open(root: StandInElement) { const s = new StandInElement("div"); s.className = "xterm-screen"; root.append(s); }
        write(_data: string, done: () => void) { done(); }
        resize() {}
        reset() {}
        paste() {}
        hasSelection() { return false; }
        clearSelection() {}
        dispose() {}
    },
}));
vi.mock("@xterm/addon-fit",() => ({FitAddon:class { proposeDimensions() { return {cols:80,rows:24}; } }}));
vi.mock("@xterm/addon-unicode11",() => ({Unicode11Addon:class {}}));
vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
vi.mock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));

import { inWindow } from "../terminal/adapters/window.js";
import { terminalSessions } from "../terminal/application/sessions.js";
import { TerminalReplay } from "../terminal/domain/replay.js";
import { TerminalError } from "../terminal/domain/session.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Project, Session } from "../../web/app/store.js";
import { leaveValue } from "../../web/app/written.js";
import { createTalk } from "../../web/talk/view.js";
import { createSurface } from "../../web/terminal/surface.js";
import { openTerminal } from "../../web/terminal/terminal.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver",class {
        constructor(cb: (entries: {isIntersecting: boolean}[]) => void) { setTimeout(() => cb([{isIntersecting:true}]),0); }
        observe() {}
        disconnect() {}
    });
    Object.assign(document,{
        hidden:false,
        activeElement:null,
        hasFocus:() => true,
        removeEventListener:vi.fn(),
        querySelector:() => null,
        querySelectorAll:() => [],
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            selectionStart?: number;
            selectionEnd?: number;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            setRangeText?: (r: string, s: number, e: number) => void;
            popoverTargetElement?: StandInElement | null;
            hidePopover?: () => void;
        };
        node.value = "";
        node.selectionStart = 0;
        node.selectionEnd = 0;
        node.scrollIntoView = () => undefined;
        node.checkVisibility = () => !node.hidden;
        node.setRangeText = (r: string, s: number, e: number) => {
            node.value = (node.value ?? "").slice(0,s) + r + (node.value ?? "").slice(e);
            node.selectionStart = node.selectionEnd = s + r.length;
        };
        Object.defineProperty(node,"childNodes",{get:() => node.children,configurable:true});
        Object.defineProperty(node,"parentElement",{get:() => (node as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(node,"tagName",{get:() => node.tag.toUpperCase(),configurable:true});
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    node.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        const origDispatch = node.dispatchEvent.bind(node);
        node.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (node as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(node,ev);
            return res;
        };
        (node as unknown as {click: () => void}).click = () => {
            node.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
        };
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.hidden) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel === "[data-thread]") return node.all.filter(e => e.dataset.thread !== undefined);
            if (sel.startsWith(".")) return node.all.filter(e => e.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        const origQs = node.querySelector.bind(node);
        node.querySelector = (sel: string) => {
            if (sel === "[aria-selected=true]") return node.all.find(e => e.getAttribute("aria-selected") === "true") ?? null;
            if (sel === '[role="log"]') return node.all.find(e => e.getAttribute("role") === "log") ?? null;
            if (sel.startsWith(".")) return node.all.find(e => e.className.split(" ").includes(sel.slice(1))) ?? null;
            return origQs(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => {
    xtermState.instances.length = 0;
    setupDom();
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Wave P4-B: terminal backend regressions", () => {
    it("P4B-1: pipe sessions ignore OSC 7501;? without calling shell.write; pty sessions still answer", () => {
        let onDataPipe!: (chunk: string) => void;
        let onDataPty!: (chunk: string) => void;
        const pipeWrite = vi.fn(() => { throw new TerminalError("invalid","pipe cannot write"); });
        const ptyWrite = vi.fn();
        let nextId = 0;
        const sessions = terminalSessions({
            now:() => 1000,
            id:() => "s" + (++nextId),
            changed() {},
            requests:new Set(),
            survivor:() => "gone",
            reclaim:async () => true,
            timeout:() => () => undefined,
            screen:() => ({write() {},resize() {},settled:async () => undefined,picture:async () => ({cols:80,rows:24,output:"",above:0}),dispose() {}}),
            open(cmd,_size,onData) {
                if (cmd.mode === "pipe") {
                    onDataPipe = onData;
                    return {pid:1,write:pipeWrite,resize() {},pause() {},resume() {},kill:async () => true};
                }
                onDataPty = onData;
                return {pid:2,write:ptyWrite,resize() {},pause() {},resume() {},kill:async () => true};
            },
        });
        sessions.start({project:"p1",client:"c1",size:{cols:80,rows:24},command:{mode:"pipe",file:"sh",args:[],cwd:"/p1",env:{}},refs:{runtime:"antigravity",checkouts:[],cwdRef:"c1",environment:"local",profile:"default"},label:"A"});
        expect(() => onDataPipe("\x1b]7501;?\x07")).not.toThrow();
        expect(pipeWrite).not.toHaveBeenCalled();

        sessions.start({project:"p1",client:"c1",size:{cols:80,rows:24},command:{mode:"pty",file:"sh",args:[],cwd:"/p1",env:{}},refs:{runtime:"claude",checkouts:[],cwdRef:"c1",environment:"local",profile:"default"},label:"B"});
        onDataPty("\x1b]7501;?\x07");
        expect(ptyWrite).toHaveBeenCalledTimes(1);
    });

    it("P4B-4: TerminalReplay screen is disposed across stop (without onExit), forget, dispose, and late chunks do not write to closed screen", async () => {
        const screens: Array<{write: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>}> = [];
        const onDatas: Array<(chunk: string) => void> = [];
        let nextId = 0;
        const sessions = terminalSessions({
            now:() => ++nextId * 100,
            id:() => "s" + (++nextId),
            changed() {},
            requests:new Set(),
            survivor:() => "gone",
            reclaim:async () => true,
            timeout:() => () => undefined,
            screen:() => {
                const s = {
                    write:vi.fn(),
                    resize() {},
                    settled:async () => undefined,
                    picture:async () => ({cols:80,rows:24,output:"pic",above:1}),
                    dispose:vi.fn(),
                };
                screens.push(s);
                return s;
            },
            open(_cmd,_size,onData) {
                onDatas.push(onData);
                return {pid:10,write() {},resize() {},pause() {},resume() {},kill:async () => true};
            },
        });
        const big = "x".repeat(300_000);
        const s1 = sessions.start({project:"p1",client:"c1",size:{cols:80,rows:24},command:{mode:"pty",file:"sh",args:[],cwd:"/p1",env:{}},refs:{runtime:"shell",checkouts:[],cwdRef:"c1",environment:"local",profile:"default"},label:"S"});
        onDatas[0](big);
        expect(screens.length).toBe(1);
        // Stop without onExit firing -> end() closes replay and disposes screen!
        await sessions.stop("p1",s1.id,"c1",1);
        await vi.waitFor(() => expect(screens[0].dispose).toHaveBeenCalledTimes(1));
        const writesBefore = screens[0].write.mock.calls.length;
        // Late chunk after close must NOT call screen.write:
        onDatas[0](big);
        expect(screens[0].write.mock.calls.length).toBe(writesBefore);

        // dispose() closes remaining active sessions' replay screens even without onExit:
        sessions.start({project:"p1",client:"c1",size:{cols:80,rows:24},command:{mode:"pty",file:"sh",args:[],cwd:"/p1",env:{}},refs:{runtime:"shell",checkouts:[],cwdRef:"c1",environment:"local",profile:"default"},label:"S"});
        onDatas[1](big);
        expect(screens.length).toBe(2);
        await sessions.dispose();
        await vi.waitFor(() => expect(screens[1].dispose).toHaveBeenCalledTimes(1));

        // Direct TerminalReplay checks:
        // 1) close() BEFORE 256KB followed by >256KB chunk creates 0 screens (no undisposed screen leak):
        const createdBefore = vi.fn(() => ({write:vi.fn(),resize:vi.fn(),settled:vi.fn(async () => undefined),picture:vi.fn(async () => ({cols:80,rows:24,output:"",above:0})),dispose:vi.fn()}));
        const r1 = new TerminalReplay({cols:80,rows:24},createdBefore);
        r1.append("small");
        r1.close();
        r1.append(big);
        expect(createdBefore).not.toHaveBeenCalled();

        // 2) close() AFTER 256KB followed by late chunk crossing a resize boundary must NOT call screen.resize/write/settled:
        const scr2 = {write:vi.fn(),resize:vi.fn(),settled:vi.fn(async () => undefined),picture:vi.fn(async () => ({cols:80,rows:24,output:"p",above:1})),dispose:vi.fn()};
        const r2 = new TerminalReplay({cols:80,rows:24},() => scr2);
        r2.append("a".repeat(8192 * 33));
        r2.resize({cols:120,rows:40});
        r2.append("b".repeat(8192));
        r2.close();
        expect(r2.read(0).picture).toBeDefined();
        const writesAfterClose = scr2.write.mock.calls.length;
        const resizesAfterClose = scr2.resize.mock.calls.length;
        const settledAfterClose = scr2.settled.mock.calls.length;
        // Push enough blocks to shift the resize boundary past start:
        r2.append("c".repeat(8192 * 34));
        expect(scr2.write.mock.calls.length).toBe(writesAfterClose);
        expect(scr2.resize.mock.calls.length).toBe(resizesAfterClose);
        expect(scr2.settled.mock.calls.length).toBe(settledAfterClose);
        // Picture is invalidated once post-close overflow advances start past the frozen picture boundary:
        expect(r2.read(0).picture).toBeUndefined();
    });

    it("P4B-5: inWindow removes stdin/stdout error listeners on normal exit and when setRawMode throws", async () => {
        const fakeStdin = Object.assign(new EventEmitter(),{setRawMode:vi.fn(),resume:vi.fn(),pause:vi.fn()});
        const fakeStdout = Object.assign(new EventEmitter(),{write:vi.fn(() => true),columns:80,rows:24});
        const origIn = Object.getOwnPropertyDescriptor(process,"stdin")!;
        const origOut = Object.getOwnPropertyDescriptor(process,"stdout")!;
        Object.defineProperty(process,"stdin",{value:fakeStdin,configurable:true});
        Object.defineProperty(process,"stdout",{value:fakeStdout,configurable:true});
        try {
            await inWindow(() => ({type() {},resized() {},leave() {},outcome:Promise.resolve({kind:"ended",code:0})}),() => ({closed:async () => undefined,told:async () => undefined}));
            expect(fakeStdin.listenerCount("error")).toBe(0);
            expect(fakeStdout.listenerCount("error")).toBe(0);

            fakeStdin.setRawMode.mockImplementationOnce(() => { throw new Error("raw mode failed"); });
            await expect(inWindow(() => ({type() {},resized() {},leave() {},outcome:new Promise(() => undefined)}),() => ({closed:async () => undefined,told:async () => undefined}))).rejects.toThrow("raw mode failed");
            expect(fakeStdin.listenerCount("error")).toBe(0);
            expect(fakeStdout.listenerCount("error")).toBe(0);
        } finally {
            Object.defineProperty(process,"stdin",origIn);
            Object.defineProperty(process,"stdout",origOut);
        }
    });
});

describe("Wave P4-B: terminal web UI regressions", () => {
    it("P4B-2 & P4B-3: re-arms input.awaiting on reconnect and converts stale offlineNote on not-found/owner-absent", async () => {
        // Case 1 (P4B-2): offline initial read -> reconnect owner:false with held sessionClaim -> typing during inherit does NOT show offlineNote and delivers once claimed!
        let readCalls = 0;
        let resolveClaim!: (v: {lease: number}) => void;
        const sentInput: string[] = [];
        const term1 = openTerminal({project:"p1",id:"s1"},{
            client:"tab1",
            image:async () => ({path:"/img"}),
            ended:vi.fn(),
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "sessionRead") {
                    readCalls++;
                    if (readCalls === 1) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                    if (readCalls === 2) return {data:"",cursor:0,gap:false,owner:false,exited:false,state:"running",cols:80,rows:24};
                    return new Promise(() => undefined);
                }
                if (action === "sessionClaim") return new Promise<{lease: number}>(r => { resolveClaim = r; });
                if (action === "sessionInput") { sentInput.push(String(params?.data)); return {}; }
                return {};
            }) as unknown as App["request"],
        },true);
        Object.defineProperty(term1.root,"clientWidth",{value:600});
        Object.defineProperty(term1.root,"clientHeight",{value:400});
        term1.setVisible(true);
        await vi.waitFor(() => expect(readCalls).toBe(1));
        await vi.waitFor(() => expect(term1.status().connected).toBe(false));
        term1.wake();
        await vi.waitFor(() => expect(resolveClaim).toBeTypeOf("function"));
        xtermState.instances[0].type("ls\r");
        expect(term1.status().note?.text ?? "").not.toContain("연결이 끊겨");
        resolveClaim({lease:7});
        await vi.waitFor(() => expect(sentInput).toContain("ls\r"));
        term1.dispose();

        // Case 2 (P4B-3): offlineNote active -> sessionRead rejects with owner-absent (cursor 0) -> converts to undelivered AND preserves empty:true; not-found -> converts to undelivered!
        for (const code of ["owner-absent","not-found"] as const) {
            let phase = 0;
            let inputFailed = false;
            let rejectRead2: ((err: unknown) => void) | undefined;
            const term2 = openTerminal({project:"p1",id:"s2-" + code},{
                client:"tab1",
                image:async () => ({path:"/img"}),
                ended:vi.fn(),
                request:vi.fn(async (action: string, _params?: Record<string,unknown>, signal?: AbortSignal) => {
                    if (action === "sessionRead") {
                        phase++;
                        if (phase === 1) return {data:"",cursor:0,gap:false,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24};
                        if (inputFailed) return new Promise((_,rej) => { rejectRead2 = rej; });
                        return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    }
                    if (action === "sessionInput") {
                        inputFailed = true;
                        throw new RequestError("offline","offline",undefined,{kind:"outside"});
                    }
                    return {};
                }) as unknown as App["request"],
            },true);
            Object.defineProperty(term2.root,"clientWidth",{value:600});
            Object.defineProperty(term2.root,"clientHeight",{value:400});
            term2.setVisible(true);
            await vi.waitFor(() => expect(term2.status().owner).toBe(true));
            xtermState.instances.at(-1)!.type("a");
            await vi.waitFor(() => expect(term2.status().note?.text).toContain("연결이 끊겨"));
            await vi.waitFor(() => expect(rejectRead2).toBeTypeOf("function"));
            rejectRead2!(new RequestError(code,code,undefined,{kind:"state"}));
            await vi.waitFor(() => expect(term2.status().state).toBe(code === "not-found" ? "gone" : "lost"));
            expect(term2.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
            if (code === "owner-absent") expect(term2.status().empty).toBe(true);
            term2.dispose();
        }
    });

    it("P4B-6 & P4B-7: terminal.css caps .term .note height with scroll and surface.ts removes nested aria-live", () => {
        const css = readFileSync(join(process.cwd(),"web/terminal/terminal.css"),"utf8");
        expect(css).toMatch(/\.term \.note\{[^}]*max-height:45%[^}]*overflow-y:auto/);
        const app = {failed:vi.fn()} as unknown as App;
        const surface = createSurface(app);
        const [stage,note] = surface.nodes as unknown as StandInElement[];
        const opening = stage.all.find(e => e.className === "opening")!;
        expect(opening.getAttribute("aria-live")).toBeNull();
        expect(note.getAttribute("aria-live")).toBeNull();
        surface.dispose();
    });
});

describe("Wave P4-B: talk regressions", () => {
    it("P4B-8, P4B-9, P4B-10: no talkMark on taken messages, takeBack check before retrying unsure other-session failure, and @mention refresh on caret move", async () => {
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);
        const calls: Array<{action: string; params: Record<string,unknown>}> = [];
        let readAnswer: Record<string,unknown> = {entries:[],said:[],entered:[],taken:[],listens:true,busy:false};
        let s1VerifyAnswer: Record<string,unknown> | undefined;
        let holdFindFoo: ((files: string[]) => void) | undefined;
        const seenTalkRead = new Set<string>();
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown> = {}, signal?: AbortSignal) => {
                calls.push({action,params});
                if (action === "talkFind") {
                    if (params.query === "foo" && !holdFindFoo) return new Promise<{files: string[]}>(r => { holdFindFoo = files => r({files}); });
                    return {files:[String(params.query) + ".ts"]};
                }
                if (action === "talkRead") {
                    if (params.wait === 0) return params.session === "s1" && s1VerifyAnswer ? s1VerifyAnswer : readAnswer;
                    const key = String(params.session ?? "") + ":" + JSON.stringify(readAnswer);
                    if (seenTalkRead.has(key)) return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    seenTalkRead.add(key);
                    return readAnswer;
                }
                if (action === "talkUnsay") return {taken:false};
                if (action === "talkSay") throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"});
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const s1: Session = {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",mode:"pty",refs:{runtime:"claude"}} as Session;
        const s2: Session = {id:"s2",project:"p1",title:"S2",state:"running",source:"ccc",mode:"pty",refs:{runtime:"claude"}} as Session;
        const talk = createTalk(app,{terminal:vi.fn(),changed:vi.fn(),session:id => id === "s1" ? s1 : id === "s2" ? s2 : undefined});
        document.body.append(talk.root as unknown as Node);
        talk.setVisible(true);
        talk.show(s1,true,false);
        await vi.waitFor(() => expect(calls.some(c => c.action === "talkRead")).toBe(true));

        // P4B-10: type "@foo @bar", open mention for @bar, move caret to @foo -> queries talkFind("foo")!
        const field = inPage(talk.root).all.find(e => e.tag === "textarea") as StandInElement & {value: string; selectionStart: number; selectionEnd: number};
        field.value = "@foo @bar";
        field.selectionStart = field.selectionEnd = 9;
        field.dispatchEvent(new Event("input"));
        await vi.waitFor(() => expect(calls.some(c => c.action === "talkFind" && c.params.query === "bar")).toBe(true));
        const namesBox = inPage(talk.root).all.find(e => e.className.includes("talk-names"))!;
        await vi.waitFor(() => expect(namesBox.hidden).toBe(false));
        // ArrowDown keyup at same caret does NOT re-query talkFind:
        const findCountBefore = calls.filter(c => c.action === "talkFind").length;
        field.dispatchEvent(Object.assign(new Event("keyup"),{key:"ArrowDown"}));
        expect(calls.filter(c => c.action === "talkFind").length).toBe(findCountBefore);
        // Move caret to "@foo" (pos 4) and click -> immediately hides stale "@bar" popup while talkFind("foo") loads, then opens "@foo" options!
        field.selectionStart = field.selectionEnd = 4;
        field.dispatchEvent(new Event("click"));
        await vi.waitFor(() => expect(holdFindFoo).toBeTypeOf("function"));
        expect(namesBox.hidden).toBe(true);
        holdFindFoo!(["foo.ts"]);
        await vi.waitFor(() => expect(namesBox.hidden).toBe(false));
        expect(namesBox.textContent).toContain("foo.ts");

        // P4B-9: direct talkSay on s1 fails unconfirmed (unsure:true, stamps own.session="s1"), move room to s2, retry -> checks s1 via talkUnsay+talkRead and does NOT double-send if s1 already delivered!
        field.value = "중복금지";
        field.dispatchEvent(new Event("input"));
        const submitBtn = inPage(talk.root).all.find(e => e.tag === "button" && e.className.includes("talk-send"))!;
        click(submitBtn);
        await vi.waitFor(() => expect(calls.some(c => c.action === "talkSay")).toBe(true));
        const reqId = String(calls.find(c => c.action === "talkSay")!.params.requestId);
        // Switch room key to main and show s2 (other session): s2 has NOT entered reqId, while s1 verify returns entered:[reqId]!
        talk.move("s1","main p1");
        readAnswer = {entries:[],said:[],entered:[],taken:[],listens:true,busy:false};
        s1VerifyAnswer = {entries:[],said:[],entered:[reqId],taken:[],listens:true,busy:false};
        const s2Say = vi.fn(async () => "s2");
        talk.show(s2,true,false,{key:"main p1",project:"p1",placeholder:"p1",empty:"p1",say:s2Say});
        await vi.waitFor(() => expect(inPage(talk.root).all.some(e => e.tag === "button" && e.textContent === "다시 보내기")).toBe(true));
        calls.length = 0;
        const retryBtn = inPage(talk.root).all.find(e => e.tag === "button" && e.textContent === "다시 보내기")!;
        click(retryBtn);
        await vi.waitFor(() => expect(calls.some(c => c.action === "talkUnsay" && c.params.session === "s1")).toBe(true));
        await vi.waitFor(() => expect(app.say).toHaveBeenCalledWith("이미 전달된 말입니다."));
        expect(s2Say).not.toHaveBeenCalled();

        // P4B-8: draw() prune path in web/talk/view.ts after talkRead already populated mine.answer —
        // late-merged taken message must NOT flush talkMark while entered message DOES flush talkMark!
        const takenId = "taken-1";
        const enteredId = "entered-1";
        const sMark: Session = {id:"s-mark-p4b8",project:"p1",title:"SMark",state:"running",source:"ccc",mode:"pty",refs:{runtime:"claude"}} as Session;
        calls.length = 0;
        readAnswer = {entries:[],said:[],entered:[enteredId],taken:[takenId],listens:true,busy:false};
        const talk2 = createTalk(app,{terminal:vi.fn(),changed:vi.fn(),session:id => id === sMark.id ? sMark : undefined});
        document.body.append(talk2.root as unknown as Node);
        talk2.setVisible(true);
        talk2.show(sMark,true,false);
        // Wait until follow() completes initial talkRead (populating mine.answer) and starts the next long-poll talkRead:
        await vi.waitFor(() => expect(calls.filter(c => c.action === "talkRead" && c.params.session === sMark.id).length).toBeGreaterThanOrEqual(2));
        calls.length = 0;
        // Now merge persisted own entries via leaveValue -> triggers onLeft -> moved -> late(redraw) -> draw() prune directly!
        leaveValue("talk " + sMark.id,{
            draft:"",
            files:[],
            own:[
                {id:takenId,text:"hi taken",at:1,sent:true,mark:{file:"f-taken",pins:[{x:0.5,y:0.5,text:"taken pin"}]}},
                {id:enteredId,text:"hi entered",at:2,sent:true,mark:{file:"f-entered",pins:[{x:0.2,y:0.8,text:"entered pin"}]}},
            ],
        });
        await vi.waitFor(() => expect(calls.some(c => c.action === "talkMark" && c.params.file === "f-entered")).toBe(true));
        await new Promise(r => setTimeout(r,20));
        expect(calls.filter(c => c.action === "talkMark").map(c => c.params.file)).toEqual(["f-entered"]);
        expect(inPage(talk2.root).all.some(e => e.tag === "button" && e.textContent === "다시 보내기")).toBe(false);
        talk.dispose();
        talk2.dispose();
    });
});

describe("Wave P4-B: threads web UI regressions", () => {
    it("P4B-14 & P4B-15: gone open thread rests focus on .thread-head when hiding headMore; archive reloads unloaded session or blocks external session", async () => {
        const proj: Project = {id:"p1",name:"P1",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]} as Project;
        let sessionsList: Session[] = [
            {id:"ext1",project:"p1",title:"외부",state:"running",source:"external",mode:"pty",refs:{runtime:"claude"}} as Session,
        ];
        const loadSessions = vi.fn(async () => undefined);
        setPage({
            store:{
                projects:() => [proj],
                project:() => proj,
                sessions:() => sessionsList,
                session:(_p: string, id?: string) => sessionsList.find(s => s.id === id),
                options:() => ({defaultTool:"claude",missing:[]}),
                loadSessions,
                on:() => () => undefined,
            },
            connection:{online:() => true,onChange:() => () => undefined},
            newSession:vi.fn(),
        } as never);
        let threadList = [
            {id:"t1",title:"스레드 1",tool:"claude",at:100,state:"resting",session:"s-unloaded",runs:false},
            {id:"t-ext",title:"외부 스레드",tool:"claude",at:90,state:"running",session:"ext1",runs:true},
        ];
        let emitEvent: ((e: unknown[], gap: boolean) => void) | undefined;
        const seenThreadTalkRead = new Set<string>();
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown> = {}, signal?: AbortSignal) => {
                if (action === "threadRead") return {had:true,turns:10,stopped:false,most:3,threads:threadList,decisions:[]};
                if (action === "threadTalk") return {entries:[],more:false,readable:true};
                if (action === "talkRead") {
                    const key = String(params.session ?? "");
                    if (params.wait !== 0 && seenThreadTalkRead.has(key)) return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    seenThreadTalkRead.add(key);
                    return {entries:[],said:[],entered:[],listens:true,busy:false};
                }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_types: string[], cb: (e: unknown[], gap: boolean) => void) => { emitEvent = cb; return () => undefined; },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const view = createProjectTalk(app,() => document.createElement("div"));
        document.body.append(view.root as unknown as Node);
        view.setVisible(true);
        view.show(proj,true);
        await vi.waitFor(() => expect(inPage(view.root).all.some(e => e.dataset.thread === "t1")).toBe(true));

        // P4B-15: open menu on external thread -> "보관" is blocked; open menu on unloaded session thread -> clicking "보관" calls store.loadSessions and reports error if still missing!
        const rows = inPage(view.root).all.filter(e => e.className.includes("thread-row"));
        const extMore = rows.find(r => r.textContent.includes("외부 스레드"))!.all.find(e => e.dataset.action === "thread-more") as StandInElement & {popoverTargetElement: StandInElement};
        extMore.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        const extArchive = extMore.popoverTargetElement.all.find(e => e.dataset.action === "archive")!;
        expect(extArchive.getAttribute("aria-disabled")).toBe("true");
        expect(extArchive.textContent).toContain("다른 터미널의 세션은 여기서 보관할 수 없습니다.");

        const t1More = rows.find(r => r.textContent.includes("스레드 1"))!.all.find(e => e.dataset.action === "thread-more") as StandInElement & {popoverTargetElement: StandInElement};
        t1More.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        const t1Archive = t1More.popoverTargetElement.all.find(e => e.dataset.action === "archive")!;
        expect(t1Archive.getAttribute("aria-disabled")).toBeNull();
        click(t1Archive);
        await vi.waitFor(() => expect(loadSessions).toHaveBeenCalledWith("p1"));
        await vi.waitFor(() => expect(app.say).toHaveBeenCalledWith(expect.stringContaining("세션 정보를 찾을 수 없어"),"error"));

        // If loadSessions reveals that the previously unloaded session is actually external, report the external-session message instead of missing-session:
        (app.say as ReturnType<typeof vi.fn>).mockClear();
        loadSessions.mockImplementationOnce(async () => {
            sessionsList = [...sessionsList,{id:"s-unloaded",project:"p1",title:"외부 늦게 로드됨",state:"running",source:"external",mode:"pty",refs:{runtime:"claude"}} as Session];
        });
        click(t1Archive);
        await vi.waitFor(() => expect(app.say).toHaveBeenCalledWith("다른 터미널의 세션은 여기서 보관할 수 없습니다.","error"));
        sessionsList = sessionsList.filter(s => s.id !== "s-unloaded");

        // P4B-14: open t1, type draft in beside, focus headMore, remove t1 from threadRead -> headMore hides and focus rests on .thread-head!
        const t1Btn = inPage(view.root).all.find(e => e.dataset.thread === "t1")!;
        click(t1Btn);
        const openPane = inPage(view.root).all.find(e => e.className.includes("thread-open"))!;
        const besideField = openPane.all.find(e => e.tag === "textarea") as StandInElement & {value: string};
        besideField.value = "남긴 초안";
        besideField.dispatchEvent(new Event("input"));
        const head = openPane.all.find(e => e.className.includes("thread-head"))!;
        const headMore = head.all.find(e => e.dataset.action === "thread-more")!;
        headMore.focus();
        expect(document.activeElement).toBe(headMore);
        threadList = [];
        emitEvent?.([{type:"thread.changed",project:"p1"}],false);
        await vi.waitFor(() => expect(headMore.hidden).toBe(true));
        expect(document.activeElement).toBe(head);
        view.dispose();
    });
});
