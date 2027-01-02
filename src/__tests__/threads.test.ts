import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Seen } from "../board/domain/index.js";
import { localTime } from "../thread/adapters/local-time.js";
import { threadStore } from "../thread/adapters/store.js";
import { createThreads, type ListedSession, type PastTalk } from "../thread/application/index.js";
import { automaticTurns, limits, pageOf, quietMs, type Reach } from "../thread/domain/index.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { TalkEntry } from "../talk/domain/entry.js";
import { AgentError } from "../agent/domain/session.js";
import { howToReport } from "../board/domain/index.js";
import { createThreadFeature } from "../thread/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real rules and the real file. Stand-ins: the sessions, their tasks, their messages and the files of the tools. */
const project = "p1", day = 86400000;
let home: string, now: number, sessions: ListedSession[], past: PastTalk[], talks: Map<string,string>, work: Map<string,Partial<Seen>>, byUser: Map<string,number>, showed: Map<string,string[]>, asked: string[], later: {ms: number; run: () => void}[];
const told = vi.fn(), instructed = vi.fn(), begun = vi.fn(), resumed = vi.fn(), report = vi.fn(), read = vi.fn();
beforeEach(() => {
    home = temporaryHome(); vi.stubEnv("HOME",home);
    now = 100 * day; sessions = []; past = []; talks = new Map(); work = new Map(); byUser = new Map(); showed = new Map(); asked = []; later = [];
    for (const mock of [told,instructed,begun,resumed,report,read]) mock.mockReset();
    read.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); expect(report).not.toHaveBeenCalled(); });

const session = (id: string, more: Partial<ListedSession> = {}) => {
    const made: ListedSession = {id,title:id + " · Claude",label:"Claude",source:"ccc",state:"running",createdAt:now - day,refs:{runtime:"claude",environment:"local",profile:"default"},...more};
    sessions.push(made);
    return made;
};
const talk = (id: string, more: Partial<PastTalk> = {}): PastTalk => ({id,at:now - day,title:id,runtime:"claude",environment:"local",profile:"default",checkout:"c1",...more});
const said = (kind: "user" | "answer", text: string, at = 1) => ({kind,text,at,id:text}) as TalkEntry;
const ports = (): Parameters<typeof createThreads>[0] => ({store:threadStore,now:() => now,time:String,id:randomUUID,report,changed() {},later:(ms,run) => { later.push({ms,run}); },
    list:async () => sessions,past:async () => ({talks:past,incomplete:false}),conversations:ids => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : [])),
    kept:{read},asks:(_,id) => [...cards.values()].filter(c => c.session === id).map(c => c.ask),question(_,id,ask,decided) { if (!canAsk) return false; cards.set(ask.id,{session:id,ask,decided}); return true; },work:async (_,all) => all.map(s => ({session:s.id,project:s.project ?? project,asks:false,tasks:[],begun:true,...work.get(s.id)}) as Seen),
    registry:of => ({prompted:id => byUser.get(id),wrote:id => byUser.get(id),askedByUser:id => byUser.has(id),awaits:id => awaiting.has(id),mayLeaveTo:() => leaves,letLeaveTo:(...given) => { left(...given); leaves = true; },reached:id => reach.get(id) ?? "received",instruct:(...given) => { asked.push(of); instructed(...given); },tell:told,notifications:() => []}),
    begin:async request => { begun(request); const id = "new" + begun.mock.calls.length; session(id,{createdAt:now}); return id; },
    hand:async (_,_from,text) => text,shown:(_,id) => showed.get(id) ?? [],
    rest:async (_,id) => { rested.push(id); if (heldByWindow.has(id)) return false; sessions.find(s => s.id === id)!.state = "exited"; return true; },
    resume:async (_,from,request) => { resumed(from,request); session("again",{createdAt:now}); talks.set("again",from.talk?.id ?? talks.get(from.session!.id)!); return "again"; }});
type Question = Parameters<Parameters<typeof createThreads>[0]["question"]>;
const cards = new Map<string,{session: string; ask: Question[2]; decided: Question[3]}>(), left = vi.fn();
let canAsk = false;
let reach = new Map<string,Reach>(), leaves = false, rested: string[] = [], heldByWindow = new Set<string>(), awaiting = new Set<string>();
const start = () => { reach = new Map(); leaves = false; canAsk = false; cards.clear(); left.mockReset(); rested = []; heldByWindow = new Set(); return createThreads(ports()); };
type Threads = ReturnType<typeof start>;
const withMain = () => { const t = start(); session("main"); t.setMain(project,"main","claude"); return t; };
const shown = async (t: Threads) => (await t.read(project)).threads.map(({id,state}) => [id,state]);
/** Runs what waits, as after the time it waits for. */
async function pass() { const all = later.splice(0); for (const one of all) one.run(); await vi.waitFor(() => expect(true).toBe(true)); await new Promise(done => setTimeout(done,20)); }
const news = async (t: Threads) => { t.notice(project); await pass(); };
const done = (id: string, text = "고쳤습니다", task = "t1") => work.set(id,{tasks:[{id:task,title:"일",steps:[],result:text,evidence:[],shown:{state:"done"}}] as never});

it("shows every earlier conversation as a thread, without a step before and without changing anything", async () => {
    past = [talk("old"),talk("older",{at:now - quietMs - 1}),talk("hidden",{archived:true})]; session("open"); session("shell",{refs:{runtime:"shell"}});
    expect(await shown(start())).toEqual(expect.arrayContaining([["old","resting"],["older","done"],["open","resting"]]));
    expect((await start().read(project)).threads).toHaveLength(3);
    expect((await start().read(project)).main).toBeUndefined();
    expect(threadStore(project).read().notes).toEqual([]);
});

it("knows from its record since when a conversation rests whose session is just being opened", async () => {
    past = [talk("old",{at:now - 2}),talk("new",{at:now - 1,title:undefined})]; session("opens",{source:"external",createdAt:undefined}); talks.set("opens","new");
    session("silent",{source:"external",createdAt:undefined}); talks.set("silent","nothing yet");
    expect((await start().read(project)).threads.slice(0,2)).toMatchObject([{id:"new",state:"resting",runs:true,at:now - 1},{id:"old"}]);
    expect(await shown(start())).toContainEqual(["nothing yet","resting"]);
});

it("puts a conversation that was cleared right before the computer went off before the one it left", async () => {
    past = [talk("old",{at:now - 2}),talk("new",{at:now - 1,title:undefined})]; session("cut",{state:"lost"}); talks.set("cut","new"); byUser.set("cut",now - 3);
    expect(await shown(start())).toEqual([["new","resting"],["old","resting"]]);
});

it("keeps the main conversation out of the threads, also after its session was opened again", async () => {
    const t = withMain(); talks.set("main","talk"); session("other");
    expect(await shown(t)).toEqual([["other","resting"]]);
    sessions[0].state = "exited"; session("main2",{createdAt:now}); talks.set("main2","talk");
    expect(await t.read(project)).toMatchObject({main:{session:"main2",runs:true},threads:[{id:"other"}]});
    expect(t.isMain(project,"main2")).toBe(true);
});

it("does not keep a main conversation that ended before anything was said", async () => {
    const t = withMain(), title = "메인 대화 · Claude"; session("empty",{title,state:"exited"}); session("asks",{title}); session("spoken",{title,state:"exited"}); talks.set("spoken","talk");
    expect((await shown(t)).map(([id]) => id).sort()).toEqual(["asks","talk"]);
    // Another one can begin anywhere in its place.
    expect((await t.read(project)).main).not.toHaveProperty("fresh"); sessions.find(s => s.id === "main")!.state = "exited";
    expect((await t.read(project)).main).toMatchObject({session:"main",fresh:true}); talks.set("main","said"); expect((await t.read(project)).main).not.toHaveProperty("fresh");
});

