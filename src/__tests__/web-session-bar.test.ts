import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App, type Change, type Send } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Project, Session } from "../../web/app/store.js";
import { placeOf } from "../../web/app/where.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],show() {},typing:() => false,asks:() => false,setVisible() {},dispose() {}})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
import { sessionMenu } from "../../web/sessions/menu.js";
import { continueTalk } from "../../web/sessions/past.js";
import { whyNotHere } from "../../web/sessions/talk-archive.js";
import { mount } from "../../web/sessions/view.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); });

let redraw: () => void;
function shown(more: Partial<Session>, talk: unknown = new Promise(() => undefined)) {
    const session = {id:"s",project:"p",source:"ccc",title:"s",label:"s",state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"},...more} as Session;
    const store = {project:() => undefined,session:() => session,sessions:() => [session],rows:() => ({active:[{session}],archived:[]}),visits:() => 0,view:() => ({project:"p",session:"s"}),on:(run: () => void) => { redraw = run; return () => undefined; },loadSessions:async () => undefined};
    // Offline, so the line about tasks is not loaded.
    setPage({store,terminal:{},connection:{reachable:() => new Promise(() => undefined),onChange:() => () => undefined}} as never);
    const failed = vi.fn();
    const request = async (action?: string) => { if (action === "talkRead") { const now = talk; talk = new Promise(() => undefined); return now; } throw Object.assign(new Error("no"),{code:"invalid"}); };
    const change = async ({run}: Change<unknown>) => ({value:await run(request as Send),told:false});
    const app = {failed,confirm:async () => true,request,change,onEvents:() => () => undefined};
    const root = new StandInElement("div");
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    const items = sessionMenu(app as unknown as App,session), bar = inPage(root).all.find(e => e.className === "bar")!;
    return {root,session,failed,items,bar,actions:items.map(i => i.data!.action + " " + i.label)};
}

it("offers for a session from outside only to remove it, and only once it does not run", () => {
    const outside = (state: Session["state"]) => shown({source:"external",state});
    expect(outside("running").actions).toEqual([]);
    expect(outside("exited").actions).toEqual(["stop 제거"]);
    // Nothing here can end it, so the button does not say so.
    expect(outside("unknown").actions).toEqual(["stop 제거"]);
    expect(outside("unknown").root.textContent).toContain("CCC는 이 세션이 끝났는지 모릅니다");
    expect(outside("exited").root.textContent).toContain("출력은 더 이상 보관하지 않습니다");
});

it("shows what CCC itself asks above the terminal, and leaves the questions of its tool to that", async () => {
    const own = {id:"a",at:1,tool:"folder_request",about:{folder:"/x/data",description:"읽으려고"},own:true}, there = {id:"b",at:2,tool:"Bash",about:{command:"rm x"}};
    const {root} = shown({},Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[],asks:[own,there]})), above = root.querySelector(".talk-above")!;
    expect(above.hidden).toBe(true);
    await vi.waitFor(() => { expect(above.hidden).toBe(false); });
    expect(above.textContent).toContain("data 폴더를 열어 줄까요?");
    expect(above.textContent).not.toContain("rm x");
});

it("ends a session of its own that may still run, and says how long its output is kept", () => {
    expect(shown({state:"unknown"}).actions).toContain("stop 종료");
    expect(shown({state:"exited"}).actions).toContain("stop 제거");
    const archive = shown({}).items.find(i => i.data!.action === "archive")!;
    expect(archive.title).toMatch(/보관해도 출력은 저장하지 않습니다.*30분/);
});

it("shows a failed removal as a failure with its code", async () => {
    const {items,failed} = shown({state:"exited"});
    void items.find(i => i.data!.action === "stop")!.run();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:"invalid"}),{about:"‘s’ 세션 제거:"}));
});

it("leaves the room above a running session to its terminal, and says how a session ended",() => {
    expect(shown({}).bar.hidden).toBe(true);
    expect(shown({state:"unknown"}).bar.hidden).toBe(false);
    const {bar} = shown({state:"exited",resumable:true});
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toMatch(/종료됨.*같은 설정으로 새 세션/);
});

