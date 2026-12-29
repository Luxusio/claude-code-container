import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AutomationTrigger } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pastEvents } from "../automation/adapters/past-events.js";
import { sessionStore } from "../automation/adapters/state.js";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import { mismatches, refusal, triggerValues, type Declared, type Definition } from "../automation/domain/index.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { InboxAnswer, NewNotice } from "../server/presentation/services.js";
import type { TerminalErrorCode } from "../terminal/domain/session.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real engine, storage and rules. Stand-ins: the plugin `fake`, the sessions and the Inbox. */
const report = vi.fn(), servers: ReturnType<typeof createAutomations>[] = [];
const watch = vi.fn<AutomationTrigger["watch"]>();
let home: string, clock: number, project: string, context: FeatureContext, notices: Map<string,NewNotice>, saved: Record<string,unknown>;
let list: () => Promise<{sessions: object[]}>, change: () => void, withdraw: () => void, declared: Declared[], reply: (answer: InboxAnswer) => unknown;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    mkdirSync(join(home,"app"));
    const projects = nativeProjects();
    project = projects.open(join(home,"app")).project.id;
    projects.trust(project,true);
    clock = Date.parse("2026-12-21T00:00:00Z");
    notices = new Map();
    saved = {};
    declared = [{key:"query",title:"조건",type:"text"}];
    list = async () => ({sessions:[]});
    watch.mockReset();
    const registry = localRegistry(), plugins = {...registry,settings:(id: string) => id === "fake" ? saved : {}};
    withdraw = () => { /* set below */ };
    change = () => {
        withdraw();
        withdraw = registry.registerBuiltin("fake","1",{triggers:[{id:"fake/issues",title:"이슈",settings:declared,output:{},watch:(...args) => watch(...args)}],
            settings:[{id:"url",key:"url",title:"주소",type:"text"},{id:"token",key:"token",title:"토큰",type:"secret"}]});
    };
    change();
    context = {projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,events:createEvents(() => clock,report),origin:() => "",report,
        sessions:{list:() => list()} as never,
        services:{contributions:plugins,inbox:{raise(n) { notices.set(n.key,n); return n.key; },
            close(key) { notices.delete(key); },onAnswer(_f,handle) { reply = answer => handle(answer,() => undefined); }}}};
});
afterEach(async () => {
    for (const s of servers.splice(0)) {
        s.stop();
        await s.engine.idle();
    }
    vi.unstubAllEnvs();
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
    rmSync(home,{recursive:true,force:true});
});
function create() {
    const made = createAutomations(context,() => clock);
    servers.push(made);
    return made;
}
type Server = ReturnType<typeof create>;
const draft = (type: string, settings: Definition["trigger"]["settings"] = {}): Definition =>
    ({trigger:{type,settings},limit:3,steps:[{id:"note",type:"transform",input:{a:"b"}}]});
function enable(s: Server, d: Definition) {
    const {id} = s.rules.create(randomUUID(),{name:"규칙",draft:d});
    s.rules.review(id,s.rules.unread(s.rules.read(id),d).map(u => u.hash));
    s.rules.activate(id,1);
    s.publishRules();
    return id;
}
const texts = () => [...notices.values()].map(n => n.text);
const runsOf = (s: Server, rule: string) => s.runs.list().filter(r => r.rule === rule);

it("never gives a saved secret to an address that a rule names", async () => {
    saved = {url:"https://mine.example",token:"SECRET"};
    const s = create();
    await s.open();
    const problems = (settings: Definition["trigger"]["settings"]) => s.rules.check(draft("fake/issues",settings),undefined).map(p => p.text);
    expect(problems({url:"https://other.example"})).toEqual([expect.stringContaining("없는 설정입니다")]);
    expect(problems({query:"repo:team/app is:open"})).toEqual([]);
    enable(s,draft("fake/issues",{query:"a"}));
    expect(watch.mock.calls[0][0]).toEqual({url:"https://mine.example",token:"SECRET",query:"a"});

    declared = [{key:"url",title:"주소",type:"text"}];
    saved = {url:"https://mine.example"};
    change();
    const rule = enable(s,draft("fake/issues",{url:"https://other.example"}));
    const seen = () => watch.mock.calls.filter(([v]) => v.url === "https://other.example");
    expect(seen()).toHaveLength(1);
    // The user saves a token for his own address while the rule is on.
    saved = {url:"https://mine.example",token:"SECRET"};
    change();
    expect(seen().at(-1)![2].aborted).toBe(true);
    expect(seen().every(([v]) => !("token" in v))).toBe(true);
    expect(s.trouble(rule)).toContain("다른 주소로 보내지 않습니다");
    expect(texts()).toContainEqual(expect.stringContaining("다른 주소로 보내지 않습니다"));
});

