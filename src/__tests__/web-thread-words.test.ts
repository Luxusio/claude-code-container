import { afterEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App, type Change, type Send } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { groups, isAsked, lineOf, madeBy, talksHere, wordOf, type ShownThread } from "../../web/threads/model.js";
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
it("does not say of a conversation that nothing opens that it can go on", () => {
    expect(groups([thread({unopenable:true}),thread({unopenable:true,state:"done"}),thread({empty:true,state:"done"})]).map(g => [g.state,g.threads.length]))
        .toEqual([["lost",2],["done",1]]);
    expect(wordOf(thread({unopenable:true}))).toBe("이어갈 수 없음");
    expect(wordOf(thread({empty:true,state:"done"}))).toBe("이어갈 수 없음");
    // R4 L18: lineOf distinguishes main-delegated orders from the user's own last words.
    expect(lineOf(thread({words:{said:"장바구니 만들기",saidBy:"main"}}))).toBe("메인 대화가 맡긴 일: 장바구니 만들기");
    expect(lineOf(thread({words:{said:"정리하기",saidBy:"assistant"}}))).toBe("메인 에이전트가 맡긴 일: 정리하기");
    expect(lineOf(thread({words:{said:"내가 보낸 말"}}))).toBe("내 마지막 말: 내가 보낸 말");
});
it("does not list a session that runs among the conversations that have ended", () => {
    const of = (state: ShownThread["state"], runs: boolean) => groups([thread({state,runs})])[0].state;
    expect([of("resting",true),of("resting",false),of("working",true),of("waiting",true),of("done",true)]).toEqual(["running","resting","working","waiting","done"]);
});
it("leads from the main conversation to a thread that has another name by now", () => {
    const step = {kind:"step" as const,id:"1",at:1,tool:"mcp__ccc_agent__thread_start",about:"장바구니",state:"done" as const};
    expect(madeBy([step],[thread({title:"새 이름",byMain:true,startedAs:"장바구니"})])).toMatchObject([{thread:{id:"t"},title:"새 이름"}]);
    expect(madeBy([step],[thread({title:"장바구니",byMain:true,startedAs:"다른 일"})])[0].thread).toBeUndefined();
});
it("takes words for Antigravity only while no terminal has its conversation", () => {
    const of = (more: Partial<ShownThread>) => { const t = thread({tool:"antigravity",...more}); return [isAsked(t),talksHere(t)]; };
    expect([of({}),of({runs:true,asked:true}),of({runs:true})]).toEqual([[true,true],[true,true],[false,false]]);
    expect(lineOf(thread({state:"waiting",asks:[{id:"a",tool:"AskUserQuestion",about:{},choices:[]}]}))).toBe("허락을 기다립니다");
});

