import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Ask } from "../agent/application/asks.js";
import { inPage, standInPage, type StandInElement } from "./helpers/page-elements.js";

beforeEach(() => { standInPage(); });
afterEach(() => { vi.unstubAllGlobals(); });
const picture = () => Promise.resolve(undefined);

it("says on the card of a permission when it does not show everything, and offers the terminal", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), terminal = vi.fn(), ask: Ask = {id:"a",tool:"Bash",about:{command:"echo a"}};
    const card = (more: Partial<Ask>) => inPage(askCard({...ask,...more},{terminal,picture,decide:() => Promise.resolve(true)}));
    expect(card({}).textContent).not.toContain("전부가 아닙니다");
    const cut = card({cut:true}); expect(cut.textContent).toContain("전부가 아닙니다");
    cut.all.find(e => e.tag === "button" && e.textContent === "터미널에서 답하기")!.press(); expect(terminal).toHaveBeenCalledTimes(1);
});

it("shows the full name of a tool of another program on the card", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), text = (tool: string) => inPage(askCard({id:"a",tool,about:{x:"1"}},{terminal() {},picture,decide:() => Promise.resolve(true)})).textContent;
    expect(text("mcp__notes__folder_request")).toContain("mcp__notes__folder_request"); expect(text("mcp__notes__folder_request")).not.toContain("폴더 요청");
    expect(text("mcp__ccc_agent__thread_start")).toContain("스레드에 맡기기 · mcp__ccc_agent__thread_start");
});

it("names every step in the signed-in browser and shows typed text word for word", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(() => Promise.resolve(true));
    const act = (...steps: object[]) => inPage(askCard({id:"a",own:true,tool:"borrowed_act",about:{address:"https://shop.example/orders",reason:"확인합니다.",steps:JSON.stringify(steps),pictures:"0",size:"1280/720"}},{terminal() {},picture,decide})).textContent;
    const all = act({do:"tap",name:"주문"},{do:"type",name:"메모",text:"가 나"},{do:"type",name:"메모",text:""},{do:"choose",name:"크기",text:"크게"},{do:"key",text:"Enter"},{do:"back"},{do:"answer",name:"지울까요?",text:"yes"});
    for (const line of ["‘주문’ 누르기","‘메모’에 쓰기","가 나","‘메모’ 비우기","‘크기’에서 ‘크게’ 고르기","Enter 키 누르기","이전 페이지로 가기","‘지울까요?’에 ‘확인’ 누르기","AI가 shop.example에서 내 계정으로","AI의 설명: 확인합니다."]) expect(all).toContain(line);
    const lend = (about: Record<string,string>) => inPage(askCard({id:"b",own:true,tool:"device_borrow",about:{browser:"shop.example",address:"https://shop.example/",reason:"확인합니다.",...about}},{terminal() {},picture,decide}));
    expect(lend({}).textContent).not.toContain("제한 없이 실행 중");
    expect(act({do:"key",name:"메모",text:"Enter"})).toContain("‘메모’에서 Enter 키 누르기");
    expect(lend({more:"page"}).textContent).toContain("이 페이지를 열어도 될까요?");
    const local = lend({local:"yes"}); expect(local.textContent).toContain("제한 없이 실행 중");
    local.all.find(e => e.tag === "button" && e.textContent === "이 프로젝트에는 항상 빌려주기")!.press();
    expect(decide).toHaveBeenLastCalledWith(true,{keep:"project"});
});

it("asks about work outside of the container once, for this conversation, or not", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(() => Promise.resolve(false));
    const card = inPage(askCard({id:"a",own:true,tool:"thread_message",about:{thread:"영수증",text:"영수증 고치기"}},{terminal() {},picture,decide}));
    expect(card.textContent).toContain("‘영수증’ 스레드에 이 일을 맡길까요?"); expect(card.textContent).toContain("영수증 고치기");
    for (const [label,...given] of [["이번만 허락",true],["이 대화에서 계속 허락",true,{for:"always"}],["거절",false]] as const) {
        card.all.find(e => e.tag === "button" && e.textContent === label)!.press(); await new Promise(done => setTimeout(done)); expect(decide).toHaveBeenLastCalledWith(...given);
    }
});

it("says that an answer in own words is too long instead of cutting it", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(async () => true), question = "어디?";
    const card = inPage(askCard({id:"long",tool:"AskUserQuestion",about:{},choices:[{question,options:[{label:"여기"}]}]},{terminal() {},picture,decide}));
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

it("only CCC itself can ask with a card of CCC", async () => {
    const {askCard} = await import("../../web/talk/ask.js");
    for (const tool of ["borrowed_act","device_borrow","folder_request","thread_message"]) {
        const card = inPage(askCard({id:"x",tool,about:{address:"https://shop.example/"}},{terminal:() => undefined,picture:() => Promise.resolve(undefined),decide:() => Promise.resolve(true)}));
        expect(card.querySelector("strong")!.textContent).toBe("허락할까요?");
    }
});

it("shows a plan as text and asks about it in plain words, with everything else that it wants", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), decide = vi.fn(() => Promise.resolve(true)), about = {plan:"# 할인\n\n1. **시험**을 더합니다",planFilePath:"/home/u/.claude/plans/a.md"};
    const card = (more: Record<string,string> = {}, cut = false) => inPage(askCard({id:"p" + cut,tool:"ExitPlanMode",about:{...about,...more},cut},{terminal() {},picture:() => Promise.resolve(undefined),decide}));
    const plain = card(), text = plain.textContent;
    expect(text).toContain("이 계획대로 할까요?"); expect(plain.all.some(e => e.tag === "strong" && e.textContent === "시험")).toBe(true);
    for (const inner of ["ExitPlanMode","planFilePath","**"]) expect(text).not.toContain(inner);
    expect(card({allowedPrompts:"[Bash: npm test]"},true).textContent).toMatch(/npm test.*전부가 아닙니다/);
    plain.all.find(e => e.tag === "button" && e.textContent === "허락")!.press(); expect(decide).toHaveBeenCalledWith(true,undefined);
});
