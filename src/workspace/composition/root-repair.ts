import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { isElsewhere, namedPlace } from "../../real-path.js";
import { linksWithFile, makeFolder, namesIn, read, removeEmptyFolder, removeLink } from "../adapters/files.js";
import { throwOnLiveWorkspaceBranchConflict, WorkspaceBranchConflictError } from "../adapters/branch-conflicts.js";
import {
    assertDirectoryIdentity, assertFileIdentity, assertPathIdentity, captureDirectoryIdentity, captureFileIdentity,
    capturePathIdentity, type DirectoryIdentity, hasSpellings, pathExistsStrict, sameExistingObject, sameObservedPath,
} from "../adapters/file-identity.js";
import {
    captureWorktreeMetadata, normalizeWorktreeMetadataFile, portableWorktreeBackpointer, portableWorktreeGitDirectory,
    worktreeMetadataMatches,
} from "../adapters/git-link-files.js";
import { isSourceWorktreeManagementRoot, isValidWorktree } from "../adapters/git-links.js";
import { currentRef, currentRefArguments, registeredWorktreePath } from "../adapters/git-queries.js";
import { assertWorkspaceOwnershipEvidence, captureNestedWorkspaceOwnershipEvidence } from "../adapters/ownership-evidence.js";
import { missingWorktreeManagementMatches } from "../adapters/registration.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, pinnedNestedRepositoryEnvironment,
    withPinnedNestedRepository,
} from "../adapters/repository-identity.js";
import {
    assertCapturedDirectoryTree, captureDirectoryTree, commitQuarantinedMissingWorktreeRegistration,
    quarantineMissingWorktreeRegistration,
} from "../adapters/stale-registration.js";
import { gitFailureReason } from "../adapters/terminal-text.js";
import { getWorkspacePath } from "../adapters/workspaces.js";
import { createRootWorkspaceRepair } from "../application/repair-root.js";
import { noted, notedWorkspaces } from "./noted.js";
import type { WorkspaceRepairNativeAuthority } from "./repair-ports.js";

class WorkspaceRootRecoveryRollbackError extends Error {}

function workspaceRegistrationDigest(identity: DirectoryIdentity): string {
    const canonicalPath = process.platform === "win32"
        ? identity.realpath.toLowerCase()
        : identity.realpath;
    // Device/inode separate case-sensitive Windows objects with folded names.
    return createHash("sha256").update(JSON.stringify([
        canonicalPath, identity.dev, identity.ino,
    ])).digest("hex").slice(0, 12);
}

function rootWorkspaceGitObservation(
    result: { status: number | null; stderr?: string | null; error?: { message: string } },
    diagnostic: "branch" | "read" | "operation",
) {
    const detail = diagnostic === "branch" ? result.stderr ?? undefined
        : diagnostic === "read" ? (result.stderr ?? "").trim() || result.error?.message
        : result.stderr ?? result.error?.message;
    return {
        succeeded: !result.error && result.status === 0,
        failureReason: detail ? gitFailureReason(detail) : undefined,
    };
}

