import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App, type Change } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Rows, Words } from "../../web/app/written-rows.js";
import { mountAssistant } from "../../web/assistant/panel.js";
import { runDetail } from "../../web/automation/runs.js";
import { startView } from "../../web/automation/start.js";
import { mountNotices } from "../../web/inbox/panel.js";
import { mount as mountLive } from "../../web/live/panel.js";
import { mount as mountMessages } from "../../web/messages/panel.js";
import { createTalk } from "../../web/talk/view.js";
import { mountItem } from "../../web/tasks/item.js";
import { inPage, standInPage, StandInElement } from "./helpers/page-elements.js";

const told = vi.hoisted(() => [] as unknown[]);
vi.mock("../../web/ui/organisms/toast.js",() => ({toast:(content: unknown) => { told.push(content); return () => { /* gone */ }; }}));

// What the user writes for an agent stays, however long it is and whatever is drawn meanwhile.
type Field = StandInElement & {value: string; maxLength?: number; oninput(event: object): void};
beforeEach(() => {
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    standInPage();
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    setPage({store:{on:() => () => undefined,sessions:() => []}} as never);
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
    const {app:own,sent} = app(), root = inPage(document.createElement("div")), panel = mountAssistant(root as unknown as HTMLElement,own,{open() {},back() {}});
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

it.each([true,false])("takes words for the main agent before its conversation is read, and asks first if the user has not agreed yet: %s", async known => {
    const {app:own} = app(), root = inPage(document.createElement("div")), sent: string[] = [], confirm = vi.fn(async () => true);
    let agreed = known, read!: () => void;
    const reading = new Promise<void>(done => { read = done; }), request = own.request as (action: string, params: object) => Promise<object>;
    const send = async (action: string) => { if (action === "assistantSay" && !agreed) throw new RequestError("not-agreed","The user has not agreed yet."); if (action === "assistantAgree") agreed = true; sent.push(action); };
    const panel = mountAssistant(root as unknown as HTMLElement,{...own,confirm,request:async (action: string, params: object) => { await reading; return {...await request(action,params),...(action === "assistantRead" ? {agreed} : {})}; },
        change:async ({run}: {run(s: typeof send): unknown}) => ({value:await run(send),told:false})} as unknown as App);
    panel.setVisible(true);
    const field = labelled(root,"메인 에이전트에게 부탁하기");
    type(field,"배포해 줘");
    labelled(root,"보내기").press();
    await settle();
    expect(sent).toEqual(known ? ["assistantSay"] : []);
    read();
    await vi.waitFor(() => { expect(sent.filter(s => s !== "assistantSeen")).toEqual(known ? ["assistantSay"] : ["assistantAgree","assistantSay"]); });
    expect(confirm).toHaveBeenCalledTimes(known ? 0 : 1);
    expect(field.value).toBe("");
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
    talk.setVisible(true);
    talk.show(undefined,true,false,{key:"k",project:"p",placeholder:"",empty:"",entries:[],say:async () => { throw new RequestError(code,"바쁩니다"); }});
    type(labelled(root,"세션에 할 말"),"안녕");
    labelled(root,"보내기").press();
    await settle();
    expect(root.textContent).toContain(words);
    expect(own.failed).not.toHaveBeenCalled();
    talk.dispose();
});

it("says that a text is too long for a session instead of cutting it", async () => {
    const say = vi.fn(async () => "s"), talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root);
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
    expect(say).toHaveBeenCalledWith(expect.any(String),long.slice(5),expect.any(Function),undefined,undefined);
    talk.dispose();
});

const opened = (more: object) => ({key:"k",project:"p",placeholder:"",empty:"",entries:[],say:async () => "s",...more});
it("says that the program ended before it answered, and where the reason is", async () => {
    const terminal = vi.fn(), its = opened({key:"other",say:async () => "first"}), talk = createTalk(app().app,{terminal,changed() {}}), root = inPage(talk.root), at = (state: string) => talk.show({id:"first",project:"p",state,refs:{runtime:"claude"}} as never,true,false,its);
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    at("running"); expect(root.textContent).toContain("대화를 시작하는 중입니다");
    at("exited"); expect(root.textContent).toContain("답하기 전에 프로그램이 끝났습니다");
    [...root.querySelectorAll("button")].find(b => b.textContent.includes("까닭 보기"))!.press(); expect(terminal).toHaveBeenCalled(); talk.dispose();
});

it.each([["다시 보내기",2,true],["지우기",1,false]])("lets the user do something about words whose program ended without them: %s", async (what, times, stays) => {
    const say = vi.fn(async (_id: string, _text: string) => "first"), its = opened({key:"ended " + what,say}), own = app();
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async () => ({value:{taken:false}}))})) as never;
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    talk.show({id:"first",project:"p",state:"exited",refs:{runtime:"claude"}} as never,true,false,its);
    [...root.querySelectorAll("button")].find(b => b.textContent.includes(what))!.press(); await settle(); await settle();
    // Sent again it has a number of its own: the first one is done for the server.
    expect(new Set(say.mock.calls.map(c => c[0])).size).toBe(times); expect(say.mock.calls.every(c => c[1] === "안녕")).toBe(true);
    expect(root.textContent.includes("안녕")).toBe(stays); talk.dispose();
});

