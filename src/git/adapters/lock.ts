import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { withSharedMutationLockAsync, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory, persistentDirectory } from "../../server/adapters/json-store.js";
import { recorder } from "./process.js";

const name = (common: string) => "git-" + createHash("sha256").update(common).digest("hex");
const runs = (common: string) => join(persistentDirectory(),"repositories",name(common) + ".run.json");
const run = z.object({cwd:z.string(),pid:z.int().positive(),started:z.string()});
/** Git that changes this repository right now, even if the server that started it has ended. */
export function surviving(common: string): {cwd: string} | undefined {
    let found;
    try { found = run.parse(JSON.parse(readFileSync(runs(common),"utf8"))); } catch { return undefined; }
    if (probeDeviceRuntimeProcessLiveness(found.pid) === "exited") return undefined;
    // The number may belong to a later process by now.
    const started = readStableProcessStart(found.pid);
    return started && started !== found.started ? undefined : found;
}

/**
 * One change of branches or worktrees at a time per shared Git directory, for all CCC processes of this user. `common`
 * is its real path. Programs outside CCC do not know this lock, so every change also passes Git the value it expects.
 * A lock of a process that ended is taken over, but only once the Git that it started has ended too.
 */
export async function withRepositoryLock<T>(common: string, work: () => Promise<T>, busy: () => Error, waitMs: number): Promise<T> {
    const file = join(featureDirectory("repositories"),name(common) + ".lock"), end = performance.now() + waitMs;
    const record = {
        begin(cwd: string, pid: number) {
            // Without a start time the process has already ended. Git runs in any case, so a full disk must not break this off.
            try { const started = readStableProcessStart(pid); if (started) writeJsonFileAtomically(runs(common),{cwd,pid,started}); } catch { /* not recorded */ }
        },
        end() { rmSync(runs(common),{force:true}); },
    };
    let started = false;
    try {
        return await withSharedMutationLockAsync(file,async () => {
            started = true;
            for (; surviving(common); await delay(250)) if (performance.now() > end) throw busy();
            return recorder.run(record,work);
        },{waitMs});
    } catch (error) {
        if (!started && (error as {code?: string}).code === "shared-mutation-lock-timeout") throw busy();
        throw error;
    }
}
