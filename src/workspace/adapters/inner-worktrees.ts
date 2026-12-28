import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { readLink } from "../../git/adapters/files.js";
import { hostGit } from "../../git/adapters/host-git.js";
import { observedRealpath, relativePathEscapesRoot } from "./file-identity.js";
import { listWorktrees } from "./git-queries.js";
import { commitWithoutRef } from "./lost-commits.js";
import { sanitizedGitRepositoryEnvironment } from "./repository-identity.js";
import { workspaceRepositoryNames } from "./repository-scan.js";
import { gitDataBelow } from "./other-repositories.js";
import { holdsSubmodules } from "./stale-registration.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

// Working trees that somebody put into a workspace. They go with its folder, but CCC did not make them for it.

/** `beside`: the working tree of the same repository that belongs to the workspace, or the repository itself. */
export interface InnerWorktree { path: string; common: string; beside: string }

const ask = (cwd: string, ...args: string[]) => hostGit("git", args, {
    cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], env: sanitizedGitRepositoryEnvironment(), maxBuffer: Number.POSITIVE_INFINITY,
});

export function innerWorktrees(sourcePath: string, workspacePath: string): InnerWorktree[] {
    const root = observedRealpath(workspacePath), own = new Map<string, string>(), repositories = new Map<string, string>();
    for (const name of ["", ...workspaceRepositoryNames(sourcePath)]) {
        const path = join(workspacePath, name);
        if (!existsSync(path)) continue;
        own.set(observedRealpath(path), path);
        const link = readLink(path);
        if (link.kind === "worktree" && !repositories.has(link.common)) repositories.set(link.common, path);
    }
    // Those of repositories elsewhere. One whose repository goes with the workspace is looked at with it.
    for (const path of gitDataBelow(workspacePath).links) {
        const link = readLink(path);
        if (link.kind === "worktree" && !repositories.has(link.common) && relativePathEscapesRoot(relative(root, observedRealpath(link.common)))) {
            repositories.set(link.common, link.common);
        }
    }
    return [...repositories].flatMap(([common, beside]) => (listWorktrees({}, "--git-dir", common) ?? []).flatMap(({ path }) => {
        if (!existsSync(join(path, ".git"))) return [];
        const place = observedRealpath(path);
        return own.has(place) || relativePathEscapesRoot(relative(root, place)) ? [] : [{ path: place, common, beside }];
    }));
}

/** What would be lost with it, also with `-f`, and how to save it. Undefined if nothing would. */
export function innerWorktreeRefusal({ path, beside }: InnerWorktree): string | undefined {
    const git = `git -C ${pasteableArgument(beside)}`, shown = terminalSafe(path), link = readLink(path);
    const start = `${shown} is another working tree in this workspace, and `;
    if (link.kind !== "worktree") return start + "its link to the repository is broken. Move it out of the workspace, then run this command again.";
    if (existsSync(join(link.directory, "locked"))) return start + `it is locked. Unlock it first: ${git} worktree unlock ${pasteableArgument(path)}`;
    const found = commitWithoutRef(path);
    if (found.kind === "lost") return start + `its last commit ${found.commit} is on no branch. Keep it with: ${git} ${found.command}`;
    const status = ask(path, "status", "--porcelain=v1", "--untracked-files=normal");
    if (!status.error && status.status === 0 && !status.stdout.trim() && !holdsSubmodules(link.directory)) return undefined;
    return start + (status.error || status.status !== 0 ? "Git cannot tell what is in it." : status.stdout.trim() ? "it has changes that are not committed." : "it has submodules.")
        + ` Commit them there, or delete it first: ${git} worktree remove --force ${pasteableArgument(path)}`;
}

/** Git forgets them when their folders are gone. */
export function forgetInnerWorktrees(trees: readonly InnerWorktree[]): void {
    for (const { path, common } of trees) if (!existsSync(path)) ask(common, `--git-dir=${common}`, "worktree", "remove", path);
}