it("does not call words lost while what came since is still being read", async () => {
    const its = opened({key:"late"}), talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root), lost = "전달됐는지 확인하지 못했습니다";
    vi.useFakeTimers();
    try {
        talk.setVisible(true); talk.show(undefined,true,false,its);
        type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await vi.advanceTimersByTimeAsync(61_000);
        talk.show(undefined,true,false,{...its,stale:true} as never); expect(root.textContent).toContain("안녕"); expect(root.textContent).not.toContain(lost); expect(root.textContent).not.toContain("다시 보내기");
        talk.show(undefined,true,false,its); expect(root.textContent).toContain(lost);
        talk.show(undefined,true,false,{...its,entries:[{id:"u",at:Date.now(),kind:"user",text:"안녕"}]} as never); expect(root.textContent).not.toContain(lost);
    } finally { vi.useRealTimers(); talk.dispose(); }
});

it("shows how a conversation went on after its session has left the list", async () => {
    const its = opened({key:"left"}), own = app(), entry = (id: string, kind: string, text: string) => ({id,at:Date.now(),kind,text});
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[entry("u","user","안녕")],listens:true,busy:true,said:[],entered:[]})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show({id:"s",project:"p",state:"running",refs:{runtime:"claude"}} as never,true,false,its); await settle(); expect(root.textContent).toContain("안녕");
    const later = {...its,entries:[entry("u","user","안녕"),entry("a","answer","다 했습니다")]};
    talk.show(undefined,true,false,{...its,entries:[],stale:true} as never); expect(root.textContent).toContain("안녕");
    talk.show(undefined,true,false,{...later,stale:false,later:true} as never); expect(root.textContent).toContain("다 했습니다");
    // It goes on elsewhere, and that is being read.
    talk.show(undefined,true,false,{...later,stale:true,later:true} as never); expect(root.textContent).toContain("다 했습니다"); talk.dispose();
});

it("offers what never arrived although its session has left the list, and takes it back there before it is sent again", async () => {
    const own = app(), said = {id:"w",text:"이어서 고쳐 줘",at:1,reach:"kept",project:"p",session:"gone"}, dropped = vi.fn(), say = vi.fn(async (_id: string, _text: string) => "next"), its = opened({key:"kept",say}), asked: object[] = [];
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async (action: string, params: object) => { asked.push({action,...params}); return {taken:true}; })})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show(undefined,true,false,{...its,entries:[],later:true,stale:false,said:[said],drop:dropped} as never);
    expect(root.textContent).toContain("앞의 일이 끊겨 보내지 않았습니다");
    [...root.querySelectorAll("button")].find(b => b.textContent === "보내기" && b.className.includes("quiet"))!.press(); await settle(); await settle();
    expect(asked[0]).toEqual({action:"talkUnsay",project:"p",session:"gone",requestId:"w"}); expect(dropped).toHaveBeenCalledWith("w");
    expect(say).toHaveBeenCalledOnce(); expect(say.mock.calls[0][1]).toBe("이어서 고쳐 줘"); talk.dispose();
});

it("keeps the text when the answer to taking it back is lost, and offers it again", async () => {
    const own = app(), said = {id:"w",text:"이어서 고쳐 줘",at:1,reach:"unsure"}; let news!: (answer: object) => void; const sent: {action: string; text?: string; requestId?: string}[] = [];
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async (action: string, params: object) => { sent.push({action,...params}); if (action === "talkUnsay") throw new Error("lost"); })})) as never;
    const now = {entries:[],listens:true,busy:false,entered:[]};
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(done => { news = done; }) : Promise.resolve({...now,state:"1",said:[said]})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root), again = () => [...root.querySelectorAll("button")].find(b => b.textContent === "다시 보내기")!;
    talk.setVisible(true); talk.show({id:"lost-answer",project:"p",state:"running",refs:{runtime:"claude"}} as never,true); await settle();
    again().press(); await settle(); news({...now,state:"2",said:[],taken:["w"]}); await settle();
    expect(root.textContent).toContain("이어서 고쳐 줘"); expect(root.textContent).toContain("다시 보내지 못했습니다");
    again().press(); await settle();
    expect(sent.at(-1)).toMatchObject({action:"talkSay",text:"이어서 고쳐 줘"}); expect(sent.at(-1)!.requestId).not.toBe("w"); talk.dispose();
});

it("gives words that the user deleted before they were sent back into the field, above what is there by now", async () => {
    const talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show(undefined,true,false,opened({key:"early",say:async () => { throw new RequestError("busy","바쁩니다"); }}));
    const field = labelled(root,"세션에 할 말"), press = (where: StandInElement, name: string) => [...where.querySelectorAll("button")].find(b => b.textContent.includes(name))!.press();
    type(field,"너무 일찍 보낸 긴 글"); labelled(root,"보내기").press(); await settle();
    press(root,"지우기"); await settle();
    expect(root.textContent).not.toContain("너무 일찍 보낸 긴 글");
    type(field,"새로 쓰는 글"); press(inPage(told.at(-1)),"입력란에 되살리기");
    expect(field.value).toBe("너무 일찍 보낸 긴 글\n\n새로 쓰는 글"); talk.dispose();
});

