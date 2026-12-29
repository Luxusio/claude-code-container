import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { groupsOf } from "../../web/sessions/archive.js";
import { archiveChanged, createTalks, keepOrder } from "../../web/sessions/talks.js";
import { runtimes } from "../../web/sessions/parts/state.js";
import { toolIcon } from "../../web/ui/atoms/icon.js";
import { inPage, standInPage, type StandInElement } from "./helpers/page-elements.js";

// The conversations in the list on the left: below which project they stand, and what a click on one asks the server for.
const talk = (id: string, title: string | undefined, more = {}) => ({id,at:1,title,runtime:"codex",environment:"local",profile:"default",...more});
const connected = (id: string, name = id, more = {}) => ({id,name,archived:false,checkouts:[],...more});
const folder = (path: string, ...talks: object[]) => ({path,talks});
const numbered = (n: number) => Array.from({length:n},(_,i) => talk("t" + i,"일 " + i,{at:100 - i}));
vi.mock("../../web/ui/organisms/toast.js",() => ({toast:() => () => undefined}));
let answer: unknown, sent: [string,Record<string,unknown>][], selected: object[], failed: unknown[], app: App, visits = 0;
const newSession = vi.fn();
let heard: (events: never[], gap: boolean) => void;
beforeEach(() => {
    standInPage();
    newSession.mockClear();
    [sent,selected,failed] = [[],[],[]];
    visits = 0;
    const send = async (action: string, params: Record<string,unknown> = {}) => {
        if (action === "conversationFolders") { if (answer instanceof Error) throw answer; return answer; }
        sent.push([action,params]);
        if (action === "projectOpen" || action === "checkoutConnect") return {id:"p",name:"b",checkouts:[{id:"c",path:params.path,state:"ready"}]};
        return {id:"s",project:"p"};
    };
    app = {request:send,open:vi.fn(),onEvents:(_types: string[], handle: typeof heard) => { heard = handle; return () => undefined; },failed:(e: unknown) => failed.push(e),select:(s: object) => { visits++; selected.push(s); },change:async ({run}: {run(s: typeof send): unknown}) => ({value:await run(send),told:false})} as unknown as App;
    setPage({store:{visits:() => visits,view:() => ({page:"home"}),load:async () => undefined,loadSessions:async () => undefined,add() {},put() {},sessions:() => []},connection:{request:send,reachable:async () => true},terminal:{client:"me"}} as never);
});
afterEach(() => { vi.unstubAllGlobals(); });
async function shown() {
    const list = createTalks(app,() => undefined);
    await list.read();
    /** Every button with a key, from top to bottom, without those that stand at the end of a row. */
    const buttons = (rows: HTMLElement[]) => rows.flatMap(r => { const e = inPage(r); return e.dataset.key ? [e] : e.all.filter(c => c.dataset.key); });
    const keys = (rows: HTMLElement[]) => buttons(rows).map(b => b.dataset.key).filter(k => !/^[an]:/.test(k));
    const press = (rows: HTMLElement[], key: string) => buttons(rows).find(b => b.dataset.key === key)!.press();
    return {list,keys,press,
        projects(query = "",taken: string[] = []) { const {blocks,more} = list.projects(query,taken.map(name => connected(name,name)),newSession); return [...blocks.flatMap(b => b.rows),...(more ? [more] : [])]; }};
}

it("says when it leaves out earlier conversations", async () => {
    answer = {folders:[{...folder("/scratch",...numbered(5)),loose:true,older:true}],unplaced:0,incomplete:false};
    const {list,press} = await shown(), words = () => list.loose("").map(r => inPage(r).textContent).join(" ");
    expect(words()).not.toContain("200"); press(list.loose(""),"o:loose"); expect(words()).toContain("최근 대화 200개까지만");
});

it("shows a folder with conversations as a project, and its conversations only to who searches", async () => {
    answer = {folders:[folder("C:\\w\\shop",...numbered(5)),folder("C:\\w\\one",talk("x","하나"))],unplaced:0,incomplete:false};
    const {keys,projects} = await shown();
    expect(keys(projects())).toEqual(["f:C:\\w\\shop","f:C:\\w\\one"]);
    expect(keys(projects("shop"))).toEqual(["f:C:\\w\\shop","t:t0","t:t1","t:t2","t:t3","t:t4"]);
});

