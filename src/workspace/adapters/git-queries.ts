import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type GitOptions, hostGit } from "../../git/adapters/host-git.js";
import { parseWorktrees, type WorktreeRecord } from "../../git/domain/porcelain.js";
import { sameObservedPath } from "./file-identity.js";
import { gitFailureReason, pasteableArgument, terminalSafe } from "./terminal-text.js";

/** Every working tree that Git lists for a repository, the main one first, without those on another computer. Undefined if Git cannot say. */
export function listWorktrees(options: GitOptions, ...directory: string[]): WorktreeRecord[] | undefined {
    const list = (...separator: string[]) => hostGit("git", [...directory, "worktree", "list", "--porcelain", ...separator], {
        ...options, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    });
    const here = (text: string) => parseWorktrees(text).filter(({ away }) => !away), listed = list("-z");
    if (!listed.error && listed.status === 0) return here(listed.stdout);
    // Git before 2.36 has only lines.
    const lines = listed.status === 129 ? list() : listed;
    return lines.error || lines.status !== 0 ? undefined : here(lines.stdout.replace(/\r?\n/g, "\0"));
}

export const currentRefArguments = ["symbolic-ref", "--quiet", "HEAD"];

/** What `currentRefArguments` answered: the full name of the branch, which no tag shares, or `HEAD` without a branch. Empty if Git cannot say. */
export function currentRef(result: { error?: Error; status: number | null; stdout?: string | null }): string {
    const ref = (result.stdout ?? "").trim();
    if (result.error) return "";
    if (result.status === 1 && !ref) return "HEAD";
    return result.status === 0 ? ref : "";
}

export function currentBranch(result: Parameters<typeof currentRef>[0]): string {
    return currentRef(result).replace(/^refs\/heads\//, "");
}

/** What stands in the HEAD file of a worktree. With the reftable format the file says nothing, so Git is asked. */
export function managedHeadIs(managementDirectory: string, expectedRef: string, expectedOid: string): boolean {
    const head = readFileSync(join(managementDirectory, "HEAD"), "utf-8").trim();
    if (head !== "ref: refs/heads/.invalid") return head === (expectedRef === "HEAD" ? expectedOid : `ref: ${expectedRef}`);
    return currentRef(hostGit("git", ["--git-dir", managementDirectory, ...currentRefArguments], {
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    })) === expectedRef;
}

export function registryContainsWorktree(repositoryPath: string, expectedPath: string): boolean {
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect Git worktree registry '${repositoryPath}'.`);
    }
    return listed.some(({ path }) => sameObservedPath(path, expectedPath));
}

/** A bare repository has no working tree of its own, so no other one of its worktrees is the first. */
export function belongsToBareRepository(worktreePath: string): boolean {
    return listWorktrees({ cwd: worktreePath })?.[0]?.bare === true;
}

export function hasGitMetadata(repositoryPath: string): boolean {
    const gitPath = join(resolve(repositoryPath), ".git");
    try {
        lstatSync(gitPath);
        return true;
    } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
        throw new Error(`Unable to inspect Git metadata '${gitPath}'.`, { cause: error });
    }
}

/**
 * Check if a branch exists locally or on a remote in a git repo.
 * Uses refs/heads/ and refs/remotes/<remote>/ to match only branches (not tags/commits).
 * Returns "local" | "remote" | "none"
 */
export function branchExistsInRepo(
    repoPath: string,
    branch: string,
    git: typeof hostGit = hostGit,
): "local" | "remote" | "none" {
    if (exactRefExists(repoPath, branch, `refs/heads/${branch}`, "local", git)) return "local";
    return remoteWithBranch(repoPath, branch, git) === null ? "none" : "remote";
}

function exactRefExists(repoPath: string, branch: string, ref: string, description: string, git: typeof hostGit): boolean {
    // show-ref --verify uses a full ref and reports an absent ref as status 1
    // on every supported Git version, including Git for Windows.
    const result = git(
        "git",
        ["show-ref", "--quiet", "--verify", "--", ref],
        { cwd: repoPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (!result.error && result.status === 0) return true;
    if (!result.error && result.status === 1) return false;
    throw new Error(`Unable to inspect ${description} branch '${branch}' (${queryFailure(result)}).`);
}

const queryFailure = ({ error, status }: { error?: Error; status: number | null }) => error
    ? `spawn-${(error as NodeJS.ErrnoException).code || "error"}` : `exit-${String(status)}`;

/**
 * The remote whose branch a new local one of this name follows: origin, or else the only one that has it.
 * Of several others Git takes the one in `checkout.defaultRemote`, and so does this. Null if none has it.
 */
export function remoteWithBranch(repoPath: string, branch: string, git: typeof hostGit = hostGit): string | null {
    const has = (remote: string) => exactRefExists(repoPath, branch, `refs/remotes/${remote}/${branch}`, "remote", git);
    if (has("origin")) return "origin";
    const ask = (...args: string[]) => git("git", args, { cwd: repoPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const listed = ask("remote");
    if (listed.error || listed.status !== 0) throw new Error(`Unable to list the remotes of ${terminalSafe(repoPath)} (${queryFailure(listed)}).`);
    const found = listed.stdout.split(/\r?\n/).filter(remote => remote && remote !== "origin" && has(remote));
    if (found.length < 2) return found[0] ?? null;
    const preferred = (ask("config", "--get", "checkout.defaultRemote").stdout ?? "").trim();
    if (found.includes(preferred)) return preferred;
    throw new Error(`Several remotes of ${terminalSafe(repoPath)} have a branch '${branch}'. Choose the one to follow with one of these, then run this command again:\n`
        + found.map(remote => `  git -C ${pasteableArgument(repoPath)} branch --track ${pasteableArgument(branch)} ${pasteableArgument(`refs/remotes/${remote}/${branch}`)}`).join("\n"));
}

export function registeredWorktreePath(
    repositoryPath: string,
    worktreePath: string,
): boolean {
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect worktree registry for rollback: ${repositoryPath}`);
    }
    return listed.some(({ path }) => sameObservedPath(path, worktreePath));
}

export function worktreeRegistryEntryMatches(
    repositoryPath: string,
    worktreePath: string,
    expectedRef: string,
    expectedOid: string,
    allowMissingRefOid = false,
): boolean {
    return listWorktrees({ cwd: repositoryPath })?.filter(({ path, head, branch }) => (
        (branch ?? "HEAD") === expectedRef
        && (head === expectedOid || (allowMissingRefOid && head === "0".repeat(expectedOid.length)))
        && sameObservedPath(path, worktreePath)
    )).length === 1;
}

/** Finishes a working tree that Git has registered but not filled. */
export function checkOutBranch(worktreePath: string): void {
    const run = (...args: string[]) => hostGit("git", args, { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const head = run(...currentRefArguments), branch = currentBranch(head);
    const done = branch ? run("checkout", "--force", branch) : head;
    if (done.error || done.status !== 0) {
        throw new Error(`Git could not finish the files of ${terminalSafe(worktreePath)}: ${gitFailureReason(done.stderr ?? "") ?? done.error?.message ?? "it gave no reason"}`);
    }
}

export function committedContent(worktreePath: string, name: string): Buffer | null {
    const found = hostGit("git", ["cat-file", "blob", `HEAD:${name}`], { cwd: worktreePath, stdio: ["ignore", "pipe", "pipe"] });
    return found.status === 0 ? found.stdout : null;
}