it("does not say twice what a program had entered before it ended, when the page has not read that yet", async () => {
    let reads = 0; const say = vi.fn(async (_id: string, _text: string) => "first"), its = opened({key:"twice",say}), own = app();
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async () => ({value:{taken:false}}))})) as never;
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"" + ++reads,entries:reads > 1 ? [{id:"u",at:Date.now(),kind:"user",text:"안녕"}] : [],listens:false,busy:false,said:[],entered:[]})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    talk.show({id:"first",project:"p",state:"exited",refs:{runtime:"claude"}} as never,true,false,its);
    [...root.querySelectorAll("button")].find(b => b.textContent.includes("다시 보내기"))!.press(); await settle(); await settle();
    expect(say).toHaveBeenCalledOnce(); expect(root.textContent).toContain("안녕"); talk.dispose();
});

it("sends words again only once, however often the button is pressed while it is drawn anew", async () => {
    let go = () => {}; const held = new Promise<void>(done => { go = done; }), say = vi.fn(async (_id: string, _text: string) => "first"), its = opened({key:"pressed",say}), own = app();
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async () => { await held; return {value:{taken:false}}; })})) as never;
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]})) as never;
    const talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root), at = (more = {}) => talk.show({id:"first",project:"p",state:"exited",refs:{runtime:"claude"}} as never,true,false,{...its,...more});
    const press = () => [...root.querySelectorAll("button")].find(b => b.textContent.includes("다시 보내기"))!.press();
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    at(); press(); await settle(); at({held:true}); press(); await settle();
    go(); await settle(); await settle();
    expect(say).toHaveBeenCalledTimes(2); talk.dispose();
});

it("says that nothing was sent while the user has to decide about the container", async () => {
    const talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root), its = opened({say:() => new Promise(() => undefined)});
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    expect(root.textContent).toContain("대화를 시작하는 중입니다");
    talk.show(undefined,true,false,{...its,held:true});
    expect(root.textContent).toContain("아직 보내지 않았습니다"); expect(root.textContent).not.toContain("대화를 시작하는 중입니다"); talk.dispose();
});

it("keeps saying that the words go with the start while the program looks as if it asked something", async () => {
    const say = vi.fn(async () => "first"), its = opened({key:"asks",say}), own = app(), talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root);
    own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async () => ({value:{taken:false}}))})) as never;
    own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]})) as never;
    talk.setVisible(true); talk.show(undefined,true,false,its);
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    talk.show({id:"first",project:"p",state:"running",createdAt:Date.now(),activity:{state:"waiting",since:Date.now()},refs:{runtime:"claude"}} as never,true,false,its); await settle();
    expect(root.textContent).toContain("시작하면 전달합니다"); talk.dispose();
});

it("goes on sending the user to the terminal when the same wait is noticed once more", async () => {
    const own = app(), talk = createTalk(own.app,{terminal() {},changed() {}}), root = inPage(talk.root), look = root.all.find(e => e.tag === "button" && e.textContent.includes("터미널에서 답하기"))!;
    let read = false;
    own.app.request = (() => read ? new Promise(() => undefined) : (read = true, Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]}))) as never;
    const shows = async (state: string, since: number) => { talk.show({id:"first",project:"p",state:"running",createdAt:1,activity:{state,since},refs:{runtime:"claude"}} as never,true); await settle(20); return !look.hidden; };
    talk.setVisible(true); expect(await shows("waiting",1)).toBe(false);
    await settle(1600); expect(await shows("waiting",1)).toBe(true);
    expect(await shows("waiting",2)).toBe(true);
    // It went on meanwhile, so the next question is a new one.
    expect(await shows("working",3)).toBe(false); expect(await shows("waiting",4)).toBe(false); talk.dispose();
});

it("leads to the terminal when a start takes long, and says nothing of that before", async () => {
    vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
    try {
        const terminal = vi.fn(), its = opened({key:"slow",say:vi.fn(async () => "first")}), own = app(), talk = createTalk(own.app,{terminal,changed() {}}), root = inPage(talk.root), settled = () => vi.advanceTimersByTimeAsync(20);
        own.app.change = (async ({run}: {run(send: unknown): Promise<unknown>}) => ({value:await run(async () => ({value:{taken:false}}))})) as never;
        own.app.request = ((_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]})) as never;
        const open = () => [...root.querySelectorAll("button")].find(b => b.textContent.includes("터미널 열기"));
        talk.setVisible(true); talk.show(undefined,true,false,its);
        type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settled();
        talk.show({id:"first",project:"p",state:"running",createdAt:Date.now(),refs:{runtime:"claude"}} as never,true,false,its); await settled();
        expect(root.textContent).toContain("시작하면 전달합니다"); expect(open()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(root.textContent).toContain("아직 시작하는 중입니다"); open()!.press(); expect(terminal).toHaveBeenCalledOnce(); talk.dispose();
    } finally { vi.useRealTimers(); }
});