it("shows the newest conversations without a project, and the others when asked", async () => {
    answer = {folders:[{...folder("/scratch",...numbered(5)),loose:true}],unplaced:0,incomplete:false};
    const {list,keys,press} = await shown(), more = "o:loose", rows = () => list.loose("");
    expect(keys(rows())).toEqual(["t:t0","t:t1","t:t2",more]);
    const line = inPage(rows().at(-1)!);
    expect([line.textContent,line.getAttribute("aria-expanded")]).toEqual(["대화 2개 더 보기","false"]);
    press(rows(),more);
    expect(keys(rows())).toEqual(["t:t0","t:t1","t:t2","t:t3","t:t4",more]);
});

it("opens with some folders, and all when the user asks", async () => {
    answer = {folders:Array.from({length:10},(_,n) => folder("/w/f" + n,talk("t" + n,"일"))),unplaced:0,incomplete:false};
    const {keys,press,projects} = await shown(), named = () => keys(projects()).filter(k => !k?.startsWith("t:"));
    expect(named()).toHaveLength(9);
    press(projects(),"o:folders");
    expect(named()).toHaveLength(11);
});

it("puts those of a project below that project, and those without one apart", async () => {
    answer = {folders:[{...folder("/w/shop",talk("a","결제")),project:"p1",checkout:"c"},{...folder("/w/shop-2",talk("b","배포",{at:5})),project:"p1",checkout:"d"},
        {...folder("/scratch",talk("l","질문")),loose:true},{...folder("/scratch2",talk("m","둘째 질문")),loose:true,project:"p9"}],unplaced:0,incomplete:false};
    const {list,keys} = await shown(), all = [connected("p1"),connected("p9","p9",{loose:true})];
    expect(keys(list.of(all[0],all,"",false))).toEqual(["t:b","t:a"]);
    expect(keys(list.of(all[1],all,"",false))).toEqual([]);
    expect(keys(list.loose(""))).toEqual(["t:l","t:m"]);
    expect(list.projects("",all,newSession).blocks).toEqual([]);
});

it("puts another working tree with the folder of its repository, marked with its branch, and opens it there", async () => {
    answer = {folders:[{...folder("/w/shop--pay",talk("a","결제",{at:5})),origin:"/w/shop",tree:true,branch:"feature/card"},{...folder("/w/shop/web",talk("b","화면",{at:4})),origin:"/w/shop",inner:true}],unplaced:0,incomplete:false};
    const {keys,press,projects} = await shown();
    expect(keys(projects())).toEqual(["f:/w/shop"]);
    expect(keys(projects("shop"))).toEqual(["f:/w/shop","t:a","t:b"]);
    expect(projects("shop").slice(1).map(r => inPage(r).all.find(e => e.className === "place")?.textContent)).toEqual(["pay","web"]);
    expect(keys(projects("feature/"))).toEqual(["f:/w/shop","t:a"]);
    press(projects("shop"),"t:a");
    await vi.waitFor(() => { expect(selected).toHaveLength(2); },5000);
    await new Promise(done => setTimeout(done,20));
    press(projects("shop"),"t:b");
    await vi.waitFor(() => { expect(selected).toHaveLength(4); },5000);
    // The server finds the project of a working tree. One inside of a project is connected to that.
    expect(sent.filter(([action]) => action !== "sessionStart")).toEqual([["projectOpen",{path:"/w/shop--pay"}],["projectOpen",{path:"/w/shop"}],["checkoutConnect",{project:"p",path:"/w/shop/web"}]]);
    expect(failed).toEqual([]);
});

it("keeps a project in its place when a click connects it", () => {
    const order = keepOrder(), shown = (...paths: string[]) => order(paths.map(path => ({path,rows:[]}))).map(b => b.path).join("");
    expect(shown("a","b","c")).toBe("abc");
    // The server lists connected ones first.
    expect(shown("c","a","b")).toBe("abc");
    expect(shown("c","n","a","b")).toBe("abcn");
    expect(shown("n","a")).toBe("an");
});

