import { expect, it, vi } from "vitest";
import { createStarter } from "../integration/application/index.js";
import { emptyMapping, IntegrationError, issueId, obstacle, type Connection, type Issue, type IssueRecord, type MainSession, type Mapping, type PreparedCheckout } from "../integration/domain/index.js";
import type { RecordChange, StartPorts } from "../integration/ports/index.js";

const refused = (code: string, details?: object) => Object.assign(new Error(code),{code,details});
/** The rules of the queue with a clock that the test moves. Everything outside is a stand-in. */
function world() {
    const state = {now:1000,ended:false,records:[] as IssueRecord[],writes:0,reads:0,changes:[] as RecordChange[],limit:3,
        connections:[{id:"c1",kind:"jira-server",name:"Jira",baseUrl:"https://old"}] as Connection[],
        watches:[{id:"w1",enabled:true,autoStart:true}],issues:new Map<string,Issue>(),
        room:{available:true} as Awaited<ReturnType<StartPorts["capacity"]>>,
        sessions:[] as {id: string; requestId?: string; state: MainSession}[] | undefined,connected:new Set(["app-1","lib-1"]),elsewhere:new Set<string>()};
    const mapping: Mapping = {...emptyMapping(),solutions:[{id:"s",name:"TMF",match:["TMF"],project:"p",repositories:[{repository:"app",mode:"fork",bases:[{branch:"develop"}]}]}]};
    let count = 0;
    const get = vi.fn(async (_c: string, key: string) => state.issues.get(key) ?? [...state.issues.values()].find(i => i.key === key)!);
    const prepare = vi.fn(async (_id: string, plan: {repositories: {repository: string; base?: string}[]}, branch: string) => plan.repositories.map(r => {
        const checkout = r.repository + "-" + ++count;
        state.connected.add(checkout);
        return {repository:r.repository,checkout,branch,base:r.base};
    }));
    const open = vi.fn<StartPorts["open"]>(async requestId => { const id = "session-" + ++count; state.sessions?.push({id,requestId,state:"running"}); return id; });
    const continued = vi.fn(async (_plan: unknown, _branch: string) => ({checkouts:[] as PreparedCheckout[],existing:[] as string[]}));
    const starter = createStarter({trackers:{connection:id => state.connections.find(c => c.id === id)!,get},
        records:{read:() => { state.reads++; return structuredClone(state.records); },update(change) { state.writes++; return change(state.records); }},
        config:() => ({connections:state.connections,mapping,limit:state.limit,watches:state.watches}),sessions:async () => state.sessions,elsewhere:async () => state.elsewhere,untrusted:() => undefined,connected:(_p,c) => state.connected.has(c),continued,
        prepare:prepare as StartPorts["prepare"],open,capacity:async () => state.room,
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
    w.prepare.mockRejectedValueOnce(refused("base-ambiguous",{base:"develop",repository:w.mapping.solutions[0].repositories[0].repository,candidates:[{ref:"refs/heads/develop"},{ref:"refs/remotes/origin/develop"}]}));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"mapping",text:expect.stringMatching(/develop.*고르세요/),bases:{base:"develop",choices:["refs/heads/develop","origin/develop"],repository:w.mapping.solutions[0].repositories[0].repository}});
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
it("lets an automation step try a failed issue again, a watch not", async () => {
    const w = world();
    w.issue(1);
    w.open.mockRejectedValueOnce(refused("strange"));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"failed",text:"strange"});
    await w.offer([w.state.issues.get("AB-1")!]);
    expect(w.record(1)!.state).toBe("failed");
    expect(await w.starter.start("c1","AB-1","auto")).toMatchObject({state:"started"});
    expect(w.prepare).toHaveBeenCalledTimes(1);
});
it("does not keep waiting for an account that the changed mapping does not use", async () => {
    const w = world();
    w.state.limit = 1;
    w.state.room = {available:false,reason:"limit",retryAt:w.state.now + 9e6};
    await w.offer([1,2].map(n => w.issue(n)));
    expect(w.state.records.map(r => r.reason)).toEqual(["account","account"]);
    w.state.room = {available:true};
    Object.assign(w.mapping,{profile:"other",environment:"docker"});
    await w.starter.pump(true);
    await w.settled();
    expect(w.state.records.map(r => [r.state,r.reason])).toEqual([["started",undefined],["waiting","limit"]]);
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.record(2)).toMatchObject({state:"started"});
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
    expect(w.record(1)).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining("필요 없는 세션을 제거하세요")});
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started"});
});
it("keeps its word for an issue that the user starts or checks again while the session history is full", async () => {
    const w = world();
    w.open.mockRejectedValue(refused("history-full"));
    await w.offer([w.issue(1)]);
    w.issue(2);
    for (const key of ["AB-1","AB-2"]) expect(await w.starter.start("c1",key)).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining("필요 없는 세션을 제거하세요"),until:w.state.now + 60000});
    w.open.mockReset().mockImplementation(async (requestId: string) => { w.state.sessions!.push({id:requestId,requestId,state:"running"}); return requestId; });
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => r.state)).toEqual(["started","started"]);
    expect(w.open).toHaveBeenCalledTimes(2);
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
    await w.offer([w.issue(1)]);
    w.issue(3);
    await w.starter.start("c1","AB-3");
    await w.offer([1,2,3].map(n => w.issue(n)));
    // Looking again is no start of its own.
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"waiting",reason:"limit"});
    expect(w.state.records.map(r => [r.key,r.state,r.origin])).toEqual([["AB-1","started","auto"],["AB-3","waiting","manual"],["AB-2","waiting","auto"]]);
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
    // However many issues there are.
    expect(w.state.reads).toBeLessThan(6);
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
    const before = structuredClone(w.state.records);
    w.state.connections[0].baseUrl = "https://new";
    await w.offer(issues);
    expect(w.open).toHaveBeenCalledTimes(3);
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.record(4)).toMatchObject({state:"started"});
    expect(w.state.records.map(r => [r.id,r.key])).toEqual(before.map(r => [r.id,r.key]));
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
    w.continued.mockResolvedValueOnce({checkouts:[],existing:["app"]});
    const again = await w.starter.start("c1","AB-1","manual","keep");
    expect(again).toMatchObject({state:"started"});
    expect(again.checkouts!.map(c => c.repository)).toEqual(["app","lib"]);
    expect(again.checkouts![1]).toEqual(first.checkouts![1]);
    const [,plan,branch,existing] = w.prepare.mock.calls.at(-1) as unknown[] as [string,{repositories: {repository: string}[]},string,string[]];
    expect([plan.repositories.map(r => r.repository),branch,existing]).toEqual([["app"],"feature/AB-1",["app"]]);
});
it("lets one refused issue wait alone, and asks no more only when the whole connection is silent", async () => {
    for (const code of ["refused","failed","redirected","unsupported"] as const) {
        const w = world();
        w.state.limit = 1;
        for (const n of [1,2,3,4]) { w.issue(n); await w.starter.start("c1","AB-" + n); }
        w.state.sessions![0].state = "ended";
        const get = w.get.getMockImplementation()!;
        w.get.mockImplementation(async (c,key) => { if (key === "AB-2") throw new IntegrationError(code,"only AB-2"); return get(c,key); });
        await w.starter.pump();
        await w.settled();
        expect(w.state.records.map(r => [r.state,r.reason])).toEqual([["started",undefined],["waiting","service"],["started",undefined],["waiting","limit"]]);
        expect(w.record(4)!.text).not.toContain("AB-2");
    }
    const w = world();
    w.state.limit = 1;
    for (const n of [1,2,3]) { w.issue(n); await w.starter.start("c1","AB-" + n); }
    w.state.sessions![0].state = "ended";
    w.get.mockClear();
    w.get.mockRejectedValue(new IntegrationError("login","Token"));
    await w.starter.pump();
    expect(w.get).toHaveBeenCalledTimes(1);
});
it("keeps issues that the user queued while something is not ready, also when the user looks again too early", async () => {
    const w = world();
    w.state.limit = 1;
    for (const n of [1,2,3,4]) { w.issue(n); await w.starter.start("c1","AB-" + n); }
    let ready = false;
    const open = w.open.getMockImplementation()!;
    w.open.mockImplementation(async (...start) => { if (!ready) throw refused("remote-unreachable"); return open(...start); });
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining("네트워크")});
    expect(w.state.records.slice(1).map(r => r.state)).toEqual(["waiting","waiting","waiting"]);
    ready = true;
    w.state.limit = 3;
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => r.state)).toEqual(["started","started","started","started"]);
});
it.each([["restart-needed","다시 시작"],["owner-not-started","시작되지 않았습니다"],["owner-incompatible","세션을 끝내세요"]])("an issue waits while no terminal can be opened and starts later: %s", async (code,text) => {
    const w = world();
    w.open.mockRejectedValueOnce(refused(code));
    await w.offer([w.issue(1)]);
    expect(w.record(1)).toMatchObject({state:"waiting",reason:"environment",text:expect.stringContaining(text)});
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"started"});
});
it("waits for an account that the start itself refused", async () => {
    const w = world();
    w.issue(1);
    w.open.mockRejectedValueOnce(refused("account-limit",{retryAt:w.state.now + 9e6}));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"account",until:w.state.now + 9e6});
    w.open.mockRejectedValueOnce(refused("account-login"));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason:"account",account:"login",text:expect.stringContaining("다시 로그인하세요")});
});
it("no longer names the account once an issue waits only for its turn", async () => {
    const w = world();
    w.issue(1);
    await w.starter.start("c1","AB-1");
    w.issue(2);
    w.open.mockRejectedValueOnce(refused("account-login"));
    expect(await w.starter.start("c1","AB-2")).toMatchObject({reason:"account",account:"login"});
    w.state.limit = 1;
    await w.starter.pump(true);
    expect(w.record(2)).toMatchObject({state:"waiting",reason:"limit"});
    expect(w.record(2)!.account).toBeUndefined();
});
it("tells an automation the state of a queued issue while the service is away, and anybody else the error", async () => {
    const w = world(), away = new IntegrationError("unreachable","away");
    w.state.limit = 1;
    for (const n of [1,2]) { w.issue(n); await w.starter.start("c1","AB-" + n,"auto"); }
    w.issue(3);
    w.get.mockRejectedValue(away);
    expect(await w.starter.start("c1","AB-1","auto")).toMatchObject({state:"started"});
    expect(await w.starter.start("c1","AB-2","auto")).toMatchObject({state:"waiting",reason:"limit"});
    await expect(w.starter.start("c1","AB-3","auto")).rejects.toBe(away);
    await expect(w.starter.start("c1","AB-2")).rejects.toBe(away);
    w.get.mockRejectedValue(new IntegrationError("not-found","gone"));
    await expect(w.starter.start("c1","AB-2","auto")).rejects.toMatchObject({code:"not-found"});
});
it("keeps the folders of an issue that left the queue and continues in them", async () => {
    const w = world(), one = w.issue(1);
    w.open.mockRejectedValueOnce(refused("runtime-missing"));
    await w.offer([one]);
    const {checkouts} = w.record(1)!;
    expect(checkouts).toHaveLength(1);
    // Automatic start off and on again.
    w.state.watches[0].autoStart = false;
    await w.starter.prune();
    expect(w.record(1)).toMatchObject({state:"left",checkouts});
    expect(w.record(1)).not.toHaveProperty("reason");
    await w.starter.pump(true);
    expect(w.record(1)!.state).toBe("left");
    w.state.watches[0].autoStart = true;
    w.open.mockRejectedValueOnce(refused("runtime-missing"));
    await w.offer([one]);
    // Out of the result for a while.
    await w.offer([]);
    expect(w.record(1)!.state).toBe("left");
    w.state.now += 61000;
    await w.offer([one]);
    expect(w.record(1)).toMatchObject({state:"started",origin:"auto",watch:"w1",checkouts});
    expect(w.prepare).toHaveBeenCalledTimes(1);
});
it("offers to continue only in a folder of this project, and does it", async () => {
    const w = world();
    w.issue(1);
    const used = {branch:"feature/AB-1",path:"/work/app--feature-AB-1"};
    for (const [code,details,onlyNew] of [["branch-in-use",used,true],["branch-in-use",{...used,project:"other",checkout:"x"},true],["folder-in-way",{path:used.path},true],["branch-in-use",{...used,project:"p",checkout:"app-7"},undefined]] as const) {
        w.prepare.mockRejectedValueOnce(refused(code,details));
        const record = await w.starter.start("c1","AB-1");
        expect(record).toMatchObject({state:"waiting",reason:"copy",text:expect.stringContaining(used.path)});
        expect(record.onlyNew,code).toBe(onlyNew);
    }
    w.state.connected.add("app-7");
    w.continued.mockResolvedValueOnce({checkouts:[{repository:"app",checkout:"app-7",branch:"feature/AB-1",base:"develop"}],existing:[]});
    const before = w.prepare.mock.calls.length;
    expect(await w.starter.start("c1","AB-1","manual","keep")).toMatchObject({state:"started",checkouts:[{checkout:"app-7"}]});
    expect(w.prepare).toHaveBeenCalledTimes(before);
    expect((w.open.mock.calls[0] as unknown[])[2]).toEqual(["app-7"]);
});
it("follows an issue that was moved to another Jira project", async () => {
    const w = world();
    w.state.limit = 1;
    for (const n of [1,2,3]) { w.issue(n); await w.starter.start("c1","AB-" + n); }
    w.state.issues.get("AB-2")!.key = "XY-9";
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => [r.key,r.state]).sort()).toEqual([["AB-1","started"],["AB-3","waiting"],["XY-9","started"]]);
    // The old key still names the same work.
    expect(await w.starter.start("c1","AB-2")).toMatchObject({key:"XY-9",state:"started"});
    expect(await w.starter.find("c1","AB-2")).toMatchObject({key:"XY-9"});
    // The new key is already in the queue: one place, not two.
    w.state.issues.set("CD-1",{...w.state.issues.get("AB-3")!,key:"CD-1"});
    await w.starter.start("c1","CD-1");
    w.state.issues.get("AB-3")!.key = "CD-1";
    w.state.sessions!.at(-1)!.state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.state.records.map(r => [r.key,r.state]).sort()).toEqual([["AB-1","started"],["CD-1","started"],["XY-9","started"]]);
    expect(await w.starter.find("c1","AB-3")).toMatchObject({key:"CD-1"});
    expect(w.open).toHaveBeenCalledTimes(3);
});
it("knows an issue that was moved while its session runs, while it starts, or after its session ended", async () => {
    const w = world(), moved = (n: number, key: string) => ({...w.state.issues.get("AB-" + n)!,key});
    await w.offer([1,2].map(n => w.issue(n)));
    w.state.sessions![1].state = "ended";
    let prepared: (() => void) | undefined;
    const prepare = w.prepare.getMockImplementation()!;
    w.prepare.mockImplementationOnce(async (...args) => { await new Promise<void>(done => { prepared = done; }); return prepare(...args); });
    const third = w.starter.start("c1","AB-" + w.issue(3).key.slice(3));
    await w.settled();
    // Nobody can tell now. Better later than twice.
    const page = [moved(1,"XY-1"),moved(2,"XY-2"),moved(3,"XY-3")], get = w.get.getMockImplementation()!;
    w.get.mockRejectedValue(new IntegrationError("unreachable","away"));
    await expect(w.offer(page)).rejects.toMatchObject({code:"unreachable"});
    expect(w.state.records).toHaveLength(3);
    w.get.mockImplementation(get);
    for (const [i,key] of ["AB-1","AB-2","AB-3"].entries()) w.state.issues.set(key,page[i]);
    await w.offer(page);
    prepared!();
    await third;
    expect(w.state.records.map(r => [r.key,r.earlier,r.state]).sort()).toEqual([["AB-3",["XY-3"],"started"],["XY-1",["AB-1"],"started"],["XY-2",["AB-2"],"started"]]);
    w.get.mockClear();
    await w.offer(page);
    // Known now, so nothing is asked again.
    expect(w.get).not.toHaveBeenCalled();
    expect(w.state.records.map(r => r.key).sort()).toEqual(["XY-1","XY-2","XY-3"]);
    expect(await w.starter.start("c1","XY-1","auto")).toMatchObject({state:"started",session:w.state.sessions![0].id});
    expect(w.open).toHaveBeenCalledTimes(3);
    // A new issue is still started, although an old one cannot be read any more.
    w.get.mockImplementation(async (c,key) => { if (key === "XY-2") throw new IntegrationError("not-found","gone"); return get(c,key); });
    await w.offer([...page.slice(0,1),w.issue(4)]);
    expect(w.record(4)).toMatchObject({state:"started"});
});
it("opens no session for a start that its automation gave up, unless somebody wants it again", async () => {
    const w = world(), prepare = w.prepare.getMockImplementation()!;
    let go: (() => void)[] = [];
    w.prepare.mockImplementation(async (...args) => { await new Promise<void>(done => { go.push(done); }); return prepare(...args); });
    const run = async (n: number) => { w.issue(n); const stop = new AbortController(), task = w.starter.start("c1","AB-" + n,"auto",undefined,stop.signal); await w.settled(); return {stop,task}; };
    const first = await run(1), second = await run(2);
    first.stop.abort(); second.stop.abort();
    await w.settled();
    // The user presses start before the first attempt noticed anything.
    const again = w.starter.start("c1","AB-2");
    await w.settled();
    go.forEach(done => done());
    expect(await first.task).toMatchObject({state:"dismissed",withdrawn:true,checkouts:[{repository:"app"}]});
    expect(await again).toMatchObject({state:"started",origin:"manual"});
    expect(w.record(2)).not.toHaveProperty("withdrawn");
    // The queue started it, not the run itself. Meanwhile the server is replaced.
    go = [];
    w.issue(3);
    w.state.limit = 1;
    expect(await w.starter.start("c1","AB-3","auto")).toMatchObject({reason:"limit"});
    w.state.limit = 3;
    await w.starter.pump();
    await w.settled();
    await w.starter.withdraw(w.record(3)!.id);
    w.state.ended = true;
    go.forEach(done => done());
    await w.settled();
    expect(w.record(3)).toMatchObject({state:"starting",withdrawn:true});
    w.state.ended = false;
    w.starter.recover();
    await w.settled();
    expect(w.record(3)).toMatchObject({state:"dismissed",withdrawn:true});
    expect(w.open).toHaveBeenCalledTimes(1);
    // Given up before the service answered: not even a record.
    const early = new AbortController();
    early.abort();
    w.issue(4);
    await expect(w.starter.start("c1","AB-4","auto",undefined,early.signal)).rejects.toThrow();
    expect(w.record(4)).toBeUndefined();
});
it.each(["environment-not-ready","replace-needed"])("does not let the container of one copy hold back the others: %s", async (code: string) => {
    const w = world();
    w.state.limit = 2;
    w.open.mockImplementation(async (...args: unknown[]) => {
        const [requestId,,checkouts] = args as [string,unknown,string[]];
        if (checkouts[0] !== w.record(2)?.checkouts?.[0].checkout) throw refused(code,{path:"/work/" + checkouts[0]});
        w.state.sessions!.push({id:"two",requestId,state:"running"});
        return "two";
    });
    await w.offer([1,2,3,4].map(n => w.issue(n)));
    for (let i = 0; i < 3; i++) { w.state.now += 61000; await w.starter.pump(); await w.settled(); }
    expect(w.record(2)).toMatchObject({state:"started"});
    expect(w.record(1)!.text).toContain(code === "replace-needed" ? "교체하세요" : "/work/" + w.record(1)!.checkouts![0].checkout);
});
it.each([["default-missing","mapping","기본 브랜치"],["no-shared","mapping","원래 폴더"],["filter-local","environment","필터"],["busy","environment","사용 중"],["history-full","environment","필요 없는 세션을 제거"]])("waits with a clear text when the working copy cannot be prepared: %s", async (code,reason,text) => {
    const w = world();
    w.issue(1);
    w.prepare.mockRejectedValueOnce(refused(code));
    expect(await w.starter.start("c1","AB-1")).toMatchObject({state:"waiting",reason,text:expect.stringContaining(text)});
    expect(w.record(1)!.until).toBe(w.state.now + (code === "busy" || code === "history-full" ? 60000 : 300000));
});
it("starts nothing under an unknown key while nobody can tell whether a known issue was moved there", async () => {
    // Anything that is no clear answer about this one issue.
    for (const code of ["failed","unreachable","redirected","invalid","unsupported"] as const) {
        const w = world(), get = w.get.getMockImplementation()!;
        w.issue(1);
        await w.starter.start("c1","AB-1");
        w.state.issues.set("XY-9",{...w.issue(2),key:"XY-9"});
        const away = () => w.get.mockImplementation(async (c,key) => { if (key === "AB-1") throw new IntegrationError(code,"no answer"); return get(c,key); });
        away();
        for (const asked of ["manual","auto"] as const) await expect(w.starter.start("c1","XY-9",asked),code).rejects.toMatchObject({code,message:expect.stringContaining("AB-1")});
        await expect(w.starter.offer("c1","w1",{issues:[w.state.issues.get("XY-9")!],complete:true})).rejects.toMatchObject({code});
        expect([w.state.records.length,w.open.mock.calls.length],code).toEqual([1,1]);
        // It is the same one after all.
        w.get.mockImplementation(async (c,key) => ({...await get(c,key),key:"XY-9"}));
        expect(await w.starter.start("c1","XY-9","auto")).toMatchObject({state:"started",key:"XY-9",earlier:["AB-1"]});
        expect(w.open).toHaveBeenCalledTimes(1);
    }
    // The service said no for the old one. That must not stop the new one forever.
    for (const code of ["not-found","refused"] as const) {
        const w = world(), get = w.get.getMockImplementation()!;
        w.issue(1); w.issue(2);
        await w.starter.start("c1","AB-1");
        w.get.mockImplementation(async (c,key) => { if (key === "AB-1") throw new IntegrationError(code,"no"); return get(c,key); });
        expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"started"});
    }
});
it("knows a moved issue by what the service calls it when its new key is not told, and never starts the closed one", async () => {
    const w = world();
    w.state.issues.set("AB-1",{...w.issue(1),uid:"100"});
    await w.starter.start("c1","AB-1");
    w.state.issues.set("AB-1",{...w.issue(1),uid:"100",movedTo:"101"});
    // Another issue is not held up by it.
    w.state.issues.set("AB-2",{...w.issue(2),uid:"102"});
    expect(await w.starter.start("c1","AB-2","auto")).toMatchObject({state:"started"});
    w.state.issues.set("XY-9",{...w.issue(3),key:"XY-9",uid:"101"});
    expect(await w.starter.start("c1","XY-9","auto")).toMatchObject({state:"started",earlier:["AB-1"]});
    expect(w.open).toHaveBeenCalledTimes(2);
    w.state.issues.set("AB-4",{...w.issue(4),movedTo:"200"});
    await expect(w.starter.start("c1","AB-4")).rejects.toMatchObject({code:"not-found",message:expect.stringContaining("옮겨졌습니다")});
    // It waited for a place while it was moved.
    w.state.limit = 2;
    w.issue(5);
    await w.starter.start("c1","AB-5");
    w.state.issues.set("AB-5",{...w.issue(5),movedTo:"201"});
    w.state.sessions![0].state = "ended";
    await w.starter.pump();
    await w.settled();
    expect(w.record(5)).toMatchObject({state:"failed",text:expect.stringContaining("옮겨졌습니다")});
    expect(w.open).toHaveBeenCalledTimes(2);
});
it("keeps everything that others stored while a start was under way", async () => {
    const w = world(), prepare = w.prepare.getMockImplementation()!;
    let go = () => { /* set below */ };
    w.prepare.mockImplementationOnce(async (...args) => { await new Promise<void>(done => { go = done; }); return prepare(...args); });
    w.issue(1);
    const first = w.starter.start("c1","AB-1","auto");
    await w.settled();
    // Moved, given up and wanted again by the user, all before the folders are ready.
    const moved = {...w.state.issues.get("AB-1")!,key:"XY-1"};
    w.state.issues.set("AB-1",moved); w.state.issues.set("XY-1",moved);
    const again = async (asked: "manual" | "auto") => { const task = w.starter.start("c1","XY-1",asked); await w.settled(); return task; };
    await w.starter.withdraw(w.record(1)!.id);
    expect(w.record(1)).toMatchObject({state:"starting",withdrawn:true});
    const auto = again("auto");
    await w.settled();
    expect(w.record(1)).not.toMatchObject({withdrawn:true});
    await w.starter.withdraw(w.record(1)!.id);
    const own = again("manual");
    await w.settled();
    // It is the user's now.
    await w.starter.withdraw(w.record(1)!.id);
    go();
    for (const task of [first,auto,own]) expect(await task).toMatchObject({state:"started",origin:"manual",earlier:["XY-1"]});
    expect(w.state.records).toHaveLength(1);
    expect(w.state.records[0].withdrawn).toBeUndefined();
    expect(w.open).toHaveBeenCalledTimes(1);
});
it("names the session after the issue", async () => {
    const w = world();
    w.state.issues.set("AB-1",{...w.issue(1),title:"로그인 오류"});
    await w.starter.start("c1","AB-1");
    expect((w.open.mock.calls[0] as unknown[])[4]).toBe("AB-1 로그인 오류");
});
it("makes a waiting issue of an automation the user's own when he starts it", async () => {
    const w = world(), prepare = w.prepare.getMockImplementation()!;
    let go = () => { /* set below */ };
    w.state.limit = 0;
    w.issue(1); w.issue(2);
    for (const n of [1,2]) expect(await w.starter.start("c1","AB-" + n,"auto")).toMatchObject({state:"waiting",origin:"auto"});
    // There is still no place for this one.
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"waiting",reason:"limit",origin:"manual"});
    w.state.limit = 3;
    w.prepare.mockImplementationOnce(async (...args) => { await new Promise<void>(done => { go = done; }); return prepare(...args); });
    const own = w.starter.start("c1","AB-1");
    await w.settled();
    expect(w.record(1)).toMatchObject({state:"starting"});
    // The runs are cancelled.
    for (const n of [1,2]) await w.starter.withdraw(w.record(n)!.id);
    go();
    expect(await own).toMatchObject({state:"started",origin:"manual"});
    await w.starter.pump();
    await w.settled();
    expect(w.record(2)).toMatchObject({state:"started",origin:"manual"});
    // A run that asks as well does not take it over.
    w.state.limit = 2;
    w.issue(3);
    await w.starter.start("c1","AB-3");
    expect(await w.starter.start("c1","AB-3","auto")).toMatchObject({state:"waiting",origin:"manual"});
});
it("tells who found out that an issue waits for something else", async () => {
    const w = world(), one = w.issue(1,["Other"]);
    await w.starter.start("c1","AB-1","auto");
    one.fields.fixVersions = ["Else"];
    const changes = async (work: () => Promise<unknown>) => { w.state.changes = []; await work(); return w.state.changes.map(c => [c.before!.text !== c.after!.text,c.asked]); };
    expect(await changes(() => w.starter.pump(true))).toEqual([[true,undefined]]);
    one.fields.fixVersions = ["More"];
    expect(await changes(() => w.starter.start("c1","AB-1","auto"))).toEqual([[true,true]]);
});
/** Two connections to different services, each with a record of its own of the same issue. */
function twice(first: Partial<IssueRecord>, second: Partial<IssueRecord>) {
    const w = world(), base = {key:"AB-1",origin:"manual",at:10} as const, plan = {project:"p",repositories:[]} as unknown as IssueRecord["plan"];
    w.issue(1);
    w.state.connections.push({...w.state.connections[0],id:"c2",baseUrl:"https://other"});
    w.state.sessions = [{id:"runs",state:"running"},{id:"over",state:"ended"}];
    w.state.records = [{...base,id:"one",connection:"c1",state:"waiting",...first},{...base,id:"two",connection:"c2",state:"waiting",...second}]
        .map(r => r.session ? {...r,state:"started",plan} : r) as IssueRecord[];
    return w;
}
it("goes on with the running session of an issue, whichever of two connections leads to its service later", async () => {
    // The session that ended began later.
    const w = twice({session:"runs"},{session:"over",at:20});
    expect(await w.starter.find("c2","AB-1")).toMatchObject({id:"two"});
    w.state.connections[1].baseUrl = "https://old";
    for (const c of ["c1","c2"]) {
        expect(await w.starter.find(c,"AB-1")).toMatchObject({id:"one"});
        expect(await w.starter.start(c,"AB-1")).toMatchObject({id:"one",session:"runs"});
    }
    expect(w.open).not.toHaveBeenCalled();
    // Without the other one as well: its record is still known by its service.
    const gone = w.state.connections[0];
    await w.starter.forget(gone,() => { w.state.connections.shift(); });
    expect(await w.starter.start("c2","AB-1")).toMatchObject({connection:"c2",session:"runs"});
    // Once both have ended, the own one goes on.
    w.state.sessions![0].state = "ended";
    w.state.records[0].connection = "c1";
    w.state.records[0].service = "https://old";
    expect(await w.starter.find("c2","AB-1")).toMatchObject({id:"two"});
});
it("takes an issue out of the queue when it turns out to be worked on through another connection", async () => {
    const w = twice({earlier:["OLD-1"]},{session:"runs",origin:"auto"});
    w.state.limit = 0;
    await w.starter.pump(true);
    expect(w.state.records).toHaveLength(2);
    w.state.connections[1].baseUrl = "https://old";
    w.state.limit = 3;
    w.state.changes = [];
    await w.starter.pump(true);
    await w.settled();
    expect(w.state.records).toMatchObject([{id:"two",session:"runs",origin:"manual",earlier:["OLD-1"]}]);
    // Whoever waits for the first one is told.
    expect(w.state.changes).toContainEqual({before:expect.objectContaining({id:"one"}),moved:true});
    expect(w.open).not.toHaveBeenCalled();
});
it("keeps the issues of a removed connection for the next one to its service, also one that is still being started", async () => {
    const w = world(), [gone] = w.state.connections;
    w.issue(1); w.issue(2);
    w.state.limit = 1;
    let go = () => undefined as void;
    const prepare = w.prepare.getMockImplementation()!;
    w.prepare.mockImplementationOnce(async (...args) => { await new Promise<void>(done => { go = done; }); return prepare(...args); });
    const start = w.starter.start("c1","AB-1");
    await w.settled();
    expect(await w.starter.start("c1","AB-2")).toMatchObject({state:"waiting"});
    await w.starter.forget(gone,() => { w.state.connections = []; });
    // Its own wish ends with it.
    expect(w.state.records).toMatchObject([{key:"AB-1",state:"starting",service:"https://old"}]);
    const elsewhere = {...gone,id:"c2",baseUrl:"https://other"}, again = {...gone,id:"c3"};
    w.state.connections = [elsewhere,again];
    w.starter.adopt(elsewhere);
    expect(w.state.records[0].connection).toBe("c1");
    w.starter.adopt(again);
    go();
    expect(await start).toMatchObject({state:"started",connection:"c3"});
    expect(w.state.records[0].service).toBeUndefined();
    expect(await w.starter.start("c3","AB-1")).toMatchObject({session:w.state.records[0].session});
    expect(w.open).toHaveBeenCalledTimes(1);
});
it.each(["c1","c2"])("keeps the running session of a moved issue whose new key has a record with an ended one, asked through %s", async connection => {
    const w = twice({session:"runs"},{session:"over",key:"XY-9",at:20});
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    w.state.connections[1].baseUrl = "https://old";
    expect(await w.starter.start(connection,"AB-1")).toMatchObject({id:"one",key:"XY-9",session:"runs"});
    expect(w.state.records).toMatchObject([{id:"one",key:"XY-9",earlier:["AB-1"],session:"runs"}]);
    expect(w.state.changes).toContainEqual({before:expect.objectContaining({id:"two"}),moved:true});
    expect(await w.starter.start(connection,"XY-9")).toMatchObject({id:"one",session:"runs"});
    expect(w.open).not.toHaveBeenCalled();
});
it("keeps the record with the new key of a moved issue when both sessions have ended", async () => {
    const w = twice({session:"over"},{session:"over",key:"XY-9"});
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    w.state.connections[1].baseUrl = "https://old";
    // A watch only follows the key. It opens nothing for an issue that was started before.
    await w.offer([w.state.issues.get("AB-1")!]);
    expect(await w.starter.start("c1","AB-1","auto")).toMatchObject({id:"two"});
    expect(w.state.records).toMatchObject([{id:"two",key:"XY-9",earlier:["AB-1"]}]);
    expect(w.open).not.toHaveBeenCalled();
});
it("finds a start under way by the new key of its issue, although that key has a record with an ended session", async () => {
    const w = twice({state:"dismissed"},{session:"over",key:"XY-9"}), prepare = w.prepare.getMockImplementation()!;
    let go = () => { /* set below */ };
    w.prepare.mockImplementationOnce(async (...args) => { await new Promise<void>(done => { go = done; }); return prepare(...args); });
    const first = w.starter.start("c1","AB-1");
    await w.settled();
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    w.state.connections[1].baseUrl = "https://old";
    const second = w.starter.start("c1","AB-1"), third = second.then(() => w.starter.start("c1","XY-9"));
    await w.settled();
    go();
    for (const task of [first,second,third]) expect(await task).toMatchObject({id:"one",state:"started"});
    expect(w.state.records).toMatchObject([{id:"one",key:"XY-9",earlier:["AB-1"]}]);
    expect(w.open).toHaveBeenCalledTimes(1);
});
it("starts an issue whose record still names a removed connection", async () => {
    const w = twice({session:"runs",connection:"gone",service:"https://old"},{key:"AB-2"});
    expect(await w.starter.start("c1","AB-1")).toMatchObject({id:"one",session:"runs"});
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-1"});
    expect(await w.starter.start("c1","AB-1")).toMatchObject({id:"one",key:"XY-1",session:"runs"});
    expect(w.open).not.toHaveBeenCalled();
});
/** An issue that waits under its old key, and the new key with a record of its own, both through one connection. */
function leftover(wait: Partial<IssueRecord>, present: Partial<IssueRecord>) {
    const w = twice({connection:"c1",reason:"account",until:0,...wait},{connection:"c1",key:"XY-9",...present});
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    return w;
}
it.each([["ended",{session:"over"}],["cancelled",{state:"dismissed"}],["failed",{state:"failed"}]] as const)("does not start again by a leftover wait what %s under its new key", async (_name,present) => {
    const w = leftover({},present);
    await w.starter.pump();
    await w.settled();
    expect(w.state.records).toMatchObject([{id:"two",key:"XY-9",earlier:["AB-1"],...present}]);
    expect(w.open).not.toHaveBeenCalled();
    expect(w.prepare).not.toHaveBeenCalled();
});
it.each([{state:"dismissed",withdrawn:true},{state:"left"}] as const)("still starts what the user queued under the old key when only an automation gave the new one up: %o", async present => {
    const w = leftover({},{origin:"auto",...present});
    await w.starter.pump();
    await w.settled();
    expect(w.state.records).toMatchObject([{id:"one",key:"XY-9",state:"started",origin:"manual"}]);
    expect(w.open).toHaveBeenCalledTimes(1);
});
const worked = {plan:{project:"p",repositories:[{repository:"app",mode:"fork",base:"develop"}]} as unknown as IssueRecord["plan"],
    checkouts:[{repository:"app",checkout:"app-1",branch:"feature/AB-1"}] as PreparedCheckout[]};