it("shows what was written and not sent wherever the same conversation is open", async () => {
    const change = createChange({allow:async () => false,failed() {},say() {},send:(async () => { throw new RequestError("limit","자리가 없습니다."); }) as never,tell() {},projectName:() => undefined});
    const read = {state:"1",entries:[],listens:true,busy:false,said:[],entered:[]};
    const own = {...app().app,request:(_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve(read),change:((c: object) => change({shown:() => true,...c} as never)) as App["change"]} as App;
    const views = [0,1].map(() => createTalk(own,{terminal() {},changed() {}})), [alone,beside] = views.map(v => inPage(v.root)), field = (root: typeof alone) => labelled(root,"세션에 할 말");
    const s = {id:"s",project:"p",state:"running",refs:{runtime:"claude"}} as never, refuse = async () => { throw new RequestError("limit","자리가 없습니다."); };
    views[0].setVisible(true); views[0].show(s,true); type(field(alone),"안녕"); views[0].setVisible(false);
    // The page of the project has another key for the same conversation.
    views[1].setVisible(true); views[1].show(s,true,false,opened({key:"thread s",say:refuse})); expect(field(beside).value).toBe("안녕"); expect(views[0].written("s")).toBe(true);
    labelled(beside,"보내기").press(); await settle(); expect(beside.textContent).toContain("보내지 못했습니다. 자리가 없습니다."); type(field(beside),"그리고"); views[1].setVisible(false);
    views[0].setVisible(true); views[0].show(s,true); await settle(); expect(alone.textContent).toContain("보내지 못했습니다. 자리가 없습니다."); expect(field(alone).value).toBe("그리고");
    // Another session shows the conversation of the project now, and what the first one says is no longer part of it.
    views[1].show({id:"next",project:"p",state:"running",refs:{runtime:"claude"}} as never,true,false,opened({key:"thread s"})); expect(field(beside).value).toBe("그리고");
    views[0].setVisible(true); expect(field(alone).value).toBe("");
    for (const view of views) view.dispose();
});

/** A page that can be loaded anew, with the disk it keeps. */
function pages(disk = new Map<string,Words>()) {
    const rows: Rows = {all:() => Promise.resolve([...disk.values()]),close() {},
        claim:(client,all) => { for (const w of all) disk.set(w.key,{...w,client}); return Promise.resolve([...all]); },
        put:(client,all) => { for (const {key,at,text} of all) if (text === undefined) disk.delete(key); else disk.set(key,{key,client,at,text}); return Promise.resolve(); }};
    const s = {id:"s",project:"p",state:"running",refs:{runtime:"claude"}} as never, thread = opened({key:"thread s"});
    const own = {...app().app,request:() => new Promise(() => undefined)} as unknown as App;
    /** The page is loaded anew. */
    return async () => {
        vi.resetModules();
        const written = await import("../../web/app/written.js"), {setPage:set} = await import("../../web/app/page.js"), {createTalk:create} = await import("../../web/talk/view.js");
        set({store:{on:() => () => undefined,sessions:() => []}} as never);
        await written.lookForLeft("tab",() => Promise.resolve(rows));
        const talk = create(own,{terminal() {},changed() {}});
        talk.setVisible(true);
        const {continued} = await import("../../web/app/drafts.js");
        return {continued,field:() => labelled(inPage(talk.root),"세션에 할 말"),alone:(id = "s") => { talk.show({...s as object,id} as never,true); },beside:(id = "s") => { talk.show({...s as object,id} as never,true,false,thread); },
            opens:(its: object) => { talk.show(undefined,true,false,its as never); return inPage(talk.root); },kept:() => vi.waitFor(() => { expect(written.isSafe()).toBe(true); })};
    };
}
it("shows it there after a reload too, whichever of the two is opened first", async () => {
    const disk = new Map<string,Words>(), load = pages(disk);
    let page = await load();
    page.alone(); type(page.field(),"세션에서");
    await page.kept(); page = await load(); page.beside(); expect(page.field().value).toBe("세션에서");
    type(page.field(),"스레드에서");
    await page.kept(); page = await load(); page.alone(); expect(page.field().value).toBe("스레드에서");
    await page.kept(); page = await load(); page.alone(); expect(page.field().value).toBe("스레드에서");
    // Another session goes on with the conversation. The first one has nothing of it any more, also after the next reload.
    await page.kept(); page = await load(); page.beside("next"); expect(page.field().value).toBe("스레드에서"); type(page.field(),"다음 세션에서"); await page.kept(); page.alone(); expect(page.field().value).toBe("");
    await page.kept(); page = await load(); page.alone(); expect(page.field().value).toBe("");
    await page.kept(); page = await load(); page.beside("next"); page.alone(); expect(page.field().value).toBe(""); page.beside("next"); expect(page.field().value).toBe("다음 세션에서");
    // Nothing is left of it once there are no words.
    type(page.field(),""); await page.kept(); expect(disk.size).toBe(0);
});

const onItsWay = (id: string, at: number) => ({id,text:id,at,sent:false,opens:true});
/** Opens a page that finds words of an earlier one. `told`: what that one left in its tab when it ended, `ago` before this one began. */
async function comesBack({told = ["첫째","둘째"],ago = 500,how = "reload",client = "tab",late = 0,cannot = undefined as string | undefined}) {
    const kept = new Map<string,string>(told.length ? [["ccc-on-the-way",JSON.stringify({at:performance.timeOrigin - ago,ids:told})]] : []), sent: string[] = [], now = Date.now;
    vi.stubGlobal("sessionStorage",{getItem:(k: string) => kept.get(k) ?? null,setItem:(k: string, v: string) => kept.set(k,v),removeItem:(k: string) => kept.delete(k)});
    vi.spyOn(performance,"getEntriesByType").mockReturnValue([{type:how}] as never);
    vi.spyOn(Date,"now").mockImplementation(() => performance.timeOrigin + 1000 + late);
    try {
        const page = await pages(new Map([["gone",{key:"gone",client,at:1,text:JSON.stringify(["talk new",JSON.stringify({draft:"",own:[onItsWay("둘째",2),onItsWay("첫째",1)]})])}]]))();
        const root = page.opens(opened({key:"new",cannot,say:async (_id: string, text: string) => { sent.push(text); return "s"; }})); await vi.waitFor(() => { expect(root.textContent).toContain("둘째"); }); await settle(20);
        return {sent,note:root.textContent.includes("보내는 중에 페이지가 닫혔습니다"),left:kept.size};
    } finally { vi.restoreAllMocks(); Date.now = now; }
}
it("goes on with words that were on their way when the user loaded the page anew", async () => {
    expect(await comesBack({})).toEqual({sent:["첫째","둘째"],note:false,left:0});
    expect(await comesBack({told:["첫째"]})).toMatchObject({sent:["첫째"],note:true});
});
it("offers this computer only while the tool is chosen that the words are for", async () => {
    const talk = createTalk({...app().app,change:async ({run}: Change<unknown>) => ({value:await run((() => undefined) as never),told:false})} as App,{terminal() {},changed() {}}), root = inPage(talk.root);
    const show = (tool: string) => { talk.show(undefined,true,false,opened({key:"tools",tool,here:"여기서 실행",say:async () => { throw new RequestError("internal","x"); }})); return root.textContent.includes("여기서 실행"); };
    talk.setVisible(true); show("claude"); type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    expect([show("claude"),show("codex"),show("claude")]).toEqual([true,false,true]); talk.dispose();
});
it("tells the next page only of what is on its way when this one ends", async () => {
    const kept = new Map<string,string>(); vi.stubGlobal("sessionStorage",{getItem:() => null,setItem:(k: string, v: string) => kept.set(k,v),removeItem:(k: string) => kept.delete(k)});
    let done: (session: string) => void = () => undefined; const talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true); talk.show(undefined,true,false,opened({key:"leaves",say:() => new Promise(next => { done = next; })}));
    type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    window.dispatchEvent(new Event("pagehide")); expect([...kept.values()].map(v => (JSON.parse(v) as {ids: string[]}).ids.length)).toEqual([1]);
    done("s"); await settle(); window.dispatchEvent(new Event("pagehide")); expect(kept.size).toBe(0); talk.dispose();
});
it.each<[string,Parameters<typeof comesBack>[0]]>([["the page was closed and opened later",{how:"navigate"}],["the tab was gone for a day",{ago:86_400_000}],["the page ended without a word, or another window left them",{told:[],client:"gone"}],
    ["the user opens the conversation only later",{late:60_000}],["nothing can be said there now",{cannot:"닫혔습니다."}]])("sends no words of an earlier page without the user, and says so: %s", async (_when,given) => {
    expect(await comesBack(given)).toMatchObject({sent:[],note:true});
});