async function projectPage(threads: ShownThread[], more: {session?: object; send?(action: string): Promise<unknown>; talk?(): Promise<unknown>; request?(action: string): Promise<unknown>} = {}) {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]}, answer = {threads,turns:1,stopped:false,most:3,decisions:[]}, select = vi.fn();
    let changed: (events: object[]) => void = () => undefined;
    setPage({store:{on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined,projects:() => [project],project:(id: string) => id === "other" ? undefined : project,session:(_project: string, id?: string) => id === undefined ? undefined : more.session,sessions:() => [],rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]})},connection:{onChange:() => () => undefined}} as never);
    const failed = vi.fn(), asked: string[] = [], change = createChange({allow:async () => false,isRead:a => a === "threadRead" || a === "talkRead" || a === "threadTalk",failed,say() {},send:more.send as never,tell() {},projectName:() => undefined});
    const app = {select,failed,change:(wanted: Change<unknown>) => change({...wanted,shown:() => view.root.isConnected && (wanted.shown?.() ?? true)}),onEvents:(_types: string[],react: typeof changed) => { changed = react; return () => undefined; },
        request:async (action: string, _params?: object, signal?: AbortSignal) => { asked.push(action); if (action === "talkRead") return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); }); if (more.request) { const custom = await more.request(action); if (custom !== undefined) return custom; } return action === "threadRead" ? structuredClone(answer) : action === "threadTalk" && more.talk ? more.talk() : {entries:[],more:false,readable:true}; }} as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    view.show(project as never,false); view.setVisible(true);
    const row = await vi.waitFor(() => { const found = root.all.find(e => e.dataset.thread === "t" && e.className.includes("thread-main-button")); expect(found).toBeDefined(); return found!; });
    return {root,row,select,view,answer,failed,asked,project,read:() => { changed([{type:"thread.changed",project:"p"}]); }};
}
it("opens the terminal in which Antigravity runs", async () => {
    const {row,select,view} = await projectPage([thread({tool:"antigravity",runs:true,session:"s"})]);
    row.press();
    expect(select).toHaveBeenCalledWith({project:"p",session:"s"});
    view.dispose();
});
it("offers to read a conversation again that could not be read", async () => {
    const {row,view,failed,asked} = await projectPage([thread({talk:kept})],{talk:async () => { throw new RequestError("failed","x"); }}), reads = () => asked.filter(a => a === "threadTalk").length;
    row.press(); await vi.waitFor(() => { expect(failed).toHaveBeenCalledOnce(); });
    const [,{again}] = failed.mock.calls[0] as [unknown,{again(): void}], before = reads();
    again(); expect(reads()).toBe(before + 1);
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
it("says only what the wrapper of a message proves", () => {
    expect(senderOf({who:"coordinator"},true)).toBe("총괄 대화의 메시지");
    expect(senderOf({who:"coordinator",quoted:true},true)).toBe("총괄 대화의 앞선 메시지");
    expect(senderOf({who:"검색"},false)).toBe("‘검색’의 메시지 · 확인 안 됨");
    expect(senderOf({who:"uds:\\\\.\\pipe\\x"},true)).toBe("다른 대화의 메시지");
    expect(senderOf({who:"a1",agent:true},true)).toBe("하위 에이전트 ‘a1’의 보고");
});
it("categorizes empty exited threads as lost with terminal guidance and matches delegated cards (H1 & M2)", async () => {
    const emptyThread = thread({id:"e1",session:"e1",byMain:true,startedAs:"위임",empty:true});
    expect(wordOf(emptyThread)).toBe("이어갈 수 없음");
    expect(groups([emptyThread]).map(g => g.state)).toEqual(["lost"]);
    expect(lineOf(emptyThread)).toContain("대화가 시작되기 전에 종료되었습니다");
    const step = {kind:"step" as const,id:"1",at:1,tool:"mcp__ccc_agent__thread_start",about:"위임",state:"done" as const};
    expect(madeBy([step],[emptyThread])[0].thread?.id).toBe("e1");
    // In-flight sending message keeps a thread open if removed from list (H1).
    const {root,row,view,answer,read} = await projectPage([thread({talk:kept})],{session:{id:"s-dead",project:"p",source:"ccc",state:"exited",refs:{runtime:"claude",cwdRef:"c",environment:"local"}},send:() => new Promise(() => undefined)});
    row.press();
    const open = write(root,"보내는 중인 말");
    await vi.waitFor(() => { expect(open.textContent).toContain("보내는 중인 말"); });
    answer.threads = []; read();
    await vi.waitFor(() => { expect(open.textContent).toContain("닫혔거나 보관되었습니다"); });
    expect([open.hidden,open.textContent.includes("보내는 중인 말")]).toEqual([false,true]);
    // Empty exited thread stays open with program-ended guidance and terminal button (NOT closed/archived).
    answer.threads = [thread({id:"t",session:"s-dead",empty:true})]; read();
    await vi.waitFor(() => { expect(open.textContent).toContain("대화가 시작되기 전에 프로그램이 종료되어"); });
    expect(open.textContent).not.toContain("닫혔거나 보관되었습니다");
    expect(open.textContent).toContain("터미널로 보기");
    view.dispose();
});

it("keeps unarrived main words across session switch and reload, while dropping confirmed arrivals (R5 H1)", async () => {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const storage = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => storage.get(k) ?? null,
        setItem:(k: string, v: string) => { storage.set(k,v); },
        removeItem:(k: string) => { storage.delete(k); },
    });
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]};
    const sessions = new Map<string,object>([
        ["s1",{id:"s1",project:"p",source:"ccc",title:"메인 대화",state:"exited",refs:{runtime:"claude",cwdRef:"c",environment:"local"}}],
        ["s2",{id:"s2",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude",cwdRef:"c",environment:"local"}}],
    ]);
    let mainState: object | undefined = {session:"s1",conversation:"c1",tool:"claude",runs:false};
    let s1Answer: {entries: object[]; said: object[]; entered: string[]; listens: boolean; busy: boolean; state: string} = {state:"1",entries:[],said:[],entered:[],listens:false,busy:false};
    const s2Answer = {state:"2",entries:[{id:"u2",at:Date.now() + 1000,kind:"user",text:"다른 부탁 둘"},{id:"a2",at:Date.now() + 1001,kind:"answer",text:"둘째 답"}],said:[],entered:[] as string[],listens:true,busy:false};
    let changed: (events: object[]) => void = () => undefined;
    setPage({store:{on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined,projects:() => [project],project:() => project,session:(_p: string, id?: string) => id ? sessions.get(id) : undefined,sessions:() => [...sessions.values()],rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]})},connection:{onChange:() => () => undefined}} as never);
    let sayCount = 0;
    const change = createChange({allow:async () => false,isRead:a => a === "threadRead" || a === "talkRead" || a === "threadTalk",failed:vi.fn(),say:vi.fn(),send:(async (action: string) => {
        if (action === "talkUnsay") return {taken:false};
        sayCount++;
        return {session:sayCount === 1 ? "s1" : "s2",project:"p"};
    }) as Send,tell() {},projectName:() => undefined});
    const makeView = () => {
        const app = {select:vi.fn(),failed:vi.fn(),say:vi.fn(),change:(wanted: Change<unknown>) => change({...wanted,shown:() => true}),onEvents:(_types: string[],react: typeof changed) => { changed = react; return () => undefined; },
            request:async (action: string, params?: {session?: string; wait?: number}, signal?: AbortSignal) => {
                if (action === "threadRead") return {main:mainState,threads:[],turns:1,stopped:false,most:3,decisions:[]};
                if (action === "talkRead") {
                    if (params?.wait && params.wait > 0) return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); });
                    return params?.session === "s1" ? s1Answer : s2Answer;
                }
                return {entries:[],more:false,readable:true};
            }} as unknown as App;
        const view = createProjectTalk(app,() => document.createElement("div"));
        view.show(project as never,false);
        view.setVisible(true);
        return {view,root:view.root as unknown as StandInElement};
    };
    const first = makeView();
    const mainSection = first.root.querySelector(".thread-main")!;
    const field = mainSection.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
    await vi.waitFor(() => { expect(mainSection.textContent).toBeDefined(); });
    // Send 1 -> s1 (exits without taking it), then Send 2 -> s2 (resumes & answers).
    field.value = "중요한 부탁 하나"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sayCount).toBe(1); });
    mainState = {session:"s2",conversation:"c1",tool:"claude",runs:true};
    field.value = "다른 부탁 둘"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sayCount).toBe(2); });
    await vi.waitFor(() => { expect(mainSection.textContent).toContain("둘째 답"); });
    // Unarrived words MUST stay with 다시 보내기!
    expect(mainSection.textContent).toContain("중요한 부탁 하나");
    expect(mainSection.textContent).toContain("답하기 전에 프로그램이 끝났습니다");
    expect(mainSection.textContent).toContain("다시 보내기");
    first.view.dispose();

    // Reload: saved draft restores "중요한 부탁 하나" and STILL keeps it because s1 did not take it!
    const reloaded = makeView();
    const reloadMain = reloaded.root.querySelector(".thread-main")!;
    await vi.waitFor(() => { expect(reloadMain.textContent).toContain("둘째 답"); });
    expect(reloadMain.textContent).toContain("중요한 부탁 하나");
    expect(reloadMain.textContent).toContain("다시 보내기");

    // Now simulate s1 actually having taken the message -> next sync deletes it cleanly!
    s1Answer = {...s1Answer,entries:[{id:"u1",at:Date.now(),kind:"user",text:"중요한 부탁 하나"}]};
    // Trigger reload where s1 confirms arrival.
    reloaded.view.dispose();
    const confirmed = makeView();
    const confMain = confirmed.root.querySelector(".thread-main")!;
    await vi.waitFor(() => { expect(confMain.textContent).toContain("둘째 답"); });
    await vi.waitFor(() => { expect(confMain.textContent).not.toContain("중요한 부탁 하나"); });
    confirmed.view.dispose();
});