it("tells two folders with one name apart, also from a project", async () => {
    answer = {folders:[folder("C:\\ChatGPT\\Enne",talk("a","일")),folder("C:\\w\\other",talk("b","일"))],unplaced:0,incomplete:false};
    const {projects} = await shown(), text = (taken: string[]) => projects("",taken).map(r => r.textContent);
    expect(text(["Enne"])[0]).toBe("EnneChatGPT");
    expect(text([])[0]).toBe("Enne");
});

it("finds a conversation by its title or its folder", async () => {
    answer = {folders:[folder("/w/shop",talk("a","결제 오류"),talk("b",undefined,{at:new Date(2026,11,23).getTime()})),folder("/w/other",talk("c","문서"))],unplaced:0,incomplete:false};
    const {keys,projects} = await shown();
    expect(keys(projects("결제"))).toEqual(["f:/w/shop","t:a"]);
    expect(keys(projects("shop"))).toEqual(["f:/w/shop","t:b","t:a"]);
    // One without a name is known by its tool and day.
    expect(keys(projects("codex 대화 12월 23일"))).toEqual(["f:/w/shop","t:b"]);
    expect(keys(projects("없음"))).toEqual([]);
});

it("connects the folder and goes on with exactly that conversation there", async () => {
    answer = {folders:[folder("/w/b",talk("t","일",{environment:"docker",profile:"work"}))],unplaced:0,incomplete:false};
    const {press,projects} = await shown();
    press(projects("일"),"t:t");
    await vi.waitFor(() => { expect(failed).toEqual([]); expect(selected).toHaveLength(2); },5000);
    expect(sent[0]).toEqual(["projectOpen",{path:"/w/b"}]);
    expect(sent[1]).toEqual(["sessionStart",expect.objectContaining({project:"p",checkout:"c",runtime:"codex",environment:"docker",profile:"work",conversation:"t"})]);
    expect([selected.at(-1),failed]).toEqual([{project:"p",session:"s"},[]]);
});

it("connects the folder when the user opens it or wants a session there, and none for a conversation without a project", async () => {
    answer = {folders:[folder("/w/b",talk("t","일")),{...folder("/scratch",talk("l","질문")),loose:true}],unplaced:0,incomplete:false};
    const {list,press,projects} = await shown();
    press(projects(),"f:/w/b");
    await vi.waitFor(() => expect(selected).toEqual([{project:"p"}]));
    press(projects(),"n:/w/b");
    await vi.waitFor(() => expect(newSession).toHaveBeenCalledWith("p"));
    press(list.loose(""),"t:l");
    await vi.waitFor(() => expect(selected).toEqual([{project:"p"},{project:"p",session:"s"}]),5000);
    expect(sent.filter(([action]) => action === "projectOpen").map(([,params]) => params)).toEqual([{path:"/w/b"},{path:"/w/b"},{path:"/scratch",loose:true}]);
});

it("leaves archived conversations out unless somebody searches, and archives or restores one with its button", async () => {
    answer = {folders:[folder("/w/b",talk("t","일"),talk("old","옛 일",{archived:true})),folder("/w/c",talk("older","더 옛 일",{archived:true,at:0}))],unplaced:0,incomplete:false};
    const {list,keys,press,projects} = await shown();
    expect(keys(projects())).toEqual(["f:/w/b"]);
    expect(keys(projects("일"))).toEqual(["f:/w/b","t:t"]);
    expect(keys(list.archived(""))).toEqual([]);
    expect(keys(list.archived("옛 일"))).toEqual(["t:old","t:older"]);
    press(projects("일"),"a:t");
    await vi.waitFor(() => { expect(sent).toHaveLength(1); },5000);
    await new Promise(done => setTimeout(done,20));
    press(list.archived("옛"),"a:old");
    await vi.waitFor(() => { expect(sent).toHaveLength(2); },5000);
    const of = {runtime:"codex",environment:"local",profile:"default"};
    expect([sent,failed]).toEqual([[["conversationArchive",{...of,conversation:"t",archived:true}],["conversationArchive",{...of,conversation:"old",archived:false}]],[]]);
});

