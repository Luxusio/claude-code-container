import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Catalog } from "../../web/dashboard/widgets.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = (ms = 35) => new Promise(r => setTimeout(r,ms));
const ev = (type: string, extra: Partial<ServerEvent> = {}): ServerEvent => ({sequence:1,at:Date.now(),type,...extra});
const click = (el: StandInElement) => (el as unknown as HTMLElement).click();

function setupDom() {
    standInPage();
    Object.assign(globalThis,{CSS:{escape:(s: string) => s}});
    const body = inPage(document.body);
    const docEvents = new EventTarget();
    const winTarget = new EventTarget();
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                for (let cur: StandInElement | undefined = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent) {
                    if (cur === body) return true;
                }
                return false;
            },
            set() { /* derived */ },
            configurable:true,
        });
        const origRemove = el.remove.bind(el);
        el.remove = () => {
            const hadActive = el.contains(document.activeElement);
            origRemove();
            (el as unknown as {parent?: StandInElement}).parent = undefined;
            if (hadActive) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        const origReplace = el.replaceChildren.bind(el);
        el.replaceChildren = (...nodes: (StandInElement | string)[]) => {
            const hadActive = el.contains(document.activeElement);
            for (const old of el.children) if (typeof old !== "string" && !nodes.includes(old)) (old as unknown as {parent?: StandInElement}).parent = undefined;
            origReplace(...nodes);
            if (hadActive && !el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        (el as unknown as {replaceWith: (...nodes: (StandInElement | string)[]) => void}).replaceWith = (...nodes) => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (!p) return;
            const i = p.children.indexOf(el);
            if (i < 0) return;
            const hadActive = el.contains(document.activeElement);
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = p;
            (el as unknown as {parent?: StandInElement}).parent = undefined;
            p.children.splice(i,1,...nodes);
            if (hadActive && !p.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        const styleProps = new Map<string,string>();
        el.style = Object.assign(el.style,{
            setProperty:(k: string, v: string) => { styleProps.set(k,v); },
            getPropertyValue:(k: string) => styleProps.get(k) ?? "",
            removeProperty:(k: string) => { styleProps.delete(k); },
            cssText:"",display:"",opacity:"",left:"",top:"",width:"",height:"",
        });
        let hiddenVal = el.hidden;
        Object.defineProperty(el,"hidden",{
            get() { return hiddenVal; },
            set(next: boolean) {
                hiddenVal = Boolean(next);
                if (hiddenVal && el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
            },
            configurable:true,
        });
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:400,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1,validity:{badInput:false}});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => {
            const e = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(e);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!e.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:400,bottom:300,width:400,height:300,x:0,y:0,toJSON:() => ({})});
        (el as unknown as {getContext: () => {clearRect: () => void; drawImage: () => void}}).getContext = () => ({clearRect:() => undefined,drawImage:() => undefined});
        (el as unknown as {animate: () => {onfinish: null; cancel: () => void}}).animate = () => ({onfinish:null,cancel:() => undefined});
        (el as unknown as {getAnimations: () => unknown[]}).getAnimations = () => [];
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (e: Event) => {
            if (!e.target) Object.defineProperty(e,"target",{value:el,configurable:true});
            let cur: StandInElement | undefined = el;
            let orig = true;
            while (cur) {
                Object.defineProperty(e,"currentTarget",{value:cur,configurable:true});
                const res = cur === el ? origDispatch(e) : EventTarget.prototype.dispatchEvent.call(cur,e);
                if (cur === el) orig = res;
                const prop = (cur as unknown as Record<string,unknown>)["on" + e.type];
                if (typeof prop === "function") (prop as (x: Event) => void)(e);
                if (!e.bubbles || (e as {cancelBubble?: boolean}).cancelBubble) break;
                cur = (cur as unknown as {parent?: StandInElement}).parent;
            }
            return orig;
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => {
            if (sel === ":popover-open") return (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            if (sel === ":modal") return el.tag === "dialog" && (el as unknown as {open?: boolean}).open === true;
            if (sel === "[hidden]") return el.hidden;
            if (sel.includes("input:not(")) return el.tag === "input" && !["checkbox","radio","file"].includes((el as unknown as {type?: string}).type ?? "") || el.tag === "textarea" || el.tag === "select";
            return origMatches(sel);
        };
        const origClosest = el.closest.bind(el);
        el.closest = (sel: string) => {
            if (sel === ".ui-menu:popover-open") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.className.split(" ").includes("ui-menu") && (cur as unknown as {_popoverOpen?: boolean})._popoverOpen === true) return cur;
                }
                return null;
            }
            if (sel === "[hidden]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.hidden) return cur;
                }
                return null;
            }
            if (sel.includes(",")) {
                const parts = sel.split(",").map(s => s.trim());
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (parts.some(p => p.startsWith(".") ? cur!.className.split(" ").includes(p.slice(1)) : p === "[data-key]" ? cur!.dataset.key !== undefined : cur!.tag === p)) return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".ui-select") return el.all.filter(c => c.className.split(" ").includes("ui-select"));
            if (sel === '[role="menuitem"]') return el.all.filter(c => c.getAttribute("role") === "menuitem");
            if (sel.startsWith('[data-block="') && sel.endsWith('"] .auto-face')) {
                const id = sel.slice('[data-block="'.length,-'"] .auto-face'.length);
                const blk = el.all.find(c => c.dataset.block === id);
                return blk ? blk.all.filter(c => c.className.split(" ").includes("auto-face")) : [];
            }
            if (sel.startsWith('[data-block="') && sel.endsWith('"]')) {
                const id = sel.slice('[data-block="'.length,-2);
                return el.all.filter(c => c.dataset.block === id);
            }
            if (sel.startsWith('[data-key="') && sel.endsWith('"]')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith(".") && !sel.includes(" ") && !sel.includes(":") && !sel.includes("[")) return el.all.filter(c => c.className.split(" ").includes(sel.slice(1)));
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open",oldState:"closed"});
            el.dispatchEvent(before);
            if (before.defaultPrevented) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (!(el as unknown as {_popoverOpen?: boolean})._popoverOpen) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed",oldState:"open"}));
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        };
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names().filter(n => !more.includes(n)),...more].join(" "); },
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
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            if (!el.isConnected) return false;
            for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                if (cur.hidden) return false;
            }
            return true;
        };
        return el;
    };
    enhance(body);
    const origCreate = document.createElement.bind(document);
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(origCreate(tag) as unknown as StandInElement),
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLIFrameElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("EventTarget",EventTarget);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("location",{origin:"http://127.0.0.1:4321",pathname:"/secret"});
    vi.stubGlobal("history",{state:{},replaceState:vi.fn()});
    vi.stubGlobal("matchMedia",() => ({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
    vi.stubGlobal("window",{
        innerWidth:1200,innerHeight:800,
        open:vi.fn(),
        addEventListener:winTarget.addEventListener.bind(winTarget),
        removeEventListener:winTarget.removeEventListener.bind(winTarget),
        dispatchEvent:winTarget.dispatchEvent.bind(winTarget),
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    });
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    return {body,winTarget};
}

function deferred<T>() {
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((res,rej) => { resolve = res; reject = rej; });
    return {promise,resolve,reject};
}

function matchesTopic(topics: string[], type: string) {
    return topics.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)));
}

