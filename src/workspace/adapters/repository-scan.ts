import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import type { WorkspaceEntry } from "../domain/source-entry.js";
import { isElsewhere } from "../../real-path.js";
import { observedRealpath, pathExistsStrict, relativePathEscapesRoot } from "./file-identity.js";
import {
    gitFileRecordedDirectory, gitLinkKind, isBrokenWorktreeLink, isLinkedWorktreeCheckout, primarySourceRepositoryForWorktree, UNREACHABLE_PATH_CODES,
    unreachableRecordedGitPath,
} from "./git-links.js";
import { hasGitMetadata } from "./git-queries.js";
import {
    pathContent, warnBrokenWorktreeLink, warnUnmanagedNestedRepository, warnUnreachableNestedRepository,
} from "./repository-notices.js";
import { trackedGitlinkPaths, trackedSubmoduleGitDirectoryIsOwned } from "./submodules.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

const unreadableFolders = new Set<string>();

function noticeUnreadableFolder(path: string): void {
    if (unreadableFolders.has(path)) return;
    unreadableFolders.add(path);
    process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} belongs to another user and cannot be read, so it is treated as an ordinary folder.\n`);
}

/**
 * Scan a directory at 1-depth level.
 * Returns entries with isGitRepo flag based on .git existence.
 * Skips hidden files/directories (starting with .)
 * Uses lstatSync to avoid following symlinks (prevents symlink loops).
 */
export function scanDirectory(
    dirPath: string,
    options: { strict?: boolean } = {},
): WorkspaceEntry[] {
    if (!options.strict && !existsSync(dirPath)) return [];
    if (options.strict) {
        try {
            if (!lstatSync(dirPath).isDirectory()) return [];
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw new Error(`Unable to inspect workspace directory '${dirPath}'.`, { cause: error });
        }
    }

    const entries: WorkspaceEntry[] = [];

    for (const name of readdirSync(dirPath)) {
        // Skip .git only — other dotfiles (.claude, .env, etc.) should be symlinked
        if (process.platform === "win32" ? name.toLowerCase() === ".git" : name === ".git") {
            continue;
        }

        const fullPath = join(dirPath, name);
        let lstat;
        try {
            lstat = lstatSync(fullPath);
        } catch (error) {
            if (options.strict) {
                throw new Error(`Unable to inspect workspace entry '${fullPath}'.`, { cause: error });
            }
            continue;
        }

        // Symlinks are included as non-repo entries (will be copied into workspace)
        if (lstat.isSymbolicLink()) {
            entries.push({ name, path: fullPath, isGitRepo: false });
            continue;
        }

        if (!lstat.isDirectory()) {
            entries.push({ name, path: fullPath, isGitRepo: false });
            continue;
        }

        // Check for .git (directory or file — file means gitlink/worktree/submodule)
        const gitPath = join(fullPath, ".git");
        let isGitRepo: boolean;
        if (options.strict) {
            try {
                lstatSync(gitPath);
                isGitRepo = true;
            } catch (error) {
                const { code } = error as NodeJS.ErrnoException;
                if (code === "EACCES" || code === "EPERM") noticeUnreadableFolder(fullPath);
                else if (code !== "ENOENT") {
                    throw new Error(`Unable to inspect Git metadata '${gitPath}'.`, { cause: error });
                }
                isGitRepo = false;
            }
        } else {
            isGitRepo = existsSync(gitPath);
        }
        entries.push({ name, path: fullPath, isGitRepo });
    }

    return entries;
}

/** The folder with the data of the repository, if this is another working tree of one. Only what the file says. */
function repositoryOfWorktree(path: string): string | undefined {
    if (!isLinkedWorktreeCheckout(path)) return undefined;
    const directory = dirname(dirname(gitFileRecordedDirectory(join(path, ".git")) ?? path));
    return !isElsewhere(directory, path) && existsSync(directory) ? observedRealpath(directory) : undefined;
}

const repositoryDataOf = (path: string) => repositoryOfWorktree(path) ?? observedRealpath(join(path, ".git"));

const leftOut = new Set<string>();
function noticeLeftOut(path: string): void {
    if (leftOut.has(path)) return;
    leftOut.add(path);
    process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} is another working tree of a repository, so ccc leaves it alone.\n`);
}

