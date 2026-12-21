import { expect, it, vi } from "vitest";
import { createStarter } from "../integration/application/index.js";
import { emptyMapping, IntegrationError, type Connection, type Issue, type IssueRecord, type MainSession, type Mapping } from "../integration/domain/index.js";
import type { RecordChange, StartPorts } from "../integration/ports/index.js";

const refused = (code: string, details?: object) => Object.assign(new Error(code),{code,details});
/** The rules of the queue with a clock that the test moves. Everything outside is a stand-in. */
function world() {
    const state = {now:1000,ended:false,records:[] as IssueRecord[],writes:0,reads:0,changes:[] as RecordChange[],limit:3,
        connections:[{id:"c1",kind:"jira-server",name:"Jira",baseUrl:"https://old"}] as Connection[],
        watches:[{id:"w1",enabled:true,autoStart:true}],issues:new Map<string,Issue>(),
        sessions:[] as {id: string; requestId?: string; state: MainSession}[] | undefined,connected:new Set(["app-1","lib-1"])};
    const mapping: Mapping = {...emptyMapping(),solutions:[{id:"s",name:"TMF",match:["TMF"],project:"p",repositories:[{repository:"app",mode:"fork",bases:[{branch:"develop"}]}]}]};
    let count = 0;
    const get = vi.fn(async (_c: string, key: string) => state.issues.get(key)!);
    const prepare = vi.fn(async (_id: string, plan: {repositories: {repository: string; base?: string}[]}, branch: string) => plan.repositories.map(r => {
        const checkout = r.repository + "-" + ++count;
        state.connected.add(checkout);
        return {repository:r.repository,checkout,branch,base:r.base};
    }));
    const open = vi.fn(async (requestId: string) => { const id = "session-" + ++count; state.sessions?.push({id,requestId,state:"running"}); return id; });
    const continued = vi.fn(async (_plan: unknown, _branch: string) => [] as string[]);
    const starter = createStarter({trackers:{connection:id => state.connections.find(c => c.id === id)!,get},
        records:{read:() => { state.reads++; return structuredClone(state.records); },update(change) { state.writes++; return change(state.records); }},
        config:() => ({mapping,limit:state.limit,watches:state.watches}),sessions:async () => state.sessions,connected:(_p,c) => state.connected.has(c),continued,
        prepare:prepare as StartPorts["prepare"],open,capacity:async () => ({available:true}),
        describe:e => ({code:(e as {code?: string}).code,message:(e as Error).message,details:(e as {details?: unknown}).details}),
        changed:c => { state.changes.push(...c); },ended:() => state.ended,report:error => { throw error; },now:() => state.now,id:() => "id-" + ++count});
    const issue = (n: number, versions = ["TMF"]) => { const i = {key:"AB-" + n,title:"",url:"",status:"",fields:{fixVersions:versions}}; state.issues.set(i.key,i); return i; };
    const record = (n: number) => state.records.find(r => r.key === "AB-" + n);
    const settled = () => new Promise(done => setTimeout(done,5));
    return {state,mapping,starter,get,prepare,open,continued,issue,record,settled,offer:async (issues: Issue[]) => { await starter.offer("c1","w1",{issues,complete:true}); await settled(); }};
}