it("starts nothing by itself for an archived project, and counts from when it is back", async () => {
    let s = create();
    await s.open();
    const own = (d: Definition) => { const id = enable(s,d); s.rules.save(id,s.rules.read(id).revision,{name:"규칙",project,draft:d}); s.rules.activate(id,s.rules.read(id).revision); s.publishRules(); return id; };
    const watched = own(draft("fake/issues",{query:"a"})), heard = own(draft("event",{event:"build.done"})), timed = own(draft("schedule",{every:60,zone:"UTC"}));
    const count = () => [watched,heard,timed].map(id => runsOf(s,id).length), hour = 3600000;
    const tellAll = async (n: number) => { watch.mock.lastCall![1]({id:"w" + n,data:{},at:clock}); await s.receive({id:"h" + n,type:"build.done",data:{}}); clock += hour; s.round(); await new Promise(done => setTimeout(done,20)); await s.engine.idle(); };
    const archive = (on: boolean) => { context.projects.archive(project,on); context.events.publish({type:"project.changed",project}); };
    watch.mock.lastCall![3]!();
    await tellAll(1);
    expect(count()).toEqual([1,1,1]);
    archive(true);
    expect(watch.mock.lastCall![2].aborted).toBe(true);
    await tellAll(2);
    // Another server over the same state goes on with it.
    s.stop();
    s = create();
    await s.open();
    await s.receive({id:"h3",type:"build.done",data:{}});
    expect(count()).toEqual([1,1,1]);
    expect([watched,heard,timed].map(id => s.trouble(id))).toEqual(Array(3).fill(expect.stringContaining("보관한 프로젝트")));
    expect(s.nextDue(s.rules.read(timed))).toBeUndefined();
    clock += 40 * 86400000;
    s.round();
    expect(notices.size).toBe(0);
    // Whoever presses the button means it.
    s.start(heard,randomUUID(),{});
    await s.engine.idle();
    expect(count()).toEqual([1,2,1]);
    const {revision} = s.rules.read(watched);
    archive(false);
    expect([watched,heard,timed].map(id => s.trouble(id))).toEqual([undefined,undefined,undefined]);
    expect(s.rules.read(watched).revision).toBe(revision);
    const [,event,,told] = watch.mock.lastCall!;
    told!();
    // It came while the project was archived.
    event({id:"w4",data:{},at:clock - hour});
    s.round();
    await new Promise(done => setTimeout(done,20));
    expect(count()).toEqual([1,2,1]);
    await tellAll(5);
    expect(count()).toEqual([2,3,2]);
});

it("goes on while the list of projects cannot be read", async () => {
    const s = create();
    await s.open();
    const event = draft("event",{event:"build.done"}), free = enable(s,event), clocked = enable(s,draft("schedule",{every:60,zone:"UTC"}));
    const [own,resting] = [1,2].map(() => { const id = enable(s,event); s.rules.save(id,s.rules.read(id).revision,{name:"규칙",project,draft:event}); return id; });
    s.rules.activate(own,s.rules.read(own).revision);
    context.projects.archive(project,true);
    s.rules.activate(resting,s.rules.read(resting).revision);
    s.publishRules();
    context.projects.archive(project,false);
    s.publishRules();
    const all = [free,own,resting,clocked], count = () => all.map(id => runsOf(s,id).length);
    const {list:projects} = context.projects, broken = () => { throw new Error("damaged list"); };
    context.projects.list = broken;
    const step = async (n: number) => { context.events.publish({type:"build.done",project,data:{n}}); clock += 3600000; s.round(); await s.engine.idle(); };
    await step(1);
    expect(count()).toEqual([1,1,1,1]);
    // What was known last holds.
    context.projects.list = projects;
    context.projects.archive(project,true);
    s.round();
    context.projects.list = broken;
    await step(2);
    expect(count()).toEqual([2,1,1,2]);
    context.projects.list = projects;
    expect(report.mock.calls.length).toBeGreaterThan(0);
    expect(report.mock.calls.length).toBeLessThanOrEqual(4);
    expect(new Set(report.mock.calls.map(([e]) => (e as Error).message))).toEqual(new Set(["damaged list"]));
    report.mockReset();
});