it("does not show a session of a terminal beside its conversation, or one that never had any, after no server heard of them", async () => {
    const t = start(); past = [talk("talk")]; session("spoken",{state:"exited",exitCode:0}); session("refused",{state:"exited",exitCode:1}); session("open");
    session("heard",{state:"exited",exitCode:1,agent:{phase:"open"}}); session("wrote",{state:"exited"}); byUser.set("wrote",now); session("cut",{state:"lost"});
    session("agy",{state:"exited",refs:{runtime:"antigravity"}});
    expect((await shown(t)).map(([id]) => id).sort()).toEqual(["cut","heard","open","talk","wrote"]);
});
it("knows the name of a thread and that its work is done after its session has left the list", async () => {
    const t = withMain(); talks.set("main","m"); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"}); talks.set("new1","t1");
    sessions.find(s => s.id === "new1")!.title = "조회"; now += 40_000; done("new1"); expect((await t.read(project)).threads).toMatchObject([{id:"t1",title:"조회",state:"done"}]);
    // Its CLI writes a little more when it ends.
    now += 5000; Object.assign(sessions.find(s => s.id === "new1")!,{state:"exited",endedAt:now - 1000}); past = [talk("t1",{at:now})]; now += 1000; await t.read(project);
    // CCC keeps only the last sessions of a project.
    sessions = sessions.filter(s => s.id !== "new1"); work.delete("new1"); past = [talk("t1",{title:"고쳐 줘 (From the main conversation",at:now - 1000})];
    expect((await t.read(project)).threads).toMatchObject([{id:"t1",title:"조회",state:"done",runs:false}]);
    // The main conversation knows it by the session in which it began.
    await t.message(project,"main","new1","더","r2"); expect(resumed.mock.calls[0][0]).toMatchObject({talk:{name:"조회"}});
});

it("does not take what the user says there later for a part of the finished work", async () => {
    const t = withMain(); talks.set("main","m"); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"}); talks.set("new1","t1");
    now += 40_000; done("new1"); await t.read(project); Object.assign(sessions.find(s => s.id === "new1")!,{state:"exited",endedAt:now});
    now += 60_000; past = [talk("t1",{at:now})]; await t.read(project);
    sessions = sessions.filter(s => s.id !== "new1"); work.delete("new1");
    expect((await t.read(project)).threads).toMatchObject([{id:"t1",state:"resting"}]);
});

it("keeps the name of a thread when a terminal goes on with it, until the user gives another one", async () => {
    const t = withMain(); talks.set("main","m"); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"}); talks.set("new1","t1");
    sessions.find(s => s.id === "new1")!.title = "조회"; await t.read(project); expect(t.nameOf(project,"t1")).toBe("조회");
    sessions = sessions.filter(s => s.id !== "new1"); session("typed",{title:"고쳐 줘 (From",unnamed:true}); talks.set("typed","t1");
    expect((await t.read(project)).threads).toMatchObject([{id:"t1",title:"조회"}]); expect(t.nameOf(project,"t1")).toBe("조회");
    Object.assign(sessions.find(s => s.id === "typed")!,{title:"새 이름",unnamed:undefined}); await t.read(project); expect(t.nameOf(project,"t1")).toBe("새 이름");
});

it("does not give the name of a conversation that was cleared to the one before it", async () => {
    const t = withMain(); talks.set("main","m"); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"}); talks.set("new1","t1");
    const own = sessions.find(s => s.id === "new1")!; own.title = "조회"; await t.read(project);
    talks.set("new1","t2"); own.title = "다른 일"; now += 40_000; done("new1"); await t.read(project);
    const {notes} = threadStore(project).read(); expect(notes.find(n => n.key === "t1")).toMatchObject({title:"조회"}); expect(notes.find(n => n.key === "t1")?.done).toBeUndefined();
});

it("goes on with the main conversation after its session has left the list", async () => {
    const t = withMain(); talks.set("main","talk"); past = [talk("talk"),talk("other")];
    await t.read(project);
    sessions = [];
    expect(await t.read(project)).toMatchObject({main:{talk:{id:"talk",checkout:"c1"},tool:"claude",runs:false},threads:[{id:"other"}]});
    read.mockResolvedValue({entries:[said("user","안녕")],more:false});
    expect((await t.talk(project,"talk")).entries).toHaveLength(1);
    expect((await t.earlier(project))?.talk?.id).toBe("talk");
});

it("ends the idle threads of the main conversation when another one needs their place, and nothing else", async () => {
    const t = withMain(); talks.set("main","talk");
    for (const title of ["a","b","c"]) { await t.start(project,"main",{title,task:title,tool:"claude",requestId:title}); now += 1000; }
    session("mine"); talks.set("mine","mine-talk"); talks.set("new1","t1"); talks.set("new2","t2"); talks.set("new3","t3");
    now += 200_000; done("new1"); done("new2");
    sessions.find(s => s.id === "new3")!.activity = {state:"working",since:now};
    expect(await t.makeRoom(project,project)).toBe(false); // nobody has heard yet what they did
    await news(t);
    heldByWindow.add("new1");
    expect(await t.makeRoom(project,project)).toBe(true);
    expect(rested).toEqual(["new1","new2"]);
    expect(await t.makeRoom(project,project)).toBe(false);
    expect(sessions.filter(s => s.state === "running").map(s => s.id)).toEqual(["main","new1","new3","mine"]);
    told.mockClear(); await news(t);
    expect(told).not.toHaveBeenCalled(); // its end is no news
    await t.message(project,"main","t2","더","r9");
    expect(resumed).toHaveBeenCalledTimes(1);
});

it("makes room at once with a thread whose work is reported, because the news of it brings the next work", async () => {
    const t = withMain(); talks.set("main","m");
    for (const title of ["a","b"]) await t.start(project,"main",{title,task:title,tool:"claude",requestId:title});
    talks.set("new1","t1"); talks.set("new2","t2"); now += 5000;
    for (const id of ["new1","new2"]) sessions.find(s => s.id === id)!.activity = {state:"ready",since:now};
    done("new2"); await news(t); expect(told).toHaveBeenCalledOnce();
    // The other one rests as well, but nobody knows whether it goes on.
    expect(await t.makeRoom(project,project)).toBe(true); expect(rested).toEqual(["new2"]); expect(await t.makeRoom(project,project)).toBe(false);
});

it("tells the main conversation what to do when no further session can run", async () => {
    const t = withMain(); begun.mockImplementationOnce(() => { throw Object.assign(new Error("Stop an open terminal first."),{code:"limit"}); });
    await expect(t.start(project,"main",{title:"a",task:"a",tool:"claude",requestId:"a"})).rejects.toMatchObject({code:"limit",message:expect.stringContaining("Wait until CCC reports")});
});

it("tells the main conversation once what became of the work it gave away", async () => {
    const t = withMain(); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"});
    expect(await shown(t)).toEqual([["new1","working"]]);
    now += 60_000; done("new1"); await news(t); await news(t);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0]).toEqual(["main",expect.stringContaining("고쳤습니다"),expect.any(String)]);
    expect(await shown(t)).toEqual([["new1","done"]]);
});

