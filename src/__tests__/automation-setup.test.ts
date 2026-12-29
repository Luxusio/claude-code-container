import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pastEvents } from "../automation/adapters/past-events.js";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations, type Automations } from "../automation/composition/automations.js";
import { tooOften } from "../automation/domain/frequency.js";
import { activeVersion, reachesComputer, type Definition } from "../automation/domain/rule.js";
import { draftOfAgent } from "../automation/domain/rule-state.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { registerAutomationTools } from "../automation/presentation/tools.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { NewNotice, Work } from "../server/presentation/services.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real rules, engine, storage and tools. Stand-ins: the MCP server, the Inbox and the service that opens sessions. */
let home: string, clock: number, project: string, elsewhere: string, context: FeatureContext, notices: NewNotice[], works: Work[], automations: Automations, ready: {ready: boolean; code?: string};
const report = vi.fn(), session = randomUUID();
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    for (const name of ["app","other"]) mkdirSync(join(home,name));
    const projects = nativeProjects();
    project = projects.open(join(home,"app")).project.id;
    elsewhere = projects.open(join(home,"other")).project.id;
    projects.trust(project,true);
    clock = Date.parse("2026-12-21T00:00:00Z");
    notices = []; works = []; ready = {ready:true};
    context = {projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,events:createEvents(() => clock,report),origin:() => "",report,sessions:{list:async () => ({sessions:[]})} as never,
        services:{contributions:localRegistry(),inbox:{raise(n) { notices.push(n); return n.key; },close() { /* not needed */ },onAnswer() { /* not needed */ }},
            environments:{standard:() => ({environment:"docker",profile:"team"}),ready:async () => ready} as never,
            delegation:{start:async (work: Work) => { works.push(work); return {session}; },outcome:async () => ({state:"running",waiting:true})} as never}};
    automations = createAutomations(context,() => clock);
    await automations.open();
});
afterEach(async () => {
    automations.stop();
    await automations.engine.idle();
    vi.unstubAllEnvs();
    expect(report.mock.calls).toEqual([]);
    rmSync(home,{recursive:true,force:true});
});
function tools({asked = true,main = false,confined = false}: {asked?: boolean; main?: boolean; confined?: boolean} = {}) {
    const found = new Map<string,(input: object) => Promise<{isError?: boolean; content: {text: string}[]}>>();
    registerAutomationTools({registerTool:(name: string, _about: object, run: never) => found.set(name,run)} as never,automations,context,{session,main,...(main ? {} : {project}),asked:() => asked,confined:() => confined},() => automations.publishRules());
    return async (name: string, input: object = {}) => {
        const {isError,content:[{text}]} = await found.get(name)!(input);
        return isError ? {refused:text} : JSON.parse(text);
    };
}
const words = "알림이 오면 심각한 것만 알려 줘";
const definition = (more: Partial<Definition> = {}): Definition => ({trigger:{type:"webhook",settings:{}},limit:1,steps:[
    {id:"severe",type:"condition",input:{},when:[{value:"{{event.data.level}}",is:"equals",to:"high"}]},
    {id:"ask",type:"approve",title:"사용자에게 묻기",input:{question:"고칠까요?"}}],...more});

