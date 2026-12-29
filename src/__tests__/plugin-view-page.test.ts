import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { typedNotice } from "../plugin/domain/index.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { mountPluginView } from "../../web/plugins/view.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const address = "http://views.test:1/view", settle = () => new Promise(done => setTimeout(done));
let page: EventTarget & {open: ReturnType<typeof vi.fn>};
beforeEach(() => {
    standInPage();
    vi.stubGlobal("ResizeObserver",class { observe() { /* never resized */ } disconnect() { /* nothing to end */ } });
    Object.assign(document,{documentElement:{hasAttribute:() => false}});
    page = Object.assign(new EventTarget(),{open:vi.fn(),setTimeout,clearTimeout});
    vi.stubGlobal("window",page);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A view that is shown, and the way in which it asks to open a link. */
async function shown() {
    const answers: {id: number; result?: unknown; error?: {message: string}}[] = [], questions: {signal?: AbortSignal; sudden?: boolean; answer(yes: boolean): void}[] = [], say = vi.fn(), refusal: {now?: Error} = {}, asked: [string,object][] = [], sent: {id: number; method?: string}[] = [];
    const app = {say,onEvents:() => () => undefined,
        request:async (action: string, params: object) => (asked.push([action,params]), refusal.now) ? Promise.reject(refusal.now) : action === "pluginOpen" ? {html:"",tool:{name:"open"},result:{},state:[],reading:["save"],revision:"1",title:"t",address} : {plugins:[]},
        confirm:({signal,sudden}: {signal?: AbortSignal; sudden?: boolean}) => new Promise<boolean>(answer => { questions.push({signal,sudden,answer}); signal?.addEventListener("abort",() => answer(false)); })} as unknown as App;
    const root = new StandInElement("div"), panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"p",view:"v",title:"t"},{project:"home"});
    panel.setVisible(true);
    await settle();
    const source = {postMessage:(message: typeof answers[number]) => { answers.push(message); sent.push(message); }};
    Object.assign(inPage(root).querySelector("iframe")!,{contentWindow:source});
    async function hear(data: object) {
        page.dispatchEvent(Object.assign(new Event("message"),{source,origin:new URL(address).origin,data:{jsonrpc:"2.0",...data}}));
        await settle();
    }
    async function link(id: number, url = "https://example.com/") {
        page.dispatchEvent(Object.assign(new Event("message"),{source,origin:new URL(address).origin,data:{jsonrpc:"2.0",id,method:"ui/open-link",params:{url}}}));
        await settle();
    }
    return {panel,root,questions,say,link,hear,refusal,asked,sent,answerTo:(id: number) => answers.find(a => a.id === id)};
}

