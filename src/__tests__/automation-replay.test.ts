import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AutomationStep } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { Definition } from "../automation/domain/rule.js";
import { next, status, type Activity, type Run } from "../automation/domain/run.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Code steps that run again after a wait or a restart. The real engine, storage and sandbox. Stand-in: the step that writes. */
let home: string, context: FeatureContext, servers: ReturnType<typeof createAutomations>[];
const write = vi.fn<AutomationStep["execute"]>(async () => ({output:{}}));
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    servers = [];
    write.mockClear();
    const plugins = localRegistry(), fail = (error: unknown) => { throw error; };
    plugins.registerBuiltin("fake","1",{steps:[{id:"fake/write",title:"쓰기",effect:"write",input:{type:"object"},output:{type:"object"},
        execute:(...args) => write(...args)}]});
    context = {projects:nativeProjects(),events:createEvents(Date.now,fail),origin:() => "",report:fail,
        sessions:{list:async () => ({sessions:[]})},services:{contributions:plugins}} as unknown as FeatureContext;
});
afterEach(async () => {
    for (const s of servers) {
        s.stop();
        await s.engine.idle();
    }
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function serve() {
    const s = createAutomations(context,Date.now);
    servers.push(s);
    await s.open();
    await s.engine.idle();
    return s;
}
type Server = Awaited<ReturnType<typeof serve>>;
async function begin(s: Server, code: string) {
    const draft: Definition = {trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"code",type:"code",input:{},code,grants:["fake/write","ask"]}]};
    const {id} = s.rules.create(randomUUID(),{name:"코드",draft});
    s.rules.review(id,s.rules.unread(s.rules.read(id),draft).map(u => u.hash));
    s.rules.activate(id,1);
    const {run} = s.start(id,randomUUID(),{});
    await s.engine.idle();
    return run;
}

it("knows its request again to which the rule added its account", async () => {
    context.services.contributions!.registerBuiltin("own","1",{steps:[{id:"own/work",title:"일",effect:"write",input:{type:"object",properties:{environment:{type:"string"},profile:{type:"string"}}},output:{type:"object"},
        execute:(...args) => write(...args)}]});
    const s = await serve(), draft: Definition = {trigger:{type:"manual",settings:{}},profile:"work",limit:3,steps:[{id:"code",type:"code",input:{},grants:["own/work","ask"],
        code:`export default async function (ccc: any) { await ccc.call("own/work",{environment:"docker"}); await ccc.call("ask",{question:"계속?"}); return {ok:true}; }`}]};
    const {id} = s.rules.create(randomUUID(),{name:"코드",draft});
    s.rules.review(id,s.rules.unread(s.rules.read(id),draft).map(u => u.hash));
    s.rules.activate(id,1);
    const {run} = s.start(id,randomUUID(),{});
    await s.engine.idle();
    expect(write.mock.calls.map(([input]) => input)).toEqual([{environment:"docker",profile:"work"}]);
    s.engine.answer(run,status(s.run(run)).wait!.id,{text:"네"});
    await s.engine.idle();
    expect(s.run(run)).toMatchObject({ended:{outcome:"done"}});
    expect(write).toHaveBeenCalledTimes(1);
});

const kinds = ["input","operation"] as const;
it.each(kinds)("fails once when code asks for another %s than before, instead of giving it the earlier answer", async what => {
    const first = await serve();
    const run = await begin(first,`export default async function (ccc: any) {
        await ccc.call("fake/write",{text:${what === "input" ? "String(Math.random())" : '"same"'}});
        await ccc.call("ask",{question:"계속?"});
        await ccc.call("fake/write",{text:"later"});
    }`);
    expect(status(first.run(run))).toMatchObject({status:"answer",step:"code/1"});
    expect(write).toHaveBeenCalledTimes(1);
    first.stop();
    if (what === "operation") {
        // As if the code had chosen another one the first time.
        const file = join(home,".ccc/server/automation-runs",run + ".json"), saved = JSON.parse(readFileSync(file,"utf8"));
        saved.content.facts.find((f: {path?: string}) => f.path === "code/0").operation = "fake/other";
        writeFileSync(file,JSON.stringify(saved),{mode:0o600});
    }
    const later = await serve();
    later.engine.answer(run,"code/1#1",{text:"네"});
    await later.engine.idle();
    const {code} = later.run(run).activities;
    expect([status(later.run(run)).status,code.error?.code,code.attempts.length]).toEqual(["failed","replay",2]);
    // Nothing starts it again by itself.
    await later.engine.tick();
    await later.engine.idle();
    expect(later.run(run).activities.code.attempts).toHaveLength(2);
    expect(write).toHaveBeenCalledTimes(1);
});

it("ends code that never stops asking for writes", async () => {
    const s = await serve();
    const run = await begin(s,`export default async function (ccc: any) { for (let n = 0;; n++) await ccc.call("fake/write",{n}); }`);
    expect(s.run(run).activities.code.error).toMatchObject({code:"limit"});
    expect(write).toHaveBeenCalledTimes(200);
});

it("rests with a failed code step, whatever state its requests have", () => {
    const at = (path: string, state: Activity["state"]) => [path,{path,state} as Activity] as const;
    const move = (code: Activity["state"], request: Activity["state"]) =>
        next({admitted:true,definition:{steps:[{id:"code"}]},activities:Object.fromEntries([at("code",code),at("code/0",request)])} as unknown as Run,0);
    for (const request of ["done","ready","started","failed"] as const) expect(move("failed",request),request).toEqual({type:"rest"});
    expect(move("started","ready")).toEqual({type:"run",path:"code"});
    expect(move("ready","started")).toEqual({type:"recover",path:"code/0"});
});