it("reads again when one was archived elsewhere on the page, also while it reads", async () => {
    answer = {folders:[folder("/w/b",talk("t","일"))],unplaced:0,incomplete:false};
    const {list,keys,projects} = await shown(), running = list.read();
    answer = {folders:[folder("/w/b",talk("t","일",{archived:true}))],unplaced:0,incomplete:false};
    archiveChanged();
    await running;
    await vi.waitFor(() => expect(keys(projects())).toEqual([]));
});

it("groups what is archived by project, sessions of CCC too, the newest first, and leaves out the rest", () => {
    const put = {archived:true}, folders = [folder("/w/a",talk("1","일",{...put,at:1}),talk("x","일")),{...folder("/w/shop",talk("2","일",{...put,at:3})),project:"p"},
        {...folder("/w/shop2",talk("3","일",{...put,at:5})),project:"p"},{...folder("/tmp/q",talk("4","일",{...put,at:4})),loose:true}];
    const session = (id: string, more = {}) => ({id,project:"p",title:id,state:"exited",source:"ccc",refs:{runtime:"claude"},createdAt:4,...more});
    // One that only ended was not archived.
    const sessions = [session("done",{completed:true}),session("ended"),session("closed",{closed:9}),session("free",{project:"q",completed:true,createdAt:2})];
    expect(groupsOf(folders as never,[connected("p","가게"),connected("q","q",{loose:true})],sessions as never).map(g => [g.id,g.name,g.path,g.items.map(i => "talk" in i ? i.talk.id : i.session.id)])).toEqual([
        ["p","가게",undefined,["3","done","2"]],["loose","프로젝트 없음",undefined,["4","free"]],["/w/a","a","/w/a",["1"]]]);
});

it("has a mark of its own for every tool, and the one of plugins for all others", () => {
    const drawn = (tool: string) => { const e = inPage(toolIcon(tool)); return [e.className,e.all.map(p => p.getAttribute("d")).join()]; };
    const all = Object.keys(runtimes).map(drawn);
    expect(all.map(([name]) => name)).toEqual(Object.keys(runtimes).map(id => "logo " + id));
    expect(new Set(all.map(([,lines]) => lines)).size).toBe(all.length);
    expect(drawn("toString")).toEqual(drawn("plugin"));
});

it("connects nothing for a conversation that only its app opens", async () => {
    answer = {folders:[folder("/w/b",talk("t","일",{runtime:"antigravity",app:true}))],unplaced:0,incomplete:false};
    const {press,projects} = await shown(), asked = vi.fn(async () => true);
    Object.assign(app,{confirm:asked});
    press(projects("일"),"t:t");
    await vi.waitFor(() => { expect(asked).toHaveBeenCalledOnce(); },5000);
    expect([sent,failed]).toEqual([[],[]]);
});

it("says why nothing opens a conversation any more, and connects nothing for it", async () => {
    const old = talk("t","일",{runtime:"opencode",environment:"docker",unopenable:true});
    answer = {folders:[folder("/w/b",old)],unplaced:0,incomplete:false};
    const {press,projects} = await shown(), asked = vi.fn(async (_: {text: string}) => true);
    Object.assign(app,{confirm:asked});
    press(projects("일"),"t:t");
    await vi.waitFor(() => { expect(asked).toHaveBeenCalledOnce(); },5000);
    expect(asked.mock.calls[0][0].text).toContain("opencode export t");
    expect([sent,failed]).toEqual([[],[]]);
    const {talkMenu} = await import("../../web/sessions/menu.js");
    expect(talkMenu(app,{path:"/w/b"},old,{open:vi.fn(),archive:vi.fn()})[0].blocked).toContain("컨테이너");
});

it("lets the list wait for the first answer, but not for long, and says when something is missing", async () => {
    vi.useFakeTimers();
    try {
        const changed = vi.fn(), list = createTalks(app,changed);
        expect(list.settled()).toBe(false);
        vi.advanceTimersByTime(3000);
        expect([list.settled(),changed.mock.calls.length]).toEqual([true,1]);
    } finally { vi.useRealTimers(); }
    answer = new Error("offline");
    const {list} = await shown();
    expect([list.settled(),inPage(list.warning()).textContent]).toEqual([true,"일부 대화 못 읽음"]);
    answer = {folders:[],unplaced:0,incomplete:false};
    expect((await shown()).list.warning()).toBeFalsy();
});