it("leaves what a container sets up for this computer to the user", async () => {
    const call = tools({confined:true}), at = (environment: string, more: Partial<Definition> = {}) => definition({steps:[{id:"work",type:"session.delegate",input:{runtime:"claude",environment,prompt:"일"}}],...more});
    const waits = expect.stringContaining("컨테이너 밖"), read = (id: string) => automations.rules.read(id);
    const made = await call("automation_save",{words,name:"일",definition:at("local")});
    expect(made).toMatchObject({on:false,waits});
    expect(read(made.id)).toMatchObject({enabled:false,draft:at("local")});
    // Also as a step after a failure, and where only the mapping knows the place.
    expect(await call("automation_save",{words,name:"둘",definition:at("docker",{failed:at("local").steps.map(s => ({...s,id:"after"}))})})).toMatchObject({on:false,waits});
    expect(reachesComputer(definition({steps:[{id:"a",type:"issue.start",input:{issue:"A-1"}}]}))).toBe(true);
    // Every step that is not known to stay inside counts, of CCC or of a plugin, and what code may ask for.
    for (const type of ["git.push","repository.prepare","issue.comment","issue.status","merge-request.create","issue.merge-requests","slack/reply"]) {
        expect(reachesComputer(definition({steps:[{id:"a",type,input:{}}]})),type).toBe(true);
        expect(reachesComputer(definition({failed:[{id:"a",type:"code",input:{},code:"",grants:[type]}]})),type).toBe(true);
    }
    // Reading the clock and the own earlier events reaches nothing.
    for (const type of ["time.check","events.count","events.since"]) expect(reachesComputer(definition({steps:[{id:"a",type,input:{}}]})),type).toBe(false);
    const push = await call("automation_save",{words,name:"올리기",definition:definition({steps:[{id:"a",type:"git.push",input:{}}]})});
    expect(push).toMatchObject({on:false,waits});
    automations.rules.activate(push.id,read(push.id).revision);
    expect(read(push.id).enabled).toBe(true);
    // Its own container is its own business.
    expect(await call("automation_save",{words,name:"묻기",definition:definition()})).toMatchObject({on:true});
    expect(await call("automation_save",{words,name:"셋",definition:at("docker")})).toMatchObject({on:true});
    // The user looked at it and turned it on. A later change waits again, and so does turning it on again.
    automations.rules.activate(made.id,read(made.id).revision);
    expect(await call("automation_save",{words,id:made.id,revision:read(made.id).revision,definition:at("local",{limit:2})})).toMatchObject({on:true,waits});
    expect(activeVersion(read(made.id))!.definition.limit).toBe(1);
    await call("automation_save",{words,id:made.id,revision:read(made.id).revision,on:false});
    expect((await call("automation_save",{words,id:made.id,revision:read(made.id).revision,on:true})).refused).toMatch(/컨테이너 밖/);
    expect(read(made.id).enabled).toBe(false);
    // Whoever works on this computer already gets nothing new by it.
    expect(await tools()("automation_save",{words,name:"넷",definition:at("local")})).toMatchObject({on:true});
});

it("shows how to write one, and the details only when asked", async () => {
    const call = tools(), guide = await call("automation_guide");
    expect(guide.format).toContain("session.delegate");
    expect(guide.steps).toContainEqual({id:"session.delegate",title:expect.any(String),effect:"write"});
    expect(guide.project).toMatchObject({id:project,folders:[{path:expect.stringContaining("app")}],usual:{profile:"team"}});
    const {steps:[found]} = await call("automation_guide",{about:["session.delegate"]});
    expect(found.input.properties).toHaveProperty("prompt");
});

it("tries it on past events, grouped by what would happen, and changes nothing", async () => {
    const call = tools(), rule = automations.rules.create(randomUUID(),{name:"earlier",project,draft:definition()});
    for (const [i,level] of ["high","low","low","high","low"].entries()) pastEvents.keep(rule.id,{id:"e" + i,type:"webhook",at:clock + i,data:{level,text:level + " " + i}});
    const {events,outcomes} = await call("automation_try",{definition:definition()});
    expect(events).toBe(5);
    expect(outcomes).toMatchObject([{count:3,starts:true,examples:["low 4","low 2","low 1"],steps:[{step:"severe",state:"stops"}]},
        {count:2,steps:[{step:"severe",state:"ready"},{step:"ask",title:"사용자에게 묻기",state:"waits"}]}]);
    expect(await call("automation_try",{definition:definition(),event:{type:"webhook",data:{level:"high"}}})).toMatchObject({events:1,outcomes:[{count:1}]});
    expect((await call("automation_try",{definition:definition({steps:[{id:"a",type:"nothing",input:{}}]})})).problems).toMatchObject([{step:"a"}]);
    expect((await call("automation_try",{definition:{steps:1}})).refused).toMatch(/trigger/);
    expect([automations.rules.list().length,automations.runs.list().length,notices.length]).toEqual([1,0,0]);
});

it("creates and turns on what the user asked for, only in a turn that they began", async () => {
    const input = {words,name:"알림 확인",definition:definition()};
    expect((await tools({asked:false})("automation_save",input)).refused).toMatch(/did not begin this turn/);
    expect(automations.rules.list()).toEqual([]);
    const call = tools(), made = await call("automation_save",input);
    expect(made).toMatchObject({on:true,project,version:1});
    expect(automations.rules.read(made.id).by).toEqual({session,words,at:clock});
    // A wrong document is told and not stored.
    expect((await call("automation_save",{words,name:"x",definition:definition({steps:[]})})).refused).toMatch(/단계/);
    expect((await call("automation_save",{words,name:"x",project:elsewhere,definition:definition()})).refused).toMatch(/own project/);
    expect(automations.rules.list()).toHaveLength(1);
    expect(automations.undo(made.id,automations.rules.read(made.id).revision)).toBe(false);
    expect(automations.rules.list()).toEqual([]);
});

