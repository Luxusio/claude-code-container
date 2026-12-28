import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import type { WorktreeRepoResult } from "../domain/creation-result.js";
import type { WorktreeAdditionPorts } from "../ports/worktree-addition.js";
import {
    type BranchCreationFence, expectedFailedCreationBranchOid, readBranchTrackingConfig, replaceBranchTrackingConfig,
    rollbackFailedCreatedBranch,
} from "./branch-creation.js";
import {
    assertDirectoryIdentity, captureDirectoryIdentity, type DirectoryIdentity, observedRealpath, pathExistsStrict,
    relativePathEscapesRoot,
} from "./file-identity.js";
import { isValidWorktree } from "./git-links.js";
import { branchExistsInRepo, registeredWorktreePath, remoteWithBranch, worktreeRegistryEntryMatches } from "./git-queries.js";
import { removeDirectoryByQuarantine } from "./quarantine.js";
import {
    captureExistingWorktreeRegistrationFence, refreshMissingWorktreeRegistrationFenceFileIdentities,
    refreshWorktreeRegistrationFenceFileIdentities, removeRegisteredWorktree, type WorktreeRegistrationFence,
    worktreeRegistrationMatches, worktreeRegistrationOwnershipMatches,
} from "./registration.js";
import { type NestedRepositoryIdentity, pinnedNestedRepositoryEnvironment, withPinnedNestedRepository } from "./repository-identity.js";
import {
    commandsToFree, commitQuarantinedMissingWorktreeRegistration, displaceMissingRegistration, keepDisplacedRegistration,
    quarantineMissingWorktreeRegistration, type QuarantinedMissingWorktreeRegistration, restoreQuarantinedMissingWorktreeRegistration,
} from "./stale-registration.js";
import { gitFailureReason } from "./terminal-text.js";

export function ensureNestedWorktreeParent(
    workspacePath: string,
    destinationPath: string,
    createdParents: Map<string, DirectoryIdentity>,
    createMissing = true,
): {
    workspace: DirectoryIdentity;
    parents: Array<{ path: string; identity: DirectoryIdentity }>;
} {
    const workspace = captureDirectoryIdentity(workspacePath);
    const workspaceRoot = workspace.realpath;
    const parents: Array<{ path: string; identity: DirectoryIdentity }> = [];
    const relativeDestination = relative(workspacePath, destinationPath);
    const segments = relativeDestination.split(/[\\/]/);
    if (!relativeDestination || relativePathEscapesRoot(relativeDestination)
        || segments.some((segment) => !segment || segment === "." || segment === "..")) {
        throw new Error(`Nested worktree destination escapes its workspace: ${destinationPath}`);
    }

    let current = workspacePath;
    for (const segment of segments.slice(0, -1)) {
        current = join(current, segment);
        assertDirectoryIdentity(workspacePath, workspace);
        for (const parent of parents) {
            assertDirectoryIdentity(parent.path, parent.identity);
        }
        if (!pathExistsStrict(current)) {
            if (!createMissing) {
                throw new Error(`Nested worktree parent is missing: ${current}`);
            }
            mkdirSync(current);
            assertDirectoryIdentity(workspacePath, workspace);
            for (const parent of parents) {
                assertDirectoryIdentity(parent.path, parent.identity);
            }
            createdParents.set(current, captureDirectoryIdentity(current));
        }
        const observed = lstatSync(current);
        if (!observed.isDirectory() || observed.isSymbolicLink()) {
            throw new Error(`Nested worktree parent is not a safe directory: ${current}`);
        }
        const relativeObserved = relative(workspaceRoot, observedRealpath(current));
        if (relativePathEscapesRoot(relativeObserved)) {
            throw new Error(`Nested worktree parent escapes its workspace: ${current}`);
        }
        parents.push({
            path: current,
            identity: captureDirectoryIdentity(current),
        });
        assertDirectoryIdentity(workspacePath, workspace);
        for (const parent of parents) {
            assertDirectoryIdentity(parent.path, parent.identity);
        }
    }
    return { workspace, parents };
}

