import type { WorktreeResult, WorktreeRepoResult } from "../domain/creation-result.js";
import type { WorkspaceDamage, WorkspaceRegistrationPreflight, WorkspaceRegistrationRepair, WorkspaceOpenConfirmation, WorkspaceOpenEvent } from "../domain/open.js";
type WorkspaceRegistrationRecovery = { repaired: boolean; failure?: string };
type WorkspaceRegistrationRepaired = { ok: boolean; detail: string };
/** What changes branches or worktrees may wait until another CCC process has finished with the repository. */
export interface WorkspaceOpenPorts {
    path(cwd: string, branch: string): string;
    projectId(path: string): string;
    family<T>(projectId: string, attempt: () => Promise<T>): Promise<T>;
    /** The workspace of this branch as the user has to type it in a command. */
    mark(branch: string): string;
    validateBranch(branch: string): undefined;
    /** Finishes or undoes what a killed command left. */
    settle(path: string, cwd: string): Promise<void>;
    exists(cwd: string, branch: string): boolean;
    hasGitMetadata(cwd: string): boolean;
    repairRoot(path: string, cwd: string, branch: string): undefined | Promise<undefined>;
    assertOwner(path: string, cwd: string): undefined;
    missingRegistration(error: unknown): boolean;
    registrationPreflight(path: string, cwd: string, branch: string): WorkspaceRegistrationPreflight | null;
    recoverRegistration(path: string, cwd: string, branch: string, preflight: WorkspaceRegistrationPreflight): WorkspaceRegistrationRecovery | Promise<WorkspaceRegistrationRecovery>;
    recoveryError(path: string, failure?: string): Error;
    inspectWorkspace(path: string): undefined;
    assertWorkspace(path: string, cwd: string, allowTrackedGitlinks: boolean): undefined;
    /** The branch that is checked out there, or `HEAD` for none. */
    currentBranch(path: string): string | undefined;
    repairNested(cwd: string, path: string, branch: string): WorktreeRepoResult[] | Promise<WorktreeRepoResult[]>;
    broken(cwd: string, path: string): { name: string }[];
    repairContent(cwd: string, path: string, name: string, branch: string): Promise<void>;
    submoduleRepos(cwd: string): string[] | null;
    initSubmodules(cwd: string): undefined | Promise<undefined>;
    create(cwd: string, branch: string): WorktreeResult | Promise<WorktreeResult>;
    damage(error: unknown): WorkspaceDamage | null;
    repairRegistration(repair: WorkspaceRegistrationRepair): WorkspaceRegistrationRepaired | Promise<WorkspaceRegistrationRepaired>;
    confirm(request: WorkspaceOpenConfirmation): Promise<boolean>;
    report(event: WorkspaceOpenEvent): undefined;
}