it("takes back every change of one session at once, and leaves what the user did", async () => {
    const own = automations.rules.create(randomUUID(),{name:"내 것",project,draft:definition()}), call = tools();
    automations.rules.activate(own.id,own.revision);
    const read = () => automations.rules.read(own.id);
    expect((await call("automation_save",{words,id:own.id,revision:1,definition:definition({limit:2})})).refused).toMatch(/changed/);
    await call("automation_save",{words,id:own.id,revision:read().revision,name:"새 이름",definition:definition({limit:2})});
    await call("automation_save",{words,id:own.id,revision:read().revision,definition:definition({limit:3})});
    expect(read()).toMatchObject({name:"새 이름",active:3,enabled:true});
    automations.undo(own.id,read().revision);
    expect(read()).toMatchObject({name:"내 것",active:1,enabled:true});
    expect(read().by).toBeUndefined();
    // Turning it off can be taken back as well.
    await call("automation_save",{words,id:own.id,revision:read().revision,on:false});
    expect(read().enabled).toBe(false);
    automations.undo(own.id,read().revision);
    expect(read().enabled).toBe(true);
    // The user edits: that is theirs now, and an agent does not write over it.
    automations.rules.save(own.id,read().revision,{name:"내 것",project,draft:definition({limit:5})});
    expect((await call("automation_save",{words,id:own.id,revision:read().revision,definition:definition()})).refused).toMatch(/not applied yet/);
    expect((await tools({main:true})("automation_show",{id:own.id}))).toMatchObject({name:"내 것",unapplied:true,runs:[]});
});

it("leaves it off where the user has not allowed automations yet", async () => {
    const made = await tools({main:true})("automation_save",{words,name:"다른 곳",project:elsewhere,
        definition:definition({steps:[{id:"job",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"요약"}}]})});
    expect(made).toMatchObject({on:false,waits:expect.stringContaining("신뢰")});
});

it("turns off what the user wants off, also where the new content waits for them", async () => {
    const call = tools({main:true}), job = definition({steps:[{id:"job",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"요약"}}]}),
        code = definition({steps:[{id:"code",type:"code",input:{},code:"export default 1",grants:[]}]});
    const own = automations.rules.create(randomUUID(),{name:"다른 곳",project:elsewhere,draft:definition()}), read = () => automations.rules.read(own.id);
    automations.rules.activate(own.id,own.revision);
    // The version before goes on, and the agent has to say so.
    const waiting = await call("automation_save",{words,id:own.id,revision:read().revision,definition:job});
    expect(waiting).toMatchObject({on:true,version:1,waits:expect.stringContaining("신뢰")});
    // Its own draft that waits is no reason to refuse it another one.
    expect(await call("automation_save",{words,id:own.id,revision:read().revision,definition:code,on:false})).toMatchObject({on:false,waits:expect.stringContaining("코드")});
    expect(read()).toMatchObject({enabled:false,active:1,draft:{steps:[{id:"code"}]}});
    automations.undo(own.id,read().revision);
    expect(read()).toMatchObject({enabled:true,active:1});
    expect(read().draft).toBeUndefined();
});

it("gives only another name, and keeps what the user has not applied yet", async () => {
    const call = tools(), own = automations.rules.create(randomUUID(),{name:"내 것",project,draft:definition()}), read = () => automations.rules.read(own.id);
    // Off, with a draft of the user.
    await call("automation_save",{words,id:own.id,revision:1,name:"새 이름"});
    expect(read()).toMatchObject({name:"새 이름",enabled:false,draft:definition()});
    expect((await call("automation_save",{words,id:own.id,revision:read().revision,definition:definition({limit:2})})).refused).toMatch(/not applied yet/);
    automations.undo(own.id,read().revision);
    expect(read()).toMatchObject({name:"내 것",enabled:false,draft:definition()});
    expect((await call("automation_save",{words,id:own.id,revision:read().revision})).refused).toMatch(/what to change/);
});

it("looks at the events of the rule when a change of it is tried", async () => {
    const call = tools(), count = definition({steps:[{id:"many",type:"events.count",input:{minutes:60}},{id:"often",type:"condition",input:{},when:[{value:"{{steps.many.count}}",is:"above",to:2}]}]});
    const made = await call("automation_save",{words,name:"세기",definition:count});
    for (const n of [1,2,3]) pastEvents.keep(made.id,{id:"e" + n,type:"webhook",at:clock - n * 1000,data:{}});
    const event = {type:"webhook",data:{}};
    expect(await call("automation_try",{definition:count,event})).toMatchObject({outcomes:[{steps:[{},{state:"stops"}]}]});
    expect(await call("automation_try",{definition:count,event,id:made.id})).toMatchObject({outcomes:[{steps:[{},{state:"ready"}]}]});
});

