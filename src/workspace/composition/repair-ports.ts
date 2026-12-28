import { dirname, join, resolve } from "node:path";
import { type BranchCreationFence, rollbackFailedCreatedBranch } from "../adapters/branch-creation.js";
import type { PreservedContentMerge } from "../adapters/content.js";
import {
    assertDirectoryIdentity, captureDirectoryIdentity, type DirectoryIdentity, type FileIdentity, pathExistsStrict,
} from "../adapters/file-identity.js";
import type { WorktreeMetadataPublication, WorktreeMetadataSnapshot } from "../adapters/git-link-files.js";
import { isValidWorktree, primarySourceRepositoryForWorktree } from "../adapters/git-links.js";
import { branchExistsInRepo } from "../adapters/git-queries.js";
import type { WorkspaceOwnershipEvidence } from "../adapters/ownership-evidence.js";
import { assertWorkspaceRootOwnership } from "../adapters/ownership.js";
import type { QuarantineLocation } from "../adapters/quarantine.js";
import {
    type MissingWorktreeRegistrationFence, removeRegisteredWorktree, requireWorktreeRegistrationFence,
    type WorktreeRegistrationFence,
} from "../adapters/registration.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, type NestedRepositoryIdentity,
    pinnedNestedRepositoryEnvironment, withPinnedNestedRepository,
} from "../adapters/repository-identity.js";
import { scanUnifiedNestedRepositories } from "../adapters/repository-scan.js";
import {
    type CapturedDirectoryTree, captureMissingWorktreeRegistrationFence, type QuarantinedMissingWorktreeRegistration,
    quarantineMissingWorktreeRegistration, restoreQuarantinedMissingWorktreeRegistration,
} from "../adapters/stale-registration.js";
import { recordedCommit } from "../adapters/submodules.js";
import {
    assertNestedWorktreeDestinationFence, ensureNestedWorktreeParent, failedAdditionReason, prepareWorktreeCreation, rollbackFailedWorktreeAdd,
    runPreparedWorktreeAdd,
} from "../adapters/worktree-addition.js";

export type WorkspaceRepairNativeAuthority = {
    DirectoryIdentity: DirectoryIdentity;
    FileIdentity: FileIdentity;
    NestedRepositoryIdentity: NestedRepositoryIdentity;
    BranchCreationFence: BranchCreationFence;
    WorktreeRegistrationFence: WorktreeRegistrationFence;
    MissingWorktreeRegistrationFence: MissingWorktreeRegistrationFence;
    QuarantineLocation: QuarantineLocation;
    QuarantinedMissingWorktreeRegistration: QuarantinedMissingWorktreeRegistration;
    CapturedDirectoryTree: CapturedDirectoryTree;
    WorkspaceOwnershipEvidence: WorkspaceOwnershipEvidence;
    PreservedContentMerge: PreservedContentMerge;
    Environment: ReturnType<typeof pinnedNestedRepositoryEnvironment>;
    IndexContent: Buffer;
    MetadataSnapshot: WorktreeMetadataSnapshot;
    MetadataPublication: WorktreeMetadataPublication;
};

export const sharedRepairPorts = {
    resolve, join, dirname, primarySourceRepositoryForWorktree, assertWorkspaceRootOwnership, scanUnifiedNestedRepositories,
    captureNestedRepositoryIdentity, assertNestedRepositoryIdentity, ensureNestedWorktreeParent,
    assertNestedWorktreeDestinationFence, pathExistsStrict, captureDirectoryIdentity, assertDirectoryIdentity, isValidWorktree,
    withPinnedNestedRepository, captureMissingWorktreeRegistrationFence, quarantineMissingWorktreeRegistration,
    restoreQuarantinedMissingWorktreeRegistration, branchExistsInRepo, recordedCommit, prepareWorktreeCreation,
    requireWorktreeRegistrationFence, pinnedNestedRepositoryEnvironment, removeRegisteredWorktree, rollbackFailedCreatedBranch,
    rollbackFailedWorktreeAdd,
};

/** What the repairs need to know about a finished `git worktree add`. */
export const addedForRepair = (...args: Parameters<typeof runPreparedWorktreeAdd>) => {
    const { result, registrationFence } = runPreparedWorktreeAdd(...args);
    return {
        result: {
            succeeded: !result.error && result.status === 0,
            failureReason: failedAdditionReason(args[0], args[2], result) || `git exited with status ${String(result.status)}`,
        },
        registrationFence,
    };
};