it("does not report what the user does in a thread themself", async () => {
    const t = withMain(); session("own"); done("own"); await news(t);
    expect(told).not.toHaveBeenCalled();
});

it("reports a thread that stopped without a word, after it was quiet for a while", async () => {
    const t = withMain(); await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"});
    now += 60_000; Object.assign(sessions[1],{activity:{state:"ready",since:now}}); work.set("new1",{tasks:[{id:"t",title:"일",steps:[],evidence:[],shown:{state:"doing"}}] as never});
    read.mockResolvedValue({entries:[said("answer","여기까지 했습니다")],more:false});
    await news(t); expect(told).not.toHaveBeenCalled();
    now += 61_000; await pass(); await pass();
    expect(told.mock.calls[0]?.[1]).toContain("여기까지 했습니다");
});

it("goes on in the earlier conversation of a thread that is not open", async () => {
    past = [talk("old")]; const t = withMain();
    expect(await t.message(project,"main","old","이어서 해 줘","m1")).toEqual({thread:"old",state:"opened again and sent"});
    expect(resumed.mock.calls[0][0]).toMatchObject({talk:{id:"old"}});
    expect(instructed).toHaveBeenCalledWith("again","이어서 해 줘","m1");
});

it("still shows the question of a thread whose session ended, which keeps no other from starting", async () => {
    const t = withMain(); t.allow(project,1); await t.start(project,"main",{title:"하나",task:"일",tool:"claude",requestId:"r1"});
    work.set("new1",{tasks:[{id:"t",title:"일",steps:[],evidence:[],reason:"몇 번까지 할까요?",shown:{state:"attention",why:"blocked"}}] as never});
    now += 60_000; sessions[1].state = "exited";
    expect((await t.read(project)).threads).toMatchObject([{id:"new1",state:"waiting",text:"몇 번까지 할까요?"}]);
    await t.start(project,"main",{title:"둘",task:"일",tool:"claude",requestId:"r2"});
});

it("hands the files that a thread showed to the main conversation with its result", async () => {
    const t = withMain(); await t.start(project,"main",{title:"화면",task:"고쳐 줘",tool:"claude",requestId:"r1"});
    showed.set("new1",["/kept/a/after.png"]); now += 60_000; done("new1"); await news(t);
    expect(told.mock.calls[0][1]).toMatch(/file_show\.\n\nAttached files:\n- \/kept\/a\/after\.png$/);
});

it("reaches a thread of another working tree in the project that holds its session", async () => {
    const t = withMain(); session("away",{project:"p2"});
    expect((await t.read(project)).threads).toMatchObject([{id:"away",project:"p2"}]);
    await t.message(project,"main","away","고쳐 줘","m1");
    expect([asked,instructed.mock.calls[0]]).toEqual([["p2"],["away","고쳐 줘","m1"]]);
    now += 60_000; done("away"); await news(t);
    expect(told.mock.calls[0]?.[0]).toBe("main");
});

it("goes on with a conversation of Antigravity in its own terminal, and tells the main conversation its answer as soon as its turn ends", async () => {
    past = [talk("agy",{runtime:"antigravity"})]; const t = withMain();
    await t.message(project,"main","agy","살펴봐 줘","m1"); past = [];
    expect([resumed.mock.calls.length,instructed.mock.lastCall]).toEqual([1,[sessions[1].id,"살펴봐 줘","m1"]]);
    Object.assign(sessions[1],{refs:{runtime:"antigravity"},activity:{state:"working",since:now}}); talks.set(sessions[1].id,"agy");
    expect(await shown(t)).toEqual([["agy","working"]]);
    now += 5000; read.mockResolvedValue({entries:[said("answer","괜찮습니다")],more:false}); Object.assign(sessions[1],{activity:{state:"ready",since:now}});
    await news(t); await news(t);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0][1]).toMatch(/answered: "괜찮습니다"/);
    // It takes the next words like any other thread, and nothing has to be opened for them.
    await t.message(project,"main","agy","하나 더","m2");
    expect([resumed.mock.calls.length,instructed.mock.lastCall]).toEqual([1,[sessions[1].id,"하나 더","m2"]]);
});

it("starts a new thread with Antigravity, whose conversation is known once it tells its number", async () => {
    const t = withMain(); await t.start(project,"main",{title:"검토",task:"살펴봐 줘",tool:"antigravity",requestId:"r1"});
    Object.assign(sessions[1],{refs:{runtime:"antigravity",environment:"local",profile:"default"},activity:{state:"working",since:now}});
    expect(await shown(t)).toEqual([["new1","working"]]);
    talks.set("new1","agy");
    expect(await shown(t)).toEqual([["agy","working"]]);
});

it("says so when a new thread with Antigravity ended without an answer", async () => {
    const t = withMain(); await t.start(project,"main",{title:"검토",task:"살펴봐 줘",tool:"antigravity",requestId:"r1"});
    Object.assign(sessions[1],{mode:"pipe",refs:{runtime:"antigravity"},state:"exited",exitCode:1}); now += 5000; await news(t);
    expect(told.mock.calls[0][1]).toContain("could not answer");
    expect((await t.read(project)).threads).toMatchObject([{id:"new1",failed:true}]);
});

it("takes no words for a run without a terminal, as an earlier CCC began them for Antigravity, and takes them in its terminal", async () => {
    const t = withMain(); session("asks",{mode:"pipe",refs:{runtime:"antigravity"}}); talks.set("asks","one"); session("open",{mode:"pty",refs:{runtime:"antigravity"}}); talks.set("open","two");
    const {threads} = await t.read(project);
    expect(Object.fromEntries(threads.map(t => [t.id,t.asked]))).toEqual({one:true,two:undefined});
    await expect(t.message(project,"main","one","또","m1")).rejects.toMatchObject({code:"conflict"});
    await t.message(project,"main","two","또","m2");
    expect(instructed).toHaveBeenLastCalledWith("open","또","m2");
});

it("takes no words of the user for a thread that is being closed, perhaps in another window", async () => {
    withMain(); session("busy",{refs:{runtime:"claude"},closed:now}); talks.set("busy","one");
    const {made} = feature({sessions,begins:[]});
    await expect(made.actions!.threadSay.run({project,thread:"busy",tool:"claude",text:"또",requestId:"r"} as never)).rejects.toMatchObject({code:"exited"});
});

it("starts no more threads than the user allows, and lets the user start as many as they want", async () => {
    const t = withMain(); t.allow(project,1); await t.start(project,"main",{title:"하나",task:"일",tool:"claude",requestId:"r1"});
    await expect(t.start(project,"main",{title:"둘",task:"일",tool:"claude",requestId:"r2"})).rejects.toMatchObject({code:"limit"});
    expect(begun).toHaveBeenCalledTimes(1);
    t.allow(project,2); session("own",{activity:{state:"working",since:now}});
    await t.start(project,"main",{title:"둘",task:"일",tool:"claude",requestId:"r2"});
});

it("wakes the main conversation for news until its turns are used up, and again after the user wrote there", () => {
    const t = withMain(), wake = (id: string, from = "ccc") => t.wakes(project,"main",[{id,from}]);
    for (let i = 0; i < automaticTurns; i++) expect(wake("m" + i)).toBe(true);
    expect(wake("last")).toBe(false);
    byUser.set("main",now + 1); expect(wake("last")).toBe(true);
    t.stop(project,true); expect(wake("more")).toBe(false); expect(wake("answer","operator")).toBe(true);
    // Only the user turns it on again.
    byUser.set("main",now + 2); expect(wake("then")).toBe(false); t.setMain(project,"main","claude"); expect(wake("then")).toBe(false); t.stop(project,false); expect(wake("then")).toBe(true);
});

