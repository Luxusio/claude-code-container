import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { Definition, StepDefinition } from "../automation/domain/rule.js";
import { status } from "../automation/domain/run.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { DelegationService, NewNotice, PluginService, Work, WorkOutcome } from "../server/presentation/services.js";
import { untouchedServer } from "./helpers/server-control.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real engine, storage and rules. Stand-ins: the delegation service with its jobs, sessions, accounts, environments and Inbox. */
interface Job { id: string; work: Work; outcome: WorkOutcome; at: number }
let home: string, clock: number, project: string, checkout: string, other: string, context: FeatureContext, jobs: Job[], notices: Map<string,NewNotice>;
let refusal: {code: string; details?: object} | undefined, cancelled: string[], lookup: ReturnType<typeof vi.fn<DelegationService["outcome"]>>;
const report = vi.fn(), servers: ReturnType<typeof createAutomations>[] = [];
const refused = (code: string, details?: object) => Object.assign(new Error(code),{code,...(details ? {details} : {})});

beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    for (const name of ["app","other"]) mkdirSync(join(home,name));
    const projects = nativeProjects();
    ({project:{id:project},checkout:{id:checkout}} = projects.open(join(home,"app")));
    projects.trust(project,true);
    other = projects.connect(project,join(home,"other")).checkouts[1].id;
    clock = Date.parse("2026-12-21T00:00:00Z");
    jobs = []; notices = new Map(); refusal = undefined; cancelled = [];
    lookup = vi.fn<DelegationService["outcome"]>(async (_p,id) => jobs.find(j => j.id === id)?.outcome ?? Promise.reject(refused("not-found")));
    const delegation: DelegationService = {registry:() => undefined,said:() => undefined,asks:() => undefined,
        async start(work) {
            const known = jobs.find(j => j.work.requestId === work.requestId);
            if (known) return {session:known.id};
            if (refusal) throw Object.assign(new Error(refusal.code),refusal);
            const job = {id:randomUUID(),work,outcome:{state:"running" as const},at:clock};
            jobs.push(job);
            context.events.publish({type:"delegate.changed",project,session:job.id});
            context.events.publish({type:"session.started",project,session:job.id,data:{runtime:work.runtime,checkouts:[work.checkout ?? checkout],requestId:work.requestId}});
            return {session:job.id};
        },
        find:async (_p,requestId) => jobs.find(j => j.work.requestId === requestId)?.id,outcome:(...args) => lookup(...args),
        async decide(_p,id,field,value) { const {fields} = jobs.find(j => j.id === id)!.outcome; fields![field] = value; },wait:() => Promise.reject(new Error("A run must not hold a wait.")),
        rest:async () => false,
        async cancel(_p,id) { cancelled.push(id); const job = jobs.find(j => j.id === id)!; if (job.outcome.state === "running") end(job,{state:"cancelled"}); }};
    context = {projects,server:untouchedServer(),owner:undefined as never,operations:undefined as never,events:createEvents(() => clock,report),origin:() => "",report,
        sessions:{list:async () => ({sessions:jobs.map(j => ({id:j.id,project,...(j.outcome.state === "running" ? {state:"running",createdAt:j.at} : {state:"exited"}),refs:{runtime:j.work.runtime,cwdRef:j.work.checkout ?? checkout,checkouts:[j.work.checkout ?? checkout]}}))}),start:async () => { throw refused(refusal!.code,refusal!.details); }} as never,
        services:{contributions:localRegistry(),delegation,inbox:{raise(n) { notices.set(n.key,n); return n.key; },close(key) { notices.delete(key); },onAnswer() { /* not needed */ }}}};
});
afterEach(async () => {
    for (const s of servers.splice(0)) { s.stop(); await s.engine.idle(); }
    vi.unstubAllEnvs();
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
    rmSync(home,{recursive:true,force:true});
});
/** The end of a session comes first, then the answer can be read. */
function end(job: Job, outcome: WorkOutcome) {
    context.events.publish({type:"session.ended",project,session:job.id,data:{runtime:job.work.runtime}});
    job.outcome = outcome;
    context.events.publish({type:"delegate.changed",project,session:job.id});
}
async function serve() {
    const s = createAutomations(context,() => clock);
    servers.push(s);
    await s.open();
    await s.engine.idle();
    return s;
}
type Server = Awaited<ReturnType<typeof serve>>;
const step = (id: string, type: string, input: StepDefinition["input"] = {}, more: Partial<StepDefinition> = {}): StepDefinition => ({id,type,input,...more});
const job = (input: StepDefinition["input"] = {}, id = "job") => step(id,"session.delegate",{runtime:"codex",environment:"local",prompt:"요약: {{issue.key}}",...input});
const manual = (steps: StepDefinition[], more: Partial<Definition> = {}): Definition => ({trigger:{type:"manual",settings:{}},steps,limit:3,...more});
function enable(s: Server, draft: Definition) {
    const rule = s.rules.create(randomUUID(),{name:"규칙",project,draft});
    s.rules.review(rule.id,s.rules.unread(rule,draft).map(u => u.hash));
    s.rules.activate(rule.id,rule.revision);
    s.publishRules();
    return rule.id;
}
async function start(s: Server, draft: Definition) { const {run} = s.start(enable(s,draft),randomUUID(),{issue:{key:"A-1"}}); await s.engine.idle(); return run; }
const state = (s: Server, run: string) => status(s.run(run));
const later = async (s: Server, ms: number) => { clock += ms; await s.engine.tick(); await s.engine.idle(); };

