import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Seen } from "../board/domain/index.js";
import { sessionNames } from "../server/adapters/names.js";
import { localTime } from "../thread/adapters/local-time.js";
import { threadStore } from "../thread/adapters/store.js";
import { createThreads, type ListedSession, type PastTalk } from "../thread/application/index.js";
import { automaticTurns, limits, pageOf, quietMs, type Reach } from "../thread/domain/index.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { TalkEntry } from "../talk/domain/entry.js";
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
    registry:of => ({prompted:id => byUser.get(id),wrote:id => byUser.get(id),askedByUser:id => byUser.has(id),mayLeaveTo:() => leaves,letLeaveTo:(...given) => { left(...given); leaves = true; },reached:id => reach.get(id) ?? "received",instruct:(...given) => { asked.push(of); instructed(...given); },tell:told,notifications:() => []}),
    begin:async request => { begun(request); const id = "new" + begun.mock.calls.length; session(id,{createdAt:now}); return id; },
    hand:async (_,_from,text) => text,shown:(_,id) => showed.get(id) ?? [],
    rest:async (_,id) => { rested.push(id); if (heldByWindow.has(id)) return false; sessions.find(s => s.id === id)!.state = "exited"; return true; },
    ask:async (_,_from,text) => { begun(text); const id = "run" + begun.mock.calls.length; session(id,{createdAt:now,mode:"pipe",refs:{runtime:"antigravity"}}); talks.set(id,"agy"); return id; },
    resume:async (_,from,request) => { resumed(from,request); session("again",{createdAt:now}); talks.set("again",from.talk?.id ?? talks.get(from.session!.id)!); return "again"; }});
type Question = Parameters<Parameters<typeof createThreads>[0]["question"]>;
const cards = new Map<string,{session: string; ask: Question[2]; decided: Question[3]}>(), left = vi.fn();
let canAsk = false;
let reach = new Map<string,Reach>(), leaves = false, rested: string[] = [], heldByWindow = new Set<string>();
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

it("keeps the main conversation out of the threads, also after its session was opened again", async () => {
    const t = withMain(); talks.set("main","talk"); session("other");
    expect(await shown(t)).toEqual([["other","resting"]]);
    sessions[0].state = "exited"; session("main2",{createdAt:now}); talks.set("main2","talk");
    expect(await t.read(project)).toMatchObject({main:{session:"main2",runs:true},threads:[{id:"other"}]});
    expect(t.isMain(project,"main2")).toBe(true);
});

it("does not keep a main conversation that ended before anything was said", async () => {
    const t = withMain(), title = "메인 대화 · Claude"; session("empty",{title,state:"exited"}); session("asks",{title}); session("spoken",{title,state:"exited"}); talks.set("spoken","talk"); past = [talk("talk")];
    expect((await shown(t)).map(([id]) => id).sort()).toEqual(["asks","talk"]);
});

it("finds a main conversation that runs without reading what was before", async () => {
    session("main"); const past = vi.fn(async () => ({talks:[],incomplete:false})), t = createThreads({...ports(),past}); t.setMain(project,"main","claude");
    expect(await t.earlier(project)).toMatchObject({session:{id:"main"},tool:"claude",runs:true}); expect(past).not.toHaveBeenCalled();
    sessions[0].state = "exited"; expect(await t.earlier(project)).toMatchObject({session:{id:"main"},runs:false}); expect(past).toHaveBeenCalled();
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
    session("mine"); talks.set("mine","mine-talk"); talks.set("new1","t1"); talks.set("new2","t2"); talks.set("new3","t3"); past = [talk("t1"),talk("t2"),talk("t3")];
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

it("asks a conversation of Antigravity one thing at a time, and tells the main conversation its answer", async () => {
    past = [talk("agy",{runtime:"antigravity"})]; const t = withMain();
    await t.message(project,"main","agy","살펴봐 줘","m1"); past = [];
    expect(begun).toHaveBeenCalledWith("살펴봐 줘");
    expect(await shown(t)).toEqual([["agy","working"]]);
    await expect(t.message(project,"main","agy","또","m2")).rejects.toMatchObject({code:"conflict"});
    now += 5000; Object.assign(sessions[1],{state:"exited",exitCode:0}); read.mockResolvedValue({entries:[said("answer","괜찮습니다")],more:false});
    await news(t); await news(t);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0][1]).toMatch(/answered: "괜찮습니다"/);
    expect(await shown(t)).toEqual([["agy","resting"]]);
    Object.assign(sessions[1],{exitCode:1});
    expect((await t.read(project)).threads[0].failed).toBe(true);
});

it("tells a question to Antigravity from its terminal, which takes nothing from here", async () => {
    const t = withMain(); session("asks",{mode:"pipe",refs:{runtime:"antigravity"}}); talks.set("asks","one"); session("open",{mode:"pty",refs:{runtime:"antigravity"}}); talks.set("open","two");
    const {threads} = await t.read(project);
    expect(Object.fromEntries(threads.map(t => [t.id,t.asked]))).toEqual({one:true,two:undefined});
    await expect(t.message(project,"main","two","또","m1")).rejects.toThrow("in a terminal");
    const {made} = feature({sessions,begins:[]}), say = (thread: string) => made.actions!.threadSay.run({project,thread,tool:"claude",text:"또",requestId:thread} as never);
    await expect(say("open")).rejects.toMatchObject({code:"in-terminal"});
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
    expect(t.wakes(project,"a",[{id:"3",from:"operator"}])).toBe(true);
    // What the user decided on a card comes from CCC, under the ID of an answer.
    expect([t.wakes(project,"a",[{id:"4",from:"ccc"}]),t.wakes(project,"a",[{id:"answer:4",from:"ccc"}])]).toEqual([false,true]);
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
    const t = withMain(); session("a",{state:"exited",closed:now}); talks.set("a","one"); session("b",{state:"exited",completed:true}); talks.set("b","two"); past = [talk("one"),talk("two")];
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

it("asks nothing for a thread that is being closed, and asks again when the user takes that back", async () => {
    const t = start(); const a = session("a",{activity:{state:"waiting",since:now}}); a.closed = now; expect(await shown(t)).toEqual([["a","resting"]]);
    delete a.closed; expect(await shown(t)).toEqual([["a","waiting"]]);
});

it("knows by which name the main conversation started a thread that the user renamed", async () => {
    const t = withMain(); const {thread} = await t.start(project,"main",{title:"장바구니",task:"고쳐",tool:"claude",requestId:randomUUID()}), own = sessions.find(s => s.id === thread)!, named = async () => (await t.read(project)).threads.map(({title,startedAs}) => [title,startedAs]);
    own.title = "장바구니 · Claude"; expect(await named()).toEqual([["장바구니",undefined]]);
    own.title = "새 이름 · Claude"; expect(await named()).toEqual([["새 이름","장바구니"]]);
});

it("does not take the report on earlier work for one on new work", async () => {
    const t = withMain(); await work1(t); done("new1"); await news(t); expect(told).toHaveBeenCalledTimes(1);
    await t.message(project,"main","talk1","이것도 해 줘","m1"); expect(await shown(t)).toEqual([["talk1","working"]]);
    now += 60_000; Object.assign(sessions[1],{activity:{state:"ready",since:now}}); read.mockResolvedValue({entries:[said("answer","그것도 했습니다")],more:false});
    now += 61_000; await news(t); expect(told).toHaveBeenCalledTimes(2); expect(lastNews()).toMatch(/without a report on its task: "그것도 했습니다"/);
    done("new1","둘 다 했습니다"); await news(t); expect(lastNews()).toContain("둘 다 했습니다");
});

it("hears of a silent end also if the user looked at the thread, and does not wake main twice when seen() preserves since (R2 M2)", async () => {
    const t = withMain(); await work1(t);
    const turnEnded = now;
    Object.assign(sessions[1],{activity:{state:"ready",since:turnEnded}});
    now += 61_000; await news(t);
    expect(told).toHaveBeenCalledTimes(1);
    expect(lastNews()).toMatch(/without a report/);
    // Looking at the finished thread transitions ready -> idle while keeping the turn-end timestamp `since`.
    Object.assign(sessions[1],{activity:{state:"idle",since:turnEnded}});
    now += 61_000; await news(t);
    expect(told).toHaveBeenCalledTimes(1);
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
function feature(shared: {sessions: ListedSession[]; begins: string[]}) {
    const context = {projects:{list:() => [{id:project,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => context.projects.list()},report,
        services:{tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:shared.sessions.find(s => s.id === id)?.state === "running",asks:false,tasks:[]}))},environments:{standard:() => ({environment:"local",profile:"default"})},delegation:{registry:() => ports().registry(project),asks:() => undefined,said:() => undefined}},events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:shared.sessions}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async ({requestId}: {requestId: string}) => {
            const known = shared.sessions.find(s => (s as {requestId?: string}).requestId === requestId);
            if (known) throw new Error("Another session has this request.");
            const id = "s" + shared.begins.push(requestId); shared.sessions.push({...session(id),requestId} as never); return {id};
        }}} as unknown as FeatureContext;
    const made = createThreadFeature(context);
    return {made,say:async (requestId: string, text = "안녕") => await made.actions!.threadSay.run({project,tool:"claude",text,requestId} as never) as {session: string}};
}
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
    expect(wordsOf({entries:[said("user",withFiles("고쳐 줘" + howToReport.main,[]))],unanswered:true})).toEqual({said:"고쳐 줘",saidBy:"main",unanswered:true});
    expect(wordsOf({entries:[said("user","내가 한 말")],unanswered:true})).toEqual({said:"내가 한 말",unanswered:true});
});

