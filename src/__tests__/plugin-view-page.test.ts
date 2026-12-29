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