const rootWorkspaceRepair = createRootWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    resolve: (...args) => resolve(...args),
    join: (...args) => join(...args),
    dirname: (...args) => dirname(...args),
    basename: (...args) => basename(...args),
    getWorkspacePath: (...args) => getWorkspacePath(...args),
    sameObservedPath: (...args) => sameObservedPath(...args),
    sameExistingObject: (...args) => sameExistingObject(...args),
    pathExistsStrict: (...args) => pathExistsStrict(...args),
    isValidWorktree: (...args) => isValidWorktree(...args),
    isSourceWorktreeManagementRoot: (...args) => isSourceWorktreeManagementRoot(...args),
    workspaceRegistrationDigest: (...args) => workspaceRegistrationDigest(...args),
    captureNestedWorkspaceOwnershipEvidence: (...args) => captureNestedWorkspaceOwnershipEvidence(...args),
    assertWorkspaceOwnershipEvidence: (...args) => assertWorkspaceOwnershipEvidence(...args),
    captureNestedRepositoryIdentity: (...args) => captureNestedRepositoryIdentity(...args),
    assertNestedRepositoryIdentity: (...args) => assertNestedRepositoryIdentity(...args),
    captureDirectoryIdentity: (...args) => captureDirectoryIdentity(...args),
    assertDirectoryIdentity: (...args) => assertDirectoryIdentity(...args),
    capturePathIdentity: (...args) => capturePathIdentity(...args),
    assertPathIdentity: (...args) => assertPathIdentity(...args),
    captureFileIdentity: (...args) => captureFileIdentity(...args),
    assertFileIdentity: (...args) => assertFileIdentity(...args),
    captureDirectoryTree: (...args) => captureDirectoryTree(...args),
    assertCapturedDirectoryTree: (...args) => assertCapturedDirectoryTree(...args),
    captureMetadata: path => captureWorktreeMetadata(path),
    metadataMatches: (path, snapshot) => worktreeMetadataMatches(path, snapshot),
    worktreeGitDirectory: (path, snapshot) => {
        const match = snapshot.content.toString("utf-8").trim().match(/^gitdir:\s*(.+)$/);
        return match && !isElsewhere(match[1].trim(), dirname(path)) ? resolve(dirname(path), match[1].trim()) : null;
    },
    worktreeCommonDirectory: (managementDirectory, snapshot) => namedPlace(
        managementDirectory, snapshot.content.toString("utf-8").trim(),
    ),
    worktreeBackpointer: (path, snapshot, tree) => {
        const backpointer = snapshot.content.toString("utf-8").trim();
        return backpointer && !isElsewhere(backpointer, tree) ? isAbsolute(backpointer) ? backpointer : resolve(dirname(path), backpointer) : null;
    },
    metadataBranchRef: snapshot => {
        const ref = snapshot.content.toString("utf-8").trim().match(/^ref: (.+)$/)?.[1] ?? null;
        if (ref !== "refs/heads/.invalid") return ref;
        const asked = currentRef(hostGit("git", ["--git-dir", dirname(snapshot.identity.realpath), ...currentRefArguments], {
            encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        }));
        return asked && asked !== "HEAD" ? asked : null;
    },
    publishWorktreeGitLink: (workspacePath, workspaceIdentity, managementDirectory, managementIdentity, originalIdentity, original) => {
        const portableGitDirectory = portableWorktreeGitDirectory(
            hasSpellings ? workspaceIdentity.realpath : workspacePath,
            hasSpellings ? managementIdentity.realpath : managementDirectory,
        );
        assertPathIdentity(join(workspacePath, ".git"), original.identity);
        return normalizeWorktreeMetadataFile(
            join(workspacePath, ".git"), `gitdir: ${portableGitDirectory}\n`, originalIdentity, original.content,
        );
    },
    publishWorktreeBackpointer: (path, gitFile, originalIdentity, original) => {
        assertPathIdentity(path, original.identity);
        return normalizeWorktreeMetadataFile(path, `${portableWorktreeBackpointer(gitFile)}\n`, originalIdentity, original.content);
    },
    assertMetadataPublication: (path, publication) => assertPathIdentity(path, publication.identity),
    metadataPublicationMatches: (path, publication) => worktreeMetadataMatches(path, publication),
    restoreMetadata: (path, original, publication) => normalizeWorktreeMetadataFile(
        path, original.content, publication.identity, publication.content,
    ),
    pinnedNestedRepositoryEnvironment: (...args) => pinnedNestedRepositoryEnvironment(...args),
    withPinnedNestedRepository: (...args) => withPinnedNestedRepository(...args),
    throwOnLiveWorkspaceBranchConflict: (...args) => throwOnLiveWorkspaceBranchConflict(...args),
    registeredWorktreePath: (...args) => registeredWorktreePath(...args),
    missingWorktreeManagementMatches: (...args) => missingWorktreeManagementMatches(...args),
    quarantineMissingWorktreeRegistration: (...args) => quarantineMissingWorktreeRegistration(...args),
    commitQuarantinedMissingWorktreeRegistration: (...args) => commitQuarantinedMissingWorktreeRegistration(...args),
    probeSourceBranchHead: (sourceIdentity, sourceEnvironment, expectedRef, diagnostic) => {
        const result = hostGit(
            "git",
            ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
            {
                cwd: sourceIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: sourceEnvironment,
            },
        );
        return { ...rootWorkspaceGitObservation(result, diagnostic), oid: (result.stdout ?? "").trim() };
    },
    temporaryRegistrationPath: (workspacePath, workspaceIdentity, workspaceDigest) => {
        const temporary = join(
            dirname(hasSpellings ? workspaceIdentity.realpath : workspacePath),
            `.ccc-register-${workspaceDigest}-${randomBytes(16).toString("hex")}`,
        );
        notedWorkspaces.get(resolve(workspacePath))?.change({ temporary: resolve(temporary) });
        return temporary;
    },
    registerTemporaryWorktree: (sourceIdentity, sourceEnvironment, temporaryPath, expectedBranch) => rootWorkspaceGitObservation(hostGit(
            "git",
            ["worktree", "add", "--no-checkout", temporaryPath, expectedBranch],
            {
                cwd: sourceIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: sourceEnvironment,
            },
        ), "operation"),
    readTemporaryHead: (temporaryRepositoryIdentity, temporaryEnvironment) => {
        const result = hostGit(
            "git",
            ["rev-parse", "HEAD"],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        );
        return { ...rootWorkspaceGitObservation(result, "read"), oid: (result.stdout ?? "").trim() };
    },
    initializeTemporaryIndex: (temporaryRepositoryIdentity, temporaryEnvironment, expectedOid) => rootWorkspaceGitObservation(hostGit(
            "git",
            ["read-tree", expectedOid],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        ), "operation"),
    compareTemporaryIndex: (temporaryRepositoryIdentity, temporaryEnvironment, expectedOid) => rootWorkspaceGitObservation(hostGit(
            "git",
            ["diff", "--cached", "--quiet", expectedOid],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        ), "operation"),
    removeFailedTemporaryRegistration: (sourceIdentity, sourceEnvironment, temporaryPath) => rootWorkspaceGitObservation(hostGit(
                        "git",
                        ["worktree", "remove", "--force", temporaryPath],
                        {
                            cwd: sourceIdentity.directory.realpath,
                            encoding: "utf-8",
                            stdio: ["pipe", "pipe", "pipe"],
                            env: sourceEnvironment,
                        },
                    ), "operation"),
    probeBackpointerBranchHead: (sourceIdentity, expectedRef) => {
        const result = hostGit(
                "git",
                ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
                {
                    cwd: sourceIdentity.directory.realpath,
                    encoding: "utf-8",
                    stdio: ["pipe", "pipe", "pipe"],
                    env: pinnedNestedRepositoryEnvironment(sourceIdentity),
                },
            );
        return { ...rootWorkspaceGitObservation(result, "branch"), oid: (result.stdout ?? "").trim() };
    },
    captureIndexContent: read,
    metadataIndexMatches: (path, expected) => read(path).equals(expected),
    readDirectoryEntries: namesIn,
    createEmptyDirectory: makeFolder,
    removeTemporaryDirectory: removeEmptyFolder,
    unlinkTemporaryLink: removeLink,
    temporaryGitLinkIsRegular: linksWithFile,
    makeMissingRegistrationFence: (managementIdentity, gitdir, managementHeadIdentity, expectedOid, expectedRef) => {
        if (!worktreeMetadataMatches(join(managementIdentity.realpath, "gitdir"), gitdir)) {
            throw new Error("created registration changed during rollback");
        }
        return { managementIdentity, managementGitdirIdentity: gitdir.identity, managementHeadIdentity, expectedOid, expectedRef };
    },
    createRecoveryRollbackError: (message, cause) => new WorkspaceRootRecoveryRollbackError(message, { cause }),
    isExceptionalRecoveryError: error => error instanceof WorkspaceRootRecoveryRollbackError || error instanceof WorkspaceBranchConflictError,
});