it("keeps empty exited non-main and delegated threads marked empty while hiding abandoned empty main sessions and still reporting delegated ends", async () => {
    const t = withMain();
    session("empty-main-abandoned",{title:"메인 대화",state:"exited"});
    session("empty-thread",{title:"신뢰 질문에서 끝남",state:"exited"});
    session("spoken-thread",{title:"말한 스레드",state:"exited"}); talks.set("spoken-thread","t-spoken"); past = [talk("t-spoken")];
    await t.start(project,"main",{title:"위임 스레드",task:"일",tool:"claude",requestId:"r-empty"});
    // Exits before any conversation starts (e.g., trust exit).
    sessions.find(s => s.id === "new1")!.state = "exited";
    const before = await t.read(project);
    expect("empty" in (before.main ?? {}) ? (before.main as {empty?: true}).empty : undefined).toBeUndefined();
    expect(before.threads.map(th => [th.id,th.empty ?? false]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))))
        .toEqual([["empty-thread",true],["new1",true],["t-spoken",false]]);
    const indexed = await t.index(project,{});
    expect(indexed.threads.find(th => th.id === "empty-thread")).toMatchObject({cannot_go_on:true});
    await expect(t.message(project,"main","empty-thread","이어서","m-empty")).rejects.toMatchObject({code:"unsupported"});
    // Delegated empty thread still reports to main that it ended without a report.
    await news(t);
    expect(told).toHaveBeenCalledOnce();
    expect(lastNews()).toMatch(/ended without a report/);
    // Now main itself exits without ever having a conversation.
    sessions[0].state = "exited";
    const after = await t.read(project);
    expect(after.main).toMatchObject({session:"main",runs:false,empty:true});
    // threadSay on an empty thread rejects cleanly with conversation-unknown.
    const {made} = feature({sessions,begins:[]});
    await expect(made.actions!.threadSay.run({project,thread:"empty-thread",text:"다시",requestId:randomUUID()} as never))
        .rejects.toMatchObject({code:"conversation-unknown"});

    // R4 L1: empty exited session older than 7 days stays resting (not done) and index reports "ended without starting".
    const oldEmpty = session("old-empty",{title:"한 달 전 빈 세션",state:"exited",createdAt:now - 30 * 86400000});
    oldEmpty.closed = undefined;
    const oldRead = await t.read(project);
    expect(oldRead.threads.find(th => th.id === "old-empty")).toMatchObject({state:"resting",empty:true});
    const oldIdx = await t.index(project,{});
    expect(oldIdx.threads.find(th => th.id === "old-empty")).toMatchObject({state:"ended without starting",cannot_go_on:true});

    // R4 L2: existing note with told="ended|" does NOT re-notify main once after update (when standing produces "ended|||").
    told.mockClear();
    threadStore(project).update(s => {
        const note = s.notes.find(n => n.work?.session === "new1");
        if (note?.work) { delete note.work.news; note.work.told = "ended|"; }
    });
    sessions[0].state = "running";
    await news(t);
    expect(told).not.toHaveBeenCalled();

    // R4 L16: forgotten main-created thread keeps its note title instead of reverting to CLI's "할 일: ...".
    const pid16 = randomUUID();
    const past16 = [talk("t-forgotten",{title:"할 일: 장바구니",at:now - 1000})];
    const t16 = createThreads({...ports(),list:async () => [],past:async () => ({incomplete:false,talks:past16})});
    threadStore(pid16).update(s => { s.notes.push({key:"t-forgotten",byMain:true,title:"장바구니"}); });
    const r16 = await t16.read(pid16);
    expect(r16.threads[0]).toMatchObject({id:"t-forgotten",title:"장바구니",byMain:true});
    expect(r16.threads[0].startedAs).toBeUndefined();
});

