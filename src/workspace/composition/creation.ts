import { basename, dirname, join, resolve } from "node:path";
import { isMissingOrEmpty, makeFolder, makeFolderAround, namesIn, removeEmptyFolder } from "../adapters/files.js";
import { canBeCopied, copyEntry } from "../adapters/content.js";
import { assertDirectoryIdentity, captureDirectoryIdentity, captureEntryIdentity, pathExistsStrict } from "../adapters/file-identity.js";
import { isLinkedWorktree, isValidWorktree } from "../adapters/git-links.js";
import { hasGitMetadata } from "../adapters/git-queries.js";
import { removeDirectoryByQuarantine, removePathByQuarantine } from "../adapters/quarantine.js";
import { removeRegisteredWorktree, requireWorktreeRegistrationFence } from "../adapters/registration.js";
import { scanSourceDirectory, scanUnifiedNestedRepositories } from "../adapters/repository-scan.js";
import { terminalSafe } from "../adapters/terminal-text.js";
import { enclosingGitWorkingTree, getWorkspacePath, validateBranchName, warnWorkspaceInsideRepository } from "../adapters/workspaces.js";
import { rollbackAddedBranch, workspaceWorktreeAdditionPorts } from "../adapters/worktree-addition.js";
import { createWorkspaceCreationDispatch } from "../application/dispatch.js";
import { createMultiWorkspaceCreation } from "../application/multi-creation.js";
import { createUnifiedWorkspaceCreation } from "../application/unified-creation.js";
import type { WorktreeResult } from "../domain/creation-result.js";
import { repairWorkspace } from "./nested-repair.js";
import { noted, noteFolder } from "./noted.js";

const createUnifiedWorkspace = createUnifiedWorkspaceCreation({
    ...workspaceWorktreeAdditionPorts,
    requireRootRegistration: (receipt, request) => requireWorktreeRegistrationFence(
        receipt,
        request.destinationPath,
    ),
    sourceWorkspaceName: (request) => basename(request.repositoryPath),
    repairNestedWorktrees: (request, action) => repairWorkspace(
        request.repositoryPath,
        request.destinationPath,
        request.branch,
        action === "worktree-new",
    ),
    rootWorktreeMatches: (request) => isValidWorktree(request.destinationPath, request.repositoryPath),
    removeRegisteredRoot: (request, registration) => removeRegisteredWorktree(
        request.repositoryPath,
        request.destinationPath,
        registration.destinationIdentity,
        true,
        dirname(request.destinationPath),
        registration,
    ),
    rollbackCreatedRootBranch: (request, action, prepared) => rollbackAddedBranch(request.repositoryPath, request.branch, action, prepared),
});

const createMultiRepoWorkspace = createMultiWorkspaceCreation({
    ...workspaceWorktreeAdditionPorts,
    scanSource: (request) => scanSourceDirectory(request.repositoryPath).filter(canBeCopied),
    destinationPath: (request, name) => join(request.destinationPath, name),
    ensureWorkspaceParent: (request) => makeFolderAround(request.destinationPath),
    createWorkspaceExclusive: (request) => {
        makeFolder(request.destinationPath);
        noteFolder(request.destinationPath);
    },
    captureWorkspaceIdentity: (request) => captureDirectoryIdentity(request.destinationPath),
    requireRegistration: requireWorktreeRegistrationFence,
    pathExists: pathExistsStrict,
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    removeRegisteredWorktree: (request, source, destination, receipt) => removeRegisteredWorktree(
        source,
        destination,
        receipt.destinationIdentity,
        true,
        dirname(request.destinationPath),
        receipt,
    ),
    rollbackCreatedBranch: rollbackAddedBranch,
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    workspaceEntryCount: (request) => namesIn(request.destinationPath).length,
    quarantineWorkspace: (request, identity) => removeDirectoryByQuarantine(request.destinationPath, identity),
    copyEntry,
    captureCopiedIdentity: captureEntryIdentity,
    quarantineCopiedEntry: (request, destination, identity) => removePathByQuarantine(
        destination,
        identity,
        dirname(request.destinationPath),
    ),
});

const workspaceCreationDispatch = createWorkspaceCreationDispatch({
    validateBranch: branch => validateBranchName(branch),
    resolveSource: sourcePath => resolve(sourcePath),
    workspacePath: (sourcePath, branch) => getWorkspacePath(sourcePath, branch),
    enclosingRepository: destinationPath => enclosingGitWorkingTree(dirname(destinationPath)),
    warnEnclosing: (destinationPath, enclosing) => warnWorkspaceInsideRepository(destinationPath, enclosing),
    sourceHasGitMetadata: sourcePath => hasGitMetadata(sourcePath),
    createUnified: request => {
        scanUnifiedNestedRepositories(request.repositoryPath, {
            strict: true, allowRegisteredWorktrees: isLinkedWorktree(request.repositoryPath), refuseUninitialized: true,
        });
        return createUnifiedWorkspace(request);
    },
    createMulti: request => createMultiRepoWorkspace(request),
});

/**
 * Create a workspace with git worktrees.
 *
 * Two modes:
 *
 * 1. **Unified mode** (sourcePath is a git repo):
 *    - Creates linked worktrees for the top-level repo and initialized submodules
 *    - All files (.claude, .env, etc.) are part of the repo, fully isolated
 *
 * 2. **Multi-repo mode** (sourcePath is NOT a git repo):
 *    - Creates worktrees per child git repo
 *    - Copies non-repo items into workspace (isolated per worktree)
 *
 * @throws {Error} If branch name is invalid
 * @throws {Error} If no git repos found in sourcePath
 * @throws {Error} If workspace already exists or is being created by another process
 * @throws {Error} If git worktree creation fails (after rollback)
 */
export function createWorkspace(sourcePath: string, branch: string): WorktreeResult {
    return noted("make", sourcePath, getWorkspacePath(resolve(sourcePath), branch), branch,
        () => workspaceCreationDispatch.createWorkspace(sourcePath, branch));
}

/** Makes room for a workspace whose folder somebody emptied. Only while no other command can be making it: an empty folder is how that begins. */
export function clearEmptiedWorkspace(sourcePath: string, branch: string): void {
    const workspace = getWorkspacePath(resolve(sourcePath), branch);
    if (!pathExistsStrict(workspace) || !isMissingOrEmpty(workspace)) return;
    try { removeEmptyFolder(workspace); }
    catch (error) {
        throw new Error(`The empty folder ${terminalSafe(workspace)} is in the way of the workspace and cannot be deleted: ${(error as Error).message}`
            + "\nClose the programs and terminals that use it, then run this command again.", { cause: error });
    }
}

/** Adds what is missing in a workspace whose creation or removal was killed. */
export function completeWorkspace(sourcePath: string, workspacePath: string, branch: string): void {
    if (hasGitMetadata(sourcePath)) repairWorkspace(sourcePath, workspacePath, branch);
    else createMultiRepoWorkspace({ repositoryPath: sourcePath, destinationPath: workspacePath, branch, resume: true });
}