it("does not ask to send words again that the conversation before had answered", async () => {
    const words = {id:"u",at:Date.now() + 1000,kind:"user",text:"안녕"}, read = (entries: object[]) => ({state:"1",entries,listens:true,busy:false,said:[],entered:[]});
    const talk = createTalk({...app().app,request:(_: string, {wait,session}: {wait: number; session: string}) => wait ? new Promise(() => undefined) : Promise.resolve(read(session === "one" ? [words] : []))} as never,{terminal() {},changed() {}}), root = inPage(talk.root), its = opened({key:"main p",say:async () => "one"});
    const show = async (id: string) => { talk.show({id,project:"p",state:"running",activity:{state:"ready",since:1},refs:{runtime:"claude"}} as never,true,false,its); await settle(20); };
    talk.setVisible(true); talk.show(undefined,true,false,its); type(labelled(root,"세션에 할 말"),"안녕"); labelled(root,"보내기").press(); await settle();
    await show("one"); expect(root.textContent).toContain("안녕"); await show("two"); expect(root.textContent).not.toContain("안녕"); talk.dispose();
});

it("ends only questions in passing, and no work that may be changing files", async () => {
    const job = (more: object) => ({id:"j",parent:"s",project:"p",state:"running",refs:{runtime:"codex"},agent:{job:true,...more}}), read = {state:"1",entries:[],listens:true,busy:false,said:[],entered:[]};
    const offered = async (more: object) => {
        setPage({store:{on:() => () => undefined,sessions:() => [job(more)]}} as never);
        const talk = createTalk({...app().app,request:(_: string, {wait}: {wait: number}) => wait ? new Promise(() => undefined) : Promise.resolve(read)} as never,{terminal() {},changed() {}}), root = inPage(talk.root);
        talk.setVisible(true); talk.show({id:"s",project:"p",state:"running",activity:{state:"ready",since:1},refs:{runtime:"claude"}} as never,true); await settle();
        const found = root.querySelectorAll("button").find(b => b.textContent.includes("그만 기다리기"))!; expect(root.textContent).toContain("Codex의 답을 기다리는 중"); talk.dispose(); return !found.hidden;
    };
    expect([await offered({}),await offered({reads:true})]).toEqual([false,true]);
});

