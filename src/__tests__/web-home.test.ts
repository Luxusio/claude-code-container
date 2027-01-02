import { expect, it, vi } from "vitest";
import { setPage, type Page } from "../../web/app/page.js";
import { homes as shared } from "../../web/home/homes.js";
import type { TaskRow } from "../../web/tasks/words.js";
import type { RuleSummary } from "../../web/automation/model.js";
import { activeRules, startable, startText } from "../../web/home/plan.js";
import { elsewhere, hiddenTiles, mainList, movedTo, ordered, settingsOf, tilesOf, withoutTile, withTiles, type Tile } from "../../web/home/order.js";
import { fitting, partKinds, standard, widgetKind } from "../../web/home/kinds.js";
import { needsOf } from "../../web/home/switch.js";
import { jobs, jobsThere, mountWork, shownSessions, type RunningSession } from "../../web/home/work.js";
import type { App } from "../../web/app/contract.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

const session = (id: string, more: Partial<RunningSession> = {}): RunningSession =>
    ({id,project:"p",source:"ccc",title:id,state:"running",refs:{runtime:"claude"},createdAt:1,...more});

it("shows the sessions of the user, and only counts what agents started below them", () => {
    const found = shownSessions([session("old"),session("new",{createdAt:3}),session("asks",{activity:{state:"waiting",since:1}}),
        session("child",{parent:"old",origin:"agent"}),session("grandchild",{parent:"child",origin:"agent"}),
        session("fork",{parent:undefined,forkOf:"old",origin:"user",createdAt:2})]);
    expect(found.map(f => [f.session.id,f.below.running])).toEqual([["asks",0],["new",0],["fork",0],["old",2]]);
});

it("leaves out what ended, what the user closed or archived, and an extra shell of a session", () => {
    expect(shownSessions([session("main"),session("closed",{closed:5}),session("done",{completed:true}),session("ended",{state:"exited"}),
        session("shell",{parent:"main",origin:"user",refs:{runtime:"shell"}}),session("unsure",{state:"unknown"})]).map(f => f.session.id)).toEqual(["main","unsure"]);
});

it("leads to work that goes on below a session that has ended, and names first whose work waits for the user", () => {
    expect(shownSessions([session("newer",{createdAt:9}),session("gone",{state:"exited"}),
        session("work",{parent:"gone",origin:"agent",activity:{state:"waiting",since:1}}),
        session("quiet",{state:"exited"})]).map(f => [f.session.id,f.below.running])).toEqual([["gone",1],["newer",0]]);
    // The one that started it is gone from the list.
    expect(shownSessions([session("work",{parent:"removed",origin:"agent"})]).map(f => f.session.id)).toEqual(["work"]);
});

it("lists every rule that is on, the next one first, and offers a start only where no event is needed", () => {
    const rule = (id: string, enabled: boolean, trigger: string, next?: number): RuleSummary =>
        ({id,name:id,enabled,trigger,changed:false,open:0,failed:0,...(next === undefined ? {} : {next})});
    const rules = activeRules([rule("webhook",true,"webhook"),rule("late",true,"schedule",20),rule("off",false,"manual"),rule("hand",true,"manual"),rule("soon",true,"schedule",10)]);
    expect(rules.map(r => [r.id,startable(r)])).toEqual([["soon",true],["late",true],["hand",true],["webhook",false]]);
    expect(activeRules([{...rule("issue",true,"manual"),needsIssue:true}])).toEqual([]);
    expect(rules.slice(2).map(startText)).toEqual(["직접 시작","이벤트로 시작"]);
});