it("shows the conversation of a session that has ended, also on a page that never saw it run", async () => {
    const said = {state:"1",entries:[{id:"a",at:1,kind:"user",text:"메뉴판 만들기"}],listens:false,busy:false,said:[],entered:[]};
    const talkOf = (root: StandInElement) => inPage(root).all.find(e => e.className === "session-talk")!;
    const {root} = shown({state:"exited",resumable:true},Promise.resolve(said));
    await vi.waitFor(() => expect(talkOf(root).hidden).toBe(false));
    // Nothing was said in it. Its terminal may tell why.
    const empty = shown({state:"exited"},Promise.resolve({...said,entries:[]}));
    await new Promise(done => setTimeout(done,50));
    expect(talkOf(empty.root).hidden).toBe(true);
    // The program gave up by itself. Its last lines say why, and not the words from before.
    const failed = shown({state:"exited",exitCode:1,resumable:true},Promise.resolve(said));
    await new Promise(done => setTimeout(done,50));
    expect(talkOf(failed.root).hidden).toBe(true);
    // It was to go on with a conversation, and ended before it could.
    const again = shown({state:"running"},Promise.resolve(said));
    await new Promise(done => setTimeout(done,50));
    Object.assign(again.session,{state:"exited",exitCode:0});
    redraw();
    expect(talkOf(again.root).hidden).toBe(true);
});

it("follows a session that was replaced while its page opened, without a word about the old one", async () => {
    let read = 0;
    const session = {id:"fresh",project:"p",source:"ccc",title:"s",state:"running",mode:"pty",refs:{runtime:"claude"}} as Session, failed = vi.fn();
    const refusal = new RequestError("not-found","",undefined,{kind:"state",action:"talkRead",original:""});
    const open = (listed: () => Session | undefined, loadSessions = vi.fn(async () => { read++; })) => {
        setPage({store:{project:() => undefined,session:listed,sessions:() => [],visits:() => 0,view:() => ({project:"p",session:"fresh"}),on:() => () => undefined,listed:() => "read",loadSessions},terminal:{},connection:{reachable:() => new Promise(() => undefined),onChange:() => () => undefined}} as never);
        const panel = mount(new StandInElement("div") as unknown as HTMLElement,{failed,request:async () => { throw refusal; },onEvents:() => () => undefined} as unknown as App,{project:"p",session:"fresh"});
        panel.setVisible(true);
        return loadSessions;
    };
    const load = open(() => read ? undefined : session);
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("p"));
    await new Promise(done => setTimeout(done,20));
    expect(failed).not.toHaveBeenCalled();
    // One that the list still has is a failure.
    open(() => session);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(refusal,{about:"대화를 읽지 못했습니다."}));
});

it("names beside a session only a place that is not the usual one",() => {
    const project = {id:"p",name:"shop",archived:false,checkouts:[{id:"a",path:"/x/shop",state:"ready"},{id:"b",path:"/x/more",state:"ready"}]} as Project;
    const at = (refs: object, p = project) => placeOf({source:"ccc",refs:{runtime:"claude",cwdRef:"a",...refs}} as Session,p).text;
    expect(at({environment:"local",profile:"default"})).toBe("shop");
    expect(at({environment:"docker",profile:"work"})).toBe("shop · Docker · work");
    expect(at({cwdRef:"b"})).toBe("shop · more");
    expect(at({checkouts:["a","b"]})).toBe("shop · shop 외 1개 폴더");
    // The folder that CCC made for a session without a project has no name of the user.
    expect(at({environment:"docker"},{...project,loose:true})).toBe("Docker");
});