function makeApp(handler: (action: string, params: Record<string,unknown>, signal?: AbortSignal) => Promise<unknown> | unknown) {
    const subs = new Set<{topics: string[]; fn: (events: ServerEvent[], gap: boolean) => void}>();
    const calls: {action: string; params: Record<string,unknown>}[] = [];
    const failed = vi.fn();
    const say = vi.fn();
    const open = vi.fn();
    const select = vi.fn();
    const confirm = vi.fn(async () => true);
    const request = async <T>(action: string, params: object = {}, signal?: AbortSignal): Promise<T> => {
        calls.push({action,params:params as Record<string,unknown>});
        return await handler(action,params as Record<string,unknown>,signal) as T;
    };
    const change: App["change"] = async ({about,shown,done,run}) => {
        try {
            const value = await run(request);
            const off = shown && !shown();
            const words = off ? done(value) : undefined;
            if (off && words) say(typeof words === "string" ? about + ": " + words : about + ": " + words.text);
            return {value,told:Boolean(off && words)};
        } catch (error) {
            if (shown && !shown()) {
                failed(error,{about});
                const {markTold} = await import("../../web/app/errors.js");
                markTold(error);
            }
            throw error;
        }
    };
    const app: App = {
        request,change,failed,say,open,select,confirm,
        onEvents(topics,fn) {
            const sub = {topics,fn};
            subs.add(sub);
            return () => { subs.delete(sub); };
        },
    };
    const emit = (type: string, data?: Record<string,unknown>, gap = false) => {
        const item = ev(type,data ? {data} : {});
        for (const sub of [...subs]) if (gap || matchesTopic(sub.topics,type)) sub.fn([item],gap);
    };
    return {app,calls,failed,say,open,select,confirm,emit};
}

