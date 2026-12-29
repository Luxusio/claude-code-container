import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { RunDetail } from "../../web/automation/model.js";
import { runDetail } from "../../web/automation/runs.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** What a run shows that waits like this, and where its buttons lead. */
function shown(wait: object) {
    const open = vi.fn(), root = new StandInElement("div");
    const run = {id:"r",rule:"a",name:"a",version:1,project:"p",createdAt:0,event:{type:"schedule",at:0,data:{}},status:"limit",retried:false,
        steps:[{id:"job",type:"session.delegate",activity:{path:"job",state:"waiting",attempts:[],wait:{id:"w",reason:"limit",key:"k",...wait}}}]} as unknown as RunDetail;
    const nodes = runDetail(run,{app:{open} as unknown as App,title:t => t,startedBy:t => t,act:async () => undefined,leave() { /* not asked for */ },replies:new Map()});
    root.append(...nodes.filter(n => !!n) as never[]);
    return {open,button:(label: string) => root.querySelectorAll("button").find(b => b.textContent.includes(label))};
}

it("leads to the environment of the project while a run waits for its container", () => {
    const {open,button} = shown({cause:"container",question:"실행 환경 화면에서 준비하세요."});
    button("실행 환경 열기")!.press();
    expect(open).toHaveBeenCalledWith("environments",{project:"p"});
    expect(shown({cause:"places"}).button("실행 환경 열기")).toBeUndefined();
});

it("ignores IME keyCode 229 Enter in reply input and falls back from null output session/project", () => {
    const select = vi.fn(), act = vi.fn(async () => undefined), root = new StandInElement("div");
    const run = {id:"r",rule:"a",name:"a",version:1,project:"proj-fallback",createdAt:0,event:{type:"manual",at:0,data:{}},status:"answer",retried:false,
        steps:[{id:"job",type:"session.delegate",activity:{path:"job",state:"waiting",session:"sess-fallback",output:{session:null,project:null},attempts:[],
            wait:{id:"w1",reason:"answer",key:"k",question:"답하세요",fixed:false}}}]} as unknown as RunDetail;
    const replies = new Map<string,string>([["r w1","가"]]);
    const nodes = runDetail(run,{app:{select} as unknown as App,title:t => t,startedBy:t => t,act,leave() { /* noop */ },replies});
    root.append(...nodes.filter(n => !!n) as never[]);
    // Fallback renders 세션 열기 using a.session and r.project when output fields are null.
    const openSession = root.querySelectorAll("button").find(b => b.textContent.includes("세션 열기"));
    expect(openSession).toBeDefined();
    openSession!.press();
    expect(select).toHaveBeenCalledWith({project:"proj-fallback",session:"sess-fallback"});
    // IME Enter (keyCode 229) must NOT submit reply.
    const sendBtn = root.querySelectorAll("button").find(b => b.textContent.includes("답변 보내기"))!;
    (sendBtn as unknown as {click: () => void}).click = () => { sendBtn.press(); };
    const field = root.querySelector("input")!;
    field.dispatchEvent(Object.assign(new Event("keydown"),{key:"Enter",isComposing:false,keyCode:229}));
    expect(act).not.toHaveBeenCalled();
    field.dispatchEvent(Object.assign(new Event("keydown"),{key:"Enter",isComposing:false,keyCode:13}));
    expect(act).toHaveBeenCalledWith("automationAnswer",{wait:"w1",text:"가"});
});

it("passes ask() AbortSignal to run cancel confirmation", async () => {
    const confirm = vi.fn(async () => false), act = vi.fn(async () => undefined), root = new StandInElement("div");
    const signal = new AbortController().signal;
    const run = {id:"r",rule:"a",name:"a",version:1,project:"p",createdAt:0,event:{type:"manual",at:0,data:{}},status:"running",retried:false,steps:[]} as unknown as RunDetail;
    const nodes = runDetail(run,{app:{confirm} as unknown as App,title:t => t,startedBy:t => t,act,leave() { /* noop */ },replies:new Map(),ask:() => signal});
    root.append(...nodes.filter(n => !!n) as never[]);
    const cancelBtn = root.querySelectorAll("button").find(b => b.textContent.includes("실행 취소"))!;
    cancelBtn.press();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect((confirm.mock.calls as unknown as [{signal?: AbortSignal}][])[0][0].signal).toBe(signal);
    expect(act).not.toHaveBeenCalled();
});