it("delegates one job, waits for it across servers without holding anything, and hands its answer on", async () => {
    const s = await serve();
    const run = await start(s,manual([job({checkout:other,checkouts:[checkout]}),job({prompt:"검토: {{steps.job.answer}}"},"next")]));
    expect(jobs.map(j => j.work)).toEqual([{requestId:s.run(run).activities.job.requestId,project,checkout:other,checkouts:[checkout],environment:"local",runtime:"codex",prompt:"요약: A-1",title:"규칙 A-1"}]);
    expect(state(s,run)).toMatchObject({status:"event",wait:{cause:"job",session:jobs[0].id}});
    const facts = s.runs.facts(run).length;
    for (let i = 0; i < 4; i++) await later(s,900000);
    expect(s.runs.facts(run)).toHaveLength(facts);
    s.stop();
    // It ends while no server runs.
    const text = "끝\u0000".repeat(12000);
    end(jobs[0],{state:"completed",answer:text});
    const next = await serve();
    expect(jobs).toHaveLength(2);
    const output = next.run(run).activities.job.output as {answer: string};
    expect(output).toEqual({session:jobs[0].id,project,checkout:other,runtime:"codex",answer:"끝".repeat(12000),shortened:false,untrusted:true});
    expect(jobs[1].work.prompt).toBe("검토: " + output.answer);
    end(jobs[1],{state:"completed",answer:"x".repeat(32768)});
    await next.engine.idle();
    expect([state(next,run).status,next.run(run).activities.next.output]).toMatchObject(["done",{shortened:true}]);
    expect((next.run(run).activities.next.output as {answer: string}).answer).toHaveLength(20000);
});

it("ends the job of a cancelled run, and lets it go on while the run is paused", async () => {
    const s = await serve(), draft = manual([job()]), paused = await start(s,draft);
    s.engine.pause(paused);
    await s.engine.idle(); await new Promise(setImmediate);
    expect([cancelled,jobs[0].outcome.state]).toEqual([[],"running"]);
    end(jobs[0],{state:"completed",answer:"다 됨"});
    s.engine.resume(paused);
    await s.engine.idle();
    expect(s.run(paused)).toMatchObject({ended:{outcome:"done"},activities:{job:{output:{answer:"다 됨"}}}});
    // Paused first, then cancelled.
    const run = await start(s,draft);
    s.engine.pause(run);
    await new Promise(setImmediate);
    s.engine.cancel(run);
    await vi.waitFor(() => expect(cancelled).toEqual([jobs[1].id]));
    await later(s,900000);
    expect([state(s,run).status,jobs.length]).toEqual(["cancelled",2]);
});