it("waits for a base that is ambiguous or missing, offers the exact names, and starts after the mapping changed", async () => {
    const w = world();
    w.issue(1);
    w.prepare.mockRejectedValueOnce(refused("base-ambiguous",{base:"develop",candidates:[{ref:"refs/heads/develop"},{ref:"refs/remotes/origin/develop"}]}));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringMatching(/develop.*고르세요/),bases:{base:"develop",choices:["refs/heads/develop","origin/develop"]}});
    w.mapping.solutions[0].repositories[0].bases[0].branch = "origin/develop";
    await w.starter.pump(true);
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started"});
    expect(w.record(1)).not.toHaveProperty("bases");
    w.issue(2);
    w.prepare.mockRejectedValueOnce(refused("base-missing",{base:"nosuch"}));
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringContaining("nosuch")});
});
it("keeps the queue when something is temporarily not ready, asks once per plan, and starts all later", async () => {
    const w = world();
    let ready = false;
    w.prepare.mockImplementation(async (_id,plan,branch) => { if (!ready) throw refused("remote-unreachable"); return plan.repositories.map(r => ({repository:r.repository,checkout:"app-1",branch,base:r.base})); });
    const issues = [1,2,3,4,5,6,7,8,9,10,11,12].map(n => w.issue(n));
    await w.offer(issues);
    for (let i = 0; i < 5; i++) { await w.starter.pump(); await w.settled(); }
    expect(w.state.records.map(r => r.state)).toEqual(Array(12).fill("waiting"));
    // Three were tried. The others have the same plan and learn from them.
    expect(w.prepare).toHaveBeenCalledTimes(3);
    ready = true;
    w.state.limit = 20;
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => r.state)).toEqual(Array(12).fill("started"));
});
it("tells the user at once when a manual start is not possible, and lets an automation step try a failed issue again", async () => {
    const w = world();
    w.issue(1);
    w.open.mockRejectedValueOnce(refused("environment-not-ready"));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"failed",text:expect.stringContaining("컨테이너")});
    await w.offer([w.state.issues.get("AB-1")!]);
    expect(w.record(1)!.state).toBe("failed");
    expect(await w.starter.start("c1","AB-1","auto")).toMatchObject({state:"started"});
    expect(w.prepare).toHaveBeenCalledTimes(1);
});
it("does not lose a session that was opened without an answer", async () => {
    const w = world();
    w.issue(1);
    const lost = (code: string) => w.open.mockImplementationOnce(async requestId => { w.state.sessions!.push({id:"lost",requestId,state:"running"}); throw refused(code); });
    lost("closing");
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"starting",reason:"unconfirmed"});
    const id = w.record(1)!.id, known = w.state.sessions;
    w.state.sessions = undefined;
    await expect(w.starter.dismiss(id)).rejects.toMatchObject({code:"in-use"});
    expect(w.record(1)!.state).toBe("starting");
    w.state.sessions = known;
    expect(await w.starter.dismiss(id)).toMatchObject({state:"started",session:"lost"});
    // Refused for an unknown reason, although the session exists.
    w.issue(2);
    w.open.mockImplementationOnce(async requestId => { w.state.sessions!.push({id:"second",requestId,state:"running"}); throw refused("strange"); });
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"failed"});
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"started",session:"second"});
    expect(w.open).toHaveBeenCalledTimes(2);
    // Nothing was opened: cancelling works.
    w.issue(3);
    w.open.mockRejectedValueOnce(refused("unconfirmed"));
    await w.starter.start("c1","AB-3");
    expect(await w.starter.dismiss(w.record(3)!.id)).toMatchObject({state:"dismissed"});
});
it("waits while the session history is full, and starts after the user made room", async () => {
    const w = world();
    w.open.mockRejectedValueOnce(refused("history-full"));
    await w.offer([w.issue(1)]);
    expect(w.record(1)).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining("보관한 세션을 제거")});
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started"});
});
it("writes nothing any more once the server ends, so its successor continues with the same IDs", async () => {
    const w = world();
    w.issue(1);
    w.prepare.mockImplementationOnce(async (_id,plan,branch) => { w.state.ended = true; return plan.repositories.map(r => ({repository:r.repository,checkout:"app-1",branch,base:r.base})); });
    await w.starter.start("c1","AB-1");
    const left = structuredClone(w.record(1)!);
    expect(left).toMatchObject({state:"starting"});
    expect(left.checkouts).toBeUndefined();
    expect(w.open).not.toHaveBeenCalled();
    w.state.ended = false;
    w.starter.recover();
    await w.settled();
    expect(w.open.mock.calls[0][0]).toBe(left.startId);
    expect(w.prepare.mock.calls.map(c => c[0])).toEqual([left.prepareId,left.prepareId]);
});
it("asks a silent service once per round, not once per issue, and never holds up the start of the server", async () => {
    const w = world();
    w.state.limit = 1;
    await w.offer([1,2,3,4,5,6].map(n => w.issue(n)));
    w.state.sessions = [];
    let answer: (() => void) | undefined;
    w.get.mockImplementation(() => new Promise((_done,fail) => { answer = () => fail(new IntegrationError("unreachable","응답이 늦어 중단했습니다.")); }));
    expect(w.starter.recover()).toBeUndefined();
    await w.settled();
    answer!();
    await w.settled();
    expect(w.get).toHaveBeenCalledTimes(1);
    expect(w.state.records.filter(r => r.reason === "service")).toHaveLength(5);
});
it("stops the queue of a watch that was turned off or deleted, but keeps issues the user started", async () => {
    const w = world();
    w.state.limit = 1;
    await w.offer([1,2,3].map(n => w.issue(n)));
    await w.starter.start("c1","AB-3");
    expect(w.state.records.map(r => [r.key,r.state,r.origin])).toEqual([["AB-1","started","auto"],["AB-2","waiting","auto"],["AB-3","waiting","manual"]]);
    w.state.watches = [{id:"w1",enabled:true,autoStart:false}];
    w.state.sessions = [];
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => [r.key,r.state])).toEqual([["AB-1","started"],["AB-3","started"]]);
    // An answer of the old watch that was still on its way.
    await w.offer([w.issue(4)]);
    expect(w.record(4)).toBeUndefined();
});
it("decides a whole page with one write, and reports nothing when nothing changed", async () => {
    const w = world(), issues = Array.from({length:200},(_,n) => w.issue(n + 1,[]));
    await w.offer(issues);
    expect([w.state.writes,w.state.changes.length]).toEqual([1,200]);
    w.state.writes = w.state.reads = 0;
    const before = structuredClone(w.state.records);
    await w.offer(issues);
    expect(w.state.changes).toHaveLength(200);
    expect(w.state.reads).toBeLessThan(5);
    expect(w.state.records).toEqual(before);
});
it("looks again at a manual issue without a mapping, without telling the user again", async () => {
    const w = world();
    w.issue(1,[]);
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"mapping"});
    await w.starter.pump();
    expect(w.get).toHaveBeenCalledTimes(1);
    w.issue(1);
    w.state.now += 5 * 60000;
    await w.starter.pump();
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started"});
});
it("keeps running and waiting issues when the address of their connection changes", async () => {
    const w = world(), issues = [1,2,3,4].map(n => w.issue(n));
    await w.offer(issues);
    const before = w.state.connections[0], next = {...before,baseUrl:"https://new"};
    await w.starter.move(before,next,() => { w.state.connections[0] = next; });
    expect(w.state.records.map(r => r.id)).toEqual([1,2,3,4].map(n => "https://new AB-" + n));
    await w.offer(issues);
    expect(w.open).toHaveBeenCalledTimes(3);
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.record(4)).toMatchObject({state:"started"});
    // Another connection already owns the same issue there. Nothing changes.
    w.state.connections.push({...next,id:"c2",baseUrl:"https://third"});
    w.state.records.push({...w.record(1)!,id:"https://third AB-1",connection:"c2"});
    const commit = vi.fn();
    await expect(w.starter.move(next,{...next,baseUrl:"https://third"},commit)).rejects.toMatchObject({code:"invalid"});
    await expect(w.starter.move(next,{...next,kind:"gitlab"},commit)).rejects.toMatchObject({code:"invalid"});
    expect(commit).not.toHaveBeenCalled();
});
it("asks before it continues work that does not fit the mapping any more", async () => {
    const w = world(), rule = w.mapping.solutions[0].repositories[0];
    w.issue(1);
    const first = await w.starter.start("c1","AB-1");
    const end = () => { for (const s of w.state.sessions!) s.state = "ended"; };
    end();
    rule.bases[0].branch = "hotfix";
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"copy",text:expect.stringMatching(/develop.*hotfix/),checkouts:first.checkouts,plan:{repositories:[{base:"develop"}]}});
    await w.starter.pump();
    expect(w.open).toHaveBeenCalledTimes(1);
    // The answer survives a wait for a place, and the record names the real base.
    w.state.limit = 0;
    expect(await w.starter.start("c1","AB-1","manual","keep")).toMatchObject({state:"waiting",reason:"limit"});
    w.state.limit = 3;
    await w.starter.pump();
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started",checkouts:first.checkouts,plan:{repositories:[{base:"develop"}]}});
    expect(w.record(1)).not.toHaveProperty("choice");
    end();
    expect(await w.starter.start("c1","AB-1","manual","new")).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-1-2",base:"hotfix"}],plan:{repositories:[{base:"hotfix"}]}});
    end();
    // The same line of work under its full name is no change.
    rule.bases[0].branch = "origin/hotfix";
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"started",checkouts:[{branch:"feature/AB-1-2"}]});
    end();
    rule.mode = "shared";
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"copy",text:expect.stringContaining("연결된 폴더")});
});
it("prepares only folders that are gone, and continues a branch only when the user says so", async () => {
    const w = world();
    w.mapping.solutions[0].repositories.push({repository:"lib",mode:"fork",bases:[{branch:"release/1"}]});
    w.issue(1);
    const first = await w.starter.start("c1","AB-1");
    expect(w.open.mock.calls[0][2]).toEqual(first.checkouts!.map(c => c.checkout));
    w.state.sessions![0].state = "ended";
    w.state.connected.delete(first.checkouts![0].checkout);
    w.prepare.mockRejectedValueOnce(refused("branch-exists",{branch:"feature/AB-1"}));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"copy",checkouts:[first.checkouts![1]]});
    w.continued.mockResolvedValueOnce(["app"]);
    const again = await w.starter.start("c1","AB-1","manual","keep");
    expect(again).toMatchObject({state:"started"});
    expect(again.checkouts!.map(c => c.repository)).toEqual(["app","lib"]);
    expect(again.checkouts![1]).toEqual(first.checkouts![1]);
    const [,plan,branch,existing] = w.prepare.mock.calls.at(-1) as unknown[] as [string,{repositories: {repository: string}[]},string,string[]];
    expect([plan.repositories.map(r => r.repository),branch,existing]).toEqual([["app"],"feature/AB-1",["app"]]);
});