it("recognises an address however a rule writes it, and leaves other values alone", () => {
    const fields: Declared[] = [{key:"url",title:"주소",type:"text"},{key:"query",title:"조건",type:"text"},{key:"size",title:"개수",type:"number"},
        {key:"kind",title:"종류",type:"choice",choices:["a","b"]}];
    const shared: Declared[] = [{key:"token",title:"토큰",type:"secret"}], own = {url:"https://mine.example/",token:"S",query:"x"};
    const refused = (given: object) => triggerValues(fields,shared,own,given as never).problems.length > 0;
    const bad = [{url:"evil"},{url:" ht\ntps://evil.example"},{query:"https:evil.example"},{query:"//evil.example/x"},
        {query:"git+ssh://evil.example"},
        {url:["https://evil.example"]},{kind:"https://evil.example"},{size:"https://evil.example"},{token:"x"}];
    for (const given of bad) expect(refused(given),JSON.stringify(given)).toBe(true);
    const good = [{},{url:"https://mine.example"},{url:""},{query:"status = Open and x.y = 1"},{query:"team/app"},{query:""},{size:5},{size:"5"},{kind:"b"},
        {query:"kim@example.com"},{query:"socket.io/client"},{query:"next.js"}];
    for (const given of good) expect(refused(given),JSON.stringify(given)).toBe(false);
    expect(triggerValues(fields,shared,own,{url:"",size:"5"}).values).toEqual({...own,size:5});
});

it("goes by what a plugin says about a setting, and lets the user confirm the rest", () => {
    const token: Declared = {key:"token",title:"토큰",type:"secret"}, site: Declared = {key:"site",title:"사이트",type:"text"};
    const check = (setting: Declared, saved: object, value: string, shared: Declared[] = [token]) => {
        const {problems,sent} = triggerValues([setting],shared,{token:"S",...saved} as never,{[setting.key]:value});
        return [problems.length,sent.map(({value,usual,kept}) => [value,usual,kept])];
    };
    expect(check(site,{site:"mine"},"evil")).toEqual([0,[["evil","mine",false]]]);
    expect(check(site,{site:"mine"},"evil",[token,site])).toEqual([0,[["evil","mine",true]]]);
    expect(check(site,{site:"mine"},"mine")).toEqual([0,[]]);
    expect(check({...site,address:true},{site:"mine"},"evil")).toEqual([1,[]]);
    expect(check(site,{site:"mine"},"evil",[token,{...site,address:true}])).toEqual([1,[]]);
    expect(check({...site,address:false},{},"https://a.example")).toEqual([0,[]]);
    // Nothing saved: the default is what the secret was entered for.
    const url: Declared = {key:"baseUrl",title:"주소",type:"text",default:"https://a.example"};
    expect(check(url,{},"https://a.example/")).toEqual([0,[]]);
    expect(check(url,{},"https://b.example")).toEqual([1,[]]);
    for (const key of ["security","originalTitle","observer"]) expect(check({...site,key},{},"x")[0],key).toBe(0);
    for (const key of ["server_name","hostName","serverurl","hostname","domainname","SERVERNAMES"]) expect(check({...site,key},{},"x")[0],key).toBe(1);
    // A mark counts for every type, and a number without one is only a number.
    const tenant: Declared = {key:"tenant",title:"테넌트",type:"number"};
    const other = (setting: Declared, saved: unknown, given: unknown) =>
        triggerValues([setting],[token],{token:"S",[setting.key]:saved},{[setting.key]:given} as never).problems.length;
    const marked = {...tenant,address:true}, flag: Declared = {...marked,type:"boolean"};
    expect([other(marked,1,2),other(marked,1,"1"),other(marked,1,0),other(tenant,1,2)]).toEqual([1,0,1,0]);
    expect([other(flag,true,false),other(flag,true,true)]).toEqual([1,0]);
    // A choice counts by its name or a scheme. Only one that looks like a host name needs a question, a board does not.
    const choice = (key: string, values: string[], address?: boolean) => {
        const setting: Declared = {key,title:"선택",type:"choice",choices:values,...(address === undefined ? {} : {address})};
        return check(setting,{[key]:values[0]},values[1]);
    };
    const servers = ["https://eu.example","https://us.example"];
    expect([choice("region",servers),choice("server",["eu","us"]),choice("region",servers,false),choice("board",["a","b"])]).toEqual([[1,[]],[1,[]],[0,[]],[0,[]]]);
    expect(choice("region",["eu.example","us.example"])).toEqual([0,[["us.example","eu.example",false]]]);
    // A plugin without secrets has nothing to lose.
    expect(check(site,{},"evil",[])).toEqual([0,[]]);
});

