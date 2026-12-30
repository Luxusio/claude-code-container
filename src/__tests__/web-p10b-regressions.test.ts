import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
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
        Object.defineProperty(el,"firstElementChild",{get:() => el.children.find(c => c instanceof StandInElement) ?? null,configurable:true});
        Object.defineProperty(el,"childElementCount",{get:() => el.children.filter(c => c instanceof StandInElement).length,configurable:true});
        Object.defineProperty(el,"nextSibling",{get() {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return null;
            const i = p.children.indexOf(el);
            return i >= 0 ? p.children[i + 1] ?? null : null;
        },configurable:true});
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
        (el as unknown as {scrollHeight: number}).scrollHeight = 500;
        (el as unknown as {clientHeight: number}).clientHeight = 200;
        (el as unknown as {scrollTop: number}).scrollTop = 300;
        (el as unknown as {scrollWidth: number}).scrollWidth = 10;
        (el as unknown as {clientWidth: number}).clientWidth = 800;
        (el as unknown as {value: string}).value = "";
        (el as unknown as {selectionStart: number | null}).selectionStart = 0;
        (el as unknown as {selectionEnd: number | null}).selectionEnd = 0;
        (el as unknown as {setSelectionRange: (s: number, e: number) => void}).setSelectionRange = (s: number, e: number) => {
            (el as unknown as {selectionStart: number}).selectionStart = s;
            (el as unknown as {selectionEnd: number}).selectionEnd = e;
        };
        (el as unknown as {inert: boolean}).inert = false;
        (el as unknown as {open: boolean}).open = false;
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:10,top:10,right:50,bottom:30,width:40,height:20,x:10,y:10,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const bt = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"});
            el.dispatchEvent(bt);
            if (bt.defaultPrevented) return;
            el.setAttribute("data-popover-open","1");
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (el.getAttribute("data-popover-open") !== "1") return;
            el.removeAttribute("data-popover-open");
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed"}));
        };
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
        (el as unknown as {replaceWith: (...nodes: (StandInElement | string)[]) => void}).replaceWith = (...nodes) => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return;
            const i = p.children.indexOf(el);
            if (i < 0) return;
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = p;
            p.children.splice(i,1,...nodes);
        };
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => {
            if ((document.activeElement as unknown) === el) (document.activeElement as unknown) = body;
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
            const target = (el as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement;
            if (!ev.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled && el.getAttribute("aria-disabled") !== "true" && el.getAttribute("aria-busy") !== "true") {
                if (target.matches(":popover-open")) (target as unknown as {hidePopover(): void}).hidePopover();
                else (target as unknown as {showPopover(): void}).showPopover();
            }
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
            if (part === "dialog[open]") return el.tag === "dialog" && el.getAttribute("open") !== null;
            if (part === "dialog:modal") return el.tag === "dialog" && el.getAttribute("data-modal") === "1";
            if (part.startsWith(".")) return el.className.split(/\s+/).includes(part.slice(1));
            const attrMatch = /^([a-z0-9-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(part);
            if (attrMatch) {
                const [,tag,attr,val] = attrMatch;
                if (tag && el.tag !== tag) return false;
                if (attr.startsWith("data-")) {
                    const dk = attr.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase());
                    const dv = el.dataset[dk] ?? el.getAttribute(attr);
                    return val === undefined ? dv !== undefined && dv !== null : dv === val;
                }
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
    return {body,win};
}

describe("Pass-10 Wave P10-B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("talk #1 & #2: follow() aborts cleanly after loadSessions without leaking untilNext, and prunes/verifies own.left messages", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        let releaseLoadSessions!: () => void;
        let onChangeListeners = 0;
        let talkReadCalls = 0;
        const failed = vi.fn();
        const say = vi.fn();
        const talkMarks: unknown[] = [];

        // Mock written storage so roomIn restores an interrupted `left: true` message on reload:
        const leftData = new Map<string,unknown[]>([
            ["talk s-left",[{draft:"",own:[{id:"m-left",text:"중단된 말",at:1,sent:false,mark:{file:"p.png",pins:[{x:0.5,y:0.5,text:"pin"}]}}]}]],
        ]);
        vi.doMock("../../web/app/written",() => ({
            keep:vi.fn(),
            leave:vi.fn(),
            take:(k: string) => { const v = leftData.get(k) ?? []; leftData.delete(k); return v; },
            onLeft:() => () => undefined,
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => false,
            settled:async () => undefined,
        }));

        let mode: "not-found" | "delivered" | "unsay-check" = "not-found";
        let unsayChecks = 0;
        const app: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>, signal?: AbortSignal) => {
                if (action === "talkRead") {
                    talkReadCalls++;
                    if (typeof params?.wait === "number" && params.wait > 0) {
                        return new Promise((_,rej) => {
                            if (signal?.aborted) rej(new RequestError("aborted","취소"));
                            else signal?.addEventListener("abort",() => rej(new RequestError("aborted","취소")),{once:true});
                        });
                    }
                    if (mode === "not-found") throw new RequestError("not-found","없음",undefined,{kind:"state"});
                    if (mode === "delivered") return {
                        state:"st1",listens:true,
                        entries:[{id:"u1",kind:"user",at:2,text:"중단된 말"}],
                        said:[],entered:[],taken:[],asks:[],shown:[],more:false,missed:0,
                    };
                    if (mode === "unsay-check") {
                        unsayChecks++;
                        // First follow() read returns empty entries so m-left2 stays visible with 지우기; second wait:0 read (from takeBack) confirms delivery!
                        if (unsayChecks >= 2) return {
                            state:"st2",listens:true,
                            entries:[{id:"u2",kind:"user",at:3,text:"지우기 확인"},{id:"u3",kind:"user",at:4,text:"다시 보내기 확인"}],
                            said:[],entered:[],taken:[],asks:[],shown:[],more:false,missed:0,
                        };
                        return {state:"st0",listens:true,entries:[],said:[],entered:[],taken:[],asks:[],shown:[],more:false,missed:0};
                    }
                    return {state:"st0",listens:true,entries:[],said:[],entered:[],taken:[],asks:[],shown:[],more:false,missed:0};
                }
                if (action === "talkMark") { talkMarks.push(params); return {}; }
                if (action === "talkUnsay") return {taken:false};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say,
            failed,
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const sess = (id: string) => ({id,project:"p",title:id,state:"running" as const,source:"ccc" as const,mode:"pty" as const,refs:{runtime:"claude" as const}});
        setPage({
            app,
            store:{
                on:() => () => undefined,
                session:(_p: string, id: string) => sess(id),
                sessions:() => [sess("s-nf"),sess("s-left")],
                loadSessions:() => new Promise<void>(res => { releaseLoadSessions = res; }),
            },
            connection:{
                reachable:async () => true,
                online:() => true,
                onChange:() => { onChangeListeners++; return () => { onChangeListeners--; }; },
            },
        } as unknown as Parameters<typeof setPage>[0]);

        const {createTalk} = await import("../../web/talk/view.js");
        const talk = createTalk(app,{terminal:() => undefined,changed:() => undefined});
        body.append(inPage(talk.root));
        talk.setVisible(true);

        // talk #1: follow() catches not-found -> awaits loadSessions -> dispose/switch aborts signal -> NO app.failed & NO leaked connection listener!
        talk.show(sess("s-nf"),true);
        await waitUntil(() => expect(releaseLoadSessions).toBeDefined());
        talk.show(undefined,false); // aborts asking signal while loadSessions is in flight!
        releaseLoadSessions();
        await settle();
        expect(failed).not.toHaveBeenCalled();
        expect(onChangeListeners).toBe(0);

        // talk #2 (follow): reloaded `left: true` message in hidden talk (e.g. terminal view) prunes & flushes talkMark when transcript arrives!
        mode = "delivered";
        talk.show(sess("s-left"),false);
        await waitUntil(() => expect(talkMarks.length).toBeGreaterThanOrEqual(1));
        expect(talk.dirty()).toBe(false);

        // talk #2 (takeBack): reloaded `left: true` message when talkUnsay returns {taken:false} checks talkRead(wait:0) and reports "이미 전달된 말입니다."!
        leftData.set("talk s-left2",[{draft:"",own:[{id:"m-left2",text:"지우기 확인",at:1,sent:false,mark:{file:"p2.png",pins:[{x:0.5,y:0.5,text:"pin2"}]}}]}]);
        mode = "unsay-check";
        talk.show(sess("s-left2"),true);
        await waitUntil(() => expect(inPage(talk.root).querySelectorAll("button").some(b => b.textContent === "지우기")).toBe(true));
        const delBtn = inPage(talk.root).querySelectorAll("button").find(b => b.textContent === "지우기")! as unknown as {click(): void};
        const readsBefore = talkReadCalls;
        delBtn.click();
        await waitUntil(() => expect(say).toHaveBeenCalledWith("이미 전달된 말입니다."));
        expect(talkReadCalls).toBeGreaterThan(readsBefore);
        // talk #2 (repeat): reloaded `left: true` message from previous session ("s-prev" != "s-left3") when clicking "다시 보내기" checks talkRead(wait:0) and reports "이미 전달된 말입니다." instead of duplicating!
        leftData.set("talk s-left3",[{draft:"",own:[{id:"m-left3",text:"다시 보내기 확인",at:1,sent:false,session:"s-prev"}]}]);
        unsayChecks = 0;
        talk.show(sess("s-left3"),true);
        await waitUntil(() => expect(inPage(talk.root).querySelectorAll("button").some(b => b.textContent === "다시 보내기")).toBe(true));
        const repeatBtn = inPage(talk.root).querySelectorAll("button").find(b => b.textContent === "다시 보내기")! as unknown as {click(): void};
        const readsBeforeRepeat = talkReadCalls;
        repeatBtn.click();
        await waitUntil(() => expect(say.mock.calls.filter(c => c[0] === "이미 전달된 말입니다.").length).toBe(2));
        expect(talkReadCalls).toBeGreaterThan(readsBeforeRepeat);
        talk.dispose();
        vi.doUnmock("../../web/app/written");
    });

    it("talk #4: askCard defers drafts.moved fill during IME composition and skips redundant value writes", async () => {
        const {body} = setupDom();
        const leftListeners = new Set<() => void>();
        const leftValues = new Map<string,unknown[]>();
        vi.doMock("../../web/app/written",() => ({
            keep:vi.fn(),
            leave:vi.fn(),
            take:(k: string) => { const v = leftValues.get(k) ?? []; leftValues.delete(k); return v; },
            onLeft:(fn: () => void) => { leftListeners.add(fn); return () => leftListeners.delete(fn); },
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => true,
            settled:async () => undefined,
        }));

        const {askCard} = await import("../../web/talk/ask.js");
        const card = askCard({
            id:"ask-1",tool:"AskUserQuestion",about:{},cut:false,
            choices:[
                {question:"Q1",many:false,options:[{label:"A",description:""}]},
                {question:"Q2",many:false,options:[{label:"B",description:""}]},
            ],
        },{decide:async () => true,terminal:() => undefined});
        body.append(inPage(card));

        const inputs = inPage(card).querySelectorAll("input");
        const f1 = inputs[0] as unknown as StandInElement & {value: string};
        const f2 = inputs[1] as unknown as StandInElement & {value: string};
        f2.value = "keep-me";
        f2.dispatchEvent(new Event("input"));

        let f2Writes = 0;
        let f2Cur = f2.value;
        Object.defineProperty(f2,"value",{
            get:() => f2Cur,
            set(v: string) { f2Writes++; f2Cur = v; },
            configurable:true,
        });

        // Mid-composition input BEFORE a Q2-only cross-tab draft -> cancelling composition must restore pre-composition "" (NOT half-composed "한")!
        f1.dispatchEvent(new Event("compositionstart"));
        f1.value = "한";
        f1.dispatchEvent(new Event("input"));
        leftValues.set("ask ask-1",[[["Q2",{picked:[],own:"keep-me"}]]]);
        for (const fn of leftListeners) fn();
        expect(f1.value).toBe("한");
        expect(f2Writes).toBe(0);
        f1.value = "";
        f1.dispatchEvent(new Event("compositionend"));
        expect(f1.value).toBe("");

        // Start IME composition in Q1, deliver cross-tab draft with picked + own, fire intermediate input, then cancel composition -> restores BOTH picked and own!
        f1.dispatchEvent(new Event("compositionstart"));
        leftValues.set("ask ask-1",[[["Q1",{picked:["A"],own:"이전 탭"}],["Q2",{picked:[],own:"keep-me"}]]]);
        for (const fn of leftListeners) fn();
        f1.value = "한";
        f1.dispatchEvent(new Event("input"));

        // Mid-composition: Q1 must NOT be overwritten; unchanged Q2 must NOT be redundantly written!
        expect(f1.value).toBe("한");
        expect(f2Writes).toBe(0);

        // Cancel composition (empty value on compositionend) -> restores BOTH picked ["A"] and own "이전 탭"!
        f1.value = "";
        f1.dispatchEvent(new Event("compositionend"));
        expect(f1.value).toBe("이전 탭");
        expect(inPage(card).querySelectorAll("button").find(b => b.dataset.option === "A")?.getAttribute("aria-pressed")).toBe("true");

        // Second cycle: end composition with non-empty composed text -> composed text wins cleanly!
        f1.dispatchEvent(new Event("compositionstart"));
        leftValues.set("ask ask-1",[[["Q1",{picked:[],own:"다른 탭"}],["Q2",{picked:[],own:"keep-me"}]]]);
        for (const fn of leftListeners) fn();
        f1.value = "한글";
        f1.dispatchEvent(new Event("input"));
        f1.dispatchEvent(new Event("compositionend"));
        expect(f1.value).toBe("한글");
        vi.doUnmock("../../web/app/written");
    });

    it("threads #2: syncMainRoom clears stale s1 answer when unrecorded running session is replaced by different resting conversation", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        const pruneCalls: Array<{room: string; clearAnswer: boolean; sameConversation: boolean}> = [];
        vi.doMock("../../web/talk/view",() => ({
            createTalk:() => ({
                root:document.createElement("div"),
                show:vi.fn(),
                prune:(room: string, _keep: unknown, clearAnswer: boolean, _proj: unknown, sameConversation: boolean) => {
                    pruneCalls.push({room,clearAnswer,sameConversation});
                },
                carry:vi.fn(),
                dirty:() => false,
                setVisible:vi.fn(),
                dispose:vi.fn(),
            }),
        }));
        vi.doMock("../../web/talk/choice",() => ({choose:vi.fn()}));
        vi.doMock("../../web/app/shown",() => ({registerShown:() => () => undefined,notifyShown:vi.fn()}));

        let readAnswer: Record<string,unknown> = {
            main:{session:"s1",tool:"claude",runs:true},
            threads:[],turns:0,stopped:false,most:3,decisions:[],
        };
        let onEv: (() => void) | undefined;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "threadRead") return readAnswer;
                if (action === "threadTalk") return {entries:[{id:"c2-1",kind:"assistant",at:2,text:"새 대화"}],more:false,readable:true};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((_e,fn) => { onEv = () => fn([{type:"thread.changed",sequence:1,at:1}],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const proj = {id:"p1",name:"가게",checkouts:[]};
        setPage({
            app,
            store:{
                on:() => () => undefined,
                projects:() => [proj],
                project:() => proj,
                sessions:() => [{id:"s1",project:"p1",title:"메인",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}}],
                session:(_p: string, id: string) => id === "s1" ? {id:"s1",project:"p1",title:"메인",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}} : undefined,
            },
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {createProjectTalk} = await import("../../web/threads/view.js");
        const view = createProjectTalk(app,() => document.createElement("div"));
        body.append(inPage(view.root));
        view.setVisible(true);
        view.show(proj as never,true);
        await waitUntil(() => expect(pruneCalls.length).toBe(1));

        // Now main switches from unrecorded-ID running s1 to a resting Claude conversation c2 -> MUST set clearAnswer: true (sameConversation: false)!
        readAnswer = {
            main:{talk:{id:"c2",runtime:"claude",environment:"local",profile:"default",checkout:"c1"},tool:"claude",runs:false},
            threads:[],turns:0,stopped:false,most:3,decisions:[],
        };
        onEv?.();
        await waitUntil(() => expect(pruneCalls.length).toBe(2));
        expect(pruneCalls[1]).toMatchObject({room:"main p1",clearAnswer:true,sameConversation:false});
        view.dispose();
        for (const m of ["../../web/talk/view","../../web/talk/choice","../../web/app/shown"]) vi.doUnmock(m);
    });

    it("assistant #1 & #3: cross-tab draft preserves focused card textarea + caret, and hiding aborts loadOlder & defers hidden draw", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const leftListeners = new Set<() => void>();
        const leftValues = new Map<string,unknown[]>();
        vi.doMock("../../web/app/written",() => ({
            keep:vi.fn(),
            leave:vi.fn(),
            take:(k: string) => { const v = leftValues.get(k) ?? []; leftValues.delete(k); return v; },
            onLeft:(fn: () => void) => { leftListeners.add(fn); return () => leftListeners.delete(fn); },
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => true,
            settled:async () => undefined,
        }));

        let olderSignals: AbortSignal[] = [];
        let olderRejects: Array<(e: unknown) => void> = [];
        let readAnswer = {
            agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},seen:"q1",
            entries:[{id:"q1",kind:"question",at:1,text:"어떻게 할까요?",choices:["예"]}],
            more:true,work:{},rules:{},
        };
        let onAssistantEv: (() => void) | undefined;
        const failed = vi.fn();
        const app: App = {
            request:vi.fn(async (action: string, params?: {before?: string}, signal?: AbortSignal) => {
                if (action === "assistantRead" && params?.before) {
                    olderSignals.push(signal!);
                    return new Promise((_,rej) => { olderRejects.push(rej); });
                }
                if (action === "assistantRead") return readAnswer;
                if (action === "projectList") return {projects:[]};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((events,fn) => { if (events.includes("assistant.changed")) onAssistantEv = () => fn([{type:"assistant.changed",sequence:1,at:1}],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            failed,
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({
            app,
            store:{on:() => () => undefined,projects:() => [],sessions:() => [],session:() => undefined},
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mountAssistant(root as unknown as HTMLElement,app);
        panel.setVisible(true);
        await waitUntil(() => expect(root.all.find(e => e.dataset.entry === "q1")?.querySelector("textarea")).toBeTruthy());

        // assistant #1: focus question card textarea, type "abc" with caret at 2 -> cross-tab draft "이전" merges in-place preserving DOM node, focus, and shifted caret!
        const cardTa = root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea") as unknown as StandInElement & {value: string; selectionStart: number; selectionEnd: number};
        cardTa.focus();
        cardTa.value = "abc";
        cardTa.selectionStart = 2;
        cardTa.selectionEnd = 2;
        cardTa.dispatchEvent(new Event("input"));
        leftValues.set("assistant-answer q1",["이전"]);
        for (const fn of leftListeners) fn();
        expect(root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea")).toBe(cardTa);
        expect(document.activeElement).toBe(cardTa);
        expect(cardTa.value).toBe("이전\n\nabc");
        expect(cardTa.selectionStart).toBe(2 + "이전\n\n".length);

        // assistant #3: start loadOlder() #1 -> hide panel -> aborts olderSignals[0], clears busy; show again & click #2 BEFORE #1 rejects -> #1 rejecting MUST NOT clear #2's aria-busy!
        const olderBtn = root.querySelectorAll("button").find(b => b.textContent === "이전 대화 보기")!;
        (olderBtn as unknown as {click(): void}).click();
        await waitUntil(() => expect(olderSignals.length).toBe(1));
        expect(olderBtn.getAttribute("aria-busy")).toBe("true");
        panel.setVisible(false);
        expect(olderSignals[0].aborted).toBe(true);
        expect(olderBtn.getAttribute("aria-busy")).toBeNull();

        // While hidden and card textarea is blurred, cross-tab draft arrival defers DOM draw until panel becomes visible again!
        (cardTa as unknown as {blur(): void}).blur();
        const taBeforeHiddenDraft = root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea") as unknown as StandInElement & {value: string};
        const valueBeforeHiddenDraft = taBeforeHiddenDraft.value;
        leftValues.set("assistant-answer q1",["숨김 초안"]);
        for (const fn of leftListeners) fn();
        // While still hidden, card DOM is NOT rebuilt yet:
        expect(root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea")).toBe(taBeforeHiddenDraft);
        expect(taBeforeHiddenDraft.value).toBe(valueBeforeHiddenDraft);

        // Becoming visible flushes deferred draw() and rebuilds the card with merged "숨김 초안"!
        panel.setVisible(true);
        const taAfterVisible = root.all.find(e => e.dataset.entry === "q1")!.querySelector("textarea") as unknown as StandInElement & {value: string};
        expect(taAfterVisible).not.toBe(taBeforeHiddenDraft);
        expect(taAfterVisible.value).toContain("숨김 초안");

        (olderBtn as unknown as {click(): void}).click();
        await waitUntil(() => expect(olderSignals.length).toBe(2));
        expect(olderBtn.getAttribute("aria-busy")).toBe("true");
        // Now stale #1 rejects -> must NOT clear #2's aria-busy or call app.failed!
        olderRejects[0](new RequestError("aborted","취소됨"));
        await settle();
        expect(olderBtn.getAttribute("aria-busy")).toBe("true");
        expect(failed).not.toHaveBeenCalled();
        void onAssistantEv;
        panel.setVisible(false);
        olderRejects[1](new RequestError("aborted","취소됨"));
        await settle();
        panel.dispose();
        vi.doUnmock("../../web/app/written");
    });

    it("home #3, #4, #5 & #6: tiles current applet, make skillsSeq, stage unasked count, and todo double-click lock", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");

        // home #5: boards/stage.ts small-tile badge counts both inbox-noticed issue AND unasked attention issue!
        const countsCalls: Array<[number | undefined, number]> = [];
        vi.doMock("../../web/inbox/panel",() => ({
            mountNotices:(_el: unknown, _app: unknown, opts: {count: (n: number, sessions: Set<string>, visible: number) => void}) => {
                setTimeout(() => opts.count(1,new Set(["s-doing"]),1),0);
                return {setScope:vi.fn(),setVisible:vi.fn(),dispose:vi.fn(),redraw:vi.fn()};
            },
        }));
        const stageApp: App = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return {
                    kinds:[],
                    connections:[{id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://a.example",token:true,tracks:true,provides:false}],
                    watches:[],records:[],mapping:{revision:1,solutionField:"",cycleField:"",solutions:[]},limit:1,
                };
                if (action === "boardIssues") return {
                    connection:"c1",
                    more:false,
                    issues:[
                        {key:"A-1",title:"진행 중 질문",status:"open",url:"https://a.example/A-1"},
                        {key:"A-2",title:"주의 필요",status:"open",url:"https://a.example/A-2"},
                    ],
                };
                if (action === "boardProgress") return {
                    progress:{
                        "A-1":{state:"doing",project:"p",session:{project:"p",session:"s-doing"}},
                        "A-2":{state:"attention",project:"p",session:{project:"p",session:"s-attn"}},
                    },
                };
                if (action === "projectList") return {projects:[{id:"p",name:"가게",checkouts:[]}]};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(stageApp.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:stageApp,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mountStage} = await import("../../web/boards/stage.js");
        const stageRoot = inPage(document.createElement("div"));
        body.append(stageRoot);
        const stage = mountStage(stageRoot as unknown as HTMLElement,stageApp,
            {id:"w-stage",type:"ccc.issues",rect:[0,0,4,4],settings:{connection:"c1",query:"q"}} as never,
            {widgets:[],automations:[],projects:[{id:"p",name:"가게"}]},
            {covers:() => undefined,counts:(todo,asked) => countsCalls.push([todo,asked]),home:"h1"});
        stage.setVisible(true);
        await waitUntil(() => expect(countsCalls.some(([,a]) => a === 2)).toBe(true));
        stage.dispose();
        vi.doUnmock("../../web/inbox/panel");

        // home #6: home/todo.ts double-clicking '+' while projectList is held fires only 1 projectList and opens only 1 dialog!
        let releaseProjects!: () => void;
        let projectListCalls = 0;
        vi.doMock("../../web/home/homes",() => ({
            homes:() => ({key:() => "h1",shows:() => true,all:() => [],save:vi.fn()}),
        }));
        const todoApp: App = {
            request:vi.fn(async (action: string) => {
                if (action === "taskList") return new Promise(() => undefined);
                if (action === "projectList") {
                    projectListCalls++;
                    return new Promise(res => { releaseProjects = () => res({projects:[{id:"p",name:"가게"}]}); });
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(todoApp.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:todoApp,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mount:mountTodo} = await import("../../web/home/todo.js");
        const todoRoot = inPage(document.createElement("div"));
        body.append(todoRoot);
        const todo = mountTodo(todoRoot as unknown as HTMLElement,todoApp);
        const plusBtn = todoRoot.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "할 일 추가")! as unknown as StandInElement & {click(): void};
        plusBtn.click();
        plusBtn.click();
        await waitUntil(() => expect(releaseProjects).toBeDefined());
        expect(projectListCalls).toBe(1);
        expect(plusBtn.getAttribute("aria-busy")).toBe("true");
        releaseProjects();
        await waitUntil(() => expect(body.querySelectorAll("dialog[open]").length).toBe(1));
        body.querySelectorAll("dialog[open]").forEach(d => (d as unknown as {close(): void}).close());
        todo.dispose();
        vi.doUnmock("../../web/home/homes");

        // home #3: home/tiles.ts updates local `current` applet from save() so immediate second edit uses new name & revision 2!
        const seenEditDrafts: Array<{name: string; action?: string}> = [];
        const savedCalls: Array<{base: number; name: string}> = [];
        let triggerTileEdit!: () => void;
        vi.doMock("../../web/applet/widget",() => ({
            mountApplet:(_root: unknown, _app: unknown, _applet: unknown, hooks: {edit(): void}) => {
                triggerTileEdit = hooks.edit;
                return {setVisible:vi.fn(),dispose:vi.fn()};
            },
        }));
        vi.doMock("../../web/applet/edit",() => ({
            editApplet:async (_app: unknown, draft: {name: string; action?: string}, opts: {save: (d: Record<string,unknown>) => Promise<void>}) => {
                seenEditDrafts.push({name:draft.name,action:draft.action});
                await opts.save({...draft,name:"새 앱 이름",action:undefined});
            },
        }));
        const tileDoc = {schemaVersion:1,id:"h1",title:"홈",columns:12,widgets:[{id:"w-app",type:"ccc.app",rect:[0,0,4,4],settings:{applet:"ap1"}}],home:{order:["widget:w-app"],hidden:["notices","work","todo","reviews","plan"],sizes:{}}};
        const tileApp: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "appletList") return {applets:[{id:"ap1",rule:"r1",revision:1,name:"옛 앱 이름",icon:"spark",action:"실행",project:"p",runtime:"claude",work:{kind:"prompt",prompt:"hi"},inputs:[],enabled:true}]};
                if (action === "appletSave") {
                    const rev = params?.revision as number, draft = params?.draft as {name: string; action?: string};
                    savedCalls.push({base:rev,name:draft.name});
                    return {id:"ap1",rule:"r1",revision:rev + 1,enabled:true};
                }
                if (action === "dashboardList") return {items:[{id:"h1",revision:1,builtin:false,doc:tileDoc}],selected:"h1",standard:tileDoc};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[{id:"p",name:"가게"}]};
                if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}};
                if (action === "projectList") return {projects:[{id:"p",name:"가게"}]};
                if (action === "inboxList") return {notices:[]};
                if (action === "taskList") return {tasks:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "automationList") return {rules:[]};
                if (action === "boardReviews") return {services:[]};
                if (action === "integrationState") return {connections:[],watches:[],records:[],mapping:{revision:1,solutionField:"",cycleField:"",solutions:[]},limit:1};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(tileApp.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:tileApp,store:{on:() => () => undefined,home:() => ({id:"h1",title:"홈",elsewhere:[]}),setHome:vi.fn(),projects:() => [{id:"p",name:"가게",archived:false,checkouts:[]}],sessions:() => []},connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {mount:mountTiles} = await import("../../web/home/tiles.js");
        const {homes:getHomes} = await import("../../web/home/homes.js");
        await getHomes().load();
        const tilesRoot = inPage(document.createElement("div"));
        body.append(tilesRoot);
        const tiles = mountTiles(tilesRoot as unknown as HTMLElement,tileApp,{});
        tiles.setVisible(true);
        await waitUntil(() => expect(triggerTileEdit).toBeDefined());
        triggerTileEdit();
        await waitUntil(() => expect(savedCalls.length).toBe(1));
        expect(savedCalls[0]).toEqual({base:1,name:"새 앱 이름"});
        // Immediate reopen BEFORE any applet.changed event arrives -> MUST open with "새 앱 이름", no stale action, and save with base: 2!
        triggerTileEdit();
        await waitUntil(() => expect(savedCalls.length).toBe(2));
        expect(seenEditDrafts[1]).toEqual({name:"새 앱 이름",action:undefined});
        expect(savedCalls[1].base).toBe(2);
        tiles.dispose();
        vi.doUnmock("../../web/applet/widget");
        vi.doUnmock("../../web/applet/edit");

        // home #4: applet/make.ts skillsSeq discards stale P1 pluginSkills response after P1 -> P2 -> P1 switch!
        const skillReqs: Array<{project: string; resolve: (v: unknown) => void}> = [];
        const makeApp: App = {
            request:vi.fn((action: string, params?: {project?: string}) => {
                if (action === "projectList") return Promise.resolve({projects:[{id:"p1",name:"가게1"},{id:"p2",name:"가게2"}]});
                if (action === "pluginSkills") return new Promise(resolve => { skillReqs.push({project:params?.project ?? "",resolve}); });
                return Promise.resolve({});
            }) as App["request"],
            change:vi.fn() as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:makeApp,store:{on:() => () => undefined,options:() => ({defaultTool:"claude"})},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const {makeApplet} = await import("../../web/applet/make.js");
        const makeAc = new AbortController();
        const makeDone = makeApplet(makeApp,"",makeAc.signal);
        await waitUntil(() => expect(skillReqs.length).toBe(1));
        const projSel = body.querySelector("dialog[open]")!.querySelector(".ui-select")!;
        // Switch p1 -> p2 -> p1 via real select options:
        const pickProject = async (label: string) => {
            (projSel as unknown as {click(): void}).click();
            await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === label)).toBe(true));
            (body.querySelectorAll("button").find(b => b.textContent === label)! as unknown as {click(): void}).click();
        };
        await pickProject("가게2");
        await waitUntil(() => expect(skillReqs.length).toBe(2));
        await pickProject("가게1");
        await waitUntil(() => expect(skillReqs.length).toBe(3));

        // Resolve fresh req #3 first ("/a:fresh"), then stale req #1 ("/a:stale") -> stale MUST be discarded!
        skillReqs[2].resolve({skills:[{plugin:"a",skill:"fresh",title:"신규 스킬",description:"",callable:true}]});
        await waitUntil(() => expect(body.querySelector("dialog[open]")!.textContent).toContain("/a:fresh"));
        skillReqs[0].resolve({skills:[{plugin:"a",skill:"stale",title:"오래된 스킬",description:"",callable:true}]});
        await settle();
        expect(body.querySelector("dialog[open]")!.textContent).toContain("/a:fresh");
        expect(body.querySelector("dialog[open]")!.textContent).not.toContain("/a:stale");
        makeAc.abort();
        await makeDone;
    });

    it("home #2: dashboard/panel.ts recovers lost-answer save via pendingSent + sameDocument without false conflict dialog", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const askWhoseSpy = vi.fn(async () => "theirs" as const);
        vi.doMock("../../web/dashboard/conflict",() => ({
            askWhose:askWhoseSpy,
            theirsOf:(error: unknown) => error instanceof RequestError && error.code === "changed" ? (error.details as {revision?: number; doc?: unknown}) : undefined,
        }));
        const doc1 = {schemaVersion:1,id:"d1",title:"기본 홈",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const doc2 = {schemaVersion:1,id:"d1",title:"바뀐 홈",columns:12,widgets:[],home:{order:[],hidden:[]}};
        let saveAttempt = 0;
        const saveCalls: Array<{base: number; title: string}> = [];
        const selectCalls: string[] = [];
        const app: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:doc1}],selected:"d1",standard:doc1};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                if (action === "integrationState") return {connections:[],watches:[],records:[],mapping:{revision:1,solutionField:"",cycleField:"",solutions:[]},limit:1};
                if (action === "dashboardCheck") return {problems:[]};
                if (action === "dashboardSave") {
                    saveAttempt++;
                    saveCalls.push({base:params?.base as number,title:(params?.doc as {title: string}).title});
                    if (saveAttempt === 1) throw new RequestError("unconfirmed","응답 유실",undefined,{kind:"unsure"});
                    if (saveAttempt === 2) throw new RequestError("changed","충돌",{revision:2,doc:doc2},{kind:"state"});
                    return {revision:3};
                }
                if (action === "dashboardSelect") { selectCalls.push(params?.id as string); return {}; }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/dashboard/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        const isVisible = (b: StandInElement) => (b as unknown as {checkVisibility(): boolean}).checkVisibility();
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => isVisible(b) && b.textContent === "코드" && b.getAttribute("aria-disabled") === null)).toBe(true));

        // Open directly in code view -> change title to doc2 -> save (fails unconfirmed, pushes doc2 to pendingSent) -> save again (returns changed with doc2 rev 2 -> matched! selects & exits with ZERO askWhose!)
        const clickBtn = (container: StandInElement, text: string) =>
            (container.querySelectorAll("button").find(b => isVisible(b) && b.textContent === text)! as unknown as {click(): void}).click();
        clickBtn(root,"코드");
        await waitUntil(() => expect(root.querySelector("textarea")).toBeTruthy());
        const ta = root.querySelector("textarea") as unknown as StandInElement & {value: string};
        ta.value = JSON.stringify(doc2,null,2);
        ta.dispatchEvent(new Event("input"));
        await waitUntil(() => expect(root.querySelectorAll("button").find(b => isVisible(b) && b.textContent === "변경 검토")?.getAttribute("aria-disabled")).toBeNull());

        // Save #1 -> fails unconfirmed
        clickBtn(root,"변경 검토");
        await waitUntil(() => expect(body.querySelector("dialog[open]")?.querySelectorAll("button").some(b => b.textContent === "저장")).toBe(true));
        clickBtn(body.querySelector("dialog[open]")!,"저장");
        await waitUntil(() => expect(saveCalls.length).toBe(1));
        await settle();

        // Save #2 -> server returns changed {revision:2, doc:doc2} -> pendingSent matches -> NO askWhose, calls dashboardSelect!
        clickBtn(root,"변경 검토");
        await waitUntil(() => expect(body.querySelector("dialog[open]")?.querySelectorAll("button").some(b => b.textContent === "저장")).toBe(true));
        clickBtn(body.querySelector("dialog[open]")!,"저장");
        await waitUntil(() => expect(selectCalls).toEqual(["d1"]));
        expect(askWhoseSpy).not.toHaveBeenCalled();

        // Sub-case B (Cold-Eyes P10-B #1, #2 & #3):
        // (1) Unconfirmed save of docA -> edit to docB -> unconfirmed save of docB -> retry docB returns changed(docA rev 2) -> splice(0,1) keeps docB, auto-saves reviewed docB with base 2 -> returns changed(docB rev 3) -> recovers WITHOUT askWhose!
        // (2) In-flight edit to unreviewed docC during save MUST NOT auto-save docC when changed(docB) resolves!
        const docA = {schemaVersion:1,id:"d1",title:"중간 A",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const docB = {schemaVersion:1,id:"d1",title:"중간 B",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const docC = {schemaVersion:1,id:"d1",title:"미검토 C",columns:12,widgets:[],home:{order:[],hidden:[]}};
        let subStep = 0;
        let releaseSub3!: () => void;
        const subSaves: Array<{base: number; title: string}> = [];
        const saySpy = vi.fn();
        const subApp: App = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:doc1}],selected:"d1",standard:doc1};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
                if (action === "integrationState") return {connections:[],watches:[],records:[],mapping:{revision:1,solutionField:"",cycleField:"",solutions:[]},limit:1};
                if (action === "dashboardCheck") return {problems:[]};
                if (action === "dashboardSave") {
                    subStep++;
                    subSaves.push({base:params?.base as number,title:(params?.doc as {title: string}).title});
                    // 1: docA unconfirmed; 2: docB unconfirmed; 3: docB -> changed(docA rev 2) -> auto-retries docB at base 2 -> 4: changed(docB rev 3) -> recovers!
                    if (subStep === 1 || subStep === 2) throw new RequestError("unconfirmed","응답 유실",undefined,{kind:"unsure"});
                    if (subStep === 3) throw new RequestError("changed","충돌 A",{revision:2,doc:docA},{kind:"state"});
                    if (subStep === 4) {
                        return new Promise((_,rej) => {
                            releaseSub3 = () => rej(new RequestError("changed","충돌 B",{revision:3,doc:docB},{kind:"state"}));
                        });
                    }
                    return {revision:4};
                }
                if (action === "dashboardSelect") return {};
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(subApp.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:saySpy,failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),
        } as unknown as App;
        setPage({app:subApp,store:{on:() => () => undefined,projects:() => [],sessions:() => []},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);
        const subRoot = inPage(document.createElement("div"));
        body.append(subRoot);
        const subPanel = mount(subRoot as unknown as HTMLElement,subApp,{});
        subPanel.setVisible(true);
        await waitUntil(() => expect(subRoot.querySelectorAll("button").some(b => isVisible(b) && b.textContent === "코드" && b.getAttribute("aria-disabled") === null)).toBe(true));
        clickBtn(subRoot,"코드");
        await waitUntil(() => expect(subRoot.querySelector("textarea")).toBeTruthy());
        const subTa = subRoot.querySelector("textarea") as unknown as StandInElement & {value: string};
        const setCodeAndSave = async (doc: unknown, expectedSaves: number) => {
            subTa.value = JSON.stringify(doc,null,2);
            subTa.dispatchEvent(new Event("input"));
            await waitUntil(() => expect(subRoot.querySelectorAll("button").find(b => isVisible(b) && b.textContent === "변경 검토")?.getAttribute("aria-disabled")).toBeNull());
            clickBtn(subRoot,"변경 검토");
            await waitUntil(() => expect(body.querySelector("dialog[open]")?.querySelectorAll("button").some(b => b.textContent === "저장")).toBe(true));
            clickBtn(body.querySelector("dialog[open]")!,"저장");
            await waitUntil(() => expect(subSaves.length).toBeGreaterThanOrEqual(expectedSaves));
            await settle();
        };
        await setCodeAndSave(docA,1); // #1 unconfirmed docA
        await setCodeAndSave(docB,2); // #2 unconfirmed docB (pendingSent = [docA, docB])
        // #3 retry docB -> changed(docA rev 2) -> splice(0,1) keeps docB & auto-retries docB at base 2 (#4 held)!
        clickBtn(subRoot,"변경 검토");
        await waitUntil(() => expect(body.querySelector("dialog[open]")?.querySelectorAll("button").some(b => b.textContent === "저장")).toBe(true));
        clickBtn(body.querySelector("dialog[open]")!,"저장");
        await waitUntil(() => expect(releaseSub3).toBeDefined());
        expect(subSaves[3]).toEqual({base:2,title:"중간 B"});
        // While #4 is in flight, user types unreviewed docC -> resolving #4 with changed(docB rev 3) MUST recover docB without askWhose AND MUST NOT auto-save unreviewed docC!
        subTa.value = JSON.stringify(docC,null,2);
        subTa.dispatchEvent(new Event("input"));
        releaseSub3();
        await waitUntil(() => expect(saySpy).toHaveBeenCalledWith("저장했습니다. 저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다."));
        await settle();
        expect(subSaves.length).toBe(4);
        expect(askWhoseSpy).not.toHaveBeenCalled();

        subPanel.dispose();
        panel.dispose();
        vi.doUnmock("../../web/dashboard/conflict");
    });
});