it.each([false,true])("shows it on the page of a session that goes on under another id, also if that happens after a reload: %s", async late => {
    const load = pages();
    let page = await load();
    page.beside(); type(page.field(),"쓰던 말"); await page.kept();
    if (late) page = await load();
    page.continued("s","again"); page.alone("again"); expect(page.field().value).toBe("쓰던 말");
    await page.kept(); page = await load(); page.alone("again"); expect(page.field().value).toBe("쓰던 말");
    page.beside("again"); expect(page.field().value).toBe("쓰던 말");
});

it("keeps words for the session of now away from an earlier one whose window was closed", async () => {
    const left = [["talk-of a",{key:"thread s",since:1}],["talk thread s",{draft:"먼저 쓴 말",since:1}]].map(([name,value],i): [string,Words] => ["gone " + i,{key:"gone " + i,client:"gone",at:i + 1,text:JSON.stringify([name,JSON.stringify(value)])}]);
    const page = await pages(new Map(left))();
    page.beside("b"); await vi.waitFor(() => { expect(page.field().value).toBe("먼저 쓴 말"); });
    type(page.field(),"지금 세션에"); await page.kept(); page.alone("a"); await settle(20);
    expect(page.field().value).toBe(""); page.beside("b"); expect(page.field().value).toBe("지금 세션에");
});

it("keeps the words of this window when a later one of the same session is closed", async () => {
    const row = (client: string, name: string, value: object): [string,Words] => [client + name,{key:client + name,client,at:1,text:JSON.stringify([name,JSON.stringify(value)])}];
    const page = await pages(new Map([row("tab","talk-of s",{key:"thread s",since:1}),row("tab","talk thread s",{draft:"이 창",since:1}),
        row("gone","talk-of s",{key:"thread s",since:2}),row("gone","talk thread s",{draft:"닫은 창",since:2})]))();
    page.alone();
    await vi.waitFor(() => { expect(page.field().value).toBe("닫은 창\n\n이 창"); });
    page.beside(); expect(page.field().value).toBe("닫은 창\n\n이 창");
    page.alone(); expect(page.field().value).toBe("닫은 창\n\n이 창");
});

it.each([["talk s","talk-of s"],["talk-of s","talk s"]])("shows what closed windows left, also if %s comes first", async (...order) => {
    // One window showed the session by itself, the other one the conversation of the project.
    const left: Words[] = [["talk s",{draft:"다음 질문"}],["talk-of s",{key:"thread s",since:1}]].map(([name,value],i) => ({key:"gone " + i,client:"gone",at:i + 1,text:JSON.stringify([name,JSON.stringify(value)])}));
    const waiting = new Map<string,() => void>(), rows: Rows = {all:() => Promise.resolve(left),put:() => Promise.resolve(),close() {},
        claim:(_,all) => new Promise(done => { waiting.set((JSON.parse(all[0].text!) as string[])[0],() => { done([...all]); }); })};
    vi.resetModules();
    const {lookForLeft} = await import("../../web/app/written.js"), {setPage:set} = await import("../../web/app/page.js"), {createTalk:create} = await import("../../web/talk/view.js");
    set({store:{on:() => () => undefined,sessions:() => []}} as never);
    await lookForLeft("tab",() => Promise.resolve(rows));
    const talk = create({...app().app,request:() => new Promise(() => undefined)} as unknown as App,{terminal() {},changed() {}});
    talk.setVisible(true); talk.show({id:"s",project:"p",state:"running",refs:{runtime:"claude"}} as never,true);
    for (const name of order) { await vi.waitFor(() => { expect(waiting.has(name)).toBe(true); }); waiting.get(name)!(); await settle(5); }
    expect(labelled(inPage(talk.root),"세션에 할 말").value).toBe("다음 질문");
    talk.dispose();
});

it("keeps what is being written in sight when nothing can be said any more", () => {
    const talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root), box = () => root.querySelector(".talk-compose")!.hidden, say = vi.fn(async () => "s");
    talk.setVisible(true);
    talk.show(undefined,true,false,opened({say}));
    type(labelled(root,"세션에 할 말"),"반쯤 쓴 글");
    talk.show(undefined,true,false,opened({say,cannot:"닫혔습니다."}));
    expect([box(),labelled(root,"세션에 할 말").value,talk.written("k")]).toEqual([false,"반쯤 쓴 글",true]);
    labelled(root,"보내기").press();
    expect(say).not.toHaveBeenCalled();
    type(labelled(root,"세션에 할 말"),"");
    talk.show(undefined,true,false,opened({say,cannot:"닫혔습니다."}));
    expect(box()).toBe(true);
    talk.dispose();
});

