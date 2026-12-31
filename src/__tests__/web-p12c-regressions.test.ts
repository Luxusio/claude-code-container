import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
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
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = inPage(baseCreate(tag));
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names(),...more].join(" "); },
                    remove:(...less: string[]) => { el.className = names().filter(n => !less.includes(n)).join(" "); },
                    toggle:(name: string, on: boolean) => { el.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
                    contains:(name: string) => names().includes(name),
                };
            },
            configurable:true,
        });
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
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

describe("Pass 12 Wave C regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("automation #2 & #3: visualEditor clears dependent plugin-list siblings transitively (skipping wholeReference) and review/runs pre have tabIndex 0", async () => {
        const {body} = setupDom();
        const {visualEditor} = await import("../../web/automation/editor.js");
        const {raw} = await import("../../web/automation/runs.js");
        const {reviewing} = await import("../../web/automation/review.js");

        // #3: runs.raw() pre has tabIndex = 0
        const rawEl = raw("입력",{a:1});
        const rawPre = inPage(rawEl).querySelector("pre")! as StandInElement & {tabIndex?: number};
        expect(rawPre.tabIndex).toBe(0);

        // #3: reviewing() passes pre.auto-review with tabIndex = 0 into confirm dialog
        const controller = new AbortController();
        void reviewing("테스트 규칙",{id:"c1",type:"code",input:{},code:"export default () => 1;",grants:[]},controller.signal);
        const reviewPre = body.all.find(e => e.tag === "pre" && e.className.split(" ").includes("auto-review"))! as StandInElement & {tabIndex?: number};
        expect(reviewPre.tabIndex).toBe(0);
        controller.abort();

        // #2: visualEditor clears dependent plugin-list fields when sibling changes, preserving wholeReference links
        const host = inPage(document.createElement("div"));
        body.append(host);
        const draft = {
            trigger:{type:"plug.trig",settings:{conn:"A",chan:"C1",linked:"{{event.id}}"}},
            limit:1,
            steps:[{id:"s1",type:"plug.send",input:{conn:"A",chan:"C1",thread:"T1",refChan:"{{event.id}}"}}],
        };
        const names = {
            of:(_from: string, _given: Record<string,unknown>, id: string) => "label:" + id,
            read:vi.fn(async () => undefined),
            uses:(from: string) => from === "plug/channels" ? ["conn"] : from === "plug/threads" ? ["chan"] : [],
        };
        const catalog = {
            codeError:null,
            events:[],
            triggers:[{
                id:"plug.trig",title:"플러그인 시작",output:{},
                settings:[
                    {key:"conn",title:"연결",type:"string",choices:["A","B"]},
                    {key:"chan",title:"채널",type:"string",choicesFrom:"plug/channels"},
                    {key:"linked",title:"링크채널",type:"string",choicesFrom:"plug/channels"},
                ],
            }],
            operations:[{
                id:"plug.send",title:"메시지 보내기",effect:"write" as const,
                input:{
                    type:"object",
                    required:["conn"],
                    properties:{
                        conn:{type:"string",title:"연결",enum:["A","B"]},
                        chan:{type:"string",title:"채널","x-ccc-choices":"plug/channels"},
                        thread:{type:"string",title:"스레드","x-ccc-choices":"plug/threads"},
                        refChan:{type:"string",title:"참조채널","x-ccc-choices":"plug/channels"},
                    },
                },
                output:{},
            }],
            names,
        };
        const changedSpy = vi.fn();
        const editor = visualEditor(host as unknown as HTMLElement,draft as never,{
            catalog:catalog as never,
            choices:{checkouts:[],repositories:[],profiles:[],accounts:[]},
            problems:[],
            formats:new Map(),
            ask:() => new AbortController().signal,
            changed:changedSpy,
        });

        // Change trigger's `conn` select from "A" to "B" -> clears dependent `chan`, keeps wholeReference `linked`!
        const selects = host.all.filter(e => e.className.split(" ").includes("ui-select"));
        const trigConn = selects.find(s => (s as unknown as {value: string}).value === "A")! as StandInElement & {value: string; onchange?: () => void};
        trigConn.value = "B";
        trigConn.onchange?.();
        expect(draft.trigger.settings.conn).toBe("B");
        expect(draft.trigger.settings.chan).toBeUndefined();
        expect(draft.trigger.settings.linked).toBe("{{event.id}}");
        expect(changedSpy).toHaveBeenCalledTimes(1);

        // Change step's `conn` select from "A" to "B" -> clears `chan` AND transitively clears `thread`, keeps `refChan`!
        const stepSelects = host.all.filter(e => e.className.split(" ").includes("ui-select"));
        const stepConn = stepSelects.find(s => (s as unknown as {value: string}).value === "A")! as StandInElement & {value: string; onchange?: () => void};
        stepConn.value = "B";
        stepConn.onchange?.();
        expect(draft.steps[0].input.conn).toBe("B");
        expect(draft.steps[0].input.chan).toBeUndefined();
        expect(draft.steps[0].input.thread).toBeUndefined();
        expect(draft.steps[0].input.refChan).toBe("{{event.id}}");
        expect(changedSpy).toHaveBeenCalledTimes(2);

        editor.dispose();
    });

    it("plugins #1: renew() reloads after failed initial pluginList on live plugin.changed and on stopped setVisible/gap recovery", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {mountPluginView} = await import("../../web/plugins/view.js");
        const eventHandlers: ((events: {type: string; data?: {plugin?: string}}[], gap?: boolean) => void)[] = [];
        let listShouldFail = true;
        let pluginVersion = "2.0.0";
        let openResult: "ok" | "crashed" = "ok";
        let openCalls = 0;

        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") {
                    if (listShouldFail) throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                    return {plugins:[{id:"notes",enabled:true,state:openResult === "crashed" ? "failed" : "running",active:pluginVersion,version:pluginVersion,settings:{},...(openResult === "crashed" ? {problem:{code:"crashed",message:"중단됨",at:1,revision:pluginVersion}} : {})}]};
                }
                if (action === "pluginOpen") {
                    openCalls++;
                    if (openResult === "crashed") throw new RequestError("crashed","중단됨",undefined,{kind:"state"});
                    return {html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:String(openCalls),title:"화면",address:"http://localhost/v" + openCalls};
                }
                return {};
            }),
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
            onEvents:vi.fn((_types: string[], fn: (events: {type: string; data?: {plugin?: string}}[], gap?: boolean) => void) => {
                eventHandlers.push(fn);
                return () => { const i = eventHandlers.indexOf(fn); if (i >= 0) eventHandlers.splice(i,1); };
            }),
            change:vi.fn(),
        };

        // Case A: initial pluginList fails (version === undefined) while pluginOpen succeeds (!stopped && !loading) -> plugin.changed MUST reload!
        const rootA = inPage(document.createElement("div"));
        body.append(rootA);
        const viewA = mountPluginView(rootA as unknown as HTMLElement,app as unknown as App,{plugin:"notes",view:"v",title:"화면"},{project:"p1"});
        viewA.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        listShouldFail = false;
        for (const h of [...eventHandlers]) h([{type:"plugin.changed",data:{plugin:"notes"}}],false);
        await settle();
        expect(openCalls).toBe(2);
        viewA.dispose();

        // Case B: initial pluginList fails + pluginOpen crashes (stopped = true) -> live plugin.changed records baseline without burning attempts; hiding & re-showing with unchanged version still does not burn; bumping version recovers!
        openCalls = 0;
        listShouldFail = true;
        pluginVersion = "2.0.0";
        openResult = "crashed";
        const rootB = inPage(document.createElement("div"));
        body.append(rootB);
        const viewB = mountPluginView(rootB as unknown as HTMLElement,app as unknown as App,{plugin:"notes",view:"v",title:"화면"},{project:"p1"});
        viewB.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        listShouldFail = false;
        for (const h of [...eventHandlers]) h([{type:"plugin.changed",data:{plugin:"notes"}}],false);
        await settle();
        expect(openCalls).toBe(1);
        viewB.setVisible(false);
        viewB.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        viewB.setVisible(false);
        pluginVersion = "2.1.0";
        openResult = "ok";
        viewB.setVisible(true);
        await settle();
        expect(openCalls).toBe(2);
        viewB.dispose();

        // Case C: initial pluginList fails (version stays undefined) + pluginOpen crashes (stopped = true) -> setVisible(true) AND reconnect gap both recover via renew(true)!
        openCalls = 0;
        listShouldFail = true;
        openResult = "crashed";
        const rootC = inPage(document.createElement("div"));
        body.append(rootC);
        const viewC = mountPluginView(rootC as unknown as HTMLElement,app as unknown as App,{plugin:"notes",view:"v",title:"화면"},{project:"p1"});
        viewC.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        viewC.setVisible(false);
        listShouldFail = false;
        openResult = "ok";
        viewC.setVisible(true);
        await settle();
        expect(openCalls).toBe(2);
        viewC.dispose();

        // Case D: initial pluginList fails (version stays undefined) + pluginOpen crashes (stopped = true) -> reconnect gap recovers via renew(true)!
        openCalls = 0;
        listShouldFail = true;
        openResult = "crashed";
        const rootD = inPage(document.createElement("div"));
        body.append(rootD);
        const viewD = mountPluginView(rootD as unknown as HTMLElement,app as unknown as App,{plugin:"notes",view:"v",title:"화면"},{project:"p1"});
        viewD.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        listShouldFail = false;
        openResult = "ok";
        for (const h of [...eventHandlers]) h([],true);
        await settle();
        expect(openCalls).toBe(2);
        viewD.dispose();

        // Case E (Pass 13 plugins #4): initial pluginList fails + pluginOpen crashes -> user fixes/upgrades plugin (problem cleared on live plugin.changed) -> immediately reloads instead of staying trapped!
        openCalls = 0;
        listShouldFail = true;
        pluginVersion = "2.0.0";
        openResult = "crashed";
        const rootE = inPage(document.createElement("div"));
        body.append(rootE);
        const viewE = mountPluginView(rootE as unknown as HTMLElement,app as unknown as App,{plugin:"notes",view:"v",title:"화면"},{project:"p1"});
        viewE.setVisible(true);
        await settle();
        expect(openCalls).toBe(1);
        listShouldFail = false;
        pluginVersion = "2.1.0";
        openResult = "ok";
        for (const h of [...eventHandlers]) h([{type:"plugin.changed",data:{plugin:"notes"}}],false);
        await settle();
        expect(openCalls).toBe(2);
        viewE.dispose();
    });
});
