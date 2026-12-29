import { afterEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App, type Change } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { groups, isAsked, lineOf, talksHere, wordOf, type ShownThread } from "../../web/threads/model.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { senderOf } from "../../web/talk/wrapped.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

afterEach(() => { vi.unstubAllGlobals(); });
const thread = (more: Partial<ShownThread>): ShownThread => ({id:"t",title:"x",tool:"claude",at:1,state:"resting",runs:false,...more});
it("says the same about a thread that is open elsewhere in its head and in the list", () => {
    const there = thread({open:true,words:{answer:"끝"}}), here = thread({id:"h",open:true,runs:true}), free = thread({id:"f"});
    expect([there,here,free].map(wordOf)).toEqual(["다른 곳에서 열림","실행 중","이어갈 수 있음"]);
    expect(groups([there,here,free]).map(g => [g.state,g.threads.map(t => t.id)])).toEqual([["running",["h"]],["resting",["f"]],["elsewhere",["t"]]]);
    expect(lineOf(there)).toBe("마지막 답: 끝");
});
it("shows a thread whose AI gave no answer as failed, with the reason and what helps, and not as one that runs", () => {
    const one = thread({runs:true,words:{said:"해 줘",failed:"limit"}});
    expect(groups([thread({runs:true}),one]).map(g => g.state)).toEqual(["failed","running"]);
    expect([wordOf(one),lineOf(one)]).toEqual(["오류 발생",expect.stringMatching(/사용량 한도.*다시 보내세요/)]);
    expect(wordOf({...one,state:"working"})).toBe("작업 중");
    // Claude waits for the end of the limit only as long as its program runs.
    expect([true,false].map(runs => lineOf(thread({runs,words:{failed:"resumes"}})))).toEqual([expect.stringMatching(/스스로 이어서/),lineOf(one)]);
});

it("does not list a session that runs among the conversations that have ended", () => {
    const of = (state: ShownThread["state"], runs: boolean) => groups([thread({state,runs})])[0].state;
    expect([of("resting",true),of("resting",false),of("working",true),of("waiting",true),of("done",true)]).toEqual(["running","resting","working","waiting","done"]);
});
it("takes words for Antigravity only while no terminal has its conversation", () => {
    const of = (more: Partial<ShownThread>) => { const t = thread({tool:"antigravity",...more}); return [isAsked(t),talksHere(t)]; };
    expect([of({}),of({runs:true,asked:true}),of({runs:true})]).toEqual([[true,true],[true,true],[false,false]]);
});

