import { expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError } from "../../web/app/contract.js";
import { setPage, type Page } from "../../web/app/page.js";
import { createRuleMaker } from "../../web/boards/making.js";
import { homes as shared } from "../../web/home/homes.js";
import type { TaskRow } from "../../web/tasks/words.js";
import type { RuleSummary } from "../../web/automation/model.js";
import { activeRules, startable, startText } from "../../web/home/plan.js";
import { elsewhere, hiddenTiles, mainList, movedTo, ordered, settingsOf, tilesOf, withoutTile, withTiles, type Tile } from "../../web/home/order.js";
import { fitting, partKinds, standard, widgetKind } from "../../web/home/kinds.js";
import { needsOf } from "../../web/home/switch.js";
import { jobs, shownSessions, type RunningSession } from "../../web/home/work.js";
import { unnoticedWaiting } from "../../web/app/tree.js";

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
    expect(needsOf([{id:"n1",session:"told"},{id:"n2",session:"told"},{id:"n3"}],work).sort()).toEqual(["asks","below","n1","n2","n3"]);
    expect(needsOf([],[])).toEqual([]);
    // Waiting child already covered by a notice is counted once, not twice.
    expect(needsOf([{id:"n-below",session:"below"}],work).sort()).toEqual(["asks","n-below","told"]);
    // Multiple waiting children under one parent are all counted.
    const multi = jobs([session("parent"),session("c1",{parent:"parent",origin:"agent",activity:{state:"waiting",since:1}}),
        session("c2",{parent:"parent",origin:"agent",activity:{state:"waiting",since:1}})],[],[]);
    expect(needsOf([],multi).sort()).toEqual(["c1","c2"]);
    // unnoticedWaiting excludes main agents, exited/archived sessions, and attention-covered sessions.
    const sessions = [
        session("main",{origin:"agent",activity:{state:"waiting",since:1}}),
        session("covered",{activity:{state:"waiting",since:1}}),
        session("readNotice",{activity:{state:"waiting",since:1}}),
        session("ended",{state:"exited",activity:{state:"waiting",since:1}}),
        session("free",{activity:{state:"waiting",since:1}}),
    ];
    expect(unnoticedWaiting([{session:"covered",attention:true},{session:"readNotice",attention:false}],sessions).map(s => s.id)).toEqual(["readNotice","free"]);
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
    const homes = shared(), send = vi.fn(async (action: string) => action === "dashboardList" ? {items,selected:"x"} : undefined);
    await homes.load();
    const chosen = homes.current()!;
    items = [home("y",7)];
    await homes.load();
    expect(homes.current()?.id).toBe("y");
    await homes.remove(send as never,chosen);
    expect(send.mock.calls).toEqual([["dashboardRemove",{kind:"dashboard",id:"x",base:3}],["dashboardList",{kind:"dashboard"}]]);
});

