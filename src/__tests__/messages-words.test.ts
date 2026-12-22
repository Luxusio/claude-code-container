// The message panel gets the facts of every session from the server and says the same as the list of sessions.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMessageFeature } from "../agent/presentation/feature.js";
import { sessionWords } from "../agent/domain/index.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { App } from "../../web/app/contract.js";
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

/** The real answer of the server for a session and its child, which have the same facts. */
async function shown({state,phase,job,...more}: Listed) {
    const list = [root,child].map(id => ({id,title:"Codex",state,refs:{runtime:"codex"},source:"ccc",...(id === child ? {parent:root} : {}),...more}));
    const agents = [root,child].map(id => ({id,phase,mode:job ? "job" : "terminal",receives:true,queued:0}));
    const registry = {list:() => agents,connected:() => false,messages:() => []};
    const {actions} = createMessageFeature({services:{delegation:{registry:() => registry}},sessions:{list:async () => ({sessions:list})}} as unknown as FeatureContext);
    const {run} = actions!.messageList as unknown as {run(input: object): Promise<unknown>};
    const element = new StandInElement("div");
    const app = {request:async (_action: string, params: object) => run(params),onEvents:() => () => undefined,failed(error: unknown) { throw error; }};
    const panel = mount(element as never,app as unknown as App,{project,session:root});
    panel.setVisible(true);
    await vi.waitFor(() => expect(inPage(element).all.some(e => e.className.startsWith("ui-badge"))).toBe(true));
    const badge = inPage(element).all.find(e => e.className.startsWith("ui-badge"))!;
    const note = element.textContent;
    panel.dispose();
    return {note,badge:badge.textContent,tone:badge.className.split(" ")[1]};
}

it.each([
    [{state:"lost",phase:"unknown",job:false},"연결 유실"],
    [{state:"exited",phase:"unknown",job:false},"종료됨"],
    [{state:"exited",phase:"unknown",job:true},"종료됨 · 결과 미확인"],
    [{state:"unknown",phase:"unknown",job:false},"상태 미확인"],
    [{state:"exited",phase:"completed",job:false,exitCode:2},"오류로 종료됨 (코드 2)"],
    [{state:"running",phase:"open",job:false,activity:{state:"waiting",since:1}},"답변 필요"],
] as [Listed,string][])("%o is %s",async (facts,label) => {
    const {note,badge,tone} = await shown(facts);
    expect(badge).toBe(label);
    if (facts.phase === "open") expect(note).toContain("입력 중인 글은 건드리지 않습니다.");
    else expect(note).toContain(label + ". 메시지를 받을 수 없습니다.");
    expect(tone).toBe(sessionWords({...facts,runtime:"codex",activity:(facts.activity as {state: "waiting"} | undefined)?.state} as never).tone);
});
