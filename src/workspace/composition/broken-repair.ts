import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
    createPreservedContentMerge, mergePreservingContent, noticeSkippedDependencyTrees, unlinkCapturedIgnoredDependencyLinks,
    WorktreeContentConflictError,
} from "../adapters/content.js";
import { isValidWorktree, primarySourceRepositoryForWorktree } from "../adapters/git-links.js";
import { hasGitMetadata } from "../adapters/git-queries.js";
import {
    assertQuarantinedIdentity, createPrivateQuarantine, removePrivateQuarantine, rollbackQuarantinedPath,
} from "../adapters/quarantine.js";
import { withSanitizedGitRepositoryEnvironment } from "../adapters/repository-identity.js";
import { warnDisplacedWorktreeRegistration, warnWorktreeRepairFailure } from "../adapters/repository-notices.js";
import { scanUnifiedNestedRepositories } from "../adapters/repository-scan.js";
import { commitQuarantinedMissingWorktreeRegistration, registrationToDisplace } from "../adapters/stale-registration.js";
import { createBrokenWorkspaceRepair } from "../application/repair-broken.js";
import type { WorktreeRepoResult } from "../domain/creation-result.js";
import { noted } from "./noted.js";
import { addedForRepair, sharedRepairPorts, type WorkspaceRepairNativeAuthority } from "./repair-ports.js";

export interface BrokenWorktreeEntry {
    name: string;
    sourcePath: string;
    destPath: string;
}

/**
 * Detect nested git repo directories in a workspace that have content
 * but are NOT valid worktrees of the source repo.
 *
 * These are "broken" entries that need user intervention (backup + recreate).
 * Only operates in unified mode (source is a git repo).
 */
export function detectBrokenWorktrees(
    sourcePath: string,
    wsPath: string,
): BrokenWorktreeEntry[] {
    const resolved = resolve(sourcePath);

    if (!hasGitMetadata(resolved)) {
        return [];
    }

    const broken: BrokenWorktreeEntry[] = [];
    const sourceEntries = scanUnifiedNestedRepositories(
        resolved,
        {
            strict: true,
            allowRegisteredWorktrees: Boolean(
                primarySourceRepositoryForWorktree(resolved),
            ),
        },
    );

    for (const entry of sourceEntries) {
        if (!entry.isGitRepo) continue;

        const destPath = join(wsPath, entry.name);
        if (!existsSync(destPath)) continue;

        try {
            const contents = readdirSync(destPath);
            if (contents.length === 0) continue; // Empty — handled by repairWorkspace
        } catch {
            continue;
        }

        // Has content — check if it's a valid worktree
        if (isValidWorktree(destPath, entry.path)) {
            continue; // Valid, nothing broken
        }

        broken.push({
            name: entry.name,
            sourcePath: entry.path,
            destPath,
        });
    }

    return broken;
}

/**
 * Fix a broken worktree entry by:
 * 1. Backing up existing content (rename to .ccc-backup)
 * 2. Creating a proper git worktree
 * 3. Restoring non-.git files from the backup
 * 4. Cleaning up the backup
 *
 * If worktree creation fails, the backup is restored and null is returned.
 */
export function fixBrokenWorktree(
    sourcePath: string,
    wsPath: string,
    repoName: string,
    branch: string,
    confirmed = false,
    cleanupOperations: {
        removeMergedBackup?: (path: string) => void;
    } = {},
): WorktreeRepoResult | null {
    return noted("repair", sourcePath, wsPath, branch, () => withSanitizedGitRepositoryEnvironment(() => fixBrokenWorktreeSanitized(
        sourcePath,
        wsPath,
        repoName,
        branch,
        confirmed,
        cleanupOperations,
    )));
}

const brokenWorkspaceRepair = createBrokenWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    ...sharedRepairPorts,
    runPreparedWorktreeAdd: addedForRepair,
    registrationToDisplace: (...args) => registrationToDisplace(...args),
    createPrivateQuarantine: (...args) => createPrivateQuarantine(...args),
    assertQuarantinedIdentity: (...args) => assertQuarantinedIdentity(...args),
    rollbackQuarantinedPath: (...args) => rollbackQuarantinedPath(...args),
    removePrivateQuarantine: (...args) => removePrivateQuarantine(...args),
    commitQuarantinedMissingWorktreeRegistration: (...args) => commitQuarantinedMissingWorktreeRegistration(...args),
    warnDisplacedWorktreeRegistration: (...args) => warnDisplacedWorktreeRegistration(...args),
    warnWorktreeRepairFailure: (...args) => warnWorktreeRepairFailure(...args),
    mergePreservingContent: (...args) => mergePreservingContent(...args),
    readDirectoryEntries: path => readdirSync(path),
    renameBrokenCheckout: (source, destination) => renameSync(source, destination),
    startDeleting: quarantine => quarantine.note.change({ state: "deleting" }),
    keepRegistration: registration => registration.location.note.forget(),
    createPreservedContentMerge: (worktreeRoot, quarantine) => createPreservedContentMerge(worktreeRoot, quarantine.directory),
    createContentConflictError: (path, merge) => new WorktreeContentConflictError(path, merge.conflicts),
    defaultRemoveMergedBackup: () => (path: string) => rmSync(path, { recursive: true, force: true }),
    unlinkMergeDependencyLinks: merge => unlinkCapturedIgnoredDependencyLinks(merge.skippedIgnoredDependencyTrees),
    noticeSkippedDependencyTrees,
});

function fixBrokenWorktreeSanitized(
    sourcePath: string,
    wsPath: string,
    repoName: string,
    branch: string,
    confirmed: boolean,
    cleanupOperations: {
        removeMergedBackup?: (path: string) => void;
    },
): WorktreeRepoResult | null {
    return brokenWorkspaceRepair.fixBrokenWorktreeSanitized(sourcePath, wsPath, repoName, branch, confirmed, cleanupOperations);
}