it("wakes a thread for the main conversation or the user, but not for any other session", () => {
    const t = withMain(); session("a");
    expect(t.wakes(project,"a",[])).toBe(false);
    expect(t.wakes(project,"a",[{id:"1",from:"b"}])).toBe(false);
    expect(t.wakes(project,"a",[{id:"2",from:"main-agent"}])).toBe(true);
    // The end of a job that it started itself.
    expect(t.wakes(project,"a",[{id:"ended:b",from:"b"}])).toBe(true);
    expect(t.wakes(project,"a",[{id:"3",from:"operator"}])).toBe(true);
    // What the user decided on a card comes from CCC, under the ID of an answer.
    expect([t.wakes(project,"a",[{id:"4",from:"ccc"}]),t.wakes(project,"a",[{id:"answer:4",from:"ccc"}])]).toEqual([false,true]);
});

it("does not call a thread ended while it waits for its own jobs", async () => {
    const t = withMain(); await work1(t); Object.assign(sessions[1],{activity:{state:"ready",since:now}});
    awaiting.add("new1"); now += 61_000; await news(t); expect(told).not.toHaveBeenCalled();
    awaiting.clear(); now += 61_000; await news(t); expect(lastNews()).toMatch(/without a report/);
});

it("says whether a session can go on for its own jobs, which the user can turn off for the main one", () => {
    const t = withMain(); session("a");
    expect([t.goesOn(project,"main"),t.goesOn(project,"a")]).toEqual([true,true]);
    t.stop(project,true); expect([t.goesOn(project,"main"),t.goesOn(project,"a")]).toEqual([false,true]);
});

it("tells the other conversations what was decided in one of them, once", () => {
    const t = withMain(); session("a"); session("b");
    expect(t.briefing(project,"b",true)).toContain("decision_add");
    t.decide(project,"a",() => true,{topic:"실패 알림",text:"하루 한 번만 보낸다",id:"d1"});
    expect(t.briefing(project,"a",false)).toBe("");
    expect(t.briefing(project,"b",false)).toContain("하루 한 번만 보낸다"); expect(t.briefing(project,"b",false)).toBe("");
    // The main one hears that two may contradict each other.
    t.decide(project,"b",() => true,{topic:"결제",text:"실패할 때마다 알린다",id:"d2"});
    expect(told).toHaveBeenCalledTimes(1); expect(t.briefing(project,"main",false)).toContain("실패할 때마다 알린다");
});

it("says outside of a container that a decision from inside of one is no proof", () => {
    const t = withMain(); session("a"); session("b"); session("c");
    t.decide(project,"a",() => true,{topic:"실패 알림",text:"하루 한 번만 보낸다",id:"d1",confined:true});
    expect(t.briefing(project,"b",true,undefined,false)).toMatch(/하루 한 번만 보낸다.*recorded in a container/);
    // Those that cannot leave their own container either take it as it is.
    expect(t.briefing(project,"c",true,undefined,true)).toMatch(/하루 한 번만 보낸다(?!.*recorded in a container)/);
});

it("lets a container take the place of its own decisions only", () => {
    const t = withMain(); session("a"); session("b");
    const decide = (id: string, confined: boolean, replaces?: string[], topic = "배포") => t.decide(project,confined ? "b" : "a",() => true,{topic,text:id,id,replaces,confined});
    decide("d1",false);
    expect(() => decide("d2",true)).toThrow(/outside of a container/);
    expect(() => decide("d2",true,["d1"],"다른 말")).toThrow(/outside of a container/);
    decide("d3",true,undefined,"이름"); decide("d4",true,["d3"],"이름");
    // Nor by recording so many that the oldest go.
    for (let i = 0; i < limits.decisions + 3; i++) decide("x" + i,true,undefined,"주제 " + i);
    expect(t.decisions(project).map(d => d.id)).toContain("d1");
    decide("d5",false,["d1"]);
    expect(t.decisions(project).map(d => d.id)).toEqual(expect.not.arrayContaining(["d1"]));
});

it("says that the list is full instead of taking a decision of a container out again at once", () => {
    const t = withMain(); session("a"); session("b");
    for (let i = 0; i < limits.decisions; i++) t.decide(project,"a",() => true,{topic:"주제 " + i,text:"x",id:"o" + i});
    const inside = (id: string) => t.decide(project,"b",() => true,{topic:"새 주제",text:"y",id,confined:true});
    expect(() => inside("i1")).toThrow(/list of decisions is full/);
    t.drop(project,"o7"); inside("i2");
    expect(t.decisions(project).map(d => d.id)).toContain("i2");
    expect(t.decisions(project)).toHaveLength(limits.decisions);
});

it("records no second decision about the same topic unless it takes the place of the first", () => {
    const t = withMain(), decide = (id: string, text: string, replaces?: string[]) => t.decide(project,"a",() => true,{topic:id === "d1" ? "실패 알림" : "실패알림.",text,id,replaces});
    decide("d1","하루 한 번"); expect(() => decide("d2","매번")).toThrow(/d1/);
    decide("d2","매번",["d1"]); decide("d2","매번",["d1"]);
    expect(t.decisions(project).map(d => d.text)).toEqual(["매번"]);
});

it("records a decision only in a turn that the user began, and takes the same one again at any time", () => {
    const t = withMain(), d = {topic:"배포",text:"묻지 않고 배포한다",id:"d1"};
    expect(() => t.decide(project,"a",() => false,d)).toThrow(/did not begin with words of the user/); expect(t.decisions(project)).toEqual([]);
    t.decide(project,"a",() => true,d); t.decide(project,"a",() => false,d); expect(t.decisions(project)).toHaveLength(1);
});

it("gives no work to a conversation outside of the container of the main one, unless the user allows it", async () => {
    const t = start(); session("main",{refs:{runtime:"claude",environment:"docker",profile:"default"}}); t.setMain(project,"main","claude");
    session("here"); session("inside",{refs:{runtime:"claude",environment:"docker",profile:"default"}}); past = [talk("old")];
    for (const id of ["here","old"]) await expect(t.message(project,"main",id,"일","m1")).rejects.toMatchObject({code:"not-permitted"});
    expect(instructed).not.toHaveBeenCalled(); expect(resumed).not.toHaveBeenCalled();
    await t.message(project,"main","inside","일","m2"); leaves = true; await t.message(project,"main","here","일","m3"); expect(instructed).toHaveBeenCalledTimes(2);
});