it("says at the message why it was not sent, and nowhere else while the user looks at it", async () => {
    const failed = vi.fn(), refuse = async () => { throw new RequestError("limit","자리가 없습니다."); };
    const change = createChange({allow:async () => false,failed,say() {},send:refuse as never,tell() {},projectName:() => undefined});
    // As the host of a panel that shows the project and not this session.
    const own = {...app().app,request:() => new Promise(() => undefined),change:((c: object) => change({shown:() => false,...c} as never)) as App["change"]} as App;
    const talk = createTalk(own,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true);
    talk.show({id:"s",project:"p",state:"running",refs:{runtime:"claude"}} as never,true,false,opened({say:refuse}));
    type(labelled(root,"세션에 할 말"),"안녕");
    labelled(root,"보내기").press();
    await settle();
    expect(root.textContent).toContain("보내지 못했습니다. 자리가 없습니다.");
    expect(failed).not.toHaveBeenCalled();
    talk.dispose();
});

/** Elements that also tell which classes they have. */
function tellClasses() {
    const create = document.createElement.bind(document);
    Object.assign(document,{createElement(tag: string) {
        const made = inPage(create(tag)), {classList} = made;
        Object.defineProperties(made,{childNodes:{get:() => made.children},
            classList:{get:() => ({...classList,contains:(name: string) => made.className.split(" ").includes(name)})}});
        return made;
    }});
}
/** One session, a task of it, a notice and an open app, as every page asks for them. */
function everywhere() {
    const session = {id:"s",title:"s",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}}, sent: string[] = [];
    const task = {id:"t",project:"p",title:"일",state:"doing",session:"s",steps:[],log:[],pieces:[],shown:{state:"doing"}};
    const notice = {id:"n",title:"질문",kind:"question",state:"open",feature:"agent",answerable:true,reply:true,attention:true,read:false,at:1,revision:1};
    const answers: Record<string,object> = {messageList:{session:{id:"s",receives:true,queued:0,delegates:false,parentMissing:false},others:[],elsewhere:[],messages:[]},
        projectList:{projects:[{id:"p",name:"p"}]},settingsRead:{},dashboardQuery:{rows:[]},inboxList:{notices:[notice]},taskList:{tasks:[task]},taskRead:{task},sessionList:{sessions:[session]},boardOf:{},liveList:{screens:[{id:"1",kind:"web",title:"앱",address:""}]}};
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
    tellClasses();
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

it("says what to do when Claude does not take the words because something is open or works in its terminal", async () => {
    vi.useFakeTimers();
    try {
        const own = app(), terminal = vi.fn(), said = [{id:"w",text:"안녕",at:Date.now(),reach:"handed"}];
        own.app.request = ((_: string, {known}: {known?: string}) => known ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:true,busy:true,said,entered:[]})) as never;
        const talk = createTalk(own.app,{terminal,changed() {}}), root = inPage(talk.root);
        talk.setVisible(true); talk.show({id:"held",project:"p",state:"running",refs:{runtime:"claude"}} as never,true);
        await vi.advanceTimersByTimeAsync(4000); expect(root.textContent).toContain("안녕"); expect(root.textContent).not.toContain("거기 열려 있는"); expect(root.textContent).toContain("생각하는 중");
        await vi.advanceTimersByTimeAsync(1500); expect(root.textContent).toContain("터미널에서 하는 일이 끝나거나 거기 열려 있는 목록이나 창을 닫으면 전달됩니다."); expect(root.textContent).not.toContain("생각하는 중");
        [...root.querySelectorAll("button")].find(b => b.textContent.includes("터미널 열기"))!.press(); expect(terminal).toHaveBeenCalled(); talk.dispose();
    } finally { vi.useRealTimers(); }
});

// Firefox and Safari move the page in small steps after one turn of the wheel, and every trackpad does.
it("lets the user leave the end of a conversation in small steps while more is drawn", async () => {
    const talk = createTalk(app().app,{terminal() {},changed() {}}), root = inPage(talk.root), its = opened({key:"steps"}), draw = () => talk.show(undefined,true,false,its);
    talk.setVisible(true); draw();
    const log = Object.assign(root.all.find(e => e.attributes.get("role") === "log")!,{scrollHeight:1000,clientHeight:400,scrollTop:600,childElementCount:1}), to = (top: number, ...events: string[]) => { log.scrollTop = top; for (const e of events) log.dispatchEvent(new Event(e)); };
    draw(); to(600,"scroll","scrollend");
    draw(); expect(log.scrollTop,"nothing moves at the end").toBe(600);
    // Drawn between the movement and its event.
    to(570); draw(); expect(log.scrollTop).toBe(570); to(600,"scroll","scrollend");
    to(599,"scroll"); draw(); expect(log.scrollTop).toBe(599); to(600,"scroll","scrollend");
    to(580,"scroll"); draw(); expect(log.scrollTop).toBe(580);
    to(300,"scroll","scrollend"); draw(); expect(log.scrollTop).toBe(300);
    // Back near the end it follows again, and a small nudge does not end that.
    to(560,"scroll"); draw(); expect(log.scrollTop).toBe(1000);
    to(600,"scroll"); to(570,"scroll","scrollend"); draw(); expect(log.scrollTop).toBe(1000);
    talk.dispose();
});

