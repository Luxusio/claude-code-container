import { basename, dirname, join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { isThere, namesIn } from "../adapters/files.js";
import { isSameContent } from "../adapters/content.js";
import {
    assertDirectoryIdentity, captureDirectoryIdentity, captureEntryIdentity, type DirectoryIdentity, pathExistsStrict,
} from "../adapters/file-identity.js";
import { forgetInnerWorktrees, type InnerWorktree, innerWorktreeRefusal, innerWorktrees } from "../adapters/inner-worktrees.js";
import {
    gitLinkKind, isValidWorktree, primarySourceRepositoryForWorktree, stableGitLinkSnapshot, unreachableRecordedGitPath,
} from "../adapters/git-links.js";
import { currentBranch, currentRefArguments, hasGitMetadata } from "../adapters/git-queries.js";
import { assertWorkspaceBranch, assertWorkspaceRootOwnership } from "../adapters/ownership.js";
import { commitsOnlyHere } from "../adapters/other-repositories.js";
import { removeDirectoryByQuarantine, removePathByQuarantine } from "../adapters/quarantine.js";
import {
    captureExistingWorktreeRegistrationFence, removeRegisteredWorktree, type WorktreeRegistrationFence,
} from "../adapters/registration.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, type NestedRepositoryIdentity,
    pinnedNestedRepositoryEnvironment, withSanitizedGitRepositoryEnvironment,
} from "../adapters/repository-identity.js";
import { atOperatorPath, pathContent, relayNestedRemovalError, unmanagedPathRefusal } from "../adapters/repository-notices.js";
import { scanDirectory, scanSourceDirectory, scanUnifiedNestedRepositories } from "../adapters/repository-scan.js";
import { isNestedTrackedGitlink, trackedGitlinkPaths } from "../adapters/submodules.js";
import { pasteableArgument, terminalSafe } from "../adapters/terminal-text.js";
import { getWorkspacePath, validateBranchName } from "../adapters/workspaces.js";
import { assertNestedWorktreeDestinationFence, ensureNestedWorktreeParent } from "../adapters/worktree-addition.js";
import { createWorkspaceRemovalDispatch } from "../application/dispatch.js";
import { createMultiWorkspaceRemoval } from "../application/multi-removal.js";
import { createUnifiedWorkspaceRemoval, type UnifiedRemovalRequest } from "../application/unified-removal.js";
import type { RemoveResult } from "../domain/removal-result.js";
import { noted } from "./noted.js";

const workspaceRemovalDispatch = createWorkspaceRemovalDispatch<DirectoryIdentity, ReturnType<typeof pathContent>, RemoveResult>({
    validateBranch: branch => validateBranchName(branch),
    resolveSource: sourcePath => resolve(sourcePath),
    workspacePath: (sourcePath, branch) => getWorkspacePath(sourcePath, branch),
    destinationExists: isThere,
    assertRequestedBranch: (destinationPath, branch, sourcePath, force) => assertWorkspaceBranch(
        destinationPath, branch, hostGit, sourcePath,
        { allowTrackedGitlinks: true, allowMissingRepositories: true, allowAnyBranch: force },
    ),
    observeUnreachableRepositories: (destinationPath, unreachable, sourcePath) => {
        const repositories = scanUnifiedNestedRepositories(destinationPath, {
            allowRegisteredWorktrees: true, openingExistingWorkspace: true, unreachable,
        });
        // A submodule that only the workspace has initialized may hold commits that exist nowhere else.
        for (const { name, path } of repositories) {
            if (gitLinkKind(join(path, ".git")) === "gitlink" && !hasGitMetadata(join(sourcePath, name))) unreachable.push(path);
        }
    },
    observePathContent: path => pathContent(path),
    captureWorkspaceIdentity: path => captureDirectoryIdentity(path),
    sourceHasGitMetadata: sourcePath => hasGitMetadata(sourcePath),
    removeUnified: (request, identity) => withoutLoss(request, () => removeUnifiedWorkspace(request, identity)),
    removeMulti: (request, identity) => withoutLoss(request, () => removeMultiRepoWorkspace(request, identity)),
});

/** Work of the user in a workspace that belongs neither to it nor to its source. */
export function lostAlsoWithForce(sourcePath: string, workspacePath: string): { inner: InnerWorktree[]; refusals: string[] } {
    const source = resolve(sourcePath), inner = innerWorktrees(source, workspacePath);
    return { inner, refusals: [...inner.flatMap(tree => innerWorktreeRefusal(tree) ?? []), ...commitsOnlyHere(source, workspacePath)] };
}

/** Without `-f` everything that is not in the source keeps the workspace anyway. */
function withoutLoss({ repositoryPath, destinationPath, options }: UnifiedRemovalRequest, remove: () => RemoveResult): RemoveResult {
    if (options?.force !== true) return remove();
    const { inner, refusals } = lostAlsoWithForce(repositoryPath, destinationPath);
    if (refusals.length > 0) return { removed: [], errors: refusals };
    const result = remove();
    forgetInnerWorktrees(inner);
    return result;
}

