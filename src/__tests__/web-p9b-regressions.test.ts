import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edgeBend, node } from "../dashboard/domain/index.js";
import { RequestError, type App } from "../../web/app/contract.js";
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
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "#000",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("SVGElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn(),key:() => null,length:0});
    const win = Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800});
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
        (el as unknown as {value: string}).value = "";
        (el as unknown as {inert: boolean}).inert = false;
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            let cur: StandInElement | undefined = el;
            while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
            return true;
        };
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () =>
            ({left:0,top:0,right:100,bottom:30,width:100,height:30,x:0,y:0,toJSON:() => ({})}) as DOMRect;
        (el as unknown as {showPopover: () => void}).showPopover = () => { el.setAttribute("data-popover-open","1"); };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => { el.removeAttribute("data-popover-open"); };
        (el as unknown as {getContext: () => null}).getContext = () => null;
        (el as unknown as {clientWidth: number}).clientWidth = 800;
        (el as unknown as {clientHeight: number}).clientHeight = 400;
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = vi.fn();
        (el as unknown as {toggleAttribute: (name: string, force?: boolean) => boolean}).toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        el.focus = () => { (document as unknown as {activeElement: unknown}).activeElement = el; };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(el,ev);
            return res;
        };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => sel.split(",").map(s => s.trim()).some(part => {
            if (part === ":popover-open") return el.getAttribute("data-popover-open") === "1";
            if (part === ".ui-menu:popover-open") return el.className.split(/\s+/).includes("ui-menu") && el.getAttribute("data-popover-open") === "1";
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
            const walk = (n: StandInElement) => { for (const c of n.children) if (c instanceof StandInElement) { if (c.matches(sel)) found.push(c); walk(c); } };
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
    return {body};
}

describe("Pass-9 Wave P9-B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("sessions #4: web/sessions/create.css constrains .source-folder>div grid column and wraps long strong names", () => {
        const css = readFileSync(join(import.meta.dirname,"../../web/sessions/create.css"),"utf8");
        expect(css).toContain(".source-folder>div{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr)}");
        expect(css).toContain(".source-folder strong{font-weight:500;overflow-wrap:anywhere}");
    });

    it("sessions #2: archive.ts uses per-talk open key so clicking a second unarchived talk reaches openTalk instead of silently dropping", async () => {
        const {body} = setupDom();
        const say = vi.fn();
        let releaseStart!: () => void;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "conversationFolders") return {
                    folders:[{
                        path:"/p",project:"p",checkout:"c",
                        talks:[
                            {id:"tA",title:"대화 A",runtime:"claude",at:1,archived:10,environment:"local"},
                            {id:"tB",title:"대화 B",runtime:"claude",at:2,archived:20,environment:"local"},
                        ],
                    }],
                };
                if (action === "conversationArchive") return {};
                if (action === "projectOpen") return {id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]};
                if (action === "environmentReady") return {ready:true};
                if (action === "sessionStart") return new Promise(done => { releaseStart = () => done({session:{id:"sA",project:"p"}}); });
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:(() => () => undefined) as App["onEvents"],
            say,
            tell:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            setTitle:vi.fn(),
            setScope:vi.fn(),
            home:vi.fn(),
        } as unknown as App;
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{
                projects:() => [{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],
                project:() => ({id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}),
                sessions:() => [],
                session:() => undefined,
                view:() => ({project:"p"}),
                visits:() => 0,
                put:vi.fn(),
                add:vi.fn(),
                load:vi.fn(async () => undefined),
                loadSessions:vi.fn(async () => undefined),
                on:() => () => undefined,
            },
            connection:{request:app.request,reachable:async () => true,online:() => true,onChange:() => () => undefined},
            terminal:{client:"c"},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/sessions/archive.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p"});
        panel.setVisible(true);
        await waitUntil(() => expect(root.querySelectorAll("button").filter(b => b.textContent === "보관 해제")).toHaveLength(2));

        // Unarchive top sorted talk (대화 B, newest at=2) -> click toast "열기" (holds sessionStart inside openTalk)
        const clickBtn = (el: StandInElement) => (el as unknown as {click(): void}).click();
        const unarchiveBtns = root.querySelectorAll("button").filter(b => b.textContent === "보관 해제");
        clickBtn(unarchiveBtns[0]);
        await waitUntil(() => expect(body.querySelectorAll("button").some(b => b.textContent === "열기")).toBe(true));
        const openFirst = body.querySelectorAll("button").find(b => b.textContent === "열기")!;
        clickBtn(openFirst);
        await waitUntil(() => expect(releaseStart).toBeDefined());

        // Unarchive second talk (대화 A) -> click toast "열기" while first is starting -> reaches openTalk -> app.say informs user about 대화 A!
        clickBtn(unarchiveBtns[1]);
        await waitUntil(() => expect(body.querySelectorAll("button").filter(b => b.textContent === "열기").length).toBeGreaterThanOrEqual(1));
        const openSecond = body.querySelectorAll("button").filter(b => b.textContent === "열기").at(-1)!;
        clickBtn(openSecond);
        await settle();
        expect(say).toHaveBeenCalledWith(expect.stringContaining("대화 A"));
        releaseStart();
        panel.dispose();
    });

    it("live #3: removing failed screen from liveList closes offline toast and prevents spurious reconnect liveOpen", async () => {
        const {body} = setupDom();
        let screens = [{id:"sc1",kind:"web",title:"앱",address:"http://x"}];
        let connCb: ((s: {online: boolean}) => void) | undefined;
        let eventCb: (() => void) | undefined;
        const closeFailedToast = vi.fn();
        let liveOpens = 0;
        const app: App = {
            request:vi.fn(async (action: string) => {
                if (action === "liveList") return {screens};
                if (action === "liveOpen") {
                    liveOpens++;
                    throw new RequestError("offline","연결 끊김",undefined,{kind:"outside"});
                }
                return {};
            }) as App["request"],
            change:(async c => ({value:await c.run(app.request as never),told:false})) as App["change"],
            onEvents:((_e,fn) => { eventCb = () => fn([],false); return () => undefined; }) as App["onEvents"],
            say:vi.fn(),
            tell:vi.fn(),
            failed:vi.fn((_err,opts?: {onTold?: (close: () => void) => void}) => { opts?.onTold?.(closeFailedToast); }),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        } as unknown as App;
        const {setPage:setLivePage} = await import("../../web/app/page.js");
        setLivePage({
            app,
            store:{on:() => () => undefined,sessions:() => [],session:() => undefined},
            connection:{reachable:async () => true,online:() => false,onChange:(fn: (s: {online: boolean}) => void) => { connCb = fn; return () => undefined; }},
        } as unknown as Parameters<typeof setPage>[0]);

        const {mount} = await import("../../web/live/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p",session:"s1"});
        panel.setVisible(true);
        await waitUntil(() => expect(liveOpens).toBe(1));
        await settle();

        // Screen disappears from liveList -> clears failedOffline and dismisses toast!
        screens = [];
        eventCb?.();
        await waitUntil(() => expect(closeFailedToast).toHaveBeenCalledTimes(1));

        // Reconnect online -> must NOT fire a spurious liveOpen!
        connCb?.({online:true});
        await settle();
        expect(liveOpens).toBe(1);
        panel.dispose();
    });

    it("terminal #1 & #2: clearUnsent clears typing/onSent on forgo, inherit revoke, exited & not-found, and stale watchPaste clears cleanly", async () => {
        const {body} = setupDom();
        let onDataCb: ((data: string) => void) | undefined;
        vi.stubGlobal("IntersectionObserver",class {
            constructor(private cb: (entries: {isIntersecting: boolean}[]) => void) {}
            observe() { this.cb([{isIntersecting:true}]); }
            disconnect() {}
        });
        Object.assign(document,{hasFocus:() => true});
        vi.doMock("@xterm/xterm",() => ({
            Terminal:class {
                cols = 80;
                rows = 24;
                unicode = {activeVersion:"6"};
                options: Record<string,unknown> = {};
                modes = {bracketedPasteMode:false,mouseTrackingMode:"none"};
                parser = {registerCsiHandler:() => ({dispose() {}})};
                buffer = {active:{type:"normal",baseY:0,viewportY:0,length:1,getLine:() => ({translateToString:() => ""})}};
                element = document.createElement("div");
                loadAddon() {}
                open(host: HTMLElement) {
                    const scr = document.createElement("div");
                    scr.className = "xterm-screen";
                    this.element.append(scr);
                    host.append(this.element);
                }
                onData(fn: (d: string) => void) { onDataCb = fn; return {dispose() {}}; }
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
        vi.doMock("../../web/app/client",() => ({openTabs:async () => ["other-tab"]}));

        let readHandler!: () => Promise<unknown>;
        const onSent = vi.fn();
        const {openTerminal} = await import("../../web/terminal/terminal.js");

        // Sub-case A: forgo() on hide clears unsent and notifies onSent!
        let releaseRead!: (v: unknown) => void;
        readHandler = () => new Promise(res => { releaseRead = res; });
        const term1 = openTerminal({project:"p",id:"s1"},{
            request:((a: string) => a === "sessionRead" ? readHandler() : Promise.resolve({})) as App["request"],
            image:() => Promise.resolve({path:"/x"}),
            client:"tab1",
            ended:vi.fn(),
        },true);
        body.append(inPage(term1.root));
        term1.onSent(onSent);
        term1.setVisible(true);
        onDataCb?.("ls");
        expect(term1.begun()).toBe(true);
        term1.setVisible(false);
        expect(term1.begun()).toBe(false);
        expect(onSent).toHaveBeenCalledTimes(1);
        term1.dispose();
        releaseRead({data:"",cursor:0,end:0,owner:false,lease:1,sequence:0,exited:true,state:"exited"});

        // Sub-case B: inherit() refusal (non-owner) clears unsent + notifies onSent; also watchPaste clears on owner:true and exited!
        onSent.mockClear();
        const reads: Array<(v: unknown) => void> = [];
        const term2 = openTerminal({project:"p",id:"s2"},{
            request:((a: string) => {
                if (a === "sessionRead") return new Promise(res => { reads.push(res); });
                if (a === "sessionClaim") return Promise.reject(new RequestError("not-owner","other",undefined,{kind:"state"}));
                return Promise.resolve({});
            }) as App["request"],
            image:() => Promise.resolve({path:"/x"}),
            client:"tab1",
            ended:vi.fn(),
        },true);
        body.append(inPage(term2.root));
        term2.onSent(onSent);
        term2.setVisible(true);
        onDataCb?.("early-key");
        expect(term2.begun()).toBe(true);
        // First read says owner:false -> inherit() runs, sees other-tab -> revokes & clears unsent!
        await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
        reads.shift()!({data:"$ ",cursor:2,end:2,owner:false,lease:1,sequence:0,exited:false,state:"running",ownerClient:"other-tab"});
        await waitUntil(() => expect(term2.begun()).toBe(false));
        expect(onSent).toHaveBeenCalled();

        // Trigger watchPaste on running owner:false, then restore owner:true -> watchPaste clears!
        const pasteEv = Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{getData:() => "hi",items:[]}});
        inPage(term2.root).dispatchEvent(pasteEv);
        expect(term2.status().note?.text).toContain("붙여넣을 수 있습니다");
        await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
        reads.shift()!({data:"",cursor:2,end:2,owner:true,lease:2,sequence:0,exited:false,state:"running"});
        await waitUntil(() => expect(term2.status().note).toBeUndefined());

        // Lose ownership, trigger watchPaste, then exit -> stale watchPaste clears; fresh paste on exited STILL shows watchPaste!
        await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
        reads.shift()!({data:"",cursor:2,end:2,owner:false,lease:2,sequence:0,exited:false,state:"running"});
        await waitUntil(() => expect(term2.status().owner).toBe(false));
        inPage(term2.root).dispatchEvent(Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{getData:() => "hi",items:[]}}));
        expect(term2.status().note?.text).toContain("붙여넣을 수 있습니다");
        await waitUntil(() => expect(reads.length).toBeGreaterThanOrEqual(1));
        reads.shift()!({data:"",cursor:2,end:2,owner:false,lease:2,sequence:0,exited:true,state:"exited"});
        await waitUntil(() => expect(term2.status().state).toBe("exited"));
        expect(term2.status().note).toBeUndefined();
        // Fresh paste on already-exited terminal still surfaces watchPaste!
        inPage(term2.root).dispatchEvent(Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{getData:() => "hi",items:[]}}));
        expect(term2.status().note?.text).toContain("붙여넣을 수 있습니다");
        term2.dispose();

        // Sub-case C: exited sessionRead with active unsent clears unsent and notifies onSent!
        onSent.mockClear();
        const readsC: Array<(v: unknown) => void> = [];
        const term3 = openTerminal({project:"p",id:"s3"},{
            request:((a: string) => a === "sessionRead" ? new Promise(res => { readsC.push(res); }) : Promise.resolve({})) as App["request"],
            image:() => Promise.resolve({path:"/x"}),
            client:"tab1",
            ended:vi.fn(),
        },true);
        body.append(inPage(term3.root));
        term3.onSent(onSent);
        term3.setVisible(true);
        onDataCb?.("typed-before-exit");
        expect(term3.begun()).toBe(true);
        await waitUntil(() => expect(readsC.length).toBeGreaterThanOrEqual(1));
        readsC.shift()!({data:"",cursor:0,end:0,owner:false,lease:1,sequence:0,exited:true,state:"exited"});
        await waitUntil(() => expect(term3.begun()).toBe(false));
        expect(onSent).toHaveBeenCalledTimes(1);
        term3.dispose();

        // Sub-case D: not-found sessionRead error with active unsent clears unsent and notifies onSent!
        onSent.mockClear();
        const rejectD: Array<(e: unknown) => void> = [];
        const term4 = openTerminal({project:"p",id:"s4"},{
            request:((a: string) => a === "sessionRead" ? new Promise((_res,rej) => { rejectD.push(rej); }) : Promise.resolve({})) as App["request"],
            image:() => Promise.resolve({path:"/x"}),
            client:"tab1",
            ended:vi.fn(),
        },true);
        body.append(inPage(term4.root));
        term4.onSent(onSent);
        term4.setVisible(true);
        onDataCb?.("typed-before-notfound");
        expect(term4.begun()).toBe(true);
        await waitUntil(() => expect(rejectD.length).toBeGreaterThanOrEqual(1));
        rejectD.shift()!(new RequestError("not-found","없음",undefined,{kind:"state"}));
        await waitUntil(() => expect(term4.begun()).toBe(false));
        expect(onSent).toHaveBeenCalledTimes(1);
        term4.dispose();
    });

    it("git #1: Review.follow() preserves destination folder typing draft when keeping source folder note", async () => {
        const {body} = setupDom();
        const placeTwo = {version:"work",path:"a.txt",line:1,removed:false,code:"line1"};
        const placeOne = {version:"work",path:"b.txt",line:2,removed:false,code:"line2"};
        const leftItems = new Map<string,unknown[]>([
            ["review two",[{notes:[],typing:{...placeTwo,words:"two draft"}}]],
        ]);
        vi.doMock("../../web/app/written",() => ({
            keep:vi.fn(),
            leave:vi.fn(),
            take:(k: string) => { const v = leftItems.get(k) ?? []; leftItems.delete(k); return v; },
            onLeft:() => () => undefined,
            claim:async () => undefined,
            fetched:async () => [],
            isSafe:() => false,
            settled:async () => undefined,
        }));
        let activeFolder = "one";
        const {Review} = await import("../../web/git/review.js");
        const fakeGit = {
            app:{
                request:vi.fn(async () => ({session:{id:"s1",receives:true},others:[]})),
                change:vi.fn(),
                say:vi.fn(),
                failed:vi.fn(),
                onEvents:() => () => undefined,
            },
            folder:{
                get checkout() { return activeFolder; },
                get key() { return "p/" + activeFolder; },
                get scope() { return {project:"p",checkout:activeFolder}; },
                status:{head:"1".repeat(40)},
                repositories:[{checkout:"one",name:"one",path:"/one"},{checkout:"two",name:"two",path:"/two"}],
                name:() => activeFolder,
                path:() => "/" + activeFolder,
                read:vi.fn(),
            },
            scope:{project:"p",session:"s1"},
            message:{say:vi.fn(),done:vi.fn()},
            diff:{paint:vi.fn(),notes:vi.fn()},
            compare:{focus:vi.fn(),mark:vi.fn()},
            held:(fn: () => void) => fn(),
            choices:{now:() => () => true,change:vi.fn()},
        };
        const review = new Review(fakeGit as never);
        body.append(inPage(review.root));

        // On folder "one", open a remark and type "one note" (while folder "two" already has a restored typing draft!)
        review.write(placeOne);
        const ta = review.root.querySelector("textarea") as unknown as StandInElement & {value: string};
        ta.value = "one note";
        ta.dispatchEvent(new Event("input"));

        // Switch to folder "two" -> follow() keeps "one note" via keep(false), draw() -> resume() restores "two draft", and follow() MUST NOT wipe it!
        activeFolder = "two";
        review.follow();
        expect(ta.value).toBe("two draft");
        expect(review.dirty).toBe(true);
        // Switching back to "one" confirms "one note" was saved as a remark on folder "one":
        activeFolder = "one";
        review.follow();
        expect(review.root.textContent).toContain("one note");
    });

    it("git #2: drawLabels ignores single click (detail < 2) and opens branch on double click (detail >= 2)", async () => {
        setupDom();
        const openSpy = vi.fn();
        const item = {kind:"head" as const,name:"feat"};
        const fakeGit = {
            folder:{refs:{remoteNames:[]}},
            branches:{find:vi.fn(() => item),open:openSpy,menu:vi.fn()},
            drag:{join:vi.fn()},
            choices:{now:() => () => true,change:vi.fn()},
            menu:vi.fn(),
        };
        const {drawLabels} = await import("../../web/git/labels.js");
        const [badge] = drawLabels(fakeGit as never,[{kind:"head",name:"feat",current:false}],3);

        const single = Object.assign(new Event("click",{bubbles:true,cancelable:true}),{detail:1});
        const stop1 = vi.spyOn(single,"stopPropagation");
        badge.dispatchEvent(single);
        expect(stop1).not.toHaveBeenCalled();
        expect(openSpy).not.toHaveBeenCalled();

        const dbl = Object.assign(new Event("click",{bubbles:true,cancelable:true}),{detail:2});
        const stop2 = vi.spyOn(dbl,"stopPropagation");
        badge.dispatchEvent(dbl);
        expect(stop2).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(item);
    });

    it("graph #3: right-to-left cross-column talks edge keeps control points inside inter-column gap instead of hooking into target box", async () => {
        setupDom();
        const {drawGraph} = await import("../../web/graph/draw.js");
        const baseSession = {project:"p",state:"running" as const,runtime:"claude",completed:false,external:false};
        const {svg,drawing} = drawGraph({
            checkouts:[
                {id:"c1",project:"p",name:"one",path:"/p/one"},
                {id:"c2",project:"p",name:"two",path:"/p/two"},
            ],
            sessions:[
                {...baseSession,id:"s-left",title:"왼쪽"},
                {...baseSession,id:"s-right",title:"오른쪽"},
                {...baseSession,id:"s-same",title:"같은열"},
            ],
            edges:[
                {kind:"uses",from:"s-left",to:"c1"},
                {kind:"uses",from:"s-right",to:"c2"},
                {kind:"uses",from:"s-same",to:"c1"},
                {kind:"created",from:"s-left",to:"s-right"},
                {kind:"talks",from:"s-right",to:"s-left"},
                {kind:"talks",from:"s-left",to:"s-same"},
            ],
        },{kinds:new Set(["created","talks","uses"]),hideEnded:false,search:"",projects:new Map([["p","가게"]])});
        const rtlEdge = drawing.edges.find(e => e.from.id === "s-right" && e.to.id === "s-left")!;
        expect(rtlEdge.to.x + node.width).toBeLessThanOrEqual(rtlEdge.from.x);

        const paths = inPage(svg).querySelectorAll("path");
        const rtlPath = paths.find(p => p.getAttribute("data-from") === "s-right" && p.getAttribute("data-to") === "s-left")!;
        const match = /^M([\d.-]+) ([\d.-]+)C([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)$/.exec(rtlPath.getAttribute("d") ?? "");
        expect(match).not.toBeNull();
        const [,x1, ,cp1x, ,cp2x, ,x2] = match!.map(Number);
        expect(x1).toBe(rtlEdge.from.x);
        expect(x2).toBe(rtlEdge.to.x + node.width);
        expect(cp1x).toBeGreaterThanOrEqual(x2);
        expect(cp1x).toBeLessThanOrEqual(x1);
        expect(cp2x).toBeGreaterThanOrEqual(x2);
        expect(cp2x).toBeLessThanOrEqual(x1);

        // Same-column talks edge still bows left by -edgeBend:
        const sameEdge = drawing.edges.find(e => e.from.id === "s-left" && e.to.id === "s-same")!;
        const samePath = paths.find(p => p.getAttribute("data-from") === "s-left" && p.getAttribute("data-to") === "s-same")!;
        const sameMatch = /^M([\d.-]+) ([\d.-]+)C([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)$/.exec(samePath.getAttribute("d") ?? "");
        expect(sameMatch).not.toBeNull();
        expect(Number(sameMatch![3])).toBe(sameEdge.from.x - edgeBend);
        expect(Number(sameMatch![5])).toBe(sameEdge.to.x - edgeBend);
    });

    it("git #4: History.reset() and History.clear() clear capped flag and 30만 tooltip on search input", async () => {
        const {body} = setupDom();
        const say = vi.fn();
        let nextGraph: {graph: string; total: number; capped: boolean; from: number; rows: unknown[]} = {
            graph:"g1",total:1,capped:true,from:0,rows:[],
        };
        const fakeGit = {
            folder:{
                read:vi.fn(async (action: string) => action === "gitGraph" ? nextGraph : {}),
                status:{head:"1".repeat(40)},
                kinds:new Map(),
                refs:{remoteNames:[]},
                scope:{project:"p",checkout:"c1"},
                key:"p/c1",
            },
            attempt:async (_name: string, fn: (current: () => boolean) => Promise<void>) => { await fn(() => true); return true; },
            choices:{now:() => () => true,change:vi.fn()},
            message:{say,done:vi.fn()},
            detail:{choose:vi.fn(),leave:vi.fn()},
            branches:{find:vi.fn(),open:vi.fn(),menu:vi.fn()},
            drag:{join:vi.fn()},
            menu:vi.fn(),
            held:(fn: () => void) => fn(),
            full:true,
            main:document.createElement("div"),
            scope:{project:"p"},
        };
        const {History} = await import("../../web/git/history.js");
        const history = new History(fakeGit as never);
        body.append(inPage(history.root));
        const search = inPage(history.root).querySelector("input")!;

        await history.look(true,new Set());
        expect(search.dataset.tip).toContain("30만");

        history.reset();
        expect(search.dataset.tip).toBeUndefined();

        nextGraph = {graph:"g2",total:1,capped:true,from:0,rows:[]};
        await history.look(true,new Set());
        expect(search.dataset.tip).toContain("30만");

        history.clear();
        expect(search.dataset.tip).toBeUndefined();
    });
});