export function assertNestedWorktreeDestinationFence(
    workspacePath: string,
    destinationPath: string,
    fence: {
        workspace: DirectoryIdentity;
        parents: Array<{ path: string; identity: DirectoryIdentity }>;
    },
): void {
    assertDirectoryIdentity(workspacePath, fence.workspace);
    for (const parent of fence.parents) {
        assertDirectoryIdentity(parent.path, parent.identity);
        if (relativePathEscapesRoot(
            relative(fence.workspace.realpath, observedRealpath(parent.path)),
        )) {
            throw new Error(`Nested worktree parent escaped its workspace: ${parent.path}`);
        }
    }
    if (!pathExistsStrict(destinationPath)) return;
    const destination = lstatSync(destinationPath);
    if (!destination.isDirectory() || destination.isSymbolicLink()
        || relativePathEscapesRoot(relative(
            fence.workspace.realpath,
            observedRealpath(destinationPath),
        ))) {
        throw new Error(`Nested worktree destination escaped its workspace: ${destinationPath}`);
    }
}

export function rollbackFailedWorktreeAdd(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
    expectedBranchOid: BranchCreationFence | null,
    destinationIdentity: DirectoryIdentity,
    registrationFence: WorktreeRegistrationFence | null,
    quarantineBase = dirname(worktreePath),
    sourceIdentity?: NestedRepositoryIdentity,
    mutationGuard?: () => void,
): void {
    if (pathExistsStrict(worktreePath)) {
        assertDirectoryIdentity(worktreePath, destinationIdentity);
        if (isValidWorktree(worktreePath, repositoryPath)) {
            if (!registrationFence
                || !worktreeRegistrationOwnershipMatches(
                    repositoryPath,
                    worktreePath,
                    registrationFence,
                )) {
                throw new Error(
                    `Failed worktree creation found a foreign registration at '${worktreePath}'; preserving it.`,
                );
            }
            removeRegisteredWorktree(
                repositoryPath,
                worktreePath,
                destinationIdentity,
                true,
                quarantineBase,
                registrationFence,
                sourceIdentity
                    ? pinnedNestedRepositoryEnvironment(sourceIdentity)
                    : undefined,
                mutationGuard,
            );
        } else {
            removeDirectoryByQuarantine(
                worktreePath,
                destinationIdentity,
                quarantineBase,
                true,
            );
        }
    } else if (registeredWorktreePath(repositoryPath, worktreePath)) {
        if (!registrationFence) {
            throw new Error(
                `Failed worktree creation left an unowned registry entry at '${worktreePath}'.`,
            );
        }
        try {
            assertDirectoryIdentity(
                registrationFence.managementIdentity.realpath,
                registrationFence.managementIdentity,
            );
        } catch {
            throw new Error(
                `Failed worktree creation registry ownership changed at '${worktreePath}'; preserving it.`,
            );
        }
        if (!worktreeRegistryEntryMatches(
            repositoryPath,
            worktreePath,
            registrationFence.expectedRef,
            registrationFence.expectedOid,
        )) {
            throw new Error(
                `Failed worktree creation registry entry changed at '${worktreePath}'; preserving it.`,
            );
        }
        const quarantinedRegistration = quarantineMissingWorktreeRegistration(
            repositoryPath,
            worktreePath,
            registrationFence,
        );
        commitQuarantinedMissingWorktreeRegistration(quarantinedRegistration);
    }
    const rollbackBranch = () => rollbackFailedCreatedBranch(
        repositoryPath,
        branch,
        action,
        expectedBranchOid,
    );
    if (sourceIdentity) {
        withPinnedNestedRepository(sourceIdentity, rollbackBranch);
    } else {
        rollbackBranch();
    }
}

type PreparedWorktreeAddResult = {
    result: {
        error?: Error;
        status: number | null;
        stdout?: string;
        stderr?: string;
    };
    registrationFence: WorktreeRegistrationFence | null;
};

