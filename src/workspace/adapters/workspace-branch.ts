import { workspaceMark } from "./workspace-command.js";
import { basename, dirname, join } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { iterateWorkspaceSourceBasenames } from "../domain/workspace-naming.js";
import { pathExistsStrict, sameObservedPath } from "./file-identity.js";
import { isMissingOrEmpty } from "./files.js";
import { gitLinkKind, unreachableRecordedGitPath } from "./git-links.js";
import { currentBranch, currentRefArguments, hasGitMetadata, registryContainsWorktree } from "./git-queries.js";
import {
    assertWorkspaceOwnership, branchRepositories, siblingRegisteredWorkspacePaths, siblingSourceRegistersWorkspace,
} from "./ownership.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, pinnedNestedRepositoryEnvironment,
    withSanitizedGitRepositoryEnvironment,
} from "./repository-identity.js";
import { repositoryAroundWorkspace, warnUnreachableNestedRepository } from "./repository-notices.js";
import { scanDirectory, scanSourceDirectory, scanUnifiedNestedRepositories } from "./repository-scan.js";
import { terminalSafe } from "./terminal-text.js";

export function assertWorkspaceReady(
    workspacePath: string,
    git: typeof hostGit = hostGit,
    sourcePath?: string,
    options: { allowTrackedGitlinks?: boolean } = {},
): void {
    if (!pathExistsStrict(workspacePath)) {
        throw new Error("Workspace no longer exists.");
    }
    if (sourcePath) {
        assertWorkspaceOwnership(workspacePath, sourcePath, options);
    }
    const repositories = withSanitizedGitRepositoryEnvironment(
        () => observeWorktreeWorkspaceBranches(workspacePath, git, options),
    );
    if (!repositories) {
        throw new Error("Unable to verify workspace readiness: no worktree repositories found.");
    }
}

/**
 * "Workspace Git metadata is missing or damaged." on its own is a dead end: it says something
 * is broken, names nothing, and offers no way out — which is the same defect as refusing an
 * orphaned checkout with an ownership message.
 *
 * The remedy is measured, not assumed. With the registration intact and the checkout's `.git`
 * file naming a directory that is gone, `git worktree prune` removes nothing — it only drops
 * registrations whose directory is missing, and this one is present. `git worktree repair`
 * reports `.git file broken` and rewrites the file to the real administrative directory.
 */
export type WorkspaceWorktreeRepair = {
    /** The checkout inside the workspace whose `.git` file no longer resolves. */
    readonly checkoutPath: string;
    /** The repository that still registers it, and the only place `repair` can run. */
    readonly sourcePath: string;
};

/**
 * Carries what a caller needs to offer the repair rather than dictate it. Printing a command
 * and making the operator retype it is not a remedy; ccc knows the repository, the checkout
 * and the command, so it can ask for consent and run it.
 */
export class DamagedWorkspaceMetadataError extends Error {
    readonly repairs: readonly WorkspaceWorktreeRepair[];
    constructor(message: string, repairs: readonly WorkspaceWorktreeRepair[]) {
        super(message);
        this.name = "DamagedWorkspaceMetadataError";
        this.repairs = repairs;
    }
}

/** Map each unusable checkout back to the sibling source repository that still registers it. */
function workspaceWorktreeRepairPlan(
    workspacePath: string,
    unusablePaths: readonly string[],
): WorkspaceWorktreeRepair[] {
    const repairs: WorkspaceWorktreeRepair[] = [];
    const remaining = new Set(unusablePaths);
    const workspaceName = basename(workspacePath);
    for (const sourceBasename of iterateWorkspaceSourceBasenames(workspaceName)) {
        const sourcePath = join(dirname(workspacePath), sourceBasename);
        if (pathExistsStrict(sourcePath)) {
            const consider = (owner: string, checkoutPath: string) => {
                if (!remaining.has(checkoutPath)) return;
                if (!hasGitMetadata(owner)) return;
                if (!registryContainsWorktree(owner, checkoutPath)) return;
                remaining.delete(checkoutPath);
                repairs.push({ checkoutPath, sourcePath: owner });
            };
            consider(sourcePath, workspacePath);
            try {
                const entries = hasGitMetadata(sourcePath)
                    ? scanUnifiedNestedRepositories(
                        sourcePath,
                        { strict: true, allowRegisteredWorktrees: true },
                    )
                    : scanSourceDirectory(sourcePath);
                for (const entry of entries) {
                    if (entry.isGitRepo) consider(entry.path, join(workspacePath, entry.name));
                }
            } catch {
                // A source that cannot be scanned simply offers no repair for these paths.
            }
        }
    }
    return repairs;
}