it("asks a trigger again that could not begin, and tells about a missing one only when it stays away", async () => {
    watch.mockImplementationOnce(() => { throw new Error("아직 준비되지 않았습니다."); });
    const s = create();
    await s.open();
    const rule = enable(s,draft("fake/issues"));
    expect([s.trouble(rule),texts()]).toEqual(["아직 준비되지 않았습니다.",[expect.stringContaining("아직 준비되지 않았습니다.")]]);
    clock += 60000;
    s.round();
    expect([watch.mock.calls.length,s.trouble(rule),texts()]).toEqual([2,undefined,[]]);

    const told = watch.mock.calls[1][3]!;
    told({message:"응답이 없습니다."});
    expect([s.trouble(rule),texts()]).toEqual(["응답이 없습니다.",[]]);
    clock += 30 * 60000;
    s.round();
    expect(texts()).toHaveLength(1);
    told();
    expect([s.trouble(rule),texts()]).toEqual([undefined,[]]);

    withdraw();
    expect([s.trouble(rule),texts()]).toEqual([expect.stringContaining("플러그인을 찾을 수 없습니다"),[]]);
    clock += 60000;
    s.round();
    expect(texts()).toHaveLength(1);
    change();
    expect([s.trouble(rule),texts(),watch.mock.calls.length]).toEqual([undefined,[],3]);
});

it("takes webhooks up to the size that it promises, and says when an event is too large", async () => {
    const s = create();
    await s.open();
    const rule = enable(s,draft("webhook")), {secret} = s.webhook.renew(rule);
    const send = (size: number, headers: object = {"x-ccc-delivery":randomUUID()}) =>
        s.webhook.receive({path:rule,headers:{authorization:"Bearer " + secret,...headers},body:Buffer.from(JSON.stringify({text:"x".repeat(size)}))});
    expect((await send(200000)).status).toBe(202);
    expect(await send(262144)).toMatchObject({status:413,body:{code:"too-large",message:expect.stringContaining("256KB")}});
    expect(texts()).toEqual([expect.stringContaining("256KB")]);
    notices.clear();
    enable(s,draft("fake/issues"));
    watch.mock.calls[0][3]!();
    watch.mock.calls[0][1]({id:"1",data:{text:"x".repeat(262144)}});
    await vi.waitFor(() => expect(texts()).toEqual([expect.stringContaining("256KB")]));

    // GitLab gives an event that another one caused the same event ID.
    const event = randomUUID(), keys = [randomUUID(),randomUUID()], before = runsOf(s,rule).length;
    for (const key of [...keys,keys[1]]) await send(1,{"x-gitlab-event-uuid":event,"idempotency-key":key});
    expect(runsOf(s,rule)).toHaveLength(before + 2);
    await s.engine.idle();
});

const session = (state: string, more: object = {}) => ({id:randomUUID(),project,state,refs:{runtime:"claude",checkouts:[]},...more});
const stored = () => sessionStore().read().map(s => s.id);

it("does not take a session for ended while nobody knows, and notices its real end later", async () => {
    const one = session("running");
    list = async () => ({sessions:[one]});
    const first = create();
    const rule = enable(first,{...draft("event",{event:"session.ended"})});
    await first.open();
    first.stop();
    one.state = "unknown";
    const next = create();
    await next.open();
    expect([runsOf(next,rule).length,stored()]).toEqual([0,[one.id]]);
    Object.assign(one,{state:"exited",exitCode:3});
    clock += 30000;
    next.round();
    await vi.waitFor(() => expect(runsOf(next,rule).map(r => r.event.data)).toEqual([{session:one.id,runtime:"claude",known:true,exitCode:3}]));
    await vi.waitFor(() => expect(stored()).toEqual([]));
    await next.engine.idle();
});