it("does not let a hidden view ask or tell the user anything", async () => {
    const {panel,questions,say,link,answerTo} = await shown();
    panel.setVisible(false);
    await link(1);
    await link(2,"http://localhost:3000/");
    expect(questions).toEqual([]);
    expect(say).not.toHaveBeenCalled();
    expect(answerTo(1)?.error?.message).toContain("숨은 화면");
    panel.setVisible(true);
    await link(3);
    questions[0].answer(true);
    await settle();
    expect(page.open).toHaveBeenCalledOnce();
    expect(answerTo(3)?.result).toEqual({});
});
it("asks about one link at a time, and no longer when the view is gone", async () => {
    const {panel,questions,link,answerTo} = await shown();
    await link(1);
    await link(2);
    expect(questions).toHaveLength(1);
    expect(answerTo(2)?.error?.message).toContain("다른 링크");
    questions[0].answer(false);
    await settle();
    await link(3);
    expect(questions).toHaveLength(2);
    panel.dispose();
    expect(questions[1].signal?.aborted).toBe(true);
    await settle();
    expect(page.open).not.toHaveBeenCalled();
});
it("does not take the Enter of a user who types elsewhere, and asks nothing any more once it is hidden", async () => {
    const {panel,root,questions,link} = await shown();
    Object.assign(document,{activeElement:new StandInElement("textarea")});
    await link(1);
    expect(questions[0].sudden).toBe(true);
    panel.setVisible(false);
    expect(questions[0].signal?.aborted).toBe(true);
    await settle();
    panel.setVisible(true);
    Object.assign(document,{activeElement:inPage(root).querySelector("iframe")});
    await link(2);
    expect(questions[1]).toMatchObject({sudden:false,signal:{aborted:false}});
    expect(page.open).not.toHaveBeenCalled();
});
it("does not say that a view is back whose plugin was turned off while the user typed in it", async () => {
    const {panel,say,hear,refusal} = await shown();
    await hear({method:typedNotice});
    refusal.now = new RequestError("plugin-stopped","이 플러그인은 꺼져 있습니다. 설정에서 켜세요.");
    panel.setVisible(false);
    panel.setVisible(true);
    await settle();
    expect(say).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("화면이 닫혔습니다"));
});
it("lets a view save what was typed before the one of another project takes its place", async () => {
    const {panel,root,hear,sent,asked} = await shown(), frame = () => inPage(root).querySelector("iframe");
    await hear({method:"ui/notifications/initialized"});
    await hear({method:typedNotice});
    const before = frame();
    panel.setScope!({project:"other"});
    await settle();
    // Out of sight at once, and its calls still belong to its own project.
    expect([frame() === before,before!.style.display]).toEqual([true,"none"]);
    const farewell = sent.find(m => m.method === "ui/resource-teardown")!;
    await hear({id:7,method:"tools/call",params:{name:"save",arguments:{}}});
    expect(asked.at(-1)).toMatchObject(["pluginAsk",{project:"home",tool:"save"}]);
    await hear({id:farewell.id,result:{}});
    expect(frame()).not.toBe(before);
    expect(asked.filter(([action]) => action === "pluginOpen").at(-1)).toMatchObject(["pluginOpen",{project:"other"}]);
});
it("rejects null/non-object JSON-RPC params and tool arguments with -32602, and blocks IPv6 loopback variants", async () => {
    const {hear,link,say,answerTo} = await shown();
    await hear({id:10,method:"tools/call",params:null});
    expect(answerTo(10)?.error).toMatchObject({code:-32602});
    await hear({id:11,method:"tools/call",params:["bad"]});
    expect(answerTo(11)?.error).toMatchObject({code:-32602});
    await hear({id:12,method:"tools/call",params:{name:"save",arguments:null}});
    expect(answerTo(12)?.error).toMatchObject({code:-32602});
    await hear({id:13,method:"tools/call",params:{name:"save",arguments:[]}});
    expect(answerTo(13)?.error).toMatchObject({code:-32602});
    await link(14,"http://[::]:8080/");
    await link(15,"http://[::ffff:127.0.0.1]:8080/");
    expect(answerTo(14)?.error?.message).toContain("작업 컴퓨터에서만");
    expect(answerTo(15)?.error?.message).toContain("작업 컴퓨터에서만");
    expect(say).toHaveBeenCalledTimes(2);
});
it("localizes English server error messages in JSON-RPC responses and aborts link confirm on reload farewell", async () => {
    const answers: {id: number; result?: unknown; error?: {message: string}}[] = [], questions: {signal?: AbortSignal; answer(yes: boolean): void}[] = [], sent: {id: number; method?: string}[] = [];
    let rev = "1", failAsk = false, failList = false;
    let onEvent: ((events: {type: string; data?: Record<string,unknown>}[], gap?: boolean) => void) | undefined;
    const asked: string[] = [];
    const app = {say:vi.fn(),onEvents:(_types: string[], cb: typeof onEvent) => { onEvent = cb; return () => { onEvent = undefined; }; },
        request:async (action: string) => {
            asked.push(action);
            if (action === "pluginAsk" && failAsk) throw new RequestError("offline","Connection lost",undefined,{kind:"outside",original:"Connection lost"});
            if (action === "pluginList") {
                if (failList) throw new Error("network");
                return {plugins:[{id:"p",state:"running",active:rev}]};
            }
            return {html:"<p>" + rev + "</p>",tool:{name:"open"},result:{},state:[],reading:["save"],revision:rev,title:"t",address};
        },
        confirm:({signal}: {signal?: AbortSignal}) => new Promise<boolean>(answer => { questions.push({signal,answer}); signal?.addEventListener("abort",() => answer(false)); })} as unknown as App;
    const root = new StandInElement("div"), panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"p",view:"v",title:"t"},{project:"home"});
    panel.setVisible(true);
    await settle();
    const source = {postMessage:(message: typeof answers[number]) => { answers.push(message); sent.push(message); }};
    Object.assign(inPage(root).querySelector("iframe")!,{contentWindow:source});
    const hear = async (data: object) => {
        page.dispatchEvent(Object.assign(new Event("message"),{source,origin:new URL(address).origin,data:{jsonrpc:"2.0",...data}}));
        await settle();
    };
    await hear({method:"ui/notifications/initialized"});
    // English error.original must be localized to Korean rather than leaked raw.
    failAsk = true;
    await hear({id:20,method:"tools/call",params:{name:"save",arguments:{}}});
    expect(answers.find(a => a.id === 20)?.error?.message).not.toBe("Connection lost");
    expect(answers.find(a => a.id === 20)?.error?.message).toMatch(/[가-힣]/);
    // Failing pluginList during renew must NOT trigger pluginOpen.
    const opensBefore = asked.filter(a => a === "pluginOpen").length;
    failList = true;
    onEvent?.([{type:"plugin.changed",data:{plugin:"p"}}]);
    await settle();
    expect(asked.filter(a => a === "pluginOpen").length).toBe(opensBefore);
    // Reloading to rev 2 while ui/open-link confirm is open must abort the confirm before sayFarewell.
    failList = false;
    rev = "2";
    await hear({id:21,method:"ui/open-link",params:{url:"https://example.com/"}});
    expect(questions).toHaveLength(1);
    const farewellTimers: ReturnType<typeof setTimeout>[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const setSpy = vi.spyOn(globalThis,"setTimeout").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const id = origSetTimeout(fn as (...a: unknown[]) => void,ms,...args);
        if (ms === 1500) farewellTimers.push(id);
        return id;
    }) as unknown as typeof setTimeout);
    onEvent?.([{type:"plugin.changed",data:{plugin:"p"}}]);
    await settle();
    setSpy.mockRestore();
    expect(questions[0].signal?.aborted).toBe(true);
    expect(farewellTimers).toHaveLength(1);
    // Disposing while farewell is pending cancels the exact farewell timer cleanly.
    const clearSpy = vi.spyOn(globalThis,"clearTimeout");
    panel.dispose();
    expect(clearSpy).toHaveBeenCalledWith(farewellTimers[0]);
    clearSpy.mockRestore();
});
it("pauses slowFrame timeout while hidden and never kills an initialized iframe after hide/re-show", async () => {
    vi.useFakeTimers();
    try {
        const app = {say:vi.fn(),onEvents:() => () => undefined,
            request:async (action: string) => action === "pluginOpen" ? {html:"",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"t",address} : {plugins:[]}} as unknown as App;
        const root = new StandInElement("div"), panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"p",view:"v",title:"t"},{project:"home"});
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(100);
        const frame = inPage(root).querySelector("iframe")!;
        expect(frame).toBeTruthy();
        const source = {postMessage:vi.fn()};
        Object.assign(frame,{contentWindow:source});
        const hear = (data: object) => {
            page.dispatchEvent(Object.assign(new Event("message"),{source,origin:new URL(address).origin,data:{jsonrpc:"2.0",...data}}));
        };
        panel.setVisible(false);
        await vi.advanceTimersByTimeAsync(15000);
        // Must NOT have replaced iframe with timeout error while hidden.
        expect(inPage(root).querySelector("iframe")).toBeTruthy();
        expect(root.textContent).not.toContain("플러그인 화면을 열지 못했습니다");
        // Re-show -> sandbox-proxy-ready -> hide -> re-show -> initialized -> advance past slowFrame: healthy iframe MUST stay alive!
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(100);
        hear({method:"ui/notifications/sandbox-proxy-ready"});
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.advanceTimersByTimeAsync(100);
        hear({method:"ui/notifications/initialized"});
        await vi.advanceTimersByTimeAsync(15000);
        expect(inPage(root).querySelector("iframe")).toBeTruthy();
        expect(root.textContent).not.toContain("플러그인 화면을 열지 못했습니다");
        panel.dispose();
    } finally { vi.useRealTimers(); }
});
it("resets stopped when switching project while hidden and avoids poisoning from stale project errors", async () => {
    const asked: [string,Record<string,unknown>][] = [];
    let releaseP0!: (err: Error) => void;
    let failP0 = true;
    const app = {say:vi.fn(),onEvents:() => () => undefined,
        request:async (action: string, params: Record<string,unknown>) => {
            asked.push([action,params]);
            if (action === "pluginOpen" && params.project === "p0" && failP0) {
                return new Promise((_r,rej) => { releaseP0 = rej; });
            }
            if (action === "pluginOpen") return {html:"",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"t",address};
            return {plugins:[]};
        }} as unknown as App;
    const root = new StandInElement("div"), panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"p",view:"v",title:"t"},{project:"p0"});
    panel.setVisible(true);
    await vi.waitFor(() => expect(releaseP0).toBeDefined());
    // 1) p0 fails with crashed -> hide -> switch to p1 while hidden -> show -> p1 MUST load!
    releaseP0(new RequestError("crashed","crash"));
    await settle();
    expect(inPage(root).querySelector("iframe")).toBeNull();
    expect(root.textContent).toContain("crashed");
    panel.setVisible(false);
    panel.setScope!({project:"p1"});
    panel.setVisible(true);
    await settle();
    expect(asked.filter(([a,p]) => a === "pluginOpen" && p.project === "p1")).toHaveLength(1);
    expect(inPage(root).querySelector("iframe")).toBeTruthy();

    // 2) In-flight crashed for p0 settling AFTER hidden switch to p2 must NOT poison stopped for p2!
    panel.setScope!({project:"p0"});
    await vi.waitFor(() => expect(asked.filter(([a,p]) => a === "pluginOpen" && p.project === "p0")).toHaveLength(2));
    panel.setVisible(false);
    panel.setScope!({project:"p2"});
    releaseP0(new RequestError("crashed","late crash"));
    await settle();
    panel.setVisible(true);
    await settle();
    expect(asked.filter(([a,p]) => a === "pluginOpen" && p.project === "p2")).toHaveLength(1);
    expect(inPage(root).querySelector("iframe")).toBeTruthy();
    panel.dispose();
});
it("omits revision on resources/read during teardown and ignores plugin-replaced while leaving", async () => {
    const asked: [string,Record<string,unknown>][] = [], sent: {id: number; method?: string}[] = [];
    let failReadReplaced = false;
    const app = {say:vi.fn(),onEvents:() => () => undefined,
        request:async (action: string, params: Record<string,unknown>) => {
            asked.push([action,params]);
            if (action === "pluginRead" && failReadReplaced) throw new RequestError("plugin-replaced","replaced");
            if (action === "pluginRead") return {contents:[]};
            if (action === "pluginOpen") return {html:"",tool:{name:"open"},result:{},state:[],reading:["save"],revision:"rev-1",title:"t",address};
            return {plugins:[]};
        }} as unknown as App;
    const root = new StandInElement("div"), panel = mountPluginView(root as unknown as HTMLElement,app,{plugin:"p",view:"v",title:"t"},{project:"home"});
    panel.setVisible(true);
    await settle();
    const source = {postMessage:(msg: {id: number; method?: string}) => { sent.push(msg); }};
    Object.assign(inPage(root).querySelector("iframe")!,{contentWindow:source});
    const hear = async (data: object) => {
        page.dispatchEvent(Object.assign(new Event("message"),{source,origin:new URL(address).origin,data:{jsonrpc:"2.0",...data}}));
        await settle();
    };
    await hear({method:"ui/notifications/initialized"});
    await hear({method:typedNotice});
    // Start teardown by switching project.
    panel.setScope!({project:"other"});
    await settle();
    const opensBefore = asked.filter(([a]) => a === "pluginOpen").length;
    const farewell = sent.find(m => m.method === "ui/resource-teardown")!;
    expect(farewell).toBeDefined();
    // resources/read during teardown omits revision.
    await hear({id:31,method:"resources/read",params:{uri:"ui://doc"}});
    const readCall = asked.find(([a]) => a === "pluginRead")!;
    expect(readCall[1]).toEqual({project:"home",plugin:"p",uri:"ui://doc"});
    expect("revision" in readCall[1]).toBe(false);
    // plugin-replaced error during teardown does NOT trigger a duplicate pluginOpen.
    failReadReplaced = true;
    await hear({id:32,method:"resources/read",params:{uri:"ui://doc"}});
    expect(asked.filter(([a]) => a === "pluginOpen")).toHaveLength(opensBefore);
    // Complete teardown cleanly.
    await hear({id:farewell.id,result:{}});
    expect(asked.filter(([a,p]) => a === "pluginOpen" && p.project === "other")).toHaveLength(1);
    panel.dispose();
});