/**
 * Run `git worktree repair` for one damaged checkout, from the repository that owns it.
 * Measured: with the registration intact and the checkout's `.git` file naming a directory
 * that is gone, `prune` removes nothing and `repair` relinks it.
 */
export function repairWorkspaceWorktree(
    repair: WorkspaceWorktreeRepair,
    git: typeof hostGit = hostGit,
): { ok: boolean; detail: string } {
    const result = git("git", ["worktree", "repair", repair.checkoutPath], {
        cwd: repair.sourcePath,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
    });
    if (result.error) return { ok: false, detail: result.error.message };
    const detail = [(result.stdout ?? "").trim(), (result.stderr ?? "").trim()]
        .filter(Boolean)
        .join(" ");
    return { ok: result.status === 0, detail };
}

function damagedWorkspaceMetadataError(
    workspacePath: string,
    registeredPaths: readonly string[],
): Error {
    if (registeredPaths.length > 0 && registeredPaths.every(isMissingOrEmpty)) return new DamagedWorkspaceMetadataError(
        `The working trees of ${terminalSafe(workspacePath)} are gone:${registeredPaths.map(path => `\n  ${terminalSafe(path)}`).join("")}`
        + `\n\nGit still has their branches. Run \`ccc ${workspaceMark("<branch>")}\` in the source folder: it says how to get them back.`,
        [],
    );
    const paths = registeredPaths.length > 0 ? registeredPaths : [workspacePath];
    const listed = paths.map((path) => `\n  ${terminalSafe(path)}`).join("");
    const repairs = workspaceWorktreeRepairPlan(workspacePath, paths);
    return new DamagedWorkspaceMetadataError(
        "Workspace Git metadata is missing or damaged."
        + `\n\nA source repository still registers a linked worktree at:${listed}`
        + "\n\nbut the checkout there cannot be used — usually its `.git` file names a Git"
        + "\ndirectory that no longer exists. Your working files are untouched; only the"
        + "\nlink to the repository is broken."
        + (repairs.length > 0
            ? "\n\n`git worktree repair` relinks it. ccc can run that for you."
            : "\n\nNo source repository offers a repair for it — the registration itself is"
                + `\ngone. Recreate the workspace with \`ccc ${workspaceMark("<branch>")}\` from the source`
                + "\nrepository, then copy back anything that was never committed."),
        repairs,
    );
}

