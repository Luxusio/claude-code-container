import {
    chmodSync, closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync,
    unlinkSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import type { WorkspaceEntry } from "../domain/source-entry.js";
import { assertDirectoryIdentity, captureDirectoryIdentity, type DirectoryIdentity, pathExistsStrict, relativePathEscapesRoot } from "./file-identity.js";
import { gitFileRecordedDirectory } from "./git-links.js";
import { sanitizedGitRepositoryEnvironment } from "./repository-identity.js";
import { terminalSafe } from "./terminal-text.js";

/** The link itself, not what it leads to. A relative one leads to the same place in the copy. */
function copyLink(src: string, dest: string): void {
    const target = readlinkSync(src);
    if (process.platform !== "win32") return symlinkSync(target, dest);
    const directory = statSync(src, { throwIfNoEntry: false })?.isDirectory() === true;
    try { symlinkSync(target, dest, !directory ? "file" : isAbsolute(target) ? "junction" : "dir"); }
    catch (error) {
        // Windows lets only some users make links. Everybody may make junctions.
        if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        if (directory) symlinkSync(resolve(dirname(dest), target), dest, "junction");
        else copyFileSync(src, dest);
    }
}

/** Pipes, sockets and devices have no content of their own, and reading one can wait for ever. */
function noticeUncopied(path: string): void {
    process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} is not a file, folder or link, so it was not copied.\n`);
}

function isCopied(path: string): boolean {
    const entry = lstatSync(path);
    return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink();
}

function noticeUnreadable(path: string): void {
    process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} cannot be read, so it is not in the workspace.\n`);
}

/** Whether this user may read a file or list a folder. Links are copied without looking at what they lead to. */
function isReadable(path: string): boolean {
    const entry = lstatSync(path);
    try {
        if (entry.isDirectory()) readdirSync(path);
        else if (entry.isFile()) closeSync(openSync(path, "r"));
        return true;
    } catch (error) {
        if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        return false;
    }
}

