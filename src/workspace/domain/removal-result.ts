export interface RemoveResult {
    removed: string[];
    errors: string[];
}

export interface WorkspaceRemovalRequest {
    sourcePath: string;
    branch: string;
    force: boolean;
}

export interface UnreachableRegistration {
    path: string;
    locked: boolean;
    /** Git's own folder for it, where Git refuses to remove it by its path. */
    registration?: string;
}

export interface WorkspaceStrandedRegistration {
    repository: string;
    held: UnreachableRegistration[];
}

/** The commands that free the branch, and touch no other working tree as `git worktree prune` would. */
export function commandsToFreeBranch(
    { repository, held }: WorkspaceStrandedRegistration,
    pasteable: (text: string) => string,
): string[] {
    const git = `git -C ${pasteable(repository)} worktree`;
    return held.flatMap(({ path, locked, registration }) => registration !== undefined
        // Git stays with the same commit there, and only lets go of the branch.
        ? [`git --git-dir ${pasteable(registration)} update-ref --no-deref HEAD HEAD`]
        // Recorded paths can begin with a dash; end the options before each one.
        : [...(locked ? [`${git} unlock -- ${pasteable(path)}`] : []), `${git} remove --force -- ${pasteable(path)}`]);
}

export type WorkspaceRemovalOutcome =
    | { kind: "removed"; result: RemoveResult; removedContainers: string[]; stranded: WorkspaceStrandedRegistration[] }
    | { kind: "incomplete"; result: RemoveResult }
    | { kind: "failed"; error: unknown; result: RemoveResult | null };

export type WorkspaceRemovalProgress =
    | { kind: "started"; branch: string }
    | { kind: "containers-removed"; names: readonly string[] }
    | { kind: "result"; removed: readonly string[]; errors: readonly string[] }
    | { kind: "incomplete"; removed: readonly string[] }
    | { kind: "removed" };
