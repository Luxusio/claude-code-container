import { spawnSync } from "node:child_process";
import { withProjectFamilyLifecycleLock } from "../../session.js";
import { getProjectId } from "../../utils.js";
import { assertWorkspaceReady } from "../../worktree.js";

/** Stops or removes the container of a worktree workspace only while its working copies are verified. */
export function runWorktreeLifecycleOperation<T>(
    workspacePath: string,
    operation: () => T,
    familyLock: typeof withProjectFamilyLifecycleLock = withProjectFamilyLifecycleLock,
    workspaceGuard: typeof assertWorkspaceReady = assertWorkspaceReady,
    sourcePath?: string,
): T {
    const projectId = getProjectId(workspacePath);
    return familyLock(projectId, () => {
        workspaceGuard(workspacePath, spawnSync, sourcePath, { allowTrackedGitlinks: true });
        return operation();
    });
}