it("preserves a recorded Codex main conversation when its reopened session exits before its first turn (H2)", async () => {
    const makeCtx = (list: ListedSession[], pastFolders: unknown[], started: unknown[], incomplete = false) => {
        const ctx = {
            projects:{list:() => [{id:project,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
            report,
            services:{
                accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
                tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
                environments:{standard:() => ({environment:"local",profile:"default"})},
                delegation:{registry:() => ports().registry(project),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
            },
            events:{publish() {},subscribe:() => () => undefined},
            sessions:{list:async () => ({sessions:list}),pastFolders:async () => ({incomplete,folders:pastFolders}),start:async (req: unknown) => { started.push(req); return {id:"s-next"}; }},
        } as unknown as FeatureContext;
        return createThreadFeature(ctx);
    };

    // Case (a): s1 (with X) still listed, newer s2 exited without conversation -> rolls back to s1, drops s2, resumes X with Codex.
    const s1 = {id:"s1",title:"메인 대화",state:"exited",source:"ccc",createdAt:100,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const s2 = {id:"s2",title:"메인 대화",state:"exited",source:"ccc",createdAt:200,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    talks.set("s1","conv-X");
    threadStore(project).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-X",since:200}; });
    const startedA: unknown[] = [], featA = makeCtx([s1,s2],[{path:"/w/p",project,checkout:"c1",talks:[{id:"conv-X",at:100,runtime:"codex",environment:"local",profile:"default"}]}],startedA);
    const readA = await featA.actions!.threadRead.run({project} as never) as {main?: Record<string,unknown>; threads: {id: string}[]};
    expect(readA.main).toMatchObject({session:"s1",conversation:"conv-X",tool:"codex",runs:false});
    expect(readA.main?.empty).toBeUndefined();
    expect(readA.main?.gone).toBeUndefined();
    expect(readA.threads.map(th => th.id)).toEqual([]);
    await featA.actions!.threadSay.run({project,text:"이어서",requestId:randomUUID()} as never);
    expect(startedA[0]).toMatchObject({runtime:"codex",resumeOf:"s1"});

    // Case (b): s1 gone, s2 exited without conversation, conv-X in past.talks -> returns main.talk, resumes X with Codex.
    talks.clear();
    threadStore(project).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-X",since:200}; });
    const startedB: unknown[] = [], featB = makeCtx([s2],[{path:"/w/p",project,checkout:"c1",talks:[{id:"conv-X",at:100,runtime:"codex",environment:"local",profile:"default"}]}],startedB);
    const readB = await featB.actions!.threadRead.run({project} as never) as {main?: Record<string,unknown>};
    expect(readB.main).toMatchObject({talk:{id:"conv-X",runtime:"codex"},tool:"codex",runs:false});
    expect(readB.main?.empty).toBeUndefined();
    await featB.actions!.threadSay.run({project,text:"이어서",requestId:randomUUID()} as never);
    expect(startedB[0]).toMatchObject({runtime:"codex",conversation:"conv-X"});

    // Case (c): s1 gone, s2 exited without conversation, past.talks incomplete (Docker stopped) -> keeps conversation X, NOT empty/gone, starts with conversation: "conv-X" (NOT resumeOf: "s2").
    threadStore(project).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-X",since:200}; });
    const startedC: unknown[] = [], featC = makeCtx([s2],[],startedC,true);
    const readC = await featC.actions!.threadRead.run({project} as never) as {main?: Record<string,unknown>};
    expect(readC.main).toMatchObject({session:"s2",conversation:"conv-X",tool:"codex",runs:false});
    expect(readC.main?.empty).toBeUndefined();
    expect(readC.main?.gone).toBeUndefined();
    await featC.actions!.threadSay.run({project,text:"이어서",requestId:randomUUID()} as never);
    expect(startedC[0]).toMatchObject({runtime:"codex",conversation:"conv-X"});
    expect((startedC[0] as Record<string,unknown>).resumeOf).toBeUndefined();

    // Case (d, R4 M1): CLI conversation file deleted (complete pastFolders empty, file absent on disk) -> main.gone:true, same-tool (explicit & omitted) threadSay fails with conversation-gone without spawning, threadReset clears main without listing dead session, and fresh start clears reset!
    threadStore(project).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-deleted",since:200}; });
    const startedD: unknown[] = [], featD = makeCtx([s2],[],startedD,false);
    const readD = await featD.actions!.threadRead.run({project} as never) as {main?: Record<string,unknown>; threads: {id: string}[]};
    expect(readD.main).toMatchObject({session:"s2",conversation:"conv-deleted",tool:"codex",runs:false,gone:true});
    await expect(featD.actions!.threadSay.run({project,tool:"codex",main:"conv-deleted",text:"이어서",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-gone"});
    await expect(featD.actions!.threadSay.run({project,main:"conv-deleted",text:"기본도구",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-gone"});
    expect(startedD).toHaveLength(0);
    // Switching AI on a gone main starts fresh cleanly.
    await featD.actions!.threadSay.run({project,tool:"claude",main:"conv-deleted",text:"클로드로 새로",requestId:randomUUID()} as never);
    expect(startedD[0]).toMatchObject({runtime:"claude"});
    expect((startedD[0] as Record<string,unknown>).conversation).toBeUndefined();
    // Resetting a gone main via threadReset persists reset:true, hides it from main AND threads, then allows fresh same-AI start clearing reset.
    threadStore(project).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-deleted",since:200}; });
    await featD.actions!.threadReset.run({project,main:"conv-deleted"} as never);
    expect(threadStore(project).read().main?.reset).toBe(true);
    const afterReset = await featD.actions!.threadRead.run({project} as never) as {main?: Record<string,unknown>; threads: {id: string}[]};
    expect(afterReset.main).toBeUndefined();
    expect(afterReset.threads).toEqual([]);
    expect(threadStore(project).read().main?.reset).toBe(true);
    await featD.actions!.threadSay.run({project,tool:"codex",main:"",text:"새 코덱스",requestId:randomUUID()} as never);
    expect(startedD[1]).toMatchObject({runtime:"codex"});
    expect((startedD[1] as Record<string,unknown>).conversation).toBeUndefined();
    expect(threadStore(project).read().main?.reset).toBeUndefined();

    // Case (e, R4 M1 edge cases): kept.read fallback avoids false-positive gone when file exists outside past.talks or throws transient I/O error; resetMain also clears isMain/earlier.
    const pidE = randomUUID();
    let keptResult: Promise<{entries: never[]; more: boolean; unanswered: boolean} | undefined> = Promise.resolve({entries:[],more:false,unanswered:false});
    const threadsE = createThreads({
        ...ports(),
        list:async () => [s2],
        past:async () => ({incomplete:false,talks:[]}),
        kept:{read:async () => keptResult},
    });
    threadStore(pidE).update(state => { state.main = {session:"s2",tool:"codex",conversation:"conv-older",since:200}; });
    const goneOf = (r: Awaited<ReturnType<typeof threadsE.read>>) => r.main && "gone" in r.main ? r.main.gone : undefined;
    expect(goneOf(await threadsE.read(pidE))).toBeUndefined();
    keptResult = Promise.reject(Object.assign(new Error("EACCES"),{code:"EACCES"}));
    expect(goneOf(await threadsE.read(pidE))).toBeUndefined();
    keptResult = Promise.resolve(undefined);
    expect(goneOf(await threadsE.read(pidE))).toBe(true);
    expect(threadsE.isMain(pidE,"s2")).toBe(true);
    threadsE.resetMain(pidE);
    expect(threadsE.isMain(pidE,"s2")).toBe(false);
    expect(await threadsE.earlier(pidE)).toBeUndefined();
    expect(await threadsE.read(pidE)).toMatchObject({main:undefined,threads:[]});
});

it("refuses stale two-window threadSay with main-changed while allowing matching main and same-tool back-to-back sends (H4)", async () => {
    const pid = randomUUID(), started: unknown[] = [], saidIn: unknown[] = [];
    const s2 = {id:"s2",title:"메인 대화",state:"running",source:"ccc",createdAt:200,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    talks.set("s2","C2");
    threadStore(pid).update(state => { state.main = {session:"s2",tool:"codex",conversation:"C2",since:200}; });
    const ctx = {
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:(...args: unknown[]) => { saidIn.push(args); }})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:[s2]}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async (req: unknown) => { started.push(req); return {id:"s3"}; }},
    } as unknown as FeatureContext;
    const made = createThreadFeature(ctx);
    const runSay = (input: object) => made.actions!.threadSay.run(made.actions!.threadSay.input.parse({project:pid,text:"안녕",requestId:randomUUID(),...input}) as never);

    // Stale expectedMain without tool -> rejected with main-changed, never enters C2.
    await expect(runSay({main:"C1"})).rejects.toMatchObject({code:"main-changed"});
    // Stale expectedMain with different tool -> rejected with main-changed, never replaces C2.
    await expect(runSay({main:"C1",tool:"claude"})).rejects.toMatchObject({code:"main-changed"});
    await expect(runSay({main:"",tool:"claude"})).rejects.toMatchObject({code:"main-changed"});
    expect([started.length,saidIn.length]).toEqual([0,0]);

    // Matching session ID (s2) even after s2 learned C2 -> enters s2.
    await expect(runSay({main:"s2"})).resolves.toMatchObject({session:"s2"});
    expect(saidIn).toHaveLength(1);
    // 4-M2: /clear in running s2 changes conversation C2 -> C3; sending main:"C2" + mainSession:"s2" still enters s2!
    talks.set("s2","C3");
    await expect(runSay({main:"C2",mainSession:"s2",tool:"codex",client:"winA"})).resolves.toMatchObject({session:"s2"});
    expect(saidIn).toHaveLength(2);
    // 4-M3: another window (different/missing client) with stale main:"" or main:"C1" even with SAME tool:"codex" -> rejected!
    await expect(runSay({main:"",tool:"codex",client:"winB"})).rejects.toMatchObject({code:"main-changed"});
    await expect(runSay({main:"C1",tool:"codex",client:"winB"})).rejects.toMatchObject({code:"main-changed"});
    // 4-M4 + R5 L1: pre-update page without main sending a different tool -> rejected with page-outdated reload guidance!
    await expect(runSay({tool:"claude"})).rejects.toMatchObject({code:"page-outdated",message:expect.stringContaining("새로고침")});
    expect(saidIn).toHaveLength(2);
    // Explicit tool switch matching current main C3 (or running s2) from winA -> opens Claude s3, and quick 2nd message from SAME winA enters s3 while winB is rejected!
    let liveSessions: ListedSession[] = [s2];
    (ctx.sessions as unknown as {list: () => Promise<{sessions: ListedSession[]}>}).list = async () => ({sessions:liveSessions});
    (ctx.sessions as unknown as {start: (req: unknown) => Promise<{id: string}>}).start = async (req: unknown) => {
        started.push(req);
        const s3 = {id:"s3",title:"메인 대화",state:"running",source:"ccc",createdAt:300,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
        liveSessions = [s2,s3];
        talks.set("s3","C4");
        return {id:"s3"};
    };
    await expect(runSay({main:"C3",tool:"claude",client:"winA"})).resolves.toMatchObject({session:"s3"});
    expect(started[0]).toMatchObject({runtime:"claude"});
    await expect(runSay({main:"C3",tool:"claude",client:"winA"})).resolves.toMatchObject({session:"s3"});
    expect(saidIn).toHaveLength(3);
    // Same window with a DIFFERENT expectedMain (`from` mismatch) or a different client is rejected.
    await expect(runSay({main:"C1",tool:"claude",client:"winA"})).rejects.toMatchObject({code:"main-changed"});
    await expect(runSay({main:"C3",tool:"claude",client:"winB"})).rejects.toMatchObject({code:"main-changed"});
    // 4-M3(c): when shown main is gone (no main on server), sending stale expectedMain:"C4" -> rejected with main-changed!
    liveSessions = [];
    threadStore(pid).update(state => { delete state.main; });
    await expect(runSay({main:"C4",tool:"claude",client:"winA"})).rejects.toMatchObject({code:"main-changed"});
    // 4-M2 once s2 exited: mainSession no longer bypasses conversation mismatch!
    const s2Dead = {...s2,state:"exited"} as ListedSession;
    liveSessions = [s2Dead];
    talks.set("s2","C3");
    threadStore(pid).update(state => { state.main = {session:"s2",tool:"codex",conversation:"C3",since:200}; });
    await expect(runSay({main:"C2",mainSession:"s2",tool:"codex",client:"winA"})).rejects.toMatchObject({code:"main-changed"});
    // 4-H1 server fallback: empty Codex main with omitted tool uses "codex".
    const sEmpty = {id:"s-empty",title:"메인 대화",state:"exited",source:"ccc",createdAt:400,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    liveSessions = [sEmpty];
    threadStore(pid).update(state => { state.main = {session:"s-empty",tool:"codex",since:400}; });
    await expect(runSay({main:""})).resolves.toMatchObject({session:"s3"});
    expect(started.at(-1)).toMatchObject({runtime:"codex"});
    // Dead-session openedBy retry keeps same-window continuity (openerFrom) when retrying the empty main session.
    const retryReq = randomUUID();
    const deadOwned = {id:"s-dead-own",title:"메인 대화",state:"exited",source:"ccc",requestId:retryReq,createdAt:500,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    liveSessions = [deadOwned];
    threadStore(pid).update(state => { state.main = {session:"s-dead-own",tool:"codex",since:500}; });
    await expect(runSay({main:"C-old",tool:"codex",client:"winC",requestId:retryReq})).resolves.toMatchObject({session:"s3"});
    // Follow-up from winC with the same `from: "C-old"` enters s3 (sameWindow preserved across dead-session retry!).
    await expect(runSay({main:"C-old",tool:"codex",client:"winC"})).resolves.toMatchObject({session:"s3"});
});

it("uses the existing Codex main conversation when threadSay omits tool, and allows Codex slash prompts", async () => {
    const started: unknown[] = [];
    const shared = {sessions:[{...session("m1"),refs:{runtime:"codex",environment:"local",profile:"default"}}],begins:[] as string[]};
    threadStore(project).update(state => { state.main = {session:"m1",tool:"codex",since:now}; });
    const saidIn: unknown[] = [];
    const context = {projects:{list:() => [{id:project,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => context.projects.list()},report,
        services:{tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(project),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:(...args: unknown[]) => { saidIn.push(args); }})}},
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:shared.sessions}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async (req: unknown) => { started.push(req); return {id:"s2"}; }}} as unknown as FeatureContext;
    const made = createThreadFeature(context);
    const result = await made.actions!.threadSay.run({project,text:"/compact",requestId:randomUUID()} as never);
    expect(result).toEqual({session:"m1",project});
    expect(started).toEqual([]);
    expect(saidIn).toHaveLength(1);
    // Retrying with the same requestId after a session was already created preserves the session's actual runtime (matching pre-request main "m1").
    const rid = randomUUID();
    shared.sessions.push({...session("m2",{createdAt:now}),requestId:rid,refs:{runtime:"claude",environment:"local",profile:"default"}} as typeof shared.sessions[number]);
    await made.actions!.threadSay.run({project,tool:"codex",main:"m1",text:"다시",requestId:rid} as never);
    expect(threadStore(project).read().main).toMatchObject({session:"m2",tool:"claude"});
});

it("rejects conversation-open before connecting folders and enters worktree main sessions under their sub-project", async () => {
    const subProject = randomUUID();
    const openSpy = vi.fn(), connectSpy = vi.fn(), saidProjects: string[] = [];
    const subSession = {...session("mw"),project:subProject,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c2"}};
    threadStore(project).update(state => { state.main = {session:"mw",tool:"claude",since:now}; });
    const allProjects = [
        {id:project,name:"home",archived:false,checkouts:[{id:"c1",path:"/w/home",state:"ready"}]},
        {id:subProject,name:"wt",archived:false,checkouts:[{id:"c2",path:"/w/wt",origin:"/w/home",state:"ready"}]},
    ];
    const context = {
        projects:{list:() => allProjects,shown:() => allProjects,open:openSpy,connect:connectSpy},
        report,
        services:{
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{
                registry:() => ports().registry(project),
                asks:() => undefined,
                said:(of: string) => ({read:() => ({listens:true}),say:() => { saidProjects.push(of); }}),
            },
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{
            list:async (of: string) => ({sessions:of === subProject ? [subSession] : []}),
            pastFolders:async () => ({incomplete:false,folders:[{
                path:"/w/extra",origin:"/w/home",inner:true,
                talks:[{id:"open-t",runtime:"claude",environment:"local",profile:"default",at:now,open:true}],
            }]}),
            start:async () => ({id:"s-new"}),
        },
    } as unknown as FeatureContext;
    const made = createThreadFeature(context);
    await expect(made.actions!.threadSay.run({project,thread:"open-t",text:"말",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-open"});
    expect(openSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();

    const result = await made.actions!.threadSay.run({project,text:"계속",requestId:randomUUID()} as never);
    expect(result).toEqual({session:"mw",project:subProject});
    expect(saidProjects).toEqual([subProject]);
});

it("migrates v6 thread store files to v7 with a .v6 backup and preserves reset (R5 L4)", async () => {
    const t = withMain();
    const store = threadStore(project), path = store.path();
    const v6 = {
        version:6,
        content:{
            main:{session:"main",tool:"claude",conversation:"c1",since:now - day},
            turns:2,
            most:4,
            notes:[{key:"k1",byMain:true,title:"장바구니"}],
            decisions:[{id:"d1",topic:"구조",text:"단순하게",by:"main",at:now}],
            heard:{h1:"done"},
        },
    };
    writeFileSync(path,JSON.stringify(v6));
    expect(store.read()).toMatchObject(v6.content);
    t.resetMain(project);
    const saved = JSON.parse(readFileSync(path,"utf8")) as {version: number; content: {main?: {reset?: boolean}; turns: number; most: number; notes: unknown[]; decisions: unknown[]; heard: Record<string,string>}};
    expect(saved.version).toBe(8);
    expect(saved.content.main).toMatchObject({session:"main",tool:"claude",conversation:"c1",reset:true});
    expect(saved.content).toMatchObject({turns:2,most:4,notes:v6.content.notes,decisions:v6.content.decisions,heard:v6.content.heard});
    const backup = JSON.parse(readFileSync(path + ".v6","utf8"));
    expect(backup).toEqual(v6);
    expect(store.read().main?.reset).toBe(true);
});

it("allows retrying a dead own main session after switching AI, while rejecting when another window changed main (R5 M2)", async () => {
    const pid = randomUUID(), started: unknown[] = [];
    const retryReq = randomUUID();
    // Resting Claude main conversation "C-claude" resumed by s-dead (for retryReq) which exited before taking "- 목록 하나".
    const deadOwn = {id:"s-dead",title:"메인 대화",state:"exited",source:"ccc",requestId:retryReq,createdAt:100,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    let liveSessions: ListedSession[] = [deadOwn];
    threadStore(pid).update(state => { state.main = {session:"s-dead",tool:"claude",conversation:"C-claude",since:100}; });
    const ctx = {
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
        report,
        services:{
            accounts:{conversationsOf:() => new Map()},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:false,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:false}),say:() => undefined})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{
            list:async () => ({sessions:liveSessions}),
            pastFolders:async () => ({incomplete:false,folders:[{path:"/w/p",project:pid,checkout:"c1",talks:[talk("C-claude",{runtime:"claude"})]}]}),
            start:async (req: unknown) => {
                started.push(req);
                const next = {id:"s-codex",title:"메인 대화",state:"running",source:"ccc",createdAt:200,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
                liveSessions = [deadOwn,next];
                return {id:"s-codex"};
            },
        },
    } as unknown as FeatureContext;
    const made = createThreadFeature(ctx);
    const runSay = (input: object) => made.actions!.threadSay.run(made.actions!.threadSay.input.parse({project:pid,text:"- 목록 하나",...input}) as never);

    // Dead own main session (with active resting conversation C-claude -> hasMain === true!) retried after switching AI to Codex -> succeeds cleanly!
    await expect(runSay({tool:"codex",main:"C-claude",client:"winA",requestId:retryReq})).resolves.toMatchObject({session:"s-codex"});
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({runtime:"codex"});

    // Counter-case: another window already replaced main with a different session -> stale retry MUST be rejected with main-changed!
    const otherReq = randomUUID();
    const deadOld = {id:"s-old",title:"메인 대화",state:"exited",source:"ccc",requestId:otherReq,createdAt:150,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const otherRunning = {id:"s-other",title:"메인 대화",state:"running",source:"ccc",createdAt:300,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    liveSessions = [deadOld,otherRunning];
    threadStore(pid).update(state => { state.main = {session:"s-other",tool:"claude",conversation:"C-other",since:300}; });
    await expect(runSay({tool:"codex",main:"s-old",client:"winB",requestId:otherReq})).rejects.toMatchObject({code:"main-changed"});
    expect(started).toHaveLength(1);
});

it("refuses stale or live threadReset and serializes threadReset behind in-flight threadSay (R5 M3)", async () => {
    const pid = randomUUID();
    const sGone = {id:"s-gone",title:"메인 대화",state:"exited",source:"ccc",createdAt:100,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const sLive = {id:"s-live",title:"메인 대화",state:"running",source:"ccc",createdAt:200,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    let liveSessions: ListedSession[] = [sGone,sLive];
    let releaseStart: (() => void) | undefined;
    const order: string[] = [];
    threadStore(pid).update(state => { state.main = {session:"s-live",tool:"claude",conversation:"C-live",since:200}; });
    const ctx = {
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => id === "s-live" ? [[id,"C-live"]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:id === "s-live",asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{
            list:async () => ({sessions:liveSessions}),
            pastFolders:async () => ({incomplete:false,folders:[]}),
            start:async () => {
                order.push("start:begin");
                await new Promise<void>(done => { releaseStart = done; });
                order.push("start:end");
                liveSessions = [sGone,sLive];
                return {id:"s-live"};
            },
        },
    } as unknown as FeatureContext;
    const made = createThreadFeature(ctx);

    // Behind-window B sends threadReset with old gone main while window A already has s-live -> refused with main-changed, s-live stays intact!
    await expect(made.actions!.threadReset.run(made.actions!.threadReset.input.parse({project:pid,main:"C-gone"}) as never)).rejects.toMatchObject({code:"main-changed"});
    expect(threadStore(pid).read().main?.session).toBe("s-live");
    expect(threadStore(pid).read().main?.reset).toBeUndefined();

    // threadReset matching a LIVE (not gone) main -> refused with main-changed!
    await expect(made.actions!.threadReset.run(made.actions!.threadReset.input.parse({project:pid,main:"C-live"}) as never)).rejects.toMatchObject({code:"main-changed"});
    expect(threadStore(pid).read().main?.reset).toBeUndefined();

    // Queued behind in-flight threadSay: window A switches AI from gone s-gone to Claude while window B clicks threadReset(C-gone).
    liveSessions = [sGone];
    threadStore(pid).update(state => { state.main = {session:"s-gone",tool:"codex",conversation:"C-gone",since:100}; });
    const sayDone = made.actions!.threadSay.run(made.actions!.threadSay.input.parse({project:pid,tool:"claude",main:"C-gone",text:"새로",requestId:randomUUID()}) as never);
    await vi.waitFor(() => { expect(releaseStart).toBeDefined(); });
    const resetDone = (made.actions!.threadReset.run(made.actions!.threadReset.input.parse({project:pid,main:"C-gone"}) as never) as Promise<unknown>).then(() => { order.push("reset:ok"); },(e: unknown) => { order.push("reset:" + (e as {code?: string}).code); });
    releaseStart!();
    await Promise.all([sayDone,resetDone]);
    expect(order).toEqual(["start:begin","start:end","reset:main-changed"]);
    expect(threadStore(pid).read().main).toMatchObject({session:"s-live",tool:"claude"});
    expect(threadStore(pid).read().main?.reset).toBeUndefined();
});

it("marks threads with missing conversation files as gone and never resurrects abandoned gone mains as threads (R5 M4)", async () => {
    const pid = randomUUID();
    const sAbandoned = {id:"s-abandoned",title:"메인 대화",state:"exited",source:"ccc",createdAt:100,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const sNewMain = {id:"s-new-main",title:"메인 대화",state:"running",source:"ccc",createdAt:300,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const sGoneThread = {id:"s-gone-thread",title:"사라진 스레드",state:"exited",source:"ccc",createdAt:200,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    talks.set("s-abandoned","conv-abandoned");
    talks.set("s-new-main","conv-new");
    talks.set("s-gone-thread","conv-gone-thread");

    let incomplete = false;
    let keptImpl: (id: string) => Promise<{entries: TalkEntry[]; more: boolean; unanswered: boolean} | undefined> = async () => undefined;
    const t = createThreads({
        ...ports(),
        list:async () => [sAbandoned,sNewMain,sGoneThread],
        past:async () => ({incomplete,talks:[talk("conv-new")]}),
        kept:{read:async (_p,id) => keptImpl(id)},
    });
    t.setMain(pid,"s-new-main","claude");

    // Abandoned gone main session is hidden; non-main gone thread is marked gone:true (not done), uncontinuable in index & message.
    const r = await t.read(pid);
    expect(r.threads.map(th => th.id)).toEqual(["conv-gone-thread"]);
    expect(r.threads[0]).toMatchObject({id:"conv-gone-thread",gone:true,state:"resting"});
    const idx = await t.index(pid,{});
    expect(idx.threads).toMatchObject([{id:"conv-gone-thread",state:"conversation file missing",cannot_go_on:true}]);
    await expect(t.message(pid,"s-new-main","conv-gone-thread","계속","m-gone")).rejects.toMatchObject({code:"unsupported"});

    // threadSay on a gone non-main thread rejects with conversation-gone without spawning.
    const started: unknown[] = [];
    const ctx = {
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:id === "s-new-main",asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:[sAbandoned,sNewMain,sGoneThread]}),pastFolders:async () => ({incomplete:false,folders:[{path:"/w/p",project:pid,checkout:"c1",talks:[talk("conv-new")]}]}),start:async (req: unknown) => { started.push(req); return {id:"s-x"}; }},
    } as unknown as FeatureContext;
    const made = createThreadFeature(ctx);
    await expect(made.actions!.threadSay.run({project:pid,thread:"conv-gone-thread",text:"안녕",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-gone"});
    expect(started).toHaveLength(0);

    // Counter-cases: incomplete past, readable via kept.read, or transient I/O error on kept.read MUST NOT mark thread as gone!
    incomplete = true;
    expect((await t.read(pid)).threads.find(th => th.id === "conv-gone-thread")?.gone).toBeUndefined();
    incomplete = false;
    keptImpl = async () => ({entries:[said("user","안녕")],more:false,unanswered:false});
    expect((await t.read(pid)).threads.find(th => th.id === "conv-gone-thread")?.gone).toBeUndefined();
    keptImpl = async () => { throw Object.assign(new Error("EACCES"),{code:"EACCES"}); };
    expect((await t.read(pid)).threads.find(th => th.id === "conv-gone-thread")?.gone).toBeUndefined();

    // P3A-14: finish() rejects marking gone and empty threads done with ThreadError("invalid"), while unmarking a previously-done gone thread and marking normal resting threads still succeed.
    keptImpl = async () => ({entries:[],more:false,unanswered:false});
    await expect(t.finish(pid,"conv-gone-thread",true)).resolves.toBeUndefined();
    expect((await t.read(pid)).threads.find(th => th.id === "conv-gone-thread")?.state).toBe("done");
    keptImpl = async () => undefined;
    await expect(t.finish(pid,"conv-gone-thread",false)).resolves.toBeUndefined();
    await expect(t.finish(pid,"conv-gone-thread",true)).rejects.toMatchObject({code:"invalid"});
    // Restore conversation readability to prove the unmark (false) actually persisted in store:
    keptImpl = async () => ({entries:[],more:false,unanswered:false});
    expect((await t.read(pid)).threads.find(th => th.id === "conv-gone-thread")?.state).not.toBe("done");
    keptImpl = async () => undefined;
    const sEmpty = {id:"s-empty-p3a14",title:"빈 세션",state:"exited",source:"ccc",createdAt:250,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const t2 = createThreads({
        ...ports(),
        list:async () => [sNewMain,sEmpty],
        past:async () => ({incomplete:false,talks:[talk("conv-new"),talk("conv-ok")]}),
        kept:{read:async () => undefined},
    });
    t2.setMain(pid,"s-new-main","claude");
    await expect(t2.finish(pid,"s-empty-p3a14",true)).rejects.toMatchObject({code:"invalid"});
    await expect(t2.finish(pid,"conv-ok",true)).resolves.toBeUndefined();
});

it("does not clobber a moved-on main conversation when resending an older requestId after server restart (R5 L3)", async () => {
    const pid = randomUUID(), rid = randomUUID();
    const s1 = {id:"s1",title:"메인 대화",state:"running",source:"ccc",requestId:rid,createdAt:100,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const s2 = {id:"s2",title:"메인 대화",state:"running",source:"ccc",createdAt:200,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    talks.set("s1","C1");
    talks.set("s2","C2");
    threadStore(pid).update(state => { state.main = {session:"s2",tool:"codex",conversation:"C2",since:200}; });
    const makeFeat = () => {
        const ctx = {
            projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => ctx.projects.list()},
            report,
            services:{
                accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
                tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
                environments:{standard:() => ({environment:"local",profile:"default"})},
                delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
            },
            events:{publish() {},subscribe:() => () => undefined},
            sessions:{list:async () => ({sessions:[s1,s2]}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async () => ({id:"s3"})},
        } as unknown as FeatureContext;
        return createThreadFeature(ctx);
    };
    // Simulated server restart: fresh feature instance, resend rid without main and with stale main -> returns s1 without overwriting main s2!
    const restarted = makeFeat();
    await expect(restarted.actions!.threadSay.run({project:pid,tool:"claude",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main?.session).toBe("s2");
    await expect(restarted.actions!.threadSay.run({project:pid,tool:"claude",main:"",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main?.session).toBe("s2");
    await expect(restarted.actions!.threadSay.run({project:pid,tool:"claude",main:"C0",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main?.session).toBe("s2");

    // Reset main: retrying abandoned s1 after restart MUST NOT resurrect s1 or clear reset!
    threadStore(pid).update(state => { state.main = {session:"s1",tool:"claude",conversation:"C1",since:300,reset:true}; });
    const afterReset = makeFeat();
    await expect(afterReset.actions!.threadSay.run({project:pid,tool:"claude",main:"",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main).toMatchObject({session:"s1",reset:true});

    // Past talk main (no running session, talk.at = 200 > s1.createdAt = 100): retrying s1 MUST NOT clobber the newer talk main!
    threadStore(pid).update(state => { state.main = {session:"old-exited",tool:"codex",conversation:"C2",since:200}; });
    const withPast = createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{
            list:async () => ({sessions:[s1]}),
            pastFolders:async () => ({incomplete:false,folders:[{project:pid,checkout:"c1",path:"/w/p",talks:[{id:"C2",at:200,title:"C2",runtime:"codex",environment:"local",profile:"default",checkout:"c1"}]}]}),
            start:async () => ({id:"s3"}),
        },
    } as unknown as FeatureContext);
    await expect(withPast.actions!.threadSay.run({project:pid,tool:"claude",main:"C2",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main?.conversation).toBe("C2");
    expect(threadStore(pid).read().main?.session).toBe("old-exited");

    // Newer empty main (createdAt 200 > s1.createdAt 100): retrying older s1 MUST NOT overwrite it!
    const sEmpty = {id:"sEmpty",title:"메인 대화",state:"exited",source:"ccc",createdAt:200,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    threadStore(pid).update(state => { state.main = {session:"sEmpty",tool:"codex",since:200}; });
    const withEmpty = createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:[s1,sEmpty]}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async () => ({id:"s3"})},
    } as unknown as FeatureContext);
    await expect(withEmpty.actions!.threadSay.run({project:pid,tool:"claude",main:"",text:"다시",requestId:rid} as never)).resolves.toEqual({session:"s1",project:pid});
    expect(threadStore(pid).read().main?.session).toBe("sEmpty");
});

it("uses the worktree sub-project delegation registry for worktree main sessions across follow, read, wakes, decide, and v7->v8 migration (P4B-12)", async () => {
    const homeProj = randomUUID(), subProj = randomUUID();
    // 1) v7 store migrates cleanly to v8 with .v7 backup and persists main.project:
    const store = threadStore(homeProj), path = store.path();
    const v7 = {
        version:7,
        content:{
            main:{session:"mw",tool:"claude",conversation:"c-mw",since:now - day},
            turns:0,
            most:3,
            notes:[],
            decisions:[],
            heard:{},
        },
    };
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,JSON.stringify(v7));
    expect(store.read()).toMatchObject(v7.content);

    let subWrote = now + 500;
    const homeTells: string[] = [], subTells: string[] = [];
    const makeReg = (tells: string[], wroteAt: () => number | undefined) => ({
        prompted:() => now,
        wrote:() => wroteAt(),
        askedByUser:() => false,
        mayLeaveTo:() => true,
        letLeaveTo() {},
        instruct() {},
        tell:(_id: string, text: string) => { tells.push(text); },
        reached:() => "received" as const,
        notifications:() => [],
    });
    const homeReg = makeReg(homeTells,() => undefined);
    const subReg = makeReg(subTells,() => subWrote);
    const sessionsList: ListedSession[] = [
        {id:"mw",project:subProj,title:"메인 대화",source:"ccc",state:"running",createdAt:now - 1000,refs:{runtime:"claude",environment:"local",profile:"default"}},
        {id:"t1",project:homeProj,title:"스레드 1",source:"ccc",state:"exited",createdAt:now - 500,refs:{runtime:"claude",environment:"local",profile:"default"}},
    ];
    const t = createThreads({
        ...ports(),
        list:async () => sessionsList,
        past:async () => ({talks:[],incomplete:false}),
        conversations:() => new Map([["mw","c-mw"],["t1","c-t1"]]),
        work:async (p,all) => all.map(s => ({session:s.id,project:s.project ?? p,runs:s.state === "running",asks:false,tasks:[],begun:true})),
        registry:p => p === subProj ? subReg : p === homeProj ? homeReg : undefined,
        later:(_ms,run) => run(),
    });
    // Add thread work so follow() notifies worktree main:
    store.update(s => { s.notes.push({key:"c-t1",byMain:true,work:{session:"t1",at:now - 400}}); });
    const savedV8 = JSON.parse(readFileSync(path,"utf8")) as {version: number};
    expect(savedV8.version).toBe(8);
    expect(JSON.parse(readFileSync(path + ".v7","utf8"))).toEqual(v7);

    // read(homeProj) heals main.project=subProj and refills turns from subReg (not homeReg):
    const r = await t.read(homeProj);
    expect(r.turns).toBe(20);
    expect(store.read().main?.project).toBe(subProj);

    // wakes() with turns=0 refills from subReg via persisted main.project:
    store.update(s => { s.turns = 0; });
    subWrote = now + 900;
    expect(t.wakes(homeProj,"mw",[{id:"m1",from:"main"}])).toBe(true);

    // follow() notifies mw through subReg, NEVER homeReg:
    t.notice(homeProj);
    await new Promise(done => setTimeout(done,20));
    expect(subTells.length).toBeGreaterThanOrEqual(1);
    expect(homeTells.length).toBe(0);

    // decide() (2nd decision) notifies mw through subReg, NEVER homeReg:
    subTells.length = 0;
    t.decide(homeProj,"t1",() => true,{id:"d1",topic:"A",text:"one"});
    t.decide(homeProj,"t1",() => true,{id:"d2",topic:"B",text:"two"});
    expect(subTells.length).toBe(1);
    expect(homeTells.length).toBe(0);
});

it("skips enter() on running mode:'pipe' session when retrying threadSay with non-command-fitting text (P4B-13)", async () => {
    const pid = randomUUID(), rid = randomUUID();
    const pipeSession = {id:"ag-1",title:"Antigravity",state:"running",mode:"pipe",source:"ccc",requestId:rid,createdAt:Date.now(),refs:{runtime:"antigravity",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession;
    const saidRead = vi.fn(() => ({listens:false}));
    const saidSay = vi.fn();
    const feat = createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:() => new Map()},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:saidRead,say:saidSay})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{list:async () => ({sessions:[pipeSession]}),pastFolders:async () => ({incomplete:false,folders:[]}),start:async () => ({id:"never"})},
    } as unknown as FeatureContext);
    // Text starts with "-" so !fitsCommand(words) is true; pipe session must resolve immediately without touching said!
    await expect(feat.actions!.threadSay.run({project:pid,thread:"ag-1",text:"- 항목 하나",requestId:rid} as never)).resolves.toEqual({session:"ag-1",project:pid});
    expect(saidRead).not.toHaveBeenCalled();
    expect(saidSay).not.toHaveBeenCalled();
});

it("marks non-running main open externally and rejects same-tool threadSay with conversation-open while allowing tool switch (P5B-7)", async () => {
    const pid = randomUUID();
    let sessions: ListedSession[] = [
        {id:"m-dead",title:"메인 대화",state:"exited",source:"ccc",createdAt:100,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession,
    ];
    let talksMap = new Map<string,string>([["m-dead","conv-open"]]);
    let pastTalks: PastTalk[] = [{id:"conv-open",runtime:"codex",environment:"local",profile:"default",at:200,open:true}];
    const started: unknown[] = [], saidIn: unknown[] = [];
    threadStore(pid).update(state => { state.main = {session:"m-dead",tool:"codex",conversation:"conv-open",since:100}; });
    const feat = createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talksMap.has(id) ? [[id,talksMap.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:false,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:(...args: unknown[]) => { saidIn.push(args); }})},
        },
        events:{publish() {},subscribe:() => () => undefined},
        sessions:{
            list:async () => ({sessions}),
            pastFolders:async () => ({incomplete:false,folders:[{path:"/w/p",origin:"/w/p",inner:false,talks:pastTalks}]}),
            start:async (req: unknown) => { started.push(req); return {id:"s-switched"}; },
        },
    } as unknown as FeatureContext);
    const read1 = await feat.actions!.threadRead.run({project:pid} as never) as {main?: {open?: boolean; runs: boolean; tool: string}};
    expect(read1.main).toMatchObject({open:true,runs:false,tool:"codex"});
    await expect(feat.actions!.threadSay.run({project:pid,main:"conv-open",tool:"codex",text:"계속",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-open"});
    await expect(feat.actions!.threadSay.run({project:pid,main:"conv-open",text:"계속",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-open"});
    expect(started).toHaveLength(0);

    // Past-talk-only main (session gone) with open:true also propagates open:true and blocks same-tool say:
    sessions = [];
    talksMap = new Map();
    const read2 = await feat.actions!.threadRead.run({project:pid} as never) as {main?: {open?: boolean; runs: boolean; talk?: {id: string}}};
    expect(read2.main).toMatchObject({open:true,runs:false,talk:{id:"conv-open"}});
    await expect(feat.actions!.threadSay.run({project:pid,main:"conv-open",tool:"codex",text:"계속",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-open"});
    expect(started).toHaveLength(0);

    // Switching to another tool (claude) is allowed and starts a fresh main session:
    await expect(feat.actions!.threadSay.run({project:pid,main:"conv-open",tool:"claude",text:"클로드로 시작",requestId:randomUUID()} as never)).resolves.toMatchObject({session:"s-switched"});
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({runtime:"claude"});

    // Running main session is NOT marked open even if past.talks still reports open:true, and accepts messages normally:
    threadStore(pid).update(state => { state.main = {session:"m-live",tool:"codex",conversation:"conv-open",since:300}; });
    sessions = [{id:"m-live",title:"메인 대화",state:"running",source:"ccc",createdAt:300,refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession];
    talksMap = new Map([["m-live","conv-open"]]);
    const read3 = await feat.actions!.threadRead.run({project:pid} as never) as {main?: {open?: boolean; runs: boolean}};
    expect(read3.main?.open).toBeUndefined();
    expect(read3.main?.runs).toBe(true);
    await expect(feat.actions!.threadSay.run({project:pid,main:"conv-open",tool:"codex",text:"안녕",requestId:randomUUID()} as never)).resolves.toMatchObject({session:"m-live"});
    expect(saidIn).toHaveLength(1);
});

it("renames former main session via real sessionNames respecting nameFromPrompt, manual rename, post-restart kept.read, and fill() upgrade (R6 L8) and exposes closing state + skips makeRoom (R6 L11)", async () => {
    vi.stubEnv("USERPROFILE",home);
    const claudeDir = join(home,"claude-dir");
    vi.stubEnv("CLAUDE_CONFIG_DIR",claudeDir);
    const pid = randomUUID();
    let allowPromptNames = true;
    const names = sessionNames({enabled:() => allowPromptNames,report});
    const rawSessions: ListedSession[] = [];
    const talksMap = new Map<string,string>();
    const eventsPublished: {type: string; project?: string; session?: string}[] = [];
    const makeFeat = () => createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talksMap.has(id) ? [[id,talksMap.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:true,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish:(ev: {type: string; project?: string; session?: string}) => { eventsPublished.push(ev); },subscribe:() => () => undefined},
        sessions:{
            autoName:(ofProject: string, id: string, promptTitle: string | undefined, fallback: string) => names.auto(ofProject,id,promptTitle,fallback),
            hasManualName:(id: string) => names.hasOwn(id),
            wantsAutoName:(id: string) => names.wantsAuto(id),
            usesPromptNames:() => names.usesPrompt(),
            list:async () => {
                const known = names.read(pid);
                return {sessions:rawSessions.map(s => known.has(s.id) ? {...s,title:known.get(s.id)! + (s.label ? " · " + s.label : "")} : s)};
            },
            pastFolders:async () => ({incomplete:false,folders:[]}),
            start:async (req: {runtime: string; title?: string; prompt?: {text: string}}) => {
                const id = randomUUID();
                const label = req.runtime === "codex" ? "Codex" : "Claude";
                rawSessions.push({id,title:(req.title ?? label) + " · " + label,label,state:"running",source:"ccc",createdAt:100 + rawSessions.length * 10,refs:{runtime:req.runtime,environment:"local",profile:"default",cwdRef:"c1"}} as ListedSession);
                talksMap.set(id,"conv-" + id);
                return {id};
            },
        },
    } as unknown as FeatureContext);
    const feat = makeFeat();

    // 1) Start Claude main with first words, then switch to Codex -> Claude former main becomes a thread named by its first words, NOT "메인 대화"!
    const s1Res = await feat.actions!.threadSay.run({project:pid,main:"",tool:"claude",text:"결제 오류 찾아 줘",requestId:randomUUID()} as never) as {session: string};
    const s2Res = await feat.actions!.threadSay.run({project:pid,main:"conv-" + s1Res.session,tool:"codex",text:"장바구니 성능 개선해 줘",requestId:randomUUID()} as never) as {session: string};
    const read1 = await feat.actions!.threadRead.run({project:pid} as never) as {threads: {id: string; title: string}[]};
    expect(read1.threads).toHaveLength(1);
    expect(read1.threads[0].title).toBe("결제 오류 찾아 줘");
    expect(names.read(pid).get(s1Res.session)).toBe("결제 오류 찾아 줘");
    expect(eventsPublished.some(e => e.type === "session.renamed" && e.session === s1Res.session)).toBe(true);

    // 2) Switch back to Claude -> Codex former main ALSO gets named by its first words (zero duplicate "메인 대화")!
    const s3Res = await feat.actions!.threadSay.run({project:pid,main:"conv-" + s2Res.session,tool:"claude",text:"새 클로드 작업",requestId:randomUUID()} as never) as {session: string};
    const read2 = await feat.actions!.threadRead.run({project:pid} as never) as {threads: {id: string; title: string}[]};
    expect(read2.threads.map(t => t.title).sort()).toEqual(["결제 오류 찾아 줘","장바구니 성능 개선해 줘"]);
    expect(read2.threads.some(t => t.title === "메인 대화")).toBe(false);

    // 3) Real sessionNames().rename() — EVEN when renamed manually to "메인 대화" — is NEVER clobbered or masked on demotion or read()!
    names.rename(pid,s3Res.session,"메인 대화");
    expect(names.hasOwn(s3Res.session)).toBe(true);
    const s4Res = await feat.actions!.threadSay.run({project:pid,main:"conv-" + s3Res.session,tool:"codex",text:"넷째 작업",requestId:randomUUID()} as never) as {session: string};
    expect(names.read(pid).get(s3Res.session)).toBe("메인 대화");
    const read3 = await feat.actions!.threadRead.run({project:pid} as never) as {threads: {session?: string; title: string}[]};
    expect(read3.threads.find(t => t.session === s3Res.session)?.title).toBe("메인 대화");

    // 4) Privacy setting sessions.nameFromPrompt = false: NEVER writes prompt text to names.json, uses fallback label instead!
    allowPromptNames = false;
    const s5Res = await feat.actions!.threadSay.run({project:pid,main:"conv-" + s4Res.session,tool:"claude",text:"비밀 프롬프트",requestId:randomUUID()} as never) as {session: string};
    expect(names.read(pid).get(s4Res.session)).toBe("Codex");
    expect(names.read(pid).get(s4Res.session)).not.toContain("넷째");
    allowPromptNames = true;

    // 5) Post-restart demotion (fresh feature instance with empty firstMainWords) reads transcript via real kept.read!
    const conv5 = talksMap.get(s5Res.session)!;
    const jsonlPath = join(claudeDir,"projects","p",conv5 + ".jsonl");
    mkdirSync(dirname(jsonlPath),{recursive:true});
    writeFileSync(jsonlPath,JSON.stringify({type:"user",timestamp:"2026-01-01T00:00:00Z",uuid:"u-post",message:{role:"user",content:"재시작 뒤 첫 질문"}}) + "\n");
    const restarted = makeFeat();
    await restarted.actions!.threadSay.run({project:pid,main:conv5,tool:"codex",text:"다섯째 전환",requestId:randomUUID()} as never);
    expect(names.read(pid).get(s5Res.session)).toBe("재시작 뒤 첫 질문");

    // 6) Direct createThreads fill() tests: (a) upgrades wanted:true fallback label once kept.read succeeds, (b) self-heals legacy "메인 대화", (c) preserves manual "메인 대화", (d) ignores ordinary unnamed sessions, and (e) preserves wanted:true across resume/fork!
    const sidFallback = randomUUID(), sidLegacy = randomUUID(), sidManual = randomUUID(), sidOrdinary = randomUUID(), sidResumed = randomUUID();
    names.auto(pid,sidFallback,undefined,"Claude 1"); // transcript wasn't ready at demotion -> wanted: true
    expect(names.wantsAuto(sidFallback)).toBe(true);
    // Resuming a fallback-labeled session keeps BOTH fallback auto AND wanted:true so its first prompt still upgrades it:
    names.expect(pid,sidResumed,sidFallback);
    expect(names.read(pid).get(sidResumed)).toBe("Claude 1");
    expect(names.wantsAuto(sidResumed)).toBe(true);
    names.of(pid,() => undefined).offer(sidResumed,"이어받은 첫 질문");
    expect(names.read(pid).get(sidResumed)).toBe("이어받은 첫 질문");
    expect(names.wantsAuto(sidResumed)).toBe(false);
    // Ordinary unnamed session (wanted:true without auto) must NOT be treated as a fallback former-main by wantsAuto() or polluted by fill():
    names.expect(pid,sidOrdinary);
    expect(names.wantsAuto(sidOrdinary)).toBe(false);
    names.rename(pid,sidManual,"메인 대화");
    const fillSessions: ListedSession[] = [
        {id:sidFallback,title:"Claude 1 · Claude 1",label:"Claude 1",source:"ccc",state:"exited",createdAt:now - 5000,refs:{runtime:"claude",environment:"local",profile:"default"}},
        {id:sidLegacy,title:"메인 대화 · Claude 2",label:"Claude 2",source:"ccc",state:"exited",createdAt:now - 4000,refs:{runtime:"claude",environment:"local",profile:"default"}},
        {id:sidManual,title:"메인 대화 · Claude 3",label:"Claude 3",source:"ccc",state:"exited",createdAt:now - 3000,refs:{runtime:"claude",environment:"local",profile:"default"}},
        {id:sidOrdinary,title:"Claude 4",label:"Claude 4",source:"ccc",state:"running",createdAt:now - 2000,refs:{runtime:"claude",environment:"local",profile:"default"}},
    ];
    const fillTalks = new Map<string,string>([[sidFallback,"c-fb"],[sidLegacy,"c-leg"],[sidManual,"c-man"],[sidOrdinary,"c-ord"]]);
    const tFill = createThreads({
        ...ports(),
        list:async () => {
            const known = names.read(pid);
            return fillSessions.map(s => known.has(s.id) ? {...s,title:known.get(s.id)! + " · " + s.label} : s);
        },
        past:async () => ({talks:[],incomplete:false}),
        conversations:ids => new Map(ids.flatMap(id => fillTalks.has(id) ? [[id,fillTalks.get(id)!]] : [])),
        kept:{read:async (_place,id) => id === "c-ord" ? {entries:[],more:false,unanswered:false} : ({entries:[said("user",id === "c-fb" ? "늦게 읽힌 첫 말" : id === "c-leg" ? "예전 메인 첫 말" : "수동 이름 덮으면 안 됨")],more:false,unanswered:false})},
        formerMainTitle:(ofP,s,pt) => names.auto(ofP,s.id,pt,s.label ?? "Claude").title,
        hasManualName:id => names.hasOwn(id),
        wantsAutoTitle:id => names.wantsAuto(id),
        promptTitlesEnabled:() => names.usesPrompt(),
    });
    const idxFill = await tFill.index(pid,{});
    expect(idxFill.threads.find(t => t.id === "c-fb")?.title).toBe("늦게 읽힌 첫 말");
    expect(names.wantsAuto(sidFallback)).toBe(false);
    expect(idxFill.threads.find(t => t.id === "c-leg")?.title).toBe("예전 메인 첫 말");
    expect(idxFill.threads.find(t => t.id === "c-man")?.title).toBe("메인 대화");
    expect(names.read(pid).get(sidManual)).toBe("메인 대화");
    expect(names.read(pid).has(sidOrdinary)).toBe(false);

    // With nameFromPrompt=false on a fresh createThreads instance, legacy "메인 대화" falls back to label and never stores/exposes prompt text:
    allowPromptNames = false;
    const sidPrivate = randomUUID();
    const tPrivate = createThreads({
        ...ports(),
        list:async () => [{id:sidPrivate,title:"메인 대화 · Claude 9",label:"Claude 9",source:"ccc",state:"exited",createdAt:now - 1000,refs:{runtime:"claude",environment:"local",profile:"default"}}],
        past:async () => ({talks:[],incomplete:false}),
        conversations:() => new Map([[sidPrivate,"c-priv"]]),
        kept:{read:async () => ({entries:[said("user","절대 저장되면 안 되는 프롬프트")],more:false,unanswered:false})},
        formerMainTitle:(ofP,s,pt) => names.auto(ofP,s.id,pt,s.label ?? "Claude").title,
        hasManualName:id => names.hasOwn(id),
        wantsAutoTitle:id => names.wantsAuto(id),
        promptTitlesEnabled:() => names.usesPrompt(),
    });
    const idxPriv = await tPrivate.index(pid,{});
    expect(idxPriv.threads[0].title).toBe("Claude 9");
    expect(names.read(pid).get(sidPrivate)).toBe("Claude 9");
    allowPromptNames = true;

    // 7) R6 L11: Running thread with closed timestamp emits closed: true in threadRead(), state:"closing" in index(), AND makeRoom() skips it!
    const closingSession: ListedSession = {
        id:"s-closing",title:"닫는 스레드",source:"ccc",state:"running",closed:now,createdAt:now - day,
        activity:{state:"idle",since:now - day},
        refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c1"},
    };
    const restSpy = vi.fn(async () => true);
    threadStore(pid).update(state => { state.notes.push({key:"conv-closing",byMain:true}); });
    const tClosing = createThreads({
        ...ports(),
        list:async () => [closingSession],
        past:async () => ({talks:[],incomplete:false}),
        conversations:() => new Map([["s-closing","conv-closing"]]),
        work:async (p,all) => all.map(s => ({session:s.id,project:s.project ?? p,runs:true,asks:false,tasks:[],begun:true})),
        rest:restSpy,
    });
    const rClosing = await tClosing.read(pid);
    expect(rClosing.threads[0]).toMatchObject({id:"conv-closing",runs:true,closed:true});
    const idx = await tClosing.index(pid,{});
    expect(idx.threads[0]).toMatchObject({state:"closing",closed_by_user:true});
    expect(await tClosing.makeRoom(pid,pid)).toBe(false);
    expect(restSpy).not.toHaveBeenCalled();
});

it("refuses empty and gone Antigravity threads before calling asked/sessions.start while healthy Antigravity still runs (Pass 6 threads #2)", async () => {
    vi.stubEnv("USERPROFILE",home);
    const pid = randomUUID();
    const started: unknown[] = [];
    const talksMap = new Map<string,string>([["s-gone","conv-gone"]]);
    const listedSessions: ListedSession[] = [
        {id:"s-empty",title:"빈 대화",source:"ccc",state:"exited",mode:"pty",createdAt:now - 3000,refs:{runtime:"antigravity",environment:"local",profile:"default",cwdRef:"c1"}},
        {id:"s-gone",title:"사라진 대화",source:"ccc",state:"exited",mode:"pipe",createdAt:now - 2000,refs:{runtime:"antigravity",environment:"local",profile:"default",cwdRef:"c1"}},
    ];
    const pastTalks: PastTalk[] = [
        {id:"conv-ok",at:now - 1000,title:"정상 대화",runtime:"antigravity",environment:"local",profile:"default",checkout:"c1"},
    ];
    const feat = createThreadFeature({
        projects:{list:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}],shown:() => [{id:pid,name:"p",archived:false,checkouts:[{id:"c1",path:"/w/p",state:"ready"}]}]},
        report,
        services:{
            accounts:{conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talksMap.has(id) ? [[id,talksMap.get(id)!]] : []))},
            tasks:{work:async (of: string, ids: string[]) => ids.map(id => ({session:id,project:of,runs:false,asks:false,tasks:[]}))},
            environments:{standard:() => ({environment:"local",profile:"default"})},
            delegation:{registry:() => ports().registry(pid),asks:() => undefined,said:() => ({read:() => ({listens:true}),say:() => undefined})},
        },
        events:{publish:() => undefined,subscribe:() => () => undefined},
        sessions:{
            list:async () => ({sessions:listedSessions}),
            pastFolders:async () => ({incomplete:false,folders:[{project:pid,checkout:"c1",talks:pastTalks}]}),
            start:async (req: unknown) => { started.push(req); return {id:"s-started"}; },
        },
    } as unknown as FeatureContext);

    await expect(feat.actions!.threadSay.run({project:pid,thread:"s-empty",text:"안녕",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-unknown"});
    await expect(feat.actions!.threadSay.run({project:pid,thread:"conv-gone",text:"안녕",requestId:randomUUID()} as never)).rejects.toMatchObject({code:"conversation-gone"});
    expect(started).toHaveLength(0);

    // Counter-case: healthy resting Antigravity thread still starts cleanly:
    await expect(feat.actions!.threadSay.run({project:pid,thread:"conv-ok",text:"계속해 줘",requestId:randomUUID()} as never)).resolves.toMatchObject({session:"s-started"});
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({runtime:"antigravity",conversation:"conv-ok",prompt:{mode:"job"}});
});