/** When Git made this working tree. It never writes this file again. The main one is older than all others. */
const madeAt = (path: string) => {
    const recorded = gitFileRecordedDirectory(join(path, ".git"));
    return recorded === null ? 0 : statSync(join(recorded, "commondir"), { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
};

/** Of several working trees of one repository side by side, all but the one that stands for it: the main one, that with its name, or the oldest. */
function otherWorktrees(entries: readonly WorkspaceEntry[]): Set<string> {
    const together = new Map<string, WorkspaceEntry[]>();
    for (const entry of entries) {
        if (!entry.isGitRepo) continue;
        const git = join(entry.path, ".git"), repository = lstatSync(git).isDirectory() ? observedRealpath(git) : repositoryOfWorktree(entry.path);
        if (repository !== undefined) together.set(repository, [...together.get(repository) ?? [], entry]);
    }
    return new Set([...together].flatMap(([repository, trees]) => {
        if (trees.length < 2) return [];
        const name = basename(repository) === ".git" ? basename(dirname(repository)) : basename(repository, ".git");
        const [first] = [...trees].sort((a, b) => Number(b.name === name) - Number(a.name === name) || madeAt(a.path) - madeAt(b.path) || a.name.localeCompare(b.name));
        return trees.filter(tree => tree !== first).map(({ path }) => path);
    }));
}

/** The repositories and other entries of a folder, without further working trees of the same repositories. */
export function scanSourceDirectory(dirPath: string, options: { strict?: boolean } = { strict: true }): WorkspaceEntry[] {
    const entries = scanDirectory(dirPath, options), others = otherWorktrees(entries);
    for (const path of others) noticeLeftOut(path);
    return entries.filter(({ path }) => !others.has(path));
}

function nestedRepositoryCandidateIsSafe(
    parentRepository: string,
    candidateName: string,
    candidatePath: string,
    strict: boolean,
    allowRegisteredWorktrees: boolean,
    // Another working tree that Git does not track here is no part of the source, and no reason to refuse.
    leaveOut: "every" | "own" | "none",
    unreachable?: string[],
): boolean {
    try {
        const candidate = lstatSync(candidatePath);
        if (!candidate.isDirectory() || candidate.isSymbolicLink()) return false;
        const relativeCandidate = relative(
            observedRealpath(parentRepository),
            observedRealpath(candidatePath),
        );
        if (relativePathEscapesRoot(relativeCandidate)) {
            throw new Error(
                `Nested Git repository escapes its parent repository: ${candidatePath}`,
            );
        }
        const gitMetadata = lstatSync(join(candidatePath, ".git"));
        if (gitMetadata.isSymbolicLink()) {
            throw new Error(
                `Nested Git repository metadata is a symbolic link: ${candidatePath}`,
            );
        }
        if (gitMetadata.isDirectory()) return true;
        if (!gitMetadata.isFile()) return false;
        const kind = gitLinkKind(join(candidatePath, ".git"));
        if (kind === "worktree" && (leaveOut === "every"
            || leaveOut === "own" && repositoryOfWorktree(candidatePath) === repositoryDataOf(parentRepository))) {
            noticeLeftOut(candidatePath);
            return false;
        }
        if (kind === "worktree" && allowRegisteredWorktrees) return true;
        if (kind === "gitlink"
            && trackedSubmoduleGitDirectoryIsOwned(
                parentRepository,
                candidateName,
                candidatePath,
            )) return true;
        throw new Error(
            `Nested Git repository metadata is not owned by its parent or a registered worktree: ${candidatePath}`,
        );
    } catch (error) {
        // The deliberate refusals are answered first. None of them can carry an errno today,
        // so the order is not load-bearing — but nothing tested that, and having the judgement
        // win by construction rather than by accident costs nothing.
        if (strict && (error as Error).message?.startsWith?.("Nested Git repository ")) {
            throw error;
        }
        // A candidate that vanished between the readdir and the lstat, unwrapped and raw. This
        // is the pre-existing behaviour, restored: narrowing the skip to the recorded-path case
        // removed it by accident, which would abort a whole scan because an install happened to
        // delete a directory while it ran. Silent, and not added to `unreachable`, because the
        // path is gone — there is nothing to tell the operator and nothing to protect from a
        // later delete. Only the top-level error, never a cause: an errno reached through a
        // wrapper came from inside an ownership judgement, and that is the case this must not
        // swallow.
        // A worktree whose two-way link is broken: the administrative directory is there, but
        // it and the checkout no longer agree about each other. That is not an ownership
        // problem and must not be reported as one, and it is not fatal to the workspace —
        // `git worktree repair` relinks it, and every sibling repository is still usable. One
        // checkout with a stale registration used to abort every `ccc @<branch>` for the whole
        // workspace, with a message whose innermost cause named the real fault and whose
        // outermost said only "Unable to inspect".
        if (isBrokenWorktreeLink(error)) {
            warnBrokenWorktreeLink(candidatePath);
            unreachable?.push(candidatePath);
            return false;
        }
        const rawCode = (error as NodeJS.ErrnoException)?.code;
        if (typeof rawCode === "string" && UNREACHABLE_PATH_CODES.includes(rawCode)) return false;
        const recorded = unreachableRecordedGitPath(error);
        if (recorded !== null) {
            // Skipped, not silent. `ccc` now manages less than the workspace
            // contains, and the run that used to fail loudly would otherwise
            // succeed while saying nothing about what it dropped.
            // Unified by construction, not by measurement: this is the unified scan, and it
            // only ever recurses into confirmed git repositories, so `parentRepository` is
            // one. Asking `hasGitMetadata` here would have been a discrimination that never
            // discriminates — instrumented across the suite, this site answered true 17 times
            // out of 17 — and worse, it rethrows any non-ENOENT errno, which would turn this
            // catch block's whole purpose (skip gracefully, tell the operator) into the abort
            // it exists to prevent. The one live discriminator is the filter at the bottom of
            // workspaceWorktreeGitFiles, which is reached for both layouts.
            warnUnreachableNestedRepository(candidatePath, recorded, true);
            unreachable?.push(candidatePath);
            return false;
        }
        if (!strict) return false;
        throw new Error(
            `Unable to inspect nested Git repository '${candidatePath}'.`,
            { cause: error },
        );
    }
}

/**
 * Find managed repositories nested below a unified Git root. Tracked Gitlinks
 * are read directly from the index; .gitmodules only supplies optional
 * absorbed-storage names. Direct child repositories are detected by the
 * bounded directory scan. CCC deliberately does not recursively enumerate
 * untracked paths: large dependency and build trees must not delay startup.
 * Ignored paths are outside CCC worktree management.
 */
export function scanUnifiedNestedRepositories(
    repositoryPath: string,
    options: {
        strict?: boolean;
        allowRegisteredWorktrees?: boolean;
        // Candidates dropped because their Git metadata could not be inspected. A caller that
        // is about to DELETE what the scan returns needs these: they are repositories, they
        // are simply not ones ccc can manage, and without this they look like ordinary files.
        unreachable?: string[];
        // The workspace exists already and is being opened, rather than being created. Only
        // then may a tracked submodule with no `.git` be skipped instead of aborting — see the
        // branch that reads this.
        openingExistingWorkspace?: boolean;
        // Also further working trees of the same repositories, which ccc leaves alone otherwise.
        everyWorktree?: boolean;
        // A new workspace would lack the files of a submodule that the source lacks. One that exists already
        // can be opened and deleted without them.
        refuseUninitialized?: boolean;
    } = {},
): WorkspaceEntry[] {
    const root = resolve(repositoryPath);
    const repositories = new Map<string, WorkspaceEntry>();

    const collect = (
        currentRepository: string,
        relativePrefix: string,
    ): void => {
        const candidates = new Map<string, WorkspaceEntry>();
        const trackedPaths = trackedGitlinkPaths(
            currentRepository,
            options.strict === true,
        );
        const fold = process.platform === "win32" ? (s: string) => s.toLowerCase() : (s: string) => s;
        const trackedPathSet = new Set(trackedPaths.map(fold));
        const entries = scanDirectory(currentRepository, options);
        const others = options.everyWorktree ? new Set<string>() : otherWorktrees(entries.filter(({ name }) => !trackedPathSet.has(fold(name))));
        for (const entry of entries) {
            if (!entry.isGitRepo) continue;
            if (others.has(entry.path)) {
                noticeLeftOut(entry.path);
                continue;
            }
            if (!trackedPathSet.has(fold(entry.name))) {
                const ignored = hostGit(
                    "git",
                    [
                        "check-ignore",
                        "--quiet",
                        "--no-index",
                        "--",
                        entry.name,
                    ],
                    {
                        cwd: currentRepository,
                        encoding: "utf-8",
                        stdio: ["pipe", "pipe", "pipe"],
                    },
                );
                if (ignored.error || ![0, 1].includes(ignored.status ?? -1)) {
                    if (options.strict) {
                        const detail = (ignored.stderr ?? "").trim()
                            || ignored.error?.message
                            || `git exited with status ${String(ignored.status)}`;
                        throw new Error(
                            `Unable to inspect ignored repository path '${entry.path}': ${detail}`,
                        );
                    }
                    continue;
                }
                if (ignored.status === 0) continue;
            }
            candidates.set(fold(entry.name), entry);
        }

        for (const name of trackedPaths) {
            if (candidates.has(fold(name))) continue;
            const candidatePath = join(currentRepository, ...name.split("/"));
            if (!pathExistsStrict(join(candidatePath, ".git"))) {
                if (options.refuseUninitialized) {
                    throw new Error(
                        `Tracked submodule repository is not initialized: ${candidatePath}`
                        + `\nTo get its files: git -C ${pasteableArgument(currentRepository)} submodule update --init -- ${pasteableArgument(name)}`,
                    );
                }
                if (options.openingExistingWorkspace) {
                    // Refusing to CREATE a half checkout is right. Refusing to OPEN a workspace
                    // that already exists is not: it removes the only tool that could repair it.
                    // An operator hit this three times in one session and each recovery was a
                    // manual move dictated over chat, because `ccc` would not start at all. The
                    // state is also ordinary — clone without --recursive, or interrupt a
                    // submodule update — and being an accurate diagnosis does not make it a good
                    // place to abort.
                    // Decide first, then say what was decided. The NOTE used to promise "ccc
                    // will not delete it" unconditionally while registration was already
                    // conditional, so for an absent path — or a dangling symlink, which reads
                    // as absent — it promised protection the next line declined to provide.
                    const content = pathContent(candidatePath);
                    warnUnmanagedNestedRepository(candidatePath, content !== "absent");
                    // Unmanaged must not mean deletable — but an absent path has nothing to
                    // protect, and registering it made `ccc rm` refuse with a remedy that is a
                    // no-op: "delete it yourself" when it is already gone, and the index entry
                    // brings the refusal straight back. An EMPTY directory is different: it is
                    // there, `rmdir` clears it, and removal then succeeds — so it is registered,
                    // and the message below tells the operator which of the two they have.
                    if (content !== "absent") options.unreachable?.push(candidatePath);
                }
                continue;
            }
            candidates.set(fold(name), {
                name,
                path: candidatePath,
                isGitRepo: true,
            });
        }

        for (const candidate of [...candidates.values()]
            .sort((left, right) => left.name.localeCompare(right.name))) {
            if (!nestedRepositoryCandidateIsSafe(
                currentRepository,
                candidate.name,
                candidate.path,
                options.strict === true,
                options.allowRegisteredWorktrees === true,
                trackedPathSet.has(fold(candidate.name)) || options.everyWorktree ? "none"
                    : options.allowRegisteredWorktrees ? "own" : "every",
                options.unreachable,
            )) continue;
            const name = relativePrefix
                ? `${relativePrefix}/${candidate.name}`
                : candidate.name;
            const key = process.platform === "win32" ? name.toLowerCase() : name;
            if (repositories.has(key)) continue;
            const nested = { ...candidate, name };
            repositories.set(key, nested);
            collect(candidate.path, name);
        }
    };

    collect(root, "");
    return [...repositories.values()].sort((left, right) => (
        left.name.split("/").length - right.name.split("/").length
        || left.name.localeCompare(right.name)
    ));
}

/**
 * Check if a directory needs submodule setup:
 * - Directory is NOT itself a git repo
 * - Directory contains child git repos
 *
 * Returns the list of child git repo names, or null if setup is not needed.
 */
export function needsSubmoduleSetup(dirPath: string): string[] | null {
    const resolved = resolve(dirPath);

    // Already a git repo → no setup needed
    if (hasGitMetadata(resolved)) {
        return null;
    }

    const entries = scanSourceDirectory(resolved);
    const gitRepos = entries.filter((e) => e.isGitRepo);

    if (gitRepos.length === 0) {
        return null;
    }

    return gitRepos.map((e) => e.name);
}

/** The repositories that a workspace of this source has working trees of, as names below it. */
export function workspaceRepositoryNames(sourcePath: string): string[] {
    const source = resolve(sourcePath);
    const entries = hasGitMetadata(source)
        ? scanUnifiedNestedRepositories(source, {
            strict: true, allowRegisteredWorktrees: Boolean(primarySourceRepositoryForWorktree(source)),
        })
        : scanSourceDirectory(source);
    return entries.filter(({ isGitRepo }) => isGitRepo).map(({ name }) => name);
}