it("turns post-save lost dashboardList into unconfirmed while keeping pre-save offline droppable (M14 & M15)", async () => {
    vi.resetModules();
    const {setPage:setFreshPage} = await import("../../web/app/page.js");
    const {homes:freshHomes} = await import("../../web/home/homes.js");
    const home = (id: string, revision: number) => ({id,revision,builtin:false,doc:{schemaVersion:1,id,title:id,columns:12,widgets:[]}});
    const items = [home("x",3)];
    let preSaveOffline = true, postSaveOffline = false;
    const deleted: string[] = [];
    const request = async (action: string) => {
        if (action === "dashboardList") {
            if (preSaveOffline) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"dashboardList"});
            return {items,selected:"x"};
        }
        return {};
    };
    const rawSend = async (action: string, params?: Record<string,unknown>) => {
        if (action === "dashboardList") {
            if (postSaveOffline) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"dashboardList"});
            return {items,selected:"x"};
        }
        if (action === "dashboardSave") { postSaveOffline = true; return {}; }
        if (action === "automationCreate") return {id:"r1"};
        if (action === "automationRead") return {id:"r1",revision:1,problems:[],unread:[]};
        if (action === "automationActivate") return {};
        if (action === "automationDelete") { deleted.push(String(params?.rule)); return {}; }
        return {};
    };
    setFreshPage({app:{request,onEvents() { /* read by hand */ }},store:{home:() => ({id:"x",elsewhere:[]}),setHome() { /* not looked at */ }}} as unknown as Page);
    const change = createChange({send:rawSend as never,isRead:a => a === "dashboardList" || a === "automationRead",allow:async () => false,failed:vi.fn(),say:vi.fn(),tell:vi.fn(),projectName:() => undefined});
    const homes = freshHomes();
    // 1) Pre-dashboardSave load fails offline: automation is still marked unused so cancel drops it.
    const maker1 = createRuleMaker();
    await expect(change({about:"이슈 목록",done:() => undefined,async run(send) {
        const id = await maker1.make(send,{name:"n1"} as never);
        await maker1.use(id,() => homes.save(send,doc => ({...doc,widgets:[...doc.widgets,{id:"w1",type:"ccc.issues",rect:[0,0,6,4]}]}),"x"));
    }})).rejects.toMatchObject({code:"unconfirmed",kind:"unsure"});
    expect(maker1.left()).toBe(true);
    await maker1.drop(rawSend as never);
    expect(deleted).toEqual(["r1"]);

    // 2) Post-dashboardSave load fails offline: becomes unconfirmed immediately so automation is kept.
    deleted.length = 0;
    preSaveOffline = false;
    const maker2 = createRuleMaker();
    await expect(change({about:"이슈 목록",done:() => undefined,async run(send) {
        const id = await maker2.make(send,{name:"n2"} as never);
        await maker2.use(id,() => homes.save(send,doc => ({...doc,widgets:[...doc.widgets,{id:"w1",type:"ccc.issues",rect:[0,0,6,4]}]}),"x"));
    }})).rejects.toMatchObject({code:"unconfirmed",kind:"unsure"});
    expect(maker2.left()).toBe(false);
    await maker2.drop(rawSend as never);
    expect(deleted).toEqual([]);

    // 3) R4 M5: Pressing "만들기" a second time while server is away (automationRead fails offline) must NEVER re-mark the kept automation as unused!
    let readFails = true;
    const offlineSend = async (action: string, params?: Record<string,unknown>) => {
        if (action === "automationRead" && readFails) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"automationRead"});
        return rawSend(action,params);
    };
    await expect(maker2.make(offlineSend as never,{name:"n2"} as never)).rejects.toMatchObject({code:"offline"});
    expect(maker2.left()).toBe(false);
    readFails = false;
    await maker2.drop(rawSend as never);
    expect(deleted).toEqual([]);
});

it("homes.kept immediately applies the saved home and prevents stale in-flight dashboardList from reverting it (R3 M1)", async () => {
    vi.resetModules();
    const {setPage:setFreshPage} = await import("../../web/app/page.js");
    const {homes:freshHomes} = await import("../../web/home/homes.js");
    const oldDoc = {schemaVersion:1 as const,id:"h1",title:"예전",columns:12,widgets:[]};
    const newDoc = {schemaVersion:1 as const,id:"h1",title:"바뀜",columns:12,widgets:[]};
    let releaseOld!: (v: unknown) => void;
    const req = vi.fn(() => new Promise(resolve => { releaseOld = resolve; }));
    setFreshPage({app:{request:req,onEvents() {}},store:{home:() => ({id:"h1",elsewhere:[]}),setHome() {}}} as unknown as Page);
    const homes = freshHomes();
    const staleLoad = homes.load();
    homes.kept(newDoc,2);
    expect(homes.current()).toMatchObject({id:"h1",revision:2,builtin:false,doc:newDoc});
    releaseOld({items:[{id:"h1",revision:1,builtin:false,doc:oldDoc}],selected:"h1"});
    await staleLoad;
    expect(homes.current()).toMatchObject({id:"h1",revision:2,builtin:false,doc:newDoc});
});