/**
 * Remove a workspace: remove git worktrees, delete copied items, remove directory.
 *
 * Without --force:
 *   - Dirty worktrees are reported as errors
 *   - Non-empty workspace directory is reported as error
 *
 * With --force:
 *   - Dirty worktrees are force-removed
 *   - Remaining files are deleted
 */
export function removeWorkspace(sourcePath: string, branch: string, opts?: { force?: boolean }): RemoveResult {
    const workspacePath = getWorkspacePath(resolve(sourcePath), branch);
    const outcome = noted("remove", sourcePath, workspacePath, branch,
        () => workspaceRemovalDispatch.removeWorkspace(sourcePath, branch, opts));
    switch (outcome.kind) {
        case "missing":
            throw new Error(`Workspace not found: ${outcome.destinationPath}`);
        case "unmanaged":
            return { removed: [], errors: outcome.paths.map(({ path, content }) => unmanagedPathRefusal(path, content)) };
        case "dispatched":
            return outcome.result;
    }
}

const removeUnifiedWorkspace = createUnifiedWorkspaceRemoval<
    DirectoryIdentity,
    NestedRepositoryIdentity,
    ReturnType<typeof ensureNestedWorktreeParent>,
    WorktreeRegistrationFence,
    string
>({
    scanSource: (request) => scanUnifiedNestedRepositories(request.repositoryPath, {
        strict: true,
        allowRegisteredWorktrees: Boolean(primarySourceRepositoryForWorktree(request.repositoryPath)),
    }),
    destinationPath: (request, name) => join(request.destinationPath, name),
    pathExists: isThere,
    captureSourceIdentity: captureNestedRepositoryIdentity,
    captureDestinationFence: (request, destination) => ensureNestedWorktreeParent(
        request.destinationPath, destination, new Map<string, DirectoryIdentity>(), false,
    ),
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    assertSourceIdentity: assertNestedRepositoryIdentity,
    assertDestinationFence: (request, destination, fence) => assertNestedWorktreeDestinationFence(
        request.destinationPath, destination, fence,
    ),
    metadataExists: (destination) => isThere(join(destination, ".git")),
    metadataKind: (destination) => gitLinkKind(join(destination, ".git")),
    unreachableRecordedPath: unreachableRecordedGitPath,
    isTrackedGitlink: (request, repositories, entry) => isNestedTrackedGitlink(
        request.destinationPath, repositories, entry,
    ),
    inspectNestedStatus: (destination, mode) => {
        const status = hostGit("git", [
            "status",
            "--porcelain=v1",
            // Whole ignored folders are named once, so a dependency tree does not outgrow the output buffer.
            ...(mode === "ignored" ? ["--ignored", "--untracked-files=normal"] : ["--untracked-files=all"]),
        ], {
            cwd: destination, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return status.error || status.status !== 0
            ? { kind: "failed", readDetail: () => (status.stderr ?? "").trim() || status.error?.message || "" }
            : {
                kind: "observed",
                readContent: () => (status.stdout ?? "").split("\n")
                    .filter(line => mode === "ordinary" || line.startsWith("!! ")).join("\n").trim(),
            };
    },
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    pathContent,
    unmanagedPathRefusal,
    unreadablePathRefusal: (destination) => `ccc cannot delete a directory it cannot read: ${terminalSafe(destination)}`
        + " — make it readable, then re-run with -f",
    captureDirectoryIdentity,
    captureRegistration: (request, source, destination, identity) => captureExistingWorktreeRegistrationFence(
        source, destination, request.branch, identity, request.options?.force === true,
    ),
    removeRegisteredNested: (request, source, destination, identity, registration, force, sourceIdentity, guard, veto) => removeRegisteredWorktree(
        source, destination, identity, force, dirname(request.destinationPath), registration,
        pinnedNestedRepositoryEnvironment(sourceIdentity), guard, veto,
    ),
    relayEntryError: relayNestedRemovalError,
    assertRootOwnership: (request) => assertWorkspaceRootOwnership(request.destinationPath, request.repositoryPath),
    inspectRootBranch: (request) => {
        const result = hostGit("git", currentRefArguments, {
            cwd: request.destinationPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        const observedBranch = currentBranch(result);
        return { failed: !observedBranch, observedBranch };
    },
    inspectRootStatus: (request, sourceEntries, target, mode) => {
        const status = hostGit("git", [
            "status",
            "--porcelain=v1",
            ...(mode === "ignored" ? ["--ignored"] : []),
            "--untracked-files=all",
            ...(mode === "ordinary" ? ["--ignore-submodules=all"] : []),
            "--",
            ".",
            ...sourceEntries.map(({ name }) => `:(exclude,literal)${name}`),
        ], {
            cwd: target.kind === "quarantined" ? target.root : request.destinationPath,
            encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return status.error || status.status !== 0
            ? { kind: "failed", readDetail: () => (status.stderr ?? "").trim() || status.error?.message || "" }
            : { kind: "observed", readContent: () => (status.stdout ?? "").trim() };
    },
    workspaceName: (request) => basename(request.destinationPath),
    sourceName: (request) => basename(request.repositoryPath),
    removeRegisteredRoot: (request, identity, registration, veto) => {
        try {
            // Git needs force here for submodules. The user may not have asked to lose edits.
            removeRegisteredWorktree(
                request.repositoryPath, request.destinationPath, identity, true,
                dirname(request.destinationPath), registration, undefined, undefined, veto, request.options?.force === true,
            );
        } catch (error) {
            throw new Error(atOperatorPath((error as Error).message, request.destinationPath), { cause: error });
        }
    },
});

/** What `git worktree remove` would refuse for, asked without starting the removal. */
function worktreeRemovalRefusal(source: string, destination: string, force: boolean): string | null {
    const gitDirectory = stableGitLinkSnapshot(join(destination, ".git")).resolvedGitDirectory;
    if (pathExistsStrict(join(gitDirectory, "locked"))) {
        return `worktree is locked. Unlock it first: git -C ${pasteableArgument(source)} worktree unlock ${pasteableArgument(destination)}`;
    }
    if (force) return null;
    const identity = captureNestedRepositoryIdentity(destination);
    const status = hostGit("git", [
        "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none",
    ], {
        cwd: identity.directory.realpath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: Number.POSITIVE_INFINITY,
        env: pinnedNestedRepositoryEnvironment(identity),
    });
    if (status.error || status.status !== 0) {
        return (status.stderr ?? "").trim() || status.error?.message || "unable to inspect worktree status";
    }
    if (status.stdout.trim()) return "contains modified or untracked files, use --force to delete it";
    if (pathExistsStrict(join(gitDirectory, "modules"))
        || trackedGitlinkPaths(destination, true).some((name) => pathExistsStrict(join(destination, name, ".git")))) {
        return "contains submodules, use --force to delete it";
    }
    return ignoredContentRefusal(destination);
}

/** Git deletes ignored files together with a worktree and does not ask for --force, so this has to be asked before. */
function ignoredContentRefusal(worktreePath: string): string | null {
    const status = withSanitizedGitRepositoryEnvironment(() => hostGit(
        "git", ["status", "--porcelain=v1", "--ignored", "--untracked-files=normal"],
        { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: Number.POSITIVE_INFINITY },
    ));
    if (status.error || status.status !== 0) {
        return (status.stderr ?? "").trim() || status.error?.message || "unable to inspect ignored worktree content";
    }
    return /^!! /m.test(status.stdout) ? "worktree contains ignored files, use --force to delete it" : null;
}

const removeMultiRepoWorkspace = createMultiWorkspaceRemoval<
    DirectoryIdentity, DirectoryIdentity, WorktreeRegistrationFence
>({
    scanSource: (request) => scanSourceDirectory(request.repositoryPath),
    destinationPath: (request, name) => join(request.destinationPath, name),
    // Also a link that leads nowhere.
    pathExists: pathExistsStrict,
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    unmanagedPathRefusal: (destination) => unmanagedPathRefusal(destination, pathContent(destination)),
    captureWorktreeIdentity: captureDirectoryIdentity,
    captureRegistration: (request, source, destination, identity) => captureExistingWorktreeRegistrationFence(
        source,
        destination,
        request.branch,
        identity,
        request.options?.force === true,
    ),
    repositoryRefusal: (request, source, destination) => worktreeRemovalRefusal(
        source, destination, request.options?.force === true,
    ),
    removeRegisteredEntry: (request, source, destination, identity, receipt, force) => removeRegisteredWorktree(
        source,
        destination,
        identity,
        force,
        dirname(request.destinationPath),
        receipt,
        undefined,
        undefined,
        force ? undefined : (quarantinedPath) => {
            const refusal = ignoredContentRefusal(quarantinedPath);
            if (refusal !== null) throw new Error(refusal);
        },
    ),
    scanWorkspace: (request) => scanDirectory(request.destinationPath, { strict: true }),
    copiedEntryDiffers: (source, destination) => !isSameContent(source, destination),
    captureCopiedIdentity: captureEntryIdentity,
    quarantineCopiedEntry: (request, destination, identity) => removePathByQuarantine(
        destination,
        identity,
        dirname(request.destinationPath),
    ),
    remainingNames: (request) => namesIn(request.destinationPath),
    quarantineWorkspace: (request, identity) => removeDirectoryByQuarantine(request.destinationPath, identity),
    relayEntryError: relayNestedRemovalError,
});