/**
 * Repair a stale Git worktree backpointer without weakening ownership checks.
 *
 * Git records both a forward pointer in <worktree>/.git and a backpointer in
 * <common-git-dir>/worktrees/<entry>/gitdir. Moving a workspace can leave only
 * the backpointer stale. Before asking Git to repair it, prove that the
 * management entry belongs to the source repository and expected branch.
 */
function handleWorkspaceRootOwnership(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    missingRegistrationMode: "none" | "inspect" | "confirmed",
    reportFailure?: (reason: string) => void,
    onPreflightReady?: (assertUnchanged: () => void) => void,
    preflightFence?: () => void,
): boolean {
    return rootWorkspaceRepair.handleWorkspaceRootOwnership(workspacePath, sourcePath, expectedBranch, missingRegistrationMode, reportFailure, onPreflightReady, preflightFence);
}

export function canRecreateMissingWorkspaceRootRegistration(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    onPreflightReady?: (assertUnchanged: () => void) => void,
): boolean {
    return handleWorkspaceRootOwnership(
        workspacePath,
        sourcePath,
        expectedBranch,
        "inspect",
        undefined,
        onPreflightReady,
    );
}

export function repairWorkspaceRootOwnership(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    options: {
        confirmedMissingRegistration?: boolean;
        reportFailure?: (reason: string) => void;
        preflightFence?: () => void;
    } = {},
): boolean {
    return noted("repair", sourcePath, workspacePath, expectedBranch, () => handleWorkspaceRootOwnership(
        workspacePath,
        sourcePath,
        expectedBranch,
        options.confirmedMissingRegistration === true ? "confirmed" : "none",
        options.reportFailure,
        undefined,
        options.preflightFence,
    ));
}
