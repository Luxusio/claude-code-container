import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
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
        (el as unknown as {prepend: (...nodes: (StandInElement | string)[]) => void}).prepend = (...nodes) => {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = el;
            el.children.unshift(...nodes);
        };
        const origReplace = el.replaceChildren.bind(el);
        el.replaceChildren = (...nodes: (StandInElement | string)[]) => {
            const hadActive = el.contains(document.activeElement);
            for (const old of el.children) if (typeof old !== "string" && !nodes.includes(old)) (old as unknown as {parent?: StandInElement}).parent = undefined;
            origReplace(...nodes);
            if (hadActive && !el.contains(document.activeElement)) (document as unknown as {activeElement: unknown}).activeElement = body;
        };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        const styleProps = new Map<string,string>();
        el.style = Object.assign(el.style,{
            setProperty:(k: string, v: string) => { styleProps.set(k,v); },
            getPropertyValue:(k: string) => styleProps.get(k) ?? "",
            removeProperty:(k: string) => { styleProps.delete(k); },
            cssText:"",display:"",opacity:"",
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
        Object.assign(el,{scrollTop:0,scrollHeight:0,clientHeight:600,clientWidth:1000,tabIndex:el.tag === "button" || el.tag === "input" || el.tag === "textarea" ? 0 : -1,validity:{badInput:false}});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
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
        (el as unknown as {click: () => void}).click = () => {
            const e = new Event("click",{bubbles:true,cancelable:true});
            el.dispatchEvent(e);
            const target = (el as unknown as {popoverTargetElement?: StandInElement & {showPopover(): void; hidePopover(): void}}).popoverTargetElement;
            if (!e.defaultPrevented && target && !(el as unknown as {disabled?: boolean}).disabled) {
                if (target.matches(":popover-open")) target.hidePopover(); else target.showPopover();
            }
        };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        (el as unknown as {getBoundingClientRect: () => DOMRect}).getBoundingClientRect = () => ({left:0,top:0,right:200,bottom:200,width:200,height:200,x:0,y:0,toJSON:() => ({})});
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
            if (sel === "[inert]") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if ((cur as unknown as {inert?: boolean}).inert) return cur;
                }
                return null;
            }
            if (sel === "details") {
                for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                    if (cur.tag === "details") return cur;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === "dialog[open]" || sel === "dialog:modal") return el.all.filter(c => c.tag === "dialog" && (c as unknown as {open?: boolean}).open === true);
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".ui-select") return el.all.filter(c => c.className.split(" ").includes("ui-select"));
            if (sel === "input,select,button,summary") return el.all.filter(c => ["input","select","button","summary"].includes(c.tag));
            if (sel === "input,textarea") return el.all.filter(c => c.tag === "input" || c.tag === "textarea");
            if (sel.startsWith('[data-key="') && sel.endsWith('"]')) {
                const key = sel.slice('[data-key="'.length,-2);
                return el.all.filter(c => c.dataset.key === key);
            }
            if (sel.startsWith("a[href]")) return el.all.filter(c => c.tag === "button" && !(c as unknown as {disabled?: boolean}).disabled && (c as unknown as {checkVisibility?: () => boolean}).checkVisibility?.() !== false);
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
    vi.stubGlobal("location",{origin:"http://127.0.0.1:4321",pathname:"/"});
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
    const app: App = {
        request:request as App["request"],
        change:async ({run,shown,visible,done}) => {
            const value = await run((action,params) => request(action,params));
            const seen = (shown?.() ?? true) && (visible?.() ?? true);
            if (!seen) {
                const msg = done(value);
                if (typeof msg === "string") say(msg);
            }
            return {value,told:!seen};
        },
        onEvents(topics,fn) {
            const entry = {topics,fn};
            subs.add(entry);
            return () => subs.delete(entry);
        },
        open,select,say,failed,confirm,
    };
    return {
        app,calls,failed,say,open,select,confirm,
        emit:(type: string, extra: Partial<ServerEvent> = {}, gap = false) => {
            const event = ev(type,extra);
            for (const s of [...subs]) if (matchesTopic(s.topics,type) || gap) s.fn([event],gap);
        },
    };
}