it("asks the user about a job whose outcome nobody knows, and never runs it again by itself", async () => {
    const s = await serve(), run = await start(s,manual([job()]));
    end(jobs[0],{state:"unknown"});
    await s.engine.idle();
    expect(state(s,run)).toMatchObject({status:"unconfirmed",wait:{session:jobs[0].id,question:expect.stringContaining("어떻게 끝났는지 알 수 없습니다")}});
    s.engine.answer(run,state(s,run).wait!.id,{choice:"recheck"});
    await s.engine.idle();
    expect([state(s,run).status,jobs.length]).toEqual(["unconfirmed",1]);
    // A later server found the answer after all.
    jobs[0].outcome = {state:"completed",answer:"늦은 답"};
    s.engine.answer(run,state(s,run).wait!.id,{choice:"recheck"});
    await s.engine.idle();
    expect(s.run(run)).toMatchObject({ended:{outcome:"done"},activities:{job:{output:{answer:"늦은 답"}}}});
    // It did its work, but its text is gone.
    const second = await start(s,manual([job()]));
    end(jobs[1],{state:"completed"});
    await s.engine.idle();
    expect(state(s,second)).toMatchObject({status:"unconfirmed",wait:{question:expect.stringContaining("답변이 남아 있지 않습니다")}});
    // The record of the session is gone as well. The run still knows that it had one.
    const third = await start(s,manual([job()]));
    jobs.splice(2,1);
    await later(s,900000);
    expect([state(s,third).status,jobs.length]).toEqual(["unconfirmed",2]);
    expect(report).toHaveBeenCalled(); report.mockReset();
    // Ending the run ends what may still run.
    s.engine.answer(second,state(s,second).wait!.id,{choice:"stop"});
    await vi.waitFor(() => expect(cancelled).toEqual([jobs[1].id]));
    s.engine.answer(third,state(s,third).wait!.id,{choice:"done"});
    await s.engine.idle();
    expect(state(s,third).status).toBe("done");
});

it("fails with the reason of the job, and a retry starts a new one", async () => {
    const s = await serve(), run = await start(s,manual([job({minutes:30})]));
    end(jobs[0],{state:"failed",reason:"No login"});
    await s.engine.idle();
    expect(s.run(run).activities.job).toMatchObject({state:"failed",error:{code:"job-failed",message:expect.stringContaining("No login"),details:{session:jobs[0].id}}});
    s.engine.retry(run,"job",1);
    await s.engine.idle();
    expect([jobs.length,state(s,run).status,s.run(run).activities.job.session]).toEqual([2,"event",jobs[1].id]);
    // The time counts from the start of the job itself.
    await later(s,29 * 60000);
    expect([state(s,run).status,cancelled]).toEqual(["event",[]]);
    await later(s,60000);
    expect(cancelled).toEqual([jobs[1].id]);
    expect(s.run(run).activities.job).toMatchObject({state:"failed",error:{code:"time-limit",message:expect.stringContaining("30분")}});
});
it("names the time limit only if it ended the job, also in a later server", async () => {
    let s = await serve();
    const [run,mine] = [await start(s,manual([job({minutes:30})])),await start(s,manual([job({minutes:30})]))];
    // The user ended the second one himself. Nobody looks before the time is over.
    jobs[1].outcome = {state:"cancelled"};
    const cancel = vi.spyOn(context.services.delegation!,"cancel").mockImplementationOnce(async (_p,id) => {
        // The run must know the reason before the job ends.
        expect(s.run(run).activities.job.late).toBe(true);
        jobs.find(j => j.id === id)!.outcome = {state:"cancelled"};
        throw refused("unanswered");
    });
    await later(s,30 * 60000);
    expect(report).toHaveBeenCalledOnce(); report.mockReset();
    s.stop();
    s = await serve();
    expect(cancel.mock.calls.map(c => c[1])).toEqual([jobs[0].id]);
    expect([run,mine].map(r => s.run(r).activities.job.error)).toMatchObject([{code:"time-limit",message:expect.stringContaining("30분")},{code:"cancelled",message:"맡긴 작업이 취소됐습니다."}]);
    // A new attempt has its own time.
    s.engine.retry(run,"job",1);
    await s.engine.idle();
    expect(s.run(run).activities.job).toMatchObject({state:"waiting",late:undefined});
});

