import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));

import { coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { createMessages } from "../agent/application/messages.js";
import type { AgentHost } from "../agent/ports/host.js";
import { agentNotices } from "../inbox/adapters/agents.js";
import { createInbox } from "../inbox/application/inbox.js";
import type { Notice as ServerNotice } from "../inbox/domain/index.js";
import { inWindow } from "../terminal/adapters/window.js";
import type { Notice } from "../../web/app/answers.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { createReading } from "../../web/app/reading.js";
import type { Project, Session } from "../../web/app/store.js";
import { leaveValue } from "../../web/app/written.js";
import { mountAssistant } from "../../web/assistant/panel.js";
import { mountNotices } from "../../web/inbox/panel.js";
import { createTalk } from "../../web/talk/view.js";
import { mountItem } from "../../web/tasks/item.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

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
    const docTarget = new EventTarget();
    Object.assign(document,{
        hidden:false,
        activeElement:document.body,
        hasFocus:() => true,
        addEventListener:docTarget.addEventListener.bind(docTarget),
        removeEventListener:docTarget.removeEventListener.bind(docTarget),
        dispatchEvent:docTarget.dispatchEvent.bind(docTarget),
        querySelector:(sel: string) => inPage(document.body).querySelector(sel),
        querySelectorAll:(sel: string) => inPage(document.body).querySelectorAll(sel),
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            type?: string;
            checked?: boolean;
            disabled?: boolean;
            open?: boolean;
            scrollTop?: number;
            scrollHeight?: number;
            clientHeight?: number;
            selectionStart?: number;
            selectionEnd?: number;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            setRangeText?: (r: string, s: number, e: number) => void;
            popoverTargetElement?: StandInElement | null;
            hidePopover?: () => void;
        };
        node.value = "";
        node.open = false;
        node.scrollTop = 0;
        node.scrollHeight = 0;
        node.clientHeight = 0;
        node.selectionStart = 0;
        node.selectionEnd = 0;
        node.scrollIntoView = () => undefined;
        node.checkVisibility = () => {
            let cur: StandInElement | undefined = node;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        node.setRangeText = (r: string, s: number, e: number) => {
            node.value = (node.value ?? "").slice(0,s) + r + (node.value ?? "").slice(e);
            node.selectionStart = node.selectionEnd = s + r.length;
        };
        let hiddenVal = false;
        Object.defineProperty(node,"hidden",{
            get:() => hiddenVal,
            set(v: boolean) {
                hiddenVal = Boolean(v);
                const ae = document.activeElement as unknown as StandInElement | null;
                if (hiddenVal && ae && node.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            },
            configurable:true,
        });
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        Object.defineProperty(node,"childNodes",{get:() => node.children,configurable:true});
        Object.defineProperty(node,"childElementCount",{get:() => node.children.filter(c => typeof c !== "string").length,configurable:true});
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
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => sel.includes(",")
            ? sel.split(",").flatMap(part => origQsa(part.trim()))
            : origQsa(sel);
        const origMatches = node.matches.bind(node);
        node.matches = (sel: string) => {
            const parts: string[] = [];
            let cur = "", depth = 0;
            for (const ch of sel) {
                if (ch === "(" || ch === "[") depth++;
                else if (ch === ")" || ch === "]") depth--;
                if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; }
                else cur += ch;
            }
            if (cur.trim()) parts.push(cur.trim());
            return parts.some(p => {
                if (p === node.tag) return true;
                if (p.startsWith("input:not(")) {
                    if (node.tag !== "input") return false;
                    return !["checkbox","radio","file"].includes(node.type ?? "");
                }
                return origMatches(p);
            });
        };
        node.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = node; };
        const origRemove = node.remove.bind(node);
        node.remove = () => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && node.contains(ae)) (document as unknown as {activeElement: unknown}).activeElement = document.body;
            origRemove();
        };
        const origReplace = node.replaceChildren.bind(node);
        node.replaceChildren = (...items: (StandInElement | string)[]) => {
            const ae = document.activeElement as unknown as StandInElement | null;
            if (ae && ae !== node && node.contains(ae) && !items.some(i => i instanceof StandInElement && i.contains(ae))) {
                (document as unknown as {activeElement: unknown}).activeElement = document.body;
            }
            origReplace(...items);
        };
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
            if (sel === "[data-id]") {
                let cur: StandInElement | undefined = node;
                while (cur) { if ("id" in cur.dataset) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.className.split(" ").includes(sel.slice(1))) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => { setupDom(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Step 4 Wave P5-B regressions", () => {
    it("P5B-1: inWindow tracks alt-screen switches across >32 KiB writes and chunk boundaries", async () => {
        async function runWindow(chunks: string[]) {
            const {stdin,stdout} = process, before = Object.getOwnPropertyDescriptor(stdin,"setRawMode"), written: string[] = [];
            const spies = [
                vi.spyOn(stdout,"write").mockImplementation(text => { written.push(String(text)); return true; }),
                vi.spyOn(stdin,"resume").mockReturnValue(stdin),
                vi.spyOn(stdin,"pause").mockReturnValue(stdin),
            ];
            Object.defineProperty(stdin,"setRawMode",{value:() => stdin,configurable:true});
            try {
                await inWindow(win => ({
                    type() {}, resized() {}, leave() {},
                    outcome:(async () => {
                        for (const c of chunks) await win.write(c);
                        return {kind:"stopped" as const};
                    })(),
                }),() => ({closed:async () => undefined,told:async () => undefined}));
            } finally {
                for (const s of spies) s.mockRestore();
                if (before) Object.defineProperty(stdin,"setRawMode",before); else delete (stdin as {setRawMode?: unknown}).setRawMode;
            }
            return written.at(-1) ?? "";
        }

        expect(await runWindow(["\x1b[?1049h" + "x".repeat(40_000)])).toContain("\x1b[?1049l");
        expect(await runWindow(["\x1b[?1049h","\x1b[?1049l" + "x".repeat(40_000)])).not.toContain("\x1b[?1049l");
        expect(await runWindow(["intro\x1b[?1049","h" + "y".repeat(40_000)])).toContain("\x1b[?1049l");
    });

    it("P5B-3: talk view handles replacing an expanded wrapped entry (with <details>) by an answer entry (no <details>) without throwing", async () => {
        const calls: Array<{resolve: (v: unknown) => void}> = [];
        const app = {
            request:vi.fn((action: string) => {
                if (action === "talkRead") return new Promise(resolve => { calls.push({resolve}); });
                return Promise.resolve({});
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({store:{projects:() => [],project:() => undefined,sessions:() => [],session:() => undefined,on:() => () => undefined,options:() => ({defaultTool:"claude",missing:[]})},connection:{online:() => true,onChange:() => () => undefined}} as never);
        const talk = createTalk(app,{terminal:vi.fn(),changed() {}});
        document.body.append(talk.root);
        const s: Session = {id:"s1",project:"p",title:"codex",state:"running",source:"ccc",refs:{runtime:"codex",environment:"local",profile:"default"}} as unknown as Session;
        talk.show(s,true,false);
        talk.setVisible(true);

        await vi.waitFor(() => expect(calls).toHaveLength(1));
        calls[0].resolve({
            state:"v1",
            entries:[{kind:"wrapped",id:"line:1",at:1,raw:"<task-notification><summary>알림</summary></task-notification>",proof:"given"}],
            listens:true,busy:false,said:[],entered:[],
        });
        await vi.waitFor(() => expect(inPage(talk.root).all.some(e => e.tag === "details")).toBe(true));
        const detailsEl = inPage(talk.root).all.find(e => e.tag === "details") as unknown as StandInElement & {open: boolean};
        detailsEl.open = true;
        const summaryEl = inPage(talk.root).all.find(e => e.tag === "summary")!;
        summaryEl.focus();

        // Next poll replaces line:1 with a plain answer entry (no <details>): must NOT throw TypeError!
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        calls[1].resolve({
            state:"v2",
            entries:[{kind:"answer",id:"line:1",at:2,text:"교체된 정상 답변"}],
            listens:true,busy:false,said:[],entered:[],
        });
        await vi.waitFor(() => expect(inPage(talk.root).textContent).toContain("교체된 정상 답변"));
        expect(inPage(talk.root).all.some(e => e.tag === "details")).toBe(false);
        expect(app.failed).not.toHaveBeenCalled();
        const log = inPage(talk.root).all.find(e => e.className.split(" ").includes("talk-log"));
        expect(document.activeElement).toBe(log);
        talk.dispose();
    });

    it("P5B-4, P5B-5, P5B-6: assistant restores focus when hiding controls, ignores delivered late onLeft, prunes sending on loadOlder, and keeps scroll offset when loading older at bottom", async () => {
        let onEv: (() => void) | undefined;
        let readAnswer = {
            agreed:true,
            status:{state:"thinking" as string,session:{project:"p",session:"s1"} as {project: string; session: string} | undefined},
            working:1,
            missed:{done:0,attention:0,questions:0,answers:0},
            entries:[
                {id:"m1",kind:"user",at:100,text:"안녕",reach:"entered"},
                {id:"m2",kind:"answer",at:200,text:"안녕하세요"},
            ],
            more:true,
            work:{},
            rules:{},
        };
        const olderEntries = [
            {id:"m0a",kind:"user",at:40,text:"예전 질문 1",reach:"entered"},
            {id:"m0b",kind:"answer",at:50,text:"예전 답 1"},
            {id:"m-late",kind:"user",at:60,text:"이전에 보낸 말",reach:"entered"},
        ];
        const request = vi.fn(async (action: string, params?: {before?: string}) => {
            if (action === "assistantRead" && params?.before) return {entries:olderEntries,work:{},rules:{},more:false};
            if (action === "assistantRead") return structuredClone(readAnswer);
            if (action === "projectList") return {projects:[]};
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(request as unknown as App["request"]),told:false}),
            onEvents:(_ev: string[], cb: () => void) => { onEv = cb; return () => { onEv = undefined; }; },
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountAssistant(root,app);
        panel.setVisible(true);
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("안녕하세요"));

        const log = inPage(root).all.find(e => e.className.split(" ").includes("talk-log")) as unknown as StandInElement & {scrollTop: number; scrollHeight: number; clientHeight: number};
        const field = inPage(root).all.find(e => e.tag === "textarea")!;
        const stopBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "멈추기")!;
        const unlockBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "터미널 열기")!;
        const termBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "터미널에서 보기")!;
        const finderBtn = inPage(root).all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "대화에서 찾기")!;
        const olderBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "이전 대화 보기")!;

        // P5B-4(a): Focus stop button -> transition thinking -> setup hides stop -> focus moves to log (NOT BODY)!
        stopBtn.focus();
        readAnswer = {...readAnswer,status:{state:"setup",session:{project:"p",session:"s1"}}};
        onEv?.();
        await vi.waitFor(() => expect(stopBtn.hidden).toBe(true));
        expect(document.activeElement).toBe(log);

        // P5B-4(b): Focus unlock button -> transition setup -> idle hides unlock -> focus moves to log!
        unlockBtn.focus();
        readAnswer = {...readAnswer,status:{state:"idle",session:{project:"p",session:"s1"}}};
        onEv?.();
        await vi.waitFor(() => expect(unlockBtn.hidden).toBe(true));
        expect(document.activeElement).toBe(log);

        // P5B-4(c): Focus terminal button -> transition idle -> off hides terminal -> focus moves to log!
        termBtn.focus();
        readAnswer = {...readAnswer,status:{state:"off",session:undefined}};
        onEv?.();
        await vi.waitFor(() => expect(termBtn.hidden).toBe(true));
        expect(document.activeElement).toBe(log);

        // P5B-5: Late onLeft arrives AFTER assistantRead with already-delivered m1 AND undelivered m-late:
        leaveValue("assistant",{draft:"",own:[{id:"m1",text:"안녕",at:100},{id:"m-late",text:"이전에 보낸 말",at:60}]});
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("이전에 보낸 말"));
        const m1Card = inPage(root).all.find(e => e.textContent.includes("안녕") && !e.textContent.includes("안녕하세요") && e.tag === "article");
        expect(m1Card?.textContent).not.toContain("CCC가 닫혀 보내지 못했습니다.");
        expect(panel.dirty?.()).toBe(true);

        // P5B-6 + P5B-5 (loadOlder): At bottom (isAtEnd() === true), click 이전 대화 보기 ->
        //   1) m-late pruned from sending -> dirty() becomes false!
        //   2) scrollTop preserves offset (scrollHeight - below) instead of snapping to bottom!
        const baseCount = log.children.length;
        Object.defineProperty(log,"clientHeight",{get:() => 620,configurable:true});
        Object.defineProperty(log,"scrollHeight",{get:() => 640 + Math.max(0,log.children.length - baseCount) * 300,configurable:true});
        log.scrollTop = 0; // 640 - 0 - 620 = 20 < 40 => isAtEnd() === true!
        click(olderBtn);
        await vi.waitFor(() => expect(inPage(root).textContent).toContain("예전 질문 1"));
        expect(log.scrollHeight).toBeGreaterThan(640);
        expect(log.scrollTop).toBe(log.scrollHeight - 640);
        expect(log.scrollTop).not.toBe(log.scrollHeight);
        expect(panel.dirty?.()).toBe(false);
        expect(inPage(root).textContent).not.toContain("CCC가 닫혀 보내지 못했습니다.");

        // P5B-4(d): Focus finder button -> empty entries hides finder and log -> focus falls back to field!
        finderBtn.focus();
        readAnswer = {...readAnswer,entries:[],more:false};
        onEv?.();
        await vi.waitFor(() => expect(finderBtn.hidden).toBe(true));
        expect(document.activeElement).toBe(field);
        panel.dispose();
    });

    it("P5B-8: Reader.know() and threads ensureRead keep reading.ts dedup cache synced across hidden updates", async () => {
        let currentRead = {v:1};
        const app1 = {
            request:vi.fn(async () => ({...currentRead})),
            onEvents:() => () => undefined,
        } as unknown as App;
        const reading = createReading(app1);
        const drawn: Array<{v: number} | undefined> = [];
        const r = reading.reader<{id: string},{v: number}>({
            of:() => ({id:"p1"}),
            place:document.createElement("div"),
            read:() => app1.request("threadRead"),
            draw:v => { drawn.push(v); },
        });
        const p = reading.panel({});
        p.setVisible(true);
        await vi.waitFor(() => expect(drawn).toEqual([undefined,{v:1}]),{timeout:400});

        p.setVisible(false);
        r.know({v:2});
        expect(r.value()).toEqual({v:2});
        currentRead = {v:1};
        p.setVisible(true);
        await vi.waitFor(() => expect(drawn).toEqual([undefined,{v:1},{v:1}]),{timeout:400});

        p.setVisible(false);
        r.know({v:3});
        currentRead = {v:3};
        p.setVisible(true);
        await new Promise(done => setTimeout(done,20));
        expect(drawn).toEqual([undefined,{v:1},{v:1}]);
        p.dispose();

        // Full createProjectTalk flow: ensureRead while hidden -> show returning S1 redraws UI back to S1!
        const s1 = {main:undefined,turns:1,stopped:false,most:3,decisions:[],threads:[{id:"tA",title:"첫째 스레드",tool:"claude",at:1,state:"resting",runs:false}]};
        const s2 = {main:undefined,turns:1,stopped:false,most:3,decisions:[],threads:[{id:"tB",title:"둘째 스레드",tool:"claude",at:2,state:"resting",runs:false}]};
        let threadReadResult = s1;
        let threadReads = 0;
        let holdRead: ((v: unknown) => void) | undefined;
        let holdNextRead = false;
        let resolveSay!: (v: unknown) => void;
        const proj: Project = {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]} as unknown as Project;
        const app2 = {
            request:vi.fn(async (action: string) => {
                if (action === "threadRead") {
                    threadReads++;
                    if (holdNextRead) {
                        holdNextRead = false;
                        return new Promise(resolve => { holdRead = resolve; });
                    }
                    return structuredClone(threadReadResult);
                }
                if (action === "threadSay") return new Promise(resolve => { resolveSay = resolve; });
                if (action === "talkRead") return {state:"1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app2.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({
            store:{
                projects:() => [proj],
                project:(id?: string) => id === "p1" ? proj : undefined,
                sessions:() => [],
                session:() => undefined,
                load:async () => {},
                loadSessions:async () => {},
                on:() => () => undefined,
                options:() => ({defaultTool:"claude",missing:[]}),
            },
            terminal:{client:"c1"},
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const view = createProjectTalk(app2,() => document.createElement("div"));
        document.body.append(view.root);
        view.show(proj,false);
        view.setVisible(true);
        await vi.waitFor(() => expect(inPage(view.root).textContent).toContain("첫째 스레드"),{timeout:400});

        const mainBox = inPage(view.root).all.find(e => e.className.split(" ").includes("thread-main"))!;
        const field = inPage(mainBox).all.find(e => e.tag === "textarea") as unknown as StandInElement & {value: string};
        field.value = "질문";
        field.dispatchEvent(new Event("input",{bubbles:true}));
        click(inPage(mainBox).all.find(e => e.className.split(" ").includes("talk-send"))!);
        await vi.waitFor(() => expect(resolveSay).toBeDefined(),{timeout:400});
        const readsBeforeSay = threadReads;
        view.setVisible(false);
        threadReadResult = s2;
        resolveSay({session:"s-new",project:"p1"});
        // Wait for hidden ensureRead(of, true) to finish and call threads.know(s2):
        await vi.waitFor(() => expect(threadReads).toBeGreaterThan(readsBeforeSay),{timeout:400});
        await new Promise(done => setTimeout(done,20));

        // Now show again while server returns s1 -> first draws s2, then server s1 MUST redraw back to s1 (dedup cache was synced to s2 via know())!
        holdNextRead = true;
        view.setVisible(true);
        expect(inPage(view.root).textContent).toContain("둘째 스레드");
        await vi.waitFor(() => expect(holdRead).toBeDefined(),{timeout:400});
        holdRead!(structuredClone(s1));
        await vi.waitFor(() => expect(inPage(view.root).textContent).toContain("첫째 스레드"),{timeout:400});
        expect(inPage(view.root).textContent).not.toContain("둘째 스레드");
        view.dispose();
    });

    it("P5B-9: late confirmation of unconfirmed message notifies picked, redelivery confirms delivered instead of conflict->undelivered, and sync pickup never leaks waiting", async () => {
        let now = 1000, seq = 0;
        const host: AgentHost = {id:() => "m",now:() => now,launch:() => () => {},notify:() => {}};
        const msgs = createMessages(host,{records:[],texts:[]},() => {},() => {},{projectOf:() => undefined,sentBy:() => []});
        const m1 = msgs.post("id-1","operator","s1","답변");
        const picked1 = vi.fn();
        msgs.onPicked(m1,picked1);
        msgs.take("s1",true,() => true);
        msgs.give("expired",m => m.id === "id-1");
        expect(msgs.find("id-1")?.state).toBe("unconfirmed");
        expect(picked1).not.toHaveBeenCalled();
        msgs.received("s1",["id-1"]);
        expect(msgs.find("id-1")?.state).toBe("received");
        expect(picked1).toHaveBeenCalledTimes(1);

        const m2 = msgs.post("id-2","operator","s1","미전달");
        msgs.give("expired",m => m.id === "id-2");
        expect(msgs.find("id-2")?.state).toBe("undeliverable");
        const picked2 = vi.fn();
        msgs.onPicked(msgs.find("id-2")!,picked2);
        expect(picked2).not.toHaveBeenCalled();

        // Evicting an unconfirmed record at maximumRecords (500) must also drop its picked callback (no leak if same id is later re-posted):
        const mEvict = msgs.post("id-evict","operator","s1","방출대상");
        const pickedEvict = vi.fn();
        msgs.onPicked(mEvict,pickedEvict);
        msgs.take("s1",true,() => true);
        msgs.give("expired",m => m.id === "id-evict");
        expect(msgs.find("id-evict")?.state).toBe("unconfirmed");
        for (let i = 0; i < 505; i++) {
            const id = "fill-" + i;
            msgs.post(id,"operator","s1","채움");
            msgs.give("expired",m => m.id === id);
        }
        expect(msgs.find("id-evict")).toBeUndefined();
        msgs.post("id-evict","operator","s1","방출대상");
        msgs.take("s1",false,() => true);
        expect(pickedEvict).not.toHaveBeenCalled();

        // Full agentNotices + createInbox:
        const stored: ServerNotice[] = [];
        const inbox = createInbox({
            store:{read:() => structuredClone(stored),update:change => change(stored)},
            now:() => now,
            id:() => "n-" + (++seq),
            changed:() => {},
            marked:() => {},
            later:(_ms,task) => { setTimeout(task,10); },
            refuse:(code,msg) => Object.assign(new Error(msg),{code}),
            report:() => {},
        });
        let savedCoord: SavedCoordinator | undefined;
        let savedTexts: {id: string; text: string}[] = [];
        const c1 = coordinator(() => () => {},20_000,{
            saved:savedCoord,
            save:v => { savedCoord = JSON.parse(JSON.stringify(v)) as SavedCoordinator; },
            resume:() => () => {},
            texts:{read:() => savedTexts,keep:t => { savedTexts = t; }},
        });
        c1.behind(12345);
        const a1 = c1.open("claude");
        const notices = agentNotices(inbox,() => [{project:"p",registry:c1.registry}],async () => true);
        inbox.start();
        notices.poll();
        c1.registry.attention(a1.id,"input","어떻게 할까요?");
        notices.poll();
        const row1 = inbox.list()[0];
        inbox.answer({id:row1.id,revision:row1.revision,request:"req-1",text:"진행해"});
        await vi.waitFor(() => expect(c1.registry.inbox(a1.id,true).messages).toHaveLength(1),{timeout:400});
        const msgId1 = c1.registry.messages().find(m => m.to === a1.id)!.id;
        c1.close(a1.id);
        notices.poll();
        await vi.waitFor(() => expect(inbox.list()[0].state).toBe("unconfirmed"),{timeout:400});

        // Late confirmation via report("processed") AFTER session ended & notice became unconfirmed:
        c1.registry.report(a1.id,msgId1,"processed");
        expect(c1.registry.delivery(row1.source.id)).toBe("processed");
        inbox.redeliver(row1.id);
        await vi.waitFor(() => expect(inbox.list()[0].state).toBe("delivered"),{timeout:400});
        expect(c1.registry.inbox(a1.id,true).messages).toHaveLength(0);

        // Restart with notice in "unconfirmed" while coordinator already has "received" -> sync pickup settles cleanly with no leaked waiting entry!
        const a2 = c1.open("claude");
        c1.registry.attention(a2.id,"input","둘째 질문?");
        notices.poll();
        const row2 = inbox.list().find(n => n.state === "open")!;
        inbox.answer({id:row2.id,revision:row2.revision,request:"req-2",text:"확인"});
        await vi.waitFor(() => expect(c1.registry.inbox(a2.id,true).messages).toHaveLength(1),{timeout:400});
        const msgId2 = c1.registry.messages().find(m => m.to === a2.id)!.id;
        c1.close(a2.id);
        notices.poll();
        await vi.waitFor(() => expect(inbox.list().find(n => n.id === row2.id)?.state).toBe("unconfirmed"),{timeout:400});
        c1.registry.received(a2.id,[msgId2]);
        notices.stop();
        c1.detach();

        const c2 = coordinator(() => () => {},20_000,{
            saved:savedCoord,
            save:v => { savedCoord = JSON.parse(JSON.stringify(v)) as SavedCoordinator; },
            resume:() => () => {},
            texts:{read:() => savedTexts,keep:t => { savedTexts = t; }},
        });
        c2.behind(12345);
        const inbox2 = createInbox({
            store:{read:() => structuredClone(stored),update:change => change(stored)},
            now:() => now,
            id:() => "n-" + (++seq),
            changed:() => {},
            marked:() => {},
            later:(_ms,task) => { setTimeout(task,10); },
            refuse:(code,msg) => Object.assign(new Error(msg),{code}),
            report:() => {},
        });
        const notices2 = agentNotices(inbox2,() => [{project:"p",registry:c2.registry}],async () => false);
        inbox2.start();
        notices2.poll();
        inbox2.redeliver(row2.id);
        await vi.waitFor(() => expect(inbox2.list().find(n => n.id === row2.id)?.state).toBe("delivered"),{timeout:400});
        notices2.poll();
        expect(inbox2.list().find(n => n.id === row2.id)?.state).toBe("delivered");
        notices2.stop();
        c2.shutdown();

        // Direct sync-pickup test on agentNotices: when registry.respond invokes picked() synchronously, settled guard skips waiting.set so subsequent poll() never invokes fail()!
        const syncStored: ServerNotice[] = [];
        const syncInbox = createInbox({
            store:{read:() => structuredClone(syncStored),update:change => change(syncStored)},
            now:() => now,
            id:() => "sn-" + (++seq),
            changed:() => {},
            marked:() => {},
            later:(_ms,task) => { setTimeout(task,10); },
            refuse:(code,msg) => Object.assign(new Error(msg),{code}),
            report:() => {},
        });
        let phase = "open";
        let deliveryState: string | undefined;
        const deliverySpy = vi.fn(() => deliveryState);
        const fakeRegistry = {
            notifications:() => [],
            restore:() => {},
            watch:() => () => {},
            list:() => [{id:"s-sync",phase}],
            delivery:deliverySpy,
            respond:(_id: string, _text: string, picked?: () => void) => { deliveryState = "received"; picked?.(); },
        };
        const syncNotices = agentNotices(syncInbox,() => [{project:"p",registry:fakeRegistry as never}],async () => false);
        syncInbox.start();
        syncInbox.raise({key:"agent:q-sync",kind:"question",project:"p",session:"s-sync",title:"질문",text:"내용",reply:true,source:{feature:"agent",id:"q-sync"}});
        const sRow = syncInbox.list()[0];
        syncInbox.answer({id:sRow.id,revision:sRow.revision,request:"req-sync",text:"즉시 확인"});
        await vi.waitFor(() => expect(syncInbox.list()[0].state).toBe("delivered"),{timeout:400});
        // Poll while open and after session ends: if waiting had leaked, passOn() would query registry.delivery() on every poll()!
        deliverySpy.mockClear();
        syncNotices.poll();
        expect(deliverySpy).not.toHaveBeenCalled();
        phase = "completed";
        deliveryState = "unconfirmed";
        syncNotices.poll();
        expect(deliverySpy).not.toHaveBeenCalled();
        expect(syncInbox.list()[0].state).toBe("delivered");
        syncNotices.stop();
    });

    it("P5B-10: queued task step toggles use returned revision when refresh fails or panel is hidden, while newerOf respects higher server revision", async () => {
        const baseTask = {
            id:"t1",project:"p",title:"작업",state:"todo",revision:1,at:1,changed:1,
            shown:{state:"todo"},
            steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}],
            log:[],pieces:[],
        };
        let failReads = false;
        let readRev = 0;
        let serverTask = structuredClone(baseTask);
        const changeCalls: Array<{params: Record<string,unknown>; resolve: (v: unknown) => void}> = [];
        const request = vi.fn((action: string, params?: Record<string,unknown>) => {
            if (action === "taskRead") {
                if (failReads) return Promise.reject(new RequestError("offline","offline",undefined,{kind:"outside"}));
                readRev = serverTask.revision;
                return Promise.resolve({task:structuredClone(serverTask)});
            }
            if (action === "taskList") return Promise.resolve({tasks:[structuredClone(serverTask)]});
            if (action === "projectList") return Promise.resolve({projects:[{id:"p",name:"가게"}]});
            if (action === "inboxList") return Promise.resolve({notices:[]});
            if (action === "taskChange") return new Promise(resolve => { changeCalls.push({params:structuredClone(params ?? {}),resolve}); });
            return Promise.resolve({});
        });
        const app = {
            request,
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(request as unknown as App["request"]),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const item = mountItem(root,app,vi.fn());
        item.show("t1");
        item.setVisible(true);
        const stepBox = (k: string) => inPage(root).all.find(e => e.dataset.key === k) as unknown as (StandInElement & {checked: boolean}) | undefined;
        await vi.waitFor(() => expect(stepBox("step-s1")).toBeDefined(),{timeout:400});

        // Case 1: Panel hidden during step 1 -> found.refresh() returns false -> step 2 STILL sends revision 2 from taskChange response!
        const s1Box = stepBox("step-s1")!;
        const s2Box = stepBox("step-s2")!;
        s1Box.checked = true;
        s1Box.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(changeCalls).toHaveLength(1),{timeout:400});
        expect(changeCalls[0].params.revision).toBe(1);

        s2Box.checked = true;
        s2Box.dispatchEvent(new Event("change",{bubbles:true}));
        item.setVisible(false);
        const rev2 = {...structuredClone(baseTask),revision:2,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false}]};
        serverTask = rev2;
        changeCalls[0].resolve({task:rev2});

        await vi.waitFor(() => expect(changeCalls).toHaveLength(2),{timeout:400});
        expect(changeCalls[1].params.revision).toBe(2);
        expect(changeCalls[1].params.steps).toEqual([{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:true}]);
        const rev3 = {...structuredClone(baseTask),revision:3,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:true}]};
        serverTask = rev3;
        changeCalls[1].resolve({task:rev3});
        await vi.waitFor(() => expect(s2Box.getAttribute("aria-busy")).toBeNull(),{timeout:400});

        // Case 2: Visible panel where intermediate taskRead refresh fails -> next queued toggle still advances revision!
        item.setVisible(true);
        await vi.waitFor(() => expect(readRev).toBe(3),{timeout:400});
        await vi.waitFor(() => expect(stepBox("step-s2")?.checked).toBe(true),{timeout:400});
        failReads = true;
        const s1b = stepBox("step-s1")!;
        const s2b = stepBox("step-s2")!;
        s1b.checked = false;
        s1b.dispatchEvent(new Event("change",{bubbles:true}));
        await vi.waitFor(() => expect(changeCalls).toHaveLength(3),{timeout:400});
        expect(changeCalls[2].params.revision).toBe(3);
        s2b.checked = false;
        s2b.dispatchEvent(new Event("change",{bubbles:true}));
        const rev4 = {...structuredClone(baseTask),revision:4,steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:true}]};
        changeCalls[2].resolve({task:rev4});
        await vi.waitFor(() => expect(changeCalls).toHaveLength(4),{timeout:400});
        expect(changeCalls[3].params.revision).toBe(4);
        changeCalls[3].resolve({task:{...rev4,revision:5,steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]}});
        expect(app.failed).not.toHaveBeenCalled();
        item.dispose();
    });

    it("P5B-11: inbox panel syncs late onLeft drafts in place without losing textarea focus or desyncing drafts, and defers mid-IME composition", async () => {
        const notice: Notice = {
            id:"q1",revision:1,kind:"question",state:"open",title:"질문",text:"내용",at:1,project:"p",
            feature:"agent",attention:true,answerable:true,reply:true,read:false,
        };
        const sentTexts: string[] = [];
        const app = {
            request:vi.fn(async (action: string, params?: {text?: string}) => {
                if (action === "inboxList") return {notices:[notice]};
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "settingsRead") return {};
                if (action === "inboxAnswer") { sentTexts.push(params?.text ?? ""); return {}; }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const panel = mountNotices(root,app);
        panel.setVisible(true);
        await vi.waitFor(() => expect(inPage(root).all.some(e => e.tag === "textarea")).toBe(true));

        const beforeArea = inPage(root).all.find(e => e.tag === "textarea") as unknown as StandInElement & {value: string};
        beforeArea.focus();
        beforeArea.value = "입력중";
        beforeArea.dispatchEvent(new Event("input",{bubbles:true}));

        // Late draft arrives while textarea is focused (not composing) -> updates value IN PLACE with zero DOM teardown or focus loss, and zero desync on next keystroke!
        leaveValue("inbox q1","다른 창 초안");
        await vi.waitFor(() => expect(beforeArea.value).toContain("다른 창 초안"));
        expect(inPage(root).all.find(e => e.tag === "textarea")).toBe(beforeArea);
        expect(document.activeElement).toBe(beforeArea);
        expect(beforeArea.value).toContain("입력중");

        // Next keystroke keeps merged draft intact (never overwrites "다른 창 초안")!
        beforeArea.value += "!";
        beforeArea.dispatchEvent(new Event("input",{bubbles:true}));
        expect(beforeArea.value).toContain("다른 창 초안");
        expect(beforeArea.value).toContain("입력중!");

        // During IME composition (normal append), late draft waits until compositionend and merges WITHOUT duplicating committed text:
        const listEl = inPage(root).all.find(e => e.className.split(" ").includes("inbox-list"))!;
        const dispatchComp = (type: "compositionstart" | "compositionend") => {
            const ev = new Event(type,{bubbles:true});
            Object.defineProperty(ev,"target",{value:beforeArea});
            listEl.dispatchEvent(ev);
        };
        dispatchComp("compositionstart");
        beforeArea.value = "다른 창 초안\n\n입력중!하";
        beforeArea.dispatchEvent(new Event("input",{bubbles:true}));
        leaveValue("inbox q1","중간 도착");
        expect(beforeArea.value).toBe("다른 창 초안\n\n입력중!하");
        dispatchComp("compositionend");
        expect(beforeArea.value).toBe("중간 도착\n\n다른 창 초안\n\n입력중!하");

        // During IME composition (replacing entire text), compositionend merges ONLY newly arrived draft without resurrecting replaced text:
        dispatchComp("compositionstart");
        beforeArea.value = "조합";
        beforeArea.dispatchEvent(new Event("input",{bubbles:true}));
        leaveValue("inbox q1","조합중 도착");
        expect(beforeArea.value).toBe("조합");
        dispatchComp("compositionend");
        expect(beforeArea.value).toBe("조합중 도착\n\n조합");

        click(inPage(root).all.find(e => e.tag === "button" && e.textContent === "답변 보내기")!);
        await vi.waitFor(() => expect(sentTexts).toHaveLength(1));
        expect(sentTexts[0]).toBe(beforeArea.value.trim());
        panel.dispose();
    });

    it("P5B-12: task item collapses empty asks wrapper in CSS and restores focus to heading when last ask disappears", async () => {
        const css = readFileSync(join(process.cwd(),"web/tasks/item.css"),"utf8");
        expect(css).toContain(".item-body>:has(>.inbox-brief>:first-child:is([hidden],:empty)+.inbox-list:empty){display:none}");

        let notices: Notice[] = [{
            id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"확인해 주세요",at:1,project:"p",session:"s1",
            feature:"agent",attention:true,answerable:true,reply:true,read:false,
        }];
        const task = {
            id:"t1",project:"p",title:"작업 제목",state:"todo",revision:1,at:1,changed:1,session:"s1",
            shown:{state:"attention",why:"question"},steps:[],log:[],pieces:[],
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "taskRead") return {task};
                if (action === "taskList") return {tasks:[task]};
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "boardOf") return {};
                if (action === "sessionList") return {sessions:[{id:"s1",project:"p",title:"s1",state:"running",source:"ccc",refs:{runtime:"claude"}}]};
                if (action === "liveList") return {screens:[]};
                if (action === "inboxList") return {notices:[...notices]};
                if (action === "inboxDismiss") { notices = []; return {}; }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
        } as unknown as App;
        setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);

        const root = document.createElement("div");
        document.body.append(root);
        const item = mountItem(root,app,vi.fn());
        item.show("t1");
        item.setVisible(true);
        await vi.waitFor(() => expect(inPage(root).all.some(e => e.tag === "button" && e.textContent === "답변하지 않고 닫기")).toBe(true));

        const inboxList = inPage(root).all.find(e => e.className.split(" ").includes("inbox-list")) as unknown as StandInElement & {checkVisibility: () => boolean};
        inboxList.checkVisibility = () => inboxList.children.length > 0;
        const dismissBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "답변하지 않고 닫기")!;
        dismissBtn.focus();
        click(dismissBtn);
        await vi.waitFor(() => expect(inboxList.children.length).toBe(0));
        const heading = inPage(root).all.find(e => e.tag === "h2")!;
        expect(document.activeElement).toBe(heading);
        item.dispose();
    });
});
