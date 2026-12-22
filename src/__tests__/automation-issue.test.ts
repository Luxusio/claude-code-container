import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jira } from "../../scripts/real-tests/integration-standins.mjs";
import type { Blocked } from "../account/domain/index.js";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { StepDefinition } from "../automation/domain/rule.js";
import { status } from "../automation/domain/run.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { waitLimit } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The queue of the present server, so that a test can wait for a look of it. */
let queue: {pump(): Promise<void>};
vi.mock("../integration/application/index.js",async original => {
    const all = await original<typeof import("../integration/application/index.js")>();
    return {...all,createStarter:(...ports: Parameters<typeof all.createStarter>) => {
        const made = all.createStarter(...ports);
        queue = made;
        return made;
    }};
});
/** Real integration and engine. Stand-ins: Jira, the accounts, the preparation of folders and the sessions. */
const token = "tok-1", report = vi.fn();
let home: string, clock: number, project: string, checkout: string, tracker: Awaited<ReturnType<typeof jira>>, context: FeatureContext;
let sessions: {id: string; project: string; state: string; requestId: string; prompt?: string; refs: object}[];
let capacity: () => Promise<{available: true} | ({available: false} & Blocked)>, prepare: () => Promise<void>, asking: () => Promise<void>;
/** The terminal owner: `silent` gives no answer, `lost` opens the session and then gives none. */
let owner: "well" | "silent" | "lost";
let integration: ReturnType<typeof createIntegrationFeature>, s: ReturnType<typeof createAutomations>;
const call = async (name: string, input: object) => { const {input:schema,run} = integration.actions!["integration" + name]; return await run(schema.parse(input) as never) as {id: string; state: string}; };
let revision = 0;
const map = (...match: string[]) => call("MappingSave",{revision:revision++,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"docker",prompt:"/talos:develop {{issue.key}}",
    solutions:[{id:randomUUID(),name:"TMF",match,project,repositories:[{repository:checkout,mode:"shared",bases:[{cycle:"정기",branch:"develop"}]}]}]}});

beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    const {fetch} = globalThis;
    vi.stubGlobal("fetch",async (...args: Parameters<typeof fetch>) => { await asking(); return fetch(...args); });
    mkdirSync(join(home,"app"));
    const projects = nativeProjects();
    ({project:{id:project},checkout:{id:checkout}} = projects.open(join(home,"app")));
    tracker = await jira(token,[1,2,3,4,5,6].map(n => ({key:"AB-" + n,versions:[n === 4 || n === 5 ? "Other" : "TMF 1"],cycle:"정기"})));
    clock = Date.now(); sessions = []; revision = 0;
    capacity = async () => ({available:true}); prepare = asking = async () => undefined; owner = "well";
    const silence = () => Object.assign(new Error("no answer"),{code:"owner-unresponsive"});
    const events = createEvents(() => clock,report);
    context = {projects,owner:{},events,operations:nativeOperations(),report,origin:() => "",services:{extensions:localRegistry(),accounts:{capacity:() => capacity()},
        repositories:{list:() => [{id:checkout,name:"app",checkouts:[checkout]}],prepare:async () => { await prepare(); return {checkouts:[{repository:checkout,checkout,path:"",branch:"",base:""}]}; }}},sessions:{
        async list() { if (owner !== "well") throw silence(); return {sessions}; },
        async start({requestId,prompt}: {requestId: string; prompt?: {text: string}}) {
            if (owner === "silent") throw silence();
            const known = sessions.find(x => x.requestId === requestId);
            if (known) return known;
            const made = {id:randomUUID(),project,state:"running",completed:false,requestId,prompt:prompt?.text,refs:{runtime:"claude",cwdRef:checkout,checkouts:[checkout]}};
            sessions.push(made);
            if (owner === "lost") throw silence();
            return made;
        }}} as unknown as FeatureContext;
    await serve();
    const {id} = await call("ConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
    await call("TokenSet",{id,token,baseUrl:tracker.url});
    await map("TMF *");
});
async function serve() {
    integration = createIntegrationFeature(context,{timeoutMs:2000,tickMs:50,answerMs:2 * waitLimit});
    s = createAutomations(context,() => clock);
    await integration.start!();
    await s.open();
}
const end = async () => { s.stop(); await integration.stop!(); await s.engine.idle(); };
afterEach(async () => {
    await end();
    tracker.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
function make(limit: number, ...more: StepDefinition[]) {
    const rule = s.rules.create(randomUUID(),{name:"이슈",draft:{trigger:{type:"manual",settings:{}},limit,steps:[{id:"start",type:"issue.start",input:{issue:"{{key}}"}},...more]}});
    s.rules.activate(rule.id,1);
    return rule.id;
}
const wait: StepDefinition = {id:"wait",type:"session.wait",input:{session:"{{steps.start.session}}"}};
const begin = async (of: string, key: string) => { const {run} = s.start(of,randomUUID(),{key}); await s.engine.idle(); clock++; return run; };
const shown = (run: string) => { const {status:now,wait} = status(s.run(run)); return [now,wait?.cause]; };
const opened = () => sessions.map(x => x.prompt?.split(" ")[1]);
/** The queue looks twice at everything as it is now, and what it began by that has ended. A preparation that a test holds up would never end. */
const looks = async () => {
    for (let n = 0; n < 2; n++) {
        await queue.pump();
        const busy = async () => ((await call("State",{})) as unknown as {records: {state: string; reason?: string}[]}).records.filter(r => r.state === "starting" && r.reason === undefined);
        await vi.waitFor(async () => expect(await busy()).toEqual([]));
        await s.engine.idle();
    }
};
const over = async (n: number) => { sessions[n].state = "exited"; context.events.publish({type:"session.ended",project,session:sessions[n].id,data:{}}); await s.engine.idle(); };
/** Real files, servers and timers take part, and a busy computer needs longer than the usual second. */
const until = (check: () => unknown) => vi.waitFor(check,{timeout:20000});
const later = async (ms: number) => { clock += ms; await s.engine.tick(); await s.engine.idle(); };
/** As CCC stored it. The page gets less. */
const record = (key: string) => (JSON.parse(readFileSync(join(home,".ccc/server/integration/issues.json"),"utf8")).content as {id: string; key: string; state: string}[]).find(r => r.key === key);

it("never starts the issue of a cancelled or paused run, and lets other issues pass one without a mapping",async () => {
    await call("LimitSave",{limit:1});
    const rule = make(3);
    const first = await begin(rule,"AB-1"), cancelled = await begin(rule,"AB-2"), paused = await begin(rule,"AB-3");
    expect([shown(first),shown(cancelled),shown(paused)]).toEqual([["done",undefined],["limit","places"],["limit","places"]]);
    s.engine.cancel(cancelled); s.engine.pause(paused);
    await until(() => expect([cancelled,paused].map(run => s.run(run).activities.start.withdrawn)).toEqual([true,true]));
    await over(0);
    await looks();
    expect(opened()).toEqual(["AB-1"]);
    s.engine.resume(paused);
    await s.engine.idle();
    expect([shown(paused)[0],opened().at(-1)]).toEqual(["done","AB-3"]);

    // Two issues without a mapping do not keep the only place of their rule.
    await call("LimitSave",{limit:5});
    const narrow = make(1), waiting = [await begin(narrow,"AB-4"),await begin(narrow,"AB-5")];
    expect(waiting.map(shown)).toEqual([["time","setup"],["time","setup"]]);
    expect(shown(await begin(narrow,"AB-2"))[0]).toBe("done");
},60000);

it("opens no session for a run that is cancelled while its issue is still being prepared",async () => {
    const rule = make(3);
    let reached = 0, go = () => { /* set below */ };
    const hold = () => { reached++; return new Promise<void>(done => { go = done; }); };
    for (const [key,block] of [["AB-1",() => { asking = hold; }],["AB-1",() => { capacity = async () => { await hold(); return {available:true}; }; }],["AB-2",() => { prepare = hold; }]] as const) {
        const before = reached;
        block();
        const {run} = s.start(rule,randomUUID(),{key});
        await until(() => expect(reached).toBe(before + 1));
        s.engine.cancel(run);
        await new Promise(done => setTimeout(done,20));
        asking = prepare = async () => undefined; capacity = async () => ({available:true});
        go();
        await until(() => expect(s.run(run).activities.start.withdrawn).toBe(true));
        await looks();
        expect([shown(run)[0],opened()]).toEqual(["cancelled",[]]);
    }
    // The server ends before the preparation does. The next one must not finish the start.
    prepare = () => { reached++; return new Promise(() => { /* never */ }); };
    const seen = reached, {run} = s.start(rule,randomUUID(),{key:"AB-3"});
    await until(() => expect(reached).toBe(seen + 1));
    s.engine.cancel(run);
    await until(async () => expect(record("AB-3")).toMatchObject({state:"starting",withdrawn:true}));
    await end();
    prepare = async () => undefined;
    await serve();
    await until(async () => expect(record("AB-3")).toMatchObject({state:"dismissed"}));
    await looks();
    expect(opened()).toEqual([]);

    // The user asks for the same issue meanwhile: then it is his, and cancelling the run changes nothing.
    prepare = hold;
    const last = s.start(rule,randomUUID(),{key:"AB-6"}).run, count = reached;
    await until(() => expect(reached).toBe(count + 1));
    const [{id:connection}] = ((await call("State",{})) as unknown as {connections: {id: string}[]}).connections;
    const own = call("IssueStart",{connection,key:"AB-6"});
    await until(async () => expect(record("AB-6")).toMatchObject({origin:"manual"}));
    s.engine.cancel(last);
    await new Promise(done => setTimeout(done,20));
    go();
    expect(await own).toMatchObject({state:"started"});
    expect(opened()).toEqual(["AB-6"]);
},60000);

it("starts an issue that waited for a mapping only when its run has a place again",async () => {
    await call("LimitSave",{limit:5});
    const rule = make(1,wait);
    const [four,five] = [await begin(rule,"AB-4"),await begin(rule,"AB-5")], one = await begin(rule,"AB-1");
    expect([four,five,one].map(shown)).toEqual([["time","setup"],["time","setup"],["event",undefined]]);
    // A change that does not help leaves them where they are.
    await map("TMF *","Else");
    await looks();
    expect([four,five].map(shown)).toEqual([["time","setup"],["time","setup"]]);
    await map("TMF *","Other");
    await until(() => expect([four,five].map(shown)).toEqual([["queued",undefined],["queued",undefined]]));
    await looks();
    expect(opened()).toEqual(["AB-1"]);
    await over(0);
    await until(() => expect([four,five,one].map(r => shown(r)[0])).toEqual(["event","queued","done"]));
    expect(opened()).toEqual(["AB-1","AB-4"]);
    expect(s.run(four).activities.start.output).toMatchObject({session:sessions[1].id});
    await over(1);
    await until(() => expect(shown(five)[0]).toBe("event"));
    expect(opened()).toEqual(["AB-1","AB-4","AB-5"]);
},60000);

it("starts nothing for a run that is paused after it queued again, and goes on when the user continues it",async () => {
    await call("LimitSave",{limit:5});
    const rule = make(1,wait), four = await begin(rule,"AB-4");
    await begin(rule,"AB-1");
    await later(400000);
    expect([shown(four)[0],s.run(four).activities.start.state]).toEqual(["queued","ready"]);
    s.engine.pause(four);
    await until(() => expect(s.run(four).activities.start.withdrawn).toBe(true));
    await map("TMF *","Other");
    await looks();
    expect([shown(four)[0],opened()]).toEqual(["paused",["AB-1"]]);
    await over(0);
    s.engine.resume(four);
    await s.engine.idle();
    expect([shown(four)[0],opened()]).toEqual(["event",["AB-1","AB-4"]]);
},60000);

it("takes note at once of a session that the user started for an issue whose run waits",async () => {
    await call("LimitSave",{limit:5});
    // One has looked again and has no place, the other still waits.
    const one = make(1,wait), queued = await begin(one,"AB-4");
    await begin(one,"AB-1");
    await later(400000);
    clock = Date.now(); // the integration has a clock of its own
    const two = make(1,wait), waiting = await begin(two,"AB-5");
    await begin(two,"AB-2");
    expect([shown(waiting),shown(queued)]).toEqual([["time","setup"],["queued",undefined]]);
    const [{id:connection}] = ((await call("State",{})) as unknown as {connections: {id: string}[]}).connections;
    tracker.issues.forEach(i => { i.versions = ["TMF 2"]; });
    for (const key of ["AB-4","AB-5"]) expect(await call("IssueStart",{connection,key})).toMatchObject({state:"started"});
    await until(() => expect([waiting,queued].map(r => shown(r)[0])).toEqual(["event","event"]));
    expect(opened()).toEqual(["AB-1","AB-2","AB-4","AB-5"]);
},60000);

it("opens no session for a run that was cancelled while the terminal owner gave no answer",async () => {
    await call("LimitSave",{limit:5});
    const rule = make(3), unclear = {state:"starting",reason:"unconfirmed"};
    owner = "silent";
    const one = await begin(rule,"AB-1"), two = await begin(rule,"AB-2");
    owner = "lost";
    const three = await begin(rule,"AB-3");
    for (const key of ["AB-1","AB-2","AB-3"]) expect(record(key)).toMatchObject(unclear);
    for (const run of [one,three]) s.engine.cancel(run);
    // The wish is stored although nobody can look now, so nothing is left to repeat.
    await until(() => expect([one,three].map(run => s.run(run).activities.start.withdrawn)).toEqual([true,true]));
    expect(record("AB-1")).toMatchObject({...unclear,withdrawn:true});
    owner = "well";
    await call("LimitSave",{limit:4}); // the queue looks at everything again
    await until(async () => expect([record("AB-1"),record("AB-2"),record("AB-3")]).toMatchObject([{state:"dismissed"},{state:"started"},{state:"started",session:sessions[0].id}]));
    expect(opened()).toEqual(["AB-3","AB-2"]);

    // The same with a new server after the cancel.
    owner = "silent";
    const last = await begin(rule,"AB-6");
    s.engine.cancel(last);
    await until(() => expect(s.run(last).activities.start.withdrawn).toBe(true));
    await end();
    owner = "well";
    await serve();
    await until(async () => expect(record("AB-6")).toMatchObject({state:"dismissed"}));
    await looks();
    expect([opened(),shown(last)[0]]).toEqual([["AB-3","AB-2"],"cancelled"]);
},60000);

it("goes on by itself when the server ends during the preparation of an issue that waited for a mapping and a place",async () => {
    await call("LimitSave",{limit:1});
    const rule = make(3,wait), four = await begin(rule,"AB-4"), one = await begin(rule,"AB-1");
    expect([shown(four),shown(one)]).toEqual([["time","setup"],["event",undefined]]);
    await map("TMF *","Other");
    await until(() => expect(shown(four)).toEqual(["limit","places"]));
    let reached = false;
    prepare = () => { reached = true; return new Promise(() => { /* never */ }); };
    await over(0);
    await until(() => { clock += 60000; void s.engine.tick(); expect([reached,s.run(four).activities.start.state]).toEqual([true,"started"]); });
    await end();
    // The process of that server is gone.
    const file = join(home,".ccc/server/automation-runs",four + ".json"), saved = JSON.parse(readFileSync(file,"utf8"));
    saved.content.driver.startToken += "0";
    writeFileSync(file,JSON.stringify(saved),{mode:0o600});
    prepare = async () => undefined;
    await serve();
    await until(async () => { await later(5000); expect(shown(four)[0]).toBe("event"); });
    expect(opened()).toEqual(["AB-1","AB-4"]);
    expect(s.run(four).activities.start.output).toMatchObject({session:sessions[1].id});
},60000);

it("takes a waiting issue back when its connection has another name now, and has nothing to do when it is gone",async () => {
    await call("LimitSave",{limit:1});
    const rule = make(3,wait), named = s.rules.create(randomUUID(),{name:"이름",draft:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"start",type:"issue.start",input:{issue:"{{key}}",connection:"Jira"}}]}});
    s.rules.activate(named.id,1);
    await begin(rule,"AB-1");
    const two = await begin(named.id,"AB-2"), four = await begin(rule,"AB-4");
    const [{id}] = ((await call("State",{})) as unknown as {connections: {id: string}[]}).connections;
    await call("ConnectionSave",{id,kind:"jira-server",name:"회사",baseUrl:tracker.url});
    s.engine.cancel(two);
    await until(async () => expect(record("AB-2")).toMatchObject({state:"dismissed"}));
    await call("ConnectionRemove",{id});
    s.engine.cancel(four);
    await until(() => expect([two,four].map(run => s.run(run).activities.start.withdrawn)).toEqual([true,true]));
},60000);
it("takes an issue back from the renamed connection although a new one has the old name, and leaves other connections alone",async () => {
    await call("LimitSave",{limit:1});
    const named = s.rules.create(randomUUID(),{name:"이름",draft:{trigger:{type:"manual",settings:{}},limit:5,steps:[{id:"start",type:"issue.start",input:{issue:"{{key}}",connection:"{{connection}}"}}]}});
    s.rules.activate(named.id,1);
    const ask = async (key: string, connection: string) => { const {run} = s.start(named.id,randomUUID(),{key,connection}); await s.engine.idle(); clock++; return run; };
    await ask("AB-1","Jira");
    const two = await ask("AB-2","Jira");
    const [{id}] = ((await call("State",{})) as unknown as {connections: {id: string}[]}).connections, second = await jira(token,[{key:"AB-2",versions:["TMF 1"],cycle:"정기"}]);
    try {
        await call("ConnectionSave",{id,kind:"jira-server",name:"회사",baseUrl:tracker.url});
        const {id:other} = await call("ConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:second.url});
        await call("TokenSet",{id:other,token,baseUrl:second.url});
        const same = await ask("AB-2",other), byId = await ask("AB-3",id);
        // An ID names one connection for good.
        s.engine.cancel(same);
        const states = async () => ((await call("State",{})) as unknown as {records: {key: string; connection: string; state: string}[]}).records.map(r => [r.connection === id ? "old" : "new",r.key,r.state]);
        await until(async () => expect(await states()).toEqual([["old","AB-1","started"],["old","AB-2","waiting"],["new","AB-2","dismissed"],["old","AB-3","waiting"]]));
        s.engine.cancel(two); s.engine.cancel(byId);
        await until(async () => expect((await states()).map(r => r[2])).toEqual(["started","dismissed","dismissed","dismissed"]));
        await over(0);
        await looks();
        expect(opened()).toEqual(["AB-1"]);
    } finally { second.close(); }
},60000);

it("follows its issue at once when a place is free or the mapping was added",async () => {
    await call("LimitSave",{limit:1});
    const rule = make(3,wait);
    await begin(rule,"AB-1");
    const place = await begin(rule,"AB-2"), mapping = await begin(rule,"AB-4");
    expect([shown(place),shown(mapping)]).toEqual([["limit","places"],["time","setup"]]);
    // The clock of the runs stands still, so nothing but the event can wake them.
    await over(0);
    await until(() => expect(shown(place)[0]).toBe("event"));
    await call("LimitSave",{limit:3});
    await map("TMF *","Other");
    await until(() => expect(shown(mapping)[0]).toBe("event"));
    expect(opened()).toEqual(["AB-1","AB-2","AB-4"]);
},60000);
it("waits instead of failing while nobody can tell whether an earlier attempt opened a session",async () => {
    const rule = make(3), start = vi.spyOn(context.sessions,"start");
    start.mockRejectedValueOnce(new Error("strange"));
    expect(shown(await begin(rule,"AB-1"))[0]).toBe("failed");
    owner = "silent";
    const run = await begin(rule,"AB-1");
    expect(shown(run)[0]).toBe("time");
    owner = "well";
    // On a busy computer the next look may come too late as well, and then the run waits once more.
    await until(async () => {
        await later(61000);
        expect([shown(run)[0],opened()]).toEqual(["done",["AB-1"]]);
    });
},60000);
it("names at once what is still missing after the user corrected a part of the mapping",async () => {
    const rule = make(3), four = await begin(rule,"AB-4"), question = () => status(s.run(four)).wait?.question;
    expect(question()).toContain("연결된 솔루션이 없습니다");
    const solution = (cycle: string) => ({id:randomUUID(),name:"TMF",match:["TMF *","Other"],project,repositories:[{repository:checkout,mode:"fork",bases:[{cycle,branch:"develop"}]}]});
    const save = (cycle: string) => call("MappingSave",{revision:revision++,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"docker",prompt:"/talos:develop {{issue.key}}",solutions:[solution(cycle)]}});
    // The clock of the runs stands still.
    await save("비정기");
    await until(() => expect(question()).toContain("기준 브랜치가 없습니다"));
    await save("정기");
    await until(() => expect(shown(four)[0]).toBe("done"));
    expect(opened()).toEqual(["AB-4"]);
},60000);
it("names at once why the queue could not start an issue, not what it waited for before",async () => {
    const rule = make(3), refused = async () => { throw Object.assign(new Error("away"),{code:"remote-unreachable"}); }, question = (run: string) => status(s.run(run)).wait?.question;
    // The clock of the runs stands still. The user takes the issue over, so the queue starts it.
    const four = await begin(rule,"AB-4"), [{id}] = ((await call("State",{})) as unknown as {connections: {id: string}[]}).connections;
    await call("IssueStart",{connection:id,key:"AB-4"});
    prepare = refused;
    const told: unknown[] = [];
    context.events.subscribe(e => { if (e.type === "integration.issue") told.push(e.data); });
    await map("TMF *","Other");
    await until(() => expect(question(four)).toContain("원격 저장소에 연결할 수 없습니다"));
    expect(record("AB-4")).toMatchObject({state:"waiting",reason:"environment"});
    // The same result of the next attempt is no news.
    await looks();
    const seen = told.length, prepared = vi.fn(refused);
    prepare = prepared;
    await call("LimitSave",{limit:4});
    await until(() => expect(prepared).toHaveBeenCalled());
    await looks();
    expect(told).toHaveLength(seen);

    prepare = async () => undefined;
    await call("LimitSave",{limit:1});
    await until(() => expect(shown(four)[0]).toBe("done"));
    const one = await begin(rule,"AB-1");
    expect(shown(one)).toEqual(["limit","places"]);
    prepare = refused;
    await over(0);
    await until(() => expect(question(one)).toContain("원격 저장소에 연결할 수 없습니다"));
},60000);
it("tells a run why the account of its issue cannot be used, and goes on when it can",async () => {
    const rule = make(3);
    const waits = async (blocked: Blocked) => {
        capacity = async () => ({available:false,...blocked});
        const run = await begin(rule,"AB-1"), {wait} = status(s.run(run));
        s.engine.cancel(run);
        await until(() => expect(s.run(run).activities.start.withdrawn).toBe(true));
        return wait;
    };
    expect(await waits({reason:"missing",profiles:["work"]})).toMatchObject({reason:"limit",cause:"login",account:"missing"});
    expect(await waits({reason:"unread"})).toMatchObject({reason:"limit",cause:"login",account:"unread"});
    expect(await waits({reason:"limit"})).toMatchObject({reason:"limit",cause:"account",account:"limit"});
    capacity = async () => ({available:true});
    expect(shown(await begin(rule,"AB-1"))).toEqual(["done",undefined]);
},60000);
it("keeps the place of an equal key at another connection when only one run is cancelled",async () => {
    await call("LimitSave",{limit:1});
    const named = s.rules.create(randomUUID(),{name:"이름",draft:{trigger:{type:"manual",settings:{}},limit:5,steps:[{id:"start",type:"issue.start",input:{issue:"{{key}}",connection:"{{connection}}"}}]}});
    s.rules.activate(named.id,1);
    const ask = async (key: string, connection: string) => { const {run} = s.start(named.id,randomUUID(),{key,connection}); await s.engine.idle(); clock++; await new Promise(done => setTimeout(done,5)); return run; };
    const second = await jira(token,[{key:"AB-2",versions:["TMF 1"],cycle:"정기"}]);
    try {
        const {id} = await call("ConnectionSave",{kind:"jira-server",name:"둘째",baseUrl:second.url});
        await call("TokenSet",{id,token,baseUrl:second.url});
        await ask("AB-1","Jira");
        const first = await ask("AB-2","둘째"), other = await ask("AB-3","Jira"), cancelled = await ask("AB-2","Jira");
        expect([first,other,cancelled].map(shown)).toEqual([["limit","places"],["limit","places"],["limit","places"]]);
        s.engine.cancel(cancelled);
        await until(() => expect(s.run(cancelled).activities.start.withdrawn).toBe(true));
        // The run at the other connection asks again.
        await until(async () => { await later(2000); expect(shown(first)).toEqual(["limit","places"]); expect(((await call("State",{})) as unknown as {records: {connection: string; key: string; state: string}[]}).records.find(r => r.connection === id)).toMatchObject({key:"AB-2",state:"waiting"}); });
        await over(0);
        await until(async () => { await later(1000); expect(shown(first)[0]).toBe("done"); });
        expect([shown(other),opened()]).toEqual([["limit","places"],["AB-1","AB-2"]]);
    } finally { second.close(); }
},60000);
