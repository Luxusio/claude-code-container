import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardFeature } from "../dashboard/presentation/feature.js";
import { defaultDashboard, maximumText } from "../dashboard/domain/index.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

function actions(services: object = {}) {
    const context = {events:createEvents(Date.now,() => {}),projects:nativeProjects(),services,sessions:{list:async () => ({sessions:[]})},report() {}};
    return createDashboardFeature(context as unknown as FeatureContext).actions!;
}
/** The input has to fit the schema: what does not is told as an error of CCC. */
async function call(name: string, input: object, services?: object) {
    const {input:schema,run} = actions(services)[name];
    return await run(schema.parse(input) as never) as Record<string,unknown>;
}

it("tells a dashboard that became too large as a mistake of its author, not as an error of CCC", async () => {
    const doc = {...defaultDashboard,note:"x".repeat(maximumText)}, target = {kind:"dashboard",id:doc.id};
    expect(await call("dashboardCheck",{kind:"dashboard",doc})).toMatchObject({problems:[{level:"error",message:expect.stringContaining("너무 큽니다")}]});
    await expect(call("dashboardSave",{...target,base:0,doc})).rejects.toMatchObject({code:"invalid",kind:"input"});
    await expect(call("settingsApply",{documents:[{kind:"dashboard",doc,revision:0}]})).rejects.toMatchObject({code:"invalid",kind:"input"});
});

it("says of its reading requests that they change nothing, and of no other", () => {
    const reads = Object.entries(actions()).filter(([,a]) => a.reads).map(([name]) => name).sort();
    expect(reads).toEqual(["dashboardCatalog","dashboardCheck","dashboardList","dashboardQuery","settingsExport","settingsRead","settingsReview"]);
});

it("sends the limit for the warning along with the remaining usage", async () => {
    const usage = async () => [{provider:"claude",profile:"default",state:"ready",windows:[{label:"5시간",remaining:30}]}];
    const services = {accounts:{usage}}, {usage:before,...settings} = await call("settingsRead",{}) as {usage: {warningPercent: number}};
    expect(await call("dashboardQuery",{query:"usage"},services)).toMatchObject({warningPercent:before.warningPercent});
    await call("settingsApply",{general:{change:{usage:{warningPercent:40}},expected:{...settings,usage:before}},documents:[]});
    expect(await call("dashboardQuery",{query:"usage"},services)).toMatchObject({warningPercent:40,rows:[{provider:"claude"}]});
    expect(await call("dashboardQuery",{query:"recentSessions"},services)).not.toHaveProperty("warningPercent");
});

it("refuses to start a rule that is off, as a state with the way to the rules", async () => {
    const automations = {rules:() => [{id:"r",title:"검토",enabled:false}],start:() => { throw new Error("started"); }};
    await expect(call("dashboardStart",{automation:"r",requestId:randomUUID()},{automations})).rejects.toMatchObject({code:"disabled",kind:"state"});
});