it("redraws the main AI picker when late options arrive and always sends the drawn tool (R5 M1)", async () => {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const storage = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => storage.get(k) ?? null,
        setItem:(k: string, v: string) => { storage.set(k,v); },
        removeItem:(k: string) => { storage.delete(k); },
    });
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]};
    let opts = {defaultTool:"claude",missing:[] as string[]};
    const listeners = new Set<() => void>();
    setPage({store:{
        on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
        load:async () => undefined,loadSessions:async () => undefined,
        projects:() => [project],project:() => project,session:() => undefined,sessions:() => [],
        rows:() => ({active:[],archived:[]}),options:() => opts,
    },connection:{onChange:() => () => undefined}} as never);
    const sent: {action: string; params?: Record<string,unknown>}[] = [];
    const change = createChange({allow:async () => false,isRead:a => a === "threadRead" || a === "talkRead" || a === "threadTalk",failed:vi.fn(),say:vi.fn(),send:(async (action: string, params?: Record<string,unknown>) => {
        sent.push({action,params});
        return {session:"s1",project:"p"};
    }) as Send,tell() {},projectName:() => undefined});
    const app = {select:vi.fn(),failed:vi.fn(),say:vi.fn(),change:(wanted: Change<unknown>) => change({...wanted,shown:() => true}),onEvents:() => () => undefined,
        request:async (action: string, _p?: object, signal?: AbortSignal) => {
            if (action === "talkRead") return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); });
            return {threads:[],turns:1,stopped:false,most:3,decisions:[]};
        }} as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    view.show(project as never,false); view.setVisible(true);
    const mainSection = root.querySelector(".thread-main")!;
    const picker = await vi.waitFor(() => { const p = mainSection.querySelector(".ui-select") as (StandInElement & {value?: string}) | null; expect(p).not.toBeNull(); return p!; });
    expect(picker.value).toBe("claude");

    // 1) Late pageOptions arrives -> store notifies listeners -> picker redraws to codex and sends codex!
    opts = {defaultTool:"codex",missing:[]};
    for (const fn of listeners) fn();
    expect(picker.value).toBe("codex");
    const field = mainSection.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
    field.value = "첫 말"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0].params?.tool).toBe("codex");

    // 2) Options/localStorage change WITHOUT triggering a redraw -> say() still sends drawnTool ("codex"), never diverging from what picker shows!
    opts = {defaultTool:"claude",missing:[]};
    storage.set("ccc-main-tool","claude");
    expect(picker.value).toBe("codex");
    field.value = "둘째 말"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    expect(sent[1].params?.tool).toBe("codex");
    view.dispose();
});