it("shows one piece of work once: a session with what it and those below it report, and with the automation that opened it", () => {
    const task = (id: string, session: string | undefined, state: string, done: number, all: number, more = {}) => ({id,title:"작업 " + id,project:"p",changed:1,shown:{state},
        steps:Array.from({length:all},(_,i) => ({id:"s" + i,title:"단계 " + (i + 1),done:i < done})),...(session ? {session} : {}),...more}) as unknown as TaskRow;
    const run = (id: string, status: string, sessions: string[] = []) => ({id,name:"자동화 " + id,status,createdAt:0,sessions:sessions.map(session => ({project:"p",session}))});
    const sessions = [session("pay",{projectName:"shop"}),session("child",{parent:"pay",origin:"agent"}),session("done",{createdAt:9}),session("plain",{createdAt:5})];
    const found = jobs(sessions,[task("a","pay","doing",1,3),task("b","child","attention",0,1,{reason:"결정 필요"}),task("c","done","done",2,2),task("later",undefined,"todo",0,2),task("lost","gone","attention",0,0)],
        [run("r1","running",["pay"]),run("r2","time"),run("r3","failed",["plain"])]);
    expect(found.map(j => [j.id,j.tone])).toEqual([["plain","bad"],["pay","wait"],["lost","wait"],["r2","off"]]);
    expect(found[1]).toMatchObject({title:"pay",detail:"결정 필요",steps:{done:1,all:4},session:{session:"pay"}});
    expect(found[0]).toMatchObject({run:"r3",detail:"자동화: 실패"});
    // One task names the work better than the session. What comes next stands beside the count.
    expect(jobs([session("one")],[task("a","one","doing",1,3)],[])[0]).toMatchObject({title:"작업 a",detail:"단계 2 · 1/3 단계",tone:"good"});
    // The session has reported all of its work, but its automation still waits for the user.
    expect(jobs([session("one")],[task("a","one","done",1,1)],[run("r4","failed",["one"])]).map(j => j.id)).toEqual(["r4"]);
});

it("counts for a home whatever waits there: each notice, and a session that asks in its own conversation", () => {
    const work = jobs([session("asks",{activity:{state:"waiting",since:1}}),session("told",{activity:{state:"waiting",since:1}}),session("busy",{activity:{state:"working",since:1}}),
        session("above"),session("below",{parent:"above",origin:"agent",activity:{state:"waiting",since:1}})],[],[]);
    expect(needsOf([{id:"n1",session:"told"},{id:"n2",session:"told"},{id:"n3"}],work).sort()).toEqual(["above","asks","n1","n2","n3"]);
    expect(needsOf([],[])).toEqual([]);
});

it("keeps the parts of the page in the order of the user, and shows one that is new", () => {
    const wanted = settingsOf({home:{order:["plan","gone","work","plan",3],hidden:["notices"]}} as never);
    expect(wanted).toEqual({order:["plan","gone","work","plan"],hidden:["notices"],main:"assistant"});
    expect(ordered(["work","notices","plan","new"],wanted)).toEqual(["plan","work","notices","new"]);
    expect(settingsOf(undefined)).toEqual({order:[],hidden:[],main:"assistant"});
    expect([movedTo(["a","b","c"],"a",1),movedTo(["a","b","c"],"c",-4),movedTo(["a","b","c"],"a",9)]).toEqual([["b","a","c"],["c","a","b"],["b","c","a"]]);
});

it("shows a project in the homes that name it, and in all of them if none does", () => {
    const home = (projects?: string[]) => ({widgets:[],home:{projects}}) as never, work = home(["shop"]), own = home(["blog","ledger"]), all = home();
    expect(elsewhere(work,[work,own,all])).toEqual(["blog","ledger"]);
    expect(elsewhere(own,[work,own,all])).toEqual(["shop"]);
    expect(elsewhere(all,[work,own,all])).toEqual([]);
    expect(elsewhere(undefined,[work])).toEqual([]);
});

it("finds the list in the middle, also if the one that was meant is gone", () => {
    const list = (id: string, y: number) => ({id,type:"ccc.issues",rect:[0,y,12,5]}), doc = (main: string, ...widgets: object[]) => ({widgets,home:{main}}) as never;
    expect(mainList(doc("issues",list("late",9),list("first",0)))).toMatchObject({id:"first"});
    expect(mainList(doc("widget:late",list("late",9),list("first",0)))).toMatchObject({id:"late"});
    expect(mainList(doc("widget:gone",list("late",9)))).toMatchObject({id:"late"});
    expect([mainList(doc("issues")),mainList(doc("assistant",list("a",0)))]).toEqual([null,undefined]);
});

const size = (type: string) => widgetKind(type).size, at = (tiles: Tile[]) => tiles.map(t => t.id + ":" + t.size);
const widget = (id: string, type: string, y: number) => ({id,type,rect:[0,y,6,3] as [number, number, number, number]});
it("puts a home from before the tiles on the board without losing anything", () => {
    const doc = {schemaVersion:1,id:"h",columns:12,widgets:[widget("usage","ccc.usage",9),widget("mine","ccc.issues",4),widget("git","ccc.changedRepositories",0)],
        home:{main:"widget:mine",order:["plan","board","work","notices"],hidden:["todo"]}} as never;
    expect(at(tilesOf(doc,standard,size))).toEqual(["widget:mine:large","plan:medium","widget:git:medium","widget:usage:small","work:medium","notices:medium","reviews:small","issues:small"]);
    expect(at(tilesOf(undefined,standard,size))).toEqual(standard.map(t => t.id + ":" + partKinds[t.id].size));
    // All widgets were hidden at once, but the list in the middle was not.
    expect(hiddenTiles({...doc as object,home:{main:"issues",hidden:["board","plan"]}} as never)).toEqual(["widget:usage","widget:git","plan"]);
});

