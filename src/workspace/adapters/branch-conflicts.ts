import { resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { pathExistsStrict, sameExistingObject } from "./file-identity.js";
import { currentRefArguments, listWorktrees } from "./git-queries.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, isolatedPinnedRepositoryEnvironment,
    type NestedRepositoryIdentity,
} from "./repository-identity.js";

export class WorkspaceBranchConflictError extends Error {}

function liveWorktreeBranchConflicts(
    sourcePath: string,
    sourceIdentity: NestedRepositoryIdentity,
    workspacePath: string,
    expectedRef: string,
): string[] {
    const listed = listWorktrees({
        cwd: sourceIdentity.directory.realpath,
        env: isolatedPinnedRepositoryEnvironment(sourceIdentity),
    });
    assertNestedRepositoryIdentity(sourcePath, sourceIdentity);
    if (!listed) {
        throw new Error(`Unable to inspect Git worktree registry '${sourcePath}'.`);
    }
    return listed
        .filter(({ path, branch }) => branch === expectedRef
            && !sameExistingObject(path, workspacePath)
            && pathExistsStrict(path))
        .map(({ path }) => path);
}

export function throwOnLiveWorkspaceBranchConflict(
    sourcePath: string,
    sourceIdentity: NestedRepositoryIdentity,
    workspacePath: string,
    expectedRef: string,
): void {
    const conflicts = liveWorktreeBranchConflicts(
        sourcePath,
        sourceIdentity,
        workspacePath,
        expectedRef,
    );
    if (conflicts.length > 0) {
        throw new WorkspaceBranchConflictError(
            `Workspace branch '${expectedRef.slice("refs/heads/".length)}' is also checked out at '${conflicts[0]}'; refusing unsafe shared-branch worktree.`,
        );
    }
}

function readWorkspaceSymbolicRef(
    identity: NestedRepositoryIdentity,
): string | null {
    const symbolicRef = hostGit(
        "git",
        currentRefArguments,
        {
            cwd: identity.directory.realpath,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            env: isolatedPinnedRepositoryEnvironment(identity),
        },
    );
    if (!symbolicRef.error && symbolicRef.status === 1) return null;
    const branchRef = (symbolicRef.stdout ?? "").trim();
    if (symbolicRef.error || symbolicRef.status !== 0 || !branchRef) {
        throw new Error(`Unable to inspect workspace branch '${identity.directory.realpath}'.`);
    }
    return branchRef;
}

export function assertWorkspaceBranchIsExclusive(
    workspacePath: string,
    sourcePath: string,
    expectedBranch?: string,
): void {
    const sourceIdentity = captureNestedRepositoryIdentity(sourcePath);
    const workspaceIdentity = captureNestedRepositoryIdentity(workspacePath);
    if (!sameExistingObject(
        sourceIdentity.commonDirectory.realpath,
        workspaceIdentity.commonDirectory.realpath,
    )) {
        throw new Error(`Workspace is not owned by source repository '${resolve(sourcePath)}'.`);
    }

    const branchRef = readWorkspaceSymbolicRef(workspaceIdentity);
    assertNestedRepositoryIdentity(sourcePath, sourceIdentity);
    assertNestedRepositoryIdentity(workspacePath, workspaceIdentity);
    if (branchRef === null) {
        if (readWorkspaceSymbolicRef(workspaceIdentity) !== null) {
            throw new Error("Workspace branch changed during ownership validation.");
        }
        assertNestedRepositoryIdentity(sourcePath, sourceIdentity);
        assertNestedRepositoryIdentity(workspacePath, workspaceIdentity);
        return;
    }
    const expectedRef = expectedBranch ? `refs/heads/${expectedBranch}` : branchRef;
    if (branchRef !== expectedRef) {
        throw new Error(
            `Workspace branch changed during ownership validation: expected '${expectedRef}', found '${branchRef}'.`,
        );
    }

    throwOnLiveWorkspaceBranchConflict(
        sourcePath,
        sourceIdentity,
        workspacePath,
        expectedRef,
    );
    assertNestedRepositoryIdentity(sourcePath, sourceIdentity);
    assertNestedRepositoryIdentity(workspacePath, workspaceIdentity);
    if (readWorkspaceSymbolicRef(workspaceIdentity) !== branchRef) {
        throw new Error("Workspace branch changed during ownership validation.");
    }
    assertNestedRepositoryIdentity(sourcePath, sourceIdentity);
    assertNestedRepositoryIdentity(workspacePath, workspaceIdentity);
}