/** A `.git` file that leads out of the copied folder. A copy with it would commit to the branch of the original. */
function leadsOut(path: string, root: string): boolean {
    if (basename(path) !== ".git" || !lstatSync(path).isFile()) return false;
    const recorded = gitFileRecordedDirectory(path);
    // A full path leads to the original, even if that is in the same folder.
    return recorded !== null && (isAbsolute(readFileSync(path, "utf-8").replace(/^gitdir:/, "").trim()) || relativePathEscapesRoot(relative(root, recorded)));
}
function noticeUnlinked(path: string): void {
    process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} is a working tree of a repository elsewhere. The workspace has a copy of its files, without Git.\n`);
}

/** `root`: the folder that gets a copy of its own. Without it, everything only moves on. */
function copyDirRecursive(src: string, dest: string, depth: number = 0, root?: string): void {
    if (depth > 20) throw new Error(`Source entry nesting is too deep to copy safely: ${src}`);
    const stat = lstatSync(src);
    if (stat.isSymbolicLink()) {
        copyLink(src, dest);
    } else if (!isReadable(src)) {
        noticeUnreadable(src);
    } else if (stat.isDirectory()) {
        mkdirSync(dest, { recursive: true, mode: 0o700 });
        for (const entry of readdirSync(src)) {
            copyDirRecursive(join(src, entry), join(dest, entry), depth + 1, root);
        }
        // Its owner can always delete the copy again.
        chmodSync(dest, stat.mode & 0o777 | 0o700);
    } else if (root !== undefined && leadsOut(src, root)) {
        noticeUnlinked(dirname(src));
    } else if (!stat.isFile()) {
        noticeUncopied(src);
    } else {
        copyFileSync(src, dest);
    }
}

/** Gives the copy its name when it is whole, as nobody could tell later who made a part of one. */
export function copyEntry(src: string, dest: string): void {
    const unfinished = join(dirname(dest), unfinishedCopy + basename(dest));
    if (pathExistsStrict(dest)) throw new Error(`Something is already in this place: ${dest}`);
    try {
        copyDirRecursive(src, unfinished, 0, src);
        if (pathExistsStrict(unfinished)) renameSync(unfinished, dest);
    } catch (error) {
        try { rmSync(unfinished, { recursive: true, force: true }); } catch { /* The caller sees that the workspace is not empty. */ }
        throw error;
    }
}

export function removeUnfinishedCopies(workspacePath: string): void {
    for (const name of readdirSync(workspacePath)) {
        if (name.startsWith(unfinishedCopy)) rmSync(join(workspacePath, name), { recursive: true, force: true });
    }
}

type CapturedIgnoredDependencyLink = {
    readonly path: string;
    readonly parentIdentity: DirectoryIdentity;
    readonly dev: string;
    readonly ino: string;
};

type CapturedIgnoredDependencyTree = {
    readonly sourcePath: string;
    readonly sourceIdentity: DirectoryIdentity;
    readonly destinationPath: string;
    readonly links: CapturedIgnoredDependencyLink[];
};

export type PreservedContentMerge = {
    readonly worktreeRoot: string;
    readonly skippedIgnoredDependencyTrees: CapturedIgnoredDependencyTree[];
    // Every path where the preserved content and the freshly checked-out branch disagree.
    // Collected rather than thrown on, because a caller told about one conflict fixes it,
    // re-runs, and is told about the next one: the whole set is what lets them decide once.
    readonly conflicts: string[];
    // Files are copied here first, so that a killed repair leaves no half of one in the worktree.
    readonly staging: string;
};

/** The name of a copy that is not finished. */
const unfinishedCopy = ".ccc-copying-";

export const createPreservedContentMerge = (worktreeRoot: string, quarantine: string): PreservedContentMerge =>
    ({ worktreeRoot, skippedIgnoredDependencyTrees: [], conflicts: [], staging: join(quarantine, unfinishedCopy + "file") });

// A repair that could not merge the preserved content back over the new worktree. The
// workspace is unchanged when this is raised -- the caller rolls the whole attempt back --
// so it names what disagreed rather than what was lost.
export class WorktreeContentConflictError extends Error {
    readonly conflicts: readonly string[];
    readonly worktreeRoot: string;

    constructor(worktreeRoot: string, conflicts: readonly string[]) {
        super(
            `Preserved content conflicts with the branch's own version of ${conflicts.length === 1 ? "this file" : `these ${conflicts.length} files`}: `
            + conflicts.join(", "),
        );
        this.name = "WorktreeContentConflictError";
        this.worktreeRoot = worktreeRoot;
        this.conflicts = conflicts;
    }
}

function captureIgnoredDependencyTree(
    sourcePath: string,
    destinationPath: string,
): CapturedIgnoredDependencyTree {
    const sourceIdentity = captureDirectoryIdentity(sourcePath);
    const links: CapturedIgnoredDependencyLink[] = [];
    const pending = [{ path: sourcePath, identity: sourceIdentity }];
    while (pending.length > 0) {
        const current = pending.pop()!;
        assertDirectoryIdentity(current.path, current.identity);
        const entries = readdirSync(current.path);
        assertDirectoryIdentity(current.path, current.identity);
        for (const entry of entries) {
            const entryPath = join(current.path, entry);
            const observed = lstatSync(entryPath, { bigint: true });
            if (observed.isSymbolicLink()) {
                links.push({
                    path: entryPath,
                    parentIdentity: current.identity,
                    dev: observed.dev.toString(),
                    ino: observed.ino.toString(),
                });
            } else if (observed.isDirectory()) {
                pending.push({
                    path: entryPath,
                    identity: captureDirectoryIdentity(entryPath),
                });
            }
        }
        assertDirectoryIdentity(current.path, current.identity);
    }
    return {
        sourcePath,
        sourceIdentity,
        destinationPath,
        links,
    };
}

