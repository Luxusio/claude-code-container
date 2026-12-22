import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jira } from "../../scripts/real-tests/integration-standins.mjs";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { NewNotice } from "../server/presentation/services.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Real automation and integration features. Stand-ins: Jira, the sessions and the Inbox. */
const token = "tok-1", report = vi.fn();
let home: string, notices: Map<string,NewNotice>, trackers: Awaited<ReturnType<typeof jira>>[], features: Feature[];
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    notices = new Map();
    trackers = [];
    const context = {projects:nativeProjects(),owner:{},events:createEvents(Date.now,report),operations:nativeOperations(),report,origin:() => "",
        sessions:{list:async () => ({sessions:[]})},services:{extensions:localRegistry(),inbox:{onAnswer() { /* nobody answers */ },
            raise(n: NewNotice) { notices.set(n.key,n); return n.key; },close(key: string) { notices.delete(key); }}}} as unknown as FeatureContext;
    features = [createAutomationFeature(context),createIntegrationFeature(context,{watchUnitMs:2,timeoutMs:500,tickMs:50})];
    for (const f of features) await f.start?.();
});
afterEach(async () => {
    for (const f of features.reverse()) await f.stop?.();
    for (const t of trackers) t.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
async function call(name: string, input: object = {}) {
    const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!;
    return await run(schema.parse(input) as never) as any;
}
async function service() {
    const made = await jira(token,[{key:"AB-1",versions:["TMF 1"],cycle:"정기"}]);
    trackers.push(made);
    return made;
}
async function connect(baseUrl: string, value = token) {
    const {id} = await call("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl});
    await call("integrationTokenSet",{id,token:value,baseUrl});
    return id as string;
}
async function rule(settings: object) {
    const draft = {trigger:{type:"issue.assigned",settings},limit:3,steps:[{id:"note",type:"transform",input:{key:"{{issue.key}}"}}]};
    const {id,revision} = await call("automationCreate",{requestId:randomUUID(),name:"이슈",draft});
    await call("automationActivate",{rule:id,revision});
    return id as string;
}
const runs = async () => (await call("automationRuns")).runs as {event: {id: string}}[];
const trouble = async (id: string) => (await call("automationList")).rules.find((r: {id: string}) => r.id === id).trouble as string | undefined;
const eventually = (check: () => Promise<void> | void) => vi.waitFor(check,{timeout:5000,interval:15});

it("starts a rule that was turned on before its connection existed, and says so meanwhile", async () => {
    const id = await rule({query:"x",everySeconds:86400});
    await eventually(async () => expect(await trouble(id)).toContain("연동 설정에서 먼저 연결하세요"));
    expect([...notices.values()]).toMatchObject([{kind:"failed",title:"이슈",text:expect.stringContaining("먼저 연결하세요")}]);
    await connect((await service()).url);
    await eventually(async () => expect(await runs()).toHaveLength(1));
    await eventually(async () => expect([await trouble(id),notices.size]).toEqual([undefined,0]));
});

it("goes on with a connection that was removed and added again under the same name", async () => {
    const first = await connect((await service()).url), id = await rule({connection:"Jira",query:"x",everySeconds:86400});
    await eventually(async () => expect(await runs()).toHaveLength(1));
    await call("integrationConnectionRemove",{id:first});
    await eventually(async () => expect(await trouble(id)).toBeTruthy());
    await connect((await service()).url);
    await eventually(async () => expect(await runs()).toHaveLength(2));
    await eventually(async () => expect(await trouble(id)).toBeUndefined());
});

it("uses the corrected address and token of a connection for everything it asks", async () => {
    const wrong = await service(), right = await service();
    const id = await connect(wrong.url,"wrong"), own = await rule({connection:id,query:"x",everySeconds:86400});
    await eventually(async () => expect(await trouble(own)).toBeTruthy());
    expect([...notices.values()].filter(n => n.key.startsWith("automation:trigger:"))).toHaveLength(1);
    await call("integrationConnectionSave",{id,kind:"jira-server",name:"Jira",baseUrl:right.url});
    await call("integrationTokenSet",{id,token,baseUrl:right.url});
    await eventually(async () => expect(await runs()).toHaveLength(1));
    // The page gets no event ID.
    const [{id:run}] = await runs() as unknown as {id: string}[];
    expect(readFileSync(join(home,".ccc/server/automation-runs",run + ".json"),"utf8")).toContain(right.url + " AB-1:me");
    await eventually(async () => expect([await trouble(own),[...notices.keys()].filter(k => k.startsWith("automation:"))]).toEqual([undefined,[]]));
});

it("names a setting that the trigger cannot use, and drops the notice when the rule is turned off", async () => {
    const id = await rule({query:"x",everySeconds:5});
    await eventually(async () => expect(await trouble(id)).toContain("확인 간격"));
    expect(notices.size).toBe(1);
    await call("automationEnable",{rule:id,enabled:false});
    expect([await trouble(id),notices.size]).toEqual([undefined,0]);
});
