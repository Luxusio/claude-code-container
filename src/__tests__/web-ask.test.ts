import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Ask } from "../agent/application/asks.js";
import { inPage, standInPage, type StandInElement } from "./helpers/page-elements.js";

beforeEach(() => { standInPage(); });
afterEach(() => { vi.unstubAllGlobals(); });

it("says on the card of a permission when it does not show everything, and offers the terminal", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), terminal = vi.fn(), ask: Ask = {id:"a",tool:"Bash",about:{command:"echo a"}};
    const card = (more: Partial<Ask>) => inPage(askCard({...ask,...more},{terminal,decide:() => Promise.resolve(true)}));
    expect(card({}).textContent).not.toContain("전부가 아닙니다");
    const cut = card({cut:true}); expect(cut.textContent).toContain("전부가 아닙니다");
    cut.all.find(e => e.tag === "button" && e.textContent === "터미널에서 답하기")!.press(); expect(terminal).toHaveBeenCalledTimes(1);
});

it("shows the full name of a tool of another program on the card", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), text = (tool: string) => inPage(askCard({id:"a",tool,about:{x:"1"}},{terminal() {},decide:() => Promise.resolve(true)})).textContent;
    expect(text("mcp__notes__folder_request")).toContain("mcp__notes__folder_request"); expect(text("mcp__notes__folder_request")).not.toContain("폴더 요청");
    expect(text("mcp__ccc_agent__thread_start")).toContain("스레드에 맡기기 · mcp__ccc_agent__thread_start");
});

it("asks about work outside of the container once, for this conversation, or not", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(() => Promise.resolve(false));
    const card = inPage(askCard({id:"a",tool:"thread_message",about:{thread:"영수증",text:"영수증 고치기"}},{terminal() {},decide}));
    expect(card.textContent).toContain("‘영수증’ 스레드에 이 일을 맡길까요?"); expect(card.textContent).toContain("영수증 고치기");
    for (const [label,...given] of [["이번만 허락",true],["이 대화에서 계속 허락",true,{for:"always"}],["거절",false]] as const) {
        card.all.find(e => e.tag === "button" && e.textContent === label)!.press(); await new Promise(done => setTimeout(done)); expect(decide).toHaveBeenLastCalledWith(...given);
    }
});

it("says that an answer in own words is too long instead of cutting it", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(async () => true), question = "어디?";
    const card = inPage(askCard({id:"long",tool:"AskUserQuestion",about:{},choices:[{question,options:[{label:"여기"}]}]},{terminal() {},decide}));
    const field = card.querySelector("input")! as StandInElement & {value: string; maxLength?: number; oninput(event: object): void}, send = card.all.find(e => e.tag === "button" && e.textContent === "답하기")!;
    // As a browser does it with pasted text.
    const paste = (text: string) => { field.value = field.maxLength ? text.slice(0,field.maxLength) : text; field.oninput({target:field}); };
    paste("가".repeat(8003));
    send.press();
    expect(decide).not.toHaveBeenCalled();
    expect(send.attributes.get("aria-description")).toContain("3자를 줄이거나 나누어 보내세요.");
    paste("가".repeat(8000));
    send.press();
    expect(decide).toHaveBeenCalledWith(true,{[question]:"가".repeat(8000)});
});

it("shows a plan as text and asks about it in plain words, with everything else that it wants", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(() => Promise.resolve(true)), about = {plan:"# 할인\n\n1. **시험**을 더합니다",planFilePath:"/home/u/.claude/plans/a.md"};
    const card = (more: Record<string,string> = {}, cut = false) => inPage(askCard({id:"p" + cut,tool:"ExitPlanMode",about:{...about,...more},cut},{terminal() {},decide}));
    const plain = card(), text = plain.textContent;
    expect(text).toContain("이 계획대로 할까요?"); expect(plain.all.some(e => e.tag === "strong" && e.textContent === "시험")).toBe(true);
    for (const inner of ["ExitPlanMode","planFilePath","**"]) expect(text).not.toContain(inner);
    expect(card({allowedPrompts:"[Bash: npm test]"},true).textContent).toMatch(/npm test.*전부가 아닙니다/);
    plain.all.find(e => e.tag === "button" && e.textContent === "허락")!.press(); expect(decide).toHaveBeenCalledWith(true,undefined);
});