it("askWidget returns only changed settings keys so concurrent edits to untouched settings are preserved (R6 M2)", async () => {
    const {inPage,standInPage} = await import("./helpers/page-elements.js");
    standInPage();
    vi.resetModules();
    let formSubmit!: (body: HTMLElement[]) => Promise<boolean>;
    vi.doMock("../../web/ui/index.js",async importOriginal => {
        const orig = await importOriginal<typeof import("../../web/ui/index.js")>();
        return {...orig,form:async ({body}: {body: HTMLElement[]}) => formSubmit(body)};
    });
    try {
        const {applyWidgetChange,askWidget} = await import("../../web/dashboard/widget-form.js");
        const catalog = {
            projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
            automations:[],
            widgets:[{
                id:"acme/v",title:"플러그인",minimum:[3,2] as [number,number],source:{view:"v"} as const,plugin:"acme",available:true,
                settings:[
                    {key:"first",title:"첫째",type:"text" as const},
                    {key:"second",title:"둘째",type:"text" as const},
                    {key:"withDef",title:"기본값",type:"text" as const,default:"기본"},
                    {key:"flag",title:"켜기",type:"boolean" as const},
                ],
            }],
        };
        const entry = {id:"w1",type:"acme/v",rect:[0,0,6,3] as [number,number,number,number],settings:{first:"old1",second:"old2"}};
        type MockInput = HTMLElement & {value: string; checked: boolean; oninput?: (ev: Event) => void};
        const inputsIn = (body: HTMLElement[]) => body.flatMap(n => n ? inPage(n).all.filter(e => e.tag === "input") : []) as unknown as MockInput[];
        const typeIn = (el: MockInput, val: string) => {
            el.value = val;
            el.oninput?.({target:el} as unknown as Event);
        };

        // 1) Change only `first`: result.settings must contain ONLY `{first: "mine"}`, NOT `second`!
        formSubmit = async body => {
            typeIn(inputsIn(body).find(i => i.value === "old1")!,"mine");
            return true;
        };
        const changed1 = await askWidget(entry,catalog,"one",{inHome:true});
        expect(changed1).toEqual({settings:{first:"mine"}});
        // Applying onto latest doc with concurrent `second: "theirs"` + extra `custom: 1` preserves both and is pure across retries:
        const latestDoc = {schemaVersion:1 as const,id:"one",title:"홈",columns:12,widgets:[{...entry,settings:{first:"old1",second:"theirs",custom:1}}]};
        const merged1 = applyWidgetChange(latestDoc,"w1",changed1!);
        expect(merged1.widgets[0].settings).toEqual({first:"mine",second:"theirs",custom:1});
        expect(latestDoc.widgets[0].settings).toEqual({first:"old1",second:"theirs",custom:1});
        expect(applyWidgetChange(latestDoc,"w1",changed1!).widgets[0].settings).toEqual({first:"mine",second:"theirs",custom:1});

        // 2) Clear `first` (no default) and clear `withDef` (has default): `first` becomes `undefined` (delete), `withDef` becomes `""` (override default)!
        formSubmit = async body => {
            const ins = inputsIn(body);
            typeIn(ins.find(i => i.value === "old1")!,"");
            typeIn(ins.find(i => i.value === "기본")!,"");
            return true;
        };
        const changed2 = await askWidget(entry,catalog,"one",{inHome:true});
        expect(changed2).toEqual({settings:{first:undefined,withDef:""}});
        expect(Object.prototype.hasOwnProperty.call(changed2?.settings,"second")).toBe(false);
        const merged2 = applyWidgetChange(latestDoc,"w1",changed2!);
        expect(merged2.widgets[0].settings).toEqual({second:"theirs",custom:1,withDef:""});
        expect(Object.prototype.hasOwnProperty.call(merged2.widgets[0].settings,"first")).toBe(false);

        // 3) Edit `first` then revert back to initial `"old1"`: returns undefined (no change)!
        formSubmit = async body => {
            const firstInput = inputsIn(body).find(i => i.value === "old1")!;
            typeIn(firstInput,"temp");
            typeIn(firstInput,"old1");
            return true;
        };
        expect(await askWidget(entry,catalog,"one",{inHome:true})).toBeUndefined();
    } finally {
        vi.doUnmock("../../web/ui/index.js");
        vi.unstubAllGlobals();
    }
});

it("homes.save applies kept immediately before post-save dashboardList and still selects first own home (R6 L7)", async () => {
    vi.resetModules();
    const {setPage:setFreshPage} = await import("../../web/app/page.js");
    const {homes:freshHomes} = await import("../../web/home/homes.js");
    const builtin = {id:"standard",revision:0,builtin:true,doc:{schemaVersion:1 as const,id:"standard",title:"기본",columns:12,widgets:[]}};
    let listFail = false;
    const calls: string[] = [];
    const req = async (action: string) => {
        calls.push("req:" + action);
        if (action === "dashboardList") return {items:[builtin],selected:"standard"};
        return {};
    };
    const send = async (action: string) => {
        calls.push("send:" + action);
        if (action === "dashboardSave") { listFail = true; return {revision:1}; }
        if (action === "dashboardSelect") return {};
        if (action === "dashboardList") {
            if (listFail) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"dashboardList"});
            return {items:[builtin],selected:"standard"};
        }
        return {};
    };
    setFreshPage({app:{request:req,onEvents() {}},store:{home:() => ({elsewhere:[]}),setHome() {}}} as unknown as Page);
    const homes = freshHomes();
    await expect(homes.save(send as never,doc => ({...doc,widgets:[{id:"w1",type:"ccc.usage",rect:[0,0,3,3]}]}))).rejects.toMatchObject({code:"offline"});
    expect(calls).toContain("send:dashboardSelect");
    expect(homes.current()?.builtin).toBe(false);
    expect(homes.current()?.revision).toBe(1);
    expect(homes.current()?.doc.widgets.map(w => w.id)).toEqual(["w1"]);
});