it("marks gone threads as lost and surfaces thread container preparation cards when leaving the thread (R5 M4 & M5)", async () => {
    // M4 model checks:
    const goneThread = thread({id:"g",session:"s-g",gone:true});
    expect(wordOf(goneThread)).toBe("이어갈 수 없음");
    expect(groups([goneThread]).map(g => g.state)).toEqual(["lost"]);
    expect(lineOf(goneThread)).toBe("대화 기록 파일이 없어 이어갈 수 없습니다.");

    // M4 open view check (skips threadTalk and shows gone guidance + 터미널로 보기):
    const gonePage = await projectPage([thread({id:"t",session:"s-g",gone:true})],{session:{id:"s-g",project:"p",source:"ccc",state:"exited",refs:{runtime:"claude",cwdRef:"c",environment:"local"}}});
    gonePage.row.press();
    await vi.waitFor(() => { expect(gonePage.root.querySelector(".thread-open")!.textContent).toContain("이 대화의 기록 파일이 없어 여기서 이어갈 수 없습니다."); });
    expect(gonePage.root.querySelector(".thread-open")!.textContent).toContain("터미널로 보기");
    expect(gonePage.asked).not.toContain("threadTalk");
    gonePage.view.dispose();

    // M5: sending in thread t when container is not ready shows row indicator and moves card to main with .thread-from when leaving thread!
    const page = await projectPage(
        [thread({id:"t",title:"스레드 A",talk:{...kept,environment:"docker"}}),thread({id:"u",title:"스레드 B",talk:kept})],
        {
            send:async (action: string) => {
                if (action === "threadSay") throw new RequestError("environment-not-ready","컨테이너가 준비되지 않았습니다.",undefined,{kind:"outside"});
                return {};
            },
            request:async (action: string) => action === "environmentReady" ? {ready:false,reason:"unavailable",code:"engine-unavailable"} : undefined,
        },
    );
    // Stub checkVisibility on StandInElement so paneVisible() tracks hidden ancestors.
    const vis = (el: StandInElement): boolean => {
        let cur: StandInElement | undefined = el;
        while (cur) { if (cur.hidden) return false; cur = (cur as unknown as {parent?: StandInElement}).parent; }
        return true;
    };
    const origProto = StandInElement.prototype as unknown as {checkVisibility?: () => boolean; append: (...nodes: (StandInElement | string)[]) => void; insertBefore: (node: StandInElement, next: StandInElement | null) => StandInElement};
    const prevCheck = origProto.checkVisibility, prevAppend = origProto.append, prevInsert = origProto.insertBefore;
    const prevParentDesc = Object.getOwnPropertyDescriptor(StandInElement.prototype,"parentElement");
    origProto.checkVisibility = function(this: StandInElement) { return vis(this); };
    const detach = (n: StandInElement) => {
        const old = (n as unknown as {parent?: StandInElement}).parent;
        if (old) old.children = old.children.filter(c => c !== n);
    };
    origProto.append = function(this: StandInElement, ...nodes: (StandInElement | string)[]) {
        for (const n of nodes) if (typeof n !== "string") detach(n);
        prevAppend.call(this,...nodes);
    };
    origProto.insertBefore = function(this: StandInElement, node: StandInElement, next: StandInElement | null) {
        detach(node);
        return prevInsert.call(this,node,next);
    };
    Object.defineProperty(StandInElement.prototype,"parentElement",{get() { return (this as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
    try {
        const openPane = page.root.querySelector(".thread-open")!;
        const mainPane = page.root.querySelector(".thread-main")!;
        page.row.press();
        write(page.root,"스레드 작업");
        await vi.waitFor(() => { expect(openPane.querySelector(".thread-prepare")).not.toBeNull(); });
        // Row for thread t shows container-prep waiting indicator.
        expect(page.row.textContent).toContain("컨테이너 준비 필요");
        // Switch to thread u -> card moves to .thread-main with clickable .thread-from naming 스레드 A!
        const rowU = page.root.all.find(e => e.dataset.thread === "u" && e.className.includes("thread-main-button"))!;
        rowU.press();
        await vi.waitFor(() => { expect(mainPane.querySelector(".thread-prepare")).not.toBeNull(); });
        const fromBtn = mainPane.querySelector(".thread-prepare")!.querySelector(".thread-from")!;
        expect(fromBtn.textContent).toContain("스레드 A");
        // Clicking .thread-from reopens thread t and moves card back into .thread-open!
        fromBtn.press();
        await vi.waitFor(() => { expect(openPane.querySelector(".thread-prepare")).not.toBeNull(); });
        expect(mainPane.querySelector(".thread-prepare")).toBeNull();
    } finally {
        origProto.checkVisibility = prevCheck;
        origProto.append = prevAppend;
        origProto.insertBefore = prevInsert;
        if (prevParentDesc) Object.defineProperty(StandInElement.prototype,"parentElement",prevParentDesc);
        else delete (StandInElement.prototype as unknown as Record<string,unknown>).parentElement;
        page.view.dispose();
    }
});

it("keeps explicit AI choice if threadRead fails after switching AI, and clears once threadRead succeeds (R5 L2)", async () => {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]};
    const otherProject = {id:"q",name:"q",checkouts:[{id:"cq",path:"/q",state:"ready"}]};
    setPage({store:{
        on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined,
        projects:() => [project,otherProject],project:(id: string) => id === "q" ? otherProject : project,session:() => undefined,sessions:() => [],
        rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]}),
    },connection:{onChange:() => () => undefined}} as never);
    let readFails = false, holdPRead = false;
    let mainState: object = {session:"s1",conversation:"c1",tool:"codex",runs:false};
    const sent: Record<string,unknown>[] = [];
    const change = createChange({allow:async () => false,isRead:a => a === "threadRead" || a === "talkRead" || a === "threadTalk",failed:vi.fn(),say:vi.fn(),send:(async (_a: string, params?: Record<string,unknown>) => {
        sent.push(params ?? {});
        return {session:"s2",project:"p"};
    }) as Send,tell() {},projectName:() => undefined});
    const app = {select:vi.fn(),failed:vi.fn(),say:vi.fn(),change:(wanted: Change<unknown>) => change({...wanted,shown:() => true}),onEvents:() => () => undefined,
        request:async (action: string, params?: {project?: string}, signal?: AbortSignal) => {
            if (action === "talkRead") return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); });
            if (action === "threadRead") {
                if (params?.project === "q") return {main:{session:"sq",conversation:"cq",tool:"codex",runs:true},threads:[],turns:1,stopped:false,most:3,decisions:[]};
                if (holdPRead) return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); });
                if (readFails) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                return {main:mainState,threads:[],turns:1,stopped:false,most:3,decisions:[]};
            }
            return {entries:[],more:false,readable:true};
        }} as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    view.show(project as never,false); view.setVisible(true);
    const mainSection = root.querySelector(".thread-main")!;
    const picker = await vi.waitFor(() => { const p = mainSection.querySelector(".ui-select") as (StandInElement & {value?: string; onchange?: (e: unknown) => void}) | null; expect(p).not.toBeNull(); return p!; });
    expect(picker.value).toBe("codex");
    // Choose Claude via the select's onchange handler, then make post-send threadRead fail.
    picker.value = "claude";
    picker.onchange?.(new Event("change"));
    readFails = true;
    const field = mainSection.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
    field.value = "클로드로 전환"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0].tool).toBe("claude");
    await new Promise(done => setTimeout(done,20));
    // Because threadRead failed, picker MUST stay "claude" and next send MUST send tool:"claude"!
    expect(picker.value).toBe("claude");
    field.value = "두 번째 말"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    expect(sent[1].tool).toBe("claude");
    // Switching from p to q while p's post-send threadRead is aborted MUST NOT clear p's explicit AI choice!
    readFails = false;
    holdPRead = true;
    field.value = "전환 중 말"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(3); });
    await new Promise(done => setTimeout(done,10));
    view.show(otherProject as never,false);
    await new Promise(done => setTimeout(done,30));
    holdPRead = false;
    readFails = true;
    view.show(project as never,false);
    await new Promise(done => setTimeout(done,20));
    expect(picker.value).toBe("claude");
    // Once threadRead succeeds with Claude main, explicit choice is cleared while picker reflects Claude main.
    readFails = false;
    mainState = {session:"s2",conversation:"c2",tool:"claude",runs:true};
    field.value = "세 번째 말"; field.oninput({target:field});
    mainSection.querySelector(".talk-send")!.press();
    await vi.waitFor(() => { expect(sent).toHaveLength(4); });
    await vi.waitFor(() => { expect(picker.value).toBe("claude"); });
    // Verify explicit override was genuinely cleared: a subsequent refresh with Codex main moves picker back to Codex.
    mainState = {session:"s3",conversation:"c3",tool:"codex",runs:true};
    view.setVisible(false);
    view.setVisible(true);
    await vi.waitFor(() => { expect(picker.value).toBe("codex"); });
    view.dispose();
});