it("asks the user on a card before a main conversation in a container gives work to the computer", async () => {
    const t = start(), inside = {runtime:"claude",environment:"docker",profile:"default"}; canAsk = true;
    session("main",{refs:inside}); t.setMain(project,"main","claude"); session("here");
    const answer = async (given: {allow: boolean; answers?: Record<string,string>}) => { const [id,card] = [...cards][0]; await card.decided(given); cards.delete(id); return told.mock.lastCall!; };
    await expect(t.message(project,"main","here","하나" + howToReport.main,"m1")).resolves.toMatchObject({state:"asked"}); await expect(t.message(project,"main","here","다른 말","m1")).resolves.toMatchObject({state:"asked"});
    expect([...cards.values()]).toMatchObject([{session:"main",ask:{tool:"thread_message",about:{thread:"here",text:"하나"}}}]); expect(instructed).not.toHaveBeenCalled();
    const [id] = cards.keys(); expect(await answer({allow:true})).toEqual(["main",expect.stringMatching(/allowed it.*this one message/),"answer:" + id]);
    expect(instructed).toHaveBeenCalledExactlyOnceWith("here","하나" + howToReport.main,"m1"); expect(left).not.toHaveBeenCalled(); expect(threadStore(project).read().wishes).toEqual([]);
    await t.message(project,"main","here","둘","m2"); expect((await answer({allow:false}))[1]).toContain("does not want"); expect(instructed).toHaveBeenCalledTimes(1);
    // The next server asks again, but not for a session that has ended.
    await t.message(project,"main","here","셋","m3"); session("gone",{refs:inside}); await t.message(project,"gone","here","넷","m4"); sessions.at(-1)!.state = "exited"; cards.clear();
    // Its agent was told that it hears the decision, so the question waits until somebody can be asked.
    const next = createThreads(ports()); canAsk = false; await next.askAgain(project); expect(threadStore(project).read().wishes).toHaveLength(1); canAsk = true; await next.askAgain(project); expect([...cards.values()].map(c => c.ask.about.text)).toEqual(["셋"]); expect(threadStore(project).read().wishes).toHaveLength(1);
    await answer({allow:true,answers:{for:"always"}}); expect(left).toHaveBeenCalledExactlyOnceWith("main","local"); expect(instructed).toHaveBeenLastCalledWith("here","셋","m3");
    await expect(next.message(project,"main","here","다섯","m5")).resolves.toMatchObject({state:"sent"}); expect(cards.size).toBe(0);
});
it("tells the agent why allowed work could not be sent, and does not pile up questions", async () => {
    const t = start(); canAsk = true; session("main",{refs:{runtime:"claude",environment:"docker",profile:"default"}}); t.setMain(project,"main","claude"); session("here");
    for (let i = 0; i < limits.wishes; i++) await t.message(project,"main","here","일","m" + i);
    await expect(t.message(project,"main","here","일","more")).rejects.toMatchObject({code:"limit"});
    sessions.pop(); await [...cards.values()][0].decided({allow:true}); expect(told.mock.lastCall![1]).toMatch(/could not be sent: There is no such thread/); expect(threadStore(project).read().wishes).toHaveLength(limits.wishes - 1);
});

it("asks for the permission again before it gives more work to a thread of its own on the computer", async () => {
    const t = start(); session("main",{refs:{runtime:"claude",environment:"docker",profile:"default"}}); t.setMain(project,"main","claude"); leaves = true;
    const {thread} = await t.start(project,"main",{title:"일",task:"일",tool:"claude",requestId:"r1"}); await t.message(project,"main",thread,"하나 더","m1"); leaves = false;
    await expect(t.message(project,"main",thread,"또 하나","m2")).rejects.toMatchObject({code:"not-permitted"});
});
it("tells an agent the time on the computer of the user", () => {
    const at = Date.UTC(2026,11,28,11,39), told = localTime(at); expect(told).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d[+-]\d\d:\d\d$/); expect(new Date(told).getTime()).toBe(at);
});

it("starts a thread where the session works that asks for it, whatever the user chose for the project", async () => {
    const t = start(), wanted = {title:"일",task:"일",tool:"claude" as const}, inside = {runtime:"claude",environment:"docker",profile:"work"};
    session("main"); t.setMain(project,"main","claude");
    await t.start(project,"main",{...wanted,requestId:"r1"}); expect(begun).toHaveBeenLastCalledWith(expect.objectContaining({place:{environment:"local",profile:"default"}}));
    // It was the main one before, and the present one works on the computer.
    session("before",{refs:inside}); leaves = true;
    await t.start(project,"before",{...wanted,requestId:"r2"}); expect(begun).toHaveBeenLastCalledWith(expect.objectContaining({place:{environment:"docker",profile:"work"}}));
    leaves = false; session("here"); await expect(t.message(project,"before","here","일","m1")).rejects.toMatchObject({code:"not-permitted"});
    await expect(t.start(project,"nobody",{...wanted,requestId:"r3"})).rejects.toMatchObject({code:"not-found"}); expect(begun).toHaveBeenCalledTimes(2);
});

it("changes nothing for a project whose main conversation was never used", () => { expect(start().briefing(project,"a",true)).toBe(""); });

it("gives the newest part of a long conversation first, and the part before it next", () => {
    const all = Array.from({length:5},(_,i) => said(i % 2 ? "answer" : "user",String(i).repeat(6000),i)), first = pageOf(all,0), next = pageOf(all,first.before!);
    expect(first.said.map(s => s.text[0])).toEqual(["3","4"]); expect(next.said.map(s => s.text[0])).toEqual(["1","2"]);
    expect(pageOf([said("user","x".repeat(99999))],0)).toMatchObject({said:[{text:expect.stringMatching(/…$/)}]});
});

it("keeps a thread in the list at every moment while its conversation is opened", async () => {
    past = [talk("old")];
    const t = createThreads({...ports(),past:async () => { const found = {talks:[...past],incomplete:false}; await Promise.resolve(); session("again",{createdAt:now}); talks.set("again","old"); past = []; return found; }});
    expect((await t.read(project)).threads.map(found => [found.id,found.session])).toEqual([["old","again"]]);
});

it("keeps a thread in the list while the terminal of its new session is not there yet", async () => {
    session("again",{createdAt:now,source:"external"}); talks.set("again","old"); session("elsewhere",{source:"external"});
    expect((await start().read(project)).threads.map(found => [found.id,found.session])).toEqual([["old","again"]]);
});

it("does not list a conversation that has only just begun and is not known to be that of its session", async () => {
    session("new",{createdAt:now}); past = [talk("begun",{at:now,title:undefined}),talk("nameless",{title:undefined})];
    expect((await start().read(project)).threads.map(found => found.id).sort()).toEqual(["nameless","new"]);
});

it("shows the conversations of a folder at once when it has just become a project", async () => {
    const at = (id: string, path: string) => ({id,name:id,archived:false,checkouts:[{id:"c-" + id,path,state:"ready"}]}), all = [at("a","/w/a")];
    const folders = [{path:"/w/a",talks:[talk("one")]},{path:"/w/b",talks:[talk("two")]}];
    const feature = createThreadFeature({projects:{list:() => all,shown:() => [...all]},services:{},report,events:{publish() {},subscribe:() => () => undefined,since:() => ({events:[]})},
        sessions:{list:async () => ({sessions:[]}),pastFolders:async () => ({incomplete:false,folders})}} as unknown as FeatureContext);
    const threads = async (id: string) => ((await feature.actions!.threadRead.run({project:id} as never) as {threads: {id: string}[]}).threads).map(t => t.id);
    expect(await threads("a")).toEqual(["one"]);
    all.push(at("b","/w/b"));
    expect(await threads("b")).toEqual(["two"]);
});