it("keeps the order and the sizes of the user, and what is put away can come back", () => {
    const doc = {schemaVersion:1,id:"h",columns:12,widgets:[widget("a","ccc.usage",0),widget("b","ccc.issues",3)],home:{main:"widget:b",projects:["p"],hidden:["board"]}} as never;
    const kept = withTiles(doc,[{id:"todo",size:"large"},{id:"widget:b",size:"small"}]), all = tilesOf(kept,standard,size);
    expect(at(all).slice(0,2)).toEqual(["todo:large","widget:b:small"]);
    expect(kept.home).toMatchObject({projects:["p"],hidden:["widget:a"]});
    const less = withoutTile(kept,all,"todo"), none = withoutTile(less,tilesOf(less,standard,size),"widget:b");
    expect([hiddenTiles(less),none.widgets.map(w => w.id)]).toEqual([["widget:a","todo"],["a"]]);
    expect(at(tilesOf(none,standard,size))).not.toContain("todo:large");
    expect([fitting("small",widgetKind("ccc.sessionGraph")),fitting("large",widgetKind("ccc.usage")),widgetKind("constructor").icon]).toEqual(["large","large","plugin"]);
});

it("removes only the home that was chosen, also if another window removed it and another home is shown by now", async () => {
    const home = (id: string, revision: number) => ({id,revision,builtin:false,doc:{schemaVersion:1,id,title:id,columns:12,widgets:[]}});
    let items = [home("x",3),home("y",7)];
    setPage({app:{request:async () => ({items,selected:"x"}),onEvents() { /* read by hand */ }},store:{home:() => ({id:"x",elsewhere:[]}),setHome() { /* not looked at */ }}} as unknown as Page);
    const homes = shared(), send = vi.fn(async () => undefined);
    await homes.load();
    const chosen = homes.current()!;
    items = [home("y",7)];
    await homes.load();
    expect(homes.current()?.id).toBe("y");
    await homes.remove(send as never,chosen);
    expect(send.mock.calls).toEqual([["dashboardRemove",{kind:"dashboard",id:"x",base:3}]]);
});
it("shows what other computers do beside the work here, as far as they can be reached",() => {
    const there = (state: "connected" | "away") => jobsThere([{id:"c",name:"개발 PC",address:"",state,projects:[{id:"p",name:"shop",mark:"waiting"},{id:"q",name:"idle"}],recent:[{project:"l",id:"s",title:"질문",mark:"working"}]}]);
    expect(there("connected")).toMatchObject([{title:"shop",tone:"wait",asks:true,there:{computer:"c",at:"p/p"}},{title:"질문",tone:"good",there:{computer:"c",at:"p/l/s"}}]);
    expect(there("connected")[0].state).toContain("개발 PC · ");
    // What was so before it went away says nothing about now.
    expect(there("away")).toEqual([]);
});

it("leads to the list of tasks only when there are some, because sessions alone are not in it", async () => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    setPage({app:{onEvents() { /* not looked at */ }},store:{home:() => undefined},connection:{onChange:() => () => undefined},computers:{all:() => [],on:() => () => undefined}} as unknown as Page);
    const shows = async (tasks: object[]) => {
        const answers: Record<string,object> = {dashboardQuery:{rows:[session("one")]},automationRuns:{runs:[]},taskList:{tasks},projectList:{projects:[]}};
        const root = new StandInElement("section"), panel = mountWork(root as unknown as HTMLElement,{request:async (action: string) => answers[action],onEvents:() => () => undefined} as unknown as App,() => new Set());
        const all = root.all.find(e => e.tag === "button" && e.textContent === "작업 모두 보기")!;
        expect(all.hidden).toBe(true);
        panel.setVisible(true);
        await vi.waitFor(() => { expect(root.querySelector(".home-count")!.textContent).toBe("1"); });
        panel.dispose();
        return !all.hidden;
    };
    expect([await shows([]),await shows([{id:"t",title:"끝난 일",project:"p",changed:1,shown:{state:"done"},steps:[]}])]).toEqual([false,true]);
    vi.unstubAllGlobals();
});
