// What `ccc @branch` offers to the rest of CCC. The work is done in src/workspace.
export type { RemoveResult } from "./workspace/domain/removal-result.js";
export type { WorktreeResult, WorktreeRepoResult } from "./workspace/domain/creation-result.js";
export { WORKTREE_SEPARATOR } from "./workspace/domain/workspace-naming.js";
export type { WorkspaceEntry } from "./workspace/domain/source-entry.js";
export {
    removeUnfinishedCopies,
    createPreservedContentMerge,
    WorktreeContentConflictError,
    setAsideConflictingContent,
    mergeWorktreeBackup,
} from "./workspace/adapters/content.js";
export { type DirectoryIdentity } from "./workspace/adapters/file-identity.js";
export { portableWorktreeGitDirectory, portableWorktreeBackpointer } from "./workspace/adapters/git-link-files.js";
export { UndeletableRestError, deleteRest } from "./workspace/adapters/quarantine.js";
export {
    type WorkspaceInfo,
    workspaceCurrentBranch,
    validateBranchName,
    parseWorktreeArg,
    enclosingGitWorkingTree,
    getWorkspacePath,
    workspaceExists,
    listWorkspaces,
} from "./workspace/adapters/workspaces.js";
export {
    assertWorkspaceReady,
    type WorkspaceWorktreeRepair,
    DamagedWorkspaceMetadataError,
    repairWorkspaceWorktree,
    isWorktreeWorkspace,
    detectWorktreeWorkspaceBranch,
} from "./workspace/adapters/workspace-branch.js";
export { assertWorkspaceBranch, assertWorkspaceRootOwnership, MissingWorkspaceRootRegistrationError } from "./workspace/adapters/ownership.js";
export { hasGitMetadata, branchExistsInRepo, checkOutBranch, committedContent } from "./workspace/adapters/git-queries.js";
export { canRecreateMissingWorkspaceRootRegistration, repairWorkspaceRootOwnership } from "./workspace/composition/root-repair.js";
export { scanDirectory, needsSubmoduleSetup, workspaceRepositoryNames } from "./workspace/adapters/repository-scan.js";
export { unreachableRecordedGitPath, isValidWorktree } from "./workspace/adapters/git-links.js";
export { pathContent, unmanagedPathRefusal, relayNestedRemovalError, warnDisplacedWorktreeRegistration } from "./workspace/adapters/repository-notices.js";
export { gitFailureReason, terminalSafeLiteral, pasteableArgument } from "./workspace/adapters/terminal-text.js";
export { type StrandedBranchRegistration, strandedBranchRegistrations } from "./workspace/adapters/stale-registration.js";
export { discardUnfinishedInitialization, initWithSubmodules } from "./workspace/composition/submodule-setup.js";
export { createWorkspace, completeWorkspace } from "./workspace/composition/creation.js";
export { repairWorkspace } from "./workspace/composition/nested-repair.js";
export { type WorktreeGitMount, containerGitSourceMountPath, getWorktreeGitMounts } from "./workspace/adapters/container-mounts.js";
export { type BrokenWorktreeEntry, detectBrokenWorktrees, fixBrokenWorktree } from "./workspace/composition/broken-repair.js";
export { removeWorkspace } from "./workspace/composition/removal.js";