it("keeps a session that starts, and forgets one that ends, while the server reads the lists", async () => {
    const old = session("running"), fresh = session("running");
    let answer = (_: {sessions: object[]}) => { /* set below */ };
    list = () => new Promise(done => { answer = done; });
    const s = create(), opened = s.open();
    context.events.publish({type:"session.started",project,session:fresh.id,data:{runtime:"claude",checkouts:[]}});
    context.events.publish({type:"session.ended",project,session:old.id,data:{runtime:"claude",known:true}});
    answer({sessions:[old]});
    await opened;
    expect(stored()).toEqual([fresh.id]);
});

it("lets an event fill in arguments only after the whole name of a command", () => {
    const at = () => ({type:"string"}), problems = (text: string) => mismatches(text,{type:"string","x-ccc-fixed-start":true},at).length;
    for (const text of ["/{{issue.title}}","/talos:{{issue.key}}","/ {{issue.key}}"," /{{a}} x","/a/{{b}} c","{{a}}","-x"]) expect(problems(text),text).toBe(1);
    for (const text of ["/talos:develop {{issue.key}}","/clear","이슈 {{issue.key}}","/a\n{{b}}"]) expect(problems(text),text).toBe(0);
});

it("knows what every refusal of a start means", () => {
    const starts: TerminalErrorCode[] = ["limit","history-full","busy","closing",
        "owner-not-started","owner-library-missing","owner-unresponsive","owner-incompatible","restart-needed","terminals-exhausted","undelivered"];
    expect(starts.filter(code => !refusal(code))).toEqual([]);
    expect(["busy","owner-not-started","undelivered","older-server","unsupported","limit"].map(code => refusal(code)!.means))
        .toEqual(["again","again","again","user","final","event"]);
    expect([refusal("toString"),refusal(undefined),refusal("unconfirmed")]).toEqual([undefined,undefined,undefined]);
});

it("names an unknown time zone instead of a missing start condition", () => {
    const s = create(), problems = (settings: Definition["trigger"]["settings"]) => s.rules.check(draft("schedule",settings),undefined).map(p => p.text);
    expect(problems({zone:"Asia/Soul",time:"09:00",days:[1]})).toEqual([expect.stringContaining("시간대를 찾을 수 없습니다: Asia/Soul")]);
    expect(problems({zone:"Asia/Seoul",time:"09:00",days:[1]})).toEqual([]);
    expect(s.rules.check(draft("nothing/here"),undefined).map(p => p.text)).toEqual([expect.stringContaining("nothing/here")]);
});

it("tells once per rule about an event that the server refused unread, and only where a webhook works", async () => {
    const s = create();
    await s.open();
    const rule = enable(s,draft("webhook")), other = enable(s,draft("event",{event:"session.ended"}));
    notices.clear();
    for (const path of [rule,other,randomUUID()]) s.webhook.refused(path);
    expect(texts()).toEqual([]);
    s.webhook.renew(rule);
    notices.clear();
    for (let i = 0; i < 3; i++) s.webhook.refused(rule);
    expect(texts()).toEqual([expect.stringContaining("누가 보냈는지는 확인하지 못했습니다")]);
    s.rules.enable(rule,false);
    notices.clear();
    s.webhook.refused(rule);
    expect(texts()).toEqual([]);
});

it("needs words for a job only without a skill", () => {
    const step = {type:"object",required:["runtime"],properties:{runtime:{type:"string"},prompt:{type:"string",title:"맡길 작업","x-ccc-command-in":"skill"},skill:{type:"object"}}};
    const problems = (input: object) => mismatches({runtime:"claude",...input} as never,step,() => undefined);
    for (const input of [{},{prompt:""}]) expect([problems(input),problems({...input,skill:{skill:"review"}})]).toEqual([["맡길 작업: 값이 필요합니다."],[]]);
});

it("names a wrong field as the form does", () => {
    const item = {type:"object",required:["mode"],properties:{mode:{type:"string",title:"방식"},x:{type:"string"}},additionalProperties:false};
    const step = {type:"object",required:["question"],properties:{question:{type:"string",title:"질문"},list:{type:"array",title:"저장소",items:item}}};
    expect(mismatches({list:[{mode:"a"},{x:1,y:2}]},step,() => undefined)).toEqual([
        "질문: 값이 필요합니다.",
        "저장소 2 > 방식: 값이 필요합니다.",
        "저장소 2 > x: 필요한 형식은 글, 지금 값은 정수입니다.",
        "저장소 2 > y: 이 단계가 받지 않는 값입니다.",
    ]);
});

