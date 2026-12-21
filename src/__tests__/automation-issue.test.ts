import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { jira } from "../../scripts/real-tests/integration-standins.mjs";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import { status } from "../automation/domain/run.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Real integration and engine. Stand-ins: Jira and the sessions. */
it("never starts the issue of a cancelled or paused run, and lets other issues pass one without a mapping",async () => {
    const home = temporaryHome();
    vi.stubEnv("HOME",home);
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), {project:{id:project},checkout:{id:checkout}} = projects.open(join(home,"app"));
    const token = "tok-1", tracker = await jira(token,[1,2,3,4,5].map(n => ({key:"AB-" + n,versions:[n > 3 ? "Other" : "TMF 1"],cycle:"정기"})));
    const report = vi.fn(), sessions: {id: string; project: string; state: string; requestId: string; prompt?: string; refs: object}[] = [];
    let clock = Date.now();
    const events = createEvents(() => clock,report);
    const context = {projects,owner:{},events,operations:nativeOperations(),report,origin:() => "",services:{extensions:localRegistry()},sessions:{
        list:async () => ({sessions}),
        async start({requestId,prompt}: {requestId: string; prompt?: {text: string}}) {
            const s = {id:randomUUID(),project,state:"running",completed:false,requestId,prompt:prompt?.text,refs:{runtime:"claude",cwdRef:checkout,checkouts:[checkout]}};
            sessions.push(s);
            return s;
        }}} as unknown as FeatureContext;
    const integration = createIntegrationFeature(context,{timeoutMs:2000,tickMs:50});
    const call = async (name: string, input: object) => { const {input:schema,run} = integration.actions!["integration" + name]; return await run(schema.parse(input) as never) as {id: string}; };
    const s = createAutomations(context,() => clock);
    try {
        const {id} = await call("ConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
        await call("TokenSet",{id,token,baseUrl:tracker.url});
        await call("MappingSave",{revision:0,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
            solutions:[{id:randomUUID(),name:"TMF",match:["TMF *"],project,repositories:[{repository:checkout,mode:"shared",bases:[{cycle:"정기",branch:"develop"}]}]}]}});
        await call("LimitSave",{limit:1});
        await integration.start!();
        await s.open();
        const make = (limit: number) => { const rule = s.rules.create(randomUUID(),{name:"이슈",draft:{trigger:{type:"manual",settings:{}},limit,steps:[{id:"start",type:"issue.start",input:{issue:"{{key}}"}}]}}); s.rules.activate(rule.id,1); return rule.id; };
        const rule = make(3), begin = async (key: string, of = rule) => { const {run} = s.start(of,randomUUID(),{key}); await s.engine.idle(); clock++; return run; };
        const shown = (run: string) => { const {status:now,wait} = status(s.run(run)); return [now,wait?.cause]; };
        const first = await begin("AB-1"), cancelled = await begin("AB-2"), paused = await begin("AB-3");
        expect([shown(first),shown(cancelled),shown(paused)]).toEqual([["done",undefined],["limit","places"],["limit","places"]]);
        s.engine.cancel(cancelled); s.engine.pause(paused);
        await vi.waitFor(() => expect([cancelled,paused].map(run => s.run(run).activities.start.withdrawn)).toEqual([true,true]));
        sessions[0].state = "exited";
        events.publish({type:"session.ended",project,session:sessions[0].id,data:{}});
        await new Promise(done => setTimeout(done,400)); // several looks of the queue
        expect(sessions.map(x => x.prompt)).toEqual(["/talos:develop AB-1"]);
        s.engine.resume(paused);
        await s.engine.idle();
        expect([shown(paused)[0],sessions.at(-1)?.prompt]).toEqual(["done","/talos:develop AB-3"]);

        // Two issues without a mapping do not keep the only place of their rule.
        await call("LimitSave",{limit:5});
        const narrow = make(1), waiting = [await begin("AB-4",narrow),await begin("AB-5",narrow)];
        expect(waiting.map(shown)).toEqual([["time","setup"],["time","setup"]]);
        expect(shown(await begin("AB-2",narrow))[0]).toBe("done");
        expect(report.mock.calls).toEqual([]);
    } finally {
        s.stop(); await integration.stop!(); tracker.close();
        vi.unstubAllEnvs();
        rmSync(home,{recursive:true,force:true});
    }
},20000);
