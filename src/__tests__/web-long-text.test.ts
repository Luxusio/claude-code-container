import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App, type Change } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountAssistant } from "../../web/assistant/panel.js";
import { createTalk } from "../../web/talk/view.js";
import { inPage, standInPage, StandInElement } from "./helpers/page-elements.js";

// What the user writes for an agent stays, however long it is and whatever is drawn meanwhile.
type Field = StandInElement & {value: string; maxLength?: number; oninput(event: object): void};
beforeEach(() => {
    standInPage();
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    setPage({store:{on:() => () => undefined}} as never);
});
afterEach(() => { vi.unstubAllGlobals(); });
const settle = (ms = 0) => new Promise(done => setTimeout(done,ms));
const type = (field: Field, value: string) => {
    // As a browser does it with pasted text.
    field.value = field.maxLength ? value.slice(0,field.maxLength) : value;
    field.oninput({target:field});
};
const labelled = (root: StandInElement, label: string) => root.all.find(e => (e as unknown as {ariaLabel?: string}).ariaLabel === label || e.attributes.get("aria-label") === label) as Field;

function app() {
    const question = {id:"q",at:1,kind:"question",text:"어디에 둘까요?",choices:["여기"]}, offer = {id:"o",at:2,kind:"offer",text:"매일 확인",before:[]};
    const page = {entries:[question,offer],work:{},rules:{},more:false}, sent: [string,object][] = [];
    const send = async (action: string, params: object) => { sent.push([action,params]); };
    return {sent,app:{onEvents:() => () => undefined,failed:vi.fn(),open:vi.fn(),select:vi.fn(),
        request:async (action: string) => action === "projectList" ? {projects:[]} : action === "assistantSearch" ? {...page,entries:[]} : {...page,agreed:true,missed:{},status:{state:"idle"}},
        change:async ({run}: {run(s: typeof send): unknown}) => ({value:await run(send),told:false})} as unknown as App};
}
async function assistant() {
    const {app:own,sent} = app(), root = inPage(document.createElement("div")), panel = mountAssistant(root as unknown as HTMLElement,own);
    panel.setVisible(true);
    await settle();
    return {root,sent,panel};
}

it("keeps an answer that is being written while the user searches the conversation", async () => {
    const {root,sent,panel} = await assistant(), press = (name: string) => root.all.find(e => e.tag === "button" && e.textContent === name)!.press();
    type(labelled(root,"다른 답"),"저기 두세요");
    type(labelled(root,"자동으로 할 일"),"매주 확인");
    labelled(root,"대화에서 찾기").press();
    type(root.all.find(e => e.tag === "input") as Field,"없는 말");
    await settle(300);
    expect(labelled(root,"다른 답")).toBeUndefined();
    expect(panel.dirty!()).toBe(true);
    labelled(root,"대화에서 찾기").press();
    expect(labelled(root,"다른 답").value).toBe("저기 두세요");
    expect(labelled(root,"자동으로 할 일").value).toBe("매주 확인");
    press("답 보내기");
    press("자동화로 만들기");
    await settle();
    expect(sent).toContainEqual(["assistantAnswer",{question:"q",answer:"저기 두세요"}]);
    panel.dispose();
});

it("says that a text is too long for the main agent instead of cutting it", async () => {
    const {root,sent,panel} = await assistant(), field = labelled(root,"메인 에이전트에게 부탁하기"), long = "가".repeat(8200);
    type(field,long);
    expect(field.value).toBe(long);
    expect(root.textContent).toContain("한 번에 8,192자까지 보낼 수 있습니다. 8자를 줄이거나 나누어 보내세요.");
    labelled(root,"보내기").press();
    await settle();
    expect(sent).toEqual([]);
    type(field,long.slice(8));
    labelled(root,"보내기").press();
    await settle();
    expect(sent).toContainEqual(["assistantSay",expect.objectContaining({text:long.slice(8)})]);
    panel.dispose();
});

it.each([["aborted","보내지 않았습니다."],["busy","보내지 못했습니다. 바쁩니다"]])("says at the message why it was not sent: %s", async (code,words) => {
    const {app:own} = app(), talk = createTalk({...own,change:async ({run,shown}: Change<unknown>) => { expect(shown?.()).toBe(true); return {value:await run(own.request),told:false}; }} as App,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.show(undefined,true,false,{key:"k",project:"p",placeholder:"",empty:"",entries:[],say:async () => { throw new RequestError(code,"바쁩니다"); }});
    type(labelled(root,"세션에 할 말"),"안녕");
    labelled(root,"보내기").press();
    await settle();
    expect(root.textContent).toContain(words);
    expect(own.failed).not.toHaveBeenCalled();
    talk.dispose();
});

it("says that a text is too long for a session instead of cutting it", async () => {
    const say = vi.fn(async () => undefined), talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true);
    talk.show(undefined,true,false,{key:"k",project:"p",placeholder:"",empty:"",say});
    const field = labelled(root,"세션에 할 말"), long = "가".repeat(32_005);
    type(field,long);
    expect(field.value).toBe(long);
    expect(root.textContent).toContain("5자를 줄이거나 나누어 보내세요.");
    labelled(root,"보내기").press();
    expect(say).not.toHaveBeenCalled();
    type(field,long.slice(5));
    labelled(root,"보내기").press();
    await settle();
    expect(say).toHaveBeenCalledWith(expect.any(String),long.slice(5));
    talk.dispose();
});