it("selects only running neighbors on close, avoids unrelated sessions on ended remove, and follows sidebar order for loose sessions (R2 L5, L6, L9)", async () => {
    vi.stubGlobal("addEventListener",() => undefined);
    const selected: object[] = [], shownViews: object[] = [];
    const makeSession = (id: string, project: string, state: Session["state"] = "running", more: Partial<Session> = {}) =>
        ({id,project,source:"ccc",title:id,label:id,state,mode:"pty",origin:"user",refs:{runtime:"claude"},...more}) as Session;
    let projectsList: Project[] = [{id:"p",name:"shop",archived:false,checkouts:[]}];
    let sessionsByProject = new Map<string,Session[]>();
    let activeRowsByProject = new Map<string,{session: Session; work: {running: number; waiting: number}}[]>();
    let currentView: Record<string,string> = {project:"p",session:"run"};
    const store = {
        projects:() => projectsList,
        project:(id: string) => projectsList.find(p => p.id === id),
        sessions:(id: string) => sessionsByProject.get(id) ?? [],
        session:(p: string, id: string) => (sessionsByProject.get(p) ?? []).find(s => s.id === id),
        rows:(id: string) => ({active:activeRowsByProject.get(id) ?? [],archived:[]}),
        visits:() => 0,
        view:() => currentView,
        show:(v: object) => shownViews.push(v),
        on:() => () => undefined,
        loadSessions:async () => undefined,
    };
    setPage({store,terminal:{},connection:{reachable:async () => true,onChange:() => () => undefined}} as never);
    const app = {failed:vi.fn(),confirm:async () => true,select:(s: object) => selected.push(s),request:async () => ({}),
        change:async ({run}: Change<unknown>) => ({value:await run((async () => ({})) as Send),told:false}),onEvents:() => () => undefined} as unknown as App;

    // L5: Closing running session beside a killed (exit 137) session in rows().active goes to project, NOT the dead session.
    const running = makeSession("run","p","running",{refs:{runtime:"shell"}});
    const dead = makeSession("dead","p","exited",{exitCode:137});
    sessionsByProject.set("p",[running,dead]);
    activeRowsByProject.set("p",[{session:running,work:{running:0,waiting:0}},{session:dead,work:{running:0,waiting:0}}]);
    currentView = {project:"p",session:"run"};
    sessionMenu(app,running).find(i => i.data!.action === "close")!.run();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p"}]));

    // L6: Removing an ended session NOT in rows().active goes to project, NOT an unrelated running session!
    selected.length = 0;
    const oldEnded = makeSession("old","p","exited");
    const otherRunning = makeSession("other","p","running");
    sessionsByProject.set("p",[oldEnded,otherRunning]);
    activeRowsByProject.set("p",[{session:otherRunning,work:{running:0,waiting:0}}]);
    currentView = {project:"p",session:"old"};
    sessionMenu(app,oldEnded).find(i => i.data!.action === "stop")!.run();
    await vi.waitFor(() => expect(selected).toEqual([{project:"p"}]));

    // L9: Loose sessions in sidebar order (newest first: 4, 3, 2, 1): closing 4 -> 3, closing 3 -> 2 (not oldest 1!).
    selected.length = 0;
    projectsList = ["1","2","3","4"].map(n => ({id:"lp" + n,name:"l" + n,archived:false,loose:true,checkouts:[]}));
    const looseMap = new Map(["1","2","3","4"].map(n => [n,makeSession("ls" + n,"lp" + n,"running")]));
    sessionsByProject = new Map(["1","2","3","4"].map(n => ["lp" + n,[looseMap.get(n)!]]));
    activeRowsByProject = new Map(["1","2","3","4"].map(n => ["lp" + n,[{session:looseMap.get(n)!,work:{running:0,waiting:0}}]]));
    currentView = {project:"lp4",session:"ls4"};
    sessionMenu(app,looseMap.get("4")!).find(i => i.data!.action === "close")!.run();
    await vi.waitFor(() => expect(selected).toEqual([{project:"lp3",session:"ls3"}]));
    selected.length = 0;
    activeRowsByProject.set("lp4",[]);
    currentView = {project:"lp3",session:"ls3"};
    sessionMenu(app,looseMap.get("3")!).find(i => i.data!.action === "close")!.run();
    await vi.waitFor(() => expect(selected).toEqual([{project:"lp2",session:"ls2"}]));
});

it("hides raw plugin runtime on external sessions, uses Korean josa in past.ts, and gates opencode export hint (Batch 10B)", async () => {
    const {root} = shown({source:"external",state:"running",refs:{runtime:"acme/custom-runtime"}});
    expect(root.textContent).toContain("플러그인");
    expect(root.textContent).not.toContain("acme/custom-runtime");

    expect(whyNotHere({id:"t1",at:1,runtime:"opencode",environment:"docker",profile:"default",unopenable:true})).toContain("opencode export t1");
    expect(whyNotHere({id:"t2",at:1,runtime:"claude",environment:"docker",profile:"default",unopenable:true})).not.toContain("opencode export");

    const confirm = vi.fn(async () => false);
    const ext = {id:"e1",project:"p",source:"external",state:"running",refs:{runtime:"shell",environment:"local",profile:"default",cwdRef:"c"}} as Session;
    setPage({store:{sessions:() => [ext],visits:() => 0,view:() => ({project:"p"})}} as never);
    await continueTalk({confirm,failed:vi.fn()} as unknown as App,{id:"p",name:"p",archived:false,checkouts:[]} as Project,{id:"t3",at:1,runtime:"shell",environment:"local",profile:"default",checkout:"c"});
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({text:expect.stringContaining("터미널이 실행 중입니다")}));
});

it("shows missing-project empty state instead of infinite loading when session URL names an unknown project", () => {
    const store = {
        project:() => undefined,
        session:() => undefined,
        sessions:() => [],
        visits:() => 0,
        view:() => ({project:"gone",session:"s1"}),
        listed:(p = "") => p === "" ? "read" : "loading",
        on:() => () => undefined,
        loadSessions:async () => undefined,
    };
    setPage({store,terminal:{},connection:{reachable:() => new Promise(() => undefined),onChange:() => () => undefined}} as never);
    const root = new StandInElement("div");
    const panel = mount(root as unknown as HTMLElement,{failed:vi.fn(),request:async () => ({}),onEvents:() => () => undefined} as unknown as App,{project:"gone",session:"s1"});
    panel.setVisible(true);
    expect(root.textContent).toContain("이 프로젝트를 찾을 수 없습니다.");
    expect(root.textContent).not.toContain("불러오는 중");
    panel.dispose();
});
