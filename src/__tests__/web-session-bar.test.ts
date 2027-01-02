import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App, type Change, type Send } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Project, Session } from "../../web/app/store.js";
import { placeOf } from "../../web/app/where.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],show() {},typing:() => false,asks:() => false,setVisible() {},dispose() {}})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
const told = vi.hoisted(() => [] as unknown[]);
vi.mock("../../web/ui/organisms/toast.js",() => ({toast:(content: unknown) => { told.push(content); return () => { /* gone */ }; }}));
import { archiveProject, sessionMenu } from "../../web/sessions/menu.js";
import { mount } from "../../web/sessions/view.js";
import { choose } from "../../web/talk/choice.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); });

let redraw: () => void;
function shown(more: Partial<Session>, talk: unknown = new Promise(() => undefined), answer?: object) {
    const session = {id:"s",project:"p",source:"ccc",title:"s",label:"s",state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"},...more} as Session;
    const store = {project:() => undefined,session:() => session,sessions:() => [session],visits:() => 0,visitedFrom:() => null,view:() => ({project:"p",session:"s"}),on:(run: () => void) => { redraw = run; return () => undefined; },loadSessions:async () => undefined};
    // Offline, so the line about tasks is not loaded.
    setPage({store,terminal:{},connection:{reachable:() => new Promise(() => undefined)}} as never);
    const failed = vi.fn();
    const request = async (action?: string) => { if (action === "talkRead") { const now = talk; talk = new Promise(() => undefined); return now; } if (action === "delegateResult" && answer) return answer; throw Object.assign(new Error("no"),{code:"invalid"}); };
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
        setPage({store:{project:() => undefined,session:listed,sessions:() => [],visits:() => 0,visitedFrom:() => null,view:() => ({project:"p",session:"fresh"}),on:() => () => undefined,listed:() => "read",loadSessions},terminal:{},connection:{reachable:() => new Promise(() => undefined),onChange:() => () => undefined}} as never);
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

it("shows what came of a finished task instead of the lines that its program writes for others", async () => {
    const ended = {state:"exited" as const,mode:"pipe" as const,agent:{phase:"completed",job:true,queued:0,lost:0}}, never = new Promise(() => undefined);
    const {root} = shown(ended,never,{result:"**서버**에 저장하세요."}), place = root.querySelector(".session-answer")!;
    await vi.waitFor(() => { expect(place.textContent).toBe("서버에 저장하세요."); });
    expect(place.hidden).toBe(false);
    choose("s","terminal");
    expect(place.hidden).toBe(true);
    choose("s","talk");
    expect(place.hidden).toBe(false);
    // Also when its output is no longer kept, but not while it runs, for a terminal, or if nobody knows the answer.
    const hidden = async (more: Partial<Session>, answer?: object) => { const view = shown({...ended,id:"o" + Math.random(),...more},never,answer).root; await new Promise(done => setTimeout(done,20)); return view.querySelector(".session-answer")!.hidden; };
    expect(await hidden({source:"external",mode:undefined},{result:"x"})).toBe(false);
    expect(await hidden({state:"running",agent:{...ended.agent,phase:"running"}},{result:"x"})).toBe(true);
    expect(await hidden({mode:"pty",agent:{...ended.agent,job:false}},{result:"x"})).toBe(true);
    expect([await hidden({}),await hidden({},{})]).toEqual([true,true]);
});

it("tells where a project went that was taken off the list, and brings it back from there", async () => {
    setPage({store:{load:async () => undefined}} as never);
    const send = vi.fn(async () => undefined), open = vi.fn(), change = async ({run}: Change<unknown>) => ({value:await run(send as unknown as Send),told:false});
    const app = {confirm:async () => true,change,open} as unknown as App, press = (name: string) => inPage(told.at(-1)).all.find(e => e.tag === "button" && e.textContent === name)!.press();
    await archiveProject(app,{id:"p",name:"가게",archived:false,checkouts:[]} as unknown as Project);
    expect(inPage(told.at(-1)).textContent).toContain("‘가게’ 프로젝트를 보관했습니다.");
    press("보관한 대화 보기");
    expect(open).toHaveBeenCalledWith("archive");
    press("되돌리기");
    await vi.waitFor(() => { expect(inPage(told.at(-1)).textContent).toContain("‘가게’ 프로젝트를 복원했습니다."); });
    expect(send.mock.calls).toEqual([["projectArchive",{project:"p",archived:true}],["projectArchive",{project:"p",archived:false}]]);
});
