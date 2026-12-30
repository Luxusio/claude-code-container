import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Project, Session } from "../../web/app/store.js";
import { leaveValue, take } from "../../web/app/written.js";
import { createTalk } from "../../web/talk/view.js";
import { madeBy, type ShownThread } from "../../web/threads/model.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

type FieldEl = StandInElement & {value: string; scrollIntoView: () => void; checkVisibility: () => boolean};
const asField = (el: StandInElement) => el as unknown as FieldEl;
const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",800);
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver",class {
        constructor(cb: (entries: {isIntersecting: boolean}[]) => void) { setTimeout(() => cb([{isIntersecting:true}]),0); }
        observe() {}
        disconnect() {}
    });
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    const enhance = (nodeEl: StandInElement): StandInElement => {
        Object.defineProperty(nodeEl,"classList",{get() {
            const names = () => (nodeEl.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { nodeEl.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { nodeEl.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    nodeEl.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        asField(nodeEl).value = "";
        asField(nodeEl).scrollIntoView = vi.fn();
        asField(nodeEl).checkVisibility = () => {
            let cur: StandInElement | undefined = nodeEl;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        let open = false;
        nodeEl.showPopover = () => { open = true; };
        nodeEl.hidePopover = () => { open = false; };
        let dialogOpen = false;
        Object.defineProperty(nodeEl,"open",{get:() => dialogOpen,set(v: boolean) { dialogOpen = v; },configurable:true});
        (nodeEl as unknown as {showModal: () => void}).showModal = () => { dialogOpen = true; };
        (nodeEl as unknown as {close: () => void}).close = () => { dialogOpen = false; nodeEl.dispatchEvent(new Event("close")); };
        nodeEl.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = nodeEl; };
        const origMatches = nodeEl.matches.bind(nodeEl);
        nodeEl.matches = (sel?: string) => sel === ":popover-open" ? open : origMatches(sel);
        const origDispatch = nodeEl.dispatchEvent.bind(nodeEl);
        nodeEl.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (nodeEl as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(nodeEl,ev);
            return res;
        };
        (nodeEl as unknown as {click: () => void}).click = () => {
            nodeEl.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
            const pop = (nodeEl as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (pop) {
                if (!inPage(document.body).contains(pop)) nodeEl.after(pop);
                pop.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open",oldState:"closed"}));
                pop.showPopover();
            }
        };
        return nodeEl;
    };
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => enhance(baseCreate(tag) as unknown as StandInElement) as unknown as HTMLElement) as typeof document.createElement);
    return {mem};
}

function makeApp(request: (action: string, params?: Record<string,unknown>, signal?: AbortSignal) => Promise<unknown>) {
    const failed = vi.fn();
    const say = vi.fn();
    const listeners = new Set<(events: {sequence: number; at: number; type: string; project?: string}[], gap: boolean) => void>();
    const app = {
        request:vi.fn(request),
        say,
        failed,
        confirm:vi.fn(async () => true),
        select:vi.fn(),
        open:vi.fn(),
        sessionName:() => undefined,
        onEvents:(_types: string[], handle: (events: {sequence: number; at: number; type: string; project?: string}[], gap: boolean) => void) => {
            listeners.add(handle);
            return () => { listeners.delete(handle); };
        },
        change:vi.fn(async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run((a,p,s) => app.request(a,p,s)),told:false})),
    };
    return {app:app as unknown as App,failed,say,listeners};
}

const settle = () => new Promise(r => setTimeout(r,20));

beforeEach(() => { setupDom(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Step 4 Pass 6 Wave P6-B regressions", () => {
    it("P6B-talk-2: .talk-row aligns items flex-start and .talk-row .talk-picture shrinks to fit image width without 320px flex-basis", () => {
        const css = readFileSync(join(process.cwd(),"web/talk/view.css"),"utf8");
        expect(css).toMatch(/\.talk-row\{[^}]*align-items:flex-start/);
        expect(css).toMatch(/\.talk-row \.talk-picture\{flex:0 1 auto;min-width:0\}/);
        expect(css).not.toContain(".talk-row .talk-picture{flex:0 1 320px}");
    });

    it("P6B-talk-4: retains persisted marks across talkMark failures with explicit retry, reload flush, multi-chunk trim, and drops mayBeDone marks", async () => {
        const session = {id:"s1",project:"p",source:"ccc",title:"대화",state:"running",refs:{runtime:"claude",environment:"local",profile:"default"}} as unknown as Session;
        setPage({
            store:{on:() => () => undefined,projects:() => [],project:() => undefined,sessions:() => [session],session:() => session,listed:() => "read",visits:() => 0,options:() => ({defaultTool:"claude",missing:[]}),load:async () => undefined,loadSessions:async () => undefined,loadOptions:async () => ({defaultTool:"claude",missing:[]})},
            connection:{online:() => true,onChange:() => () => undefined,file:vi.fn()},
            open:vi.fn(),newSession:vi.fn(),failed:vi.fn(),
        } as never);

        // Case 1 & 2: Offline failure on flushMark persists mark via written.ts, does NOT loop on redraws, retries via again(), AND flushes once on reload!
        let markFail: "offline" | "unconfirmed" | "none" = "offline";
        const markCalls: Array<{file: string; pins: unknown[]}> = [];
        let readCount = 0;
        const {app,failed} = makeApp(async (action,params) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount === 1) return {state:"st1",entries:[],listens:true,busy:false,said:[],entered:["m1"]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                markCalls.push({file:String(params?.file),pins:params?.pins as unknown[]});
                if (markFail === "offline") throw new RequestError("offline","offline",undefined,{kind:"outside"});
                if (markFail === "unconfirmed") throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"});
                return {};
            }
            return {};
        });
        // Seed written.ts with an own message carrying a mark (simulating reload after delivery before talkMark):
        take("talk s1");
        const seedRoom = {draft:"",files:[],own:[{id:"m1",text:"의견",at:1,sent:false,session:"s1",mark:{file:"f1",pins:[{x:10,y:20,text:"여기"}]}}]};
        leaveValue("talk s1",seedRoom,{});

        const view1 = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        document.body.append(view1.root as unknown as Node);
        view1.setVisible(true);
        view1.show(session,true);
        await vi.waitFor(() => expect(markCalls).toHaveLength(1));
        await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
        const failOpts = failed.mock.calls[0][1] as {about?: string; again?: () => void};
        expect(failOpts.about).toBe("그림에 의견 표시:");
        expect(typeof failOpts.again).toBe("function");
        // Redrawing/showing again must NOT loop-retry automatically while entry.failed is true:
        view1.show(session,true);
        await settle();
        expect(markCalls).toHaveLength(1);

        // Reload persistence: dispose view1 (hands persisted marks back to written.ts) and mount view2 -> auto-retries ONCE on load!
        view1.dispose();
        markFail = "none";
        readCount = 0;
        const view2 = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        document.body.append(view2.root as unknown as Node);
        view2.setVisible(true);
        view2.show(session,true);
        await vi.waitFor(() => expect(markCalls).toHaveLength(2));
        await settle();
        view2.dispose();
        expect(take("talk s1")).toEqual([]);

        // Case 3: Multi-chunk partial failure (25 pins: chunk 1 of 20 succeeds, chunk 2 of 5 fails offline) -> retry sends ONLY the remaining 5 pins!
        markCalls.length = 0;
        failed.mockClear();
        const pins25 = Array.from({length:25},(_,i) => ({x:i,y:i,text:"p" + i}));
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:[{of:{project:"p",session:"s1"},file:"f25",pins:pins25}]},{});
        let failSecondChunk = true;
        readCount = 0;
        (app.request as ReturnType<typeof vi.fn>).mockImplementation(async (action: string, params?: Record<string,unknown>) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount === 1) return {state:"st1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                const ps = params?.pins as unknown[];
                markCalls.push({file:String(params?.file),pins:ps});
                if (ps.length === 5 && failSecondChunk) { failSecondChunk = false; throw new RequestError("offline","offline",undefined,{kind:"outside"}); }
                return {};
            }
            return {};
        });
        const view3 = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        document.body.append(view3.root as unknown as Node);
        view3.setVisible(true);
        view3.show(session,true);
        await vi.waitFor(() => expect(markCalls).toHaveLength(2));
        await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
        expect(markCalls[0].pins).toHaveLength(20);
        expect(markCalls[1].pins).toHaveLength(5);
        // Trigger explicit again() -> sends ONLY the remaining 5 pins, never duplicates the first 20!
        (failed.mock.calls[0][1] as {again(): void}).again();
        await vi.waitFor(() => expect(markCalls).toHaveLength(3));
        expect(markCalls[2].pins).toHaveLength(5);
        // Second click on again() is a no-op:
        (failed.mock.calls[0][1] as {again(): void}).again();
        await settle();
        expect(markCalls).toHaveLength(3);
        view3.dispose();
        expect(take("talk s1")).toEqual([]);

        // Case 4: mayBeDone (unconfirmed) failure drops mark from written.ts and passes again: undefined!
        markCalls.length = 0;
        failed.mockClear();
        markFail = "unconfirmed";
        readCount = 0;
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:[{of:{project:"p",session:"s1"},file:"f-unsure",pins:[{x:1,y:2,text:"u"}]}]},{});
        (app.request as ReturnType<typeof vi.fn>).mockImplementation(async (action: string, params?: Record<string,unknown>) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount === 1) return {state:"st1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                markCalls.push({file:String(params?.file),pins:params?.pins as unknown[]});
                throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"});
            }
            return {};
        });
        const view4 = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        document.body.append(view4.root as unknown as Node);
        view4.setVisible(true);
        view4.show(session,true);
        await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
        expect((failed.mock.calls[0][1] as {again?: unknown}).again).toBeUndefined();
        view4.dispose();
        expect(take("talk s1")).toEqual([]);

        // Case 5 (Cold-Eyes P6-B): Two concurrent createTalk instances on the same room must share `marking` and never send duplicate talkMark!
        markCalls.length = 0;
        failed.mockClear();
        let releaseMark!: () => void;
        const holdMark = new Promise<void>(r => { releaseMark = r; });
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:[{of:{project:"p",session:"s1"},file:"f-shared",pins:[{x:5,y:6,text:"공유"}]}]},{});
        readCount = 0;
        (app.request as ReturnType<typeof vi.fn>).mockImplementation(async (action: string, params?: Record<string,unknown>) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount <= 2) return {state:"st1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                markCalls.push({file:String(params?.file),pins:params?.pins as unknown[]});
                await holdMark;
                return {};
            }
            return {};
        });
        const viewA = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        const viewB = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        try {
            document.body.append(viewA.root as unknown as Node,viewB.root as unknown as Node);
            viewA.setVisible(true);
            viewA.show(session,true);
            await vi.waitFor(() => expect(markCalls).toHaveLength(1));
            // Second view opens the same session while talkMark is still in flight -> must NOT fire a duplicate talkMark!
            viewB.setVisible(true);
            viewB.show(session,true);
            await settle();
            expect(markCalls).toHaveLength(1);
            releaseMark();
            await settle();
            expect(markCalls).toHaveLength(1);
        } finally {
            viewA.dispose();
            viewB.dispose();
        }
        expect(take("talk s1")).toEqual([]);

        // Case 6 (Cold-Eyes P6-B): Disposing the last view while talkMark is in-flight still persists the drop to written.ts when talkMark resolves!
        markCalls.length = 0;
        let releaseAfterDispose!: () => void;
        const holdAfterDispose = new Promise<void>(r => { releaseAfterDispose = r; });
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:[{of:{project:"p",session:"s1"},file:"f-dispose",pins:[{x:3,y:4,text:"닫힘"}]}]},{});
        readCount = 0;
        (app.request as ReturnType<typeof vi.fn>).mockImplementation(async (action: string, params?: Record<string,unknown>) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount === 1) return {state:"st1",entries:[],listens:true,busy:false,said:[],entered:[]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                markCalls.push({file:String(params?.file),pins:params?.pins as unknown[]});
                await holdAfterDispose;
                return {};
            }
            return {};
        });
        const viewD1 = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        document.body.append(viewD1.root as unknown as Node);
        viewD1.setVisible(true);
        viewD1.show(session,true);
        await vi.waitFor(() => expect(markCalls).toHaveLength(1));
        // Dispose the only view BEFORE talkMark finishes:
        viewD1.dispose();
        releaseAfterDispose();
        await settle();
        // Persisted row in written.ts must now be cleared, so mounting a fresh view does NOT re-send talkMark!
        expect(take("talk s1")).toEqual([]);

        // Case 7 (Cold-Eyes P6-B): Room join() during move(s1 -> conv1) preserves live in-flight PendingMark over deserialized copy so dropMark removes it and never duplicates!
        markCalls.length = 0;
        let releaseJoin!: () => void;
        const holdJoin = new Promise<void>(r => { releaseJoin = r; });
        const joinMark = {of:{project:"p",session:"s1"},file:"f-join",pins:[{x:7,y:8,text:"병합"}]};
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:[joinMark]},{});
        leaveValue("talk conv1",{draft:"",files:[],own:[],marks:[structuredClone(joinMark)]},{});
        readCount = 0;
        (app.request as ReturnType<typeof vi.fn>).mockImplementation(async (action: string, params?: Record<string,unknown>) => {
            if (action === "talkRead") {
                readCount++;
                if (readCount <= 3) return {state:"st" + readCount,entries:[],listens:true,busy:false,said:[],entered:[]};
                return new Promise(() => undefined);
            }
            if (action === "talkMark") {
                markCalls.push({file:String(params?.file),pins:params?.pins as unknown[]});
                await holdJoin;
                return {};
            }
            return {};
        });
        const viewJoin = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        try {
            document.body.append(viewJoin.root as unknown as Node);
            viewJoin.setVisible(true);
            viewJoin.show(session,true);
            await vi.waitFor(() => expect(markCalls).toHaveLength(1));
            // Trigger conversations.shows("s1", "conv1") -> rooms.move("s1", "conv1") -> join(s1Room, conv1Room) while talkMark is still in flight!
            const opening = {key:"conv1",project:"p",placeholder:"",empty:"",say:async () => "s1"};
            viewJoin.show(session,true,false,opening);
            await settle();
            expect(markCalls).toHaveLength(1);
            releaseJoin();
            await settle();
            // Trigger another draw -> if join() had kept the deserialized copy, dropMark would have missed it and this would send a duplicate!
            viewJoin.show(session,true,false,opening);
            await settle();
            expect(markCalls).toHaveLength(1);
        } finally {
            viewJoin.dispose();
        }
        expect(take("talk conv1")).toEqual([]);
        expect(take("talk s1")).toEqual([]);

        // Corrupted non-array marks in persisted room must not throw on load:
        leaveValue("talk s1",{draft:"",files:[],own:[],marks:"bad"},{});
        const viewCorrupt = createTalk(app,{terminal:() => undefined,changed:() => undefined,session:() => session});
        try {
            document.body.append(viewCorrupt.root as unknown as Node);
            viewCorrupt.setVisible(true);
            expect(() => viewCorrupt.show(session,true)).not.toThrow();
        } finally {
            viewCorrupt.dispose();
        }
    });

    it("P6B-threads-1, 3, 4, 5: threadSay refreshes on thread conversation-gone/unknown, prep cards isolate AI tools, Codex elsewhere omits copy sentence without checkout, and untitled thread_message card uses tool fallback", async () => {
        // P6B-threads-5 unit check on madeBy:
        const untitled = {id:"t-untitled",title:"",tool:"codex",at:1,state:"resting",runs:false} as ShownThread;
        expect(madeBy([{id:"st1",at:1,kind:"step",tool:"mcp__ccc_agent__thread_message",about:"t-untitled",state:"done"}], [untitled]))
            .toEqual([{thread:untitled,title:"Codex 대화",how:"sent"}]);

        const proj: Project = {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",name:"p",state:"ready"}]} as unknown as Project;
        const proj2: Project = {id:"p2",name:"새가게",checkouts:[{id:"c2",path:"/p2",name:"p2",state:"ready"}]} as unknown as Project;
        const mainSession = {id:"s-main",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as unknown as Session;
        let currentRead: Record<string,unknown> = {
            turns:0,stopped:false,most:3,decisions:[],
            main:{session:"s-main",tool:"claude",runs:true},
            threads:[
                {id:"t-gone",title:"사라질 스레드",tool:"claude",at:10,state:"resting",runs:false,talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c1"}},
                {id:"t-unk",title:"빈 스레드",tool:"claude",at:9,state:"resting",runs:false,talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c1"}},
                {id:"t-codex-noc",title:"체크아웃 없음",tool:"codex",at:8,state:"resting",runs:false,open:true,talk:{runtime:"codex",environment:"local",profile:"default"}},
                {id:"t-codex-c",title:"체크아웃 있음",tool:"codex",at:7,state:"resting",runs:false,open:true,talk:{runtime:"codex",environment:"local",profile:"default",checkout:"c1"}},
                untitled,
            ],
        };
        let sayErrorCode: "conversation-gone" | "conversation-unknown" | "environment-not-ready" | undefined;
        let threadReadCount = 0;
        const sayCalls: Record<string,unknown>[] = [];
        setPage({
            store:{on:() => () => undefined,projects:() => [proj,proj2],project:(id?: string) => id === "p2" ? proj2 : proj,sessions:() => [mainSession],session:(_p: string, id: string) => id === "s-main" ? mainSession : undefined,listed:() => "read",visits:() => 0,options:() => ({defaultTool:"claude",missing:[]}),load:async () => undefined,loadSessions:async () => undefined,loadOptions:async () => ({defaultTool:"claude",missing:[]})},
            connection:{online:() => true,onChange:() => () => undefined,file:vi.fn()},
            open:vi.fn(),newSession:vi.fn(),failed:vi.fn(),
        } as never);
        let talkReadDone = false;
        const {app} = makeApp(async (action,params) => {
            if (action === "threadRead") { threadReadCount++; return structuredClone(currentRead); }
            if (action === "threadTalk") return {entries:[],more:false,readable:true};
            if (action === "talkRead") {
                if (!talkReadDone) {
                    talkReadDone = true;
                    return {state:"m1",entries:[{id:"st-m",at:1,kind:"step",tool:"mcp__ccc_agent__thread_message",about:"t-untitled",state:"done"}],listens:true,busy:false,said:[],entered:[]};
                }
                return new Promise(() => undefined);
            }
            if (action === "environmentList") return {effective:{environment:"docker",profile:"default"}};
            if (action === "environmentReady") return {ready:false,reason:"unavailable",code:"engine-unavailable"};
            if (action === "threadSay") {
                sayCalls.push(params ?? {});
                if (sayErrorCode === "conversation-gone") {
                    currentRead = {...currentRead,threads:(currentRead.threads as ShownThread[]).map(t => t.id === "t-gone" ? {...t,gone:true} : t)};
                    throw new RequestError("conversation-gone","파일 없음",undefined,{kind:"state"});
                }
                if (sayErrorCode === "conversation-unknown") {
                    currentRead = {...currentRead,threads:(currentRead.threads as ShownThread[]).map(t => t.id === "t-unk" ? {...t,empty:true} : t)};
                    throw new RequestError("conversation-unknown","대화 없음",undefined,{kind:"state"});
                }
                if (sayErrorCode === "environment-not-ready" && !params?.here) {
                    throw new RequestError("environment-not-ready","준비 안 됨",undefined,{kind:"state"});
                }
                return {session:"s-new",project:"p"};
            }
            return {};
        });
        const view = createProjectTalk(app,() => document.createElement("div"));
        document.body.append(view.root as unknown as Node);
        view.setVisible(true);
        view.show(proj,true);
        const root = inPage(view.root);
        await vi.waitFor(() => expect(threadReadCount).toBeGreaterThanOrEqual(1));

        // P6B-threads-5 DOM check: delegated thread_message card for untitled codex thread renders "Codex 대화"!
        await vi.waitFor(() => {
            const card = root.all.find(e => e.className.includes("thread-card") && e.dataset.thread === "t-untitled");
            expect(card?.all.find(e => e.tag === "b")?.textContent).toBe("Codex 대화");
        });

        // P6B-threads-4: Codex elsewhere without checkout omits copy sentence; with checkout includes it!
        const openRow = (id: string) => {
            const btn = root.all.find(e => e.className.includes("thread-main-button") && e.dataset.thread === id)!;
            click(btn);
        };
        openRow("t-codex-noc");
        await settle();
        const openPane = root.all.find(e => e.className.includes("thread-open"))!;
        expect(openPane.textContent).toContain("Codex가 이 대화를 아직 열어 두고 있습니다");
        expect(openPane.textContent).not.toContain("사본으로는 바로 이어갈 수 있습니다");
        expect(openPane.all.find(e => e.tag === "button" && e.textContent === "사본으로 이어가기")).toBeUndefined();

        openRow("t-codex-c");
        await settle();
        expect(openPane.textContent).toContain("사본으로는 바로 이어갈 수 있습니다");
        expect(openPane.all.find(e => e.tag === "button" && e.textContent === "사본으로 이어가기")).toBeDefined();

        // P6B-threads-1: threadSay failing with conversation-gone refreshes threadRead and updates thread banner!
        sayErrorCode = "conversation-gone";
        openRow("t-gone");
        await settle();
        const readsBeforeGone = threadReadCount;
        const besideArea = asField(openPane.all.find(e => e.tag === "textarea")!);
        besideArea.value = "이어가 줘";
        besideArea.dispatchEvent(new Event("input"));
        click(openPane.all.find(e => e.className.includes("talk-send"))!);
        await vi.waitFor(() => expect(threadReadCount).toBeGreaterThan(readsBeforeGone));
        await vi.waitFor(() => expect(openPane.textContent).toContain("이 대화의 기록 파일이 없어 여기서 이어갈 수 없습니다."));

        // P6B-threads-1: threadSay failing with conversation-unknown ALSO refreshes threadRead and updates banner!
        sayErrorCode = "conversation-unknown";
        openRow("t-unk");
        await settle();
        const readsBeforeUnk = threadReadCount;
        besideArea.value = "다시 말해 줘";
        besideArea.dispatchEvent(new Event("input"));
        click(openPane.all.find(e => e.className.includes("talk-send"))!);
        await vi.waitFor(() => expect(threadReadCount).toBeGreaterThan(readsBeforeUnk));
        await vi.waitFor(() => expect(openPane.textContent).toContain("대화가 시작되기 전에 프로그램이 종료되어 여기서 이어갈 수 없습니다."));

        // P6B-threads-3: Main container prep cards isolate different AI tools (Claude vs Codex) while coalescing same tool!
        currentRead = {turns:0,stopped:false,most:3,decisions:[],threads:[]};
        sayErrorCode = "environment-not-ready";
        sayCalls.length = 0;
        const readsBeforeP2 = threadReadCount;
        view.show(proj2,true);
        await vi.waitFor(() => expect(threadReadCount).toBeGreaterThan(readsBeforeP2));
        await settle();
        const mainPane = root.all.find(e => e.className.includes("thread-main"))!;
        const mainArea = asField(mainPane.all.find(e => e.tag === "textarea")!);
        const mainSend = mainPane.all.find(e => e.className.includes("talk-send"))!;
        const sendMain = (text: string) => {
            mainArea.value = text;
            mainArea.dispatchEvent(new Event("input"));
            click(mainSend);
        };
        sendMain("클로드 첫 말");
        await vi.waitFor(() => expect(root.all.filter(e => e.className.includes("thread-prepare"))).toHaveLength(1));
        // Second Claude message coalesces into the same card:
        sendMain("클로드 둘째 말");
        await settle();
        expect(root.all.filter(e => e.className.includes("thread-prepare"))).toHaveLength(1);
        // Switch picker to Codex and send -> creates a SECOND distinct prep card!
        const toolSelect = mainPane.all.find(e => (e as unknown as {ariaLabel?: string}).ariaLabel === "메인 대화의 AI" || e.getAttribute("aria-label") === "메인 대화의 AI")!;
        click(toolSelect);
        const codexOpt = inPage(document.body).all.find(e => e.getAttribute("role") === "option" && e.textContent.includes("Codex"));
        expect(codexOpt).toBeDefined();
        click(codexOpt!);
        sendMain("코덱스 첫 말");
        await vi.waitFor(() => expect(root.all.filter(e => e.className.includes("thread-prepare"))).toHaveLength(2));
        const cards = root.all.filter(e => e.className.includes("thread-prepare"));
        expect(cards.map(c => c.dataset.tool).sort()).toEqual(["claude","codex"]);
        // Click "이 컴퓨터에서 실행" on the Claude card -> fires ONLY Claude threadSay with here:true, leaves Codex card open!
        const claudeCard = cards.find(c => c.dataset.tool === "claude")!;
        const codexCard = cards.find(c => c.dataset.tool === "codex")!;
        sayCalls.length = 0;
        click(claudeCard.all.find(e => e.tag === "button" && e.textContent === "이 컴퓨터에서 실행")!);
        await vi.waitFor(() => expect(sayCalls.filter(c => c.here === true && c.tool === "claude")).toHaveLength(2));
        expect(sayCalls.filter(c => c.here === true && c.tool === "codex")).toHaveLength(0);
        // Cancel Codex card cleanly:
        click(codexCard.all.find(e => e.tag === "button" && e.textContent === "보내지 않기")!);
        await vi.waitFor(() => expect(root.all.filter(e => e.className.includes("thread-prepare"))).toHaveLength(0));
        view.dispose();
    });
});