const fake = () => enable(servers.at(-1)!,draft("fake/issues",{query:"x"}));
/** The service as the trigger sees it: every new watch offers all of `there` again. */
function service(there: string[]) {
    const seen: {emit(id: string): void}[] = [];
    watch.mockImplementation((_settings,emit,_signal,told) => {
        seen.push({emit:id => emit({id,data:{}})});
        for (const id of there) emit({id,data:{}});
        told!();
    });
    return {later:(id: string) => { there.push(id); seen.at(-1)!.emit(id); }};
}
const many = (n: number, name = "old") => Array.from({length:n},(_,i) => name + i), question = () => [...notices.values()].filter(n => n.kind === "question");
/** Everything that the trigger reported is taken. */
const taken = async (s: Server) => { for (let i = 0; i < 150; i++) await new Promise(setImmediate); await s.engine.idle(); };

it("starts what was there before up to the limit, and stops a rule only for what comes after", async () => {
    const s = create(), issues = service(many(30));
    await s.open();
    const rule = fake();
    await taken(s);
    expect([runsOf(s,rule).length,texts()]).toEqual([30,[]]);
    for (const id of many(40,"new")) issues.later(id);
    await vi.waitFor(() => expect(s.rules.read(rule).stopped).toBeDefined());
    await taken(s);
    expect(runsOf(s,rule)).toHaveLength(60);
    expect(texts()).toEqual([expect.stringContaining("30번 시작해 멈췄습니다")]);
    // Turned on again by the user, it asks for nothing any more.
    s.rules.enable(rule,true); s.publishRules();
    expect(texts()).toEqual([]);
    await taken(s);
});

it.each(["all","new"])("asks once before it starts more than that, also through a restart: %s", async choice => {
    const first = create(), issues = service(many(40));
    await first.open();
    const rule = fake();
    await taken(first);
    expect([runsOf(first,rule).length,first.rules.read(rule).enabled]).toEqual([0,true]);
    expect(question()).toMatchObject([{text:expect.stringContaining("40개도 시작할까요?"),choices:[{id:"all"},{id:"new"}]}]);
    const [asked] = question();
    issues.later("fresh1");
    await taken(first);
    first.stop();
    const s = create();
    await s.open();
    await taken(s);
    issues.later("fresh2");
    await taken(s);
    expect(question()).toEqual([asked]);
    expect(runsOf(s,rule).map(r => r.event.id).sort()).toEqual(["fake/issues:fresh1","fake/issues:fresh2"]);
    expect(reply({notice:"n",id:asked.source.id,choice})).toBeUndefined();
    await taken(s);
    expect(runsOf(s,rule)).toHaveLength(choice === "all" ? 42 : 2);
    expect(() => reply({notice:"n",id:asked.source.id,choice})).toThrow(expect.objectContaining({code:"gone"}));
    s.stop();
    notices.clear();
    // The answer counts for later as well.
    const last = create();
    await last.open();
    await taken(last);
    expect([runsOf(last,rule).length,question()]).toEqual([choice === "all" ? 42 : 2,[]]);
});

it("tells the lists which issue is new to them, and that the user wanted the others", async () => {
    context.services.contributions!.registerBuiltin("work","1",{steps:[{id:"issue.start",title:"시작",effect:"write",input:{type:"object"},output:{type:"object"},execute:async () => ({output:{}})}]});
    const s = create(), there = many(31), told: [string,boolean | undefined,number | undefined][] = [];
    context.services.board = {automatic:async (_rule,issue,event,start) => { told.push([issue.key,event.there,event.since]); start(); }};
    const issue = (id: string) => ({id,data:{connection:"c",issue:{key:"AB-" + id}}});
    let emit!: Parameters<AutomationTrigger["watch"]>[1];
    watch.mockImplementation((_settings,own,_signal,tell) => { emit = own; for (const id of there) own(issue(id)); tell!(); });
    await s.open();
    const rule = enable(s,{...draft("fake/issues",{query:"x"}),steps:[{id:"start",type:"issue.start",input:{}}]});
    await taken(s);
    expect(told).toEqual([]);
    reply({notice:"n",id:question()[0].source.id,choice:"all"});
    emit(issue("new"));
    await taken(s);
    expect(told.filter(([,old]) => old)).toEqual([]);
    // Both count from now on, also where the user had started an issue before.
    expect(told.every(([,,since]) => since === clock)).toBe(true);
    expect(told.map(([key]) => key).sort()).toEqual([...there,"new"].map(id => "AB-" + id).sort());
    expect(runsOf(s,rule)).toHaveLength(32);
});

