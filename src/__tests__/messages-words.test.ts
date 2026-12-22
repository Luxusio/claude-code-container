// The message panel gets the facts of every session from the server and says the same as the list of sessions.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMessageFeature } from "../agent/presentation/feature.js";
import { sessionWords } from "../agent/domain/index.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage, type Page } from "../../web/app/page.js";
import { mount } from "../../web/messages/panel.js";
import { inPage, standInPage, StandInElement } from "./helpers/page-elements.js";

const project = randomUUID(), root = randomUUID(), child = randomUUID();
type Listed = Record<string,unknown> & {state: string; phase: string; job: boolean};
beforeEach(() => {
    standInPage();
    // What this panel uses beyond the shared parts.
    Object.assign(StandInElement.prototype,{contains:() => false,checkValidity:() => true,querySelector(this: StandInElement, selector: string) {
        return this.all.find(e => e.tag === selector || e.className.split(" ").includes(selector.slice(1))) ?? null;
    }});
    // Nothing is in the page before the panel puts it there.
    const create = document.createElement.bind(document);
    document.createElement = ((tag: string) => Object.assign(create(tag),{isConnected:false})) as typeof document.createElement;
});
afterEach(() => { vi.unstubAllGlobals(); });

/** The panel of a session and its child, which have the same facts, with the real answer of the server. */
async function shown({state,phase,job,...more}: Listed) {
    const list = [root,child].map(id => ({id,title:"Codex",state,refs:{runtime:"codex"},source:"ccc",agent:{phase,job,queued:0},...(id === child ? {parent:root} : {}),...more}));
    const served = [...list];
    const agents = [root,child].map(id => ({id,phase,mode:job ? "job" : "terminal",receives:true,queued:0}));
    const registry = {list:() => agents,connected:() => false,messages:() => []};
    const {actions} = createMessageFeature({services:{delegation:{registry:() => registry}},sessions:{list:async () => ({sessions:served})}} as unknown as FeatureContext);
    const {run} = actions!.messageList as unknown as {run(input: object): Promise<unknown>};
    const listeners = new Set<() => void>(), signals = new Set<(events: object[], gap: boolean) => void>(), failed = vi.fn();
    setPage({store:{on(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        session:(_project: string, id: string) => list.find(s => s.id === id)}} as unknown as Page);
    const element = new StandInElement("div"), request = vi.fn(async (_action: string, params: object) => {
        try { return await run(params); }
        catch (error) { throw new RequestError((error as {code: string}).code,(error as Error).message); }
    });
    const app = {request,failed,onEvents(_types: string[], handle: (events: object[], gap: boolean) => void) { signals.add(handle); return () => { signals.delete(handle); }; }};
    const panel = mount(element as never,app as unknown as App,{project,session:root});
    panel.setVisible(true);
    const badge = () => inPage(element).all.find(e => e.className.startsWith("ui-badge"));
    await vi.waitFor(() => expect(badge()).toBeDefined());
    return {list,served,element,request,failed,panel,badge,
        listChanged() { for (const listener of listeners) listener(); },
        signal() { for (const handle of signals) handle([{type:"delegate.changed",project}],false); }};
}

it.each([
    [{state:"lost",phase:"unknown",job:false},"연결 유실"],
    [{state:"exited",phase:"unknown",job:false},"종료됨"],
    [{state:"exited",phase:"unknown",job:true},"종료됨 · 결과 미확인"],
    [{state:"exited",phase:"running",job:true},"종료됨 · 결과 확인 중"],
    [{state:"unknown",phase:"unknown",job:false},"상태 미확인"],
    [{state:"exited",phase:"completed",job:false,exitCode:2},"오류로 종료됨 (코드 2)"],
    [{state:"running",phase:"open",job:false,activity:{state:"waiting",since:1}},"답변 필요"],
] as [Listed,string][])("%o is %s",async (facts,label) => {
    const {element,badge,panel} = await shown(facts), note = element.textContent;
    expect(badge()!.textContent).toBe(label);
    if (facts.phase === "open") expect(note).toContain("입력 중인 글은 건드리지 않습니다.");
    else expect(note).toContain(label + ". 메시지를 받을 수 없습니다.");
    expect(badge()!.className.split(" ")[1]).toBe(sessionWords({...facts,runtime:"codex",activity:(facts.activity as {state: "waiting"} | undefined)?.state} as never).tone);
    panel.dispose();
});

it("says what the list says as soon as the list says it", async () => {
    const {list,element,badge,panel,request,listChanged} = await shown({state:"exited",phase:"unknown",job:false,exitCode:3});
    expect(element.textContent).toContain("오류로 종료됨 (코드 3). 메시지를 받을 수 없습니다.");
    for (const s of list) Object.assign(s,{completed:true});
    listChanged();
    expect(element.textContent).toContain("완료로 표시함. 메시지를 받을 수 없습니다.");
    expect(badge()!.textContent).toBe("완료로 표시함");
    // Taken back while nobody saw the panel.
    panel.setVisible(false);
    for (const s of list) Object.assign(s,{completed:false});
    listChanged();
    expect(badge()!.textContent).toBe("완료로 표시함");
    panel.setVisible(true);
    expect(badge()!.textContent).toBe("오류로 종료됨 (코드 3)");
    expect(request).toHaveBeenCalledTimes(1);
    panel.dispose();
});

it.each(["the list","the server"])("ends quietly when %s no longer has the session", async first => {
    const {list,served,element,panel,failed,listChanged,signal} = await shown({state:"exited",phase:"unknown",job:false});
    if (first === "the list") {
        list.splice(0,1);
        listChanged();
    } else {
        served.splice(0,1);
        signal();
    }
    await vi.waitFor(() => expect(element.textContent).toBe("세션을 선택하세요."));
    expect(failed).not.toHaveBeenCalled();
    panel.dispose();
});