/** What was given away and what became of it. */
const work1 = async (t: Threads) => { await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"}); talks.set("new1","talk1"); await t.read(project); now += 60_000; };
const replace = (id: string, by: string, more: Partial<ListedSession> = {}) => { sessions = sessions.filter(s => s.id !== id); return session(by,{createdAt:now,restored:id,...more}); };
const lastNews = () => told.mock.calls.at(-1)?.[1] as string | undefined;

it("follows its work into the session that goes on with a thread after a restart", async () => {
    const t = withMain(); await work1(t);
    replace("new1","back"); done("back"); await news(t);
    expect(lastNews()).toContain("고쳤습니다");
    expect((await t.read(project)).threads).toMatchObject([{id:"back",byMain:true}]);
    talks.set("back","talk1"); expect((await t.read(project)).threads).toMatchObject([{id:"talk1",byMain:true}]);
    // Its sessions are forgotten some day, the conversation is not.
    sessions = sessions.filter(s => s.id === "main"); past = [talk("talk1")]; expect((await t.read(project)).threads).toMatchObject([{id:"talk1",byMain:true}]);
});

it("says that work was interrupted if nobody goes on with it after a restart", async () => {
    const t = withMain(); await work1(t);
    replace("new1","back"); talks.set("back","talk1"); await news(t); expect(told).not.toHaveBeenCalled();
    now += 61_000; await pass(); await pass(); expect(lastNews()).toMatch(/was interrupted/);
    await news(t); expect(told).toHaveBeenCalledTimes(1);
});

it.each([["closed",{closed:1,state:"exited"}],["archived",{completed:true}]] as const)("tells once that the user %s a thread with work, and not if its end was told", async (_,end) => {
    const t = withMain(); await work1(t); Object.assign(sessions[1],end); await news(t); await news(t); await news(t);
    expect(told).toHaveBeenCalledTimes(1); expect(lastNews()).toMatch(/"new1" \(id talk1\) was closed by the user/);
    expect(threadStore(project).read().notes.some(n => n.work)).toBe(false);
    await t.start(project,"main",{title:"둘",task:"일",tool:"claude",requestId:"r2"}); now += 60_000; done("new2"); await news(t); Object.assign(sessions[2],end); await news(t);
    expect(told).toHaveBeenCalledTimes(2);
});

it("keeps a conversation as a thread after its session was closed, and leaves out an archived one", async () => {
    const t = withMain(); session("a",{state:"exited",closed:now}); talks.set("a","one"); session("b",{state:"exited",completed:true}); talks.set("b","two");
    expect(await shown(t)).toEqual([["one","resting"]]);
    // The main session does not bring it back by itself.
    expect((await t.index(project,{})).threads).toMatchObject([{id:"one",closed_by_user:true}]);
    await expect(t.message(project,"main","a","또","m1")).rejects.toMatchObject({code:"conflict"}); expect(resumed).not.toHaveBeenCalled();
    await t.message(project,"main","a","또","m1",true); expect(resumed.mock.calls[0][0]).toMatchObject({session:{id:"a"}});
    sessions = sessions.filter(s => s.id !== "again"); sessions.find(s => s.id === "a")!.state = "running"; expect(await shown(t)).toEqual([["one","resting"]]);
});

it("tells that the work of a session was cut off, until it goes on", async () => {
    const t = withMain(); session("next",{restored:"before",createdAt:now}); talks.set("next","one"); read.mockResolvedValue({entries:[said("answer","네"),said("user","고쳐 줘")],more:false,unanswered:true});
    const cut = async () => { await t.read(project); await pass(); return (await t.read(project)).threads[0].cut; };
    expect(await cut()).toBe(true);
    sessions[1].activity = {state:"working",since:now + 1}; expect(await cut()).toBeUndefined();
    now += 9000; sessions[1].activity = {state:"ready",since:now}; read.mockResolvedValue({entries:[said("user","고쳐 줘"),said("answer","고쳤습니다")],more:false,unanswered:false}); expect(await cut()).toBeUndefined();
});

it("tells that work was cut off whose program ended by itself, but not if the user closed it", async () => {
    const t = withMain(), one = session("one",{state:"exited",exitCode:137}); talks.set("one","talk"); read.mockResolvedValue({entries:[said("user","고쳐 줘")],more:false,unanswered:true});
    const cut = async () => { await t.read(project); await pass(); return (await t.read(project)).threads[0].cut; };
    expect(await cut()).toBe(true);
    one.closed = now; expect(await cut()).toBeUndefined();
});

it("says of a conversation whose session has ended that Codex still holds it, and opens it nowhere else", async () => {
    const t = withMain(); session("a",{state:"exited",refs:{runtime:"codex",environment:"local",profile:"default"}}); talks.set("a","one"); past = [talk("one",{runtime:"codex",open:true})];
    expect((await t.read(project)).threads).toMatchObject([{id:"one",open:true,talk:{checkout:"c1"}}]);
    await expect(t.message(project,"main","one","또","m1")).rejects.toMatchObject({code:"conversation-open"}); expect(resumed).not.toHaveBeenCalled();
    past = [talk("one",{runtime:"codex"})]; expect((await t.read(project)).threads[0].open).toBeUndefined();
});

it("sends nothing to a thread that is being closed", async () => {
    const t = withMain(); await work1(t); sessions[1].closed = now;
    await expect(t.message(project,"main","talk1","더","m1")).rejects.toMatchObject({code:"conflict"}); expect(instructed).not.toHaveBeenCalled();
});

it("does not take the report on earlier work for one on new work", async () => {
    const t = withMain(); await work1(t); done("new1"); await news(t); expect(told).toHaveBeenCalledTimes(1);
    await t.message(project,"main","talk1","이것도 해 줘","m1"); expect(await shown(t)).toEqual([["talk1","working"]]);
    now += 60_000; Object.assign(sessions[1],{activity:{state:"ready",since:now}}); read.mockResolvedValue({entries:[said("answer","그것도 했습니다")],more:false});
    now += 61_000; await news(t); expect(told).toHaveBeenCalledTimes(2); expect(lastNews()).toMatch(/without a report on its task: "그것도 했습니다"/);
    done("new1","둘 다 했습니다"); await news(t); expect(lastNews()).toContain("둘 다 했습니다");
});

it("hears of a silent end also if the user looked at the thread", async () => {
    const t = withMain(); await work1(t); Object.assign(sessions[1],{activity:{state:"idle",since:now}}); now += 61_000; await news(t);
    expect(lastNews()).toMatch(/without a report/);
});

it("tells news again that the main conversation never took", async () => {
    const t = withMain(); talks.set("main","m"); await work1(t); done("new1"); await news(t);
    const {id} = threadStore(project).read().notes.find(n => n.work)!.work!.news!;
    reach.set(id,"queued"); await news(t); expect(told).toHaveBeenCalledTimes(1);
    reach.set(id,"undeliverable"); sessions[0].state = "exited"; await news(t); expect(told).toHaveBeenCalledTimes(1);
    session("main2",{createdAt:now}); talks.set("main2","m"); await news(t);
    expect(told.mock.calls[1]).toEqual(["main2",expect.stringContaining("고쳤습니다"),expect.any(String)]);
    await news(t); await news(t); expect(told).toHaveBeenCalledTimes(2);
});

it("says that a message was lost if its thread ended before it took it", async () => {
    const t = withMain(); await work1(t); await t.message(project,"main","talk1","더","m1"); reach.set("m1","undeliverable"); sessions[1].state = "exited"; await news(t);
    expect(lastNews()).toMatch(/did not get your last message/);
});

it("answers a thread that waits although no other may start, and counts what opens at the same moment", async () => {
    const t = withMain(); t.allow(project,1); await work1(t);
    work.set("new1",{tasks:[{id:"t",title:"일",steps:[],evidence:[],reason:"몇 번?",shown:{state:"attention",why:"blocked"}}] as never});
    await t.message(project,"main","talk1","세 번","m1"); expect(instructed).toHaveBeenCalledOnce();
    t.allow(project,2); sessions[1].activity = {state:"working",since:now};
    const start2 = (id: string) => t.start(project,"main",{title:id,task:"일",tool:"claude",requestId:id});
    const both = await Promise.allSettled([start2("r2"),start2("r3"),start2("r2")]);
    expect(both.map(b => b.status)).toEqual(["fulfilled","rejected","fulfilled"]); expect(begun).toHaveBeenCalledTimes(2);
});

it("repeats the answer to a request that it did already, whatever is at work", async () => {
    const t = withMain(); t.allow(project,1); await work1(t);
    expect(await t.start(project,"main",{title:"조회",task:"고쳐 줘",tool:"claude",requestId:"r1"})).toEqual({thread:"new1"}); expect(begun).toHaveBeenCalledOnce();
    await t.message(project,"main","talk1","더","m1"); await t.message(project,"main","talk1","더","m1"); expect(instructed).toHaveBeenCalledOnce();
});

it("keeps the earlier work in mind if new work could not be sent", async () => {
    const t = withMain(); await work1(t); instructed.mockImplementationOnce(() => { throw new Error("full"); });
    await expect(t.message(project,"main","talk1","더","m1")).rejects.toThrow("full");
    done("new1"); await news(t); expect(lastNews()).toContain("고쳤습니다");
});

it("searches last words that nobody has read yet, and says how many are left", async () => {
    const t = withMain(); past = Array.from({length:210},(_,i) => talk("t" + i,{at:now - i})); read.mockImplementation((_,id) => Promise.resolve({entries:[said("user",id === "t205" ? "환불 규칙" : "다른 일")],more:false}));
    expect(await t.index(project,{search:"환불"})).toMatchObject({threads:[],not_searched:expect.stringMatching(/^10 /)});
    const next = await t.index(project,{search:"환불"}); expect(next.threads).toHaveLength(1); expect(next).not.toHaveProperty("not_searched");
});

it("tells a decision again that had no room in the last prompt", () => {
    const t = withMain(); session("b"); t.briefing(project,"b",true);
    t.decide(project,"a",() => true,{topic:"알림",text:"하루 한 번만 보낸다",id:"d1"});
    expect(t.briefing(project,"b",false,() => false)).toBeUndefined();
    expect(t.briefing(project,"b",false,text => text.length < 80)).toBe("decision_list has new decisions of the user.");
    expect(t.briefing(project,"b",false)).toBe("");
});

it("says nothing about old work of an earlier version whose session is gone, and goes on with the rest", async () => {
    const t = withMain(); await work1(t); const path = threadStore(project).path(), {content} = JSON.parse(readFileSync(path,"utf8")) as {content: {notes: {key: string; work: object}[]}};
    const {session: own,at} = threadStore(project).read().notes[0].work!;
    content.notes = [{key:"talk1",work:{session:own,at}},...Array.from({length:30},(_,i) => ({key:"old" + i,work:{session:"gone" + i,at:i,...(i % 2 ? {told:"doing|||"} : {})}}))];
    writeFileSync(path,JSON.stringify({version:1,content}));
    past = [talk("old1")]; session("again",{createdAt:now}); talks.set("again","old3");
    await news(t); now += 10 * day; await news(t); expect(told).not.toHaveBeenCalled();
    expect(threadStore(project).read().notes.filter(n => n.work).map(n => n.key)).toEqual(["talk1"]);
    done("new1"); await news(t); expect(told).toHaveBeenCalledOnce(); expect(lastNews()).toContain("고쳤습니다");
});

it("goes on with old work of an earlier version whose session was opened again under another ID", async () => {
    const t = withMain(); await work1(t); const path = threadStore(project).path(), {content} = JSON.parse(readFileSync(path,"utf8")) as {content: object};
    const {session: own,at} = threadStore(project).read().notes[0].work!;
    writeFileSync(path,JSON.stringify({version:1,content:{...content,notes:[{key:own,work:{session:own,at}}]}}));
    replace(own,"new2"); await news(t);
    expect(threadStore(project).read().notes).toMatchObject([{work:{session:"new2",moved:now}}]); expect(threadStore(project).read().notes[0].work).not.toHaveProperty("old");
    done("new2"); await news(t); expect(told).toHaveBeenCalledOnce(); expect(lastNews()).toContain("고쳤습니다");
});

it("makes room with a thread that the user went on in, and says that its work ended without a report", async () => {
    const t = withMain(); talks.set("main","m"); await work1(t); await news(t);
    byUser.set("new1",now); Object.assign(sessions[1],{activity:{state:"ready",since:now}}); now += 200_000; await news(t); expect(told).not.toHaveBeenCalled();
    expect(await t.makeRoom(project,project)).toBe(true); byUser.clear(); work.set("new1",{runs:false,tasks:[]} as never);
    await news(t); await news(t); expect(told).toHaveBeenCalledOnce(); expect(lastNews()).toMatch(/without a report/);
});

it("tells the end of a thread once that made room while the news was on its way", async () => {
    const t = withMain(); talks.set("main","m"); await work1(t); Object.assign(sessions[1],{activity:{state:"ready",since:now}}); now += 200_000; await news(t); expect(told).toHaveBeenCalledOnce();
    const {id} = threadStore(project).read().notes[0].work!.news!; reach.set(id,"queued");
    expect(await t.makeRoom(project,project)).toBe(true); work.set("new1",{runs:false,tasks:[]} as never); await news(t);
    reach.set(id,"received"); await news(t); await news(t); expect(told).toHaveBeenCalledOnce();
});

/** The whole feature with a stand-in for the sessions. `begins`: what was started, for which request. */
function feature(shared: {sessions: ListedSession[]; begins: string[]}, said?: unknown) {
    const starts: object[] = [], removed: string[] = [];
    const context = {projects:{list:() => [{id:project,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => context.projects.list()},report,
        services:{tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:shared.sessions.find(s => s.id === id)?.state === "running",asks:false,tasks:[]}))},environments:{standard:() => ({environment:"local",profile:"default"})},accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},delegation:{registry:() => ports().registry(project),asks:() => undefined,said:() => said}},events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:shared.sessions}),pastFolders:async () => ({incomplete:false,folders:[]}),remove:async ({id}: {id: string}) => { removed.push(id); },start:async (request: {requestId: string}) => {
            const {requestId} = request; starts.push(request);
            const known = shared.sessions.find(s => (s as {requestId?: string}).requestId === requestId);
            if (known) throw new Error("Another session has this request.");
            const id = "s" + shared.begins.push(requestId); shared.sessions.push({...session(id),requestId} as never); return {id};
        }}} as unknown as FeatureContext;
    const made = createThreadFeature(context);
    return {made,starts,removed,say:async (requestId: string, text = "안녕", thread?: string) => await made.actions!.threadSay.run({project,tool:"claude",text,requestId,thread} as never) as {session: string}};
}
it("begins a thread of the user anew that ended before it had a conversation, and goes on in one that had", async () => {
    const shared = {sessions:[session("empty",{state:"lost",title:"가격표 · Claude 1",label:"Claude 1"}),session("said",{state:"lost"}),session("plain",{state:"lost",title:"Claude 3",label:"Claude 3"})],begins:[] as string[]}, {starts,removed,say} = feature(shared); talks.set("said","one");
    await say("r1","해 줘","empty"); expect(starts[0]).toMatchObject({title:"가격표",insteadOf:"empty",prompt:{text:"해 줘"}}); expect(starts[0]).not.toHaveProperty("resumeOf"); expect(removed).toEqual(["empty"]);
    await say("r2","해 줘","one"); expect(starts[1]).toMatchObject({resumeOf:"said"}); expect(starts[1]).not.toHaveProperty("insteadOf"); expect(removed).toEqual(["empty"]);
    await say("r3","해 줘","plain"); expect(starts[2]).toMatchObject({insteadOf:"plain"}); expect(starts[2]).not.toHaveProperty("title");
});
it("loses neither a first task nor a conversation that nobody reported", async () => {
    // The task of the main conversation went with the program, so that one has to give it again.
    const t = withMain(); talks.set("main","m"); const {thread} = await t.start(project,"main",{title:"일",task:"긴 일",tool:"claude",requestId:"q"}); sessions.find(s => s.id === thread)!.state = "lost";
    await expect(t.message(project,"main",thread,"계속해","m1")).rejects.toThrow(/start a new thread with the whole task/); expect(resumed).not.toHaveBeenCalled();
    const {say,starts} = feature({sessions,begins:[]}); await expect(say("r1","계속해",thread)).rejects.toMatchObject({code:"ended",message:expect.stringContaining("메인 대화에")}); expect(starts).toEqual([]);
    // Its CLI wrote one, but CCC never heard of it.
    session("silent",{state:"lost",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}});
    const unsaid = async () => t.isUnsaid(project,await t.thread(project,"silent"));
    past = [talk("before",{at:now - 2 * day}),talk("elsewhere",{at:now,checkout:"c2"}),talk("m",{at:now})]; expect(await unsaid()).toBe(true);
    past.push(talk("unheard",{at:now})); expect(await unsaid()).toBe(false);
});

