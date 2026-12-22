import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { withSharedMutationLockAsync, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory, persistentDirectory } from "../../server/adapters/json-store.js";
import { recorder } from "./process.js";

const name = (common: string) => "git-" + createHash("sha256").update(common).digest("hex");
const directory = () => join(persistentDirectory(),"repositories"), suffix = ".run.json";
const runs = (common: string) => join(directory(),name(common) + suffix);
const run = z.object({cwd:z.string(),pid:z.int().positive(),started:z.string(),removes:z.string().optional()});
function recorded(file: string) {
    try { return run.parse(JSON.parse(readFileSync(file,"utf8"))); } catch { return undefined; }
}
function isAlive({pid,started}: z.infer<typeof run>) {
    if (probeDeviceRuntimeProcessLiveness(pid) === "exited") return false;
    // The number may belong to a later process by now.
    const now = readStableProcessStart(pid);
    return !now || now === started;
}
/** Git that changes this repository right now, even if the server that started it has ended. */
export function surviving(common: string): {cwd: string} | undefined {
    const found = recorded(runs(common));
    return found && isAlive(found) ? found : undefined;
}
/** Folders that Git deletes right now, in any repository, even if the server that started it has ended. */
export function foldersBeingRemoved(): string[] {
    let files: string[];
    try { files = readdirSync(directory()).filter(file => file.endsWith(suffix)); } catch { return []; }
    return files.flatMap(file => {
        const found = recorded(join(directory(),file));
        return found?.removes !== undefined && isAlive(found) ? [found.removes] : [];
    });
}

/**
 * One change of branches or worktrees at a time per shared Git directory, for all CCC processes of this user. `common`
 * is its real path. Programs outside CCC do not know this lock, so every change also passes Git the value it expects.
 * A lock of a process that ended is taken over, but only once the Git that it started has ended too.
 */
export async function withRepositoryLock<T>(common: string, work: () => Promise<T>, busy: () => Error, waitMs: number): Promise<T> {
    const file = join(featureDirectory("repositories"),name(common) + ".lock"), end = performance.now() + waitMs;
    const record = {
        begin(cwd: string, pid: number, removes?: string) {
            // Without a start time the process has already ended. Git runs in any case, so a full disk must not break this off.
            try {
                const started = readStableProcessStart(pid);
                if (started) writeJsonFileAtomically(runs(common),{cwd,pid,started,removes});
            } catch { /* not recorded */ }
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
