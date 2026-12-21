import { createHash } from "node:crypto";
import { join } from "node:path";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory } from "../../server/adapters/json-store.js";

/**
 * One change of branches, worktrees or fetched refs at a time per shared Git directory, for all CCC processes of this
 * user. `common` is its real path. Programs outside CCC do not know this lock, so every change also passes Git the
 * value it expects. A lock of a process that ended is taken over.
 */
export async function withRepositoryLock<T>(common: string, work: () => Promise<T>, busy: () => Error, waitMs: number): Promise<T> {
    const file = join(featureDirectory("repositories"),"git-" + createHash("sha256").update(common).digest("hex") + ".lock");
    let started = false;
    try { return await withSharedMutationLockAsync(file,() => { started = true; return work(); },{waitMs}); }
    catch (error) {
        if (!started && (error as {code?: string}).code === "shared-mutation-lock-timeout") throw busy();
        throw error;
    }
}