describe("Pass 23 Wave A regressions (system, live, git, environments, integrations, plugins)",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("Sys #1: offline setLogin shows exactly 1 write-offline notice and reconnect to same state.id detaches it; non-offline error stays until server changes",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        let offline = false;
        let loginError: Error | undefined;
        const sysState = {
            id:"srv-1",release:"1.0.0",node:"24.0.0",system:"win32",pid:100,startedAt:1,now:2000,
            login:"off" as const,sessions:[],ended:0,owner:{state:"running" as const,release:"1.0.0"},
        };
        const {app,emit} = makeApp(action => {
            if (action === "systemState") {
                if (offline) return Promise.reject(new RequestError("offline","",{read:true},{kind:"outside"}));
                return {...sysState};
            }
            if (action === "systemLogin") {
                if (loginError) return Promise.reject(loginError);
                if (offline) return Promise.reject(new RequestError("offline","",undefined,{kind:"outside"}));
                return {login:"on"};
            }
            if (action === "systemStop") {
                if (offline) return Promise.reject(new RequestError("offline","",undefined,{kind:"outside"}));
                return {};
            }
            return {};
        });
        const {mount} = await import("../../web/system/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(60);

        // Go offline -> toggle login switch -> MUST render exactly 1 .ui-notice with write wording "요청을 보내지 못했습니다"!
        offline = true;
        const toggleInput = root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox")!;
        (toggleInput as unknown as {checked: boolean}).checked = true;
        toggleInput.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(80);
        const notices = root.querySelectorAll(".ui-notice");
        expect(notices.length).toBe(1);
        expect(notices[0].textContent).toContain("요청을 보내지 못했습니다");

        // Reconnect to the SAME server ID -> notice MUST detach cleanly!
        offline = false;
        emit("system.update",{},true);
        await settle(260);
        expect(root.querySelectorAll(".ui-notice").length).toBe(0);

        // Offline stopServer when problem is empty puts write-offline in wrong; subsequent offline read deduplicates to 1 notice; reconnect clears it!
        offline = true;
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "서버 끄기")!);
        await settle(80);
        expect(root.querySelectorAll(".ui-notice").length).toBe(1);
        emit("system.update",{},true);
        await settle(260);
        expect(root.querySelectorAll(".ui-notice").length).toBe(1);
        offline = false;
        emit("system.update",{},true);
        await settle(260);
        expect(root.querySelectorAll(".ui-notice").length).toBe(0);

        // Non-offline error (e.g. held/busy) survives reconnect to same state.id!
        loginError = new RequestError("busy","잠시 뒤 다시",undefined,{kind:"state"});
        (toggleInput as unknown as {checked: boolean}).checked = true;
        toggleInput.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(80);
        expect(root.querySelectorAll(".ui-notice").length).toBe(1);
        loginError = undefined;
        emit("system.update",{},true);
        await settle(260);
        expect(root.querySelectorAll(".ui-notice").length).toBe(1);
        panel.dispose();
    });

    it("Live #1, #2 & #3: ready sets canvas size before first picture, !agent hides .live-foot, and Escape dismisses .live-question respecting IME",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        let sessions = [{id:"sh",project:"p1",title:"셸",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"shell"}}];
        setPage({app:{} as App,store:{sessions:() => sessions} as never,connection:undefined} as never);

        let readNum = 0;
        let read1 = deferred<unknown>();
        let read2 = deferred<unknown>();
        let read3 = deferred<unknown>();
        const sentInputs: unknown[] = [];
        const {app} = makeApp((action,params) => {
            if (action === "liveList") return {screens:[{id:"s1",kind:"web",title:"앱",address:"http://a"}]};
            if (action === "liveOpen") return {view:"v1"};
            if (action === "liveRead") {
                readNum++;
                if (readNum === 1) return read1.promise;
                if (readNum === 2) return read2.promise;
                if (readNum === 3) return read3.promise;
                return deferred().promise;
            }
            if (action === "liveInput") { sentInputs.push(...((params.requests as unknown[]) ?? [])); return {}; }
            return {};
        });

        const {mount} = await import("../../web/live/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",session:"sh"});
        panel.setVisible(true);
        await settle(50);

        // Live #2: !agent hides .live-foot!
        const foot = root.querySelector(".live-foot")!;
        expect(foot.hidden).toBe(true);

        // Live #1: ready sets canvas.width/height & --shape before any picture!
        read1.resolve({items:[{number:1,event:{type:"ready",kind:"web",width:390,height:844,resize:true,inspect:false}}]});
        await settle(50);
        const canvas = root.querySelector("canvas") as unknown as HTMLCanvasElement & StandInElement;
        expect(canvas.width).toBe(390);
        expect(canvas.height).toBe(844);
        expect((canvas.style as unknown as {getPropertyValue(k: string): string}).getPropertyValue("--shape")).toBe("390/844");

        // Live #3: prompt Escape ignores isComposing, then cancels; alert Escape accepts!
        read2.resolve({items:[{number:2,event:{type:"question",question:{kind:"prompt",message:"입력?",value:"초기"}}}]});
        await settle(50);
        const qBox = root.querySelector(".live-question")!;
        const imeEsc = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:true,keyCode:229});
        qBox.dispatchEvent(imeEsc);
        expect(sentInputs.filter(i => (i as {type: string}).type === "answer").length).toBe(0);

        const realEsc = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:false,keyCode:27});
        qBox.dispatchEvent(realEsc);
        // Second Escape must be ignored by one-shot isAnswered!
        qBox.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:false,keyCode:27}));
        await settle(40);
        const answers1 = sentInputs.filter(i => (i as {type: string}).type === "answer") as {accept: boolean}[];
        expect(answers1.length).toBe(1);
        expect(answers1[0].accept).toBe(false);

        read3.resolve({items:[{number:3,event:{type:"question",question:{kind:"alert",message:"알림",value:""}}}]});
        await settle(50);
        qBox.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape",isComposing:false,keyCode:27}));
        await settle(40);
        const answers2 = sentInputs.filter(i => (i as {type: string}).type === "answer") as {accept: boolean}[];
        expect(answers2.length).toBe(2);
        expect(answers2[1].accept).toBe(true);
        panel.dispose();
    });

    it("Git #1 & #3: confirm retry preserves mid-flight content edits in giveBack, and truncated simple diff skips remark relocation",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{sessions:() => [],options:() => ({})} as never} as never);

        const cA = {id:"ca",path:"a.txt",layer:"conflict",code:"UU",seen:"sa"};
        let runNum = 0;
        const run1 = deferred<unknown>();
        const run2 = deferred<unknown>();
        const {app} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"co1",path:"/p",state:"ready"}]}]};
            if (action === "gitRepositories") return {repositories:[{checkout:"co1",path:"/p",state:"ready",changes:1}]};
            if (action === "pluginContributed") return {contributions:{}};
            if (action === "gitPointList") return {points:[]};
            if (action === "gitStatus") return {repository:"co1",common:"co1",root:"/p",head:"1".repeat(40),index:"i",branch:"main",detached:false,ahead:0,behind:0,refs:"r1",stamp:"s1",state:"merge",conflicts:1,truncated:false,changes:[cA]};
            if (action === "gitConflict") return {id:"ca",path:"a.txt",seen:"sa",kind:"both-modified",ours:{label:"현재",exists:true,text:"o"},theirs:{label:"들어오는",exists:true,text:"t"},base:{label:"기준",exists:true,text:"b"},result:{label:"결과",exists:true,text:"A 초기",editable:true,crlf:false}};
            if (action === "gitRun") { runNum++; return runNum === 1 ? run1.promise : run2.promise; }
            if (action === "gitGraph") return {graph:"g1",total:0,capped:false,from:0,rows:[]};
            if (action === "gitReferences") return {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
            return {};
        });

        const {mount} = await import("../../web/git/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1",checkout:"co1"});
        panel.setVisible(true);
        await settle(80);
        click(root.all.find(e => e.getAttribute("role") === "option" && e.textContent.includes("a.txt"))!);
        await settle(50);
        const ta = root.querySelector(".git-conflict")!.querySelector("textarea") as unknown as HTMLTextAreaElement & StandInElement;
        ta.value = "A v1 <<<<<<<";
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "이 내용으로 해결")!);
        await settle(30);
        // Edit while run1 is in flight!
        ta.value = "A v2 중도편집";
        ta.dispatchEvent(new Event("input",{bubbles:true}));
        run1.reject(new RequestError("confirm","충돌 표시",undefined,{kind:"state"}));
        await settle(50);
        run2.resolve({});
        await settle(60);
        expect(root.querySelector(".git-returned")?.textContent).toContain("A v2 중도편집");
        panel.dispose();

        // Git #3: Truncated simple diff must NOT relocate line 20 remark to line 2!
        let truncated = false;
        let stamp = "s1";
        const bigRow = {id:"b1",path:"big.ts",layer:"unstaged",code:"M"};
        const {app:app2,emit:emit2} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[{id:"co1",path:"/p",state:"ready"}]}]};
            if (action === "gitRepositories") return {repositories:[{checkout:"co1",path:"/p",state:"ready",changes:1}]};
            if (action === "pluginContributed") return {contributions:{}};
            if (action === "gitPointList") return {points:[]};
            if (action === "gitStatus") return {repository:"co1",common:"co1",root:"/p",head:"1".repeat(40),index:"i",branch:"main",detached:false,ahead:0,behind:0,refs:"r1",stamp,state:"clean",conflicts:0,truncated:false,changes:[bigRow]};
            if (action === "gitDiff") {
                return truncated
                    ? {binary:false,truncated:true,patch:"",partial:false,lines:["@@ -1,0 +2,1 @@","+return null;"]}
                    : {binary:false,truncated:false,patch:"",partial:false,lines:["@@ -19,0 +20,1 @@","+return null;"]};
            }
            if (action === "gitGraph") return {graph:"g1",total:0,capped:false,from:0,rows:[]};
            if (action === "gitReferences") return {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
            return {};
        });
        const root2 = inPage(document.createElement("div"));
        body.append(root2);
        const panel2 = mount(root2 as unknown as HTMLElement,app2,{project:"p1",checkout:"co1"});
        panel2.setVisible(true);
        await settle(80);
        click(root2.all.find(e => e.getAttribute("role") === "option" && e.textContent.includes("big.ts"))!);
        await settle(50);
        click(root2.all.find(e => e.className.split(" ").includes("talk"))!);
        const rTa = body.all.find(e => e.tag === "textarea" && (e as unknown as {ariaLabel?: string}).ariaLabel === "의견") as unknown as HTMLTextAreaElement & StandInElement;
        rTa.value = "절단 메모";
        rTa.dispatchEvent(new Event("input",{bubbles:true}));
        click(body.all.find(e => e.tag === "button" && e.textContent.trim() === "의견 추가")!);
        await settle(40);
        expect(root2.querySelector(".git-remarks")?.textContent).toContain("big.ts 20행");
        truncated = true;
        stamp = "s2";
        emit2("git.changed",{project:"p1",data:{repository:"co1"}});
        await settle(80);
        expect(root2.querySelector(".git-remarks")?.textContent).toContain("big.ts 20행");
        expect(root2.querySelector(".git-remarks")?.textContent).not.toContain("big.ts 2행");
        panel2.dispose();
    });

    it("Env #1 & #3: allowSocket cancels post-dialog refresh on project switch, and pickProfile ignores deleted option in deferred popover",async () => {
        const {body} = setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        let profiles = ["default","work"];
        let holdState = false;
        const heldP1State = deferred<unknown>();
        const {app,calls,emit} = makeApp((action,params) => {
            if (action === "projectList") return {projects:[
                {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},
                {id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]},
            ]};
            if (action === "environmentList") {
                return {environments:[{id:"local",title:"로컬"},{id:"docker",title:"Docker"}],profiles:[...profiles],standard:{environment:"docker",profile:"default"},project:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}};
            }
            if (action === "environmentState") {
                if (holdState && params.project === "p1") return heldP1State.promise;
                return {container:{state:"running",id:"ct-" + params.project,kept:false,socket:false},sessions:[],newSocket:false,socketAlways:false,folders:[]};
            }
            if (action === "environmentLeft") return {containers:[]};
            if (action === "environmentSocket") return {};
            return {};
        });
        const {mount} = await import("../../web/environments/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await settle(80);

        // Env #1: Confirm Docker socket ON on p1 while p1's post-dialog environmentState is held -> switch to p2 -> switch clears aria-busy & reflects p2 newSocket=false!
        const sw = root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox")!;
        (sw as unknown as {checked: boolean}).checked = true;
        sw.dispatchEvent(new Event("change",{bubbles:true}));
        await settle(40);
        const dlg = body.querySelectorAll("dialog:modal")[0]!;
        holdState = true;
        dlg.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await settle(40);
        panel.setScope?.({project:"p2"});
        await settle(80);
        expect(sw.getAttribute("aria-busy")).toBeNull();
        expect((sw as unknown as {checked: boolean}).checked).toBe(false);
        holdState = false;
        heldP1State.resolve({container:{state:"running",id:"ct-p1",kept:false,socket:false},sessions:[],newSocket:true,socketAlways:false,folders:[]});
        await settle(40);

        // Env #3: Open pickProfile popover, delete "work" remotely, click stale "work" -> no environmentState with profile:"work"!
        const profBtn = root.querySelector('[data-key="profile"]')!;
        click(profBtn);
        await settle(20);
        profiles = ["default"];
        emit("environment.chosen",{});
        await settle(260);
        const beforeWork = calls.filter(c => c.action === "environmentState" && c.params.profile === "work").length;
        const pop = (profBtn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
        click(pop.all.find(e => e.tag === "button" && e.textContent.includes("work"))!);
        await settle(50);
        expect(calls.filter(c => c.action === "environmentState" && c.params.profile === "work").length).toBe(beforeWork);
        panel.dispose();
    });

    it("Integ #1-#6: built-in token placeholder, per-draft search key, closed-drawer look, dirty watch redraw, MR retry focus, and preview validation clear",async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        setPage({app:{} as App,store:{} as never} as never);

        const stateData = {
            revision:1,limit:2,kinds:[],
            connections:[
                {id:"c1",kind:"jira-cloud",name:"Jira1",baseUrl:"https://a.atlassian.net",email:"a@b.c",token:true,tracks:true,settings:{}},
                {id:"c2",kind:"jira-cloud",name:"Jira2",baseUrl:"https://b.atlassian.net",email:"b@b.c",token:false,tracks:true,settings:{}},
            ],
            watches:[
                {id:"w1",connection:"c1",query:"project = ONE",everySeconds:300,enabled:true,autoStart:false},
                {id:"w2",connection:"c1",query:"project = TWO",everySeconds:300,enabled:true,autoStart:false},
            ],
            mapping:{solutionField:"fixVersions",cycleField:"sprint",runtime:"claude",profile:"default",environment:"docker",prompt:"",solutions:[{id:"s1",name:"솔",match:["v1"],project:"p1",repositories:[]}]},
            records:[{id:"r1",connection:"c1",key:"BUG-1",title:"이슈 1",state:"started",at:10,plan:{project:"p1",repositories:[]},checkouts:[{checkout:"co1",repository:"repo1",branch:"feat",base:"main"}]}],
        };
        let issuesDef: ReturnType<typeof deferred<unknown>> | undefined;
        let mrHandler: () => Promise<unknown> = async () => ({repositories:[]});
        const {app,failed,emit} = makeApp(action => {
            if (action === "projectList") return {projects:[{id:"p1",name:"가게",checkouts:[]}]};
            if (action === "integrationState") return structuredClone(stateData);
            if (action === "integrationIssues") return issuesDef ? issuesDef.promise : {issues:[],complete:true};
            if (action === "integrationMergeRequests") return mrHandler();
            if (action === "integrationMergeCreate") return Promise.reject(new RequestError("unconfirmed","확인 안 됨",undefined,{kind:"unsure"}));
            if (action === "integrationTokenSet") return {};
            if (action === "integrationPreview") return {samples:[{solution:["1.0"],cycle:[],decision:{state:"ready",plan:{solution:"s1",project:"p1",repositories:[],runtime:"claude",profile:"default",environment:"docker"},explanation:["이전 미리보기 P23"]}}],issues:[]};
            if (action === "repositoryList") return {repositories:[]};
            return {};
        });
        const {mount} = await import("../../web/integrations/panel.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await settle(80);

        // Integ #2: Switching watch condition gets its own non-busy 조회 button!
        issuesDef = deferred<unknown>();
        const searchBtn = () => root.all.find(e => e.tag === "button" && e.textContent.trim() === "조회")!;
        click(searchBtn());
        await settle(20);
        expect(searchBtn().getAttribute("aria-busy")).toBe("true");
        const condSel = root.all.filter(e => e.className.split(" ").includes("ui-select"))[0]!;
        click(condSel);
        click((condSel as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("TWO"))!);
        await settle(40);
        expect(searchBtn().getAttribute("aria-busy")).toBeNull();
        issuesDef.resolve({issues:[],complete:true});
        issuesDef = undefined;
        await settle(30);

        // Integ #4: Dirty watch form still updates watch dropdown on remote change while keeping unsaved query!
        const qTa = root.all.find(e => e.tag === "textarea") as unknown as HTMLTextAreaElement & StandInElement;
        qTa.value = "project = UNSAVED";
        qTa.dispatchEvent(new Event("input",{bubbles:true}));
        (qTa as unknown as {blur(): void}).blur();
        stateData.watches.push({id:"w3",connection:"c1",query:"project = THREE",everySeconds:300,enabled:true,autoStart:false});
        emit("integration.changed",{});
        await settle(60);
        expect((root.all.find(e => e.tag === "textarea") as unknown as {value: string}).value).toBe("project = UNSAVED");
        const condSel2 = root.all.filter(e => e.className.split(" ").includes("ui-select"))[0]!;
        click(condSel2);
        expect((condSel2 as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement.textContent).toContain("THREE");
        (condSel2 as unknown as {popoverTargetElement: {hidePopover(): void}}).popoverTargetElement.hidePopover();

        // Integ #5: Retrying failed MR lookup keeps focus on "다시 시도" on repeated failure!
        const failsBeforeMr = failed.mock.calls.length;
        mrHandler = () => Promise.reject(new RequestError("offline","끊김",undefined,{kind:"outside"}));
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!);
        await settle(50);
        expect(failed.mock.calls.length).toBe(failsBeforeMr);
        const retryBtn = root.all.find(e => e.tag === "button" && e.textContent.trim() === "다시 시도")!;
        expect(retryBtn).toBeTruthy();
        retryBtn.focus();
        click(retryBtn);
        await settle(50);
        expect((document.activeElement as unknown as StandInElement)?.textContent?.trim()).toBe("다시 시도");

        // Integ #3: Closing MR drawer mid-look() suppresses global toast!
        mrHandler = async () => ({repositories:[{checkout:"co1",connection:"c1",repository:"repo1",source:"feat",target:"main",kind:"github",requests:[]}]});
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "다시 시도")!);
        await settle(50);
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "PR 만들기")!);
        await settle(50);
        const lookDef = deferred<unknown>();
        mrHandler = () => lookDef.promise;
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "상태 확인")!);
        await settle(20);
        const failsBeforeClose = failed.mock.calls.length;
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "병합 요청")!);
        await settle(20);
        lookDef.reject(new RequestError("offline","닫힘 실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(failed.mock.calls.length).toBe(failsBeforeClose);

        // Integ #1: Built-in token placeholder reflects token boolean & clears on removeToken!
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("연결"))!);
        await settle(30);
        click(root.querySelector('[data-key="edit:c2"]')!);
        await settle(30);
        const pw = () => root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "password") as unknown as HTMLInputElement;
        expect(pw().placeholder).toBe("");
        click(root.querySelector('[data-key="edit:c1"]')!);
        await settle(30);
        expect(pw().placeholder).toBe("바꿀 때만 입력");
        stateData.connections[0].token = false;
        const prevActive = document.activeElement as unknown as StandInElement | null;
        const clearBtn = root.querySelector('[data-key="clear:c1"]')!;
        clearBtn.focus();
        prevActive?.dispatchEvent(new Event("focusout",{bubbles:true}));
        click(clearBtn);
        await settle(60);
        expect(pw().placeholder).toBe("");

        // Integ #6: Mapping preview validation error clears stale preview result!
        click(root.all.find(e => e.getAttribute("role") === "tab" && e.textContent.includes("솔루션 매핑"))!);
        await settle(40);
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "미리보기")!);
        await settle(50);
        expect(root.textContent).toContain("이전 미리보기 P23");
        const solInput = root.all.find(e => e.tag === "input" && (e as unknown as {value: string}).value === "fixVersions") as unknown as HTMLInputElement & StandInElement;
        solInput.value = "";
        solInput.dispatchEvent(new Event("input",{bubbles:true}));
        click(root.all.find(e => e.tag === "button" && e.textContent.trim() === "미리보기")!);
        await settle(40);
        expect(root.textContent).not.toContain("이전 미리보기 P23");
        panel.dispose();
    });

    it("Plugins #1, #2 & #3: view recovers after hidden crash->healthy cycle, invalid resources/read uri returns -32602, and hidden pluginFiles failure is quiet",async () => {
        const {body,winTarget} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");

        // Plugins #1 & #3
        let pluginProblem: {code: string; revision: string} | undefined = undefined;
        let openFails = true;
        const {app,calls} = makeApp(action => {
            if (action === "pluginList") {
                return {plugins:[{id:"notes",name:"메모",state:"running",active:"v1",...(pluginProblem ? {problem:pluginProblem} : {}),versions:[{revision:"v1",version:"1.0.0",approved:true}]}]};
            }
            if (action === "pluginOpen") {
                if (openFails) return Promise.reject(new RequestError("crashed","플러그인 충돌",undefined,{kind:"outside"}));
                return {revision:"v1",address:"http://127.0.0.1:4321/p23",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"};
            }
            if (action === "pluginRead") return {contents:[]};
            return {};
        });
        const {mountPluginView} = await import("../../web/plugins/view.js");
        const root = inPage(document.createElement("div"));
        body.append(root);
        const view = mountPluginView(root as unknown as HTMLElement,app,{plugin:"notes",view:"main",title:"메모"},{project:"p1"});
        view.setVisible(true);
        await settle(60);
        expect(root.querySelector(".panel-failed")).toBeTruthy();

        // Hide -> still no problem field in pluginList (e.g. plugin.changed after activation-failed) -> NO extra pluginOpen!
        view.setVisible(false);
        const opensNoProblem = calls.filter(c => c.action === "pluginOpen").length;
        view.setVisible(true);
        await settle(60);
        expect(calls.filter(c => c.action === "pluginOpen").length).toBe(opensNoProblem);

        // Hide -> server records crash problem -> show -> NO extra pluginOpen call!
        view.setVisible(false);
        pluginProblem = {code:"crashed",revision:"v1"};
        const opensBefore = calls.filter(c => c.action === "pluginOpen").length;
        view.setVisible(true);
        await settle(60);
        expect(calls.filter(c => c.action === "pluginOpen").length).toBe(opensBefore);

        // Hide -> off & back on (healthy, problem: undefined) -> show -> reloads and mounts iframe!
        view.setVisible(false);
        pluginProblem = undefined;
        openFails = false;
        view.setVisible(true);
        await settle(60);
        const iframe = root.querySelector("iframe")!;
        expect(iframe).toBeTruthy();

        // Plugins #3: invalid resources/read params.uri returns -32602 without calling pluginRead!
        const posted: unknown[] = [];
        const cw = {postMessage:(m: unknown) => { posted.push(m); }};
        (iframe as unknown as {contentWindow: unknown}).contentWindow = cw;
        const send = (data: unknown) => winTarget.dispatchEvent(Object.assign(new Event("message"),{source:cw,origin:"http://127.0.0.1:4321",data}));
        send({jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"});
        send({jsonrpc:"2.0",id:1,method:"resources/read",params:{}});
        send({jsonrpc:"2.0",id:2,method:"resources/read",params:{uri:42}});
        send({jsonrpc:"2.0",id:3,method:"resources/read",params:{uri:""}});
        send({jsonrpc:"2.0",id:4,method:"resources/read",params:{uri:"x".repeat(1001)}});
        send({jsonrpc:"2.0",id:5,method:"resources/read",params:{uri:"ccc://valid"}});
        await settle(50);
        for (const id of [1,2,3,4]) {
            const msg = posted.find(m => (m as {id?: number}).id === id) as {error?: {code: number; message: string}};
            expect(msg?.error?.code).toBe(-32602);
            expect(msg?.error?.message).toBe("리소스 주소를 확인하세요.");
        }
        expect(calls.filter(c => c.action === "pluginRead").length).toBe(1);
        view.dispose();

        // Plugins #2: hidden pluginFiles rejection does not call app.failed; visible rejection does!
        const pfDef = deferred<unknown>();
        let holdPf = true;
        const {app:pApp,failed:pFailed} = makeApp(action => {
            if (action === "pluginList") return {plugins:[{id:"notes",name:"메모",description:"",source:{type:"folder",path:"/p"},state:"running",active:"v1",omitted:[],doubtful:[],settings:[],saved:[],values:{},versions:[{revision:"v1",version:"1.0.0",approved:true,ran:true,at:1,servers:[],provides:[],automations:[],views:[],tools:[],skills:[],permissions:[]}],projects:[]}],projects:[{id:"p1",name:"가게"}],shipped:[],builtin:[]};
            if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
            if (action === "pluginFiles") return holdPf ? pfDef.promise : Promise.reject(new RequestError("offline","",undefined,{kind:"outside"}));
            return {};
        });
        const {mount:mountPlugins} = await import("../../web/plugins/panel.js");
        const pRoot = inPage(document.createElement("div"));
        body.append(pRoot);
        const pPanel = mountPlugins(pRoot as unknown as HTMLElement,pApp,{});
        pPanel.setVisible(true);
        await settle(60);
        click(pRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "파일로 저장")!);
        await settle(20);
        pPanel.setVisible(false);
        pfDef.reject(new RequestError("offline","숨김 실패",undefined,{kind:"outside"}));
        await settle(40);
        expect(pFailed).not.toHaveBeenCalled();

        holdPf = false;
        pPanel.setVisible(true);
        await settle(30);
        click(pRoot.all.find(e => e.tag === "button" && e.textContent.trim() === "파일로 저장")!);
        await settle(40);
        expect(pFailed).toHaveBeenCalledTimes(1);
        pPanel.dispose();
    });
});