it("waits with the reason while there is no container, login, limit or room, for a job and for a terminal", async () => {
    let ready: object = {ready:false,reason:"none"}, room: object = {available:false,reason:"login"}, used = 0;
    const usageOf = vi.fn(async () => ({state:"ready",windows:[{label:"5h",remaining:used,reset:clock + 5000000}]}));
    // New sessions start on this computer. A step in Docker still uses the profile that the user picked for Docker.
    context.services.environments = {standard:() => ({environment:"local",profile:"work"}),ready:vi.fn(async () => ({environment:"docker",profile:"work",...ready}))} as never;
    context.services.accounts = {capacity:vi.fn(async () => room),usageOf} as never;
    const s = await serve(), account = randomUUID(), run = await start(s,manual([job({environment:"docker",account})]));
    expect(state(s,run)).toMatchObject({status:"limit",wait:{cause:"container",key:"environment.changed:" + project,question:expect.stringContaining("준비되지 않았습니다")}});
    expect([...notices.values()].map(n => n.text)).toEqual([expect.stringContaining("준비되지 않았습니다")]);
    ready = {ready:true};
    const tried = async () => { context.events.publish({type:"environment.changed",project}); context.events.publish({type:"account.changed"}); await s.engine.idle(); return state(s,run); };
    expect(await tried()).toMatchObject({status:"limit",wait:{cause:"login"}});
    room = {available:true};
    // The chosen account is full, although another one of the profile has room.
    expect(await tried()).toMatchObject({status:"limit",wait:{cause:"account",until:clock + 5000000}});
    used = 50;
    refusal = {code:"replace-needed"};
    expect((await tried()).wait).toMatchObject({cause:"container",question:expect.stringContaining("교체하세요")});
    for (const [code,cause] of [["account-login","login"],["environment-not-ready","container"],["account-limit","account"]]) { refusal = {code}; expect(await tried(),code).toMatchObject({status:"limit",wait:{cause}}); }
    refusal = {code:"limit"};
    expect((await tried()).wait).toMatchObject({key:"delegate.changed:" + project,question:expect.stringContaining("가득 찼습니다")});
    expect(jobs).toEqual([]);
    refusal = undefined;
    await later(s,60000);
    expect(jobs.map(j => [j.work.profile,j.work.account])).toEqual([["work",account]]);
    expect(notices.size).toBe(0);
    refusal = {code:"environment-not-ready"};
    expect(state(s,await start(s,manual([step("go","session.start",{runtime:"claude",environment:"docker"})])))).toMatchObject({status:"limit",wait:{cause:"container"}});
    for (const [code,status] of [["runtime-missing","limit"],["unsupported","failed"]]) {
        refusal = {code};
        expect(state(s,await start(s,manual([job()]))).status,code).toBe(status);
    }
});

it("tries a chosen account again some hours after it was used up without a word about its reset", async () => {
    let checkedAt = clock;
    context.services.environments = {standard:() => ({environment:"docker",profile:"work"}),ready:vi.fn(async () => ({environment:"docker",profile:"work",ready:true}))} as never;
    context.services.accounts = {capacity:vi.fn(async () => ({available:true})),usageOf:vi.fn(async () => ({state:"ready",windows:[{label:"5h",remaining:0}],checkedAt}))} as never;
    const s = await serve(), run = await start(s,manual([job({environment:"docker",account:randomUUID()})]));
    expect(state(s,run)).toMatchObject({status:"limit",wait:{cause:"account"}});
    checkedAt = clock - 5 * 3600000;
    context.events.publish({type:"account.changed"}); await s.engine.idle();
    expect(jobs).toHaveLength(1);
});