it("has a menu for every line, with what can be done there", async () => {
    answer = {folders:[folder("/w/a",talk("a","하나"),talk("b","앱에서",{app:true}))],unplaced:0,incomplete:false};
    await shown();
    const {folderMenu,talkMenu} = await import("../../web/sessions/menu.js"), open = vi.fn(), archive = vi.fn(), create = vi.fn();
    const [plain,ofApp,put] = [talk("a","하나"),talk("b","앱에서",{app:true as const}),talk("c","전",{archived:true as const})].map(t => talkMenu(app,{path:"/w/a"},t,{open,archive}));
    expect([plain,ofApp,put].map(items => items.map(i => i.label + (i.blocked ? "!" : "")))).toEqual([["이어가기","보관","폴더 경로 복사"],["이어가기!","보관","폴더 경로 복사"],["보관 해제","폴더 경로 복사"]]);
    plain[0].run(); plain[1].run();
    expect([open.mock.calls.length,archive.mock.calls.length]).toEqual([1,1]);
    expect(folderMenu(app,"/w/a",{open,create}).map(i => i.label)).toEqual(["새 스레드","프로젝트로 열기","폴더 경로 복사"]);
});

it("reads again when the server is back", async () => {
    answer = new Error("offline");
    const {keys,projects} = await shown();
    answer = {folders:[folder("/w/b",talk("t","일"))],unplaced:0,incomplete:false};
    heard([],false);
    await Promise.resolve();
    expect(keys(projects())).toEqual([]);
    heard([],true);
    await vi.waitFor(() => { expect(keys(projects())).toEqual(["f:/w/b"]); });
});

it("starts only the conversation that was pressed last, and none beside one that is starting already", async () => {
    const [a,b,c] = [talk("a","하나"),talk("b","둘"),talk("c","셋")], said: string[] = [];
    answer = {folders:[{...folder("/scratch",a,b,c),loose:true}],unplaced:0,incomplete:false};
    const {list,press} = await shown(), change = app.change, held: (() => void)[] = [];
    Object.assign(app,{say:(text: string) => said.push(text),change:(async what => { await new Promise<void>(done => { held.push(done); }); return change(what); }) as App["change"]});
    const opened = () => sent.filter(([action]) => action === "sessionStart").map(([,params]) => params.conversation);
    for (const key of ["t:a","t:b","t:c","t:a","t:b"]) press(list.loose(""),key);
    // Each connects its folder first. The answers come in any order.
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0),5000);
    await new Promise(done => setTimeout(done,20));
    for (const go of held.splice(0).reverse()) go();
    await vi.waitFor(() => expect(held).toHaveLength(1),5000);
    press(list.loose(""),"t:c");
    await new Promise(done => setTimeout(done,20));
    expect([said,held.length]).toEqual([["‘둘’ 대화를 여는 중입니다. 열린 뒤에 ‘셋’ 대화를 다시 누르세요."],1]);
    held.splice(0)[0]();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p",session:"s"}]));
    expect([opened(),failed]).toEqual([["b"],[]]);
    press(list.loose(""),"t:c");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.splice(0)[0]();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]();
    await vi.waitFor(() => expect(opened()).toEqual(["b","c"]));
});

it("says which conversation could not be archived or opened", async () => {
    const told: string[] = [], own = {...app,change:async () => { throw new Error("no"); },failed:(_e: unknown, {about}: {about?: string}) => told.push(about ?? "")} as unknown as App;
    const {archiveTalk} = await import("../../web/sessions/talk-archive.js"), {continueTalk} = await import("../../web/sessions/past.js"), one = {...talk("a","하나"),checkout:"c"} as never;
    await archiveTalk(own,one);
    await continueTalk(own,connected("p") as never,one);
    expect(told).toEqual(["‘하나’ 대화 보관:","‘하나’ 대화 이어가기:"]);
});