describe("Pass 25 regressions (system, live, environments, integrations, automation, assistant, applet, boards, dashboard)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("Sys #1: 링크 복사 announces into its own status span without wiping active error notice, blocking sessions, or wrongOffline",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never,connection:{online:() => true,onChange:() => () => undefined}} as never);
        let clipShouldFail = false;
        vi.stubGlobal("navigator",{clipboard:{writeText:vi.fn(async () => { if (clipShouldFail) throw new Error("denied"); })}});

        let srvId = "srv-1";
        const {app,emit} = makeApp(action => {
            if (action === "systemState") return {id:srvId,release:"1.0.0",startedAt:1,now:2,pid:10,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[{id:"s1",project:"p1",projectName:"가게",title:"작업"}],ended:0,login:"off",update:{version:"2.0.0"}};
            if (action === "systemRestart") return Promise.reject(new RequestError("held","새 버전은 실행 중인 세션에 다시 연결할 수 없습니다.",{sessions:[{id:"s1",project:"p1",projectName:"가게",title:"작업"}]},{kind:"state"}));
            return {};
        });
        const {mount} = await import("../../web/system/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(50);

        // Trigger held restart notice + blocking sessions list
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "다시 시작해서 적용")!);
        await settle(50);
        const wrongEl = root.querySelector(".sys-wrong")!;
        expect(wrongEl.textContent).toContain("다시 연결할 수 없습니다");

        // Click 링크 복사 (success) -> dedicated copied status updated while wrong notice & blocking sessions stay intact!
        const copyBtn = root.all.find(e => e.tag === "button" && e.textContent.trim() === "링크 복사")!;
        click(copyBtn);
        await settle(30);
        const copiedSpan = root.querySelector(".sys-line")!.all.find(e => e.getAttribute("role") === "status")!;
        expect(copiedSpan.textContent).toContain("링크를 복사했습니다");
        expect(wrongEl.textContent).toContain("다시 연결할 수 없습니다");

        // Click 링크 복사 (failure) -> dedicated copied status updated while wrong notice stays intact!
        clipShouldFail = true;
        click(copyBtn);
        await settle(30);
        expect(copiedSpan.textContent).toContain("복사하지 못했습니다");
        expect(wrongEl.textContent).toContain("다시 연결할 수 없습니다");

        // Server restarts to new state.id -> clears copied status cleanly!
        srvId = "srv-2";
        emit("system.update",{});
        await settle(260);
        expect(copiedSpan.textContent).toBe("");
        panel.dispose();
    });

    it("Live #1: late messageSend keeps picked spot when user edited a follow-up draft against the same spot",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({
            store:{sessions:() => [{id:"s1",project:"p1",title:"에이전트",state:"running",source:"ccc",refs:{runtime:"claude"}}],on:() => () => undefined},
            connection:{online:() => true,onChange:() => () => undefined},
        } as never);
        const reads: ReturnType<typeof deferred<unknown>>[] = [];
        let msgDef = deferred<unknown>();
        const {app} = makeApp((action,_params,signal) => {
            if (action === "liveList") return {screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]};
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") {
                const d = deferred<unknown>();
                reads.push(d);
                signal?.addEventListener("abort",() => d.resolve({items:[]}),{once:true});
                return d.promise;
            }
            if (action === "liveInput") return {};
            if (action === "messageSend") return msgDef.promise;
            return {};
        });
        const {mount} = await import("../../web/live/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",session:"s1"});
        panel.setVisible(true);
        await settle(50);
        reads[0].resolve({items:[{number:1,event:{type:"ready",kind:"web",width:400,height:300,resize:true,inspect:true}}]});
        await settle(50);

        const screen = root.querySelector(".live-screen")!;
        const mark = root.querySelector(".live-mark")!;
        const chip = root.querySelector(".live-chip")!;
        const words = root.querySelector(".live-write")!.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        click(root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "화면에서 고칠 곳 고르기")!);
        screen.dispatchEvent(Object.assign(new Event("pointerdown",{bubbles:true,cancelable:true}),{button:0,pointerId:1,pointerType:"mouse",clientX:100,clientY:100}));
        await settle(20);
        expect(mark.hidden).toBe(false);
        expect(chip.hidden).toBe(false);

        // Send "첫째 수정" -> edit follow-up "색도 바꿔 줘" while in flight -> resolve -> chip & mark MUST stay!
        words.value = "첫째 수정";
        words.dispatchEvent(new Event("input",{bubbles:true}));
        const sendBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "보내기")!;
        click(sendBtn);
        await settle(20);
        words.value = "색도 바꿔 줘";
        words.dispatchEvent(new Event("input",{bubbles:true}));
        msgDef.resolve({});
        await settle(50);
        expect(words.value).toBe("색도 바꿔 줘");
        expect(chip.hidden).toBe(false);
        expect(mark.hidden).toBe(false);

        // Send follow-up without editing -> clears draft AND clears chip/mark!
        msgDef = deferred();
        click(sendBtn);
        await settle(20);
        msgDef.resolve({});
        await settle(50);
        expect(words.value).toBe("");
        expect(chip.hidden).toBe(true);
        expect(mark.hidden).toBe(true);
        panel.dispose();
    });

    it("Env #1 & #2: aborted allowSocket(true) and leftRow stop dialogs still report errors via global toast instead of silent drop",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        let listData = {
            environments:[{id:"docker",label:"Docker 컨테이너",isolated:true,available:true}],
            profiles:["default","work"],
            standard:{environment:"docker",profile:"default"},
            project:null as null | {environment: string; profile?: string | null},
            effective:{environment:"docker",profile:"default"},
            engine:{ready:true,state:"ready"},
        };
        const sockDef = deferred<unknown>();
        const leftDef = deferred<unknown>();
        const {app,failed,emit} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},{id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}]};
            if (action === "environmentList") return structuredClone(listData);
            if (action === "environmentState") return {profile:listData.effective.profile,container:{state:"running",id:"ct1",kept:false},sessions:[],operation:null,newSocket:false,socketAlways:false,folders:[],notes:[]};
            if (action === "environmentLeft") return {containers:[{name:"left-1",path:"/gone",profile:"default",container:{state:"running",id:"lc1",kept:false},sessions:[],operation:null}]};
            if (action === "environmentSocket") return sockDef.promise;
            if (action === "environmentStopLeft") return leftDef.promise;
            return {};
        });
        const {mount} = await import("../../web/environments/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await settle(80);

        // Env #1: Submit allowSocket(true) -> standard.profile changes mid-submit (aborts dialog signal) -> reject environmentSocket -> app.failed MUST fire!
        const sw = root.all.find(e => e.tag === "input" && e.getAttribute("role") === "switch") as unknown as HTMLInputElement & StandInElement;
        sw.checked = true;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(30);
        const dlg1 = body.querySelectorAll("dialog:modal")[0]!;
        dlg1.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(20);
        listData = {...listData,standard:{environment:"docker",profile:"work"},effective:{environment:"docker",profile:"work"}};
        emit("environment.chosen",{});
        await settle(260);
        const failsBeforeSock = failed.mock.calls.length;
        sockDef.reject(new RequestError("unconfirmed","확인 안 됨",undefined,{kind:"unsure"}));
        await settle(50);
        expect(failed.mock.calls.length).toBe(failsBeforeSock + 1);

        // Env #2: Submit leftRow 중지 -> setScope moves to p2 (aborts dialog signal while onScreen() stays true) -> reject environmentStopLeft -> app.failed MUST fire!
        click(root.querySelector('[data-key="left-stop-left-1"]')!);
        await settle(30);
        const dlg2 = body.querySelectorAll("dialog:modal")[0]!;
        dlg2.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(20);
        panel.setScope?.({project:"p2"});
        await settle(40);
        const failsBeforeLeft = failed.mock.calls.length;
        leftDef.reject(new RequestError("busy","작업 중",undefined,{kind:"state"}));
        await settle(50);
        expect(failed.mock.calls.length).toBe(failsBeforeLeft + 1);
        panel.dispose();
    });

    it("Integ #1 & #2: mapping defers takeOver until draw so focused edits survive rev bumps, and closed-drawer MR toast 상태 확인 reopens & announces",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        const stateData = {
            revision:1,limit:2,kinds:[],
            connections:[{id:"c1",kind:"jira-cloud",name:"Jira1",baseUrl:"https://a.atlassian.net",email:"a@b.c",token:true,tracks:true,settings:{}}],
            watches:[{id:"w1",connection:"c1",query:"project = ONE",everySeconds:300,enabled:true,autoStart:false}],
            mapping:{solutionField:"fixVersions",cycleField:"sprint",runtime:"claude",profile:"default",environment:"docker",prompt:"",solutions:[]},
            records:[{id:"r1",connection:"c1",key:"BUG-25",title:"이슈 25",state:"started",at:10,plan:{project:"p1",repositories:[]},checkouts:[{checkout:"co1",repository:"repo1",branch:"feat",base:"main"}]}],
        };
        let mrAnswer: unknown = {repositories:[{checkout:"co1",connection:"c1",repository:"repo1",source:"feat",target:"main",kind:"github",requests:[]}]};
        const createDef = deferred<unknown>();
        const {app,failed,say,emit} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
            if (action === "integrationState") return structuredClone(stateData);
            if (action === "integrationIssues") return {issues:[],complete:true};
            if (action === "integrationMergeRequests") return mrAnswer;
            if (action === "integrationMergeCreate") return createDef.promise;
            return {};
        });
        const {mount} = await import("../../web/integrations/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(80);

        // Integ #2: Start PR 만들기 -> close MR drawer mid-flight -> unconfirmed emits global toast with check:look -> invoking check reopens drawer with PR #99 and announces!
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!);
        await settle(50);
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "PR 만들기")!);
        await settle(20);
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!);
        await settle(20);
        const failsBefore = failed.mock.calls.length;
        createDef.reject(new RequestError("unconfirmed","확인 안 됨",undefined,{kind:"unsure"}));
        await settle(50);
        expect(failed.mock.calls.length).toBe(failsBefore + 1);
        const checkFn = failed.mock.calls.at(-1)?.[1]?.check as (() => Promise<void>) | undefined;
        expect(typeof checkFn).toBe("function");
        mrAnswer = {repositories:[{checkout:"co1",connection:"c1",repository:"repo1",source:"feat",target:"main",kind:"github",requests:[{id:"99",url:"https://github.com/a/b/pull/99",state:"open",source:"feat",target:"main"}]}]};
        await checkFn!();
        await settle(50);
        expect(root.textContent).toContain("#99");
        expect(say).toHaveBeenCalledWith(expect.stringContaining("열린 병합 요청이 있습니다."));

        // Integ #1: Focus mapping input at rev 1 (clean) -> remote rev 2 arrives -> type "customField" -> blur -> edit survives & dirty() is true!
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("솔루션 매핑"))!);
        await settle(40);
        const solInput = root.all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "fixVersions") as unknown as HTMLInputElement & StandInElement;
        solInput.focus();
        stateData.revision = 2;
        stateData.mapping.solutionField = "labels";
        emit("integration.changed",{});
        await settle(60);
        solInput.value = "customField";
        solInput.dispatchEvent(new Event("input",{bubbles:true}));
        solInput.blur();
        solInput.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle(50);
        expect(panel.dirty?.()).toBe(true);
        expect((root.all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "customField") as unknown as {value: string})?.value).toBe("customField");
        // Revert to clean -> rev 3 arrives while focused -> blur WITHOUT typing -> cleanly adopts "components"!
        click(root.querySelector('[data-key="undo-mapping"]')!);
        await settle(40);
        const solInput2 = root.all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "labels") as unknown as HTMLInputElement & StandInElement;
        solInput2.focus();
        stateData.revision = 3;
        stateData.mapping.solutionField = "components";
        emit("integration.changed",{});
        await settle(60);
        solInput2.blur();
        solInput2.dispatchEvent(new Event("focusout",{bubbles:true}));
        await settle(50);
        expect(root.all.some(e => e.tag === "input" && (e as unknown as {value: string}).value === "components")).toBe(true);
        panel.dispose();
    });

    it("Auto #1, #2 & #3: blocks/edit see live projects/catalog updates, delete clears dead DOM when list fails, and trigger switch refreshes converted issue.start face",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        let projList = [{id:"p1",name:"가게"}];
        let ops: Record<string,unknown>[] = [
            {id:"issue.start",title:"이슈 시작",effect:"write",input:{type:"object",required:["issue"],properties:{issue:{type:"string",title:"이슈"},connection:{type:"string",title:"연결"}}},output:{}},
            {id:"session.delegate",title:"AI에게 맡기기",effect:"write",input:{type:"object",required:["prompt"],properties:{prompt:{type:"string",title:"맡길 작업"},runtime:{type:"string",title:"도구"},environment:{type:"string",title:"환경"}}},output:{}},
        ];
        let failList = false;
        const issueRule = {
            id:"r1",name:"이슈 자동화",project:"p1",enabled:false,active:undefined,revision:1,problems:[],
            definition:{
                trigger:{type:"issue.assigned",settings:{connection:"c1"}},limit:1,
                steps:[{id:"s1",type:"issue.start",input:{issue:"{{issue.key}}",connection:"c1"}}],
            },
        };
        const {app,emit} = makeApp(action => {
            if (action === "projectList") return {projects:structuredClone(projList)};
            if (action === "automationCatalog") return {codeError:null,events:[],triggers:[{id:"issue.assigned",title:"내게 새 이슈가 배정되면",output:{type:"object",properties:{issue:{type:"object",properties:{key:{type:"string"}}}}},settings:[]},{id:"manual",title:"직접",output:{},settings:[]}],operations:structuredClone(ops)};
            if (action === "pluginAutomations") return {automations:[]};
            if (action === "accountList") return {accounts:[],profiles:[]};
            if (action === "environmentList") return {effective:{environment:"local"}};
            if (action === "automationList") {
                if (failList) return Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
                return {rules:[{id:"r1",name:"이슈 자동화",project:"p1",enabled:false,trigger:"issue.assigned",changed:false,open:0,failed:0}]};
            }
            if (action === "automationRead") return structuredClone(issueRule);
            if (action === "automationChoices") return {checkouts:[],repositories:[],profiles:[],accounts:[]};
            if (action === "automationDelete") return {};
            if (action === "automationRuns") return {runs:[]};
            if (action === "pageOptions") return {defaultTool:"claude"};
            if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
            if (action === "pluginSkills") return {skills:[]};
            return {};
        });
        const {mount} = await import("../../web/automation/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{automation:"r1"});
        panel.setVisible(true);
        await settle(100);

        // Auto #1: Live refresh adds project "본점" and operation "slack.send" -> blocks view sees updated projects & catalog without remount!
        projList = [{id:"p1",name:"가게"},{id:"p2",name:"본점"}];
        ops = [...ops,{id:"slack.send",title:"슬랙 보내기",effect:"write",input:{type:"object",properties:{}},output:{}}];
        emit("plugin.changed",{});
        await settle(400);
        // Click crew block to verify "본점" is offered in live projects!
        click(root.querySelector('[data-block="crew"] .auto-face')!);
        await settle(40);
        const crewSelects = root.querySelector(".auto-body")!.all.filter(e => e.className.split(" ").includes("ui-select"));
        const crewOptionsText = crewSelects.flatMap(s => ((s as unknown as {offered?: {label: string}[]}).offered ?? []).map(o => o.label)).join(" ");
        expect(crewOptionsText).toContain("본점");
        // Click "블록 추가" -> "다른 블록…" to verify live catalog update added "슬랙 보내기"!
        const addBtn = root.all.find(e => e.tag === "button" && e.textContent.trim() === "블록 추가")!;
        click(addBtn);
        await settle(20);
        const addMenu = (addBtn as unknown as {popoverTargetElement?: StandInElement}).popoverTargetElement!;
        const othersItem = addMenu.all.find(e => e.tag === "button" && e.textContent.includes("다른 블록"))!;
        click(othersItem);
        await settle(20);
        const catalogDlg = body.all.find(e => e.tag === "dialog" && e.open);
        expect(catalogDlg?.textContent ?? "").toContain("슬랙 보내기");
        catalogDlg?.close();
        await settle(20);

        // Auto #3: Open "언제" (when) block and switch trigger from issue.assigned -> manual while keeping "언제" open -> step s1 face updates immediately!
        click(root.querySelector('[data-block="when"] .auto-face')!);
        await settle(40);
        const triggerSel = root.querySelector('[data-block="when"]')!.all.find(e => e.className.split(" ").includes("ui-select"))!;
        click(triggerSel);
        click((triggerSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("직접"))!);
        await settle(40);
        const s1Face = root.querySelector('[data-block="s1"] .auto-face')!;
        expect(s1Face.textContent).toContain("AI에게 맡기기");
        expect(s1Face.textContent).toContain("채울 것:");

        // Auto #2: Delete rule when follow-up automationList fails -> dead rule blocks MUST be cleared from .auto-body!
        failList = true;
        const menuBtn = root.all.find(e => e.tag === "button" && e.getAttribute("aria-label") === "자동화 메뉴")!;
        click(menuBtn);
        await settle(20);
        const delItem = (menuBtn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.trim() === "삭제")!;
        click(delItem);
        await settle(80);
        expect(root.querySelector('[data-block="s1"]')).toBeNull();
        expect(root.textContent).toContain("전체 실행 기록");
        panel.dispose();
    });

    it("Asst #1 & Applet #1: assistant dirty() tracks in-flight sending when !isSafe(), and appletRun trims values cleanly at 8000 chars",async () => {
        const {body} = setupDom();
        // Applet #1 schema test: values accepts 8000 trimmed chars with surrounding whitespace and rejects 8001
        const {values:valuesSchema} = await import("../../src/applet/adapters/store.js");
        const parsed = valuesSchema.parse({글:"  " + "a".repeat(8000) + "\n"});
        expect(parsed.글).toBe("a".repeat(8000));
        expect(() => valuesSchema.parse({글:"a".repeat(8001)})).toThrow();

        // Applet #1 widget test: sends trimmed values and clears untrimmed draft (dirty() === false)
        const {mountApplet} = await import("../../web/applet/widget.js");
        const {app:aApp,calls:aCalls} = makeApp(action => {
            if (action === "automationRuns") return {runs:[]};
            if (action === "appletRun") return {run:"run-1"};
            if (action === "inboxList") return {notices:[]};
            return {};
        });
        const aRoot = inPage(document.createElement("div"));
        body.append(aRoot);
        const ap = mountApplet(aRoot as unknown as HTMLElement,aApp,
            {id:"app-25",name:"앱",icon:"spark",project:"p1",runtime:"claude",work:{task:"일"},inputs:[{name:"글",kind:"long"}],rule:"r1",revision:1,at:1,enabled:true},
            {covers:vi.fn(),open:vi.fn(),edit:vi.fn(),remove:vi.fn()});
        ap.setVisible(true);
        await settle(50);
        const ta = aRoot.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        ta.value = "  " + "x".repeat(8000) + "  ";
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        expect(ap.dirty?.()).toBe(true);
        aRoot.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(60);
        const runCall = aCalls.find(c => c.action === "appletRun");
        expect((runCall?.params.values as Record<string,string>)?.글).toBe("x".repeat(8000));
        expect(ap.dirty?.()).toBe(false);
        ap.dispose();

        // Asst #1: With !isSafe(), in-flight assistantSay keeps dirty() === true until it resolves!
        const sayDef = deferred<unknown>();
        const {app:sApp} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,seen:"e1",missed:{done:0,attention:0,questions:0,answers:0},entries:[{id:"e1",kind:"answer",at:1,text:"안녕"}],more:false,work:{},rules:{}};
            if (action === "assistantSay") return sayDef.promise;
            return {};
        });
        const {mountAssistant} = await import("../../web/assistant/panel.js");
        const sRoot = inPage(document.createElement("div"));
        body.append(sRoot);
        const sPanel = mountAssistant(sRoot as unknown as HTMLElement,sApp);
        sPanel.setVisible(true);
        await settle(60);
        const field = sRoot.querySelector(".talk-write")!.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        field.value = "부탁해";
        field.dispatchEvent(new Event("input",{bubbles:true}));
        click(sRoot.querySelector(".talk-send")!);
        await settle(20);
        expect(field.value).toBe("");
        expect(sPanel.dirty?.()).toBe(true);
        sayDef.resolve({});
        await settle(50);
        expect(sPanel.dirty?.()).toBe(false);
        sPanel.dispose();
    });

    it("Boards #1 & Dash #1: deduped fresh boardIssues refreshes stale boardProgress, and leaving edit unblocks next dashboardCheck",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");

        // Boards #1: boardIssues #1 (no progress) -> boardProgress sets K-1 doing -> boardIssues #2 returns identical no-progress JSON -> draw clears K-1 progress!
        let progAnswer: Record<string,unknown> = {};
        const {app:bApp,emit:bEmit} = makeApp(action => {
            if (action === "integrationState") return {connections:[{id:"c1",kind:"jira-cloud",name:"Jira",token:true,tracks:true}],watches:[]};
            if (action === "boardIssues") return {connection:"c1",more:false,issues:[{key:"K-1",title:"이슈",status:"Open",url:"https://x/K-1"}]};
            if (action === "boardProgress") return {progress:structuredClone(progAnswer)};
            return {};
        });
        const {createIssues} = await import("../../web/boards/source.js");
        const drawn: unknown[] = [];
        const problem = inPage(document.createElement("div"));
        body.append(problem);
        const src = createIssues(bApp,{id:"w1",type:"ccc.issues",rect:[0,0,6,4],automationId:"a1",settings:{connection:"c1",query:"q"}},
            {automations:[{id:"a1",title:"자동",enabled:true}],projects:[{id:"p1",name:"가게"}],widgets:[],panels:[]} as Catalog,
            problem as unknown as HTMLElement,now => drawn.push(now),"h1");
        const bPanel = src.reading.panel({});
        bPanel.setVisible(true);
        await settle(60);
        progAnswer = {"K-1":{state:"doing",run:"r1"}};
        bEmit("board.changed",{});
        await settle(260);
        expect((drawn.at(-1) as {issues: {progress?: {state: string}}[]}).issues[0].progress?.state).toBe("doing");

        // Fresh boardIssues returns exact same no-progress JSON as #1 (deduped by reading.ts) -> MUST clear K-1 progress!
        await src.refresh();
        await settle(40);
        expect((drawn.at(-1) as {issues: {progress?: unknown}[]}).issues[0].progress).toBeUndefined();
        bPanel.dispose();
        src.stop();

        // Dash #1: Leave edit while dashboardCheck #1 is in flight -> re-enter edit -> click 변경 검토 -> dashboardCheck #2 fires immediately!
        const checkDefs: ReturnType<typeof deferred<{problems: unknown[]}>>[] = [];
        const dDoc = {schemaVersion:1,id:"d1",title:"대시1",columns:12,widgets:[]};
        const {app:dApp,failed:dFailed,calls:dCalls} = makeApp(action => {
            if (action === "dashboardList") return {items:[{id:"d1",revision:1,builtin:false,doc:dDoc}],selected:"d1",standard:dDoc};
            if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[],panels:[]};
            if (action === "dashboardCheck") {
                const d = deferred<{problems: unknown[]}>();
                checkDefs.push(d);
                return d.promise;
            }
            return {};
        });
        const {mount} = await import("../../web/dashboard/panel.js");
        const dRoot = inPage(document.createElement("div"));
        body.append(dRoot);
        const dPanel = mount(dRoot as unknown as HTMLElement,dApp,{});
        dPanel.setVisible(true);
        await settle(60);
        const editTitle = (v: string) => {
            const inp = dRoot.all.find(e => e.tag === "input") as unknown as HTMLInputElement & StandInElement;
            inp.value = v;
            inp.dispatchEvent(new Event("input",{bubbles:true}));
        };
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집")!);
        await settle(40);
        editTitle("수정 1");
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "변경 검토")!);
        await settle(20);
        expect(checkDefs.length).toBe(1);

        // Leave edit mode while check #1 is still pending -> re-enter edit -> edit -> click 변경 검토 -> check #2 MUST fire immediately!
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집 끝내기")!);
        await settle(40);
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "편집")!);
        await settle(40);
        editTitle("수정 2");
        click(dRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "변경 검토")!);
        await settle(20);
        expect(dCalls.filter(c => c.action === "dashboardCheck").length).toBe(2);

        // Late rejection of abandoned check #1 must not toast or unblock #2
        checkDefs[0].reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        await settle(30);
        expect(dFailed).not.toHaveBeenCalled();

        // Resolving #2 opens the review dialog cleanly!
        checkDefs[1].resolve({problems:[]});
        await settle(40);
        expect(body.querySelectorAll("dialog:modal").length).toBe(1);
        dPanel.dispose();
    });
});