it("guards out-of-order threadRead, migrates thread id in ensureRead, stops threadTalk failure loop, and avoids spinner on gone main (Step 4 A#10, A#11, A#15, A#16)", async () => {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const storage = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => storage.get(k) ?? null,
        setItem:(k: string, v: string) => { storage.set(k,v); },
        removeItem:(k: string) => { storage.delete(k); },
    });
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p-step4-a",name:"p-step4-a",checkouts:[{id:"c",path:"/p-step4-a",state:"ready"}]};
    const listeners = new Set<() => void>();
    setPage({store:{
        on:(fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
        load:async () => undefined,loadSessions:async () => undefined,
        projects:() => [project],project:() => project,session:() => undefined,sessions:() => [],
        rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]}),
    },connection:{onChange:() => () => undefined}} as never);

    // A#10 + A#11: Hold first threadRead (seq 1); send a message triggering ensureRead (seq 2) with newer tool "codex" and thread migration s1 -> conv1;
    // then resolve seq 1 with stale "claude" -> UI & cache MUST keep seq 2 ("codex") and migrate thread draft/open id!
    let resolveRead1!: (v: unknown) => void;
    let threadReadCount = 0;
    const sent: Record<string,unknown>[] = [];
    const failed = vi.fn();
    let threadTalkCount = 0, failTalk = true;
    const change = createChange({allow:async () => false,isRead:a => a === "threadRead" || a === "talkRead" || a === "threadTalk",failed:vi.fn(),say:vi.fn(),send:(async (_a: string, params?: Record<string,unknown>) => {
        sent.push(params ?? {});
        return {session:"s-new",project:"p-step4-a"};
    }) as Send,tell() {},projectName:() => undefined});
    const app = {
        select:vi.fn(),failed,say:vi.fn(),
        change:(wanted: Change<unknown>) => change({...wanted,shown:() => true}),
        onEvents:() => () => undefined,
        request:async (action: string, params?: {thread?: string}, signal?: AbortSignal) => {
            if (action === "talkRead") return new Promise((_,reject) => { signal?.addEventListener("abort",() => reject(new RequestError("aborted","aborted"))); });
            if (action === "threadRead") {
                threadReadCount++;
                if (threadReadCount === 1) return new Promise(done => { resolveRead1 = done; });
                return {
                    main:{session:"s-codex",conversation:"c-codex",tool:"codex",runs:true},
                    threads:[{id:"conv1",session:"s1",tool:"claude",title:"이동 스레드",state:"resting",at:10,text:"완료"}],
                    turns:1,stopped:false,most:3,decisions:[],
                };
            }
            if (action === "threadTalk") {
                threadTalkCount++;
                if (failTalk) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                return {entries:[{id:"e1",at:1,kind:"answer",text:"복구된 내용"}],more:false,readable:true};
            }
            return {entries:[],more:false,readable:true};
        },
    } as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    try {
        view.show(project as never,false);
        view.setVisible(true);
        await vi.waitFor(() => expect(threadReadCount).toBe(1));
        const mainSection = root.querySelector(".thread-main")!;
        const field = mainSection.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
        field.value = "빠른 말"; field.oninput({target:field});
        resolveRead1({main:{session:"s-old",conversation:"c-old",tool:"claude",runs:true},threads:[{id:"s1",session:"s1",tool:"claude",title:"초기",state:"resting",at:5,text:"전"}],turns:1,stopped:false,most:3,decisions:[]});
        await vi.waitFor(() => expect(root.textContent).toContain("초기"));
        // Open thread "s1" and type draft into beside box.
        const rowBtn = root.querySelectorAll("button").find(b => b.textContent.includes("초기"))!;
        rowBtn.press();
        const openSection = root.querySelector(".thread-open")!;
        const besideField = openSection.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void};
        besideField.value = "초안 유지"; besideField.oninput({target:besideField});
        // Now force read #2 (from threads reader) to hang, and fire say() which calls ensureRead(of, true) -> read #3 resolves with codex + conv1!
        let resolveStale!: (v: unknown) => void;
        let holdNext = true;
        const origReq = app.request;
        app.request = (async (action: string, params?: {thread?: string}, signal?: AbortSignal) => {
            if (action === "threadRead" && holdNext) {
                holdNext = false;
                return new Promise(done => { resolveStale = done; });
            }
            return origReq(action as never,params as never,signal);
        }) as App["request"];
        view.setVisible(false);
        view.setVisible(true);
        await new Promise(r => setTimeout(r,20));
        mainSection.querySelector(".talk-send")!.press();
        await vi.waitFor(() => expect(sent.length).toBe(1));
        await vi.waitFor(() => expect(root.textContent).toContain("이동 스레드"));
        // Now resolve the older stale read with "claude" -> MUST NOT overwrite "codex" or drop migrated "conv1" draft!
        resolveStale({main:{session:"s-stale",conversation:"c-stale",tool:"claude",runs:true},threads:[{id:"s1",session:"s1",tool:"claude",title:"옛 스레드",state:"resting",at:1,text:"옛"}],turns:1,stopped:false,most:3,decisions:[]});
        await new Promise(r => setTimeout(r,30));
        const picker = mainSection.querySelector(".ui-select") as unknown as {value: string};
        expect(picker.value).toBe("codex");
        expect(root.textContent).toContain("이동 스레드");
        expect(besideField.value).toBe("초안 유지");
    } finally { view.dispose(); }

    // A#15: threadTalk failure must NOT loop on unrelated store redraws; explicit again() retries once!
    threadTalkCount = 0; failTalk = true; failed.mockClear();
    const app15 = {
        select:vi.fn(),failed,say:vi.fn(),change:vi.fn(),onEvents:() => () => undefined,
        request:async (action: string) => {
            if (action === "threadRead") return {main:{conversation:"m1",tool:"claude",runs:false,talk:{id:"m1",at:1}},threads:[],turns:1,stopped:false,most:3,decisions:[]};
            if (action === "threadTalk") {
                threadTalkCount++;
                if (failTalk) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                return {entries:[{id:"e1",at:1,kind:"answer",text:"복구된 내용"}],more:false,readable:true};
            }
            return {entries:[],more:false,readable:true};
        },
    } as unknown as App;
    const view15 = createProjectTalk(app15,() => document.createElement("div"));
    view15.show(project as never,false); view15.setVisible(true);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(threadTalkCount).toBe(1);
    for (let i = 0; i < 4; i++) for (const fn of listeners) fn();
    await new Promise(r => setTimeout(r,30));
    expect(threadTalkCount).toBe(1);
    expect(failed).toHaveBeenCalledTimes(1);
    failTalk = false;
    const againFn = (failed.mock.calls[0][1] as {again?: () => void})?.again;
    expect(againFn).toBeTypeOf("function");
    againFn!();
    await vi.waitFor(() => expect(threadTalkCount).toBe(2));
    await vi.waitFor(() => expect((view15.root as unknown as StandInElement).textContent).toContain("복구된 내용"));
    view15.dispose();

    // A#16: gone main conversation without a store session must NOT show loading spinner forever and must show gone banner + 새 대화 시작.
    const app16 = {
        select:vi.fn(),failed:vi.fn(),say:vi.fn(),change:vi.fn(),onEvents:() => () => undefined,
        request:async (action: string) => {
            if (action === "threadRead") return {main:{conversation:"c-gone",tool:"codex",runs:false,gone:true,talk:{id:"c-gone",at:1}},threads:[],turns:1,stopped:false,most:3,decisions:[]};
            throw new Error("should not call " + action);
        },
    } as unknown as App;
    const view16 = createProjectTalk(app16,() => document.createElement("div")), root16 = view16.root as unknown as StandInElement;
    view16.show(project as never,false); view16.setVisible(true);
    await vi.waitFor(() => expect(root16.textContent).toContain("새 대화 시작"));
    expect(root16.textContent).not.toContain("대화를 불러오는 중");
    expect(root16.textContent).toContain("기록 파일이 없어 이어갈 수 없습니다");
    view16.dispose();
});

