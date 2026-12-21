import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { inspectDeviceRuntimeProcessIdentity, readDeviceRuntimeProcessIdentity } from "@ccc/device-lab/device-lab-process-identity.js";
import { featureDirectory, jsonStore } from "../../server/adapters/json-store.js";
import { fold, type Fact, type NewFact, type Run } from "../domain/run.js";
import type { RunStore } from "../ports/engine.js";

const folder = "automation-runs", kept = 500;
const driver = z.object({instance:z.uuid(),pid:z.int().positive(),startToken:z.string(),commandHash:z.string()});
const schema = z.object({facts:z.array(z.looseObject({at:z.number(),type:z.string()})),driver:driver.optional()});
const store = (id: string) => jsonStore({file:folder + "/" + id + ".json",version:1,schema,initial:() => ({facts:[]})});
const facts = (content: z.infer<typeof schema>) => content.facts as unknown as Fact[];

/** One private file per run. Its name follows from rule and event, so a second run cannot exist. */
export function fileRuns(now: () => number, report: (error: unknown) => void): RunStore & {trim(): void} {
    const cache = new Map<string,{stamp: string; run: Run}>();
    let me: z.infer<typeof driver> | undefined;
    const self = () => {
        if (me) return me;
        const identity = readDeviceRuntimeProcessIdentity(process.pid);
        if (!identity) throw new Error("Unable to identify the server process.");
        return me = {instance:randomUUID(),pid:identity.pid,startToken:identity.startToken,commandHash:identity.commandHash};
    };
    function read(id: string): Run | undefined {
        let stamp;
        try { const s = statSync(join(featureDirectory(folder),id + ".json"),{bigint:true}); stamp = [s.ino,s.mtimeNs,s.size].join(":"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
        const known = cache.get(id);
        if (known?.stamp === stamp) return known.run;
        const run = fold(id,facts(store(id).read()));
        cache.set(id,{stamp,run});
        return run;
    }
    function list() {
        const runs: Run[] = [];
        for (const name of readdirSync(featureDirectory(folder))) {
            const id = /^([a-f0-9-]{36})\.json$/.exec(name)?.[1];
            // One damaged record must not hide the others.
            if (id) try { const run = read(id); if (run) runs.push(run); } catch (error) { report(error); }
        }
        return runs.sort((a,b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    }
    return {
        read,list,
        facts:id => facts(store(id).read()),
        create:(id,fact) => store(id).update(content => {
            if (content.facts.length) return false;
            content.facts.push({...fact,at:now()} as never);
            return true;
        }),
        change:(id,decide) => store(id).update(content => {
            const all = facts(content), run = fold(id,all);
            const added = decide(run)?.map((fact: NewFact) => ({...fact,at:now()}) as Fact);
            if (!added?.length) return run;
            content.facts.push(...added as never[]);
            return fold(id,facts(content));
        }),
        claim:id => store(id).update(content => {
            const mine = self(), other = content.driver;
            if (other && other.instance !== mine.instance) {
                const {status} = inspectDeviceRuntimeProcessIdentity(other,other.pid);
                if (status !== "exited" && status !== "mismatch") return false;
            }
            content.driver = mine;
            return true;
        }),
        release:id => { store(id).update(content => { if (content.driver?.instance === me?.instance) delete content.driver; }); },
        admission:(rule,decide) => withSharedMutationLock(join(featureDirectory(folder),"rule-" + rule + ".lock"),() => decide(list().filter(r => r.rule === rule)),{waitMs:15000,reclaimStale:true}),
        /** Old records keep only what recognises a repeated event. */
        trim() {
            const old = list().filter(r => r.ended && r.definition.steps.length).slice(0,-kept);
            for (const {id} of old) store(id).update(content => {
                const [first,...rest] = facts(content), last = rest.at(-1);
                if (first.type !== "created" || last?.type !== "ended") return;
                content.facts = [{...first,event:{...first.event,data:null},definition:{...first.definition,steps:[]}},last] as never;
            });
        },
    };
}