it("shows the app of the main conversation on the page of a project, and that of a session that the user opens", async () => {
    tellClasses();
    vi.stubGlobal("WebSocket",class extends EventTarget { send() {} close() {} });
    setPage({store:{on:() => () => undefined,sessions:() => []}} as never);
    let main: {session: string} | undefined;
    const read: unknown[] = [], heard = new Set<(events: object[], gap: boolean) => void>();
    const own = {failed:vi.fn(),onEvents:(_types: string[], handle: (events: object[], gap: boolean) => void) => { heard.add(handle); return () => { heard.delete(handle); }; },
        async request(action: string, params: object) {
            if (action === "threadRead") return {main,threads:[]};
            read.push(params);
            return {screens:[],reason:"local"};
        }} as unknown as App;
    const root = inPage(document.createElement("div")), panel = mountLive(root as unknown as HTMLElement,own,{project:"p"});
    panel.setVisible!(true);
    // There is no session on this page that one could choose.
    await vi.waitFor(() => expect(root.textContent).toContain("아직 열린 대화가 없습니다."));
    expect(root.textContent).not.toContain("세션을 선택하세요.");
    expect(read).toEqual([]);
    main = {session:"main"};
    for (const tell of heard) tell([{type:"thread.changed",project:"p"}],false);
    await vi.waitFor(() => expect(read).toEqual([{project:"p",session:"main"}]));
    await vi.waitFor(() => expect(root.textContent).toContain("이 세션은 이 컴퓨터에서 직접 실행됩니다."));
    panel.setScope!({project:"p",session:"own"});
    await vi.waitFor(() => expect(read.at(-1)).toEqual({project:"p",session:"own"}));
    panel.setScope!({project:"p"});
    await vi.waitFor(() => expect(read.at(-1)).toEqual({project:"p",session:"main"}));
    panel.dispose!();
    expect(heard.size).toBe(0);
});

// Safari on a Mac moves the page apart from what runs in it, and tells of it a moment later.
const scrolled = (root: StandInElement) => Object.assign(root.all.find(e => e.attributes.get("role") === "log")!,{scrollHeight:1000,clientHeight:400,scrollTop:600,childElementCount:1});
it("does not take the user back to the end when something is drawn before the browser tells that they left it", async () => {
    const talk = createTalk(app().app,{terminal() {},changed() {}}), its = opened({key:"early"}), draw = () => talk.show(undefined,true,false,its), {root,panel} = await assistant();
    talk.setVisible(true); draw();
    for (const [log,again] of [[scrolled(inPage(talk.root)),draw],[scrolled(root),() => panel.setAside(true)]] as const) {
        again(); log.scrollTop = 600; log.dispatchEvent(new Event("scroll"));
        log.scrollTop = 580; again(); expect(log.scrollTop).toBe(580);
        log.dispatchEvent(new Event("scroll")); again(); expect(log.scrollTop).toBe(580);
        log.scrollTop = 600; log.dispatchEvent(new Event("scroll")); log.scrollHeight = 1100; again(); expect(log.scrollTop).toBe(1100);
    }
    talk.dispose(); panel.dispose();
});

// Safari ends the composition before it tells of the key that did it.
it("sends nothing with the Enter that ends a Korean syllable in Safari", async () => {
    const enter = (keyCode: number) => Object.assign(new Event("keydown",{cancelable:true}),{key:"Enter",shiftKey:false,isComposing:false,keyCode});
    const said = vi.fn(), {root:start} = startView({said,zone:"Asia/Seoul",has:() => "missing",text:"매일 확인"} as never), act = vi.fn(async () => undefined), run = document.createElement("div"), wait = {id:"w",reason:"answer"};
    run.append(...[runDetail({id:"r",name:"r",status:"answer",wait,createdAt:1,event:{type:"manual"},steps:[{id:"a",operation:"o",activity:{path:"a",state:"waiting",attempts:[],wait}}]} as never,
        {app:app().app,title:() => "",startedBy:() => "",act,leave() {},replies:new Map()} as never)].flat().filter(c => !!c));
    const answer = inPage(run).all.find(e => e.tag === "button" && e.textContent === "답변 보내기")!; Object.assign(answer,{click:() => answer.press()}); type(labelled(inPage(run),"답변"),"네");
    const {root,panel} = await assistant(), field = labelled(root,"메인 에이전트에게 부탁하기"); type(field,"해 줘");
    for (const [place,done] of [[labelled(inPage(start as never),"무엇을 자동으로 할까요?"),() => said.mock.calls.length],[labelled(inPage(run),"답변"),() => act.mock.calls.length],[field,() => field.value ? 0 : 1]] as const) {
        const before = done();
        place.dispatchEvent(enter(229)); await settle(); expect(done()).toBe(before);
        place.dispatchEvent(enter(13)); await settle(); expect(done()).toBe(before + 1);
    }
    panel.dispose();
});