it("starts nothing in a preview, and nothing after a run was cancelled before the start", async () => {
    const s = await serve(), find = vi.spyOn(context.services.delegation!,"find"), draft = manual([job({minutes:5}),step("use","transform",{text:"{{steps.job.answer}}"}),job({profile:"work"},"wrong")]);
    const {steps} = await s.preview(draft,project,{type:"manual",data:{issue:{key:"A-1"}}});
    expect(steps.map(x => x.state)).toEqual(["ready","later","invalid"]);
    expect(steps[0].shows).toMatchObject({folder:join(home,"app"),environment:"local",runtime:"codex",minutes:5,prompt:"요약: A-1"});
    expect([find.mock.calls.length,jobs.length,lookup.mock.calls.length]).toEqual([0,0,0]);
    // An event alone cannot choose the command, nor reach the options of the CLI.
    expect(s.rules.check(manual([job({prompt:"{{issue.key}}"})]),project).map(p => p.text)).toEqual(["맡길 작업: 고정된 문구로 시작해야 합니다."]);
    let check = () => { /* set below */ };
    context.services.environments = {standard:() => ({environment:"docker",profile:"default"}),ready:() => new Promise(done => { check = () => done({environment:"docker",profile:"default",ready:true}); })} as never;
    const {run} = s.start(enable(s,manual([job({environment:"docker"})])),randomUUID(),{issue:{key:"A-1"}});
    await vi.waitFor(() => expect(s.run(run).activities.job?.state).toBe("started"));
    await new Promise(setImmediate); await new Promise(setImmediate);
    s.engine.cancel(run);
    check();
    await vi.waitFor(() => expect(s.run(run).activities.job.withdrawn).toBe(true));
    expect(jobs).toEqual([]);
});

it("does not start a rule again through any event of its own job", async () => {
    const s = await serve();
    const rules = ["session.started","session.ended","delegate.changed"].map(event => enable(s,{trigger:{type:"event",settings:{event}},limit:3,steps:[job({prompt:"다시"})]}));
    const runs = () => rules.map(rule => s.runs.list().filter(r => r.rule === rule && r.chain.length === 1).length);
    // Work of the user, which each of them may answer once.
    context.events.publish({type:"session.started",project,session:randomUUID(),data:{runtime:"shell",checkouts:[checkout]}});
    await s.engine.idle();
    for (let i = 0; i < 12; i++) { const open = jobs.find(j => j.outcome.state === "running"); if (open) end(open,{state:"completed",answer:"."}); await s.engine.idle(); }
    expect(jobs.every(j => j.outcome.state === "completed")).toBe(true);
    expect(runs()[0]).toBe(1);
    // Each rule at most once in one chain, so three rules cannot go on forever.
    expect(s.runs.list().every(r => new Set(r.chain).size === r.chain.length)).toBe(true);
});

it("lets code delegate a job under the same rules", async () => {
    const s = await serve(), code = "export default async (ccc: any) => { const {answer} = await ccc.call('session.delegate',{runtime:'codex',environment:'local',prompt:'코드'}); return {answer}; }";
    const run = await start(s,manual([step("code","code",{},{code,grants:["session.delegate"]})]));
    expect(state(s,run)).toMatchObject({status:"event",step:"code/0",wait:{session:jobs[0].id}});
    end(jobs[0],{state:"completed",answer:"됨"});
    await s.engine.idle();
    expect([jobs.length,s.run(run).activities.code.output]).toEqual([1,{answer:"됨"}]);
});

it("explains both ways to use an agent, with a Korean title for every field", async () => {
    const {operations} = await createAutomationFeature(context).actions!.automationCatalog.run({} as never) as {operations: {id: string; title: string; input: any; output: any}[]};
    const [open,delegate] = ["session.start","session.delegate"].map(id => operations.find(o => o.id === id)!);
    expect([open.title,delegate.title]).toEqual(["터미널 세션 열기","에이전트에게 작업 맡기기"]);
    expect(open.input.description).toContain(delegate.title);
    expect(delegate.input.description).toContain(open.title);
    for (const field of [...Object.values<any>(delegate.input.properties),...Object.values<any>(delegate.output.properties)]) expect(field.title).toMatch(/[가-힣]/);
});

