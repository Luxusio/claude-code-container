import { randomUUID } from "node:crypto";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { inspectDeviceRuntimeProcessIdentity, ownProcessRecord } from "@ccc/device-lab/device-lab-process-identity.js";
import { featureDirectory, jsonStore, lockDirectory } from "../../server/adapters/json-store.js";
import { fold, shortened, type Fact, type NewFact, type Run } from "../domain/run.js";
import type { RunStore } from "../ports/engine.js";

/** Ended runs that stay readable, how long each one stays at least unless there are `most`, how many are removed at once,
 *  and IDs of removed runs per file. There are 256 files. */
export interface Kept { runs: number; age: number; most: number; atOnce: number; ids: number }
const folder = "automation-runs", usual: Kept = {runs:500,age:3600000,most:2000,atOnce:20,ids:1000};
/** A temporary file this old belongs to a server that crashed while it wrote. */
const leftover = 3600000;
const driver = z.object({instance:z.uuid(),pid:z.int().positive(),startToken:z.string(),commandHash:z.string()});
const schema = z.object({facts:z.array(z.looseObject({at:z.number(),type:z.string()})),driver:driver.optional()});
const store = (id: string) => jsonStore({file:folder + "/" + id + ".json",version:1,schema,initial:() => ({facts:[]}),crowded:true});
/** A removed run leaves its ID, so that its event does not start it again. IDs are hashes and spread evenly. */
const removed = (id: string) => jsonStore<Record<string,number>>({file:"automation-ended/" + id.slice(0,2) + ".json",version:1,schema:z.record(z.string(),z.number()),initial:() => ({})});
const facts = (content: z.infer<typeof schema>) => content.facts as unknown as Fact[];
const older = (a: Run, b: Run) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
class Known extends Error {}

/** One private file per run. Its name follows from rule and event, so a second run cannot exist. */
export function fileRuns(now: () => number, report: (error: unknown) => void, kept = usual):
    RunStore & {wasRemoved(id: string): boolean; trim(needed: (run: Run) => boolean): void} {
    const cache = new Map<string,{stamp: string; run: Run}>();
    let me: z.infer<typeof driver> | undefined, directory: string | undefined, seen: {stamp: bigint; at: number} | undefined;
    const place = () => directory ??= featureDirectory(folder);
    const self = () => {
        if (me) return me;
        const identity = ownProcessRecord();
        if (!identity) throw new Error("Unable to identify the server process.");
        return me = {instance:randomUUID(),pid:identity.pid,startToken:identity.startToken,commandHash:identity.commandHash};
    };
    function read(id: string): Run | undefined {
        let stamp;
        try { const s = statSync(join(place(),id + ".json"),{bigint:true}); stamp = [s.ino,s.mtimeNs,s.size].join(":"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { cache.delete(id); return undefined; } throw error; }
        const known = cache.get(id);
        if (known?.stamp === stamp) return known.run;
        const run = fold(id,facts(store(id).read()));
        cache.set(id,{stamp,run});
        return run;
    }
    function removeLeftover(path: string, at: number) {
        try { if (at - statSync(path).mtimeMs > leftover) unlinkSync(path); }
        catch { /* its writer was faster */ }
    }
    /** Every write replaces a file, which changes the folder. While that did not happen, memory is right. */
    function refresh() {
        const at = Date.now(), {mtimeNs:stamp} = statSync(place(),{bigint:true});
        // A change right after the last look may carry the same time.
        if (seen?.stamp === stamp && seen.at - Number(stamp / 1000000n) > 50) return;
        const names = new Set<string>();
        for (const name of readdirSync(place())) {
            const id = /^([a-f0-9-]{36})\.json$/.exec(name)?.[1];
            if (!id) {
                if (name.endsWith(".tmp")) removeLeftover(join(place(),name),at);
                continue;
            }
            names.add(id);
            // An ended run stays as it is. One damaged record must not hide the others.
            if (!cache.get(id)?.run.ended) try { read(id); } catch (error) { report(error); }
        }
        for (const id of cache.keys()) if (!names.has(id)) cache.delete(id);
        seen = {stamp,at};
    }
    const all = (wanted: (run: Run) => boolean) => { refresh(); return [...cache.values()].flatMap(({run}) => wanted(run) ? [run] : []).sort(older); };
    const list = () => all(() => true), open = () => all(r => !r.ended);
    return {
        read,list,open,
        wasRemoved:id => Object.hasOwn(removed(id).read(),id),
        facts:id => facts(store(id).read()),
        create(id,fact) {
            try {
                return store(id).update(content => {
                    if (content.facts.length) return false;
                    // Looked up here, because a removal writes the ID first and deletes the file then.
                    if (Object.hasOwn(removed(id).read(),id)) throw new Known();
                    content.facts.push({...fact,at:now()} as never);
                    return true;
                });
            } catch (error) { if (error instanceof Known) return false; throw error; }
        },
        change(id,decide) {
            const run = store(id).update(content => {
                const before = facts(content), current = fold(id,before);
                const added = decide(current)?.map((fact: NewFact) => ({...fact,at:now()}) as Fact);
                if (!added?.length) return current;
                content.facts = shortened([...before,...added]) as never[];
                return fold(id,facts(content));
            });
            // Also for an ended run, which a refresh would not read again.
            cache.delete(id);
            return read(id) ?? run;
        },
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
        admission:(rule,decide) => withSharedMutationLock(join(lockDirectory(folder),"rule-" + rule + ".lock"),() => decide(open().filter(r => r.rule === rule)),{waitMs:15000,reclaimStale:true}),
        /** Removes the runs that ended first, a few at a time. `needed` keeps those that still explain something. */
        trim(needed) {
            const ended = all(r => !!r.ended), surplus = ended.length - kept.runs;
            if (surplus <= 0) return;
            // The due time of a schedule is found again after a restart. A later start by hand does not replace its run.
            const newest = new Set(new Map(ended.map(r => [r.rule + r.event.type,r.id])).values()), before = now() - kept.age;
            const overflow = ended.length - kept.most;
            const old = ended.sort((a,b) => a.ended!.at - b.ended!.at).slice(0,surplus)
                .filter((r,i) => (i < overflow || r.ended!.at <= before) && !newest.has(r.id) && !needed(r)).slice(0,kept.atOnce);
            const shards = new Map<string,Run[]>();
            // Earlier due times never come back. Their IDs would only push out those of issues and webhooks.
            for (const run of old) if (run.event.type !== "schedule") shards.set(run.id.slice(0,2),[...shards.get(run.id.slice(0,2)) ?? [],run]);
            for (const [first,runs] of shards) removed(first).update(ids => {
                for (const run of runs) ids[run.id] = run.ended!.at;
                for (const [id] of Object.entries(ids).sort((a,b) => a[1] - b[1]).slice(0,-kept.ids)) delete ids[id];
            });
            for (const {id} of old) { unlinkSync(join(place(),id + ".json")); cache.delete(id); }
        },
    };
}