async function projectPage(threads: ShownThread[], more: {session?: object; answers?: Record<string,() => unknown>; send?(action: string): Promise<unknown>} = {}) {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]}, answer = {threads,turns:1,stopped:false,most:3,decisions:[]}, select = vi.fn();
    let changed: (events: object[]) => void = () => undefined;
    setPage({store:{on:() => () => undefined,projects:() => [project],project:(id: string) => id === "other" ? undefined : project,session:(_project: string, id?: string) => id === undefined ? undefined : more.session,sessions:() => [],rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]})}} as never);
    const failed = vi.fn(), asked: string[] = [], change = createChange({allow:async () => false,failed,say() {},send:more.send as never,tell() {},projectName:() => undefined});
    const app = {select,failed,change:(wanted: Change<unknown>) => change({...wanted,shown:() => view.root.isConnected && (wanted.shown?.() ?? true)}),onEvents:(_types: string[],react: typeof changed) => { changed = react; return () => undefined; },
        request:async (action: string) => { asked.push(action); if (more.answers?.[action]) return more.answers[action](); return action === "threadRead" ? structuredClone(answer) : {entries:[],more:false,readable:true}; }} as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    view.show(project as never,false); view.setVisible(true);
    const row = await vi.waitFor(() => { const found = root.all.find(e => e.dataset.thread === "t" && e.className.includes("thread-main-button")); expect(found).toBeDefined(); return found!; });
    return {app,root,row,select,view,answer,failed,asked,project,read:() => { changed([{type:"thread.changed",project:"p"}]); }};
}
it("opens the terminal in which Antigravity runs", async () => {
    const {row,select,view} = await projectPage([thread({tool:"antigravity",runs:true,session:"s"})]);
    row.press();
    expect(select).toHaveBeenCalledWith({project:"p",session:"s"});
    view.dispose();
});
it("keeps a thread on screen that another window archived while the user was writing in it", async () => {
    const {root,row,view,answer,read} = await projectPage([thread({talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c"}})]);
    row.press();
    const open = root.querySelector(".thread-open")!, field = open.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void}, box = open.querySelector(".talk-compose")!;
    field.value = "반쯤 쓴 글"; field.oninput({target:field});
    answer.threads = []; read();
    await vi.waitFor(() => { expect(open.textContent).toContain("닫혔거나 보관되었습니다"); });
    expect([open.hidden,box.hidden,field.value]).toEqual([false,false,"반쯤 쓴 글"]);
    view.dispose();
});
const kept = {runtime:"claude",environment:"local" as const,profile:"default",checkout:"c"};
/** Writes in the open thread and sends it. */
function write(root: StandInElement, text: string) {
    const open = root.querySelector(".thread-open")!, field = open.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
    field.value = text; field.oninput({target:field});
    open.querySelector(".talk-send")!.press();
    return open;
}
it("says that a conversation begins only where a session is opened for the message", async () => {
    const at = async (listens: boolean, words: string) => {
        const session = {id:"s",project:"p",source:"ccc",state:"running",createdAt:1,activity:{state:"working",since:1},refs:{runtime:"claude",cwdRef:"c",environment:"local"}};
        const {root,row,view,app} = await projectPage([thread({runs:true,session:"s"})],{session,send:() => new Promise(() => undefined)});
        const request = app.request;
        let isRead = false;
        app.request = (async (action: string, ...rest: []) => action !== "talkRead" ? request(action,...rest) : isRead ? new Promise(() => undefined) : (isRead = true,{state:"1",entries:[],listens,busy:true,said:[],entered:[],asks:[]})) as typeof app.request;
        row.press();
        const open = root.querySelector(".thread-open")!;
        await vi.waitFor(() => { expect(isRead).toBe(true); });
        await new Promise(done => setTimeout(done,20));
        write(root,words);
        await vi.waitFor(() => { expect(open.textContent).toContain(words); });
        const said = open.textContent;
        view.dispose();
        return said;
    };
    expect(await at(true,"셋째 말")).toContain("셋째 말보내는 중");
    expect(await at(false,"넷째 말")).toContain("넷째 말대화를 시작하는 중입니다");
});
it("keeps a message in sight that did not arrive because its thread is gone", async () => {
    const {root,row,view,answer,read} = await projectPage([thread({talk:kept})],{send:async () => { throw new RequestError("conversation-gone","gone"); }});
    row.press();
    const open = write(root,"보낸 글");
    await vi.waitFor(() => { expect(open.textContent).toContain("보내지 못했습니다."); });
    answer.threads = []; read();
    await vi.waitFor(() => { expect(open.textContent).toContain("닫혔거나 보관되었습니다"); });
    expect([open.hidden,open.textContent.includes("보낸 글"),view.dirty()]).toEqual([false,true,true]);
    view.dispose();
});
it("still says at a message why it was refused when the user looked at another project meanwhile", async () => {
    let refuse: ((error: Error) => void) | undefined;
    const {root,row,view,failed,project} = await projectPage([thread({talk:kept})],{send:() => new Promise((_done,no) => { refuse = no; })});
    row.press();
    const open = write(root,"보낸 글");
    view.show({...project,id:"other"} as never,false);
    await vi.waitFor(() => { expect(refuse).toBeDefined(); });
    refuse!(new RequestError("limit","자리가 없습니다."));
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledTimes(1); },2000);
    view.show(project as never,false);
    await vi.waitFor(() => { expect(open.textContent).toContain("보내지 못했습니다. 자리가 없습니다."); });
    view.dispose();
});
it("asks nothing of the terminal to which an open Antigravity conversation moved", async () => {
    const {root,row,view,answer,read,asked} = await projectPage([thread({tool:"antigravity",talk:{...kept,runtime:"antigravity"}})],{session:{id:"s",project:"p",source:"ccc",state:"running",refs:{runtime:"antigravity",cwdRef:"c",environment:"local"}}});
    row.press();
    answer.threads = [thread({tool:"antigravity",runs:true,session:"s"})]; read();
    await vi.waitFor(() => { expect(root.querySelector(".thread-open")!.textContent).toContain("터미널에서 열려 있는 대화입니다."); });
    expect(asked).not.toContain("talkRead");
    expect(asked).toContain("threadTalk");
    view.dispose();
});
it("shows a conversation as it is, not what its session showed after it went on to another one or before this one went on elsewhere", async () => {
    const says = (text: string, at: number) => [{id:text,at,kind:"answer",text}], session = {id:"s",project:"p",source:"ccc",state:"running",refs:{runtime:"claude",cwdRef:"c",environment:"local"}};
    for (const [conversation,at,now,seen] of [["new",9,5,"지금의 답"],["t",5,9,"지금의 답"],["t",5,5,"세션의 답"]] as const) {
        const {root,row,view,answer,read} = await projectPage([thread({runs:true,session:"s"})],{session,answers:{threadTalk:() => ({entries:says("지금의 답",now),more:false,readable:true}),
            talkRead:vi.fn().mockReturnValue(new Promise(() => undefined)).mockReturnValueOnce({state:"1",conversation,entries:says("세션의 답",at),listens:true,busy:false,said:[],entered:[]})}});
        row.press();
        const open = root.querySelector(".thread-open")!;
        await vi.waitFor(() => { expect(open.textContent).toContain("세션의 답"); });
        answer.threads = [thread({talk:kept})]; read();
        await vi.waitFor(() => { expect(open.textContent).toContain("이어갈 수 있음"); });
        await new Promise(done => setTimeout(done,20));
        expect(["지금의 답","세션의 답"].filter(text => open.textContent.includes(text)),conversation + at).toEqual([seen]);
        view.dispose();
    }
});
it("says only what the wrapper of a message proves", () => {
    expect(senderOf({who:"coordinator"},true)).toBe("총괄 대화의 메시지");
    expect(senderOf({who:"coordinator",quoted:true},true)).toBe("총괄 대화의 앞선 메시지");
    expect(senderOf({who:"검색"},false)).toBe("‘검색’의 메시지 · 확인 안 됨");
    expect(senderOf({who:"uds:\\\\.\\pipe\\x"},true)).toBe("다른 대화의 메시지");
    expect(senderOf({who:"a1",agent:true},true)).toBe("하위 에이전트 ‘a1’의 보고");
});
it("leaves the list as it is while the user holds a line, and draws what is new after the click", async () => {
    const {root,row,view,answer,read,asked} = await projectPage([thread({talk:kept,title:"전"})]);
    const list = root.querySelector(".thread-list")!, now = () => root.all.find(e => e.dataset.thread === "t" && e.className.includes("thread-main-button")), before = asked.length;
    list.dispatchEvent(new Event("pointerdown"));
    answer.threads = [thread({talk:kept,title:"후"})]; read();
    await vi.waitFor(() => { expect(asked.length).toBeGreaterThan(before); });
    await new Promise(done => setTimeout(done,20));
    expect(now()).toBe(row);
    window.dispatchEvent(new Event("pointerup"));
    await vi.waitFor(() => { expect(now()?.textContent).toContain("후"); });
    view.dispose();
});
it("gives the keyboard back to the line of a thread when the user leaves it", async () => {
    vi.stubGlobal("CSS",{escape:(text: string) => text});
    const {root,row,view} = await projectPage([thread({talk:kept})]), taken: string[] = [];
    row.press();
    const list = root.querySelector(".thread-list")!, tab = root.all.find(e => e.dataset.tab === "threads")!;
    let isShown = true;
    Object.assign(list,{querySelector:() => ({checkVisibility:() => isShown,focus:() => taken.push("line")})});
    Object.assign(root.querySelector(".ui-tabs")!,{querySelector:() => tab});
    Object.assign(tab,{focus:() => taken.push("tab")});
    const leave = () => { root.all.find(e => e.dataset.action === "thread-list")!.press(); };
    leave();
    // Among those that are done, and these are folded away.
    row.press(); isShown = false; leave();
    expect(taken).toEqual(["line","tab"]);
    view.dispose();
});
/** The list of threads as somebody with a keyboard uses it. */
async function keyboard(threads: ShownThread[]) {
    const page = await projectPage(threads), {root} = page, list = root.querySelector(".thread-list")!, tab = root.all.find(e => e.dataset.tab === "threads")!;
    vi.spyOn(StandInElement.prototype,"focus").mockImplementation(function(this: StandInElement) { Object.assign(document,{activeElement:this}); });
    Object.assign(list,{querySelectorAll:() => list.all.filter(e => e.dataset.key)});
    Object.assign(root.querySelector(".ui-tabs")!,{querySelector:() => tab});
    const line = (key: string) => list.all.find(e => e.dataset.key === key);
    return {...page,tab,line,at:() => document.activeElement as unknown as StandInElement};
}
afterEach(() => { vi.restoreAllMocks(); });
it("does not lead from the menu of a thread that is done to that of the next one, which a further Enter would finish", async () => {
    const {view,answer,read,line,at,tab} = await keyboard([thread({}),thread({id:"next"})]);
    line("more:t")!.focus();
    answer.threads = [thread({state:"done"}),thread({id:"next"})]; read();
    await vi.waitFor(() => { expect(line("more:t")).toBeUndefined(); });
    expect(line("more:next")).toBeDefined();
    expect(at()).toBe(tab);
    view.dispose();
});
it("keeps the keyboard at a new thread that gets its own id with the first answer", async () => {
    const {view,answer,read,line,at} = await keyboard([thread({id:"s",session:"s"}),thread({}),thread({id:"next"})]);
    for (const [kind,from,to] of [["thread","s","own"],["more","own","other"]]) {
        line(kind + ":" + from)!.focus();
        answer.threads = [thread({id:to,session:from}),thread({}),thread({id:"next"})]; read();
        await vi.waitFor(() => { expect(line(kind + ":" + to)).toBeDefined(); });
        expect(at().dataset.key).toBe(kind + ":" + to);
    }
    view.dispose();
});