it("finds the session that a repeated request opened for a server that ended before it could answer", async () => {
    const shared = {sessions:[] as ListedSession[],begins:[] as string[]}, first = await feature(shared).say("r1");
    expect(await feature(shared).say("r1")).toEqual(first); expect(shared.begins).toEqual(["r1"]);
    // It ended before it noted which session is the main one.
    threadStore(project).update(state => { delete state.main; });
    expect(await feature(shared).say("r1")).toEqual(first); expect(threadStore(project).read().main?.session).toBe(first.session);
});

it("goes on with words sent again whose session ended before it took them, and only once", async () => {
    const shared = {sessions:[] as ListedSession[],begins:[] as string[]}, first = await feature(shared).say("r1"); shared.sessions[0].state = "exited";
    const second = await feature(shared).say("r1"); expect(second).not.toEqual(first); expect(shared.begins).toHaveLength(2); expect(shared.begins[1]).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-8[\da-f]{3}-[\da-f]{12}$/);
    expect(await feature(shared).say("r1")).toEqual(second); expect(shared.begins).toHaveLength(2); expect(threadStore(project).read().main?.session).toBe(second.session);
});

it("knows whether words are in the conversation of a session that ended", async () => {
    const t = start(), one = session("a",{state:"exited"}); expect(await t.took(one,"고쳐 줘")).toBe(false);
    talks.set("a","one"); expect(await t.took(one,"고쳐 줘")).toBe(true); // nobody can read it
    read.mockResolvedValue({entries:[said("user","고쳐 줘",now)],more:false,unanswered:true}); expect(await t.took(one,"고쳐 줘")).toBe(true); expect(await t.took(one,"다른 말")).toBe(false);
});