it("reads rules of the version before, and keeps a draft that nobody can tell the writer of", () => {
    const file = join(home,".ccc/server/automation/rules.json"), by = {session,words,at:clock}, d = definition();
    const rule = (more: object) => ({id:randomUUID(),name:"r",enabled:false,revision:3,versions:[{version:1,at:1,definition:d},{version:2,at:2,definition:d}],reviewed:[],since:1,...more});
    const changed = rule({active:2,draft:d,by:{...by,before:{active:1,enabled:true,name:"r"}}}), switched = rule({active:1,draft:d,by:{...by,before:{active:1,enabled:true,name:"r"}}});
    const made = rule({active:1,by}), plain = rule({active:1,draft:d});
    mkdirSync(join(home,".ccc/server/automation"),{recursive:true,mode:0o700});
    writeFileSync(file,JSON.stringify({version:1,content:[changed,switched,made,plain]}),{mode:0o600});
    const {rules} = createAutomations(context,() => clock);
    expect([changed,switched,made,plain].map(r => draftOfAgent(rules.read(r.id)))).toEqual([true,false,false,false]);
    // Taking the switch back leaves the draft.
    rules.undo(switched.id,3);
    expect(rules.read(switched.id)).toMatchObject({enabled:true,active:1,draft:d});
});

it("stops a rule that suddenly starts far more often, and goes on when the user turns it on", async () => {
    const made = await tools()("automation_save",{words,name:"알림",definition:definition({limit:20})}), read = () => automations.rules.read(made.id);
    const send = (n: number) => automations.begin({id:"n" + n,type:"webhook",data:{level:"low"}},undefined,made.id).runs.length;
    for (let n = 0; n < 30; n++) expect(send(n)).toBe(1);
    expect(send(30)).toBe(0);
    expect(read()).toMatchObject({enabled:false,stopped:expect.stringContaining("30번")});
    expect(notices).toMatchObject([{kind:"failed",title:"알림",text:read().stopped}]);
    clock += 1000;
    automations.rules.enable(made.id,true);
    expect(read().stopped).toBeUndefined();
    // What is usual now is known, so the same amount does not stop it again.
    for (let n = 100; n < 135; n++) expect(send(n)).toBe(1);
    await automations.engine.idle();
});
it("knows what is usual", () => {
    const hour = 3600000, burst = (at: number, n: number) => Array.from({length:n},(_,i) => at + i);
    expect(tooOften(burst(0,29),100,0)).toBeUndefined();
    // They began while the clock was ahead.
    expect(tooOften(burst(9 * hour,30),100,0)).toBeUndefined();
    expect(tooOften(burst(0,30),100,0)).toEqual({count:30,usual:0});
    expect(tooOften([...burst(9 * hour,28),...burst(0,30)],100,0)).toEqual({count:30,usual:0});
    expect(tooOften([...burst(0,20),...burst(5 * hour,59)],5 * hour + 100,0)).toBeUndefined();
    expect(tooOften([...burst(0,20),...burst(5 * hour,60)],5 * hour + 100,0)).toEqual({count:60,usual:20});
});

it("opens a session of the user for one sentence, once the project is allowed", async () => {
    const feature = createAutomationFeature(context), run = (name: string, input: object) => feature.actions![name].run(input as never) as Promise<Record<string,unknown>>;
    const ask = {requestId:randomUUID(),text:"/clear " + words,runtime:"codex"};
    await expect(run("automationSetup",{...ask,project:elsewhere})).rejects.toMatchObject({code:"trust-needed",details:{project:elsewhere}});
    // Without Docker nothing starts, and the reason is known at once.
    ready = {ready:false,code:"engine-missing"};
    await expect(run("automationSetup",{...ask,project})).rejects.toMatchObject({code:"engine-missing"});
    expect(works).toEqual([]);
    ready = {ready:true};
    expect(await run("automationSetup",{...ask,project})).toEqual({session});
    expect(works).toMatchObject([{project,runtime:"codex",environment:"docker",profile:"team",said:true,prompt:expect.stringMatching(/^The user wants[^]*\n\/clear 알림/)}]);
    expect(await run("automationSetupState",{project,session})).toEqual({state:"running",waiting:true});
    const made = await tools()("automation_save",{words,name:"알림",definition:definition()});
    expect(await run("automationSetupState",{project,session})).toMatchObject({rule:made.id});
    expect(await run("automationUndo",{rule:made.id,revision:made.revision})).toEqual({gone:true});
    feature.stop?.();
});
