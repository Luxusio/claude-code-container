import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, PanelEntry } from "../../web/app/contract.js";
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
        Object.defineProperty(el,"scrollWidth",{get:() => 10,configurable:true});
        Object.defineProperty(el,"clientWidth",{get:() => 800,configurable:true});
        Object.defineProperty(el,"clientHeight",{get:() => 600,configurable:true});
        el.remove = () => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (p) {
                p.children = p.children.filter(c => c !== el);
                (el as unknown as {parent?: StandInElement}).parent = undefined;
            }
        };
        (el as unknown as {getContext: () => {clearRect(): void}}).getContext = () => ({clearRect:() => undefined});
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
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
            el.children.unshift(...nodes);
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
            if (part === ":focus-visible") return (document.activeElement as unknown) === el;
            if (part === "dialog[open]") return el.tag === "dialog" && el.getAttribute("open") !== null;
            if (part === "dialog:modal") return el.tag === "dialog" && el.getAttribute("data-modal") === "1";
            if (part === "button:focus-visible") return el.tag === "button" && (document.activeElement as unknown) === el;
            if (part === ".ui-menu:popover-open") return el.className.split(/\s+/).includes("ui-menu") && el.getAttribute("data-popover-open") === "1";
            if (part === "[data-tip]") return el.dataset.tip !== undefined;
            if (part === ".term-screen" || part === ".cm-editor") return false;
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