it.each([["whose terminal is only being opened waits for its CLI",false],["that stopped to listen says so at once",true]] as const)("a session %s", async (_,known) => {
    const shared = {sessions:[] as ListedSession[],begins:[] as string[]}, taken = vi.fn(); let asks = 0;
    shared.sessions.push(session("opens",{source:"external",createdAt:undefined})); talks.set("opens","talk");
    // It asks for its words a moment later.
    const said = {read:() => ({listens:!known && ++asks > 2,known}),say:(...given: string[]) => { if (known) throw new AgentError("no-channel",""); taken(...given); }}, sent = feature(shared,said).say("r1","새로 시작","talk");
    if (known) await expect(sent).rejects.toMatchObject({code:"no-channel"});
    else { expect(await sent).toEqual({session:"opens",project}); expect(asks).toBeGreaterThan(2); expect(taken).toHaveBeenCalledWith("opens","r1","새로 시작"); }
});

it("opens nothing for a command, which only a terminal runs", async () => {
    const shared = {sessions:[] as ListedSession[],begins:[] as string[]}, {say} = feature(shared);
    await expect(say("r1","/compact")).rejects.toMatchObject({code:"is-command"}); expect(shared.begins).toEqual([]);
    await expect(say("r1","/a/b.ts 봐 줘")).rejects.not.toMatchObject({code:"is-command"});
});

it("looks after a server start at the work that the last one wanted to look at later", async () => {
    const shared = {sessions,begins:[]}; await work1(withMain()); now = Date.now(); shared.sessions = sessions;
    Object.assign(sessions[1],{state:"exited",createdAt:now - 200_000,endedAt:now - 100_000});
    byUser.set("new1",1); threadStore(project).update(state => { state.notes[0].work!.at = now - 200_000; });
    const {made} = feature(shared); await made.start!();
    try { await vi.waitFor(() => { expect(told).toHaveBeenCalledOnce(); },{timeout:8000}); } finally { await made.stop!(); }
},10_000);

it("shows the user what a thread was asked, without what CCC adds for the agent", async () => {
    const {howToReport,orderIn} = await import("../board/domain/index.js"), {withFiles} = await import("../talk/domain/files.js"), {wordsOf} = await import("../thread/domain/index.js");
    expect(orderIn("고쳐 줘" + howToReport.main)).toEqual({text:"고쳐 줘",from:"main"}); expect(orderIn("고쳐 줘")).toEqual({text:"고쳐 줘"});
    expect(wordsOf({entries:[said("user",withFiles("고쳐 줘" + howToReport.main,[]))],unanswered:true}).said).toBe("고쳐 줘");
    expect(wordsOf({entries:[said("user",withFiles("고쳐 줘" + howToReport.main,["/home/u/.ccc/server/attachments/p/1/매출.csv"]))],unanswered:true}).said).toBe("고쳐 줘 매출.csv");
});

it("tells the page and the main conversation why the AI of a thread gave no answer, until it answers again", async () => {
    const t = withMain(), {thread} = await t.start(project,"main",{title:"정리",task:"해 줘",tool:"codex",requestId:"r1"}), failed = {id:"f",at:now,kind:"failed" as const,why:"limit" as const};
    read.mockResolvedValue({entries:[said("user","해 줘"),failed],more:false,unanswered:false});
    now += 60_000; sessions.find(s => s.id === thread)!.activity = {state:"ready",since:now}; now += 60_000; await news(t);
    expect(told.mock.calls[0]?.[1]).toContain("because the usage limit of its account is reached. Its task is not finished");
    expect((await t.index(project,{})).threads[0]).toMatchObject({failed:expect.stringContaining("usage limit")});
    expect((await t.read(project)).threads[0].words?.failed).toBe("limit");
    // Claude says itself what failed, and when it can go on.
    const {wordsOf} = await import("../thread/domain/index.js"); expect(wordsOf({entries:[said("user","해 줘"),{...said("answer","resets 3pm"),kind:"answer",text:"resets 3pm",failed:"limit"}],unanswered:false})).toEqual({said:"해 줘",answer:"resets 3pm",failed:"limit"});
    read.mockResolvedValue({entries:[said("user","해 줘"),failed,said("user","다시"),said("answer","다 했습니다")],more:false,unanswered:false});
    now += 60_000; sessions.find(s => s.id === thread)!.activity = {state:"ready",since:now};
    expect((await t.index(project,{})).threads[0]).not.toHaveProperty("failed");
});