it("keeps the folders of a leftover wait for a later start of the cancelled issue", async () => {
    const w = leftover(worked,{state:"dismissed"});
    await w.starter.pump();
    await w.settled();
    expect(w.state.records).toMatchObject([{id:"two",state:"dismissed",checkouts:worked.checkouts}]);
    expect(await w.starter.start("c1","XY-9")).toMatchObject({id:"two",state:"started",checkouts:worked.checkouts});
    expect(w.prepare).not.toHaveBeenCalled();
});
it.each(["dismissed","failed","left"] as const)("continues in the folder of a moved issue whose new key was never started: %s", async state => {
    const w = twice({session:"over"},{key:"XY-9",state});
    Object.assign(w.state.records[0],worked);
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    w.state.connections[1].baseUrl = "https://old";
    expect(await w.starter.start("c1","AB-1")).toMatchObject({id:"one",key:"XY-9",state:"started",checkouts:worked.checkouts});
    expect(w.state.records).toHaveLength(1);
    expect(w.prepare).not.toHaveBeenCalled();
});
it("continues in the later folder when an issue was worked on under both keys", async () => {
    const w = twice({session:"over"},{key:"XY-9",state:"failed"}), later = [{...worked.checkouts![0],checkout:"app-9"}];
    Object.assign(w.state.records[0],worked);
    Object.assign(w.state.records[1],worked,{checkouts:later});
    w.state.connected.add("app-9");
    w.state.issues.set("AB-1",{...w.issue(1),key:"XY-9"});
    w.state.connections[1].baseUrl = "https://old";
    expect(await w.starter.start("c1","AB-1")).toMatchObject({id:"two",key:"XY-9",state:"started",checkouts:later});
    expect(w.state.records).toHaveLength(1);
});
/** The first record runs under the old key. The other one has the new key, and its connection leads to the same service by now. */
function joined(present: Partial<IssueRecord>) {
    const w = twice({session:"runs"},{key:"XY-9",...present}), get = w.get.getMockImplementation()!;
    const issue = {...w.issue(1),key:"XY-9"};
    w.state.issues.set("AB-1",issue);
    w.state.issues.set("XY-9",issue);
    w.state.connections[1].baseUrl = "https://old";
    const kept = () => {
        expect(w.state.records).toMatchObject([{id:"one",key:"XY-9",earlier:["AB-1"],session:"runs"}]);
        expect(w.open).not.toHaveBeenCalled();
    };
    const away = (code: "failed" | "not-found") => w.get.mockImplementation(async (c,key) => { if (key === "AB-1") throw new IntegrationError(code,"no answer"); return get(c,key); });
    return {...w,kept,away,back:() => w.get.mockImplementation(get)};
}
it.each([{session:"over"},{state:"dismissed"},{state:"failed"},{state:"left"},{state:"waiting"}] as const)("finds the running session of a moved issue when its new key is asked for first: %o", async present => {
    const w = joined(present);
    w.away("failed");
    await expect(w.starter.start("c2","XY-9")).rejects.toMatchObject({code:"failed",message:expect.stringContaining("AB-1")});
    expect(w.state.records).toHaveLength(2);
    w.back();
    expect(await w.starter.start("c2","XY-9")).toMatchObject({id:"one",session:"runs"});
    w.kept();
});
it("starts an ended issue again when the service does not know the running one any more", async () => {
    const w = joined({session:"over"});
    w.away("not-found");
    expect(await w.starter.start("c2","XY-9")).toMatchObject({id:"two",state:"started"});
});
it("finds the running session of a moved issue when the turn of its new key comes, and waits while nobody can tell", async () => {
    const w = joined({});
    w.away("failed");
    await w.starter.pump();
    await w.settled();
    expect(w.state.records[1]).toMatchObject({state:"waiting",reason:"service",text:expect.stringContaining("AB-1")});
    expect(w.open).not.toHaveBeenCalled();
    w.back();
    w.state.now += 61000;
    await w.starter.pump();
    await w.settled();
    w.kept();
});
it("finds the running session of a moved issue when a watch finds the new key, and asks for nothing that it would not start", async () => {
    const w = joined({state:"left"});
    await w.offer([w.state.issues.get("XY-9")!]);
    w.kept();
    const other = joined({session:"over"});
    await other.offer([other.state.issues.get("XY-9")!]);
    expect(other.get).not.toHaveBeenCalled();
});
it("asks once per round for the issues that are worked on", async () => {
    const w = world();
    w.state.limit = 0;
    for (const n of [1,2,3]) { w.issue(n); await w.starter.start("c1","AB-" + n); }
    w.state.limit = 9;
    w.issue(4);
    await w.starter.start("c1","AB-4");
    w.get.mockClear();
    await w.starter.pump(true);
    await w.settled();
    expect(w.state.records.map(r => r.state)).toEqual(Array(4).fill("started"));
    expect(w.get.mock.calls.map(c => c[1]).sort()).toEqual(["AB-1","AB-2","AB-3","AB-4"]);
});