export function runPreparedWorktreeAdd(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    expectedBranchOid: string,
    destinationIdentity: DirectoryIdentity,
    destinationGuard?: () => void,
    sourceIdentity?: NestedRepositoryIdentity,
): PreparedWorktreeAddResult {
    try {
        destinationGuard?.();
        assertDirectoryIdentity(worktreePath, destinationIdentity);
    } catch (error) {
        return {
            result: { status: 1, error: error as Error },
            registrationFence: null,
        };
    }
    const registered = hostGit(
        "git",
        ["worktree", "add", "--no-checkout", worktreePath, branch],
        {
            cwd: repositoryPath,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            env: sourceIdentity && pinnedNestedRepositoryEnvironment(sourceIdentity),
        },
    );
    if (registered.error || registered.status !== 0) {
        return { result: registered, registrationFence: null };
    }
    let registrationFence: WorktreeRegistrationFence;
    try {
        destinationGuard?.();
        assertDirectoryIdentity(worktreePath, destinationIdentity);
        registrationFence = captureExistingWorktreeRegistrationFence(
            repositoryPath,
            worktreePath,
            branch,
            destinationIdentity,
        );
    } catch (error) {
        return {
            result: { status: 1, error: error as Error },
            registrationFence: null,
        };
    }
    if (!worktreeRegistrationMatches(
        repositoryPath,
        worktreePath,
        branch,
        expectedBranchOid,
        registrationFence,
    )) {
        return {
            result: {
                status: 1,
                stderr: "worktree branch identity changed after registration",
            },
            registrationFence,
        };
    }
    try {
        destinationGuard?.();
    } catch (error) {
        return {
            result: { status: 1, error: error as Error },
            registrationFence,
        };
    }
    const checkout = hostGit(
        "git",
        ["checkout", "--force", branch],
        { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    try {
        destinationGuard?.();
        registrationFence = refreshWorktreeRegistrationFenceFileIdentities(
            worktreePath,
            registrationFence,
        );
    } catch (error) {
        if (!pathExistsStrict(worktreePath)) {
            try {
                registrationFence = refreshMissingWorktreeRegistrationFenceFileIdentities(
                    repositoryPath,
                    worktreePath,
                    registrationFence,
                );
                return { result: checkout, registrationFence };
            } catch {
                // Preserve the original registration fence for conservative rollback.
            }
        }
        return {
            result: {
                status: 1,
                error: error as Error,
                stderr: "worktree branch identity changed during checkout",
            },
            registrationFence,
        };
    }
    if (checkout.error || checkout.status !== 0) {
        return { result: checkout, registrationFence };
    }
    return worktreeRegistrationMatches(
        repositoryPath,
        worktreePath,
        branch,
        expectedBranchOid,
        registrationFence,
    )
        ? { result: checkout, registrationFence }
        : {
            result: {
                status: 1,
                stderr: "worktree branch identity changed during checkout",
            },
            registrationFence,
        };
}

function reserveWorktreeDestination(
    worktreePath: string,
    destinationGuard?: () => void,
): DirectoryIdentity {
    destinationGuard?.();
    mkdirSync(worktreePath);
    const identity = captureDirectoryIdentity(worktreePath);
    destinationGuard?.();
    return identity;
}

export function prepareWorktreeCreation(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
    destinationGuard?: () => void,
    quarantineBase = dirname(worktreePath),
    /** Where a new branch begins, if not at the commit that the repository has checked out. */
    start?: string,
): {
    destinationIdentity: DirectoryIdentity;
    expectedBranchOid: BranchCreationFence;
} {
    const remote = action === "worktree-remote" ? remoteWithBranch(repositoryPath, branch) : null;
    if (action === "worktree-remote" && remote === null) throw new Error(`No remote has the branch '${branch}' any more. Run this command again.`);
    const sourceOid = expectedFailedCreationBranchOid(
        repositoryPath,
        branch,
        action,
        remote === null ? start : `refs/remotes/${remote}/${branch}`,
    );
    const configBefore = readBranchTrackingConfig(repositoryPath, branch);
    const destinationIdentity = reserveWorktreeDestination(
        worktreePath,
        destinationGuard,
    );
    if (action === "worktree-existing") {
        return {
            destinationIdentity,
            expectedBranchOid: {
                expectedOid: sourceOid,
                configBefore,
                configAfter: configBefore,
            },
        };
    }
    const undoReservation = (): void => {
        destinationGuard?.();
        assertDirectoryIdentity(worktreePath, destinationIdentity);
        removeDirectoryByQuarantine(worktreePath, destinationIdentity, quarantineBase, true);
    };
    // The settings go first. A branch without them would pass for one that follows nothing.
    let configAfter = configBefore;
    if (remote !== null) {
        const autoRebase = hostGit(
            "git",
            ["config", "--get", "branch.autoSetupRebase"],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const autoRebaseValue = autoRebase.status === 0
            ? (autoRebase.stdout ?? "").trim().toLowerCase()
            : "";
        configAfter = {
            remote: [remote],
            merge: [`refs/heads/${branch}`],
            rebase: autoRebaseValue === "always" || autoRebaseValue === "remote"
                ? ["true"]
                : [],
        };
        try {
            replaceBranchTrackingConfig(repositoryPath, branch, configBefore, configAfter);
        } catch (error) {
            undoReservation();
            throw error;
        }
    }
    destinationGuard?.();
    const branchArgs = ["branch", "--no-track", branch, sourceOid];
    const created = hostGit(
        "git",
        branchArgs,
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const current = hostGit(
        "git",
        ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (created.error || created.status !== 0
        || current.error || current.status !== 0
        || (current.stdout ?? "").trim() !== sourceOid) {
        const reason = gitFailureReason(created.stderr ?? "");
        const problem = `Branch '${branch}' changed while reserving worktree creation; preserving any existing ref.${reason ? ` git said: ${reason}` : ""}`;
        undoReservation();
        try { replaceBranchTrackingConfig(repositoryPath, branch, configAfter, configBefore); }
        catch (error) { throw new Error(`${problem} ${(error as Error).message}`, { cause: error }); }
        throw new Error(problem);
    }
    return {
        destinationIdentity,
        expectedBranchOid: {
            expectedOid: sourceOid,
            configBefore,
            configAfter,
        },
    };
}

/** Why Git added no working tree, and what to do if it still has the branch in a folder that is gone. */
export function failedAdditionReason(repositoryPath: string, branch: string, { stderr, error }: { stderr?: string; error?: Error }): string {
    const reason = (stderr ?? "").trim() || error?.message || "", commands = commandsToFree(repositoryPath, branch);
    return commands.length === 0 ? reason
        : `${reason}\nThe branch was in a folder that is not there any more. If it is gone for good, run this, then the same command again:\n${commands.map(command => `  ${command}`).join("\n")}`;
}

export type PreparedAddition = ReturnType<typeof prepareWorktreeCreation> & {
    /** What Git still knew of a folder that somebody had deleted at the same place. */
    displaced: QuarantinedMissingWorktreeRegistration | null;
};

/** Takes back the branch of a working tree that is gone again, and what had been set aside for it. */
export function rollbackAddedBranch(repositoryPath: string, branch: string, action: WorktreeRepoResult["action"], prepared: PreparedAddition | null): void {
    rollbackFailedCreatedBranch(repositoryPath, branch, action, prepared?.expectedBranchOid ?? null);
    if (prepared?.displaced) restoreQuarantinedMissingWorktreeRegistration(prepared.displaced);
}

export const workspaceWorktreeAdditionPorts: WorktreeAdditionPorts<PreparedAddition, WorktreeRegistrationFence> = {
    observeBranch: (request) => branchExistsInRepo(request.repositoryPath, request.branch),
    prepareAddition: ({ repositoryPath, destinationPath, branch }, action) => {
        const displaced = displaceMissingRegistration(repositoryPath, destinationPath, branch);
        try {
            return { ...prepareWorktreeCreation(repositoryPath, destinationPath, branch, action), displaced };
        } catch (error) {
            if (displaced) restoreQuarantinedMissingWorktreeRegistration(displaced);
            throw error;
        }
    },
    addPrepared: (request, prepared) => {
        const { result, registrationFence } = runPreparedWorktreeAdd(
            request.repositoryPath,
            request.destinationPath,
            request.branch,
            prepared.expectedBranchOid.expectedOid,
            prepared.destinationIdentity,
        );
        const succeeded = result.status === 0;
        if (succeeded && prepared.displaced) keepDisplacedRegistration(request.destinationPath, prepared.displaced);
        return {
            succeeded,
            failureDetail: succeeded ? "" : failedAdditionReason(request.repositoryPath, request.branch, result),
            registrationReceipt: registrationFence,
        };
    },
    compensateFailedAddition: (request, action, prepared, registrationReceipt) => {
        rollbackFailedWorktreeAdd(
            request.repositoryPath,
            request.destinationPath,
            request.branch,
            action,
            prepared.expectedBranchOid,
            prepared.destinationIdentity,
            registrationReceipt,
        );
        if (prepared.displaced) restoreQuarantinedMissingWorktreeRegistration(prepared.displaced);
    },
};