function observeWorktreeWorkspaceBranches(
    workspacePath: string,
    git: typeof hostGit = hostGit,
    options: { allowTrackedGitlinks?: boolean } = {},
): Array<{ name: string; path: string; branch: string }> | null {
    if (!pathExistsStrict(workspacePath)) return null;
    const rootGit = join(workspacePath, ".git");
    const rootKind = pathExistsStrict(rootGit) ? gitLinkKind(rootGit) : null;
    let repositories: Array<{ name: string; path: string }>;
    if (rootKind === "worktree") {
        repositories = branchRepositories(workspacePath, "root", options);
    } else {
        const kinds = scanDirectory(workspacePath, { strict: true })
            .filter((entry) => entry.isGitRepo)
            .flatMap((entry) => {
                try {
                    return [{ entry, kind: gitLinkKind(join(entry.path, ".git")) }];
                } catch (error) {
                    const recorded = unreachableRecordedGitPath(error);
                    if (recorded === null) throw error;
                    // This pass also classifies ordinary repositories, so it has not
                    // established the managed root-worktree layout's repair/delete authority.
                    warnUnreachableNestedRepository(entry.path, recorded, false);
                    return [];
                }
            });
        const worktrees = kinds.filter(({ kind }) => kind === "worktree");
        if (rootKind !== null) {
            if (siblingSourceRegistersWorkspace(workspacePath)) {
                throw worktrees.length > 0 ? repositoryAroundWorkspace(workspacePath)
                    : new Error("Workspace contains a mixture of a root repository and child worktrees.");
            }
            return null;
        }
        if (worktrees.length === 0) {
            if (siblingSourceRegistersWorkspace(workspacePath)) {
                throw damagedWorkspaceMetadataError(
                    workspacePath,
                    siblingRegisteredWorkspacePaths(workspacePath),
                );
            }
            return null;
        }
        if (worktrees.length !== kinds.length) {
            // Without a source beside it this is a folder in which somebody keeps repositories together with worktrees of them.
            if (!siblingSourceRegistersWorkspace(workspacePath)) return null;
            // One that the source does not have was put there by somebody who works with it.
            const own = [...iterateWorkspaceSourceBasenames(basename(workspacePath))].map(name => join(dirname(workspacePath), name));
            if (kinds.some(({ entry, kind }) => kind !== "directory" && kind !== "worktree" || kind === "directory" && own.some(source => pathExistsStrict(join(source, entry.name)))))
                throw new Error("Workspace contains a mixture of worktrees and regular repositories.");
        }
        repositories = worktrees.map(({ entry: { name, path } }) => ({ name, path }));
    }
    const registeredPaths = siblingRegisteredWorkspacePaths(workspacePath);
    // Named, not counted: the operator has to know WHICH checkout to repair, and a workspace
    // with a dozen nested repositories gives no clue otherwise.
    // One whose folder was deleted or emptied has nothing left to link. Opening the workspace
    // from its source adds it again.
    const unusableRegisteredPaths = registeredPaths.filter((registeredPath) => (
        !isMissingOrEmpty(registeredPath)
        && !repositories.some(({ path }) => sameObservedPath(path, registeredPath))
    ));
    if (unusableRegisteredPaths.length > 0) {
        throw damagedWorkspaceMetadataError(workspacePath, unusableRegisteredPaths);
    }
    if (repositories.length === 0) return null;

    const observedRepositories: Array<{ name: string; path: string; branch: string }> = [];
    for (const repository of repositories) {
        const identity = captureNestedRepositoryIdentity(repository.path);
        const result = git(
            "git",
            currentRefArguments,
            {
                cwd: identity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: pinnedNestedRepositoryEnvironment(identity),
            },
        );
        assertNestedRepositoryIdentity(repository.path, identity);
        const branch = currentBranch(result);
        if (!branch) {
            throw new Error(`Unable to determine worktree branch in '${repository.name}'.`);
        }
        observedRepositories.push({ ...repository, branch });
    }
    return observedRepositories;
}

export function isWorktreeWorkspace(
    workspacePath: string,
    git: typeof hostGit = hostGit,
): boolean {
    return withSanitizedGitRepositoryEnvironment(
        () => observeWorktreeWorkspaceBranches(workspacePath, git, { allowTrackedGitlinks: true }),
    ) !== null;
}

export function detectWorktreeWorkspaceBranch(
    workspacePath: string,
    git: typeof hostGit = hostGit,
): string | null {
    const observedRepositories = observeWorktreeWorkspaceBranches(workspacePath, git);
    if (!observedRepositories) return null;
    const branches = new Set(observedRepositories.map(({ branch }) => branch));
    if (branches.size !== 1) {
        const listed = observedRepositories.map(({ name, path, branch }) => (
            `\n  ${terminalSafe(name)}: ${terminalSafe(path)} -> ${terminalSafe(branch)}`
        )).join("");
        throw new Error(
            "Workspace repositories do not share one checked-out branch."
            + `\n\nObserved repositories and branches:${listed}`
            + "\n\nInspect each reported repository with `git status --short --branch` before reconciling branches.",
        );
    }
    return [...branches][0];
}