it("leaves an issue alone that a list works on, whether a watch found it, it waited for a place or the user pressed, but not for an automation", async () => {
    const w = world(), [a,b,c] = [w.issue(1),w.issue(2),w.issue(3)], item = (key: string) => issueId(w.state.connections[0],key);
    w.state.limit = 1;
    await w.offer([a,b]);
    expect(w.record(2)).toMatchObject({state:"waiting",reason:"limit"});
    w.state.elsewhere = new Set([item("AB-2"),item("AB-3")]);
    w.state.limit = 3;
    await w.starter.pump(true);
    await w.offer([a,b,c]);
    expect([w.record(2),w.record(3)]).toMatchObject([{state:"dismissed"},{state:"dismissed",text:expect.stringContaining("홈에서 시작한")}]);
    expect(await w.starter.start("c1","AB-3")).toMatchObject({state:"dismissed"});
    expect(w.open).toHaveBeenCalledTimes(1);
    // When that work is over, the watch does not begin again by itself. The user can.
    w.state.elsewhere = new Set();
    await w.offer([a,b,c]);
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(await w.starter.start("c1","AB-3")).toMatchObject({state:"started"});
    // It may be a step of that work.
    w.issue(4);
    w.state.elsewhere = new Set([item("AB-4")]);
    expect(await w.starter.start("c1","AB-4","auto")).toMatchObject({state:"started"});
});
it.each(["watch","manual"] as const)("gives an automation the issue that was queued before by the %s side, also after the queue saw the run of that automation", async by => {
    const w = world(), [a,b] = [w.issue(1),w.issue(2)];
    w.state.limit = 1;
    await w.offer([a]);
    if (by === "watch") await w.offer([a,b]); else await w.starter.start("c1","AB-2");
    expect(w.record(2)).toMatchObject({state:"waiting",reason:"limit"});
    w.state.elsewhere = new Set([issueId(w.state.connections[0],"AB-2")]);
    expect(await w.starter.start("c1","AB-2","auto")).toMatchObject({state:"waiting"});
    w.state.limit = 3;
    await w.starter.pump();
    await w.settled();
    // The step looks again and must not hear that the user cancelled the issue.
    expect(await w.starter.start("c1","AB-2","auto")).toMatchObject({state:"started"});
    expect(w.open).toHaveBeenCalledTimes(2);
});
it("says what stops a start without a particle that fits only some names", () => {
    const plan = {project:"p",repositories:[]} as never;
    for (const [code,details] of [["base-missing",{base:"main"}],["base-ambiguous",{base:"main",candidates:[]}]] as const)
        expect(obstacle(code,details,plan,"a-1")?.text).toMatch(/^(?!.*\([가-힣]+\)).*"main"/);
});