describe("Pass-10 Wave P10-A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("ui #1: menu detaching while open unregisters from dismissFloats on first dismiss (no permanent Set leak)", async () => {
        const {body} = setupDom();
        const {menu} = await import("../../web/ui/molecules/menu.js");
        const {dismissFloats} = await import("../../web/ui/molecules/float.js");

        const wrap = inPage(document.createElement("div"));
        const opener = inPage(document.createElement("button"));
        wrap.append(opener);
        body.append(wrap);
        const beforeDismiss = vi.fn();
        const list = inPage(menu(opener as unknown as HTMLButtonElement,() => [{label:"항목",run:() => undefined}],{onDismiss:beforeDismiss}));

        (opener as unknown as {click(): void}).click();
        expect(list.matches(":popover-open")).toBe(true);

        // Detach without firing toggle("closed") (per HTML popover removal steps):
        list.removeAttribute("data-popover-open");
        wrap.remove();

        dismissFloats();
        expect(beforeDismiss).toHaveBeenCalledTimes(1);
        // Second dismissFloats MUST NOT re-invoke leaked closure!
        dismissFloats();
        expect(beforeDismiss).toHaveBeenCalledTimes(1);
    });

    it("ui #2: quiet() clears over so Tab -> Escape -> pointerover still opens iconButton hover tooltip", async () => {
        const {body} = setupDom();
        vi.useFakeTimers();
        try {
            const {iconButton} = await import("../../web/ui/atoms/button.js");
            const btn = iconButton("plus","추가",() => undefined);
            body.append(inPage(btn));

            // 1) Keyboard focus sets `over = btn` and opens tip
            btn.focus();
            const fi = new Event("focusin",{bubbles:true});
            Object.defineProperty(fi,"target",{value:btn});
            document.dispatchEvent(fi);
            vi.advanceTimersByTime(700);
            const tip = body.querySelector(".ui-tip")!;
            expect(tip.matches(":popover-open")).toBe(true);

            // 2) Escape triggers quiet() -> hides tip AND clears `over`
            document.dispatchEvent(Object.assign(new Event("keydown"),{key:"Escape"}));
            expect(tip.matches(":popover-open")).toBe(false);

            // 3) Moving mouse onto btn must open tooltip (not swallowed by stale `over === btn`)
            const po = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:25,clientY:25});
            Object.defineProperty(po,"target",{value:btn});
            document.dispatchEvent(po);
            vi.advanceTimersByTime(700);
            expect(tip.matches(":popover-open")).toBe(true);
            expect(tip.textContent).toBe("추가");

            // 4) Stationary pointerdown + pointerover (resting === true) stays silent
            document.dispatchEvent(Object.assign(new Event("pointerdown"),{clientX:25,clientY:25}));
            expect(tip.matches(":popover-open")).toBe(false);
            const poSame = Object.assign(new Event("pointerover",{bubbles:true}),{pointerType:"mouse",clientX:25,clientY:25});
            Object.defineProperty(poSame,"target",{value:btn});
            document.dispatchEvent(poSame);
            vi.advanceTimersByTime(700);
            expect(tip.matches(":popover-open")).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("app #1: createBoard.draw() does not steal focus from a still-connected notice button when another reader appends a notice", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {createReading} = await import("../../web/app/reading.js");
        const app = {
            request:vi.fn(),
            change:vi.fn(),
            onEvents:() => () => undefined,
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({app,store:{on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as unknown as Parameters<typeof setPage>[0]);

        const place = inPage(document.createElement("div"));
        body.append(place);
        const reading = createReading(app);
        let failA = true, failB = false, textA = "A 오류 1";
        const rA = reading.reader({
            of:() => "a",
            place:place as unknown as HTMLElement,
            read:async () => { if (failA) throw new RequestError("a-fail",textA,undefined,{kind:"outside"}); return "ok"; },
            draw:() => undefined,
        });
        const rB = reading.reader({
            of:() => "b",
            place:place as unknown as HTMLElement,
            read:async () => { if (failB) throw new RequestError("b-fail","B 오류",undefined,{kind:"outside"}); return "ok"; },
            draw:() => undefined,
        });
        const panel = reading.panel({});
        panel.setVisible(true);
        await waitUntil(() => expect(place.querySelectorAll("button").some(b => b.textContent === "다시 시도")).toBe(true));

        const btnA = place.querySelectorAll("button").find(b => b.textContent === "다시 시도")!;
        btnA.focus();
        expect(document.activeElement).toBe(btnA);

        // Reader B now also fails with a notice having "다시 시도" -> focus MUST stay on still-connected btnA!
        failB = true;
        await rB.refresh();
        await waitUntil(() => expect(place.querySelectorAll("button").filter(b => b.textContent === "다시 시도")).toHaveLength(2));
        expect(document.activeElement).toBe(btnA);

        // When Reader A's notice is replaced (old btnA detached), focus moves onto A's replacement!
        textA = "A 오류 2";
        await rA.refresh();
        await waitUntil(() => expect(btnA.isConnected).toBe(false));
        expect(document.activeElement).not.toBe(btnA);
        expect((document.activeElement as unknown as StandInElement).textContent).toBe("다시 시도");
        expect((document.activeElement as unknown as StandInElement).isConnected).toBe(true);
        panel.dispose();
    });

    it("app #2: main.ts readAttention and readWaiting discard stale out-of-order responses", async () => {
        setupDom();
        vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
        vi.stubGlobal("location",{hash:"#home",replace:vi.fn(),reload:vi.fn()});
        vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
        vi.stubGlobal("navigator",{platform:"Win32",userAgent:"Chrome"});

        const inboxResolvers: Array<(v: unknown) => void> = [];
        const taskResolvers: Array<(v: unknown) => void> = [];
        const attentionCalls: number[] = [];
        const waitingCalls: string[][] = [];
        const eventSubs = new Map<string,Set<() => void>>();
        const emit = (t: string) => { for (const fn of eventSubs.get(t) ?? []) fn(); };

        vi.doMock("../../web/app/client",() => ({tabClient:async () => "c1"}));
        vi.doMock("../../web/app/written",() => ({lookForLeft:async () => undefined,isSafe:() => true,settled:async () => undefined}));
        vi.doMock("../../web/app/written-rows",() => ({openRows:async () => ({})}));
        vi.doMock("../../web/app/connection",() => ({createConnection:() => ({
            start:async () => undefined,
            reachable:async () => true,
            isRead:() => false,
            online:() => true,
            onChange:() => () => undefined,
            request:(action: string) => {
                if (action === "inboxList") return new Promise(res => { inboxResolvers.push(res); });
                if (action === "taskList") return new Promise(res => { taskResolvers.push(res); });
                return Promise.resolve({});
            },
            image:vi.fn(),
        })}));
        vi.doMock("../../web/app/events",() => ({createEvents:() => ({
            start:vi.fn(),
            on:(types: string[], fn: () => void) => { for (const t of types) { const s = eventSubs.get(t) ?? new Set(); s.add(fn); eventSubs.set(t,s); } return () => undefined; },
        })}));
        vi.doMock("../../web/app/store",() => ({createStore:() => ({
            view:() => ({page:"home"}),scope:() => ({}),visits:() => 1,known:() => true,isFresh:() => false,ready:() => true,failing:() => false,
            projects:() => [{id:"p1",name:"가게",archived:false,checkouts:[]}],project:() => undefined,listed:() => "read",
            sessions:() => [],session:() => undefined,home:() => ({title:"홈"}),on:() => () => undefined,show:vi.fn(),
            load:vi.fn(async () => undefined),loadOptions:vi.fn(async () => undefined),
        })}));
        vi.doMock("../../web/app/theme",() => ({startTheme:() => undefined}));
        vi.doMock("../../web/app/questions",() => ({ask:vi.fn(),prepare:async () => undefined}));
        vi.doMock("../../web/app/attend",() => ({attend:() => () => undefined,everySession:() => []}));
        vi.doMock("../../web/app/sidebar",() => ({createSidebar:() => ({
            root:document.createElement("aside"),
            notices:vi.fn(),
            attention:(n: number) => { attentionCalls.push(n); },
            waiting:(ids: string[]) => { waitingCalls.push(ids); },
        })}));
        vi.doMock("../../web/app/panels",() => ({panels:[{id:"home",title:"홈",entry:"page",load:async () => ({mount:() => ({setVisible() {},dispose() {}})})}] as unknown as PanelEntry[],staysDark:new Set()}));
        vi.doMock("../../web/app/workspace",() => ({workspacePanels:[]}));
        vi.doMock("../../web/home/switch",() => ({mountSwitch:() => ({root:document.createElement("div"),show:vi.fn()})}));

        try {
            await import("../../web/app/main.js");
            emit("inbox.changed");
            emit("inbox.changed");
            await waitUntil(() => expect(inboxResolvers.length).toBe(2));
            await waitUntil(() => expect(taskResolvers.length).toBe(2));

            // Resolve newer #2 first (0 attention, [] waiting), then stale #1 (2 attention, ["p1"] waiting) -> #1 MUST be discarded!
            inboxResolvers[1]({notices:[]});
            taskResolvers[1]({tasks:[]});
            await settle();
            expect(attentionCalls.at(-1)).toBe(0);
            expect(waitingCalls.at(-1)).toEqual([]);

            inboxResolvers[0]({notices:[{attention:true},{attention:true}]});
            taskResolvers[0]({tasks:[{project:"p1",shown:{state:"attention",why:"question"}}]});
            await settle();
            expect(attentionCalls.at(-1)).toBe(0);
            expect(waitingCalls.at(-1)).toEqual([]);
        } finally {
            for (const m of ["../../web/app/client","../../web/app/written","../../web/app/written-rows","../../web/app/connection",
                "../../web/app/events","../../web/app/store","../../web/app/theme","../../web/app/questions","../../web/app/attend",
                "../../web/app/sidebar","../../web/app/panels","../../web/app/workspace","../../web/home/switch"]) vi.doUnmock(m);
        }
    });

    it("sessions #1: messages panel result() retry callback bails out after switching sessions/projects", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        let capturedAgain: (() => unknown) | undefined;
        let resultCalls = 0;
        const sessions = [
            {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},receives:true},
            {id:"s2",project:"p2",title:"S2",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},receives:true},
            {id:"c1",project:"p1",title:"Child 1",state:"exited",source:"ccc",mode:"terminal",refs:{runtime:"claude"},delegatedBy:"s1",agent:{phase:"completed",job:true}},
        ];
        const app: App = {
            request:vi.fn(async (action: string, params?: {session?: string}) => {
                if (action === "messageList") return {
                    session:{id:params?.session ?? "s1",receives:true,queued:0,delegates:true,create:{enabled:true,depth:1,children:2,runtimes:["claude"],environments:["docker"]},environment:"docker",parentMissing:false},
                    others:[{id:"c1",receives:true,linked:false,relation:"child"}],
                    elsewhere:[],
                    messages:[],
                };
                if (action === "delegateResult") {
                    resultCalls++;
                    throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            failed:vi.fn((_e,opts?: {again?: () => unknown}) => { capturedAgain = opts?.again; }),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({
            app,
            store:{
                on:() => () => undefined,
                projects:() => [{id:"p1",name:"P1",checkouts:[]},{id:"p2",name:"P2",checkouts:[]}],
                project:(id?: string) => ({id:id ?? "",name:id ?? "",checkouts:[]}),
                sessions:(p: string) => sessions.filter(s => s.project === p),
                session:(p: string, id: string) => sessions.find(s => s.project === p && s.id === id),
            },
            connection:{online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/messages/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => b.textContent === "결과")).toBe(true));

        (root.querySelectorAll("button").find(b => b.textContent === "결과")! as unknown as {click(): void}).click();
        await waitUntil(() => expect(capturedAgain).toBeDefined());
        expect(resultCalls).toBe(1);

        // Switch to p2/s2 and invoke stale retry callback -> MUST NOT call delegateResult!
        panel.setScope?.({project:"p2",session:"s2"});
        await capturedAgain?.();
        expect(resultCalls).toBe(1);
        panel.dispose();
    });

    it("terminal #1: terminal recovers from transient unknown/lost to running when not drained, while keeping drained exited immutable", async () => {
        const {body} = setupDom();
        vi.stubGlobal("IntersectionObserver",class {
            constructor(private cb: (entries: {isIntersecting: boolean}[]) => void) {}
            observe() { this.cb([{isIntersecting:true}]); }
            disconnect() {}
        });
        Object.assign(document,{hasFocus:() => true});
        const termOptions: Record<string,unknown> = {};
        vi.doMock("@xterm/xterm",() => ({
            Terminal:class {
                cols = 80; rows = 24; unicode = {activeVersion:"6"}; options = termOptions;
                modes = {bracketedPasteMode:false,mouseTrackingMode:"none"};
                parser = {registerCsiHandler:() => ({dispose() {}})};
                buffer = {active:{type:"normal",baseY:0,viewportY:0,length:1,getLine:() => ({translateToString:() => ""})}};
                element = document.createElement("div");
                loadAddon() {}
                open(host: HTMLElement) { const scr = document.createElement("div"); scr.className = "xterm-screen"; this.element.append(scr); host.append(this.element); }
                onData() { return {dispose() {}}; }
                onScroll() { return {dispose() {}}; }
                onResize() { return {dispose() {}}; }
                attachCustomKeyEventHandler() {}
                resize() {}
                paste() {}
                write(_s: string, cb?: () => void) { cb?.(); }
                reset() {}
                focus() {}
                dispose() {}
            },
        }));
        vi.doMock("@xterm/addon-fit",() => ({FitAddon:class { fit() {} proposeDimensions() { return {cols:80,rows:24}; } }}));
        vi.doMock("@xterm/addon-unicode11",() => ({Unicode11Addon:class {}}));
        vi.doMock("@xterm/addon-web-links",() => ({WebLinksAddon:class {}}));
        vi.doMock("../../web/app/client",() => ({openTabs:async () => []}));

        try {
            const reads: Array<(v: unknown) => void> = [];
            const {openTerminal} = await import("../../web/terminal/terminal.js");
            const term = openTerminal({project:"p",id:"s1"},{
                request:((a: string) => a === "sessionRead" ? new Promise(res => { reads.push(res); }) : Promise.resolve({})) as App["request"],
                image:() => Promise.resolve({path:"/x"}),
                client:"tab1",
                ended:vi.fn(),
            },true);
            body.append(inPage(term.root));
            term.setVisible(true);
            await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
            reads.shift()!({data:"",cursor:0,end:0,owner:true,lease:1,sequence:0,exited:false,state:"running"});
            await waitUntil(() => expect(term.status().state).toBe("running"));

            // Transient unknown -> known("running") recovers immediately while !drained!
            term.known("unknown");
            expect(term.status().state).toBe("unknown");
            expect(termOptions.disableStdin).toBe(true);
            term.known("running");
            expect(term.status().state).toBe("running");
            expect(termOptions.disableStdin).toBe(false);

            // Transient lost -> live sessionRead recovers state to "running"!
            term.known("lost");
            expect(term.status().state).toBe("lost");
            await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
            reads.shift()!({data:"",cursor:0,end:0,owner:true,lease:1,sequence:0,exited:false,state:"running"});
            await waitUntil(() => expect(term.status().state).toBe("running"));

            // Once drained (exited: true), known("running") MUST NOT revert exited!
            await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
            reads.shift()!({data:"",cursor:0,end:0,owner:false,lease:1,sequence:0,exited:true,state:"exited"});
            await waitUntil(() => expect(term.status().state).toBe("exited"));
            term.known("running");
            expect(term.status().state).toBe("exited");
            term.dispose();
        } finally {
            for (const m of ["@xterm/xterm","@xterm/addon-fit","@xterm/addon-unicode11","@xterm/addon-web-links","../../web/app/client"]) vi.doUnmock(m);
        }
    });

    it("live #2 & #3: look() resets pointing mode on screen switch/hide and ask(q) does not steal focus from words composer", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        let viewHooks: Record<string,(...a: unknown[]) => void> | undefined;
        vi.doMock("../../web/live/view",() => ({
            openView:(_app: unknown, _of: unknown, _id: string, _canvas: unknown, hooks: Record<string,(...a: unknown[]) => void>) => {
                viewHooks = hooks;
                return {send:vi.fn(),stop:vi.fn(),inspect:async () => null};
            },
        }));
        const screens = [{id:"sc1",kind:"web",title:"앱1",address:"http://1"},{id:"sc2",kind:"web",title:"앱2",address:"http://2"}];
        const app: App = {
            request:vi.fn(async (action: string) => action === "liveList" ? {screens} : {}) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        setPage({
            app,
            store:{on:() => () => undefined,sessions:() => [{id:"s1",project:"p",title:"S1",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}}],session:() => undefined},
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/live/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p",session:"s1"});
        panel.setVisible(true);
        await waitUntil(() => expect(viewHooks).toBeDefined());
        viewHooks!.ready({resize:false,inspect:true,width:1280,height:800});

        // live #2: typing in words textarea -> incoming app question MUST NOT steal focus!
        const words = root.querySelector(".live-write")!.querySelector("textarea")!;
        words.focus();
        expect(document.activeElement).toBe(words);
        viewHooks!.question({kind:"confirm",message:"확인할까요?"});
        expect(document.activeElement).toBe(words);
        viewHooks!.question(null);

        // live #2 positive: focus inside surface (.live-keys) -> incoming question DOES move focus into dialog!
        const liveKeys = root.querySelector(".live-keys")!;
        liveKeys.focus();
        viewHooks!.question({kind:"alert",message:"알림"});
        expect(root.querySelector(".live-question")!.contains(document.activeElement)).toBe(true);
        viewHooks!.question(null);

        // live #3: enable pointing mode, then hide & re-show (calls look()) -> pointing mode resets!
        const pointBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "화면에서 고칠 곳 고르기")!;
        (pointBtn as unknown as {click(): void}).click();
        expect(pointBtn.getAttribute("aria-pressed")).toBe("true");
        panel.setVisible(false);
        panel.setVisible(true);
        expect(pointBtn.getAttribute("aria-pressed")).toBe("false");
        panel.dispose();
        vi.doUnmock("../../web/live/view");
    });

    it("files #1: editor-panel adopt() suppresses re-entrant update callback so clean external update does not wipe left focus", async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        let onOpenCb: ((t: {project: string; checkout: string; path: string; from: {project: string}}) => void) | undefined;
        vi.doMock("../../web/files/selection",() => ({
            onOpen:(cb: typeof onOpenCb) => { onOpenCb = cb; return () => undefined; },
            openFile:vi.fn(),
            taken:vi.fn(),
        }));
        const editors = new Map<string,{text: string; update: () => void; replace(s: string): void}>();
        vi.doMock("../../web/editor",() => ({
            edit:(_el: HTMLElement, path: string, initial: string, update: () => void) => {
                const ed = {
                    text:() => ed.cur,
                    cur:initial,
                    replace(next: string) { ed.cur = next; update(); },
                    focus:vi.fn(),
                    dispose:vi.fn(),
                    update,
                };
                editors.set(path,ed as unknown as {text: string; update: () => void; replace(s: string): void});
                return ed;
            },
        }));
        let diskC1 = {mode:420,revision:"r1",text:"clean-v1\n"};
        let releaseLeaveCheck: (() => void) | undefined;
        let holdC1Read = false;
        const app: App = {
            request:vi.fn(async (action: string, params?: {checkout?: string}) => {
                if (action === "fileRead") {
                    if (params?.checkout === "c1") {
                        if (holdC1Read) return new Promise(res => { releaseLeaveCheck = () => res(diskC1); });
                        return diskC1;
                    }
                    return {mode:420,revision:"r2",text:"dirty-v1\n"};
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        let currentScope = {project:"p",checkout:"c1"};
        const projects = [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/c1",state:"ready"},{id:"c2",path:"/p/c2",state:"ready"},{id:"c3",path:"/p/c3",state:"ready"}]}];
        setPage({
            app,
            store:{
                on:() => () => undefined,
                projects:() => projects,
                project:() => projects[0],
                sessions:() => [],
                scope:() => currentScope,
            },
            connection:{reachable:async () => true,online:() => true,onChange:() => () => undefined},
            open:vi.fn(),
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/files/editor-panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p",checkout:"c1"});
        panel.setVisible(true);

        // Open dirty c2/b.ts and clean c1/a.ts, then switch to c3 so c1/a.ts is a non-current doc checked by leave() while c2/b.ts sits in `left` ("열기"):
        currentScope = {project:"p",checkout:"c2"};
        panel.setScope?.({project:"p",checkout:"c2"});
        onOpenCb?.({project:"p",checkout:"c2",path:"b.ts",from:{project:"p",checkout:"c2"}} as never);
        await waitUntil(() => expect(editors.has("b.ts")).toBe(true));
        const edB = editors.get("b.ts") as unknown as {cur: string; update(): void};
        edB.cur = "dirty-edit\n";
        edB.update();
        currentScope = {project:"p",checkout:"c1"};
        panel.setScope?.({project:"p",checkout:"c1"});
        onOpenCb?.({project:"p",checkout:"c1",path:"a.ts",from:{project:"p",checkout:"c1"}} as never);
        await waitUntil(() => expect(editors.has("a.ts")).toBe(true));

        // Switch to c3 with c1's leave() check held, focus c2/b.ts's "열기" button in `left`, then deliver external change on non-current c1/a.ts -> adopt()!
        holdC1Read = true;
        diskC1 = {mode:420,revision:"r2",text:"clean-v2\n"};
        currentScope = {project:"p",checkout:"c3"};
        panel.setScope?.({project:"p",checkout:"c3"});
        await waitUntil(() => expect(releaseLeaveCheck).toBeDefined());
        await waitUntil(() => expect(root.querySelectorAll("button").some(b => b.textContent === "열기")).toBe(true));
        const openLeftBtn = root.querySelectorAll("button").find(b => b.textContent === "열기")!;
        openLeftBtn.focus();
        expect(document.activeElement).toBe(openLeftBtn);

        releaseLeaveCheck!();
        await waitUntil(() => expect((editors.get("a.ts") as unknown as {cur: string}).cur).toBe("clean-v2\n"));
        // Without adopting guard, synchronous update() during replace() on non-current c1/a.ts transiently puts a.ts into `left` -> rebuilds `left` -> detaches/steals focus from openLeftBtn!
        expect(openLeftBtn.isConnected).toBe(true);
        expect(document.activeElement).toBe(openLeftBtn);
        panel.dispose();
        vi.doUnmock("../../web/files/selection");
        vi.doUnmock("../../web/editor");
    });

    it("git #1: openSheet makes fields inert and ignores change/look while run() is busy, and remotes says() prefers preview.facts.target", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {openSheet} = await import("../../web/git/sheet.js");
        let previewCalls = 0;
        let rejectRun!: (e: unknown) => void;
        let triggerChange!: () => void;
        const inp = document.createElement("input");
        openSheet({
            about:"test-sheet",
            preview:async () => { previewCalls++; return {ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{target:"origin/main",commitCount:1}}; },
            run:async () => new Promise((_,rej) => { rejectRun = rej; }),
            after:async () => undefined,
            failed:vi.fn(),
        } as unknown as Parameters<typeof openSheet>[0],{
            title:"Push",
            action:"Push",
            request:() => ({kind:"push",remote:"origin",target:"main"}),
            fields:onChange => { triggerChange = onChange; return [inp]; },
        });

        await waitUntil(() => expect(previewCalls).toBe(1));
        const goBtn = body.querySelectorAll("button").find(b => b.textContent === "Push")!;
        await waitUntil(() => expect(goBtn.getAttribute("aria-disabled")).toBeNull());
        (goBtn as unknown as {click(): void}).click();
        await waitUntil(() => expect(rejectRun).toBeDefined());

        // While run() is busy: field wrapper is inert, and invoking change() must NOT call preview or wipe "실행 중…" status!
        const fieldBox = body.querySelector(".git-sheet-body")!;
        expect((fieldBox as unknown as {inert: boolean}).inert).toBe(true);
        expect(body.textContent).toContain("실행 중");
        triggerChange();
        await new Promise(r => setTimeout(r,200));
        expect(previewCalls).toBe(1);
        expect(body.textContent).toContain("실행 중");

        // After rejection, fieldBox.inert clears back to false!
        rejectRun(new RequestError("git-failed","실패",undefined,{kind:"state"}));
        await waitUntil(() => expect((fieldBox as unknown as {inert: boolean}).inert).toBe(false));

        // git #1 (remotes.ts): says() prefers preview.facts.target (e.g. "upstream/release") over mutated inputs!
        const {Remotes} = await import("../../web/git/remotes.js");
        let askedConfig: {says?: (outcome: unknown, preview?: {facts: Record<string,unknown>}) => {text: string}} | undefined;
        const fakeGit = {
            app:{request:vi.fn(),change:vi.fn(),say:vi.fn(),failed:vi.fn()},
            folder:{
                current:() => ({project:"p",checkout:"c"}),
                isShown:() => true,
            },
            message:{progress:() => () => undefined,show:vi.fn()},
            held:() => undefined,
            tell:vi.fn(),
            ask:vi.fn(async (cfg: typeof askedConfig) => { askedConfig = cfg; }),
        };
        const remotes = new Remotes(fakeGit as never);
        const st = {head:"1".repeat(40),branch:"main",upstream:"origin/main",ahead:1,behind:0,clean:true,staged:[],unstaged:[],untracked:[],conflicts:[]};
        await (remotes as unknown as {send: (...a: unknown[]) => Promise<void>}).send(st,st,{remote:"origin",branch:"main"},{
            refs:{remoteNames:["origin","upstream"],remotes:[{name:"origin/main"}]},
            target:{project:"p",checkout:"c"},
        });
        expect(askedConfig?.says?.({},{facts:{target:"upstream/release",commitCount:2}}).text).toBe("커밋 2개를 upstream/release에 보냈습니다.");
        expect(askedConfig?.says?.({},{facts:{target:"upstream/release"}}).text).toBe("upstream/release에 보냈습니다.");
        expect(askedConfig?.says?.({},undefined).text).toBe("origin/main에 보냈습니다.");
    });
});