it("keeps newer own entries and deduplicates files on rooms.join, avoids stale ensureRead return, and shows decisions loading while unread (Step 4 P2A-3, P2A-6, P2A-8)", async () => {
    standInPage();
    vi.stubGlobal("window",{setTimeout,clearTimeout,addEventListener:vi.fn(),removeEventListener:vi.fn()});
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const project = {id:"p-p2a",name:"shop",checkouts:[{id:"c1",path:"/shop",state:"ready"}]};
    const store = {
        projects:() => [project],
        project:(id: string) => id === project.id ? project : undefined,
        sessions:() => [],
        session:() => undefined,
        options:() => ({defaultTool:"claude",missing:[]}),
        on:() => () => undefined,
        load:async () => undefined,
        loadSessions:async () => undefined,
    };
    setPage({store,connection:{online:() => true,onChange:() => () => undefined,file:async () => ({path:"/files/1/dup.txt"})},newSession:vi.fn()} as never);

    // P2A-6 & P2A-8: decisions loading while unread, and say()'s ensureRead() superseded by a newer threadRead returns the newer main (not stale data) for threadSay params.
    let resolveRead1!: (v: unknown) => void;
    let resolveEnsure!: (v: unknown) => void;
    let resolveRead3!: (v: unknown) => void;
    let readCount = 0;
    const sentSayParams: Record<string,unknown>[] = [];
    const app = {
        select:vi.fn(),failed:vi.fn(),say:vi.fn(),onEvents:() => () => undefined,
        change:async ({run}: {run: (send: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => ({value:await run(async (action: string, params?: unknown) => {
            if (action === "threadSay") {
                sentSayParams.push((params ?? {}) as Record<string,unknown>);
                return {session:"s-new",project:project.id};
            }
            return {};
        }),told:false}),
        request:(action: string, params?: {project?: string}) => {
            if (action === "threadRead" && params?.project === project.id) {
                readCount++;
                if (readCount === 1) return new Promise(ok => { resolveRead1 = ok; });
                if (readCount === 2) return new Promise(ok => { resolveEnsure = ok; });
                if (readCount === 3) return new Promise(ok => { resolveRead3 = ok; });
                return Promise.resolve({main:{conversation:"m-new",tool:"codex",runs:false,talk:{id:"m-new",at:2}},threads:[],turns:1,stopped:false,most:3,decisions:[]});
            }
            if (action === "environmentList") return Promise.resolve({effective:{profile:"default"}});
            return Promise.resolve({entries:[],more:false,readable:true});
        },
    } as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    try {
        view.show(project as never,false);
        view.setVisible(true);
        const decTab = root.querySelectorAll("button").find(b => b.textContent === "결정 사항")!;
        expect(decTab).toBeDefined();
        decTab.press();
        expect(root.textContent).toContain("결정 사항을 불러오는 중");
        expect(root.textContent).not.toContain("대화에서 정한 것이 여기에 모입니다");

        // Abort initial read #1 while still pending (ownRead stays empty) so say() invokes ensureRead(of) directly (read #2) without pinning places.get(of).tool!
        await vi.waitFor(() => expect(readCount).toBe(1));
        const field = root.querySelector("textarea") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
        field.value = "테스트 전송";
        field.oninput?.({target:field} as unknown as Event);
        const sendBtn = root.querySelectorAll("button").find(b => b.className.includes("talk-send"))!;
        view.setVisible(false);
        resolveRead1({main:{conversation:"m-aborted",tool:"claude",runs:false,talk:{id:"m-aborted",at:0}},threads:[],turns:1,stopped:false,most:3,decisions:[]});
        await new Promise(r => setTimeout(r,10));
        sendBtn.press();
        await vi.waitFor(() => expect(readCount).toBe(2));

        // While ensureRead #2 is in flight, become visible -> threads.read() starts read #3 superseding ensureRead #2!
        view.setVisible(true);
        await vi.waitFor(() => expect(readCount).toBe(3));
        // Resolve newer read #3 FIRST with codex/m-new, then resolve stale ensureRead #2 LAST with claude/m-stale!
        resolveRead3({main:{conversation:"m-new",tool:"codex",runs:false,talk:{id:"m-new",at:2}},threads:[],turns:1,stopped:false,most:3,decisions:[]});
        await vi.waitFor(() => expect(root.textContent).toContain("대화에서 정한 것이 여기에 모입니다"));
        resolveEnsure({main:{conversation:"m-stale",tool:"claude",runs:false,talk:{id:"m-stale",at:1}},threads:[],turns:1,stopped:false,most:3,decisions:[]});
        await vi.waitFor(() => expect(sentSayParams).toHaveLength(1));
        // Without P2A-6, stale ensureRead #2 would return m-stale/claude directly to say() and send {main:"m-stale", tool:"claude"}!
        expect(sentSayParams[0]).toMatchObject({main:"m-new",tool:"codex"});
        const picker = root.querySelector(".ui-select") as unknown as {value: string};
        expect(picker.value).toBe("codex");
    } finally { view.dispose(); }

    // P2A-3: rooms.join(earlier, later) via leaveValue must keep live newer own & deduplicate files with same path.
    const {leaveValue} = await import("../../web/app/written.js");
    const {createTalk} = await import("../../web/talk/view.js");
    const tv2 = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
    try {
        const key = "p2a-join-room";
        tv2.setVisible(true);
        tv2.show(undefined,true,false,{key,project:project.id,placeholder:"말",empty:"비어 있음",entries:[],say:async () => "s1"});
        const area = (tv2.root as unknown as StandInElement).querySelector("textarea") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
        area.value = "최신 글";
        area.oninput?.({target:area} as unknown as Event);
        // Deliver older closed-tab snapshot containing duplicate file path and an older failed entry for an id:
        leaveValue("talk " + key,{draft:"이전 글",files:[{name:"dup.txt",path:"/files/1/dup.txt"},{name:"dup.txt",path:"/files/1/dup.txt"}],own:[{id:"m-live",text:"살아있는 말",at:1,sent:false}]});
        // Inject second older snapshot for same id with different text — live entry already in room must win!
        leaveValue("talk " + key,{draft:"",files:[{name:"dup.txt",path:"/files/1/dup.txt"}],own:[{id:"m-live",text:"덮어쓰면 안됨",at:0,sent:false}]});
        const filesCount = (tv2.root as unknown as StandInElement).querySelectorAll("div").filter(d => d.className.split(" ").includes("talk-file")).length;
        expect(filesCount).toBe(1);
        expect((tv2.root as unknown as StandInElement).textContent).toContain("살아있는 말");
        expect((tv2.root as unknown as StandInElement).textContent).not.toContain("덮어쓰면 안됨");
    } finally { tv2.dispose(); }
});

it("classifies closing running threads as 닫는 중 (R6 L11) and renders delegated thread cards in beside view (R6 L9)", async () => {
    // R6 L11: model classifies closed && runs (both resting and working) as "closing" / "닫는 중".
    const closingIdle = thread({id:"c1",runs:true,closed:true,state:"resting"});
    const closingWork = thread({id:"c2",runs:true,closed:true,state:"working"});
    expect([wordOf(closingIdle),wordOf(closingWork)]).toEqual(["닫는 중","닫는 중"]);
    expect(groups([closingIdle,closingWork]).map(g => [g.state,g.threads.map(t => t.id)])).toEqual([["closing",["c1","c2"]]]);
    expect(lineOf(closingWork)).toBe("잠시 뒤 프로그램이 종료됩니다");

    // R6 L9: opening a former main conversation in `beside` renders its delegated thread_start cards!
    const formerMain = thread({id:"t",title:"결제 오류",talk:kept});
    const child = thread({id:"child",title:"장바구니 고치기",byMain:true,startedAs:"장바구니 고치기",state:"working",runs:true});
    const {root,row,view} = await projectPage([formerMain,child],{
        talk:async () => ({entries:[{id:"s1",at:1,kind:"step",tool:"mcp__ccc_agent__thread_start",about:"장바구니 고치기",state:"done"}],more:false,readable:true}),
    });
    try {
        row.press();
        const open = root.querySelector(".thread-open")!;
        await vi.waitFor(() => {
            const card = open.all.find(e => e.className.split(" ").includes("thread-card"));
            expect(card).toBeDefined();
            expect(card!.textContent).toContain("장바구니 고치기");
        });
    } finally { view.dispose(); }
});