export function unlinkCapturedIgnoredDependencyLinks(
    trees: readonly CapturedIgnoredDependencyTree[],
): void {
    for (const tree of trees) {
        assertDirectoryIdentity(tree.sourcePath, tree.sourceIdentity);
        for (const link of tree.links) {
            assertDirectoryIdentity(dirname(link.path), link.parentIdentity);
            const observed = lstatSync(link.path, { bigint: true });
            if (!observed.isSymbolicLink()
                || observed.dev.toString() !== link.dev
                || observed.ino.toString() !== link.ino) {
                throw new Error(`Ignored dependency link identity changed before cleanup: ${link.path}`);
            }
            unlinkSync(link.path);
            if (pathExistsStrict(link.path)) {
                throw new Error(`Ignored dependency link was not removed: ${link.path}`);
            }
            assertDirectoryIdentity(dirname(link.path), link.parentIdentity);
        }
        assertDirectoryIdentity(tree.sourcePath, tree.sourceIdentity);
    }
}

function ignoredGeneratedDependencyTree(
    src: string,
    dest: string,
    merge: PreservedContentMerge,
): boolean {
    if (basename(src) !== "node_modules" || pathExistsStrict(dest)) return false;
    const relativeDestination = relative(merge.worktreeRoot, dest);
    if (!relativeDestination
        || isAbsolute(relativeDestination)
        || relativeDestination === ".."
        || relativeDestination.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error(`Worktree merge path escaped its root: ${dest}`);
    }
    const ignored = hostGit(
        "git",
        [
            "check-ignore",
            "--quiet",
            "--",
            `${process.platform === "win32"
                ? relativeDestination.split(win32.sep).join(posix.sep)
                : relativeDestination}/`,
        ],
        {
            cwd: merge.worktreeRoot,
            encoding: "utf-8",
            env: sanitizedGitRepositoryEnvironment(),
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    if (ignored.error || ![0, 1].includes(ignored.status ?? -1)) {
        const detail = (ignored.stderr ?? "").trim()
            || ignored.error?.message
            || `git exited with status ${String(ignored.status)}`;
        throw new Error(`Unable to inspect ignored dependency path '${dest}': ${detail}`);
    }
    if (ignored.status !== 0) return false;
    merge.skippedIgnoredDependencyTrees.push(captureIgnoredDependencyTree(src, dest));
    return true;
}

function mergeNestedRepository(src: string, dest: string, merge: PreservedContentMerge): void {
    if (pathExistsStrict(dest)) {
        merge.conflicts.push(dest);
        return;
    }
    try {
        copyDirRecursive(src, merge.staging);
        renameSync(merge.staging, dest);
    } finally { rmSync(merge.staging, { recursive: true, force: true }); }
}

export function mergePreservingContent(src: string, dest: string, merge: PreservedContentMerge): void {
    const source = lstatSync(src);
    if (source.isSymbolicLink()) {
        if (!pathExistsStrict(dest)) copyLink(src, dest);
        else if (!lstatSync(dest).isSymbolicLink() || readlinkSync(dest) !== readlinkSync(src)) merge.conflicts.push(dest);
        return;
    }
    if (source.isDirectory()) {
        if (ignoredGeneratedDependencyTree(src, dest, merge)) return;
        if (!pathExistsStrict(dest)) {
            mkdirSync(dest);
        } else {
            const destination = lstatSync(dest);
            if (destination.isSymbolicLink() || !destination.isDirectory()) {
                // One side is a directory and the other is not. Nothing below it can be
                // merged, so record this subtree and stop descending into it.
                merge.conflicts.push(dest);
                return;
            }
        }
        for (const entry of readdirSync(src)) {
            if (entry === ".git") {
                // A repository that somebody keeps in here. Its commits may exist nowhere else.
                mergeNestedRepository(join(src, entry), join(dest, entry), merge);
                continue;
            }
            mergePreservingContent(join(src, entry), join(dest, entry), merge);
        }
        return;
    }
    if (!source.isFile()) return noticeUncopied(src);
    if (!pathExistsStrict(dest)) {
        try {
            copyFileSync(src, merge.staging);
            renameSync(merge.staging, dest);
        } finally { rmSync(merge.staging, { force: true }); }
        return;
    }
    const destination = lstatSync(dest);
    if (destination.isFile()
        && readFileSync(src).equals(readFileSync(dest))) {
        return;
    }
    merge.conflicts.push(dest);
}

/**
 * Moves conflicting files out of a workspace checkout so a repair can be retried.
 *
 * The files are moved, never deleted: the local version is the only copy that is not already
 * in Git, so it is the one that must survive. What is left behind is the branch's own version,
 * which the retry can then merge cleanly.
 *
 * Returns the directory the files were moved into.
 */
export function setAsideConflictingContent(
    worktreeRoot: string,
    conflicts: readonly string[],
    now: () => Date = () => new Date(),
): string {
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    const preserved = `${worktreeRoot}.ccc-conflict-${stamp}`;
    if (pathExistsStrict(preserved)) {
        throw new Error(`Conflict backup directory already exists: ${preserved}`);
    }
    mkdirSync(preserved, { recursive: true });
    for (const conflict of conflicts) {
        const relativePath = relative(worktreeRoot, conflict);
        // A path outside the checkout is not this repair's to move. Nothing should produce
        // one, which is exactly why it is worth refusing rather than trusting.
        if (!relativePath || isAbsolute(relativePath) || relativePath.split(sep).includes("..")) {
            throw new Error(`Refusing to set aside a path outside the worktree: ${conflict}`);
        }
        if (!pathExistsStrict(conflict)) continue;
        const destination = join(preserved, relativePath);
        mkdirSync(dirname(destination), { recursive: true });
        renameSync(conflict, destination);
    }
    return preserved;
}

/** Something that nobody here can read, or that has no content of its own, does not keep the workspace from being made. */
export function canBeCopied({ path, isGitRepo }: WorkspaceEntry): boolean {
    if (isGitRepo) return true;
    if (!isCopied(path)) {
        noticeUncopied(path);
        return false;
    }
    if (isReadable(path)) return true;
    noticeUnreadable(path);
    return false;
}

/** Brings the files of a working tree that was set aside into the new one. `merged` runs before anything is deleted. */
export function mergeWorktreeBackup(worktreePath: string, backup: string, merge: PreservedContentMerge, merged: () => void): void {
    for (const name of readdirSync(backup)) {
        if (name !== ".git") mergePreservingContent(join(backup, name), join(worktreePath, name), merge);
    }
    if (merge.conflicts.length > 0) throw new WorktreeContentConflictError(worktreePath, merge.conflicts);
    if (merge.skippedIgnoredDependencyTrees.length > 0) noticeSkippedDependencyTrees(worktreePath, merge);
    merged();
    unlinkCapturedIgnoredDependencyLinks(merge.skippedIgnoredDependencyTrees);
}

export function noticeSkippedDependencyTrees(destPath: string, merge: PreservedContentMerge): void {
    process.stderr.write(
        `[ccc] NOTE: Recreated ${terminalSafe(destPath)} without ignored generated dependency trees that may contain platform-specific links.\n`
        + `      Skipped: ${merge.skippedIgnoredDependencyTrees.map((tree) => terminalSafe(tree.destinationPath)).join(", ")}\n`
        + "      Run the repository's package-manager install command in the repaired worktree.\n",
    );
}

/** Whether two files, links or folders hold the same. What cannot be read counts as different, because nobody knows. */
export function isSameContent(first: string, second: string, root = first): boolean {
    try {
        const [a, b] = [lstatSync(first), lstatSync(second)];
        if (a.isSymbolicLink() || b.isSymbolicLink()) {
            return a.isSymbolicLink() && b.isSymbolicLink() && readlinkSync(first) === readlinkSync(second);
        }
        if (a.isDirectory() && b.isDirectory()) {
            // A pipe or socket was never copied, and neither was what this user cannot read or a link of Git that leads out.
            const others = readdirSync(second).sort(), known = new Set(others);
            const names = readdirSync(first).filter(name => isCopied(join(first, name)) && (known.has(name) || isReadable(join(first, name)) && !leadsOut(join(first, name), root))).sort();
            return names.length === others.length
                && names.every((name, index) => name === others[index] && isSameContent(join(first, name), join(second, name), root));
        }
        return a.isFile() && b.isFile() && a.size === b.size && readFileSync(first).equals(readFileSync(second));
    } catch {
        return false;
    }
}