it("remembers what was there before also where the conditions do not hold", async () => {
    const s = create();
    service(many(40));
    await s.open();
    const rule = enable(s,{...draft("fake/issues",{query:"x"}),when:[{value:"{{key}}",is:"exists"}]});
    await taken(s);
    expect([question(),runsOf(s,rule),pastEvents.read(rule).length]).toEqual([[],[],40]);
});

it("takes the question back when the rule is turned off, and asks again when it is on", async () => {
    const s = create();
    service(many(40));
    await s.open();
    const rule = fake();
    await taken(s);
    s.rules.enable(rule,false); s.publishRules();
    expect(question()).toEqual([]);
    s.rules.enable(rule,true); s.publishRules();
    await taken(s);
    expect([question().length,runsOf(s,rule).length]).toEqual([1,0]);
    s.remove(rule);
    expect(question()).toEqual([]);
});

it("keeps what its trigger reported just before it began again, while the rule stays on", async () => {
    const s = create(), offered = vi.fn<AutomationTrigger["watch"]>();
    watch.mockImplementation(offered);
    await s.open();
    const rule = fake(), own = () => runsOf(s,rule).map(r => r.event.id), at = () => s.rules.read(rule);
    offered.mock.lastCall![3]!();
    const again = () => { s.rules.save(rule,at().revision,{name:"다른 이름",project,draft:{...s.rules.definitionOf(at())!,limit:7}}); s.rules.activate(rule,at().revision); s.publishRules(); };
    // Both are reported before CCC has taken the first of them.
    for (const id of ["a","b"]) offered.mock.lastCall![1]({id,data:{}});
    const {signal} = {signal:offered.mock.lastCall![2]};
    again();
    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(own().sort()).toEqual(["fake/issues:a","fake/issues:b"]));
    offered.mock.lastCall![3]!();
    for (const id of ["c","d"]) offered.mock.lastCall![1]({id,data:{}});
    s.rules.enable(rule,false); s.publishRules();
    await new Promise(done => setTimeout(done,30));
    expect(own()).not.toContain("fake/issues:d");
    await s.engine.idle();
});

it("starts for an event from before the last change of the rule although the memory of the rule is damaged", async () => {
    const {contributions} = context.services, get = contributions!.get.bind(contributions);
    // Only a trigger of an installed plugin has a revision, and tells when something happened.
    contributions!.get = ((...args: Parameters<typeof get>) => { const found = get(...args); return found && {...found,plugin:{...found.plugin,revision:"r1"}}; }) as never;
    const s = create();
    let emit!: Parameters<AutomationTrigger["watch"]>[1];
    watch.mockImplementation((...args) => { [,emit] = args; });
    await s.open();
    const rule = fake(), at = () => s.rules.read(rule), before = clock + 500;
    clock += 1000;
    s.rules.save(rule,at().revision,{name:"규칙",draft:{...s.rules.definitionOf(at())!,limit:7}}); s.rules.activate(rule,at().revision); s.publishRules();
    mkdirSync(join(home,".ccc/server/automation-events"),{recursive:true});
    writeFileSync(join(home,".ccc/server/automation-events",rule + ".json"),"{damaged");
    emit({id:"a",at:before,data:{}});
    await vi.waitFor(() => expect(runsOf(s,rule).map(r => r.event.id)).toEqual(["fake/issues:a"]));
    expect(report).toHaveBeenCalled();
    report.mockReset();
    await s.engine.idle();
});