it("deduplicates double-clicks on the same talk, cancels on navigation, and never opens archived talk rows directly", async () => {
    const t1 = talk("same","하나"), arch = talk("arch","옛 일",{archived:true});
    answer = {folders:[folder("/w/b",t1,arch)],unplaced:0,incomplete:false};
    const {list,press,projects} = await shown(), change = app.change;
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    Object.assign(app,{change:(async what => { await held; return change(what); }) as App["change"]});

    // Double-click same talk: only ONE projectOpen, no self-cancel.
    const rows = projects("하나");
    press(rows,"t:same");
    press(rows,"t:same");
    await new Promise(done => setTimeout(done,20));
    release();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p"},{project:"p",session:"s"}]),5000);
    expect(sent.filter(([a]) => a === "projectOpen")).toHaveLength(1);
    expect(list.opened("t:same")).toBeUndefined();

    // Navigating elsewhere while connected() is in flight cancels continueTalk.
    let release2!: () => void;
    const held2 = new Promise<void>(done => { release2 = done; });
    Object.assign(app,{change:(async what => { await held2; return change(what); }) as App["change"]});
    sent.length = 0; selected.length = 0;
    press(projects("하나"),"t:same");
    await new Promise(done => setTimeout(done,10));
    visits++; // simulated sidebar click to another page/project
    release2();
    await new Promise(done => setTimeout(done,30));
    expect(sent.filter(([a]) => a === "sessionStart")).toEqual([]);

    // Clicking an archived talk row in sidebar search must NOT start a session.
    sent.length = 0;
    Object.assign(app,{change});
    press(list.archived("옛 일"),"t:arch");
    await new Promise(done => setTimeout(done,30));
    expect(sent.filter(([a]) => a === "sessionStart")).toEqual([]);
});

it("keeps a starting talk coming to the front after a refused click on another talk or re-clicking itself after navigating away (R2 L7)", async () => {
    const a = talk("a","하나"), b = talk("b","둘"), said: string[] = [];
    answer = {folders:[{...folder("/scratch",a,b),loose:true}],unplaced:0,incomplete:false};
    const {list,press} = await shown();
    let releaseStart!: () => void;
    let holdingStart = false;
    const realLikeChange: App["change"] = async what => {
        const value = await what.run((async (action: string, params?: object) => {
            sent.push([action,(params ?? {}) as Record<string,unknown>]);
            if (action === "projectOpen") return {id:"p",name:"b",checkouts:[{id:"c",path:"/scratch",state:"ready"}]};
            return {id:"s",project:"p"};
        }) as never);
        const told = !(what.shown?.() ?? true);
        return {value,told};
    };
    const baseSend = async (action: string, params: Record<string,unknown> = {}) => {
        sent.push([action,params]);
        if (action === "sessionStart") {
            holdingStart = true;
            await new Promise<void>(r => { releaseStart = r; });
            holdingStart = false;
            return {id:"s1",project:"p"};
        }
        return {id:"p",name:"b",checkouts:[{id:"c",path:"/scratch",state:"ready"}]};
    };
    Object.assign(app,{say:(t: string) => said.push(t),change:realLikeChange});
    setPage({store:{visits:() => visits,view:() => ({page:"home"}),load:async () => undefined,loadSessions:async () => undefined,add() {},put() {},sessions:() => []},connection:{request:baseSend,reachable:async () => true},terminal:{client:"me"}} as never);

    // Case 1: Press A, while A's sessionStart is in flight press B -> B is refused, A STILL opens in front (not told)!
    press(list.loose(""),"t:a");
    await vi.waitFor(() => expect(holdingStart).toBe(true),5000);
    press(list.loose(""),"t:b");
    expect(said).toEqual(["‘하나’ 대화를 여는 중입니다. 열린 뒤에 ‘둘’ 대화를 다시 누르세요."]);
    releaseStart();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p",session:"s1"}]),5000);

    // Case 2: Press A, navigate elsewhere (visits++), then press A again while still starting -> renews wish so A opens in front!
    selected.length = 0;
    press(list.loose(""),"t:a");
    await vi.waitFor(() => expect(holdingStart).toBe(true),5000);
    visits++; // user looked at another page
    press(list.loose(""),"t:a"); // re-click A renews its wish
    // Also calling openTalk(app, folder, b) directly without `given` (as archive.ts does) must not clobber A's wish!
    const {openTalk} = await import("../../web/sessions/talks.js");
    await openTalk(app,{path:"/scratch",loose:true,talks:[a,b]},b as never);
    releaseStart();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p",session:"s1"}]),5000);
});
