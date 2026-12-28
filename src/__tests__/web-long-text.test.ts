import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountAssistant } from "../../web/assistant/panel.js";
import { runDetail } from "../../web/automation/runs.js";
import { mountNotices } from "../../web/inbox/panel.js";
import { mount as mountLive } from "../../web/live/panel.js";
import { mount as mountMessages } from "../../web/messages/panel.js";
import { createTalk } from "../../web/talk/view.js";
import { mountItem } from "../../web/tasks/item.js";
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

it("keeps what the user is writing in sight when the conversation cannot go on meanwhile", async () => {
    const say = vi.fn(async () => undefined), talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root);
    const show = (cannot?: string) => { talk.show(undefined,true,false,{key:"k",project:"p",placeholder:"",empty:"",entries:[],say,...(cannot ? {cannot} : {})}); };
    const field = labelled(root,"세션에 할 말"), box = root.all.find(e => e.className === "talk-compose")!;
    talk.setVisible(true);
    show();
    type(field,"반쯤 쓴 말");
    expect(talk.writes("k")).toBe(true);
    show("다른 창에서 보관했습니다.");
    expect([box.hidden,field.value]).toEqual([false,"반쯤 쓴 말"]);
    expect(root.textContent).toContain("쓴 글은 여기에 남아 있으니");
    labelled(root,"보내기").press();
    expect(say).not.toHaveBeenCalled();
    show();
    labelled(root,"보내기").press();
    await settle();
    expect(say).toHaveBeenCalledWith(expect.any(String),"반쯤 쓴 말");
    show("다른 창에서 보관했습니다.");
    expect(box.hidden).toBe(true);
    talk.dispose();
});

/** One session, a task of it, a notice and an open app, as every page asks for them. */
function everywhere() {
    const session = {id:"s",title:"s",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}}, sent: string[] = [];
    const task = {id:"t",project:"p",title:"일",state:"doing",session:"s",steps:[],log:[],pieces:[],shown:{state:"doing"}};
    const notice = {id:"n",title:"질문",kind:"question",state:"open",feature:"agent",answerable:true,reply:true,attention:true,read:false,at:1,revision:1};
    const answers: Record<string,object> = {messageList:{session:{id:"s",receives:true,queued:0,delegates:false,parentMissing:false},others:[],elsewhere:[],messages:[]},
        projectList:{projects:[{id:"p",name:"p"}]},settingsRead:{},inboxList:{notices:[notice]},taskList:{tasks:[task]},taskRead:{task},sessionList:{sessions:[session]},boardOf:{},liveList:{screens:[{id:"1",kind:"web",title:"앱",address:""}]}};
    setPage({store:{on:() => () => undefined,sessions:() => [session],session:() => session,projects:() => []}} as never);
    const send = async (action: string) => { sent.push(action); return {}; };
    return {sent,app:{onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),request:async (action: string) => answers[action],
        change:async ({run}: {run(s: typeof send): unknown}) => ({value:await run(send),told:true})} as unknown as App};
}
const scope = {project:"p",session:"s"};
it.each<[string,string,string,number,(root: HTMLElement,app: App) => {setVisible?(next: boolean): void} | void]>([
    ["a message to a session","보낼 메시지","보내기",8192,(root,app) => mountMessages(root,app,scope)],
    ["the work of a child","자식 세션이 할 일","자식 만들기",8192,(root,app) => mountMessages(root,app,scope)],
    ["an answer in the inbox","질문 답변","답변 보내기",8192,(root,app) => mountNotices(root,app)],
    ["an answer on the first page","질문 답변","답변 보내기",8192,(root,app) => mountNotices(root,app,{count() {},shows:() => true,key:() => "k"})],
    ["a word about a task","이 작업에 대해 말하기","보내기",8192,(root,app) => { const item = mountItem(root,app,() => undefined); item.show("t"); return item; }],
    ["a word about an app","고칠 점 말하기","보내기",6000,(root,app) => mountLive(root,app,scope)],
    ["another answer to the main agent","다른 답","답 보내기",8192,root => {
        const {app:own} = app(), panel = mountAssistant(root,own); return panel; }],
    ["an answer to an automation","답변","답변 보내기",8192,(root,app) => {
        const wait = {id:"w",reason:"answer"}, activity = {path:"a",state:"waiting",attempts:[],wait}, act = async () => undefined;
        root.append(...[runDetail({id:"r",name:"r",status:"answer",wait,createdAt:1,event:{type:"manual"},steps:[{id:"a",operation:"o",activity}]} as never,
            {app,title:() => "",startedBy:() => "",act,leave() {},replies:new Map()})].flat().filter(c => !!c)); }],
])("keeps %s that is too long, and says so at its button",async (_what,label,name,most,open) => {
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    vi.stubGlobal("HTMLElement",StandInElement);
    const create = document.createElement.bind(document);
    Object.assign(document,{createElement(tag: string) {
        const made = inPage(create(tag)), {classList} = made;
        Object.defineProperties(made,{childNodes:{get:() => made.children},
            classList:{get:() => ({...classList,contains:(name: string) => made.className.split(" ").includes(name)})}});
        return made;
    }});
    vi.stubGlobal("WebSocket",class extends EventTarget { send() {} close() {} });
    const {app:own,sent} = everywhere(), root = inPage(document.createElement("div")), panel = open(root as unknown as HTMLElement,own);
    panel?.setVisible?.(true);
    await settle(20);
    const field = labelled(root,label), long = "가".repeat(most + 7);
    const button = root.all.filter(e => e.tag === "button" && (e.textContent === name || e.attributes.get("aria-label") === name)).at(-1)!;
    type(field,long);
    expect(field.value).toBe(long);
    expect(button.attributes.get("aria-description")).toContain("7자를 줄이거나 나누어 보내세요.");
    button.press();
    await settle();
    expect(sent).toEqual([]);
    type(field,long.slice(7));
    expect(button.attributes.get("aria-disabled")).toBeUndefined();
    panel?.setVisible?.(false);
});
