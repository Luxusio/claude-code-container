import { existsSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readLink } from "../../git/adapters/files.js";
import { observedRealpath, relativePathEscapesRoot } from "./file-identity.js";
import { gitFileRecordedDirectory, isLinkedWorktreeCheckout, managementGitdirBackpointer } from "./git-links.js";
import { listWorktrees } from "./git-queries.js";
import { askIn, commitWithoutRef } from "./lost-commits.js";
import { workspaceRepositoryNames } from "./repository-scan.js";
import { gitDataBelow } from "./other-repositories.js";
import { holdsSubmodules } from "./stale-registration.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

// Working trees that somebody put into a workspace. They go with its folder, but CCC did not make them for it.

/**
 * `beside`: the working tree of the same repository that belongs to the workspace, or the repository itself.
 * `registered`: the path that its registration names, which is another one if a container made it. `directory`: that registration.
 * Without `directory` nothing here knows it any more.
 */
export interface InnerWorktree { path: string; common?: string; beside: string; registered?: string; directory?: string }

/** A working tree whose link leads nowhere from here, for example because it was made in a container. Undefined for a copy of one. */
function unlinked(path: string, below: string, repositories: ReadonlyMap<string, string>): InnerWorktree | undefined {
    const name = basename(gitFileRecordedDirectory(join(path, ".git"))!), end = `/${below.replaceAll("\\", "/")}/.git`;
    let copied = false;
    for (const [common, beside] of repositories) {
        const directory = join(common, "worktrees", name);
        let marker: string;
        try { marker = managementGitdirBackpointer(join(directory, "gitdir"), path); } catch { continue; }
        const normalized = marker.replaceAll("\\", "/");
        if (process.platform === "win32" ? normalized.toLowerCase().endsWith(end.toLowerCase()) : normalized.endsWith(end)) return { path, common, beside, registered: dirname(marker), directory };
        copied ||= existsSync(marker);
    }
    return copied ? undefined : { path, beside: path };
}

export function innerWorktrees(sourcePath: string, workspacePath: string): InnerWorktree[] {
    const root = observedRealpath(workspacePath), own = new Map<string, string>(), repositories = new Map<string, string>();
    const isInside = (path: string) => !relativePathEscapesRoot(relative(root, observedRealpath(path)));
    for (const name of ["", ...workspaceRepositoryNames(sourcePath)]) {
        const path = join(workspacePath, name);
        if (!existsSync(path)) continue;
        own.set(observedRealpath(path), path);
        const link = readLink(path);
        if (link.kind === "worktree" && !repositories.has(link.common)) repositories.set(link.common, path);
    }
    const { stores, links } = gitDataBelow(workspacePath);
    // Those of repositories elsewhere. One whose repository goes with the workspace is looked at with it.
    for (const path of links) {
        const link = readLink(path);
        if (link.kind === "worktree" && !repositories.has(link.common) && !isInside(link.common)) repositories.set(link.common, link.common);
    }
    const all = new Map([...repositories, ...stores.map(store => [store, store] as const)]);
    const broken = links.flatMap((path): InnerWorktree[] => {
        if (own.has(observedRealpath(path)) || readLink(path).kind !== "broken" || !isLinkedWorktreeCheckout(path)) return [];
        const tree = unlinked(path, relative(workspacePath, path), all);
        return tree && !(tree.common && isInside(tree.common)) ? [tree] : [];
    });
    return [...broken, ...[...repositories].flatMap(([common, beside]) => (listWorktrees({}, "--git-dir", common) ?? []).flatMap(({ path }): InnerWorktree[] => {
        if (!existsSync(join(path, ".git"))) return [];
        const place = observedRealpath(path), link = readLink(path);
        if (own.has(place) || !isInside(place) || broken.some(tree => observedRealpath(tree.path) === place)) return [];
        return [{ path: place, common, beside, ...(link.kind === "worktree" ? { registered: place, directory: link.directory } : {}) }];
    }))];
}

/** What would be lost with it, also with `-f`, and how to save it. Undefined if nothing would. */
export function innerWorktreeRefusal({ path, beside, registered, directory }: InnerWorktree): string | undefined {
    const git = `git -C ${pasteableArgument(beside)}`, shown = terminalSafe(path), start = `${shown} is another working tree in this workspace, and `;
    if (!directory || !registered) return start + "its link to the repository is broken, so ccc does not know what would be lost."
        + " Move it out of the workspace to keep it, or delete it yourself. Then run this command again.";
    if (existsSync(join(directory, "locked"))) return start + `it is locked. Unlock it first: ${git} worktree unlock ${pasteableArgument(registered)}`;
    const found = commitWithoutRef(path, directory);
    if (found.kind === "lost") return start + `its last commit ${found.commit} is on no branch. Keep it with: ${git} ${found.command}`;
    const status = askIn({ path, directory }, "status", "--porcelain=v1", "--untracked-files=normal");
    if (!status.error && status.status === 0 && !status.stdout.trim() && !holdsSubmodules(directory)) return undefined;
    return start + (status.error || status.status !== 0 ? "Git cannot tell what is in it." : status.stdout.trim() ? "it has changes that are not committed." : "it has submodules.")
        + (registered === path ? ` Commit them there, or delete it first: ${git} worktree remove --force ${pasteableArgument(path)}`
            : " It was made in a container. Commit them there, or delete it yourself. Then run this command again.");
}

/** Git forgets them when their folders are gone. */
export function forgetInnerWorktrees(trees: readonly InnerWorktree[]): void {
    for (const { path, common, registered } of trees) if (common && registered && !existsSync(path)) askIn({ path: common }, `--git-dir=${common}`, "worktree", "remove", registered);
}