it("notices the end of a job that comes during its second look as well", async () => {
    const s = await serve();
    // The start itself is the first event. The job ends while the step reads its state for the second time.
    let looks = 0;
    lookup.mockImplementation(async (_p,id) => {
        const found = jobs.find(j => j.id === id)!, before = {...found.outcome};
        looks++;
        if (looks === 2) end(found,{state:"failed",reason:"exit 3"} as WorkOutcome);
        return before;
    });
    const run = await start(s,manual([job()]));
    expect([looks,state(s,run).status]).toEqual([2,"event"]);
    await later(s,1000);
    expect(state(s,run)).toMatchObject({status:"failed"});
});

it("asks the user what the agent could not find out, one by one, and never takes it for a no", async () => {
    const boolean = (name: string, title: string) => ({name,title,type:"boolean"});
    const s = await serve(), run = await start(s,manual([job({fields:[boolean("severe","심각한 문제인가"),boolean("fixable","고칠 수 있나")]}),
        step("no","transform",{is:"아님"},{when:[{value:"{{steps.job.fields.severe}}",is:"equals",to:false}]}),step("yes","transform",{is:"맞음"},{when:[{value:"{{steps.job.fields.severe}}",is:"equals",to:true}]})]));
    end(jobs[0],{state:"completed",answer:"기록이 모자랍니다",fields:{severe:"unknown",fixable:"unknown"}});
    await s.engine.idle();
    const first = state(s,run).wait!;
    expect(first).toMatchObject({reason:"answer",session:jobs[0].id,question:expect.stringMatching(/심각한 문제인가[^]*기록이 모자랍니다/),choices:[{id:"severe=yes",label:"예"},{id:"severe=no",label:"아니요"}]});
    expect([...notices.values()].at(-1)).toMatchObject({kind:"question",reply:false});
    expect(() => s.engine.answer(run,first.id,{text:"글쎄"})).toThrow(/고르세요/);
    s.engine.answer(run,first.id,{choice:"severe=yes"});
    await s.engine.idle();
    const second = state(s,run).wait!;
    expect(second.question).toContain("고칠 수 있나");
    s.engine.answer(run,second.id,{choice:"fixable=no"});
    await s.engine.idle();
    expect(s.run(run)).toMatchObject({ended:{outcome:"done"},activities:{job:{output:{fields:{severe:true,fixable:false}}},no:{state:"skipped"},yes:{output:{is:"맞음"}}}});
    expect(jobs).toHaveLength(1);
});

it("opens nothing in a project that the user has not let automations work in, and asks for that when a rule is turned on", async () => {
    const s = await serve(), draft = manual([job(),job({},"later")]), trust = (on: boolean) => { context.projects.trust(project,on); context.events.publish({type:"project.changed"}); };
    trust(false);
    expect(() => enable(s,draft)).toThrow(expect.objectContaining({code:"trust-needed",details:{project}}));
    const [rule] = s.rules.list();
    expect(rule.enabled).toBe(false);
    // Nothing of it works in the project.
    enable(s,manual([step("note","transform",{a:1})]));
    trust(true);
    s.rules.activate(rule.id,rule.revision);
    s.publishRules();
    const {run} = s.start(rule.id,randomUUID(),{issue:{key:"A-1"}});
    await s.engine.idle();
    trust(false);
    end(jobs[0],{state:"completed",answer:"다 됨"});
    await s.engine.idle();
    expect([state(s,run),jobs.length]).toMatchObject([{status:"limit",wait:{cause:"trust",question:expect.stringContaining("신뢰")}},1]);
    expect([...notices.values()]).toMatchObject([{kind:"limit"}]);
    trust(true);
    await s.engine.idle();
    expect([jobs.length,notices.size]).toEqual([2,0]);
    // The user's own start asks as well, and leaves no run behind.
    trust(false);
    expect(() => s.start(rule.id,randomUUID(),{issue:{key:"A-1"}})).toThrow(expect.objectContaining({code:"trust-needed",details:{project}}));
    expect(s.runs.list()).toHaveLength(1);
    // Taken back while it is off, so turning it on asks again.
    s.rules.enable(rule.id,false);
    trust(false);
    expect(() => s.rules.enable(rule.id,true)).toThrow(expect.objectContaining({code:"trust-needed"}));
});

