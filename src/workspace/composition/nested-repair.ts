import { basename, dirname } from "node:path";
import { makeFolder, namesIn } from "../adapters/files.js";
import { sameDirectExistingObject } from "../adapters/file-identity.js";
import { normalizeOwnerVerifiedWorktreeGitLink } from "../adapters/git-link-files.js";
import { gitLinkKind, managementGitdirBackpointer } from "../adapters/git-links.js";
import { belongsToBareRepository, hasGitMetadata, registeredWorktreePath } from "../adapters/git-queries.js";
import { assertWorkspaceOwnership } from "../adapters/ownership.js";
import { removeDirectoryByQuarantine } from "../adapters/quarantine.js";
import { terminalSafe } from "../adapters/terminal-text.js";
import { createNestedWorkspaceRepair } from "../application/repair-nested.js";
import type { WorktreeRepoResult } from "../domain/creation-result.js";
import { noted } from "./noted.js";
import { addedForRepair, sharedRepairPorts, type WorkspaceRepairNativeAuthority } from "./repair-ports.js";

const nestedWorkspaceRepair = createNestedWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    ...sharedRepairPorts,
    basename: (...args) => basename(...args),
    hasGitMetadata: (...args) => hasGitMetadata(...args),
    belongsToBareRepository: (...args) => belongsToBareRepository(...args),
    gitLinkKind: (...args) => gitLinkKind(...args),
    assertWorkspaceOwnership: (...args) => assertWorkspaceOwnership(...args),
    removeDirectoryByQuarantine: (...args) => removeDirectoryByQuarantine(...args),
    managementGitdirBackpointer: (...args) => managementGitdirBackpointer(...args),
    sameDirectExistingObject: (...args) => sameDirectExistingObject(...args),
    registeredWorktreePath: (...args) => registeredWorktreePath(...args),
    runPreparedWorktreeAdd: addedForRepair,
    normalizeOwnerVerifiedWorktreeGitLink: (...args) => normalizeOwnerVerifiedWorktreeGitLink(...args),
    readDirectoryEntries: namesIn,
    createEmptyDirectory: makeFolder,
    staleDestinationNameMatches: (recordedGitFile, expectedGitFile, destPath) => process.platform === "win32"
                    ? basename(recordedGitFile).toLowerCase() === basename(expectedGitFile).toLowerCase()
                        && basename(dirname(recordedGitFile)).toLowerCase() === basename(destPath).toLowerCase()
                    : basename(recordedGitFile) === basename(expectedGitFile)
                        && basename(dirname(recordedGitFile)) === basename(destPath),
    noticePreservedRegistration: preserved => {
        preserved.registration.location.note.forget();
        process.stderr.write(
            `[ccc] NOTE: Preserved the previous Git worktree registration for ${terminalSafe(preserved.destination)} at ${terminalSafe(preserved.registration.location.path)}. If the old workspace reappears, do not use it until its Git link is repaired.\n`,
        );
    },
});

/**
 * Repair an existing workspace by creating worktrees for nested git repos
 * that are missing or empty in the workspace directory.
 *
 * This is useful when:
 * - A workspace was created before this feature existed
 * - New nested git repos were added to the source after workspace creation
 *
 * Only operates in unified mode (source is a git repo).
 * A new branch starts at the commit that the branch of the workspace records. With `continuesSource`, for a
 * workspace whose branch has just begun at the source's commit, it starts where the source stands.
 * Returns the list of repos that were repaired.
 */
export function repairWorkspace(sourcePath: string, wsPath: string, branch: string, continuesSource = false): WorktreeRepoResult[] {
    return noted("repair", sourcePath, wsPath, branch, () => nestedWorkspaceRepair.repairWorkspace(sourcePath, wsPath, branch, continuesSource));
}