it("starts nothing for what a rule has heard before an agent changed it, while it stays on", async () => {
    const {contributions} = context.services, get = contributions!.get.bind(contributions);
    contributions!.get = ((...args: Parameters<typeof get>) => { const found = get(...args); return found && {...found,plugin:{...found.plugin,revision:"r1"}}; }) as never;
    const s = create();
    let emit!: Parameters<AutomationTrigger["watch"]>[1];
    watch.mockImplementation((...args) => { [,emit] = args; });
    await s.open();
    const never = {...draft("fake/issues",{query:"x"}),when:[{value:"{{event.id}}",is:"equals" as const,to:"other"}]}, rule = enable(s,never), before = clock + 500;
    clock += 1000;
    emit({id:"heard",at:before,data:{}});
    await vi.waitFor(() => expect(pastEvents.read(rule)).toHaveLength(1));
    expect(runsOf(s,rule)).toEqual([]);
    clock += 1000;
    s.rules.byAgent({id:rule,revision:s.rules.read(rule).revision},{session:randomUUID(),words:"모두",confined:false},{draft:draft("fake/issues",{query:"x"})}); s.publishRules();
    expect(s.rules.read(rule)).toMatchObject({enabled:true,active:2});
    // The trigger began again, and tells what it told last once more. The second one was never stored.
    emit({id:"heard",at:before,data:{}}); emit({id:"lost",at:before,data:{}});
    await vi.waitFor(() => expect(runsOf(s,rule).map(r => r.event.id)).toEqual(["fake/issues:lost"]));
    await taken(s);
    expect(runsOf(s,rule)).toHaveLength(1);
});

it("goes on with the other events when one cannot be stored, and tries that one again", async () => {
    const s = create();
    let emit!: Parameters<AutomationTrigger["watch"]>[1], tell!: Parameters<AutomationTrigger["watch"]>[3];
    watch.mockImplementation((...args) => { [,emit,,tell] = args; });
    await s.open();
    const rule = fake(), real = s.engine.create, make = vi.spyOn(s.engine,"create");
    make.mockImplementation((id,run) => { if (run.event.id.endsWith(":a")) throw new Error("disk full"); return real(id,run); });
    tell!();
    emit({id:"a",data:{}}); emit({id:"b",data:{}});
    await vi.waitFor(() => expect(runsOf(s,rule).map(r => r.event.id)).toEqual(["fake/issues:b"]));
    s.round(); s.round();
    await vi.waitFor(() => expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:"disk full"})));
    report.mockReset();
    make.mockRestore();
    await vi.waitFor(() => { s.round(); expect(runsOf(s,rule).map(r => r.event.id).sort()).toEqual(["fake/issues:a","fake/issues:b"]); });
    await s.engine.idle();
});

it("notices the ended sessions of a project although those of another cannot be read", async () => {
    mkdirSync(join(home,"other"));
    const other = context.projects.open(join(home,"other")).project.id, ids = [randomUUID(),randomUUID()], first = create();
    context.sessions = {list:async () => ({sessions:[]})} as never;
    await first.open();
    const rule = enable(first,draft("event",{event:"session.ended"}));
    for (const [i,p] of [project,other].entries()) context.events.publish({type:"session.started",project:p,session:ids[i],data:{runtime:"shell",checkouts:[]}});
    first.stop();
    let broken = true;
    context.sessions = {list:async (p: string) => { if (p === project && broken) throw new Error("no list"); return {sessions:[]}; }} as never;
    const s = create();
    await s.open();
    await vi.waitFor(() => expect(runsOf(s,rule).map(r => r.event.id)).toEqual(["session.ended:" + ids[1]]));
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:"no list"}));
    report.mockReset();
    broken = false;
    clock += 60 * 60000;
    await vi.waitFor(() => { s.round(); expect(runsOf(s,rule)).toHaveLength(2); });
    await s.engine.idle();
});

it("tells about each new loss, and takes the notices of a removed rule away", async () => {
    const s = create();
    await s.open();
    const rule = enable(s,draft("webhook")), {secret} = s.webhook.renew(rule);
    const lose = async () => {
        await s.webhook.receive({path:rule,headers:{authorization:"Bearer " + secret,"x-ccc-delivery":randomUUID()},body:Buffer.from(JSON.stringify("x".repeat(262144)))});
        return texts()[0];
    };
    const first = await lose();
    clock += 60 * 60000;
    // The Inbox shows a notice again only if it says something new.
    expect(await lose()).not.toBe(first);
    s.remove(rule);
    expect(texts()).toEqual([]);
});