it("calls a skill by the name that the CLI knows, waits for its plugin, and refuses one that nobody can call", async () => {
    let skills = [{plugin:"ops",skill:"find-cause",command:"cause",description:"",callable:true,automatic:true},{plugin:"ops",skill:"hidden",command:"hidden",description:"",callable:false,automatic:true}];
    context.services.plugins = {names:() => [],skillList:async () => skills} as unknown as PluginService;
    const s = await serve(), all = skills, wanted = {plugin:"ops",skill:"find-cause"};
    skills = [];
    // The text of an event may be all of the input, because the skill is the command.
    const run = await start(s,manual([job({runtime:"claude",prompt:"{{issue.key}}",skill:wanted})]));
    expect([state(s,run),jobs.length]).toMatchObject([{status:"limit",wait:{cause:"plugin",question:"플러그인 ops을(를) 이 프로젝트에서 켜세요. 켜면 이어서 진행합니다."}},0]);
    skills = all;
    context.events.publish({type:"plugin.changed",data:{plugin:"ops"}});
    await s.engine.idle();
    expect(jobs.map(j => [j.work.prompt,j.work.skill])).toEqual([["A-1",{plugin:"ops",command:"cause"}]]);
    // An event can also leave nothing to say. The skill itself says what to do.
    await start(s,manual([job({prompt:"",skill:{skill:"review"}})]));
    expect(jobs.at(-1)!.work).toMatchObject({prompt:"",skill:{command:"review"}});
    jobs.pop();
    // The user's own skill is in no list of CCC.
    await start(s,manual([job({skill:{skill:"review"}})]));
    expect(jobs[1].work.skill).toEqual({command:"review"});
    const refused = await start(s,manual([job({skill:{plugin:"ops",skill:"hidden"}})])), old = await start(s,manual([job({runtime:"antigravity",skill:wanted})])), gone = await start(s,manual([job({skill:{plugin:"ops",skill:"other"}})]));
    expect([state(s,refused).status,state(s,old).status,state(s,gone).wait?.question,jobs.length]).toEqual(["failed","failed",expect.stringContaining("스킬 other이 없습니다"),2]);
    expect(() => enable(s,manual([job({prompt:"{{issue.key}}"})]))).toThrow();
});

it("lets the next AI block go on in the same conversation, unless it wants a fresh view or works elsewhere", async () => {
    const s = await serve(), run = await start(s,manual([job(),step("note","transform",{a:1}),job({prompt:"고쳐 줘"},"fix"),job({prompt:"검토",fresh:true},"review"),job({prompt:"문서",checkout:other},"doc")]));
    // Its result is there, and its CLI still ends.
    jobs[0].outcome = {state:"completed",answer:"원인"};
    const list = context.sessions.list;
    context.sessions.list = async (...args) => { const found = await list(...args); return {...found,sessions:found.sessions.map(x => ({...x,state:"running"}))} as typeof found; };
    context.events.publish({type:"delegate.changed",project,session:jobs[0].id});
    await s.engine.idle();
    expect([state(s,run),jobs.length]).toMatchObject([{status:"event",wait:{cause:"job",key:"session.ended:" + jobs[0].id}},1]);
    context.sessions.list = list;
    context.events.publish({type:"session.ended",project,session:jobs[0].id});
    await s.engine.idle();
    expect(jobs[1].work).toMatchObject({prompt:"고쳐 줘",continues:jobs[0].id});
    end(jobs[1],{state:"completed",answer:"b"});
    await s.engine.idle();
    end(jobs[2],{state:"completed",answer:"c"});
    await s.engine.idle();
    expect(jobs.slice(2).map(j => [j.work.prompt,"continues" in j.work,"fresh" in j.work])).toEqual([["검토",false,false],["문서",false,false]]);
    end(jobs[3],{state:"completed",answer:"d"});
    await s.engine.idle();
    // Without its session the words of the next block would mean nothing to a new agent.
    const lost = await start(s,manual([job(),job({},"next")]));
    context.sessions.list = async () => ({sessions:[]}) as never;
    end(jobs[4],{state:"completed",answer:"e"});
    await s.engine.idle();
    expect([state(s,lost).status,s.run(lost).activities.next.error?.code,jobs.length]).toEqual(["failed","job-failed",5]);
});
