// src/worktree.ts - Git worktree workspace management for ccc

import { commandsIn, notAllowed, refusedFilters, settingsFrom, viewOf, type Setting } from "./git/adapters/settings.js";
import { parseWorktrees, type WorktreeRecord } from "./git/domain/porcelain.js";
import { neverStarted, withoutCommandAddresses, withoutSubmodules } from "./git/adapters/process.js";
import { metadataMounts, type LinkedCheckout } from "./workspace/domain/metadata-mounts.js";
import { spawnSync as startProgram } from "child_process";
import { createBrokenWorkspaceRepair } from "./workspace/application/repair-broken.js";
import { createRootWorkspaceRepair } from "./workspace/application/repair-root.js";
import { createNestedWorkspaceRepair } from "./workspace/application/repair-nested.js";
import { createWorkspaceCreationDispatch, createWorkspaceRemovalDispatch } from "./workspace/application/dispatch.js";
import { createWorkspaceBranchValidation } from "./workspace/application/workspace-branch-validation.js";
import { createUnifiedWorkspaceRemoval } from "./workspace/application/unified-removal.js";
import { createMultiWorkspaceRemoval } from "./workspace/application/multi-removal.js";
import type { RemoveResult } from "./workspace/domain/removal-result.js";
import { createMultiWorkspaceCreation } from "./workspace/application/multi-creation.js";
import { createWorkspaceSubmoduleInitialization } from "./workspace/application/submodule-initialization.js";
import type { WorkspaceEntry } from "./workspace/domain/source-entry.js";
import { createUnifiedWorkspaceCreation } from "./workspace/application/unified-creation.js";
import type { WorktreeResult, WorktreeRepoResult } from "./workspace/domain/creation-result.js";
import type { WorktreeAdditionPorts } from "./workspace/ports/worktree-addition.js";

export type { RemoveResult } from "./workspace/domain/removal-result.js";
export type { WorktreeResult, WorktreeRepoResult } from "./workspace/domain/creation-result.js";
import { noteCreation, noteMove, quarantinePrefix, type Move, type Note } from "./workspace/adapters/moves.js";
import { createHash, randomBytes } from "crypto";
import { devNull, tmpdir } from "os";
import {
    chmodSync,
    closeSync,
    existsSync,
    fstatSync,
    mkdtempSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    writeFileSync,
    copyFileSync,
    rmSync,
    rmdirSync,
    statSync,
    symlinkSync,
    lstatSync,
    readlinkSync,
    openSync,
    renameSync,
    realpathSync,
    unlinkSync,
} from "fs";
import {
    basename,
    dirname,
    isAbsolute,
    join,
    posix,
    relative,
    resolve,
    sep,
    win32,
} from "path";
import {
    WORKTREE_SEPARATOR,
    formatWorkspaceSiblingBasename,
    iterateWorkspaceSourceBasenames,
} from "./workspace/domain/workspace-naming.js";

/** Neither these programs nor the hooks of a repository ever start from here. */
const NEVER_STARTED = [...neverStarted, `core.hooksPath=${devNull}`].flatMap(setting => ["-c", setting]);
/** Git commands that, without hooks and without a connection, start no program that settings can name. */
const PROGRAM_FREE_COMMANDS = new Set([
    "branch", "config", "init", "ls-files", "read-tree", "remote", "rev-parse", "show-ref", "symbolic-ref", "update-ref",
    "--git-dir", "worktree add", "worktree list", "worktree repair",
]);

type GitOptions = { cwd?: string; env?: NodeJS.ProcessEnv };

/** The settings of a folder and which of them name commands that the user has not allowed for the repository `common`. */
function observeRepositorySettings(cwd: string | undefined, env: NodeJS.ProcessEnv, common: string, prefix = "") {
    const listed = startProgram("git", [...NEVER_STARTED, "config", "--list", "--show-scope", "--null"], {
        cwd, env, encoding: "utf-8", maxBuffer: 16 * 1024 * 1024,
    });
    if (listed.error || listed.status !== 0) {
        throw new Error(`Unable to read the Git settings of '${cwd ?? "."}': ${(listed.stderr ?? "").trim() || listed.error?.message}`);
    }
    const settings = settingsFrom(listed.stdout);
    const refused = notAllowed(common, commandsIn(settings).map(([key, ...rest]): Setting => [prefix + key, ...rest]))
        .map(([key, ...rest]): Setting => [key.slice(prefix.length), ...rest]);
    return { own: settings.own, refused };
}

/** Git also looks into populated submodules, with the settings that are there. */
function refusedSubmoduleFilters(root: string, common: string, prefix = ""): string[] {
    return trackedGitlinkPaths(root, false).flatMap((name) => {
        const path = join(root, name);
        if (!existsSync(join(path, ".git"))) return [];
        // Git does not enter one whose link leads nowhere, as in a workspace that was moved aside to be removed.
        // Asked from inside: Git for Windows follows a relative link from the wrong folder when the path has a backslash.
        const populated = startProgram("git", [...NEVER_STARTED, "rev-parse", "--resolve-git-dir", ".git"], {
            cwd: path, env: sanitizedGitRepositoryEnvironment(), encoding: "utf-8",
        });
        if (populated.error) throw populated.error;
        if (populated.status !== 0) return [];
        const { own, refused } = observeRepositorySettings(path, sanitizedGitRepositoryEnvironment(), common, `${prefix}${name}: `);
        return [...refusedFilters(own, refused), ...refusedSubmoduleFilters(path, common, `${prefix}${name}/`)];
    });
}

/** Settings for Git and for every Git that it starts. Through the environment, because a name can contain `=`. */
function withSettings(env: NodeJS.ProcessEnv, settings: [name: string, value: string][]): NodeJS.ProcessEnv {
    const result = { ...env };
    let count = Number(env.GIT_CONFIG_COUNT) || 0;
    for (const [name, value] of settings) {
        result[`GIT_CONFIG_KEY_${count}`] = name;
        result[`GIT_CONFIG_VALUE_${count++}`] = value;
    }
    return count ? { ...result, GIT_CONFIG_COUNT: String(count) } : result;
}
function withoutFilters(env: NodeJS.ProcessEnv, names: string[]): NodeJS.ProcessEnv {
    return withSettings(env, [...new Set(names)].flatMap(name =>
        ([["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]] as const).map(([setting, value]): [string, string] => [`filter.${name}.${setting}`, value])));
}
/** Packages have paths beyond the usual limit of Windows. */
const withLongPaths = (env: NodeJS.ProcessEnv) => process.platform === "win32" ? withSettings(env, [["core.longpaths", "true"]]) : env;

/**
 * Every Git call of this file goes through here. A session in a container can write the settings and hooks of a repository,
 * and Git would start the programs they name on the host. The rule of git/adapters/settings.ts applies: without hooks, and
 * without commands that the user has not allowed. The page also comes here, without asking.
 */
const spawnSync = ((command: string, args: string[], options: GitOptions = {}) => {
    if (command !== "git") return startProgram(command, args, options);
    // The lists of a large repository outgrow the usual 1 MB, and a cut list would look like a failed command.
    options = { maxBuffer: Number.POSITIVE_INFINITY, ...options } as GitOptions;
    const env = withoutCommandAddresses({ ...(options.env ?? process.env) });
    const start = (environment: NodeJS.ProcessEnv) =>
        startProgram("git", [...NEVER_STARTED, ...args], { ...options, env: withLongPaths(environment) });
    if (PROGRAM_FREE_COMMANDS.has(args[0]) || PROGRAM_FREE_COMMANDS.has(`${args[0]} ${args[1]}`)) {
        // A missing object would otherwise be fetched, with the programs that the settings name.
        return start({ ...env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" });
    }
    const located = startProgram("git", [...NEVER_STARTED, "rev-parse", "--git-dir", "--git-common-dir"], { cwd: options.cwd, env, encoding: "utf-8" });
    if (located.error || located.status !== 0) return located;
    const cwd = resolve(options.cwd ?? ".");
    const directories = located.stdout.replace(/\r?\n$/, "").split(/\r?\n/).map((path) => resolve(cwd, path));
    if (directories.length !== 2) throw new Error(`Unable to locate the Git directory of '${cwd}'.`);
    const [directory, common] = directories;
    const { own, refused } = observeRepositorySettings(cwd, env, common);
    const filters = refusedFilters(own, refused);
    if (args[0] === "checkout" && filters.length > 0) {
        console.warn(`[ccc] The settings of this repository name filters that you have not allowed. Files were created without them: ${
            filters.map(terminalSafe).join(", ")}. Allow them in the Git panel of CCC, then create the workspace again.`);
    }
    const entersSubmodules = ["add", "commit", "status", "submodule"].includes(args[0]) && !args.includes("--ignore-submodules=all");
    const guarded = withoutFilters(env, entersSubmodules ? refusedSubmoduleFilters(cwd, common) : []);
    // This one writes settings, so it needs the real file.
    if (args[0] === "submodule") return start(withoutFilters(guarded, filters));
    // A command that is added from now on has no effect either.
    const view = { ...guarded, ...viewOf({ directory, common }, cwd, own, refused) };
    return start(args[0] === "checkout" ? withSettings(view, [withoutSubmodules.split("=") as [string, string]]) : view);
}) as typeof startProgram;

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

/** Recursive directory copy */
function copyDirRecursive(src: string, dest: string, depth: number = 0): void {
    if (depth > 20) throw new Error(`Source entry nesting is too deep to copy safely: ${src}`);
    const stat = lstatSync(src);
    if (stat.isSymbolicLink()) {
        copyLink(src, dest);
    } else if (stat.isDirectory()) {
        mkdirSync(dest, { recursive: true });
        for (const entry of readdirSync(src)) {
            copyDirRecursive(join(src, entry), join(dest, entry), depth + 1);
        }
    } else if (!stat.isFile()) {
        noticeUncopied(src);
    } else {
        copyFileSync(src, dest);
    }
}

/** Gives the copy its name when it is whole, as nobody could tell later who made a part of one. */
function copyEntry(src: string, dest: string): void {
    const unfinished = join(dirname(dest), unfinishedCopy + basename(dest));
    if (pathExistsStrict(dest)) throw new Error(`Something is already in this place: ${dest}`);
    try {
        copyDirRecursive(src, unfinished);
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

type PreservedContentMerge = {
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

function unlinkCapturedIgnoredDependencyLinks(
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
    const ignored = spawnSync(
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

function mergePreservingContent(src: string, dest: string, merge: PreservedContentMerge): void {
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

export { WORKTREE_SEPARATOR } from "./workspace/domain/workspace-naming.js";

// === Types ===

export type { WorkspaceEntry } from "./workspace/domain/source-entry.js";

export type DirectoryIdentity = {
    realpath: string;
    dev: string;
    ino: string;
};

type FileIdentity = {
    dev: string;
    ino: string;
};

type WorktreeMetadataSnapshot = {
    identity: DirectoryIdentity;
    content: Buffer;
};

type WorktreeMetadataPublication = WorktreeMetadataSnapshot;

// Use one observed spelling before computing containment and relative links.
// Direct ownership comparisons still require their separate no-link/object
// proof; native canonical spelling alone does not establish that authority.
function observedRealpath(path: string): string {
    return process.platform === "win32" ? realpathSync.native(path) : realpathSync(path);
}

function captureDirectoryIdentity(path: string): DirectoryIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (!observed.isDirectory() || observed.isSymbolicLink()) {
        throw new Error(`Workspace path '${path}' must be a real directory.`);
    }
    return {
        realpath: observedRealpath(path),
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

function assertDirectoryIdentity(path: string, expected: DirectoryIdentity): void {
    const actual = captureDirectoryIdentity(path);
    if ((actual.realpath !== expected.realpath
            && !sameExistingObject(actual.realpath, expected.realpath))
        || actual.dev !== expected.dev
        || actual.ino !== expected.ino) {
        throw new Error(`Workspace path identity changed before deletion: ${path}`);
    }
}

function capturePathIdentity(path: string): DirectoryIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (observed.isSymbolicLink()) {
        throw new Error(`Workspace entry '${path}' must not be a symbolic link.`);
    }
    return {
        realpath: observedRealpath(path),
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

function assertPathIdentity(path: string, expected: DirectoryIdentity): void {
    const actual = capturePathIdentity(path);
    if ((actual.realpath !== expected.realpath
            && !sameExistingObject(actual.realpath, expected.realpath))
        || actual.dev !== expected.dev
        || actual.ino !== expected.ino) {
        throw new Error(`Workspace entry identity changed before deletion: ${path}`);
    }
}

function captureFileIdentity(path: string): FileIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (!observed.isFile() || observed.isSymbolicLink()) {
        throw new Error(`Workspace entry '${path}' must be a real file.`);
    }
    return {
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

function assertFileIdentity(path: string, expected: FileIdentity): void {
    const actual = captureFileIdentity(path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
        throw new Error(`Workspace file identity changed: ${path}`);
    }
}

export function portableWorktreeGitDirectory(
    gitFileDirectory: string,
    resolvedGitDirectory: string,
    platform = process.platform,
): string {
    const paths = platform === "win32" ? win32 : posix;
    const portableGitDirectory = paths.relative(
        gitFileDirectory,
        resolvedGitDirectory,
    ).replace(/\\/g, "/");
    const reconstructed = paths.resolve(
        gitFileDirectory,
        portableGitDirectory,
    );
    const expected = paths.resolve(resolvedGitDirectory);
    const sameResolvedPath = platform === "win32"
        ? reconstructed.toLowerCase() === expected.toLowerCase()
        : reconstructed === expected;
    if (!portableGitDirectory
        || paths.isAbsolute(portableGitDirectory)
        || /^[A-Za-z]:/.test(portableGitDirectory)
        || !sameResolvedPath) {
        throw new Error(
            `Worktree metadata crosses incompatible filesystem roots: ${gitFileDirectory}`,
        );
    }
    return portableGitDirectory;
}

export function portableWorktreeBackpointer(
    gitFilePath: string,
    platform = process.platform,
): string {
    const paths = platform === "win32" ? win32 : posix;
    if (!paths.isAbsolute(gitFilePath)) {
        throw new Error("Worktree backpointer must be an absolute path.");
    }
    // Git for Windows writes forward slashes in its administrative path files.
    // Preserve that spelling when relocating the temporary registration.
    return platform === "win32" ? gitFilePath.replace(/\\/g, "/") : gitFilePath;
}

function normalizeWorktreeGitLink(
    gitFile: string,
    resolvedGitDirectory: string,
    gitFileIdentity: DirectoryIdentity,
    validatedContent?: string,
): { portableGitDirectory: string; publication: WorktreeMetadataPublication } {
    const portableGitDirectory = portableWorktreeGitDirectory(
        process.platform === "win32" ? observedRealpath(dirname(gitFile)) : dirname(gitFile),
        process.platform === "win32" ? observedRealpath(resolvedGitDirectory) : resolvedGitDirectory,
    );
    const expectedContent = `gitdir: ${portableGitDirectory}\n`;
    const publication = normalizeWorktreeMetadataFile(
        gitFile,
        expectedContent,
        gitFileIdentity,
        validatedContent,
    );
    return { portableGitDirectory, publication };
}

function normalizeWorktreeMetadataFile(
    metadataFile: string,
    expectedContent: string | Buffer,
    metadataIdentity: DirectoryIdentity,
    validatedContent?: string | Buffer,
): WorktreeMetadataPublication {
    const expectedBytes = typeof expectedContent === "string" ? Buffer.from(expectedContent) : expectedContent;
    const validatedBytes = typeof validatedContent === "string" ? Buffer.from(validatedContent) : validatedContent;
    assertPathIdentity(metadataFile, metadataIdentity);
    const existingContent = readFileSync(metadataFile);
    assertPathIdentity(metadataFile, metadataIdentity);
    if (existingContent.equals(expectedBytes)) {
        if (validatedBytes && !existingContent.equals(validatedBytes)) {
            throw new Error(`Worktree metadata changed during normalization: ${metadataFile}`);
        }
        return { identity: metadataIdentity, content: expectedBytes };
    }
    const parentIdentity = captureDirectoryIdentity(dirname(metadataFile));
    const temporary = join(
        dirname(metadataFile),
        `.${basename(metadataFile)}.ccc-${randomBytes(16).toString("hex")}.tmp`,
    );
    let temporaryIdentity: FileIdentity | null = null;
    const assertUnchanged = (): void => {
        assertDirectoryIdentity(dirname(metadataFile), parentIdentity);
        assertPathIdentity(metadataFile, metadataIdentity);
        if (!readFileSync(metadataFile).equals(validatedBytes ?? existingContent)) {
            throw new Error("worktree metadata has other content than before");
        }
    };
    try {
        const descriptor = openSync(temporary, "wx", 0o600);
        try {
            const staged = fstatSync(descriptor, { bigint: true });
            temporaryIdentity = { dev: staged.dev.toString(), ino: staged.ino.toString() };
            writeFileSync(descriptor, expectedBytes);
        } finally {
            closeSync(descriptor);
        }
        assertFileIdentity(temporary, temporaryIdentity);
        assertUnchanged();
        // In one step, so that the file is there at every moment, also on a drive without hard links.
        renameSync(temporary, metadataFile);
        assertDirectoryIdentity(dirname(metadataFile), parentIdentity);
        assertFileIdentity(metadataFile, temporaryIdentity);
        if (!readFileSync(metadataFile).equals(expectedBytes)) {
            throw new Error("normalized worktree metadata changed after installation");
        }
        return {
            identity: { realpath: metadataIdentity.realpath, ...temporaryIdentity },
            content: expectedBytes,
        };
    } catch (error) {
        rmSync(temporary, { force: true });
        throw new Error(`Worktree metadata changed during normalization: ${metadataFile}`, { cause: error });
    }
}

function assertQuarantinedIdentity(
    path: string,
    expected: DirectoryIdentity,
    kind: "directory" | "entry",
): void {
    const observed = lstatSync(path, { bigint: true });
    if (observed.isSymbolicLink()
        || (kind === "directory" && !observed.isDirectory())
        || observed.dev.toString() !== expected.dev
        || observed.ino.toString() !== expected.ino) {
        throw new Error(`Workspace ${kind} identity changed after quarantine: ${path}`);
    }
}

function pathExistsStrict(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
        throw new Error(`Unable to inspect workspace path '${path}'.`, { cause: error });
    }
}

type QuarantineLocation = {
    directory: string;
    directoryIdentity: DirectoryIdentity;
    path: string;
    /** Lets the next command finish or undo this move if this one is killed. */
    note: Note;
};

function createPrivateQuarantine(
    originalPath: string,
    quarantineBase: string,
    details: Pick<Move, "checkout" | "foreign" | "links"> = {},
): QuarantineLocation {
    // The base is the workspace sibling directory, outside the project mount.
    const baseIdentity = captureDirectoryIdentity(quarantineBase);
    const directory = join(quarantineBase, quarantinePrefix + randomBytes(9).toString("hex"));
    const path = join(directory, basename(originalPath));
    const moved = lstatSync(originalPath, { bigint: true });
    const note = noteMove({
        original: resolve(originalPath), directory: resolve(directory), path: resolve(path),
        dev: moved.dev.toString(), ino: moved.ino.toString(), ...details,
    });
    let made = false;
    try {
        mkdirSync(directory, { mode: 0o700 });
        made = true;
        chmodSync(directory, 0o700);
        assertDirectoryIdentity(quarantineBase, baseIdentity);
        return { directory, directoryIdentity: captureDirectoryIdentity(directory), path, note };
    } catch (error) {
        if (made) rmdirSync(directory);
        note.forget();
        throw error;
    }
}

function removePrivateQuarantine(location: QuarantineLocation): void {
    assertDirectoryIdentity(location.directory, location.directoryIdentity);
    const remaining = readdirSync(location.directory);
    if (remaining.length > 0) {
        throw new Error(`Private worktree quarantine is not empty: ${location.directory}`);
    }
    rmdirSync(location.directory);
    if (pathExistsStrict(location.directory)) {
        throw new Error(`Private worktree quarantine was not removed: ${location.directory}`);
    }
    location.note.forget();
}

function rollbackQuarantinedPath(
    originalPath: string,
    location: QuarantineLocation,
    expectedIdentity: DirectoryIdentity,
    parentIdentity: DirectoryIdentity,
    kind: "directory" | "entry",
): boolean {
    const quarantinedExists = pathExistsStrict(location.path);
    const originalExists = pathExistsStrict(originalPath);
    if (!quarantinedExists) {
        removePrivateQuarantine(location);
        return false;
    }
    if (originalExists) return false;
    assertDirectoryIdentity(dirname(originalPath), parentIdentity);
    assertDirectoryIdentity(location.directory, location.directoryIdentity);
    assertQuarantinedIdentity(location.path, expectedIdentity, kind);
    renameSync(location.path, originalPath);
    if (kind === "directory") {
        assertDirectoryIdentity(originalPath, expectedIdentity);
    } else {
        assertPathIdentity(originalPath, expectedIdentity);
    }
    removePrivateQuarantine(location);
    return true;
}

/** The worktree is gone, but some of its files could not be deleted. The next command for this workspace tries again. */
export class UndeletableRestError extends Error {
    constructor(readonly path: string, original: string, cause: unknown) {
        super(`${terminalSafe(original)} is removed, but some of its files could not be deleted: ${(cause as Error).message}\n`
            + `They are in ${terminalSafe(path)}\n`
            + "Close programs that use them, or delete that folder with administrator rights. ccc also tries again the next time you use this workspace.");
        this.name = "UndeletableRestError";
    }
}

export function deleteRest(path: string, original: string): void {
    try { rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (error) { throw new UndeletableRestError(path, original, error); }
}

function removeRegisteredWorktree(
    sourceRepository: string,
    worktreePath: string,
    expectedIdentity: DirectoryIdentity,
    force: boolean,
    quarantineBase = dirname(worktreePath),
    registrationFence?: WorktreeRegistrationFence,
    sourceEnvironment?: NodeJS.ProcessEnv,
    mutationGuard?: () => void,
    quarantinedContentGuard?: (quarantinedPath: string) => void,
): void {
    mutationGuard?.();
    const sourceIdentity = captureNestedRepositoryIdentity(sourceRepository);
    const environment = { ...(sourceEnvironment ?? pinnedNestedRepositoryEnvironment(sourceIdentity)) };
    // Git passes it on when it looks for changes in the copy, and would compare the copy with the index of the source.
    delete environment.GIT_INDEX_FILE;
    const registration = requireWorktreeRegistrationFence(registrationFence ?? null, worktreePath);
    const expectedBranch = registration.expectedRef.replace(/^refs\/heads\//, "");
    let currentPath = worktreePath;
    let currentIdentity = expectedIdentity;
    let currentRegistration = registration;
    const assertSource = (): void => {
        mutationGuard?.();
        assertNestedRepositoryIdentity(sourceRepository, sourceIdentity);
    };
    const ownershipMatches = (): boolean => withSanitizedGitRepositoryEnvironment(
        () => worktreeRegistrationOwnershipMatches(
            sourceRepository, currentPath, currentRegistration,
        ),
    );
    if (!expectedBranch || !ownershipMatches()) {
        throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
    }
    assertSource();
    const managementDirectory = registration.managementIdentity.realpath;
    const managementRoot = captureDirectoryIdentity(dirname(managementDirectory));
    const parentIdentity = captureDirectoryIdentity(dirname(worktreePath));
    const managementGitdir = join(managementDirectory, "gitdir");
    const managementHead = join(managementDirectory, "HEAD");
    const commonDirectoryFile = join(managementDirectory, "commondir");
    const originalGitFile = captureWorktreeMetadata(join(worktreePath, ".git"));
    const originalGitdir = captureWorktreeMetadata(managementGitdir);
    const originalHead = captureWorktreeMetadata(managementHead);
    const originalCommonDirectory = captureWorktreeMetadata(commonDirectoryFile);
    let currentGitFile = originalGitFile;
    let currentGitdir = originalGitdir;
    let gitFilePublication: WorktreeMetadataPublication | null = null;
    let gitdirPublication: WorktreeMetadataPublication | null = null;
    let quarantine: QuarantineLocation | null = null;
    const assertTargetGeneration = (): void => {
        assertSource();
        assertDirectoryIdentity(dirname(worktreePath), parentIdentity);
        assertDirectoryIdentity(dirname(managementDirectory), managementRoot);
        if (!isSourceWorktreeManagementRoot(
            dirname(managementDirectory), sourceIdentity.commonDirectory.realpath,
        )) {
            throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
        }
        if (quarantine && currentPath === quarantine.path) {
            assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        }
        assertDirectoryIdentity(currentPath, currentIdentity);
        assertWorktreeRegistrationFenceFileIdentities(currentPath, currentRegistration);
        for (const [path, snapshot] of [
            [join(currentPath, ".git"), currentGitFile],
            [managementGitdir, currentGitdir],
            [managementHead, originalHead],
            [commonDirectoryFile, originalCommonDirectory],
        ] as const) {
            if (!worktreeMetadataMatches(path, snapshot)) {
                throw new Error(`Worktree metadata changed before deletion: ${path}`);
            }
        }
        assertDirectoryIdentity(
            resolve(managementDirectory, originalCommonDirectory.content.toString("utf-8").trim()),
            sourceIdentity.commonDirectory,
        );
    };
    const relocateTargetIdentity = (path: string): void => {
        if (quarantine && path === quarantine.path) {
            assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        }
        assertDirectoryIdentity(dirname(worktreePath), parentIdentity);
        assertQuarantinedIdentity(path, expectedIdentity, "directory");
        currentPath = path;
        currentIdentity = { ...expectedIdentity, realpath: observedRealpath(path) };
        currentGitFile = {
            ...currentGitFile,
            identity: {
                ...currentGitFile.identity,
                realpath: observedRealpath(join(path, ".git")),
            },
        };
        currentRegistration = { ...currentRegistration, destinationIdentity: currentIdentity };
        assertTargetGeneration();
    };
    assertTargetGeneration();
    if (!ownershipMatches()) {
        throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
    }
    assertTargetGeneration();
    assertSource();
    assertDirectoryIdentity(worktreePath, expectedIdentity);
    assertDirectoryIdentity(dirname(worktreePath), parentIdentity);
    quarantine = createPrivateQuarantine(worktreePath, quarantineBase, {
        links: {
            repository: sourceIdentity.commonDirectory.realpath,
            registration: managementDirectory,
            gitFile: originalGitFile.content.toString("utf-8"),
            gitdir: originalGitdir.content.toString("utf-8"),
            force,
        },
    });
    try {
        assertTargetGeneration();
        assertDirectoryIdentity(worktreePath, expectedIdentity);
        assertDirectoryIdentity(dirname(worktreePath), parentIdentity);
        renameSync(worktreePath, quarantine.path);
        assertSource();
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        relocateTargetIdentity(quarantine.path);
        // Git's repair command also rewrites unrelated linked worktrees. Publish only the
        // two admitted target links, retaining the exact generations for rollback.
        gitFilePublication = normalizeWorktreeMetadataFile(
            join(currentPath, ".git"),
            `gitdir: ${portableWorktreeGitDirectory(currentIdentity.realpath, managementDirectory)}\n`,
            currentGitFile.identity,
            currentGitFile.content,
        );
        currentGitFile = gitFilePublication;
        currentRegistration = {
            ...currentRegistration,
            worktreeGitFileIdentity: gitFilePublication.identity,
        };
        assertTargetGeneration();
        gitdirPublication = normalizeWorktreeMetadataFile(
            managementGitdir,
            `${portableWorktreeBackpointer(join(currentIdentity.realpath, ".git"))}\n`,
            currentGitdir.identity,
            currentGitdir.content,
        );
        currentGitdir = gitdirPublication;
        currentRegistration = {
            ...currentRegistration,
            managementGitdirIdentity: gitdirPublication.identity,
        };
        assertTargetGeneration();
        if (!isValidWorktree(currentPath, sourceRepository) || !ownershipMatches()) {
            throw new Error(
                `Worktree registration ownership changed after quarantine: ${worktreePath}`,
            );
        }
        quarantinedContentGuard?.(quarantine.path);
        assertTargetGeneration();
        if (!ownershipMatches()) {
            throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
        }
        assertTargetGeneration();
        const args = ["worktree", "remove", quarantine.path];
        if (force) args.push("--force");
        quarantine.note.change({ state: "deleting" });
        const removed = spawnSync(
            "git",
            args,
            {
                cwd: sourceRepository,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: environment,
            },
        );
        assertSource();
        if (!pathExistsStrict(managementDirectory) && pathExistsStrict(quarantine.path)) {
            // Git forgets a worktree even if it could not delete all of it. There is nothing left to go back to.
            deleteRest(quarantine.path, worktreePath);
        } else if (removed.error || removed.status !== 0) {
            throw new Error((removed.stderr ?? "").trim() || "git worktree remove failed");
        }
        if (pathExistsStrict(quarantine.path)) {
            throw new Error(`Git left quarantined worktree content behind: ${quarantine.path}`);
        }
        if (pathExistsStrict(worktreePath)) {
            throw new Error(`Worktree path was recreated during deletion: ${worktreePath}`);
        }
        removePrivateQuarantine(quarantine);
    } catch (error) {
        if (error instanceof UndeletableRestError) throw error;
        try {
            if (pathExistsStrict(quarantine.path)) {
                assertTargetGeneration();
            }
            const restored = rollbackQuarantinedPath(
                worktreePath,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "directory",
            );
            if (restored) {
                relocateTargetIdentity(worktreePath);
                if (gitdirPublication) {
                    currentGitdir = normalizeWorktreeMetadataFile(
                        managementGitdir,
                        originalGitdir.content,
                        currentGitdir.identity,
                        gitdirPublication.content,
                    );
                    currentRegistration = {
                        ...currentRegistration,
                        managementGitdirIdentity: currentGitdir.identity,
                    };
                    assertTargetGeneration();
                }
                if (gitFilePublication) {
                    currentGitFile = normalizeWorktreeMetadataFile(
                        join(worktreePath, ".git"),
                        originalGitFile.content,
                        currentGitFile.identity,
                        gitFilePublication.content,
                    );
                    currentRegistration = {
                        ...currentRegistration,
                        worktreeGitFileIdentity: currentGitFile.identity,
                    };
                    assertTargetGeneration();
                }
                if (!isValidWorktree(worktreePath, sourceRepository) || !ownershipMatches()) {
                    throw new Error("worktree registration could not be verified after rollback");
                }
                assertTargetGeneration();
            } else if (pathExistsStrict(quarantine.path)) {
                throw new Error("Worktree path was recreated; original content remains in its private quarantine");
            }
        } catch (rollbackError) {
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}

function removeDirectoryByQuarantine(
    path: string,
    expectedIdentity: DirectoryIdentity,
    quarantineBase = dirname(path),
    emptyOnly = false,
): void {
    const parentIdentity = captureDirectoryIdentity(dirname(path));
    assertDirectoryIdentity(path, expectedIdentity);
    assertDirectoryIdentity(dirname(path), parentIdentity);
    const quarantine = createPrivateQuarantine(path, quarantineBase);
    try {
        assertDirectoryIdentity(path, expectedIdentity);
        assertDirectoryIdentity(dirname(path), parentIdentity);
        renameSync(path, quarantine.path);
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        assertQuarantinedIdentity(quarantine.path, expectedIdentity, "directory");
        if (emptyOnly) {
            rmdirSync(quarantine.path);
        } else {
            quarantine.note.change({ state: "deleting" });
            rmSync(quarantine.path, { recursive: true, force: true });
        }
        if (pathExistsStrict(quarantine.path)) {
            throw new Error(`Quarantined workspace directory was not removed: ${quarantine.path}`);
        }
        if (pathExistsStrict(path)) {
            throw new Error(`Workspace path was recreated during deletion: ${path}`);
        }
        removePrivateQuarantine(quarantine);
    } catch (error) {
        try {
            rollbackQuarantinedPath(
                path,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "directory",
            );
        } catch (rollbackError) {
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}

function removePathByQuarantine(
    path: string,
    expectedIdentity: DirectoryIdentity,
    quarantineBase = dirname(path),
): void {
    const parentIdentity = captureDirectoryIdentity(dirname(path));
    assertPathIdentity(path, expectedIdentity);
    assertDirectoryIdentity(dirname(path), parentIdentity);
    const quarantine = createPrivateQuarantine(path, quarantineBase);
    try {
        assertPathIdentity(path, expectedIdentity);
        assertDirectoryIdentity(dirname(path), parentIdentity);
        renameSync(path, quarantine.path);
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        assertQuarantinedIdentity(quarantine.path, expectedIdentity, "entry");
        quarantine.note.change({ state: "deleting" });
        rmSync(quarantine.path, { recursive: true, force: true });
        if (pathExistsStrict(quarantine.path)) {
            throw new Error(`Quarantined workspace entry was not removed: ${quarantine.path}`);
        }
        removePrivateQuarantine(quarantine);
    } catch (error) {
        try {
            rollbackQuarantinedPath(
                path,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "entry",
            );
        } catch (rollbackError) {
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}

export interface WorkspaceInfo {
    /** Opens and deletes the workspace. */
    branch: string;
    path: string;
    /** What is checked out now, if that is another branch, or `HEAD` for none. */
    current?: string;
}

/** The branch that is checked out in a workspace: in its root, or in the first of its repositories. Undefined if Git cannot say. */
export function workspaceCurrentBranch(workspacePath: string): string | undefined {
    const repository = [workspacePath, ...scanDirectory(workspacePath).filter(entry => entry.isGitRepo).map(entry => entry.path)]
        .find(path => existsSync(join(path, ".git")));
    return repository === undefined ? undefined : currentBranch(spawnSync("git", currentRefArguments, {
        cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    })) || undefined;
}

// === Pure Functions ===

/**
 * Validate a git branch name. Rejects flag injection, path traversal,
 * control characters, and other unsafe patterns.
 * Based on git-check-ref-format rules.
 *
 * @throws {Error} If the branch name is invalid
 * @returns The validated branch name (unchanged)
 */
export function validateBranchName(branch: string): string {
    return createWorkspaceBranchValidation({
        utf8ByteLength: (value) => Buffer.byteLength(value, "utf-8"),
    })(branch);
}

/**
 * Parse a worktree argument like "@feature" or "@"
 * Returns null if the arg doesn't start with "@"
 */
export function parseWorktreeArg(
    arg: string,
): { branch: string | null } | null {
    if (!arg.startsWith("@")) {
        return null;
    }

    const branch = arg.slice(1);
    if (branch === "") {
        return { branch: null }; // list mode
    }

    return { branch };
}

/**
 * Get the workspace path for a given source path and branch.
 * Created as a sibling directory: /projects → /projects--feature
 * Branch `/` chars are replaced with `-` in the directory name.
 */
/**
 * The nearest ancestor of `startPath` that is a Git working tree, or null.
 *
 * `.git` may be a directory or a file — a submodule or linked worktree checkout is still a
 * working tree, and content dropped inside one is just as untracked as in any other.
 */
export function enclosingGitWorkingTree(startPath: string): string | null {
    let current = resolve(startPath);
    for (;;) {
        if (pathExistsStrict(join(current, ".git"))) return current;
        const parent = dirname(current);
        if (parent === current) return null;
        current = parent;
    }
}

const warnedEnclosedWorkspaces = new Set<string>();

/**
 * Says so when a workspace is about to be created inside another repository's working tree.
 *
 * ccc puts a workspace beside its source, so running it from a repository that is itself
 * nested — a submodule, or any checkout inside another checkout — lands the workspace inside
 * the outer repository. That is legal and sometimes intended, so it is not refused. It is
 * said out loud because the consequences surface much later and somewhere else: the outer
 * repository reports the workspace as untracked content, and ccc's own nested-repository scan
 * finds the checkouts inside it and has to work out that they belong to someone else.
 */
function warnWorkspaceInsideRepository(workspacePath: string, enclosing: string): void {
    if (warnedEnclosedWorkspaces.has(workspacePath)) return;
    warnedEnclosedWorkspaces.add(workspacePath);
    process.stderr.write(
        `[ccc] NOTE: Creating this workspace inside another Git repository.\n`
        + `      Workspace: ${terminalSafe(workspacePath)}\n`
        + `      Inside:    ${terminalSafe(enclosing)}\n`
        + "      ccc places a workspace beside its source, and this source is itself nested,\n"
        + "      so the workspace lands in the outer repository's working tree. It will show\n"
        + "      there as untracked content, and ccc's own scans of that repository have to\n"
        + "      recognise it as someone else's workspace rather than a repository of its own.\n"
        + "      To keep them apart, run ccc from the outer repository instead.\n",
    );
}

export function getWorkspacePath(sourcePath: string, branch: string): string {
    const resolved = resolve(sourcePath);
    const parent = dirname(resolved);
    const dirName = basename(resolved);
    return join(parent, formatWorkspaceSiblingBasename(dirName, branch));
}

export function assertWorkspaceReady(
    workspacePath: string,
    runner: typeof spawnSync = spawnSync,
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
        () => observeWorktreeWorkspaceBranches(workspacePath, runner, options),
    );
    if (!repositories) {
        throw new Error("Unable to verify workspace readiness: no worktree repositories found.");
    }
}

export function assertWorkspaceBranch(
    workspacePath: string,
    expectedBranch: string,
    runner: typeof spawnSync = spawnSync,
    sourcePath?: string,
    options: { allowTrackedGitlinks?: boolean; allowMissingRepositories?: boolean; allowDetached?: boolean } = {},
): void {
    if (!existsSync(workspacePath)) {
        throw new Error(`Workspace for branch '${expectedBranch}' no longer exists.`);
    }
    if (sourcePath) {
        assertWorkspaceOwnership(workspacePath, sourcePath, options);
    }
    const repositories = withSanitizedGitRepositoryEnvironment(
        () => branchRepositories(
            workspacePath,
            undefined,
            options,
        ),
    );
    if (repositories.length === 0 && !options.allowMissingRepositories) {
        throw new Error(`Unable to verify workspace branch '${expectedBranch}': no worktree repositories found.`);
    }
    for (const repository of repositories) {
        const identity = captureNestedRepositoryIdentity(repository.path);
        const result = runner(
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
        const actualBranch = currentBranch(result);
        if (!actualBranch) {
            throw new Error(`Unable to verify workspace branch '${expectedBranch}' in '${repository.name}'.`);
        }
        if (actualBranch === "HEAD") {
            if (options.allowDetached) continue;
            const git = `git -C ${pasteableArgument(repository.path)}`;
            const rebasing = ["rebase-merge", "rebase-apply"].some(name => existsSync(join(identity.gitDirectory.realpath, name)));
            throw new Error(rebasing
                ? `Workspace repository '${repository.name}' is in the middle of a rebase.`
                    + ` Finish it with \`${git} rebase --continue\` or \`${git} rebase --abort\`, or use -f to delete it.`
                : `Workspace repository '${repository.name}' is on no branch (detached HEAD).`
                    + ` Go back with \`${git} switch ${pasteableArgument(expectedBranch)}\`, or use -f to delete it.`);
        }
        if (actualBranch !== expectedBranch) {
            throw new Error(
                `Workspace repository '${repository.name}' belongs to branch '${actualBranch}', not '${expectedBranch}'.`
                + ` Go back with \`git -C ${pasteableArgument(repository.path)} switch ${pasteableArgument(expectedBranch)}\`.`,
            );
        }
    }
}

/** Every working tree that Git lists for a repository, the main one first. Undefined if Git cannot say. */
function listWorktrees(options: GitOptions, ...directory: string[]): WorktreeRecord[] | undefined {
    const list = (...separator: string[]) => spawnSync("git", [...directory, "worktree", "list", "--porcelain", ...separator], {
        ...options, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    });
    const listed = list("-z");
    if (!listed.error && listed.status === 0) return parseWorktrees(listed.stdout);
    // Git before 2.36 has only lines.
    const lines = listed.status === 129 ? list() : listed;
    return lines.error || lines.status !== 0 ? undefined : parseWorktrees(lines.stdout.replace(/\r?\n/g, "\0"));
}

const currentRefArguments = ["symbolic-ref", "--quiet", "HEAD"];

/** What `currentRefArguments` answered: the full name of the branch, which no tag shares, or `HEAD` without a branch. Empty if Git cannot say. */
function currentRef(result: { error?: Error; status: number | null; stdout?: string | null }): string {
    const ref = (result.stdout ?? "").trim();
    if (result.error) return "";
    if (result.status === 1 && !ref) return "HEAD";
    return result.status === 0 ? ref : "";
}

function currentBranch(result: Parameters<typeof currentRef>[0]): string {
    return currentRef(result).replace(/^refs\/heads\//, "");
}

/** What stands in the HEAD file of a worktree. With the reftable format the file says nothing, so Git is asked. */
function managedHeadIs(managementDirectory: string, expectedRef: string, expectedOid: string): boolean {
    const head = readFileSync(join(managementDirectory, "HEAD"), "utf-8").trim();
    if (head !== "ref: refs/heads/.invalid") return head === (expectedRef === "HEAD" ? expectedOid : `ref: ${expectedRef}`);
    return currentRef(spawnSync("git", ["--git-dir", managementDirectory, ...currentRefArguments], {
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    })) === expectedRef;
}

type GitLinkKind = "directory" | "worktree" | "gitlink";

/**
 * A worktree's two-way link is broken: the checkout and its administrative directory no longer
 * agree. Distinct from an ownership judgement, and the difference matters — this is repairable
 * by `git worktree repair`, whereas an unowned nested repository is a refusal on purpose.
 * Marked rather than message-matched so the classification survives rewording.
 */
const BROKEN_WORKTREE_LINK = Symbol.for("ccc.brokenWorktreeLink");

function brokenWorktreeLink(message: string): Error {
    return Object.assign(new Error(message), { [BROKEN_WORKTREE_LINK]: true });
}

function isBrokenWorktreeLink(error: unknown): boolean {
    for (const link of errorChain(error)) {
        if (link[BROKEN_WORKTREE_LINK as unknown as string] === true) return true;
    }
    return false;
}

function gitLinkKind(gitPath: string): GitLinkKind {
    let observed;
    try {
        observed = lstatSync(gitPath);
    } catch (error) {
        throw new Error(`Unable to inspect worktree metadata '${gitPath}'.`, { cause: error });
    }
    if (observed.isDirectory()) return "directory";
    if (!observed.isFile()) {
        throw new Error(`Invalid worktree metadata '${gitPath}'.`);
    }
    const content = readFileSync(gitPath, "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) throw new Error(`Invalid worktree metadata '${gitPath}'.`);
    const gitDir = resolve(dirname(gitPath), match[1].trim());
    // An absent recorded directory is different from an existing submodule gitdir with no
    // commondir. Mark it before classification so every nested scan can apply the same skip
    // policy, while the workspace's own root remains a refusal.
    try {
        lstatSync(gitDir);
    } catch (error) {
        if (UNREACHABLE_PATH_CODES.includes((error as NodeJS.ErrnoException).code ?? "")) {
            throw Object.assign(
                new Error(`Worktree metadata is invalid '${gitPath}': its recorded Git directory does not exist here.`, { cause: error }),
                { recordedGitPath: gitDir },
            );
        }
        throw new Error(`Unable to inspect worktree Git directory '${gitPath}'.`, { cause: error });
    }
    let commonDir: string;
    try {
        commonDir = readFileSync(join(gitDir, "commondir"), "utf-8").trim();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gitlink";
        throw new Error(`Unable to inspect worktree common directory '${gitPath}'.`, { cause: error });
    }
    try {
        if (!commonDir) throw new Error("empty commondir");
        const gitDirObserved = lstatSync(gitDir);
        if (!gitDirObserved.isDirectory() || gitDirObserved.isSymbolicLink()) {
            throw brokenWorktreeLink("worktree management entry is not a real directory");
        }
        const registeredGitFile = readFileSync(join(gitDir, "gitdir"), "utf-8").trim();
        if (!registeredGitFile) throw brokenWorktreeLink("empty gitdir registration");
        const registeredPath = isAbsolute(registeredGitFile)
            ? registeredGitFile
            : resolve(gitDir, registeredGitFile);
        try {
            observedRealpath(registeredPath);
        } catch (error) {
            // Carry the path Git actually recorded. An errno's own `path` is the FIRST MISSING
            // COMPONENT of the walk, not the path asked for: on a machine where `/project` exists
            // it reads like the recorded path, and on one where it does not it collapses to
            // `/project` — dropping the workspace-and-hash that identifies which worktree to
            // repair, and varying with the machine that happens to run the check.
            throw Object.assign(
                new Error("worktree registration names a path that cannot be resolved here", { cause: error }),
                { recordedGitPath: registeredGitFile },
            );
        }
        if (!sameDirectExistingObject(registeredPath, gitPath)) {
            throw brokenWorktreeLink("worktree registration does not point back to workspace");
        }
        const commonGitDir = resolve(gitDir, commonDir);
        if (!lstatSync(commonGitDir).isDirectory()) {
            throw brokenWorktreeLink("worktree common directory is not a directory");
        }
        const managementRootPath = join(observedRealpath(commonGitDir), "worktrees");
        const managementRootObserved = lstatSync(managementRootPath);
        if (!managementRootObserved.isDirectory() || managementRootObserved.isSymbolicLink()) {
            throw brokenWorktreeLink("worktree management root is not a real directory");
        }
        if (!isSourceWorktreeManagementRoot(dirname(gitDir), observedRealpath(commonGitDir))) {
            throw brokenWorktreeLink("worktree management link crosses an untrusted root");
        }
        if (!sameExistingObject(dirname(observedRealpath(gitDir)), managementRootPath)) {
            throw new Error("worktree management entry is outside its source repository");
        }
        const listed = listWorktrees({}, "--git-dir", observedRealpath(commonGitDir));
        if (!listed) {
            throw new Error("unable to verify Git worktree registry");
        }
        const expectedPath = observedRealpath(dirname(gitPath));
        const registered = listed.some(({ path, prunable }) => !prunable
            && sameDirectExistingObject(isAbsolute(path) ? path : resolve(gitDir, path), expectedPath));
        if (!registered) throw new Error("workspace is absent from Git worktree registry");
        return "worktree";
    } catch (error) {
        throw new Error(`Unable to inspect worktree common directory '${gitPath}'.`, { cause: error });
    }
}

function isTrackedGitlink(
    repositoryPath: string,
    entryName: string,
    identity: NestedRepositoryIdentity | null = null,
): boolean {
    const result = spawnSync(
        "git",
        ["ls-files", "--stage", "-z", "--", `:(literal)${entryName}`],
        {
            cwd: identity?.directory.realpath ?? repositoryPath,
            ...(identity ? { env: pinnedNestedRepositoryEnvironment(identity) } : {}),
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    if (result.error || result.status !== 0) return false;
    const matches = (result.stdout ?? "")
        .split("\0")
        .filter((line) => {
            const match = line.match(/^160000 [0-9a-f]+ 0\t(.+)$/i);
            return match?.[1] === entryName;
        });
    return matches.length === 1;
}

function isUntrackedNestedRepository(repositoryPath: string, entryName: string): boolean {
    const result = spawnSync(
        "git",
        ["ls-files", "-z", "--", `:(literal)${entryName}`],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    return !result.error && result.status === 0 && (result.stdout ?? "") === "";
}

function trackedGitlinkPaths(
    repositoryPath: string,
    strict: boolean,
    identity: NestedRepositoryIdentity | null = null,
): string[] {
    const inspect = () => spawnSync(
        "git",
        ["ls-files", "--stage", "-z"],
        {
            cwd: identity ? dirname(identity.directory.realpath) : repositoryPath,
            env: identity
                ? pinnedNestedRepositoryEnvironment(identity)
                : process.env,
            encoding: "utf-8",
            maxBuffer: Number.POSITIVE_INFINITY,
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    if (identity) assertNestedRepositoryIdentity(repositoryPath, identity);
    const tracked = inspect();
    if (identity) assertNestedRepositoryIdentity(repositoryPath, identity);
    if (tracked.error || tracked.status !== 0) {
        if (!strict) return [];
        const detail = (tracked.stderr ?? "").trim()
            || tracked.error?.message
            || `git exited with status ${String(tracked.status)}`;
        throw new Error(
            `Unable to inspect tracked Git links in '${repositoryPath}': ${detail}`,
        );
    }

    if (identity) {
        const confirmed = inspect();
        assertNestedRepositoryIdentity(repositoryPath, identity);
        if (confirmed.error
            || confirmed.status !== 0
            || confirmed.stdout !== tracked.stdout) {
            if (!strict) return [];
            throw new Error(
                `Tracked Git link inventory changed during inspection in '${repositoryPath}'.`,
            );
        }
    }

    const paths: string[] = [];
    for (const record of (tracked.stdout ?? "").split("\0")) {
        const match = record.match(/^160000 [0-9a-f]+ 0\t(.+)$/i);
        if (!match) continue;
        const path = normalizeNestedRepositoryName(match[1]);
        if (!path) {
            if (strict) {
                throw new Error(
                    `Invalid tracked Git link path in '${repositoryPath}'.`,
                );
            }
            continue;
        }
        paths.push(path);
    }
    return paths;
}

type SubmoduleDeclaration = {
    name: string;
    path: string;
};

function submoduleDeclarations(
    repositoryPath: string,
    strict: boolean,
    identity: NestedRepositoryIdentity | null = null,
): SubmoduleDeclaration[] {
    const tracked = spawnSync(
        "git",
        ["ls-files", "--error-unmatch", "--", ".gitmodules"],
        {
            cwd: identity?.directory.realpath ?? repositoryPath,
            ...(identity ? { env: pinnedNestedRepositoryEnvironment(identity) } : {}),
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    if (tracked.status === 1) return [];
    if (tracked.error || tracked.status !== 0) {
        if (!strict) return [];
        const detail = (tracked.stderr ?? "").trim()
            || tracked.error?.message
            || `git exited with status ${String(tracked.status)}`;
        throw new Error(
            `Unable to inspect tracked submodule configuration in '${repositoryPath}': ${detail}`,
        );
    }
    const configured = spawnSync(
        "git",
        [
            "config",
            "--null",
            "--blob",
            ":.gitmodules",
            "--get-regexp",
            "^submodule\\..*\\.path$",
        ],
        {
            cwd: identity?.directory.realpath ?? repositoryPath,
            ...(identity ? { env: pinnedNestedRepositoryEnvironment(identity) } : {}),
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    if (configured.error || (configured.status !== 0 && configured.status !== 1)) {
        if (!strict) return [];
        const detail = (configured.stderr ?? "").trim()
            || configured.error?.message
            || `git exited with status ${String(configured.status)}`;
        throw new Error(
            `Unable to inspect submodule configuration in '${repositoryPath}': ${detail}`,
        );
    }
    if (configured.status === 1) return [];

    const declarations: SubmoduleDeclaration[] = [];
    for (const record of (configured.stdout ?? "").split("\0")) {
        const separator = record.indexOf("\n");
        if (separator < 0) continue;
        const key = record.slice(0, separator);
        const match = key.match(/^submodule\.(.*)\.path$/);
        const name = match
            ? normalizeNestedRepositoryName(match[1])
            : null;
        const path = normalizeNestedRepositoryName(record.slice(separator + 1));
        if (!name || !path) {
            if (strict) {
                throw new Error(
                    `Invalid submodule configuration in '${repositoryPath}'.`,
                );
            }
            continue;
        }
        declarations.push({ name, path });
    }
    return declarations;
}

function trackedSubmoduleGitDirectoryIsOwned(
    parentRepository: string,
    candidateName: string,
    candidatePath: string,
): boolean {
    return captureOwnedTrackedSubmoduleStorage(parentRepository, candidateName, candidatePath) !== null;
}

function captureOwnedTrackedSubmoduleStorage(
    parentRepository: string,
    candidateName: string,
    candidatePath: string,
    ownership?: {
        inventory: NestedRepositoryIdentity;
        parent: NestedRepositoryIdentity;
        source: NestedRepositoryIdentity;
    },
): (() => void) | null {
    const inventoryRepository = ownership?.inventory.directory.realpath ?? parentRepository;
    if (!isTrackedGitlink(inventoryRepository, candidateName, ownership?.inventory)) return null;
    const declaration = submoduleDeclarations(inventoryRepository, true, ownership?.inventory)
        .find(({ path }) => path === candidateName);
    const storageName = declaration?.name ?? candidateName;

    let ownerGitDirectory: string;
    if (ownership) {
        ownerGitDirectory = ownership.parent.gitDirectory.realpath;
    } else {
        const gitDirectory = spawnSync(
            "git",
            ["rev-parse", "--git-dir"],
            {
                cwd: parentRepository,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
            },
        );
        const gitDirectoryOutput = (gitDirectory.stdout ?? "").trim();
        if (
            gitDirectory.error
            || gitDirectory.status !== 0
            || !gitDirectoryOutput
        ) return null;
        ownerGitDirectory = resolve(parentRepository, gitDirectoryOutput);
    }

    let actualGitDirectory: string;
    if (ownership) {
        actualGitDirectory = ownership.source.gitDirectory.realpath;
    } else {
        const gitFile = join(candidatePath, ".git");
        const content = readFileSync(gitFile, "utf-8").trim();
        const match = content.match(/^gitdir:\s*(.+)$/);
        if (!match) return null;
        actualGitDirectory = resolve(dirname(gitFile), match[1].trim());
    }
    try {
        const owner = ownership?.parent.gitDirectory ?? captureDirectoryIdentity(ownerGitDirectory);
        const directories = [{ path: ownerGitDirectory, identity: owner }];
        let expectedPath = owner.realpath;
        for (const segment of ["modules", ...storageName.split("/")]) {
            expectedPath = join(expectedPath, segment);
            const identity = captureDirectoryIdentity(expectedPath);
            if (relativePathEscapesRoot(relative(owner.realpath, identity.realpath))) return null;
            directories.push({ path: expectedPath, identity });
        }
        const expected = directories[directories.length - 1].identity;
        if (ownership) {
            const actual = ownership.source.gitDirectory;
            if (expected.ino === "0" || expected.dev !== actual.dev || expected.ino !== actual.ino
                || (process.platform === "win32"
                    ? expected.realpath.toLowerCase() !== actual.realpath.toLowerCase()
                    : expected.realpath !== actual.realpath)) return null;
        } else if (!sameObservedPath(actualGitDirectory, expectedPath)) return null;
        const assertUnchanged = () => {
            if (ownership) {
                assertNestedRepositoryIdentity(parentRepository, ownership.parent);
                assertNestedRepositoryIdentity(candidatePath, ownership.source);
            }
            for (const directory of directories) assertDirectoryIdentity(directory.path, directory.identity);
        };
        assertUnchanged();
        return assertUnchanged;
    } catch {
        return null;
    }
}

function sameObservedPath(left: string, right: string): boolean {
    try {
        return realpathSync(left) === realpathSync(right)
            || sameWindowsCanonicalObject(left, right);
    } catch {
        const resolvedLeft = resolve(left);
        const resolvedRight = resolve(right);
        return process.platform === "win32"
            ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
            : resolvedLeft === resolvedRight;
    }
}

// Node's JS realpath can retain an 8.3 spelling that Git expands. Native
// canonical spelling is useful only after excluding link aliases throughout
// both paths, and confirming the existing object by device, inode and type.
function sameWindowsCanonicalObject(left: string, right: string): boolean {
    if (process.platform !== "win32") return false;
    try {
        for (const path of [left, right]) {
            let current = resolve(path);
            for (;;) {
                if (lstatSync(current).isSymbolicLink()) return false;
                const parent = dirname(current);
                if (parent === current) break;
                current = parent;
            }
        }
        if (realpathSync.native(left).toLowerCase()
            !== realpathSync.native(right).toLowerCase()) return false;
        const observedLeft = lstatSync(left, { bigint: true });
        const observedRight = lstatSync(right, { bigint: true });
        return observedLeft.ino !== 0n
            && observedLeft.dev === observedRight.dev
            && observedLeft.ino === observedRight.ino
            && observedLeft.isDirectory() === observedRight.isDirectory()
            && observedLeft.isFile() === observedRight.isFile();
    } catch {
        return false;
    }
}

function sameExistingObject(left: string, right: string): boolean {
    try {
        if (realpathSync(left) === realpathSync(right)) return true;
        return sameWindowsCanonicalObject(left, right);
    } catch {
        return false;
    }
}

// A Git backpointer or registry path must name the requested path directly.
// Case and slash spelling can differ on Windows, but a symlink alias must not
// become ownership evidence merely because it resolves to the same file.
function sameDirectExistingObject(left: string, right: string): boolean {
    const resolvedLeft = resolve(left);
    const resolvedRight = resolve(right);
    const sameSpelling = process.platform === "win32"
        ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
        : resolvedLeft === resolvedRight;
    return (sameSpelling || sameWindowsCanonicalObject(left, right))
        && sameExistingObject(left, right);
}

function isSourceWorktreeManagementRoot(
    candidate: string,
    commonGitDirectory: string,
): boolean {
    const expected = join(commonGitDirectory, "worktrees");
    const resolvedCandidate = resolve(candidate);
    const resolvedExpected = resolve(expected);
    const hasExpectedSpelling = process.platform === "win32"
        ? resolvedCandidate.toLowerCase() === resolvedExpected.toLowerCase()
        : resolvedCandidate === resolvedExpected;
    if (!hasExpectedSpelling
        && !sameWindowsCanonicalObject(candidate, expected)
        && !(basename(candidate) === "worktrees"
            && sameWindowsCanonicalObject(dirname(candidate), commonGitDirectory))) return false;
    if (pathExistsStrict(candidate)) {
        const candidateObserved = lstatSync(candidate);
        if (!candidateObserved.isDirectory() || candidateObserved.isSymbolicLink()) return false;
    }
    if (pathExistsStrict(expected)) {
        const expectedObserved = lstatSync(expected);
        if (!expectedObserved.isDirectory() || expectedObserved.isSymbolicLink()) return false;
        return sameExistingObject(candidate, expected);
    }
    return basename(candidate) === "worktrees"
        && sameExistingObject(dirname(candidate), commonGitDirectory);
}

function registryContainsWorktree(repositoryPath: string, expectedPath: string): boolean {
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect Git worktree registry '${repositoryPath}'.`);
    }
    return listed.some(({ path }) => sameObservedPath(path, expectedPath));
}

function siblingRegisteredWorkspacePaths(workspacePath: string): string[] {
    const registered: string[] = [];
    const workspaceName = basename(workspacePath);
    for (const sourceBasename of iterateWorkspaceSourceBasenames(workspaceName)) {
        const sourcePath = join(
            dirname(workspacePath),
            sourceBasename,
        );
        if (pathExistsStrict(sourcePath)) {
            const sourceIsGitRepository = hasGitMetadata(sourcePath);
            if (sourceIsGitRepository
                && registryContainsWorktree(sourcePath, workspacePath)) {
                registered.push(workspacePath);
            }
            const entries = sourceIsGitRepository
                ? scanUnifiedNestedRepositories(
                    sourcePath,
                    { strict: true, allowRegisteredWorktrees: true },
                )
                : scanDirectory(sourcePath, { strict: true });
            for (const entry of entries) {
                if (!entry.isGitRepo) continue;
                if (!sourceIsGitRepository
                    && lstatSync(join(entry.path, ".git")).isSymbolicLink()) {
                    throw new Error(
                        `Nested Git repository metadata is a symbolic link: ${entry.path}`,
                    );
                }
                if (registryContainsWorktree(
                    entry.path,
                    join(workspacePath, entry.name),
                )) {
                    registered.push(join(workspacePath, entry.name));
                }
            }
        }
    }
    return registered.filter((path, index) => (
        registered.findIndex((candidate) => sameObservedPath(candidate, path)) === index
    ));
}

function siblingSourceRegistersWorkspace(workspacePath: string): boolean {
    return siblingRegisteredWorkspacePaths(workspacePath).length > 0;
}

function isLinkedWorktree(path: string): boolean {
    const gitFile = join(path, ".git");
    return pathExistsStrict(gitFile) && gitLinkKind(gitFile) === "worktree";
}

/** A bare repository has no working tree of its own, so no other one of its worktrees is the first. */
function belongsToBareRepository(worktreePath: string): boolean {
    return listWorktrees({ cwd: worktreePath })?.[0]?.bare === true;
}

function primarySourceRepositoryForWorktree(
    worktreePath: string,
): string | null {
    const gitFile = join(worktreePath, ".git");
    if (!isLinkedWorktree(worktreePath)) return null;
    const content = readFileSync(gitFile, "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) return null;
    const worktreeGitDirectory = resolve(
        dirname(gitFile),
        match[1].trim(),
    );
    const commonGitDirectory = resolve(worktreeGitDirectory, "..", "..");
    const listed = listWorktrees({}, "--git-dir", commonGitDirectory);
    if (!listed) return null;
    for (const { path: candidate } of listed) {
        if (sameObservedPath(candidate, worktreePath)) continue;
        const candidateGit = join(candidate, ".git");
        if (!pathExistsStrict(candidateGit)) continue;
        const observed = lstatSync(candidateGit);
        if (observed.isFile() && gitLinkKind(candidateGit) === "worktree") {
            continue;
        }
        if (isValidWorktree(worktreePath, candidate)) return candidate;
    }
    // A bare repository has worktrees only. The one that a workspace was made from stands beside it and gave it its name.
    if (!listed[0]?.bare) return null;
    for (const name of iterateWorkspaceSourceBasenames(basename(worktreePath))) {
        const candidate = join(dirname(worktreePath), name);
        if (listed.some(({ path }) => sameObservedPath(path, candidate)) && isValidWorktree(worktreePath, candidate)) return candidate;
    }
    return null;
}

function branchRepositories(
    workspacePath: string,
    expectedTopology?: "root" | "children",
    options: { allowTrackedGitlinks?: boolean } = {},
): Array<{ name: string; path: string }> {
    const rootGit = join(workspacePath, ".git");
    const hasRootGit = pathExistsStrict(rootGit);
    if (expectedTopology === "root" && !hasRootGit) {
        throw new Error(`Workspace root metadata changed during inspection: ${rootGit}`);
    }
    if (expectedTopology === "children" && hasRootGit) {
        throw new Error(`Workspace topology changed during inspection: ${rootGit}`);
    }
    if (hasRootGit) {
        const repositories = [{ name: basename(workspacePath), path: workspacePath }];
        const rootKind = gitLinkKind(rootGit);
        const sourceRoot = rootKind === "worktree"
            ? primarySourceRepositoryForWorktree(workspacePath)
            : null;
        if (rootKind === "worktree" && !sourceRoot) {
            throw new Error(
                `Workspace root source ownership could not be established: ${workspacePath}`,
            );
        }
        const sourceRepositories = sourceRoot
            ? new Map(
                scanUnifiedNestedRepositories(sourceRoot, { strict: true, allowRegisteredWorktrees: isLinkedWorktree(sourceRoot) })
                    .filter((entry) => entry.isGitRepo)
                    .map((entry) => [entry.name, entry.path]),
            )
            : null;
        const nestedRepositories = scanUnifiedNestedRepositories(
            workspacePath,
            {
                strict: true,
                allowRegisteredWorktrees: true,
                openingExistingWorkspace: true,
            },
        );
        for (const entry of nestedRepositories) {
            if (!entry.isGitRepo) continue;
            const kind = gitLinkKind(join(entry.path, ".git"));
            if (kind === "worktree") {
                const sourceRepository = sourceRepositories?.get(entry.name);
                if (
                    sourceRepositories
                    && (
                        sourceRepository
                            ? !isValidWorktree(entry.path, sourceRepository)
                            : !sourceRoot || !isOwnedTrackedWorkspaceRepository(
                                sourceRoot, workspacePath, nestedRepositories, entry,
                            )
                    )
                ) {
                    throw new Error(
                        `Workspace repository '${entry.name}' is not owned by its source repository.`,
                    );
                }
                repositories.push({ name: entry.name, path: entry.path });
                continue;
            }
            if (kind === "gitlink"
                && isNestedTrackedGitlink(
                    workspacePath,
                    nestedRepositories,
                    entry,
                )) {
                if (options.allowTrackedGitlinks) continue;
                throw new Error(
                    `Workspace tracked submodule '${entry.name}' is not a linked worktree.`,
                );
            }
            if (kind === "directory"
                && !sourceRepositories?.has(entry.name)
                && isUntrackedNestedRepository(workspacePath, entry.name)) continue;
            throw new Error(`Workspace contains unmanaged Git repository '${entry.name}'.`);
        }
        return repositories;
    }
    return scanDirectory(workspacePath, { strict: true })
        .filter((entry) => entry.isGitRepo)
        .map(({ name, path }) => ({ name, path }));
}

function isOwnedTrackedWorkspaceRepository(
    sourceRoot: string,
    workspacePath: string,
    repositories: WorkspaceEntry[],
    entry: WorkspaceEntry,
): boolean {
    const name = normalizeNestedRepositoryName(entry.name);
    if (!name || name !== entry.name) return false;
    let privateInventoryRoot: string | null = null;
    try {
        const root = captureNestedRepositoryIdentity(sourceRoot);
        const ancestors = [{ path: sourceRoot, identity: root.directory }];
        let sourcePath = root.directory.realpath;
        for (const segment of name.split("/")) {
            sourcePath = join(sourcePath, segment);
            ancestors.push({ path: sourcePath, identity: captureDirectoryIdentity(sourcePath) });
        }
        const graph = [{ name: "", sourcePath: sourceRoot, workspacePath, identity: root }];
        for (const repository of repositories
            .filter(candidate => candidate.name === name || name.startsWith(`${candidate.name}/`))
            .sort((left, right) => left.name.length - right.name.length)) {
            const path = join(root.directory.realpath, ...repository.name.split("/"));
            const identity = captureNestedRepositoryIdentity(path);
            if (relativePathEscapesRoot(relative(root.directory.realpath, identity.directory.realpath))) return false;
            graph.push({ name: repository.name, sourcePath: path, workspacePath: repository.path, identity });
        }
        const inventories = graph.slice(0, -1).map((repository, inventoryIndex) => {
            const identity = captureNestedRepositoryIdentity(repository.workspacePath);
            const indexPath = join(identity.gitDirectory.realpath, "index");
            const snapshot = captureWorktreeMetadata(indexPath);
            const head = captureWorktreeMetadata(join(identity.gitDirectory.realpath, "HEAD"));
            if (!privateInventoryRoot) {
                privateInventoryRoot = mkdtempSync(join(tmpdir(), "ccc-workspace-index-"));
                chmodSync(privateInventoryRoot, 0o700);
            }
            const privateWorkspace = join(privateInventoryRoot, String(inventoryIndex));
            const privateGitDirectory = join(privateWorkspace, ".git");
            mkdirSync(privateGitDirectory, { recursive: true, mode: 0o700 });
            const privateIndexPath = join(privateGitDirectory, "index");
            writeFileSync(privateIndexPath, snapshot.content, { flag: "wx", mode: 0o600 });
            writeFileSync(join(privateGitDirectory, "HEAD"), head.content, { flag: "wx", mode: 0o600 });
            writeFileSync(join(privateGitDirectory, "commondir"),
                `${portableWorktreeBackpointer(identity.commonDirectory.realpath)}\n`, { flag: "wx", mode: 0o600 });
            const privateSnapshots = [{ path: privateIndexPath, snapshot: captureWorktreeMetadata(privateIndexPath) }];
            const sharedIndex = spawnSync("git", ["rev-parse", "--shared-index-path"], {
                cwd: identity.directory.realpath,
                env: {
                    ...pinnedNestedRepositoryEnvironment(identity),
                    GIT_DIR: portableWorktreeBackpointer(identity.gitDirectory.realpath),
                    GIT_INDEX_FILE: privateIndexPath,
                },
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
            });
            if (sharedIndex.error || sharedIndex.status !== 0) {
                throw new Error(`Unable to inspect workspace split index: ${indexPath}`);
            }
            let shared: { path: string; snapshot: WorktreeMetadataSnapshot } | null = null;
            const sharedOutput = (sharedIndex.stdout ?? "").trim();
            if (sharedOutput) {
                const path = isAbsolute(sharedOutput) ? sharedOutput : resolve(identity.directory.realpath, sharedOutput);
                const name = basename(path);
                if (!/^sharedindex\.(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(name)
                    || !sameDirectExistingObject(dirname(path), identity.gitDirectory.realpath)) {
                    throw new Error(`Invalid workspace shared index path: ${indexPath}`);
                }
                if (!/^sharedindex\.0+$/.test(name)) {
                    shared = { path, snapshot: captureWorktreeMetadata(path) };
                    const privateSharedPath = join(privateGitDirectory, name);
                    writeFileSync(privateSharedPath, shared.snapshot.content, { flag: "wx", mode: 0o600 });
                    privateSnapshots.push({ path: privateSharedPath, snapshot: captureWorktreeMetadata(privateSharedPath) });
                }
            }
            const privateIdentity = captureNestedRepositoryIdentity(privateWorkspace);
            const assertUnchanged = () => {
                assertNestedRepositoryIdentity(repository.workspacePath, identity);
                if (!worktreeMetadataMatches(indexPath, snapshot)) {
                    throw new Error(`Workspace index changed during ownership validation: ${indexPath}`);
                }
                if (shared && !worktreeMetadataMatches(shared.path, shared.snapshot)) {
                    throw new Error(`Workspace shared index changed during ownership validation: ${shared.path}`);
                }
                assertNestedRepositoryIdentity(privateWorkspace, privateIdentity);
                for (const file of privateSnapshots) {
                    if (!worktreeMetadataMatches(file.path, file.snapshot)) {
                        throw new Error(`Private workspace index changed during ownership validation: ${file.path}`);
                    }
                }
            };
            assertUnchanged();
            return { identity: privateIdentity, assertUnchanged };
        });
        const inventory = inventories[inventories.length - 1].identity;
        const parent = graph[graph.length - 2];
        if (!isTrackedGitlink(
            parent.workspacePath,
            parent.name ? name.slice(parent.name.length + 1) : name,
            inventory,
        )) return false;
        const kindOf = (identity: NestedRepositoryIdentity): GitLinkKind => (
            identity.gitFileContent === null ? "directory" : identity.commonDirectoryFile ? "worktree" : "gitlink"
        );
        const rootKind = kindOf(root);
        if (rootKind === "worktree" && !isValidWorktreeForNestedIdentity(sourceRoot, root)) return false;
        if (!isValidWorktreeForNestedIdentity(workspacePath, root)) return false;
        const storageChecks: Array<() => void> = [];
        for (let index = 1; index < graph.length; index++) {
            const source = graph[index];
            const parent = graph[index - 1];
            const kind = kindOf(source.identity);
            if (kind === "gitlink") {
                const storage = captureOwnedTrackedSubmoduleStorage(
                    parent.sourcePath,
                    parent.name ? source.name.slice(parent.name.length + 1) : source.name,
                    source.sourcePath,
                    { inventory: inventories[index - 1].identity, parent: parent.identity, source: source.identity },
                );
                if (!storage) return false;
                storageChecks.push(storage);
            }
            if (kind === "worktree" && (rootKind !== "worktree"
                || !isValidWorktreeForNestedIdentity(source.sourcePath, source.identity))) return false;
            if (!isValidWorktreeForNestedIdentity(source.workspacePath, source.identity)) return false;
        }
        for (const assertStorageUnchanged of storageChecks) assertStorageUnchanged();
        for (const source of graph) assertNestedRepositoryIdentity(source.sourcePath, source.identity);
        for (const ancestor of ancestors) assertDirectoryIdentity(ancestor.path, ancestor.identity);
        for (const inventory of inventories) inventory.assertUnchanged();
        return true;
    } catch {
        return false;
    } finally {
        if (privateInventoryRoot) rmSync(privateInventoryRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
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

/** Somebody ran `git init` in the folder of a workspace that has several repositories. */
function repositoryAroundWorkspace(workspacePath: string): Error {
    const metadata = join(workspacePath, ".git");
    return new Error(`Workspace contains a mixture of a root repository and child worktrees: a Git repository was made in ${terminalSafe(metadata)}, where ccc has none.`
        + `\nIf you do not need it, delete ${pasteableArgument(metadata)}. Otherwise move it elsewhere. Then run this command again.`);
}

/** A working tree whose repository was renamed or moved out of the source after the workspace was made. */
function formerRepository({ name, path }: WorkspaceEntry): Error | null {
    let recorded: string;
    try {
        const text = readFileSync(join(path, ".git"), "utf-8").trim().match(/^gitdir:\s*(.+)$/)?.[1];
        if (!text) return null;
        recorded = resolve(path, text);
    } catch { return null; }
    const metadata = dirname(dirname(recorded));
    if (basename(dirname(recorded)) !== "worktrees") return null;
    const intro = `'${name}' in this workspace belongs to the repository ${terminalSafe(metadata)}, which the source folder does not have under that name any more.`;
    return new Error(pathExistsStrict(recorded)
        ? `${intro}\nTo delete this working tree: git --git-dir ${pasteableArgument(metadata)} worktree remove ${pasteableArgument(path)}\nThen run this command again.`
        : `${intro} There is no repository there now. Give it its old name again, or move ${pasteableArgument(path)} away. Then run this command again.`);
}

function assertWorkspaceOwnership(
    workspacePath: string,
    sourcePath: string,
    options: { allowTrackedGitlinks?: boolean; allowMissingRepositories?: boolean } = {},
): void {
    const resolvedSource = resolve(sourcePath);
    if (hasGitMetadata(resolvedSource)) {
        assertWorkspaceRootOwnership(workspacePath, resolvedSource);
        const sourceGit = join(resolvedSource, ".git");
        const sourceIsWorktree = lstatSync(sourceGit).isFile()
            && gitLinkKind(sourceGit) === "worktree";
        const sourceRepositories = new Map(
            scanUnifiedNestedRepositories(
                resolvedSource,
                {
                    strict: true,
                    allowRegisteredWorktrees: sourceIsWorktree,
                },
            )
                .filter((entry) => entry.isGitRepo)
                .map((entry) => [entry.name, entry]),
        );
        const sourceRepositoryEntries = [...sourceRepositories.values()];
        for (const source of sourceRepositoryEntries) {
            const destinationGit = join(workspacePath, source.name, ".git");
            if (!pathExistsStrict(destinationGit)
                && !(options.allowMissingRepositories
                    && !pathExistsStrict(join(workspacePath, source.name)))
                && !(options.allowTrackedGitlinks && isNestedTrackedGitlink(
                    resolvedSource,
                    sourceRepositoryEntries,
                    source,
                ))) {
                throw new Error(
                    `Workspace repository '${source.name}' is not owned by its source repository.`,
                );
            }
        }
        const destinationRepositories = scanUnifiedNestedRepositories(
            workspacePath,
            {
                strict: true,
                allowRegisteredWorktrees: true,
                openingExistingWorkspace: true,
            },
        );
        for (const destination of destinationRepositories) {
            const source = sourceRepositories.get(destination.name);
            if (!source) {
                const kind = gitLinkKind(join(destination.path, ".git"));
                if (kind === "directory"
                    && isUntrackedNestedRepository(workspacePath, destination.name)) continue;
                if (kind === "worktree" && isOwnedTrackedWorkspaceRepository(
                    resolvedSource, workspacePath, destinationRepositories, destination,
                )) continue;
                // The source may lack a submodule that somebody initialized in the workspace.
                if (kind === "gitlink" && options.allowTrackedGitlinks && isNestedTrackedGitlink(
                    workspacePath, destinationRepositories, destination,
                )) continue;
                throw new Error(`Workspace contains unowned Git repository '${destination.name}'.`);
            }
            const kind = gitLinkKind(join(destination.path, ".git"));
            if (kind === "gitlink"
                && isNestedTrackedGitlink(
                    workspacePath,
                    destinationRepositories,
                    destination,
                )) {
                if (options.allowTrackedGitlinks) continue;
                throw new Error(
                    `Workspace tracked submodule '${destination.name}' is not a linked worktree.`,
                );
            }
            if (kind !== "worktree" || !isValidWorktree(destination.path, source.path)) {
                throw new Error(`Workspace repository '${destination.name}' is not owned by its source repository.`);
            }
        }
        return;
    }

    const sourceRepositories = scanDirectory(resolvedSource, { strict: true }).filter((entry) => entry.isGitRepo);
    if (sourceRepositories.length === 0) {
        throw new Error(`Unable to verify workspace ownership: no source repositories found.`);
    }
    // ccc puts no repository of its own around the worktrees, so this one belongs to somebody else.
    if (options.allowMissingRepositories && pathExistsStrict(join(workspacePath, ".git"))) {
        if (sourceRepositories.some(source => isValidWorktree(join(workspacePath, source.name), source.path))) throw repositoryAroundWorkspace(workspacePath);
        throw new Error(`${terminalSafe(workspacePath)} is a Git repository of its own and not a workspace of ${terminalSafe(resolvedSource)}.`
            + " ccc does not delete it, also not with -f.");
    }
    // A name like that of a workspace proves nothing: somebody else may have made the folder, also after a
    // workspace was deleted by hand that Git still lists. An empty folder holds nothing that could be lost.
    const hasWorktree = sourceRepositories.some((source) => pathExistsStrict(join(workspacePath, source.name)));
    if (options.allowMissingRepositories && !hasWorktree && readdirSync(workspacePath).length > 0) {
        throw new Error(`${terminalSafe(workspacePath)} contains no worktree of ${terminalSafe(resolvedSource)}, so ccc cannot tell whether it made this folder.`
            + " It does not delete it, also not with -f. If you do not need what is in the folder, delete its content yourself."
            + " Then run this command again, which also removes the container of the workspace.");
    }
    for (const source of sourceRepositories) {
        const destination = join(workspacePath, source.name);
        if (!pathExistsStrict(destination)) {
            if (options.allowMissingRepositories) continue;
            throw new Error(
                `Workspace repository '${source.name}' is missing: ${terminalSafe(destination)}`
                + `\nTo add it: git -C ${pasteableArgument(source.path)} worktree add ${pasteableArgument(destination)} <branch>`
                + (hasWorktree ? "\nTo delete the rest of the workspace: ccc rm @<branch>"
                    : "\nIt has no worktree left. If you do not need what is in the folder, delete its content yourself and run: ccc rm @<branch>"),
            );
        }
        if (!isValidWorktree(destination, source.path)) {
            throw new Error(`Workspace repository '${source.name}' is not owned by its source repository.`);
        }
    }
    const sourceNames = new Set(sourceRepositories.map(({ name }) => name));
    for (const destination of scanDirectory(workspacePath, { strict: true }).filter((entry) => entry.isGitRepo)) {
        if (!sourceNames.has(destination.name)) {
            throw formerRepository(destination) ?? new Error(`Workspace contains unowned Git repository '${destination.name}'.`);
        }
    }
}

export function assertWorkspaceRootOwnership(
    workspacePath: string,
    sourcePath: string,
): void {
    const resolvedSource = resolve(sourcePath);
    if (!isValidWorktree(workspacePath, resolvedSource)) {
        let missingManagementEntry: string | null = null;
        try {
            const gitFile = join(workspacePath, ".git");
            if (lstatSync(gitFile).isFile()) {
                const match = readFileSync(gitFile, "utf-8").trim().match(/^gitdir:\s*(.+)$/);
                if (match) {
                    const managementEntry = resolve(dirname(gitFile), match[1].trim());
                    const sourceIdentity = captureNestedRepositoryIdentity(resolvedSource);
                    if (isSourceWorktreeManagementRoot(
                        dirname(managementEntry),
                        sourceIdentity.commonDirectory.realpath,
                    )
                        && !pathExistsStrict(managementEntry)) {
                        missingManagementEntry = managementEntry;
                    }
                }
            }
        } catch {
            // A failed diagnostic must not weaken the ownership refusal.
        }
        const message = (
            `Workspace ${terminalSafe(workspacePath)} is not owned by source repository ${terminalSafe(resolvedSource)}.`
            + `\nInspect Git's registration: git -C ${pasteableArgument(resolvedSource)} worktree list --porcelain`
            + `\nInspect the workspace Git link: ${terminalSafe(join(workspacePath, ".git"))}`
            + (missingManagementEntry
                ? `\nGit worktree management entry is missing: ${terminalSafe(missingManagementEntry)}`
                    + "\nccc will verify whether this Git registration can be recreated in place."
                    + "\nWorkspace files, including uncommitted files, will be left in place."
                : `\nIf this worktree was moved and the source owns it, run: git -C ${pasteableArgument(resolvedSource)} worktree repair ${pasteableArgument(workspacePath)}`)
        );
        if (missingManagementEntry) {
            throw new MissingWorkspaceRootRegistrationError(
                message,
                workspacePath,
                resolvedSource,
                missingManagementEntry,
            );
        }
        throw new Error(message);
    }
    assertWorkspaceBranchIsExclusive(workspacePath, resolvedSource);
}

export class MissingWorkspaceRootRegistrationError extends Error {
    constructor(
        message: string,
        readonly workspacePath: string,
        readonly sourcePath: string,
        readonly managementEntry: string,
    ) {
        super(message);
        this.name = "MissingWorkspaceRootRegistrationError";
    }
}

type WorkspaceOwnershipEvidence = {
    sourcePath: string;
    sourceIdentity: NestedRepositoryIdentity;
    destinationPath: string;
    destinationIdentity: NestedRepositoryIdentity;
    expectedBranch: string;
};

function captureNestedWorkspaceOwnershipEvidence(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
): WorkspaceOwnershipEvidence | null {
    const sourceOwner = primarySourceRepositoryForWorktree(sourcePath);
    const sourceRootIdentity = captureNestedRepositoryIdentity(sourcePath);
    const sourceRepositories = withSanitizedGitRepositoryEnvironment(
        () => scanUnifiedNestedRepositories(
            sourcePath,
            {
                strict: true,
                allowRegisteredWorktrees: Boolean(sourceOwner),
            },
        ),
    ).filter((entry) => entry.isGitRepo);
    assertNestedRepositoryIdentity(sourcePath, sourceRootIdentity);
    for (const source of sourceRepositories) {
        const destination = join(workspacePath, source.name);
        const sourceIdentity = captureNestedRepositoryIdentity(source.path);
        if (!pathExistsStrict(join(destination, ".git"))
            || !withPinnedNestedRepository(
                sourceIdentity,
                () => isValidWorktree(destination, source.path),
            )) continue;
        const destinationIdentity = captureNestedRepositoryIdentity(destination);
        const branch = spawnSync(
            "git",
            currentRefArguments,
            {
                cwd: destinationIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: pinnedNestedRepositoryEnvironment(destinationIdentity),
            },
        );
        assertNestedRepositoryIdentity(source.path, sourceIdentity);
        assertNestedRepositoryIdentity(destination, destinationIdentity);
        if (currentBranch(branch) === expectedBranch) {
            return {
                sourcePath: source.path,
                sourceIdentity,
                destinationPath: destination,
                destinationIdentity,
                expectedBranch,
            };
        }
    }
    return null;
}

function assertWorkspaceOwnershipEvidence(
    evidence: WorkspaceOwnershipEvidence,
): void {
    assertNestedRepositoryIdentity(evidence.sourcePath, evidence.sourceIdentity);
    assertNestedRepositoryIdentity(
        evidence.destinationPath,
        evidence.destinationIdentity,
    );
    const branch = spawnSync(
        "git",
        currentRefArguments,
        {
            cwd: evidence.destinationIdentity.directory.realpath,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            env: pinnedNestedRepositoryEnvironment(evidence.destinationIdentity),
        },
    );
    assertNestedRepositoryIdentity(
        evidence.destinationPath,
        evidence.destinationIdentity,
    );
    if (currentBranch(branch) !== evidence.expectedBranch) {
        throw new Error("Nested workspace ownership branch changed during recovery.");
    }
}

class WorkspaceRootRecoveryRollbackError extends Error {}

class WorkspaceBranchConflictError extends Error {}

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

function throwOnLiveWorkspaceBranchConflict(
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
    const symbolicRef = spawnSync(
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

function assertWorkspaceBranchIsExclusive(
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

function workspaceRegistrationDigest(identity: DirectoryIdentity): string {
    const canonicalPath = process.platform === "win32"
        ? identity.realpath.toLowerCase()
        : identity.realpath;
    // Device/inode separate case-sensitive Windows objects with folded names.
    return createHash("sha256").update(JSON.stringify([
        canonicalPath, identity.dev, identity.ino,
    ])).digest("hex").slice(0, 12);
}

function captureWorktreeMetadata(path: string): WorktreeMetadataSnapshot {
    const identity = capturePathIdentity(path);
    const content = readFileSync(path);
    assertPathIdentity(path, identity);
    return { identity, content };
}

function worktreeMetadataMatches(path: string, snapshot: WorktreeMetadataSnapshot): boolean {
    assertPathIdentity(path, snapshot.identity);
    const matches = readFileSync(path).equals(snapshot.content);
    assertPathIdentity(path, snapshot.identity);
    return matches;
}

function rootWorkspaceGitObservation(
    result: { status: number | null; stderr?: string | null; error?: { message: string } },
    diagnostic: "branch" | "read" | "operation",
) {
    const detail = diagnostic === "branch" ? result.stderr ?? undefined
        : diagnostic === "read" ? (result.stderr ?? "").trim() || result.error?.message
        : result.stderr ?? result.error?.message;
    return {
        succeeded: !result.error && result.status === 0,
        failureReason: detail ? gitFailureReason(detail) : undefined,
    };
}

const rootWorkspaceRepair = createRootWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    resolve: (...args) => resolve(...args),
    join: (...args) => join(...args),
    dirname: (...args) => dirname(...args),
    basename: (...args) => basename(...args),
    getWorkspacePath: (...args) => getWorkspacePath(...args),
    sameObservedPath: (...args) => sameObservedPath(...args),
    sameExistingObject: (...args) => sameExistingObject(...args),
    pathExistsStrict: (...args) => pathExistsStrict(...args),
    isValidWorktree: (...args) => isValidWorktree(...args),
    isSourceWorktreeManagementRoot: (...args) => isSourceWorktreeManagementRoot(...args),
    workspaceRegistrationDigest: (...args) => workspaceRegistrationDigest(...args),
    captureNestedWorkspaceOwnershipEvidence: (...args) => captureNestedWorkspaceOwnershipEvidence(...args),
    assertWorkspaceOwnershipEvidence: (...args) => assertWorkspaceOwnershipEvidence(...args),
    captureNestedRepositoryIdentity: (...args) => captureNestedRepositoryIdentity(...args),
    assertNestedRepositoryIdentity: (...args) => assertNestedRepositoryIdentity(...args),
    captureDirectoryIdentity: (...args) => captureDirectoryIdentity(...args),
    assertDirectoryIdentity: (...args) => assertDirectoryIdentity(...args),
    capturePathIdentity: (...args) => capturePathIdentity(...args),
    assertPathIdentity: (...args) => assertPathIdentity(...args),
    captureFileIdentity: (...args) => captureFileIdentity(...args),
    assertFileIdentity: (...args) => assertFileIdentity(...args),
    captureDirectoryTree: (...args) => captureDirectoryTree(...args),
    assertCapturedDirectoryTree: (...args) => assertCapturedDirectoryTree(...args),
    captureMetadata: path => captureWorktreeMetadata(path),
    metadataMatches: (path, snapshot) => worktreeMetadataMatches(path, snapshot),
    worktreeGitDirectory: (path, snapshot) => {
        const match = snapshot.content.toString("utf-8").trim().match(/^gitdir:\s*(.+)$/);
        return match ? resolve(dirname(path), match[1].trim()) : null;
    },
    worktreeCommonDirectory: (managementDirectory, snapshot) => resolve(
        managementDirectory, snapshot.content.toString("utf-8").trim(),
    ),
    worktreeBackpointer: (path, snapshot) => {
        const backpointer = snapshot.content.toString("utf-8").trim();
        return backpointer ? isAbsolute(backpointer) ? backpointer : resolve(dirname(path), backpointer) : null;
    },
    metadataBranchRef: snapshot => {
        const ref = snapshot.content.toString("utf-8").trim().match(/^ref: (.+)$/)?.[1] ?? null;
        if (ref !== "refs/heads/.invalid") return ref;
        const asked = currentRef(spawnSync("git", ["--git-dir", dirname(snapshot.identity.realpath), ...currentRefArguments], {
            encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        }));
        return asked && asked !== "HEAD" ? asked : null;
    },
    publishWorktreeGitLink: (workspacePath, workspaceIdentity, managementDirectory, managementIdentity, originalIdentity, original) => {
        const portableGitDirectory = portableWorktreeGitDirectory(
            process.platform === "win32" ? workspaceIdentity.realpath : workspacePath,
            process.platform === "win32" ? managementIdentity.realpath : managementDirectory,
        );
        assertPathIdentity(join(workspacePath, ".git"), original.identity);
        return normalizeWorktreeMetadataFile(
            join(workspacePath, ".git"), `gitdir: ${portableGitDirectory}\n`, originalIdentity, original.content,
        );
    },
    publishWorktreeBackpointer: (path, gitFile, originalIdentity, original) => {
        assertPathIdentity(path, original.identity);
        return normalizeWorktreeMetadataFile(path, `${portableWorktreeBackpointer(gitFile)}\n`, originalIdentity, original.content);
    },
    assertMetadataPublication: (path, publication) => assertPathIdentity(path, publication.identity),
    metadataPublicationMatches: (path, publication) => worktreeMetadataMatches(path, publication),
    restoreMetadata: (path, original, publication) => normalizeWorktreeMetadataFile(
        path, original.content, publication.identity, publication.content,
    ),
    pinnedNestedRepositoryEnvironment: (...args) => pinnedNestedRepositoryEnvironment(...args),
    withPinnedNestedRepository: (...args) => withPinnedNestedRepository(...args),
    throwOnLiveWorkspaceBranchConflict: (...args) => throwOnLiveWorkspaceBranchConflict(...args),
    registeredWorktreePath: (...args) => registeredWorktreePath(...args),
    missingWorktreeManagementMatches: (...args) => missingWorktreeManagementMatches(...args),
    quarantineMissingWorktreeRegistration: (...args) => quarantineMissingWorktreeRegistration(...args),
    commitQuarantinedMissingWorktreeRegistration: (...args) => commitQuarantinedMissingWorktreeRegistration(...args),
    probeSourceBranchHead: (sourceIdentity, sourceEnvironment, expectedRef, diagnostic) => {
        const result = spawnSync(
            "git",
            ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
            {
                cwd: sourceIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: sourceEnvironment,
            },
        );
        return { ...rootWorkspaceGitObservation(result, diagnostic), oid: (result.stdout ?? "").trim() };
    },
    temporaryRegistrationPath: (workspacePath, workspaceIdentity, workspaceDigest) => {
        const temporary = join(
            dirname(process.platform === "win32" ? workspaceIdentity.realpath : workspacePath),
            `.ccc-register-${workspaceDigest}-${randomBytes(16).toString("hex")}`,
        );
        notedWorkspaces.get(resolve(workspacePath))?.change({ temporary: resolve(temporary) });
        return temporary;
    },
    registerTemporaryWorktree: (sourceIdentity, sourceEnvironment, temporaryPath, expectedBranch) => rootWorkspaceGitObservation(spawnSync(
            "git",
            ["worktree", "add", "--no-checkout", temporaryPath, expectedBranch],
            {
                cwd: sourceIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: sourceEnvironment,
            },
        ), "operation"),
    readTemporaryHead: (temporaryRepositoryIdentity, temporaryEnvironment) => {
        const result = spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        );
        return { ...rootWorkspaceGitObservation(result, "read"), oid: (result.stdout ?? "").trim() };
    },
    initializeTemporaryIndex: (temporaryRepositoryIdentity, temporaryEnvironment, expectedOid) => rootWorkspaceGitObservation(spawnSync(
            "git",
            ["read-tree", expectedOid],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        ), "operation"),
    compareTemporaryIndex: (temporaryRepositoryIdentity, temporaryEnvironment, expectedOid) => rootWorkspaceGitObservation(spawnSync(
            "git",
            ["diff", "--cached", "--quiet", expectedOid],
            {
                cwd: temporaryRepositoryIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: temporaryEnvironment,
            },
        ), "operation"),
    removeFailedTemporaryRegistration: (sourceIdentity, sourceEnvironment, temporaryPath) => rootWorkspaceGitObservation(spawnSync(
                        "git",
                        ["worktree", "remove", "--force", temporaryPath],
                        {
                            cwd: sourceIdentity.directory.realpath,
                            encoding: "utf-8",
                            stdio: ["pipe", "pipe", "pipe"],
                            env: sourceEnvironment,
                        },
                    ), "operation"),
    probeBackpointerBranchHead: (sourceIdentity, expectedRef) => {
        const result = spawnSync(
                "git",
                ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
                {
                    cwd: sourceIdentity.directory.realpath,
                    encoding: "utf-8",
                    stdio: ["pipe", "pipe", "pipe"],
                    env: pinnedNestedRepositoryEnvironment(sourceIdentity),
                },
            );
        return { ...rootWorkspaceGitObservation(result, "branch"), oid: (result.stdout ?? "").trim() };
    },
    captureIndexContent: path => readFileSync(path),
    metadataIndexMatches: (path, expected) => readFileSync(path).equals(expected),
    readDirectoryEntries: path => readdirSync(path),
    createEmptyDirectory: path => mkdirSync(path),
    removeTemporaryDirectory: path => rmdirSync(path),
    unlinkTemporaryLink: path => unlinkSync(path),
    temporaryGitLinkIsRegular: temporaryPath => lstatSync(join(temporaryPath, ".git")).isFile(),
    makeMissingRegistrationFence: (managementIdentity, gitdir, managementHeadIdentity, expectedOid, expectedRef) => {
        if (!worktreeMetadataMatches(join(managementIdentity.realpath, "gitdir"), gitdir)) {
            throw new Error("created registration changed during rollback");
        }
        return { managementIdentity, managementGitdirIdentity: gitdir.identity, managementHeadIdentity, expectedOid, expectedRef };
    },
    createRecoveryRollbackError: (message, cause) => new WorkspaceRootRecoveryRollbackError(message, { cause }),
    isExceptionalRecoveryError: error => error instanceof WorkspaceRootRecoveryRollbackError || error instanceof WorkspaceBranchConflictError,
});

/**
 * Repair a stale Git worktree backpointer without weakening ownership checks.
 *
 * Git records both a forward pointer in <worktree>/.git and a backpointer in
 * <common-git-dir>/worktrees/<entry>/gitdir. Moving a workspace can leave only
 * the backpointer stale. Before asking Git to repair it, prove that the
 * management entry belongs to the source repository and expected branch.
 */
function handleWorkspaceRootOwnership(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    missingRegistrationMode: "none" | "inspect" | "confirmed",
    reportFailure?: (reason: string) => void,
    onPreflightReady?: (assertUnchanged: () => void) => void,
    preflightFence?: () => void,
): boolean {
    return rootWorkspaceRepair.handleWorkspaceRootOwnership(workspacePath, sourcePath, expectedBranch, missingRegistrationMode, reportFailure, onPreflightReady, preflightFence);
}

export function canRecreateMissingWorkspaceRootRegistration(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    onPreflightReady?: (assertUnchanged: () => void) => void,
): boolean {
    return handleWorkspaceRootOwnership(
        workspacePath,
        sourcePath,
        expectedBranch,
        "inspect",
        undefined,
        onPreflightReady,
    );
}

export function repairWorkspaceRootOwnership(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
    options: {
        confirmedMissingRegistration?: boolean;
        reportFailure?: (reason: string) => void;
        preflightFence?: () => void;
    } = {},
): boolean {
    return noted("repair", sourcePath, workspacePath, expectedBranch, () => handleWorkspaceRootOwnership(
        workspacePath,
        sourcePath,
        expectedBranch,
        options.confirmedMissingRegistration === true ? "confirmed" : "none",
        options.reportFailure,
        undefined,
        options.preflightFence,
    ));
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
                    : scanDirectory(sourcePath, { strict: true });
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
    runner: typeof spawnSync = spawnSync,
): { ok: boolean; detail: string } {
    const result = runner("git", ["worktree", "repair", repair.checkoutPath], {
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
                + "\ngone. Recreate the workspace with `ccc @<branch>` from the source"
                + "\nrepository, then copy back anything that was never committed."),
        repairs,
    );
}

function observeWorktreeWorkspaceBranches(
    workspacePath: string,
    runner: typeof spawnSync = spawnSync,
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
            throw new Error("Workspace contains a mixture of worktrees and regular repositories.");
        }
        repositories = worktrees.map(({ entry: { name, path } }) => ({ name, path }));
    }
    const registeredPaths = siblingRegisteredWorkspacePaths(workspacePath);
    // Named, not counted: the operator has to know WHICH checkout to repair, and a workspace
    // with a dozen nested repositories gives no clue otherwise.
    const unusableRegisteredPaths = registeredPaths.filter((registeredPath) => (
        !repositories.some(({ path }) => sameObservedPath(path, registeredPath))
    ));
    if (unusableRegisteredPaths.length > 0) {
        throw damagedWorkspaceMetadataError(workspacePath, unusableRegisteredPaths);
    }
    if (repositories.length === 0) return null;

    const observedRepositories: Array<{ name: string; path: string; branch: string }> = [];
    for (const repository of repositories) {
        const identity = captureNestedRepositoryIdentity(repository.path);
        const result = runner(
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
    runner: typeof spawnSync = spawnSync,
): boolean {
    return withSanitizedGitRepositoryEnvironment(
        () => observeWorktreeWorkspaceBranches(workspacePath, runner, { allowTrackedGitlinks: true }),
    ) !== null;
}

export function detectWorktreeWorkspaceBranch(
    workspacePath: string,
    runner: typeof spawnSync = spawnSync,
): string | null {
    const observedRepositories = observeWorktreeWorkspaceBranches(workspacePath, runner);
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

// === Read-only Functions ===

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
        if (name === ".git") {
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

function normalizeNestedRepositoryName(rawName: string): string | null {
    const normalized = rawName.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normalized) return null;
    const segments = normalized.split("/");
    if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
        return null;
    }
    if (segments.some((segment) => segment.includes(":"))) return null;
    return segments.join("/");
}

function relativePathEscapesRoot(relativePath: string): boolean {
    return isAbsolute(relativePath)
        || relativePath === ".."
        || relativePath.split(/[\\/]/)[0] === "..";
}

/**
 * The recorded path, when this error says a worktree registration named a path
 * this machine cannot resolve — and `null` for every other failure.
 *
 * The nested-repository scan already decided that a candidate it cannot stat is
 * one to skip rather than to abort on. That decision was unreachable, because
 * the only route to it wraps: `gitLinkKind` ends its worktree-inspection block
 * by rethrowing everything as `Unable to inspect worktree common directory`
 * with the original as `cause`, and a wrapper built that way has no `code` of
 * its own. So a raw `realpathSync` ENOENT arrived as an error with
 * `code === undefined`, missed the escape, and took workspace detection down.
 *
 * Reached in practice by a Git worktree registered from inside the container:
 * its management `gitdir` file records `/project/<workspace>-<hash>`, which the
 * Windows host reads as `C:\project\<workspace>-<hash>` and cannot stat. Neither
 * side is wrong about its own path; the file is simply not portable across the
 * mount boundary.
 *
 * TWO conditions, because either alone is too wide. The marker is attached only
 * when resolving a recorded Git directory or registration back-pointer, so it says
 * the failure is about a recorded path rather than about anything else `gitLinkKind`
 * touches. Keying on the errno alone was much wider than the portability case it
 * was written for: `gitLinkKind` raises unwrapped errnos from seven places
 * inside its ownership block, some of them BEFORE the judgement they precede can
 * run. A `commondir` naming a repository with no `worktrees` directory made
 * `lstat` throw where `worktree management entry is outside its source
 * repository` was about to be decided, and that ownership refusal became a
 * silent skip — measured against both sides of the change. And the errno is
 * still required alongside the marker, so a registration that fails to resolve
 * for a reason other than absence (a symlink loop, say) keeps aborting.
 */
// Is this metadata invalid ONLY because the path it records cannot be reached here?
//
// Asked through gitLinkKind so there is exactly one reader of the metadata. Re-deriving the
// answer from a second, similar-looking read is the mistake `pathContent` was written to
// undo: two readers of one path drift, and the one that drifts is the one the operator's
// message comes from.
function recordedGitPathUnreachableHere(gitPath: string): string | null {
    try {
        gitLinkKind(gitPath);
        return null;
    } catch (error) {
        return unreachableRecordedGitPath(error);
    }
}

export function unreachableRecordedGitPath(error: unknown): string | null {
    let recorded: string | null = null;
    let absent = false;
    for (const link of errorChain(error)) {
        if (recorded === null && typeof link.recordedGitPath === "string" && link.recordedGitPath) {
            recorded = link.recordedGitPath;
        }
        if (typeof link.code === "string" && UNREACHABLE_PATH_CODES.includes(link.code)) absent = true;
    }
    return recorded !== null && absent ? recorded : null;
}

const UNREACHABLE_PATH_CODES: readonly string[] = ["ENOENT", "ENOTDIR"];

/**
 * The Git directory a `.git` FILE points at, or null when the file is unreadable or is not
 * a gitfile at all. Resolution matches Git's own: the recorded path is taken relative to the
 * directory holding the gitfile.
 */
function gitFileRecordedDirectory(gitPath: string): string | null {
    let content: string;
    try {
        content = readFileSync(gitPath, "utf-8").trim();
    } catch {
        return null;
    }
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) return null;
    const recorded = match[1].trim();
    if (!recorded) return null;
    return resolve(dirname(gitPath), recorded);
}

function nestedRepositoryCandidateIsSafe(
    parentRepository: string,
    candidateName: string,
    candidatePath: string,
    strict: boolean,
    allowRegisteredWorktrees: boolean,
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

const warnedUnreachableNestedRepositories = new Set<string>();

function warnBrokenWorktreeLink(candidatePath: string): void {
    // The scan runs more than once per invocation; one line per directory, not per scan.
    if (warnedUnreachableNestedRepositories.has(`broken-link:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`broken-link:${candidatePath}`);
    process.stderr.write(
        `[ccc] NOTE: Skipping nested Git repository ${terminalSafe(candidatePath)}: it is a linked\n`
        + "      worktree whose registration no longer points back to it. Your files are\n"
        + "      untouched; only the link is broken, and `git worktree repair` relinks it.\n"
        + "      Run `ccc @<branch>` from the source repository and ccc will offer to do it.\n",
    );
}


type PathContent = "absent" | "empty" | "unreadable" | "content" | "repository" | "broken-worktree";

// One rule for reading the path, used by both the decision to refuse and the sentence
// explaining it. It replaced two functions that classified the same errors differently.
//
// Be precise about what that did and did not fix: the duplicated LOGIC is gone, the duplicated
// READ is not. This is called once during the scan to decide registration and again when the
// refusal is worded, so a path that changes between them still yields a sentence describing a
// state it no longer has. That is cosmetic — the second call cannot un-register anything — but
// the comment here previously claimed a single observation, which was not true then either.
//
// `unreadable` is deliberately NOT folded into `absent`. The first version of this check caught
// every error and answered "nothing here", which is the errno-swallows-a-judgement mistake for
// the third time in this file, in the one place whose entire job is deciding whether there is
// something worth protecting: a directory readable only by another user — mode 0111 passes the
// existence check and fails the read — reported empty. Not knowing is the strongest reason to
// refuse, not a reason to proceed.
/**
 * Whether this directory is a linked worktree's checkout rather than a repository of its own.
 *
 * Decided from what the `.git` file records, not from whether that target resolves: a checkout
 * whose administrative directory is missing is still a linked worktree, and it is precisely
 * the case where saying otherwise would mislead.
 */
function isLinkedWorktreeCheckout(path: string): boolean {
    const gitPath = join(path, ".git");
    try {
        // Not load-bearing -- reading a directory fails below and reaches the same answer --
        // but it states the shape being looked for instead of leaning on that.
        if (!lstatSync(gitPath).isFile()) return false;
    } catch {
        return false;
    }
    const recorded = gitFileRecordedDirectory(gitPath);
    return recorded !== null && basename(dirname(recorded)) === "worktrees";
}

// Exported alongside the refusal it feeds: the classification is what decides which sentence
// an operator gets, and telling a broken worktree link apart from a repository of its own is
// the distinction that decides whether they are told to repair or to delete.
export function pathContent(path: string): PathContent {
    try {
        const entries = readdirSync(path);
        if (entries.length === 0) return "empty";
        // The listing already answers this, so distinguishing costs one comparison. It matters
        // because the refusal below called every non-empty path "a nested Git repository" —
        // false for the shape that actually blocked `ccc rm -f`, which is a tracked
        // submodule's path holding ordinary files and no `.git` at all.
        if (!entries.includes(".git")) return "content";
        // A linked worktree records its administrative directory in a `.git` FILE. The scan
        // has already told the operator when such a checkout's registration no longer points
        // back to it, and calling the same directory unmanaged two lines later contradicts
        // that: it is ccc's own worktree with a broken link, not a stranger's repository.
        return isLinkedWorktreeCheckout(path) ? "broken-worktree" : "repository";
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        return code === "ENOENT" ? "absent" : code === "ENOTDIR" ? "content" : "unreadable";
    }
}

// The whole sentence per state, because the fixed prefix was false on two of them: on an empty
// directory there is no repository and ccc DID inspect it — a successful read returning nothing
// is how that state is recognised — and on an unreadable one "could not inspect" is the one
// accurate description and was the only state not being told so. That is this file's own first
// rule, print a diagnosis only where its evidence exists, broken by a branch added to serve it.
// Only reached without `--force`. Every branch therefore ends by naming `-f`, which is the way
// through: a workspace removal takes what is inside it, and this message is the one chance the
// operator gets to know that before it happens.
// Exported for the branch-coverage test: the two assertions that pinned "-f" both landed on
// the `default` arm, so stripping it from `empty` and `content` left the suite green. A message
// that stops naming the way through is the whole safety story failing silently.
export function unmanagedPathRefusal(path: string, content: PathContent): string {
    const where = terminalSafe(path);
    const anyway = " — re-run with -f to delete it along with the workspace";
    switch (content) {
        case "empty":
            return `workspace holds an empty directory where a tracked submodule belongs: ${where}`
                + " — remove the directory yourself" + anyway;
        case "unreadable":
            // Its own tail, not the shared `anyway`. Everywhere else the two clauses are
            // ALTERNATIVES — keep it by moving it out, or delete it with -f. Here they are
            // sequential: -f refuses an unreadable directory, because `rm -rf` cannot
            // enumerate one, so appending "or re-run with -f" sends the operator to a command
            // that turns them straight back. That is the defect this whole family of fixes
            // opened on, one message further along.
            return `workspace holds a nested Git repository ccc could not read: ${where}`
                + " — make it readable to see what is in it,"
                + " then re-run with -f to delete it along with the workspace";
        case "content":
            return `workspace holds files where a tracked submodule belongs: ${where}`
                + " — move them out of the workspace to keep them" + anyway;
        case "broken-worktree":
            // Says what is knowable here and no more. This function is given a path, not the
            // repository the worktree belongs to, so it cannot tell one ccc made from a
            // stranger's -- but either way it is a linked worktree whose link is broken, not
            // an unmanaged repository. The old wording contradicted the NOTE printed moments
            // earlier and left -f as the only apparent way out, which deletes a checkout that
            // repairing would have kept.
            return `workspace holds a linked Git worktree whose registration is broken: ${where}`
                + " — your files are there and only the link is broken;"
                + " `git worktree repair` relinks it, and ccc offers to do that when the"
                + " worktree is its own — move it out of the workspace to keep it" + anyway;
        case "absent":
            // Not reachable from either veto — both guard with `existsSync` first — but this
            // function is exported and enumerable, and without this arm `absent` fell through
            // to `repository` and produced a byte-identical message claiming a repository is
            // at a path with nothing at it.
            return `nothing is at a tracked submodule's path: ${where}`
                + " — there is nothing here for ccc to keep or delete";
        default:
            return `workspace holds a nested Git repository ccc does not manage: ${where}`
                + " — move it out of the workspace to keep it" + anyway;
    }
}

function warnUnmanagedNestedRepository(candidatePath: string, protectedFromDeletion: boolean): void {
    // Keyed by kind as well as path. Sharing the key with the unreachable-metadata NOTE meant
    // whichever fired first silenced the other for that path forever, and the one that gets
    // dropped is the more useful of the two: the container-boundary explanation.
    if (warnedUnreachableNestedRepositories.has(`unmanaged:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`unmanaged:${candidatePath}`);
    // Same stream, same escaping and same dedup as the unreachable-metadata NOTE: the path
    // comes from the index and is chosen by whoever authored the repository.
    // The remedy is `ccc` itself, and specifically NOT `git submodule update --init`. That was
    // this NOTE's first advice and it was measured to make things worse: in a ccc workspace it
    // clones a plain submodule where a linked worktree belongs, after which ccc cannot open the
    // workspace at all ("Workspace tracked submodule is not a linked worktree") and there is no
    // way back. Running ccc against the workspace repairs it, which is what it was already
    // trying to do.
    process.stderr.write(
        `[ccc] NOTE: Tracked submodule ${terminalSafe(candidatePath)} is not initialized.\n`
        + (protectedFromDeletion
            // "will not delete it" was true when unmanaged meant undeletable. It stopped
            // being true when the owner decided a command that deletes a workspace deletes
            // the git inside it: under -f this exact path is deleted, and this NOTE is
            // printed by a scan that runs before removal and does not know the flag. Rather
            // than thread `force` through four scan call sites to fix a sentence, say the
            // thing that is true either way and names the flag that decides it.
            ? "      Continuing without it; ccc is not managing it, and `ccc rm` will not\n"
                + "      delete it unless you pass -f.\n"
            : "      Continuing without it; there is nothing at that path for ccc to manage.\n")
        + "      To have ccc set it up as a linked worktree, run `ccc @<branch>` from the source\n"
        + "      repository — that is the only invocation that repairs; plain `ccc` inside the\n"
        + "      workspace will keep printing this. If the directory already holds files, ccc\n"
        + "      asks before touching them.\n",
    );
}

// A repair that fails returns null, and the CLI's line for that is "failed to fix (content
// unchanged)" — true, and useless: it names no cause, so the operator cannot act and cannot
// even tell whether the cause is something they control. git already wrote the reason; this
// carries it instead of discarding it. Same channel as the NOTE above, for the same reason:
// console binds its stream once, so a test proving this reaches stderr would see nothing.
// A displaced registration is moved aside, never deleted — see settleStaleRegistration. The
// operator has to be told, because the only other party who could is the machine that cannot
// be reached: if that path comes back, its worktree will have lost its registration, and this
// line is the one record of where the contents went.
// Removal runs git against the QUARANTINED copy, so git's refusal names a path inside
// `.ccc-worktree-quarantine-*` — and the quarantine is rolled back before the operator reads
// the line. The one concrete noun in the sentence is therefore a path that does not exist by
// the time it is printed:
//
//     services/web: fatal: '…/.ccc-worktree-quarantine-6JLX1n/web' contains modified or
//                   untracked files, use --force to delete it
//
// while the operator's dirty files are at `<workspace>/services/web`. ccc knows that path —
// it is already prefixing the line with it. Only the quarantine token is substituted; git's
// sentence is otherwise passed through, because its wording is the accurate part.
const QUARANTINED_PATH_IN_MESSAGE =
    /'[^']*\.ccc-worktree-quarantine-[^']*'|"[^"]*\.ccc-worktree-quarantine-[^"]*"|\S*\.ccc-worktree-quarantine-\S*/g;

export function relayNestedRemovalError(
    name: string,
    operatorPath: string,
    error: unknown,
): string {
    const message = (error as Error)?.message ?? String(error);
    return `${name}: ${message.replace(QUARANTINED_PATH_IN_MESSAGE, (match) => {
        const quote = match.startsWith("'") || match.startsWith('"') ? match[0] : "";
        return `${quote}${operatorPath}${quote}`;
    })}`;
}

export function warnDisplacedWorktreeRegistration(recordedPath: string, quarantine: string): void {
    process.stderr.write(
        `[ccc] NOTE: A worktree registration recorded at ${terminalSafe(recordedPath)}\n`
        + "      held this branch, and that path cannot be reached from here. It was moved\n"
        + `      aside to ${terminalSafe(quarantine)} rather than deleted,\n`
        + "      because ccc cannot see whether a working tree is still using it.\n"
        // Said because this is the only place it can be said. The name is now free, so the
        // new worktree takes it, and the working tree at the recorded path — whose own `.git`
        // file still names that entry — resolves to the NEW worktree's index and HEAD. A
        // commit made there moves the branch and writes through this workspace's index. "It
        // was moved aside rather than deleted" reads as "deregistered, contents kept", which
        // is only half of what happened.
        // `git worktree repair` was this line's first advice and it is WRONG here, measured:
        // the premise of this whole path is that the source repository is the SAME directory
        // on both sides of the mount, so repair rewrites the one registration back to the
        // other side's path — un-repairing this workspace, aborting `ccc` again, and leaving
        // both working trees on one gitdir. The operator was stuck until they undid it by
        // hand. Do not name a command whose effect depends on a premise this message cannot
        // check; name the state and the artefact instead.
        + "      If that path comes back, its working tree resolves to THIS workspace's index\n"
        + "      and HEAD — a commit made there would write through them. Do not use it until\n"
        + "      one of the two working trees has been re-created. The directory above is the\n"
        + "      only copy of the other side's HEAD, index and reflog, and ccc will not\n"
        + "      reclaim it.\n",
    );
}

// Which line of git's stderr is the reason. Exported because the choice is the thing that
// was wrong twice, and a NOTE-level test cannot enumerate git's error shapes.
//
// `fatal:` first. Git's "missing but already registered worktree" error is two lines and
// the path is on the FIRST, so taking the last one printed the remedy list and dropped the
// only noun in the message.
//
// Then `error:`, because the last line can be a SUCCESS sentence. This is also fed
// `git checkout --force`'s stderr, and a partial checkout exits 1 like this:
//
//     error: unable to read sha1 file of a.txt (78981922…)
//     error: invalid object 100644 78981922… for 'a.txt'
//     Already on 'feature-x'
//
// so the last line told the operator the repair failed and that git's reason was
// "Already on 'feature-x'", discarding both lines naming the cause. That is the defect
// this NOTE exists to fix, one error shape over.
//
// The trailing semicolon goes because git's two-line message continues below it, and
// keeping it made the quoted sentence read as truncated output.
export function gitFailureReason(gitStderr: string): string | undefined {
    const lines = gitStderr
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    return (
        lines.find((line) => line.startsWith("fatal:"))
        ?? lines.find((line) => line.startsWith("error:"))
        ?? lines.pop()
    )?.replace(/;$/, "");
}

function warnWorktreeRepairFailure(destinationPath: string, gitStderr: string): void {
    const reason = gitFailureReason(gitStderr);
    process.stderr.write(
        `[ccc] NOTE: Could not recreate the worktree at ${terminalSafe(destinationPath)}.\n`
        + `      git said: ${reason ? terminalSafe(reason) : "nothing"}\n`
        + "      The directory was left exactly as it was.\n",
    );
}

function warnUnreachableNestedRepository(
    candidatePath: string,
    recorded: string,
    // Whether `ccc @<branch>` repairs this, and whether `ccc rm -f` deletes it. Both are true
    // in the unified layout and neither is in the multi-repo one, where `ccc @<branch>` dies
    // with a raw `Workspace repository '<name>' is not owned by its source repository` and
    // `ccc rm -f` refuses with the same. An earlier version of this NOTE asserted both
    // unconditionally, which is the fourth time in this task a claim was measured in one
    // layout and shipped for both — and the third of those is what put "run it in both
    // layouts before it ships" in the guide.
    managedLayout: boolean,
): void {
    // The scan runs more than once per invocation, and repeating the same line
    // teaches an operator to skim past it.
    if (warnedUnreachableNestedRepositories.has(`unreachable:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`unreachable:${candidatePath}`);
    // The container-boundary sentence is a diagnosis, and it is now the only case that
    // reaches here: the caller skips only when it has a recorded path that is not there.
    // There used to be a second branch for skips with no recorded path, which was how a
    // malformed-metadata failure got this diagnosis attached to it; narrowing the skip
    // removed those failures from this function rather than rewording them.
    // Written straight to the stream rather than through console.warn: console binds its
    // stream once, so a test that intercepts process.stderr.write to prove this line goes
    // to stderr would see nothing, and the channel would stop being pinned.
    process.stderr.write(
        `[ccc] NOTE: Skipping nested Git repository ${terminalSafe(candidatePath)}: its Git metadata\n`
        // "It is left as ordinary files" was true about the SCAN's decision and false about
        // the run: `ccc rm -f` prints this line and then deletes those files with the
        // workspace. That is the same defect as the sibling NOTE's "will not delete it",
        // fixed once already; this one was missed in that sweep and only became reachable
        // when the -f path stopped crashing and started deleting. Say what holds on both
        // sides of the flag.
        + `      names ${terminalSafe(recorded)}, which does not exist here. It is left as ordinary\n`
        + (managedLayout
            ? "      files — which `ccc rm -f` deletes along with the workspace, unless you repair\n"
                + "      it first by running `ccc @<branch>` from the source repository — the same\n"
                + "      invocation the sibling NOTE names, and the only one that repairs.\n"
            // Multi-repo: measured, `ccc @<branch>` raises `Workspace repository '<name>' is
            // not owned by its source repository` and `ccc rm -f` refuses with the same, so
            // neither claim above is true here. Say what the operator can actually do, which
            // is the remedy the ownership refusal already gives and which was verified to
            // terminate in this layout.
            // "in the source repository if it is one" is not filler. The arm is chosen by the
            // WORKSPACE's layout, and the ownership check that makes the two claims above true
            // or false branches on the SOURCE's — they agree in the ordinary layouts and come
            // apart in real ones, e.g. a workspace whose root `.git` was removed by a partial
            // removal while the source is unified and still holds the branch at its root.
            // Pruning only the nested repositories there leaves that registration, and the
            // next `ccc @<branch>` dies on it. This is the sentence ccc already ships in the
            // ownership refusal, and it terminates in both.
            : "      files. ccc cannot repair or delete this layout's nested repository while it\n"
                + "      cannot prove it owns it: move what you want to keep out of the workspace,\n"
                + "      delete the workspace directory yourself, then run `git worktree prune` in\n"
                + "      the source repository if it is one, and in each nested repository.\n")
        // The container boundary is the common cause, not the only one: a workspace that was
        // moved or renamed leaves the same unresolvable back-pointer with no container
        // anywhere near it, and an operator told "registered inside the container" about a
        // directory they dragged across their disk will go looking for a container.
        + "      Usually this is the container boundary — a worktree registered inside the\n"
        + "      container records a container path the host cannot resolve, and the reverse.\n"
        + "      A workspace that was moved or renamed leaves the same trace.\n",
    );
}

// Everything interpolated into the NOTE is repository-controlled: submodule names arrive
// from `git ls-files -z`, which is unquoted by design, and the recorded path is the content
// of a file. Printed raw, an ESC sequence in a submodule name rewrites the operator's
// screen and U+202E reverses the path they are reading — the decision this NOTE exists to
// inform. Git quotes such paths itself (core.quotePath); this line has to as well.
// Quoted by JSON.stringify first, then the characters it leaves raw are escaped. Escaping
// alone was not enough on either count: it did not escape the quote, so a submodule named
// `api": names "C:/innocent` closed the field and forged a second one; and it did not escape
// the backslash, so a directory literally named `svc\u001b[31m` rendered identically to a
// real ESC that had been escaped. JSON.stringify escapes quote, backslash, C0 and lone
// surrogates, and leaves everything below.
//
// The class is written as the four categories rather than as the characters I could name.
// Twice now — here and in the Hyper-V log redaction — enumerating remembered characters
// missed U+2028 and U+2029, which are Zl and Zp: not control characters, not format
// characters, and line terminators to a terminal all the same. Cc and Cf carry the ESC and
// BEL and the bidi overrides; Zl and Zp carry the two that keep being forgotten.
const TERMINAL_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

// A separate, non-global copy. `RegExp.test` on a `g` regex carries `lastIndex` between calls,
// and here that happens to cancel out — a true leads straight into `terminalSafe`, whose
// `replace` resets `lastIndex` to 0, and a false resets it itself. Measured: reusing the `g`
// regex passes every test. It is still not what this should read, because the property that
// saves it belongs to a different function and nothing states it there.
const TERMINAL_UNSAFE_PROBE = new RegExp(TERMINAL_UNSAFE.source, "u");

/**
 * The form to print inside a command the operator is meant to paste: unchanged when there is
 * nothing to escape, which is every ordinary path including a Windows one — JSON-quoting
 * `C:\Users\x` doubles its separators and what they paste is no longer the path. When the
 * value does carry something a terminal would act on, the quoted and escaped form is printed
 * instead: a command that cannot be pasted safely is better shown as data than emitted raw.
 */
export function terminalSafeLiteral(value: string): string {
    return TERMINAL_UNSAFE_PROBE.test(value) ? terminalSafe(value) : value;
}

// The bare-word set. `\` is NOT in it, which is a reversal: it was put there so an ordinary
// Windows path would stay unquoted, and that was measured backwards. Bare, a shell eats the
// separators — `C:\dev\proj` reaches git as `C:devproj`, and `C:\dev\proj\ worktree` escapes
// the SPACE, so git gets `-C "C:devproj worktree"` and runs `git prune`, the object-database
// GC, instead of `git worktree prune`. The only reason the suite ever passed is that every
// Windows path in its table happened to contain a space, so it took the quoted branch and the
// bare exception it was written for was never exercised. `%` IS in the set, after being taken
// out and put back: it went out for cmd's `%VAR%`, but that expands inside double quotes in
// cmd exactly as it does bare, so the removal changed which quotes are emitted and nothing
// else — measured in sh and bash, bare and quoted, all four readings identical. cmd is beyond
// the reach of every quoting form here, which is a fact about cmd rather than something this
// function can do anything about.
const SHELL_SAFE_BARE = /^[A-Za-z0-9_@%+=:,./-]+$/u;
// Double quotes are the form all three shells read alike, and they tame a space, `;`, `|`, `&`
// and `#` — measured. They do not tame everything, and this is the exact boundary, measured in
// bash: inside double quotes a backslash is still special before `$`, a backtick, `"` and
// another backslash, and at the end of the value it escapes the closing quote itself.
//   "C:\dev\proj"          -> C:\dev\proj          (fine — the ordinary Windows path)
//   "\\server\share\repo"  -> \server\share\repo   (one separator eaten — a UNC path)
//   "C:\dev\proj\"         -> unexpected EOF       (the whole pasted line fails to parse)
// So: an expander, a doubled backslash, or a trailing backslash means single quotes, where
// nothing is special at all. That costs cmd, which has no single-quote form, and the trade is
// deliberate: a path that does not run in cmd beats a path that runs something else in bash,
// or that silently becomes a different git subcommand.
const SHELL_NEEDS_SINGLE_QUOTES = /["$`]|\\{2}|\\$/u;

/**
 * One argument of a command the operator is meant to paste.
 *
 * A path with a space in it — `C:\Users\Kyeong Jae\catchy`, which is most Windows hosts —
 * printed bare produces `fatal: cannot change to '...Kyeong': No such file or directory`,
 * measured. That is the same defect as naming a command that does nothing: a remedy the
 * operator cannot run.
 *
 * Three forms, because no single one is right for all of it:
 *  - bare, for an ordinary path, which is nearly all of them;
 *  - double quotes for the rest, the one form bash, cmd and PowerShell read the same way;
 *  - single quotes when the value carries `$`, a backtick or a `"`, or ends in a backslash, because those are inert
 *    inside single quotes in bash, zsh and PowerShell. It costs cmd, which has no single-quote
 *    form — a trade taken deliberately: a path that does not run in cmd beats a path that runs
 *    something else in bash. These values reach us from a registry `gitdir` file, which is to
 *    say from the other side of the container boundary.
 *
 * What it does NOT do, stated because the previous comment here claimed otherwise: it cannot
 * make a value carrying a control character into a runnable command. Those get the escaped
 * display form, and that form is data — the caller must not present it as something to paste.
 */
export function pasteableArgument(value: string): string {
    if (TERMINAL_UNSAFE_PROBE.test(value)) return terminalSafe(value);
    if (SHELL_SAFE_BARE.test(value)) return value;
    // `'\''`: close the quote, an escaped literal quote, reopen. POSIX only — PowerShell wants
    // `''` for an embedded quote and reads this one as three fragments and a stray backslash.
    // The single-quote FORM is inert in PowerShell; this ESCAPE inside it is not, and saying
    // otherwise was a comment asserting a property the code does not have. Reachable only for a
    // value carrying a single quote AND an expander or a doubled backslash, so it is stated
    // rather than fixed: one emitted line cannot be correct in both shells at once, and POSIX
    // is where a pasted `git -C` line most often lands.
    if (SHELL_NEEDS_SINGLE_QUOTES.test(value)) {
        return `'${value.replace(/'/g, "'\\''")}'`;
    }
    return `"${value}"`;
}

function terminalSafe(value: string): string {
    return JSON.stringify(value).replace(TERMINAL_UNSAFE, (character) => {
        const code = character.codePointAt(0)!;
        // Astral code points need six digits and `\u{...}`; `\u` plus five digits is not an
        // escape any reader, human or machine, can parse back.
        return code > 0xffff
            ? `\\u{${code.toString(16)}}`
            : `\\u${code.toString(16).padStart(4, "0")}`;
    });
}

// One traversal, two questions. Nothing else in the repository walks `cause`, so there is
// no existing helper to reuse; the `seen` guard is cheap insurance rather than a response
// to a chain that can actually cycle today.
function* errorChain(error: unknown): Generator<Record<string, unknown>> {
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (current && typeof current === "object" && !seen.has(current)) {
        seen.add(current);
        yield current as Record<string, unknown>;
        current = (current as { cause?: unknown }).cause;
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
function scanUnifiedNestedRepositories(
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
        const trackedPathSet = new Set(trackedPaths);
        for (const entry of scanDirectory(currentRepository, options)) {
            if (!entry.isGitRepo) continue;
            if (!trackedPathSet.has(entry.name)) {
                const ignored = spawnSync(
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
            candidates.set(entry.name, entry);
        }

        for (const name of trackedPaths) {
            if (candidates.has(name)) continue;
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
            candidates.set(name, {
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

type NestedRepositoryIdentity = {
    directory: DirectoryIdentity;
    gitMetadata: DirectoryIdentity;
    gitFileContent: string | null;
    gitDirectory: DirectoryIdentity;
    commonDirectory: DirectoryIdentity;
    commonDirectoryFile: {
        identity: FileIdentity;
        content: string;
    } | null;
};

function captureNestedRepositoryIdentity(
    repositoryPath: string,
): NestedRepositoryIdentity {
    const gitMetadataPath = join(repositoryPath, ".git");
    const gitMetadata = capturePathIdentity(gitMetadataPath);
    const metadataObserved = lstatSync(gitMetadataPath);
    let gitFileContent: string | null = null;
    let gitDirectoryPath = gitMetadataPath;
    if (metadataObserved.isFile()) {
        gitFileContent = readFileSync(gitMetadataPath, "utf-8");
        const match = gitFileContent.trim().match(/^gitdir:\s*(.+)$/);
        if (!match) {
            throw new Error(`Nested Git repository metadata is invalid: ${repositoryPath}`);
        }
        gitDirectoryPath = resolve(repositoryPath, match[1].trim());
    }
    const gitDirectory = captureDirectoryIdentity(gitDirectoryPath);
    const commonDirectoryPath = join(gitDirectoryPath, "commondir");
    let commonDirectoryFile: NestedRepositoryIdentity["commonDirectoryFile"] = null;
    let resolvedCommonDirectory = gitDirectoryPath;
    if (pathExistsStrict(commonDirectoryPath)) {
        commonDirectoryFile = {
            identity: captureFileIdentity(commonDirectoryPath),
            content: readFileSync(commonDirectoryPath, "utf-8"),
        };
        const commonDirectoryValue = commonDirectoryFile.content.trim();
        if (!commonDirectoryValue) {
            throw new Error(`Nested Git repository common directory is invalid: ${repositoryPath}`);
        }
        resolvedCommonDirectory = resolve(gitDirectoryPath, commonDirectoryValue);
    }
    return {
        directory: captureDirectoryIdentity(repositoryPath),
        gitMetadata,
        gitFileContent,
        gitDirectory,
        commonDirectory: captureDirectoryIdentity(resolvedCommonDirectory),
        commonDirectoryFile,
    };
}

function assertNestedRepositoryIdentity(
    repositoryPath: string,
    identity: NestedRepositoryIdentity,
): void {
    assertDirectoryIdentity(repositoryPath, identity.directory);
    const gitMetadataPath = join(repositoryPath, ".git");
    assertPathIdentity(gitMetadataPath, identity.gitMetadata);
    let gitDirectoryPath = gitMetadataPath;
    if (identity.gitFileContent !== null) {
        const currentContent = readFileSync(gitMetadataPath, "utf-8");
        if (currentContent !== identity.gitFileContent) {
            throw new Error(`Nested Git repository metadata changed: ${repositoryPath}`);
        }
        const match = currentContent.trim().match(/^gitdir:\s*(.+)$/);
        if (!match) {
            throw new Error(`Nested Git repository metadata changed: ${repositoryPath}`);
        }
        gitDirectoryPath = resolve(repositoryPath, match[1].trim());
    }
    assertDirectoryIdentity(gitDirectoryPath, identity.gitDirectory);
    let resolvedCommonDirectory = gitDirectoryPath;
    if (identity.commonDirectoryFile) {
        const commonDirectoryPath = join(gitDirectoryPath, "commondir");
        assertFileIdentity(
            commonDirectoryPath,
            identity.commonDirectoryFile.identity,
        );
        const currentContent = readFileSync(commonDirectoryPath, "utf-8");
        if (currentContent !== identity.commonDirectoryFile.content) {
            throw new Error(`Nested Git repository common directory changed: ${repositoryPath}`);
        }
        resolvedCommonDirectory = resolve(gitDirectoryPath, currentContent.trim());
    } else if (pathExistsStrict(join(gitDirectoryPath, "commondir"))) {
        throw new Error(`Nested Git repository common directory changed: ${repositoryPath}`);
    }
    assertDirectoryIdentity(resolvedCommonDirectory, identity.commonDirectory);
}

const GIT_REPOSITORY_SELECTOR_ENVIRONMENT = [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_WORK_TREE",
] as const;

function withSanitizedGitRepositoryEnvironment<T>(operation: () => T): T {
    const previous = new Map<string, string | undefined>();
    for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        previous.set(key, process.env[key]);
        delete process.env[key];
    }
    try {
        return operation();
    } finally {
        for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
            const value = previous.get(key);
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

function pinnedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    const environment = sanitizedGitRepositoryEnvironment();
    environment.GIT_DIR = identity.gitDirectory.realpath;
    environment.GIT_WORK_TREE = identity.directory.realpath;
    environment.GIT_INDEX_FILE = join(identity.gitDirectory.realpath, "index");
    return environment;
}

function sanitizedGitRepositoryEnvironment(): NodeJS.ProcessEnv {
    const environment = { ...process.env };
    for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        delete environment[key];
    }
    return environment;
}

function withPinnedNestedRepository<T>(
    identity: NestedRepositoryIdentity,
    operation: () => T,
): T {
    const previous = new Map<string, string | undefined>();
    for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        previous.set(key, process.env[key]);
        delete process.env[key];
    }
    Object.assign(process.env, pinnedRepositoryEnvironment(identity));
    try {
        return operation();
    } finally {
        for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
            const value = previous.get(key);
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

function pinnedNestedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    return pinnedRepositoryEnvironment(identity);
}

function isolatedPinnedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    const pinned = pinnedRepositoryEnvironment(identity);
    const environment = { ...pinned };
    for (const key of Object.keys(environment)) {
        if (key.toUpperCase().startsWith("GIT_")) delete environment[key];
    }
    environment.GIT_DIR = pinned.GIT_DIR;
    environment.GIT_WORK_TREE = pinned.GIT_WORK_TREE;
    environment.GIT_INDEX_FILE = pinned.GIT_INDEX_FILE;
    return environment;
}

function isNestedTrackedGitlink(
    repositoryRoot: string,
    repositories: WorkspaceEntry[],
    entry: WorkspaceEntry,
): boolean {
    const parent = repositories
        .filter((candidate) => (
            candidate.name !== entry.name
            && entry.name.startsWith(`${candidate.name}/`)
        ))
        .sort((left, right) => right.name.length - left.name.length)[0];
    const ownerPath = parent?.path ?? repositoryRoot;
    const relativeName = parent
        ? entry.name.slice(parent.name.length + 1)
        : entry.name;
    return isTrackedGitlink(ownerPath, relativeName);
}

function ensureNestedWorktreeParent(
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

function assertNestedWorktreeDestinationFence(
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

/**
 * Check if a branch exists locally or on remote in a git repo.
 * Uses refs/heads/ and refs/remotes/origin/ to match only branches (not tags/commits).
 * Returns "local" | "remote" | "none"
 */
export function branchExistsInRepo(
    repoPath: string,
    branch: string,
    runner: typeof spawnSync = spawnSync,
): "local" | "remote" | "none" {
    const exactRefExists = (ref: string, description: string): boolean => {
        const result = runner(
            "git",
            ["show-ref", "--quiet", "--verify", "--", ref],
            { cwd: repoPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (!result.error && result.status === 0) return true;
        if (!result.error && result.status === 1) return false;
        const failure = result.error
            ? `spawn-${(result.error as NodeJS.ErrnoException).code || "error"}`
            : `exit-${String(result.status)}`;
        throw new Error(`Unable to inspect ${description} branch '${branch}' (${failure}).`);
    };

    // show-ref --verify uses a full ref and reports an absent ref as status 1
    // on every supported Git version, including Git for Windows.
    if (exactRefExists(`refs/heads/${branch}`, "local")) {
        return "local";
    }

    if (exactRefExists(`refs/remotes/origin/${branch}`, "remote")) {
        return "remote";
    }

    return "none";
}
function expectedFailedCreationBranchOid(
    repositoryPath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
): string {
    const sourceRef = action === "worktree-existing"
        ? `refs/heads/${branch}^{commit}`
        : action === "worktree-remote"
            ? `refs/remotes/origin/${branch}^{commit}`
            : "HEAD^{commit}";
    const resolved = spawnSync(
        "git",
        ["rev-parse", "--verify", sourceRef],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const oid = (resolved.stdout ?? "").trim();
    if (resolved.error || resolved.status !== 0 || !/^[a-f0-9]{40,64}$/i.test(oid)) {
        throw new Error(`Unable to snapshot branch creation source for '${branch}'.`);
    }
    return oid;
}

type BranchTrackingConfig = {
    remote: string[];
    merge: string[];
    rebase: string[];
};

type BranchCreationFence = {
    expectedOid: string;
    configBefore: BranchTrackingConfig;
    configAfter: BranchTrackingConfig;
};

function readBranchTrackingConfig(
    repositoryPath: string,
    branch: string,
    configFile?: string,
): BranchTrackingConfig {
    const readValues = (suffix: keyof BranchTrackingConfig): string[] => {
        const result = spawnSync(
            "git",
            [
                "config",
                ...(configFile ? ["--file", configFile] : ["--local"]),
                "--get-all",
                `branch.${branch}.${suffix}`,
            ],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (result.error || (result.status !== 0 && result.status !== 1)) {
            throw new Error(`Unable to inspect branch tracking configuration for '${branch}'.`);
        }
        if (result.status === 1) return [];
        return (result.stdout ?? "").replace(/\r?\n$/, "").split(/\r?\n/);
    };
    return {
        remote: readValues("remote"),
        merge: readValues("merge"),
        rebase: readValues("rebase"),
    };
}

function sameBranchTrackingConfig(
    left: BranchTrackingConfig,
    right: BranchTrackingConfig,
): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function replaceBranchTrackingConfig(
    repositoryPath: string,
    branch: string,
    expected: BranchTrackingConfig,
    replacement: BranchTrackingConfig,
    beforeCommit: () => void = () => {},
): void {
    const commonDirResult = spawnSync(
        "git",
        ["rev-parse", "--git-common-dir"],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (commonDirResult.error || commonDirResult.status !== 0) {
        throw new Error(`Unable to locate Git configuration for '${branch}'.`);
    }
    const commonDir = resolve(repositoryPath, (commonDirResult.stdout ?? "").trim());
    const commonDirIdentity = captureDirectoryIdentity(commonDir);
    const configPath = join(commonDir, "config");
    const configIdentity = capturePathIdentity(configPath);
    const assertExpected = (): void => {
        assertDirectoryIdentity(commonDir, commonDirIdentity);
        if (!sameBranchTrackingConfig(
            readBranchTrackingConfig(repositoryPath, branch, configPath),
            expected,
        )) {
            throw new Error(
                `Branch '${branch}' tracking configuration changed; preserving it.`,
            );
        }
    };
    assertExpected();
    assertPathIdentity(configPath, configIdentity);
    beforeCommit();
    // Git takes its own lock for each change. One that this process held would stay for ever if it were killed.
    const change = (allowed: readonly number[], ...args: string[]): void => {
        const changed = spawnSync("git", ["config", "--file", configPath, ...args], {
            cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        if (changed.error || !allowed.includes(changed.status ?? -1)) {
            throw new Error(`Failed to change the tracking configuration of branch '${branch}': ${
                gitFailureReason(changed.stderr ?? "") ?? changed.error?.message ?? "git gave no reason"}`);
        }
    };
    for (const suffix of ["remote", "merge", "rebase"] as const) {
        const key = `branch.${branch}.${suffix}`, values = replacement[suffix];
        if (values.length === expected[suffix].length && values.every((value, index) => value === expected[suffix][index])) continue;
        // 5: there is none.
        change([0, 5], "--unset-all", key);
        for (const value of values) change([0], "--add", key, value);
    }
}

function rollbackFailedCreatedBranch(
    repositoryPath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
    fence: BranchCreationFence | null,
): void {
    if (action === "worktree-existing") return;
    if (!fence) {
        throw new Error(`Missing branch ownership snapshot for '${branch}'.`);
    }
    const { expectedOid } = fence;
    const ref = `refs/heads/${branch}`;
    const current = spawnSync(
        "git",
        ["rev-parse", "--verify", "--quiet", ref],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (current.error || current.status === null) {
        throw new Error(`Unable to inspect branch '${branch}' during rollback.`);
    }
    if (current.status === 1) {
        replaceBranchTrackingConfig(
            repositoryPath,
            branch,
            fence.configAfter,
            fence.configBefore,
        );
        return;
    }
    if (current.status !== 0) {
        throw new Error(`Unable to inspect branch '${branch}' during rollback.`);
    }
    const currentOid = (current.stdout ?? "").trim();
    if (currentOid !== expectedOid) {
        throw new Error(
            `Branch '${branch}' changed during failed creation; preserving ref ${currentOid || "<unknown>"}.`,
        );
    }
    replaceBranchTrackingConfig(
        repositoryPath,
        branch,
        fence.configAfter,
        fence.configBefore,
        () => {
            const removed = spawnSync(
                "git",
                ["update-ref", "-d", ref, expectedOid],
                { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
            );
            const remaining = spawnSync(
                "git",
                ["rev-parse", "--verify", "--quiet", ref],
                { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
            );
            if (removed.error || removed.status !== 0
                || remaining.error || remaining.status !== 1) {
                throw new Error(`Failed to roll back branch '${branch}' by exact ref identity.`);
            }
        },
    );
}

function registeredWorktreePath(
    repositoryPath: string,
    worktreePath: string,
): boolean {
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect worktree registry for rollback: ${repositoryPath}`);
    }
    return listed.some(({ path }) => sameObservedPath(path, worktreePath));
}

type WorktreeRegistrationFence = {
    destinationIdentity: DirectoryIdentity;
    managementIdentity: DirectoryIdentity;
    worktreeGitFileIdentity: FileIdentity;
    managementGitdirIdentity: FileIdentity;
    managementHeadIdentity: FileIdentity;
    expectedOid: string;
    expectedRef: string;
};

type MissingWorktreeRegistrationFence = {
    managementIdentity: DirectoryIdentity;
    managementGitdirIdentity: FileIdentity;
    managementHeadIdentity: FileIdentity;
    expectedOid: string;
    expectedRef: string;
};

type QuarantinedMissingWorktreeRegistration = {
    fence: MissingWorktreeRegistrationFence;
    location: QuarantineLocation;
    parentIdentity: DirectoryIdentity;
    tree: CapturedDirectoryTree;
};

function requireWorktreeRegistrationFence(
    fence: WorktreeRegistrationFence | null,
    worktreePath: string,
): WorktreeRegistrationFence {
    if (!fence) {
        throw new Error(`Missing worktree registration ownership fence: ${worktreePath}`);
    }
    return fence;
}

function captureWorktreeManagementIdentity(
    worktreePath: string,
): DirectoryIdentity {
    const content = readFileSync(join(worktreePath, ".git"), "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) {
        throw new Error(`Worktree registration metadata is invalid: ${worktreePath}`);
    }
    return captureDirectoryIdentity(resolve(worktreePath, match[1].trim()));
}

function managementGitdirBackpointer(managementGitdir: string): string {
    const recorded = readFileSync(managementGitdir, "utf-8").trim();
    return isAbsolute(recorded) ? recorded : resolve(dirname(managementGitdir), recorded);
}

function worktreeManagementBackpointersMatch(
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): boolean {
    try {
        assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
        const gitFile = join(worktreePath, ".git");
        assertFileIdentity(gitFile, fence.worktreeGitFileIdentity);
        const content = readFileSync(gitFile, "utf-8").trim();
        const match = content.match(/^gitdir:\s*(.+)$/);
        if (!match) return false;
        const resolvedManagement = resolve(worktreePath, match[1].trim());
        assertDirectoryIdentity(resolvedManagement, fence.managementIdentity);
        const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
        const managementHead = join(fence.managementIdentity.realpath, "HEAD");
        assertFileIdentity(managementGitdir, fence.managementGitdirIdentity);
        assertFileIdentity(managementHead, fence.managementHeadIdentity);
        const registeredGitFile = managementGitdirBackpointer(managementGitdir);
        if (!sameObservedPath(registeredGitFile, gitFile)
            || !managedHeadIs(fence.managementIdentity.realpath, fence.expectedRef, fence.expectedOid)) {
            return false;
        }
        assertFileIdentity(gitFile, fence.worktreeGitFileIdentity);
        assertFileIdentity(managementGitdir, fence.managementGitdirIdentity);
        assertFileIdentity(managementHead, fence.managementHeadIdentity);
        assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
        assertDirectoryIdentity(resolvedManagement, fence.managementIdentity);
        return true;
    } catch {
        return false;
    }
}

function assertWorktreeRegistrationFenceFileIdentities(
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): void {
    assertFileIdentity(join(worktreePath, ".git"), fence.worktreeGitFileIdentity);
    assertFileIdentity(
        join(fence.managementIdentity.realpath, "gitdir"),
        fence.managementGitdirIdentity,
    );
    assertFileIdentity(
        join(fence.managementIdentity.realpath, "HEAD"),
        fence.managementHeadIdentity,
    );
    assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
}

function refreshWorktreeRegistrationFenceFileIdentities(
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): WorktreeRegistrationFence {
    assertDirectoryIdentity(worktreePath, fence.destinationIdentity);
    assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
    const gitFile = join(worktreePath, ".git");
    const content = readFileSync(gitFile, "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) {
        throw new Error(`Worktree registration metadata is invalid: ${worktreePath}`);
    }
    assertDirectoryIdentity(
        resolve(worktreePath, match[1].trim()),
        fence.managementIdentity,
    );
    const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
    const managementHead = join(fence.managementIdentity.realpath, "HEAD");
    if (!sameObservedPath(
        managementGitdirBackpointer(managementGitdir),
        gitFile,
    ) || !managedHeadIs(fence.managementIdentity.realpath, fence.expectedRef, fence.expectedOid)) {
        throw new Error(`Worktree registration backpointer changed: ${worktreePath}`);
    }
    const refreshed = {
        ...fence,
        worktreeGitFileIdentity: captureFileIdentity(gitFile),
        managementGitdirIdentity: captureFileIdentity(managementGitdir),
        managementHeadIdentity: captureFileIdentity(managementHead),
    };
    if (!worktreeManagementBackpointersMatch(worktreePath, refreshed)) {
        throw new Error(`Worktree registration changed while refreshing metadata: ${worktreePath}`);
    }
    return refreshed;
}

function refreshMissingWorktreeRegistrationFenceFileIdentities(
    repositoryPath: string,
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): WorktreeRegistrationFence {
    const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
    const managementHead = join(fence.managementIdentity.realpath, "HEAD");
    assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
    if (!sameObservedPath(
        managementGitdirBackpointer(managementGitdir),
        join(worktreePath, ".git"),
    ) || !managedHeadIs(fence.managementIdentity.realpath, fence.expectedRef, fence.expectedOid)) {
        throw new Error(`Missing worktree registration backpointer changed: ${worktreePath}`);
    }
    const refreshed = {
        ...fence,
        managementGitdirIdentity: captureFileIdentity(managementGitdir),
        managementHeadIdentity: captureFileIdentity(managementHead),
    };
    if (!missingWorktreeManagementMatches(repositoryPath, worktreePath, refreshed)) {
        throw new Error(`Missing worktree registration changed: ${worktreePath}`);
    }
    return refreshed;
}

function missingWorktreeManagementMatches(
    repositoryPath: string,
    worktreePath: string,
    fence: MissingWorktreeRegistrationFence,
): boolean {
    try {
        assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
        const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
        const managementHead = join(fence.managementIdentity.realpath, "HEAD");
        assertFileIdentity(managementGitdir, fence.managementGitdirIdentity);
        assertFileIdentity(managementHead, fence.managementHeadIdentity);
        const registeredGitFile = managementGitdirBackpointer(managementGitdir);
        if (!sameObservedPath(registeredGitFile, join(worktreePath, ".git"))
            || !managedHeadIs(fence.managementIdentity.realpath, fence.expectedRef, fence.expectedOid)) {
            return false;
        }
        const branchHead = spawnSync(
            "git",
            ["rev-parse", "--verify", "--quiet", `${fence.expectedRef === "HEAD" ? fence.expectedOid : fence.expectedRef}^{commit}`],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (branchHead.error || branchHead.status !== 0
            || (branchHead.stdout ?? "").trim() !== fence.expectedOid) {
            return false;
        }
        const common = spawnSync(
            "git",
            ["rev-parse", "--git-common-dir"],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (common.error || common.status !== 0) return false;
        const managementRoot = join(
            resolve(repositoryPath, (common.stdout ?? "").trim()),
            "worktrees",
        );
        const matches = readdirSync(managementRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
            .map((entry) => join(managementRoot, entry.name))
            .filter((candidate) => {
                try {
                    return sameObservedPath(
                        managementGitdirBackpointer(join(candidate, "gitdir")),
                        join(worktreePath, ".git"),
                    );
                } catch {
                    return false;
                }
            });
        if (matches.length !== 1) return false;
        assertDirectoryIdentity(matches[0], fence.managementIdentity);
        const registryMatches = worktreeRegistryEntryMatches(
            repositoryPath,
            worktreePath,
            fence.expectedRef,
            fence.expectedOid,
        );
        assertFileIdentity(managementGitdir, fence.managementGitdirIdentity);
        assertFileIdentity(managementHead, fence.managementHeadIdentity);
        assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
        return registryMatches;
    } catch {
        return false;
    }
}

function captureExistingWorktreeRegistrationFence(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    expectedDestinationIdentity?: DirectoryIdentity,
    allowDetached = false,
): WorktreeRegistrationFence {
    const destinationIdentity = captureDirectoryIdentity(worktreePath);
    if (expectedDestinationIdentity) {
        assertDirectoryIdentity(worktreePath, expectedDestinationIdentity);
    }
    const head = spawnSync(
        "git",
        ["rev-parse", "--verify", "HEAD^{commit}"],
        { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (head.error || head.status !== 0) {
        throw new Error(`Unable to capture worktree HEAD ownership: ${worktreePath}`);
    }
    const managementIdentity = captureWorktreeManagementIdentity(worktreePath);
    const fence: WorktreeRegistrationFence = {
        destinationIdentity,
        managementIdentity,
        worktreeGitFileIdentity: captureFileIdentity(join(worktreePath, ".git")),
        managementGitdirIdentity: captureFileIdentity(join(managementIdentity.realpath, "gitdir")),
        managementHeadIdentity: captureFileIdentity(join(managementIdentity.realpath, "HEAD")),
        expectedOid: (head.stdout ?? "").trim(),
        expectedRef: allowDetached && currentRef(spawnSync("git", currentRefArguments, {
            cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        })) === "HEAD" ? "HEAD" : `refs/heads/${branch}`,
    };
    if (!worktreeRegistrationMatches(
        repositoryPath,
        worktreePath,
        branch,
        fence.expectedOid,
        fence,
    )) {
        throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
    }
    return fence;
}

// Which registration is standing in the way of recreating this worktree.
//
// Usually it is the one recorded against the destination itself, and the caller falls back
// to that. It is not when the workspace was created on the other side of the container
// boundary: the source repository then holds a registration for THIS branch recorded against
// a path that exists only in the container, and `git worktree add` refuses with
//
//     fatal: '<branch>' is already used by worktree at '/project/<workspace>/<repo>'
//
// Git itself calls that entry prunable ("gitdir file points to non-existent location").
// Without this, repair returned null on every attempt and the CLI said only "failed to fix
// (content unchanged)", so the operator had no way to learn that a registration was the
// obstacle, let alone which one.
/**
 * Repositories that still hold `branch` through a registration recorded at a path nothing
 * here can reach — after the workspace that path belonged to has been removed.
 *
 * `ccc rm -f` said "Workspace removed." and left exactly this, silently: the next
 * `ccc @<branch>` then died with `fatal: '<branch>' is already used by worktree at
 * '/project/…'`, whose only noun is a path on the other side of the container boundary and
 * which names no remedy. Three commands from ccc's own output, and `git worktree prune` in
 * the named repository is the whole fix.
 *
 * Best effort by construction: this runs after a successful removal and must never turn one
 * into a failure, so every step that can throw is contained.
 */
// `lockedPaths` because `git worktree unlock` takes the worktree PATH — measured, without
// one it exits 129 with a usage line. Naming only the repository sent the most-stuck
// operator to a usage error, which is the same shape as sending them to a command that does
// nothing; that was the defect the locked branch was added to avoid.
export type StrandedBranchRegistration = {
    repository: string;
    lockedPaths: string[];
};

export function strandedBranchRegistrations(
    sourcePath: string,
    branch: string,
): StrandedBranchRegistration[] {
    const resolved = resolve(sourcePath);
    const repositories = [resolved];
    try {
        const entries = hasGitMetadata(resolved)
            ? scanUnifiedNestedRepositories(resolved, {
                strict: false,
                allowRegisteredWorktrees: true,
                openingExistingWorkspace: true,
            })
            : scanDirectory(resolved, { strict: false });
        for (const entry of entries) if (entry.isGitRepo) repositories.push(entry.path);
    } catch {
        // The root alone is still worth checking.
    }
    const stranded: StrandedBranchRegistration[] = [];
    // Keyed by REGISTRY, not by directory. The scan runs with allowRegisteredWorktrees, so a
    // worktree of the source that lives inside the source is listed as its own repository
    // while sharing the source's registry — one registration, reported twice, and the second
    // command in the emitted block then fails with `is not a working tree` because the first
    // already cleared it. Under `sh -e` that aborts the rest of the block, so the duplicate
    // does not merely look untidy: it stops the remedy halfway.
    const registries = new Set<string>();
    for (const repository of repositories) {
        try {
            if (!pathExistsStrict(join(repository, ".git"))) continue;
            // `--git-common-dir` is the registry a worktree shares with its source; `--git-dir`
            // is per-worktree and would not collapse them. Plain, not `--path-format=absolute`:
            // that flag landed in git 2.31 and Debian 11 ships 2.30.2, where the probe would
            // exit non-zero, the key would be empty, and the dedupe would silently turn itself
            // off — on the HOST, which is where this runs, not in the container. git answers
            // `.git` relative from a repository root and an absolute path from a linked
            // worktree; resolving against the repository normalises both, on every version.
            const registry = spawnSync(
                "git",
                ["rev-parse", "--git-common-dir"],
                { cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
            );
            const answer = registry.status === 0 ? (registry.stdout ?? "").trim() : "";
            const key = answer === "" ? "" : resolve(repository, answer);
            // No key means git could not answer, and a repository we cannot identify is one we
            // must not silently drop — report it and let the operator see the duplicate rather
            // than lose a registration to a failed probe.
            if (key !== "") {
                if (registries.has(key)) continue;
                registries.add(key);
            }
            // Every holder, with no policy applied. This advises; it displaces nothing. Both of
            // displacement's rules were wrong here and both went the same way — a locked
            // entry is where the operator is MOST stuck, since `prune` will not clear it, and
            // two holders means there is MORE to clean up, not less. Inheriting either made
            // `ccc rm -f` print "Workspace removed." and nothing else.
            const held = registrationsHoldingBranch(repository, branch);
            if (held.length === 0) continue;
            // One line per REPOSITORY, because that is what the operator runs the command in.
            // Locked if ANY of its holders is: prune clears the rest and stops at that one, so
            // the remedy has to be the stronger of the two.
            stranded.push({
                repository,
                lockedPaths: held.filter((entry) => entry.locked).map((entry) => entry.path),
            });
        } catch {
            // A repository we cannot inspect is one we cannot advise about.
        }
    }
    return stranded;
}

type UnreachableRegistration = { path: string; locked: boolean };

/**
 * Every registration in `repositoryPath` that holds `branch` through a path nothing here can
 * reach. No policy: this reports what git's registry says, and each caller applies its own.
 *
 * Split out because two callers wanted opposite things from the same function and the
 * shared version carried DISPLACEMENT's rules — skip locked entries, refuse when there is
 * more than one. Both are right for choosing an entry to move aside and both are wrong for a
 * read-only advisory, which went silent in exactly the states with the most to clean up. The
 * first divergence was patched with a boolean parameter; the second arrived the same way,
 * which is what a parameter on a policy question buys you.
 */
function registrationsHoldingBranch(
    repositoryPath: string,
    branch: string,
): UnreachableRegistration[] {
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect worktree registrations: ${repositoryPath}`);
    }
    // Anything other than a clean absence counts as reachable. Displacement decides whether to
    // move someone's registry entry on this, so every ambiguity falls on the side of leaving
    // it alone — an EACCES on the recorded path means we cannot see it, not that it is gone.
    const observable = (path: string): boolean => {
        try {
            lstatSync(path);
            return true;
        } catch (error) {
            return !["ENOENT", "ENOTDIR"].includes(
                (error as NodeJS.ErrnoException).code ?? "",
            );
        }
    };
    return listed
        .filter((record) => record.branch === `refs/heads/${branch}` && !observable(record.path))
        .map(({ path, locked }) => ({ path, locked: locked !== undefined }));
}

/**
 * The one registration `fixBrokenWorktree` may move aside, or null if there is none it may.
 *
 * Three rules, all of them displacement's alone:
 *
 * - The destination's own entry is that caller's other case, handled by the fence with the
 *   checks it already carries.
 * - A `locked` entry is never displaced. Git's manual names this exact case — a worktree "on
 *   a portable device or network share which is not always mounted" — and an unmounted volume
 *   answers ENOENT identically to a container path. Honouring the lock is the contract this
 *   can defend: it does what `git worktree prune` would do, and stops where prune stops.
 * - More than one candidate is a refusal. `git worktree add --force` DOES put a second
 *   worktree on a branch — measured against git 2.43.0, and an earlier comment here claimed
 *   otherwise and used the claim as a safety argument — so a second holder is not proof of
 *   corruption, it is proof that this cannot tell which to displace.
 *
 *   The OUTCOME is identical either way — null, every registration rolled back — so what
 *   this rule changes is the git error the operator is shown: refusing displaces nothing and
 *   git names a rival that is holding the branch, while displacing one anyway leaves git
 *   complaining that the destination is registered, which says nothing about the rivals.
 *   That is the difference between "here is what is holding your branch" and "this path is
 *   registered". Pinned by a fixture with THREE unreachable holders, because the
 *   destination's own registration is filtered out before the count and two leave only one
 *   candidate — with two, the rule is never reached and any assertion against it passes.
 *
 *   The destination filter is pinned by the same fixture one rival fewer, with the two
 *   needles read in the other direction: two holders leave one candidate, ccc displaces the
 *   rival, and git then refuses on the destination's own entry. Without the filter there are
 *   two candidates, ambiguity fires, ccc displaces the destination's entry, and git names the
 *   rival instead. One fixture family, one pair of needles, both rules.
 */
function registrationToDisplace(
    repositoryPath: string,
    destinationPath: string,
    branch: string,
): UnreachableRegistration | null {
    const candidates = registrationsHoldingBranch(repositoryPath, branch)
        .filter((holder) => !sameObservedPath(holder.path, destinationPath))
        .filter((holder) => !holder.locked);
    return candidates.length === 1 ? candidates[0] : null;
}

function captureMissingWorktreeRegistrationFence(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
): MissingWorktreeRegistrationFence | null {
    const expectedRef = `refs/heads/${branch}`;
    const listed = listWorktrees({ cwd: repositoryPath });
    if (!listed) {
        throw new Error(`Unable to inspect stale worktree registration: ${worktreePath}`);
    }
    const records = listed.filter(({ path }) => sameObservedPath(path, worktreePath));
    if (records.length === 0) return null;
    if (records.length !== 1) {
        throw new Error(`Ambiguous stale worktree registration: ${worktreePath}`);
    }
    const [{ head: expectedOid, branch: registeredBranch, locked }] = records;
    if (locked !== undefined) {
        throw new Error(`Stale worktree registration is locked: ${worktreePath}`);
    }
    if (registeredBranch !== expectedRef || !expectedOid) {
        throw new Error(`Stale worktree registration belongs to another branch: ${worktreePath}`);
    }
    const branchHead = spawnSync(
        "git",
        ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (branchHead.error || branchHead.status !== 0
        || (branchHead.stdout ?? "").trim() !== expectedOid) {
        throw new Error(`Stale worktree branch ownership changed: ${worktreePath}`);
    }
    const common = spawnSync(
        "git",
        ["rev-parse", "--git-common-dir"],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (common.error || common.status !== 0) {
        throw new Error(`Unable to inspect worktree management root: ${repositoryPath}`);
    }
    const commonDirectory = resolve(repositoryPath, (common.stdout ?? "").trim());
    const commonIdentity = captureDirectoryIdentity(commonDirectory);
    const managementRoot = join(commonDirectory, "worktrees");
    const managementRootIdentity = captureDirectoryIdentity(managementRoot);
    const matches: DirectoryIdentity[] = [];
    for (const entry of readdirSync(managementRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const candidate = join(managementRoot, entry.name);
        const gitdirPath = join(candidate, "gitdir");
        try {
            const registeredGitFile = managementGitdirBackpointer(gitdirPath);
            if (sameObservedPath(registeredGitFile, join(worktreePath, ".git"))) {
                matches.push(captureDirectoryIdentity(candidate));
            }
        } catch {
            // A malformed unrelated registration cannot own this exact path.
        }
    }
    assertDirectoryIdentity(commonDirectory, commonIdentity);
    assertDirectoryIdentity(managementRoot, managementRootIdentity);
    if (matches.length !== 1) {
        throw new Error(`Unable to prove stale worktree management ownership: ${worktreePath}`);
    }
    const fence = {
        managementIdentity: matches[0],
        managementGitdirIdentity: captureFileIdentity(join(matches[0].realpath, "gitdir")),
        managementHeadIdentity: captureFileIdentity(join(matches[0].realpath, "HEAD")),
        expectedOid,
        expectedRef,
    };
    if (!missingWorktreeManagementMatches(repositoryPath, worktreePath, fence)) {
        throw new Error(`Stale worktree registration changed during inspection: ${worktreePath}`);
    }
    return fence;
}

function quarantineMissingWorktreeRegistration(
    repositoryPath: string,
    worktreePath: string,
    fence: MissingWorktreeRegistrationFence,
    requireMissingDestination = false,
    /** The working tree whose repair needs its place. */
    checkout = worktreePath,
): QuarantinedMissingWorktreeRegistration {
    const recordedPath = dirname(managementGitdirBackpointer(
        join(fence.managementIdentity.realpath, "gitdir"),
    ));
    const assertSafeToMove = (managementPath: string): void => {
        if (pathExistsStrict(join(managementPath, "locked"))) {
            throw new Error(`Stale worktree registration is locked: ${worktreePath}`);
        }
        if (requireMissingDestination
            && (pathExistsStrict(worktreePath) || pathExistsStrict(recordedPath))) {
            throw new Error(`Stale worktree destination reappeared: ${worktreePath}`);
        }
    };
    assertSafeToMove(fence.managementIdentity.realpath);
    if (!missingWorktreeManagementMatches(repositoryPath, worktreePath, fence)) {
        throw new Error(`Stale worktree registration changed before deletion: ${worktreePath}`);
    }
    const parentIdentity = captureDirectoryIdentity(
        dirname(fence.managementIdentity.realpath),
    );
    const tree = captureDirectoryTree(fence.managementIdentity.realpath);
    // NOT `dirname(management)`. That is `.git/worktrees`, the directory git enumerates as
    // its worktree registry, and a quarantine there is deleted by `git worktree prune` —
    // unconditionally, because the expiry window only protects entries that HAVE a gitdir
    // file pointing somewhere missing, and a quarantine directory has none at its top level.
    // `git gc --auto` runs that prune on its own after ordinary commits. So the promise the
    // displaced-registration NOTE makes — moved aside, not deleted — expired on a schedule
    // the operator does not control and cannot see. One level up is the common git directory,
    // which git does not walk.
    const location = createPrivateQuarantine(
        fence.managementIdentity.realpath,
        dirname(dirname(fence.managementIdentity.realpath)),
        { checkout: resolve(checkout), ...(sameObservedPath(checkout, worktreePath) ? {} : { foreign: true }) },
    );
    let renamed = false;
    try {
        if (!missingWorktreeManagementMatches(repositoryPath, worktreePath, fence)) {
            throw new Error(`Stale worktree registration changed before quarantine: ${worktreePath}`);
        }
        assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
        assertFileIdentity(
            join(fence.managementIdentity.realpath, "gitdir"),
            fence.managementGitdirIdentity,
        );
        assertFileIdentity(
            join(fence.managementIdentity.realpath, "HEAD"),
            fence.managementHeadIdentity,
        );
        assertDirectoryIdentity(dirname(fence.managementIdentity.realpath), parentIdentity);
        assertSafeToMove(fence.managementIdentity.realpath);
        renameSync(fence.managementIdentity.realpath, location.path);
        renamed = true;
        assertQuarantinedIdentity(location.path, fence.managementIdentity, "directory");
        assertSafeToMove(location.path);
        if (registeredWorktreePath(repositoryPath, worktreePath)) {
            throw new Error(`Failed to remove stale worktree registration: ${worktreePath}`);
        }
        return {
            fence,
            location,
            parentIdentity,
            tree,
        };
    } catch (error) {
        if (renamed) {
            try {
                const restored = rollbackQuarantinedPath(
                    fence.managementIdentity.realpath,
                    location,
                    fence.managementIdentity,
                    parentIdentity,
                    "directory",
                );
                if (!restored) {
                    throw new Error(`Stale registration remains in quarantine: ${location.path}`);
                }
            } catch (rollbackError) {
                throw new Error(
                    `${(error as Error).message}; stale registration rollback failed at ${location.path}: ${(rollbackError as Error).message}`,
                    { cause: error },
                );
            }
        } else {
            removePrivateQuarantine(location);
        }
        throw error;
    }
}

function restoreQuarantinedMissingWorktreeRegistration(
    registration: QuarantinedMissingWorktreeRegistration,
): void {
    // Git removes `.git/worktrees` once its last entry goes, and quarantining the only
    // registration is exactly that — the caller runs `git worktree list` immediately after
    // the rename, which is enough to trigger it. While the quarantine lived INSIDE that
    // directory the question never arose, because it kept the directory non-empty; moving the
    // quarantine out from under `git worktree prune` moved it into this one instead.
    //
    // Recreating is not a swap this fence needs to detect: it happens only when lstat says
    // there is nothing at the path at all, so there is nothing that could have been swapped.
    // A symlink planted there counts as existing, so this does not run and the identity
    // assertion below still refuses it.
    const managementParent = dirname(registration.fence.managementIdentity.realpath);
    let parentIdentity = registration.parentIdentity;
    if (!pathExistsStrict(managementParent)) {
        mkdirSync(managementParent, { recursive: true });
        parentIdentity = captureDirectoryIdentity(managementParent);
    }
    const restored = rollbackQuarantinedPath(
        registration.fence.managementIdentity.realpath,
        registration.location,
        registration.fence.managementIdentity,
        parentIdentity,
        "directory",
    );
    if (!restored) {
        throw new Error("Failed to restore stale worktree registration.");
    }
}

type CapturedDirectoryTree = {
    identity: DirectoryIdentity;
    files: Array<{ name: string; identity: FileIdentity; written: string }>;
    directories: Array<{ name: string; tree: CapturedDirectoryTree }>;
};

/** Shows whether a file was written to, without reading it: a registration can hold whole submodules. */
function lastWrite(path: string): string {
    const { size, mtimeNs } = lstatSync(path, { bigint: true });
    return `${size}:${mtimeNs}`;
}

function captureDirectoryTree(path: string, depth = 0): CapturedDirectoryTree {
    if (depth > 100) {
        throw new Error(`Worktree registration metadata is too deeply nested: ${path}`);
    }
    const identity = captureDirectoryIdentity(path);
    const files: CapturedDirectoryTree["files"] = [];
    const directories: CapturedDirectoryTree["directories"] = [];
    const entries = readdirSync(path, { withFileTypes: true });
    for (const entry of entries) {
        const entryPath = join(path, entry.name);
        if (entry.isSymbolicLink()) {
            throw new Error(`Worktree registration metadata contains a symbolic link: ${entryPath}`);
        }
        if (entry.isFile()) {
            const fileIdentity = captureFileIdentity(entryPath);
            const written = lastWrite(entryPath);
            assertFileIdentity(entryPath, fileIdentity);
            files.push({ name: entry.name, identity: fileIdentity, written });
            continue;
        }
        if (entry.isDirectory()) {
            directories.push({
                name: entry.name,
                tree: captureDirectoryTree(entryPath, depth + 1),
            });
            continue;
        }
        throw new Error(`Worktree registration metadata contains an invalid entry: ${entryPath}`);
    }
    assertDirectoryIdentity(path, identity);
    const expectedNames = entries.map(({ name }) => name).sort();
    const finalNames = readdirSync(path).sort();
    if (finalNames.length !== expectedNames.length
        || finalNames.some((name, index) => name !== expectedNames[index])) {
        throw new Error(`Worktree registration metadata changed during capture: ${path}`);
    }
    return { identity, files, directories };
}

function assertRelocatedDirectoryIdentity(
    path: string,
    expected: DirectoryIdentity,
): void {
    const observed = lstatSync(path, { bigint: true });
    if (!observed.isDirectory() || observed.isSymbolicLink()
        || observed.dev.toString() !== expected.dev
        || observed.ino.toString() !== expected.ino) {
        throw new Error(`Worktree registration directory identity changed: ${path}`);
    }
}

function assertCapturedDirectoryTree(
    path: string,
    tree: CapturedDirectoryTree,
    ignoredRootFiles: ReadonlySet<string> = new Set(),
    depth = 0,
): void {
    assertRelocatedDirectoryIdentity(path, tree.identity);
    const expectedNames = [
        ...tree.files.map(({ name }) => name),
        ...tree.directories.map(({ name }) => name),
    ].sort();
    const observedNames = readdirSync(path).sort();
    if (observedNames.length !== expectedNames.length
        || observedNames.some((name, index) => name !== expectedNames[index])) {
        throw new Error(`Worktree registration metadata changed before deletion: ${path}`);
    }
    for (const file of tree.files) {
        if (depth === 0 && ignoredRootFiles.has(file.name)) continue;
        const filePath = join(path, file.name);
        assertFileIdentity(filePath, file.identity);
        if (lastWrite(filePath) !== file.written) {
            throw new Error(`Worktree registration metadata content changed: ${filePath}`);
        }
    }
    for (const child of tree.directories) {
        assertCapturedDirectoryTree(
            join(path, child.name),
            child.tree,
            ignoredRootFiles,
            depth + 1,
        );
    }
}

function removeCapturedDirectoryTree(
    path: string,
    tree: CapturedDirectoryTree,
): void {
    const remove = (directory: string, captured: CapturedDirectoryTree): void => {
        assertRelocatedDirectoryIdentity(directory, captured.identity);
        for (const file of captured.files) {
            const filePath = join(directory, file.name);
            assertFileIdentity(filePath, file.identity);
            if (lastWrite(filePath) !== file.written) {
                throw new Error(`Worktree registration metadata content changed: ${filePath}`);
            }
            const tombstone = join(
                directory,
                `.ccc-delete-${randomBytes(16).toString("hex")}`,
            );
            renameSync(filePath, tombstone);
            assertFileIdentity(tombstone, file.identity);
            if (lastWrite(tombstone) !== file.written) {
                throw new Error(`Worktree registration metadata content changed: ${tombstone}`);
            }
            unlinkSync(tombstone);
        }
        for (const child of captured.directories) {
            remove(join(directory, child.name), child.tree);
        }
        assertRelocatedDirectoryIdentity(directory, captured.identity);
        if (readdirSync(directory).length !== 0) {
            throw new Error(`Worktree registration directory changed before deletion: ${directory}`);
        }
        const parent = dirname(directory);
        const parentIdentity = captureDirectoryIdentity(parent);
        const tombstone = join(
            parent,
            `.ccc-delete-${randomBytes(16).toString("hex")}`,
        );
        renameSync(directory, tombstone);
        assertDirectoryIdentity(parent, parentIdentity);
        assertRelocatedDirectoryIdentity(tombstone, captured.identity);
        if (readdirSync(tombstone).length !== 0) {
            throw new Error(`Worktree registration directory changed after quarantine: ${tombstone}`);
        }
        rmdirSync(tombstone);
    };
    assertCapturedDirectoryTree(path, tree);
    remove(path, tree);
}

function commitQuarantinedMissingWorktreeRegistration(
    registration: QuarantinedMissingWorktreeRegistration,
): void {
    assertDirectoryIdentity(
        registration.location.directory,
        registration.location.directoryIdentity,
    );
    assertQuarantinedIdentity(
        registration.location.path,
        registration.fence.managementIdentity,
        "directory",
    );
    registration.location.note.change({ state: "deleting" });
    removeCapturedDirectoryTree(registration.location.path, registration.tree);
    if (pathExistsStrict(registration.location.path)) {
        throw new Error("Failed to remove quarantined stale worktree registration.");
    }
    removePrivateQuarantine(registration.location);
}

function worktreeRegistryEntryMatches(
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

function worktreeRegistrationOwnershipMatches(
    repositoryPath: string,
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): boolean {
    try {
        assertDirectoryIdentity(worktreePath, fence.destinationIdentity);
        assertDirectoryIdentity(
            fence.managementIdentity.realpath,
            fence.managementIdentity,
        );
        if (!worktreeManagementBackpointersMatch(
            worktreePath,
            fence,
        )) {
            return false;
        }
        const symbolicHead = spawnSync(
            "git",
            currentRefArguments,
            { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const matches = currentRef(symbolicHead) === fence.expectedRef
            && worktreeRegistryEntryMatches(
                repositoryPath,
                worktreePath,
                fence.expectedRef,
                fence.expectedOid,
                true,
            );
        if (!matches) return false;
        assertDirectoryIdentity(worktreePath, fence.destinationIdentity);
        assertDirectoryIdentity(
            fence.managementIdentity.realpath,
            fence.managementIdentity,
        );
        return true;
    } catch {
        return false;
    }
}

function worktreeRegistrationMatches(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    expectedOid: string,
    fence?: WorktreeRegistrationFence,
    requireBranchRef = true,
): boolean {
    try {
        if (fence) {
            assertDirectoryIdentity(worktreePath, fence.destinationIdentity);
            if (!worktreeManagementBackpointersMatch(
                worktreePath,
                fence,
            )) {
                return false;
            }
        }
        const branchResult = spawnSync(
            "git",
            ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const worktreeResult = spawnSync(
            "git",
            ["rev-parse", "--verify", "HEAD^{commit}"],
            { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const symbolicHead = spawnSync(
            "git",
            currentRefArguments,
            { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const expectedRef = fence?.expectedRef ?? `refs/heads/${branch}`;
        const matches = (!requireBranchRef || expectedRef === "HEAD" || (
            branchResult.status === 0
            && (branchResult.stdout ?? "").trim() === expectedOid
        ))
            && worktreeResult.status === 0
            && currentRef(symbolicHead) === expectedRef
            && worktreeRegistryEntryMatches(
                repositoryPath,
                worktreePath,
                expectedRef,
                expectedOid,
            )
            && (worktreeResult.stdout ?? "").trim() === expectedOid;
        if (!matches) return false;
        if (fence) {
            assertDirectoryIdentity(worktreePath, fence.destinationIdentity);
            if (!worktreeManagementBackpointersMatch(
                worktreePath,
                fence,
            )) {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
}

function rollbackFailedWorktreeAdd(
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

function runPreparedWorktreeAdd(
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
    const register = () => spawnSync(
        "git",
        ["worktree", "add", "--no-checkout", worktreePath, branch],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const registered = sourceIdentity
        ? spawnSync(
            "git",
            ["worktree", "add", "--no-checkout", worktreePath, branch],
            {
                cwd: repositoryPath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: pinnedNestedRepositoryEnvironment(sourceIdentity),
            },
        )
        : register();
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
    const checkout = spawnSync(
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

function prepareWorktreeCreation(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
    destinationGuard?: () => void,
    quarantineBase = dirname(worktreePath),
): {
    destinationIdentity: DirectoryIdentity;
    expectedBranchOid: BranchCreationFence;
} {
    const sourceOid = expectedFailedCreationBranchOid(
        repositoryPath,
        branch,
        action,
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
    if (action === "worktree-remote") {
        const autoRebase = spawnSync(
            "git",
            ["config", "--get", "branch.autoSetupRebase"],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const autoRebaseValue = autoRebase.status === 0
            ? (autoRebase.stdout ?? "").trim().toLowerCase()
            : "";
        configAfter = {
            remote: ["origin"],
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
    const created = spawnSync(
        "git",
        branchArgs,
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const current = spawnSync(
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

/**
 * Check if a workspace already exists for the given source path and branch.
 */
export function workspaceExists(sourcePath: string, branch: string): boolean {
    const wsPath = getWorkspacePath(sourcePath, branch);
    return existsSync(wsPath);
}

/**
 * List all workspaces for a given source path.
 * Finds sibling directories matching the pattern: {dirname}--*
 * Reads metadata files to recover original branch names.
 */
export function listWorkspaces(sourcePath: string): WorkspaceInfo[] {
    const resolved = resolve(sourcePath);
    const parent = dirname(resolved);
    const dirName = basename(resolved);
    const prefix = `${dirName}${WORKTREE_SEPARATOR}`;

    if (!existsSync(parent)) {
        return [];
    }

    const workspaces: WorkspaceInfo[] = [];

    for (const name of readdirSync(parent)) {
        if (!name.startsWith(prefix)) {
            continue;
        }

        const fullPath = join(parent, name);
        let stat;
        try {
            stat = lstatSync(fullPath);
        } catch {
            continue;
        }

        if (!stat.isDirectory()) {
            continue;
        }

        // The name that opens and deletes this workspace belongs to its folder. Git knows how that name was written,
        // unless another branch is checked out now.
        const folderBranch = name.slice(prefix.length);
        const current = workspaceCurrentBranch(fullPath);
        const written = current !== undefined && getWorkspacePath(resolved, current) === fullPath;
        workspaces.push({
            branch: written ? current : folderBranch,
            path: fullPath,
            ...(current && !written ? { current } : {}),
        });
    }

    return workspaces;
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

    const entries = scanDirectory(resolved, { strict: true });
    const gitRepos = entries.filter((e) => e.isGitRepo);

    if (gitRepos.length === 0) {
        return null;
    }

    return gitRepos.map((e) => e.name);
}

/**
 * Get the remote origin URL of a git repo.
 * Returns empty string if no remote is configured.
 */
function getRemoteUrl(repoPath: string): string {
    const result = spawnSync(
        "git",
        ["remote", "get-url", "origin"],
        { cwd: repoPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    return (result.stdout ?? "").trim();
}

const generatedRepositoryConfiguration = {
    "author-email": ["user.email", "ccc@localhost"],
    "author-name": ["user.name", "ccc"],
    "unsigned-commits": ["commit.gpgsign", "false"],
    "local-file-transport": ["protocol.file.allow", "always"],
    "local-submodule-marker": ["ccc.localSubmodules", "true"],
} as const;

/** Takes back a repository around the others that was not finished. The other files and the repositories in the folder stay as they are. */
export function discardUnfinishedInitialization(root: string, earlierModules?: string): void {
    const metadata = join(root, ".git"), modules = join(root, ".gitmodules");
    // With a commit it was finished, and the note about it is late.
    const finished = !pathExistsStrict(metadata) || spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
        cwd: root, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) }, stdio: "pipe",
    }).status === 0;
    if (finished) return;
    rmSync(modules, { force: true });
    if (earlierModules !== undefined) writeFileSync(modules, earlierModules, { flag: "wx" });
    rmSync(metadata, { recursive: true, force: true, maxRetries: 3 });
}

function runForInitialization(root: string, ...args: string[]): undefined {
    const result = spawnSync("git", args, {
        cwd: root, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: Number.POSITIVE_INFINITY,
    });
    if (result.error || result.status !== 0) {
        const reason = (result.stderr ?? "").trim() || (result.stdout ?? "").trim() || result.error?.message || `git exited with status ${String(result.status)}`;
        throw new Error(`git ${args[0]} failed in ${terminalSafe(root)}: ${terminalSafe(reason.slice(-1000))}`);
    }
    return undefined;
}

const workspaceSubmoduleInitialization = createWorkspaceSubmoduleInitialization({
    resolveSource: path => resolve(path),
    initializeRepository: root => {
        return runForInitialization(root, "init");
    },
    configureRoot: (root, setting) => runForInitialization(root, "config", ...generatedRepositoryConfiguration[setting]),
    scanEntries: root => scanDirectory(root),
    localBranchExists: (repository, branch) => {
        const result = spawnSync("git", ["rev-parse", "--verify", `refs/heads/${branch}`], {
            cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return result.status === 0;
    },
    currentBranch: repository => {
        const result = spawnSync("git", currentRefArguments, {
            cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return currentBranch(result);
    },
    originUrl: getRemoteUrl,
    reportLoginLeftOut: name => {
        console.warn(`[ccc] The remote address of ${name} contains a login. It was left out of .gitmodules; the repository itself keeps it.`);
        return undefined;
    },
    addSubmodule: (root, name, url, branch) => {
        const args = ["submodule", "add"];
        if (branch) args.push("-b", branch);
        args.push(url, name);
        const result = spawnSync("git", args, {
            cwd: root,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
        });
        if (result.status !== 0) {
            throw new Error(`Failed to add submodule ${name}: ${(result.stderr ?? "").trim()}`);
        }
        return undefined;
    },
    configureSubmodule: (root, name, setting) => {
        const [key, value] = setting === "ignore-content" ? ["ignore", "all"] : ["update", "none"];
        return runForInitialization(root, "config", "-f", ".gitmodules", `submodule.${name}.${key}`, value);
    },
    stage: root => runForInitialization(root, "add", "-A"),
    commit: root => runForInitialization(root, "commit", "--quiet", "-m", "chore: init workspace with submodules"),
});

/** Initialize the generated parent without automatically updating child checkouts. */
export function initWithSubmodules(dirPath: string): void {
    const root = resolve(dirPath), modules = join(root, ".gitmodules");
    if (hasGitMetadata(root)) return workspaceSubmoduleInitialization.initialize(root);
    const earlierModules = pathExistsStrict(modules) ? readFileSync(modules, "utf-8") : undefined;
    const note = noteCreation({ purpose: "initialize", workspace: root, source: root, branch: "", earlierModules });
    try {
        workspaceSubmoduleInitialization.initialize(root);
        note.forget();
    } catch (error) {
        // A half made repository would keep every later attempt from starting.
        discardUnfinishedInitialization(root, earlierModules);
        note.forget();
        throw error;
    }
}

// === Write Functions ===

const workspaceWorktreeAdditionPorts: WorktreeAdditionPorts<
    ReturnType<typeof prepareWorktreeCreation>,
    WorktreeRegistrationFence
> = {
    observeBranch: (request) => branchExistsInRepo(request.repositoryPath, request.branch),
    prepareAddition: (request, action) => prepareWorktreeCreation(
        request.repositoryPath,
        request.destinationPath,
        request.branch,
        action,
    ),
    addPrepared: (request, prepared) => {
        const { result, registrationFence } = runPreparedWorktreeAdd(
            request.repositoryPath,
            request.destinationPath,
            request.branch,
            prepared.expectedBranchOid.expectedOid,
            prepared.destinationIdentity,
        );
        return {
            succeeded: result.status === 0,
            failureDetail: (result.stderr ?? "").trim() || result.error?.message || "",
            registrationReceipt: registrationFence,
        };
    },
    compensateFailedAddition: (request, action, prepared, registrationReceipt) => rollbackFailedWorktreeAdd(
        request.repositoryPath,
        request.destinationPath,
        request.branch,
        action,
        prepared.expectedBranchOid,
        prepared.destinationIdentity,
        registrationReceipt,
    ),
};

const createUnifiedWorkspace = createUnifiedWorkspaceCreation({
    ...workspaceWorktreeAdditionPorts,
    requireRootRegistration: (receipt, request) => requireWorktreeRegistrationFence(
        receipt,
        request.destinationPath,
    ),
    sourceWorkspaceName: (request) => basename(request.repositoryPath),
    repairNestedWorktrees: (request) => repairWorkspace(
        request.repositoryPath,
        request.destinationPath,
        request.branch,
    ),
    rootWorktreeMatches: (request) => isValidWorktree(request.destinationPath, request.repositoryPath),
    removeRegisteredRoot: (request, registration) => removeRegisteredWorktree(
        request.repositoryPath,
        request.destinationPath,
        registration.destinationIdentity,
        true,
        dirname(request.destinationPath),
        registration,
    ),
    rollbackCreatedRootBranch: (request, action, prepared) => rollbackFailedCreatedBranch(
        request.repositoryPath,
        request.branch,
        action,
        prepared.expectedBranchOid,
    ),
});

/** Something that nobody here can read, or that has no content of its own, does not keep the workspace from being made. */
function canBeCopied({ path, isGitRepo }: WorkspaceEntry): boolean {
    if (isGitRepo) return true;
    if (!isCopied(path)) {
        noticeUncopied(path);
        return false;
    }
    if (!lstatSync(path).isDirectory()) return true;
    try {
        readdirSync(path);
        return true;
    } catch (error) {
        if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        process.stderr.write(`[ccc] NOTE: ${terminalSafe(path)} cannot be read, so it is not in the workspace.\n`);
        return false;
    }
}

const createMultiRepoWorkspace = createMultiWorkspaceCreation({
    ...workspaceWorktreeAdditionPorts,
    scanSource: (request) => scanDirectory(request.repositoryPath, { strict: true }).filter(canBeCopied),
    destinationPath: (request, name) => join(request.destinationPath, name),
    ensureWorkspaceParent: (request) => mkdirSync(dirname(request.destinationPath), { recursive: true }),
    createWorkspaceExclusive: (request) => mkdirSync(request.destinationPath),
    captureWorkspaceIdentity: (request) => captureDirectoryIdentity(request.destinationPath),
    requireRegistration: requireWorktreeRegistrationFence,
    pathExists: pathExistsStrict,
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    removeRegisteredWorktree: (request, source, destination, receipt) => removeRegisteredWorktree(
        source,
        destination,
        receipt.destinationIdentity,
        true,
        dirname(request.destinationPath),
        receipt,
    ),
    rollbackCreatedBranch: (source, branch, action, prepared) => rollbackFailedCreatedBranch(
        source,
        branch,
        action,
        prepared?.expectedBranchOid ?? null,
    ),
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    workspaceEntryCount: (request) => readdirSync(request.destinationPath).length,
    quarantineWorkspace: (request, identity) => removeDirectoryByQuarantine(request.destinationPath, identity),
    copyEntry,
    captureCopiedIdentity: capturePathIdentity,
    quarantineCopiedEntry: (request, destination, identity) => removePathByQuarantine(
        destination,
        identity,
        dirname(request.destinationPath),
    ),
});


const workspaceCreationDispatch = createWorkspaceCreationDispatch({
    validateBranch: branch => validateBranchName(branch),
    resolveSource: sourcePath => resolve(sourcePath),
    workspacePath: (sourcePath, branch) => getWorkspacePath(sourcePath, branch),
    enclosingRepository: destinationPath => enclosingGitWorkingTree(dirname(destinationPath)),
    warnEnclosing: (destinationPath, enclosing) => warnWorkspaceInsideRepository(destinationPath, enclosing),
    sourceHasGitMetadata: sourcePath => hasGitMetadata(sourcePath),
    createUnified: request => {
        scanUnifiedNestedRepositories(request.repositoryPath, {
            strict: true, allowRegisteredWorktrees: isLinkedWorktree(request.repositoryPath), refuseUninitialized: true,
        });
        return createUnifiedWorkspace(request);
    },
    createMulti: request => createMultiRepoWorkspace(request),
});

/**
 * Create a workspace with git worktrees.
 *
 * Two modes:
 *
 * 1. **Unified mode** (sourcePath is a git repo):
 *    - Creates linked worktrees for the top-level repo and initialized submodules
 *    - All files (.claude, .env, etc.) are part of the repo, fully isolated
 *
 * 2. **Multi-repo mode** (sourcePath is NOT a git repo):
 *    - Creates worktrees per child git repo
 *    - Copies non-repo items into workspace (isolated per worktree)
 *
 * @throws {Error} If branch name is invalid
 * @throws {Error} If no git repos found in sourcePath
 * @throws {Error} If workspace already exists or is being created by another process
 * @throws {Error} If git worktree creation fails (after rollback)
 */
export function createWorkspace(sourcePath: string, branch: string): WorktreeResult {
    return noted("make", sourcePath, getWorkspacePath(resolve(sourcePath), branch), branch,
        () => workspaceCreationDispatch.createWorkspace(sourcePath, branch));
}

const notedWorkspaces = new Map<string, ReturnType<typeof noteCreation>>();
/** Writes down that a workspace is being made, repaired or removed, so that the next command completes it if this one is killed. */
function noted<T>(purpose: "make" | "repair" | "remove", sourcePath: string, workspacePath: string, branch: string, work: () => T): T {
    const workspace = resolve(workspacePath);
    // A part of something that is noted already, a folder that somebody else made, or nothing to do.
    if (notedWorkspaces.has(workspace) || (purpose === "make") === pathExistsStrict(workspace)) return work();
    const note = noteCreation({ purpose, workspace, source: resolve(sourcePath), branch });
    notedWorkspaces.set(workspace, note);
    try {
        const result = work();
        note.forget();
        return result;
    } catch (error) {
        // What could not be undone is completed by the next command.
        if (purpose === "remove" || purpose === "make" && !pathExistsStrict(workspace)) note.forget();
        throw error;
    } finally { notedWorkspaces.delete(workspace); }
}

/** Finishes a working tree that Git has registered but not filled. */
export function checkOutBranch(worktreePath: string): void {
    const run = (...args: string[]) => spawnSync("git", args, { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const head = run(...currentRefArguments), branch = currentBranch(head);
    const done = branch ? run("checkout", "--force", branch) : head;
    if (done.error || done.status !== 0) {
        throw new Error(`Git could not finish the files of ${terminalSafe(worktreePath)}: ${gitFailureReason(done.stderr ?? "") ?? done.error?.message ?? "it gave no reason"}`);
    }
}
export function committedContent(worktreePath: string, name: string): Buffer | null {
    const found = spawnSync("git", ["cat-file", "blob", `HEAD:${name}`], { cwd: worktreePath, stdio: ["ignore", "pipe", "pipe"] });
    return found.status === 0 ? found.stdout : null;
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

/** Adds what is missing in a workspace whose creation or removal was killed. */
export function completeWorkspace(sourcePath: string, workspacePath: string, branch: string): void {
    if (hasGitMetadata(sourcePath)) repairWorkspace(sourcePath, workspacePath, branch);
    else createMultiRepoWorkspace({ repositoryPath: sourcePath, destinationPath: workspacePath, branch, resume: true });
}


type WorkspaceRepairNativeAuthority = {
    DirectoryIdentity: DirectoryIdentity;
    FileIdentity: FileIdentity;
    NestedRepositoryIdentity: NestedRepositoryIdentity;
    BranchCreationFence: BranchCreationFence;
    WorktreeRegistrationFence: WorktreeRegistrationFence;
    MissingWorktreeRegistrationFence: MissingWorktreeRegistrationFence;
    QuarantineLocation: QuarantineLocation;
    QuarantinedMissingWorktreeRegistration: QuarantinedMissingWorktreeRegistration;
    CapturedDirectoryTree: CapturedDirectoryTree;
    WorkspaceOwnershipEvidence: WorkspaceOwnershipEvidence;
    PreservedContentMerge: PreservedContentMerge;
    Environment: ReturnType<typeof pinnedNestedRepositoryEnvironment>;
    IndexContent: Buffer;
    MetadataSnapshot: WorktreeMetadataSnapshot;
    MetadataPublication: WorktreeMetadataPublication;
};

const sharedRepairPorts = {
    resolve, join, dirname, primarySourceRepositoryForWorktree, assertWorkspaceRootOwnership, scanUnifiedNestedRepositories,
    captureNestedRepositoryIdentity, assertNestedRepositoryIdentity, ensureNestedWorktreeParent,
    assertNestedWorktreeDestinationFence, pathExistsStrict, captureDirectoryIdentity, assertDirectoryIdentity, isValidWorktree,
    withPinnedNestedRepository, captureMissingWorktreeRegistrationFence, quarantineMissingWorktreeRegistration,
    restoreQuarantinedMissingWorktreeRegistration, branchExistsInRepo, prepareWorktreeCreation,
    requireWorktreeRegistrationFence, pinnedNestedRepositoryEnvironment, removeRegisteredWorktree, rollbackFailedCreatedBranch,
    rollbackFailedWorktreeAdd,
};
/** What the repairs need to know about a finished `git worktree add`. */
const addedForRepair = (...args: Parameters<typeof runPreparedWorktreeAdd>) => {
    const { result, registrationFence } = runPreparedWorktreeAdd(...args);
    return {
        result: {
            succeeded: !result.error && result.status === 0,
            failureReason: (result.stderr ?? "").trim() || result.error?.message || `git exited with status ${String(result.status)}`,
        },
        registrationFence,
    };
};

const nestedWorkspaceRepair = createNestedWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    ...sharedRepairPorts,
    basename: (...args) => basename(...args),
    hasGitMetadata: (...args) => hasGitMetadata(...args),
    belongsToBareRepository: (...args) => belongsToBareRepository(...args),
    gitLinkKind: (...args) => gitLinkKind(...args),
    assertWorkspaceOwnership: (...args) => assertWorkspaceOwnership(...args),
    removeDirectoryByQuarantine: (...args) => removeDirectoryByQuarantine(...args),
    managementGitdirBackpointer: (...args) => managementGitdirBackpointer(...args),
    sameDirectExistingObject: (...args) => sameDirectExistingObject(...args),
    registeredWorktreePath: (...args) => registeredWorktreePath(...args),
    runPreparedWorktreeAdd: addedForRepair,
    normalizeOwnerVerifiedWorktreeGitLink: (...args) => normalizeOwnerVerifiedWorktreeGitLink(...args),
    readDirectoryEntries: path => readdirSync(path),
    createEmptyDirectory: path => mkdirSync(path),
    staleDestinationNameMatches: (recordedGitFile, expectedGitFile, destPath) => process.platform === "win32"
                    ? basename(recordedGitFile).toLowerCase() === basename(expectedGitFile).toLowerCase()
                        && basename(dirname(recordedGitFile)).toLowerCase() === basename(destPath).toLowerCase()
                    : basename(recordedGitFile) === basename(expectedGitFile)
                        && basename(dirname(recordedGitFile)) === basename(destPath),
    noticePreservedRegistration: preserved => {
        process.stderr.write(
            `[ccc] NOTE: Preserved the previous Git worktree registration for ${terminalSafe(preserved.destination)} at ${terminalSafe(preserved.registration.location.path)}. If the old workspace reappears, do not use it until its Git link is repaired.\n`,
        );
    },
});

/**
 * Repair an existing workspace by creating worktrees for nested git repos
 * that are missing or empty in the workspace directory.
 *
 * This is useful when:
 * - A workspace was created before this feature existed
 * - New nested git repos were added to the source after workspace creation
 *
 * Only operates in unified mode (source is a git repo).
 * Returns the list of repos that were repaired.
 */
export function repairWorkspace(sourcePath: string, wsPath: string, branch: string): WorktreeRepoResult[] {
    return noted("repair", sourcePath, wsPath, branch, () => nestedWorkspaceRepair.repairWorkspace(sourcePath, wsPath, branch));
}

// === Docker Mount Helpers ===

export interface WorktreeGitMount {
    readonly?: boolean;
    hostPath: string;
    containerPath: string;
    identity: DirectoryIdentity;
    presence: "core" | "additive";
}

function trackedWorktreeGitFiles(
    repositoryPath: string,
    strict: boolean,
): string[] {
    const gitFiles: string[] = [];
    const visited = new Set<string>();

    const collect = (currentRepository: string): void => {
        let currentRealpath: string;
        try {
            currentRealpath = observedRealpath(currentRepository);
        } catch (error) {
            if (!strict) return;
            throw new Error(
                `Unable to inspect tracked Git link root '${currentRepository}'.`,
                { cause: error },
            );
        }
        const visitKey = process.platform === "win32"
            ? currentRealpath.toLowerCase()
            : currentRealpath;
        if (visited.has(visitKey)) return;
        visited.add(visitKey);

        for (const name of trackedGitlinkPaths(currentRepository, strict)) {
            const candidatePath = join(currentRepository, ...name.split("/"));
            const gitMetadata = join(candidatePath, ".git");
            try {
                const candidate = lstatSync(candidatePath);
                if (!candidate.isDirectory() || candidate.isSymbolicLink()) {
                    throw new Error("tracked Git link is not a real directory");
                }
                const candidateRealpath = observedRealpath(candidatePath);
                const relativeCandidate = relative(currentRealpath, candidateRealpath);
                if (relativePathEscapesRoot(relativeCandidate)) {
                    throw new Error("tracked Git link escapes its repository");
                }
                const metadata = lstatSync(gitMetadata);
                if (metadata.isSymbolicLink()
                    || (!metadata.isFile() && !metadata.isDirectory())) {
                    throw new Error("tracked Git link metadata is invalid");
                }
                if (metadata.isFile()) gitFiles.push(gitMetadata);
                collect(candidatePath);
            } catch (error) {
                // An absent gitlink is an uninitialized submodule, and this function only ever
                // runs against a workspace that already exists — it computes that workspace's
                // mounts. Relaxing the scan without relaxing this left the operator worse off
                // than before: detection now succeeded and printed a NOTE saying the workspace
                // was being opened without the repository, and then this threw `Unable to
                // inspect tracked Git link worktree`, which names neither the submodule nor a
                // remedy. The judgements above ("escapes its repository", "metadata is
                // invalid") carry no errno and keep throwing.
                if (["ENOENT", "ENOTDIR"].includes(
                    (error as NodeJS.ErrnoException).code ?? "",
                )) {
                    // In multi-repo mode this is the ONLY place the skip happens: that branch
                    // goes through scanDirectory and never reaches the scan that carries the
                    // NOTE. Without this the relaxation was silent there — and multi-repo has
                    // no removal guard either, so silence is the worst of the two modes to
                    // have it in. Deduplicated per path, so the unified mode still prints once.
                    if (strict) warnUnmanagedNestedRepository(candidatePath, pathContent(candidatePath) !== "absent");
                    continue;
                }
                if (!strict) continue;
                throw new Error(
                    `Unable to inspect tracked Git link worktree '${candidatePath}'.`,
                    { cause: error },
                );
            }
        }
    };

    collect(resolve(repositoryPath));
    return gitFiles;
}

type TrackedNestedRepository = {
    name: string;
    path: string;
    identity: NestedRepositoryIdentity;
};

function trackedNestedRepositories(
    repositoryPath: string,
    strict: boolean,
): TrackedNestedRepository[] {
    const root = resolve(repositoryPath);
    const rootIdentity = captureDirectoryIdentity(root);
    const repositories: TrackedNestedRepository[] = [];
    const visited = new Set<string>();

    const collect = (
        currentRepository: string,
        relativePrefix: string,
    ): void => {
        const currentIdentity = captureNestedRepositoryIdentity(currentRepository);
        const visitKey = process.platform === "win32"
            ? currentIdentity.directory.realpath.toLowerCase()
            : currentIdentity.directory.realpath;
        if (visited.has(visitKey)) return;
        visited.add(visitKey);

        for (const name of trackedGitlinkPaths(
            currentRepository,
            strict,
            currentIdentity,
        )) {
            const candidatePath = join(currentRepository, ...name.split("/"));
            if (!pathExistsStrict(join(candidatePath, ".git"))) continue;
            try {
                const candidateIdentity = captureNestedRepositoryIdentity(candidatePath);
                const relativeCandidate = relative(
                    rootIdentity.realpath,
                    candidateIdentity.directory.realpath,
                );
                if (relativePathEscapesRoot(relativeCandidate)) {
                    throw new Error("tracked Git link escapes its repository");
                }
                const repositoryName = relativePrefix
                    ? `${relativePrefix}/${name}`
                    : name;
                repositories.push({
                    name: repositoryName,
                    path: candidatePath,
                    identity: candidateIdentity,
                });
                collect(candidatePath, repositoryName);
                assertNestedRepositoryIdentity(candidatePath, candidateIdentity);
            } catch (error) {
                if (!strict) continue;
                throw new Error(
                    `Unable to inspect tracked nested repository '${candidatePath}'.`,
                    { cause: error },
                );
            }
        }
        assertNestedRepositoryIdentity(currentRepository, currentIdentity);
    };

    collect(root, "");
    assertDirectoryIdentity(root, rootIdentity);
    return repositories.sort((left, right) => left.name.localeCompare(right.name));
}

function workspaceWorktreeGitFiles(
    worktreePath: string,
    required: boolean,
    trackedSourceRepositories: TrackedNestedRepository[] = [],
): string[] {
    const resolved = resolve(worktreePath);
    const gitFiles: string[] = [];
    const rootGit = join(resolved, ".git");
    if (pathExistsStrict(rootGit)) {
        if (lstatSync(rootGit).isFile()) {
            gitFiles.push(rootGit);
        } else if (required) {
            throw new Error(`Required worktree metadata is invalid: ${rootGit}`);
        }
    }

    const unifiedWorkspace = hasGitMetadata(resolved);
    if (unifiedWorkspace) {
        for (const trackedGit of trackedWorktreeGitFiles(resolved, required)) {
            if (!gitFiles.includes(trackedGit)) gitFiles.push(trackedGit);
        }
    }

    const nestedRepositories = unifiedWorkspace
        ? scanUnifiedNestedRepositories(
            resolved,
            {
                strict: required,
                allowRegisteredWorktrees: true,
                // Mounts are computed for a workspace that already exists, so this is the open
                // side of the create/open split like the two scans in branchRepositories and
                // assertWorkspaceOwnership.
                openingExistingWorkspace: true,
            },
        )
        : scanDirectory(resolved, { strict: required });
    for (const entry of nestedRepositories) {
        if (!entry.isGitRepo) continue;
        const nestedGit = join(entry.path, ".git");
        if (lstatSync(nestedGit).isFile() && !gitFiles.includes(nestedGit)) {
            gitFiles.push(nestedGit);
        }
        if (!unifiedWorkspace) {
            for (const trackedGit of trackedWorktreeGitFiles(entry.path, required)) {
                if (!gitFiles.includes(trackedGit)) gitFiles.push(trackedGit);
            }
        }
    }

    // A long-lived workspace can retain an older index and .gitignore after
    // the source checkout starts tracking a nested repository as a Gitlink.
    // Repair creates the nested worktree from the current source inventory,
    // so include that owner-verified worktree even when workspace-local Git
    // discovery still classifies its path as ignored.
    if (unifiedWorkspace) {
        for (const entry of trackedSourceRepositories) {
            const workspaceRepository = join(resolved, entry.name);
            const nestedGit = join(workspaceRepository, ".git");
            let metadata: ReturnType<typeof lstatSync>;
            try {
                metadata = lstatSync(nestedGit);
            } catch (error) {
                // Same relaxation as the tracked-gitlink walk above, and for the same reason:
                // the metadata is missing because the submodule is not initialized, which is an
                // ordinary state and one this workspace can be opened without. This is the third
                // place the abort lived; chasing them one at a time is why the first attempt at
                // this change reached the operator as a different, worse error.
                if (["ENOENT", "ENOTDIR"].includes(
                    (error as NodeJS.ErrnoException).code ?? "",
                )) continue;
                throw new Error(
                    `Required managed nested worktree metadata is missing: ${nestedGit}`,
                    { cause: error },
                );
            }
            if (metadata.isSymbolicLink()
                || !metadata.isFile()
                || !isValidWorktree(workspaceRepository, entry.path)) {
                // `isValidWorktree` answers one bit for a dozen different shapes. Exactly one
                // of them is not a fault of this workspace: a registration recorded on the
                // other side of the container boundary, which the scan a few lines above has
                // already decided to skip and has already told the operator about — "It is
                // left as ordinary files". Throwing here made that sentence a lie and took
                // the whole workspace down with it, which is what the operator saw: a NOTE
                // promising the run would continue, immediately followed by the run not
                // continuing. Every other invalid shape still aborts; a symlink or a
                // directory here is not this case and is not asked.
                const recorded = !metadata.isSymbolicLink() && metadata.isFile()
                    ? recordedGitPathUnreachableHere(nestedGit)
                    : null;
                if (recorded !== null) {
                    // Deduplicated per path inside, so this is the one NOTE for the run
                    // whether the scan reached the path first or this loop did — and the
                    // loop exists precisely for paths the scan does not reach.
                    // `true`, spelled out: this loop is inside `if (unifiedWorkspace)`, so the
                    // variable would be a constant here and reading it suggests a choice the
                    // site cannot make.
                    warnUnreachableNestedRepository(workspaceRepository, recorded, true);
                    continue;
                }
                if (!required) continue;
                throw new Error(
                    `Managed nested worktree ownership could not be verified: ${nestedGit}`,
                );
            }
            assertNestedRepositoryIdentity(entry.path, entry.identity);
            if (!gitFiles.includes(nestedGit)) gitFiles.push(nestedGit);
        }
    }
    // One choke point for the container boundary rather than a check at each producer above,
    // and at each consumer below. Four earlier fixes each patched the site that happened to
    // throw next and the operator saw a different error on every attempt; the sixth was the
    // mount loop in getWorktreeGitMounts, reporting `Required worktree metadata is invalid`
    // for a path this function had already been taught to skip in one of its four branches.
    // Everything downstream may now assume a returned gitfile records a path that resolves
    // here. The workspace's own root .git is deliberately exempt: if THAT is unreachable
    // there is no workspace to open, and aborting is the right answer.
    const reachable = gitFiles.filter((gitFile) => {
        if (gitFile === rootGit) return true;
        const recorded = recordedGitPathUnreachableHere(gitFile);
        if (recorded === null) return true;
        warnUnreachableNestedRepository(dirname(gitFile), recorded, unifiedWorkspace);
        return false;
    });
    // Counted before the filter, deliberately. "Missing" is a claim about what was found, and
    // filtering everything that WAS found does not make it true — for a multi-repo workspace
    // whose single nested repository is unreachable, counting after turned AC-003's "the
    // workspace still opens" into an abort that named the wrong cause.
    if (required && gitFiles.length === 0) {
        throw new Error(`Required worktree metadata is missing: ${resolved}`);
    }
    return reachable;
}

type StableGitLinkSnapshot = {
    identity: DirectoryIdentity;
    content: string;
    kind: GitLinkKind;
    resolvedGitDirectory: string;
};

function stableGitLinkSnapshot(gitFile: string): StableGitLinkSnapshot {
    const identity = capturePathIdentity(gitFile);
    const content = readFileSync(gitFile, "utf-8");
    assertPathIdentity(gitFile, identity);
    const kind = gitLinkKind(gitFile);
    assertPathIdentity(gitFile, identity);
    if (readFileSync(gitFile, "utf-8") !== content) {
        throw new Error(`Worktree metadata changed during ownership validation: ${gitFile}`);
    }
    assertPathIdentity(gitFile, identity);
    const match = content.trim().match(/^gitdir:\s*(.+)$/);
    if (!match) {
        throw new Error(`Required worktree metadata is invalid: ${gitFile}`);
    }
    return {
        identity,
        content,
        kind,
        resolvedGitDirectory: resolve(dirname(gitFile), match[1].trim()),
    };
}

function assertStableGitLinkSnapshot(
    gitFile: string,
    snapshot: StableGitLinkSnapshot,
): void {
    assertPathIdentity(gitFile, snapshot.identity);
    if (readFileSync(gitFile, "utf-8") !== snapshot.content) {
        throw new Error(`Worktree metadata changed after ownership validation: ${gitFile}`);
    }
    assertPathIdentity(gitFile, snapshot.identity);
}

function normalizeOwnerVerifiedWorktreeGitLink(
    worktreePath: string,
    sourceRepositoryPath: string,
): void {
    const gitFile = join(worktreePath, ".git");
    const snapshot = stableGitLinkSnapshot(gitFile);
    if (snapshot.kind !== "worktree"
        || !isValidWorktree(worktreePath, sourceRepositoryPath)) {
        throw new Error(
            `Worktree normalization ownership could not be verified: ${gitFile}`,
        );
    }
    assertStableGitLinkSnapshot(gitFile, snapshot);
    normalizeWorktreeGitLink(
        gitFile,
        snapshot.resolvedGitDirectory,
        snapshot.identity,
        snapshot.content,
    );
}

function sameDirectoryIdentity(
    left: DirectoryIdentity,
    right: DirectoryIdentity,
): boolean {
    return sameExistingObject(left.realpath, right.realpath)
        && left.dev === right.dev
        && left.ino === right.ino;
}

function isValidWorktreeForNestedIdentity(
    worktreePath: string,
    sourceIdentity: NestedRepositoryIdentity,
): boolean {
    try {
        assertNestedRepositoryIdentity(
            sourceIdentity.directory.realpath,
            sourceIdentity,
        );
        const worktreeIdentity = captureDirectoryIdentity(worktreePath);
        const gitFile = join(worktreePath, ".git");
        const snapshot = stableGitLinkSnapshot(gitFile);
        if (snapshot.kind !== "worktree") return false;
        const commonDirectory = captureDirectoryIdentity(resolve(
            snapshot.resolvedGitDirectory,
            "..",
            "..",
        ));
        if (!sameDirectoryIdentity(
            commonDirectory,
            sourceIdentity.commonDirectory,
        )) return false;

        const managementRoot = captureDirectoryIdentity(join(
            sourceIdentity.commonDirectory.realpath,
            "worktrees",
        ));
        const managementEntry = captureDirectoryIdentity(
            snapshot.resolvedGitDirectory,
        );
        if (!isSourceWorktreeManagementRoot(
            dirname(snapshot.resolvedGitDirectory),
            sourceIdentity.commonDirectory.realpath,
        ) || !sameExistingObject(dirname(managementEntry.realpath), managementRoot.realpath)) {
            return false;
        }
        const registrationFile = join(
            snapshot.resolvedGitDirectory,
            "gitdir",
        );
        const registrationIdentity = captureFileIdentity(registrationFile);
        const registrationContent = readFileSync(registrationFile, "utf-8");
        assertFileIdentity(registrationFile, registrationIdentity);
        const registeredGitFile = managementGitdirBackpointer(registrationFile);
        if (!registeredGitFile
            || !sameDirectExistingObject(registeredGitFile, gitFile)) {
            return false;
        }

        const registered = listWorktrees({
            cwd: dirname(worktreeIdentity.realpath),
            env: pinnedNestedRepositoryEnvironment(sourceIdentity),
        })?.some(({ path }) => {
            try { return sameDirectExistingObject(path, worktreeIdentity.realpath); }
            catch { return false; }
        });
        if (!registered) return false;

        assertNestedRepositoryIdentity(
            sourceIdentity.directory.realpath,
            sourceIdentity,
        );
        assertDirectoryIdentity(worktreePath, worktreeIdentity);
        assertStableGitLinkSnapshot(gitFile, snapshot);
        assertFileIdentity(registrationFile, registrationIdentity);
        return readFileSync(registrationFile, "utf-8") === registrationContent;
    } catch {
        return false;
    }
}

export function containerGitSourceMountPath(
    containerGitFileDirectory: string,
    rawGitDirectory: string,
    platform = process.platform,
): string {
    const normalizedGitDirectory = platform === "win32"
        ? rawGitDirectory.replace(/\\/g, "/")
        : rawGitDirectory;
    return posix.resolve(
        containerGitFileDirectory,
        normalizedGitDirectory,
        "..",
        "..",
    );
}

function ensureContainerWorktreeBackpointer(
    managementDirectory: string,
    containerGitFile: string,
): { path: string; identity: DirectoryIdentity } {
    const parentIdentity = captureDirectoryIdentity(managementDirectory);
    const compatibilityFile = join(
        managementDirectory,
        ".ccc-container-gitdir",
    );
    const expectedContent = `${containerGitFile}\n`;
    if (pathExistsStrict(compatibilityFile)) {
        const observed = lstatSync(compatibilityFile);
        if (!observed.isFile() || observed.isSymbolicLink()) {
            // Docker's legacy -v binds can recreate a missing file source as an
            // empty directory after its Git registration has been replaced.
            // This is generated metadata, but an unexpected entry may contain
            // user data: repair only an empty real directory, without recursion.
            if (observed.isDirectory() && !observed.isSymbolicLink()
                && readdirSync(compatibilityFile).length === 0) {
                const identity = captureDirectoryIdentity(compatibilityFile);
                const quarantine = createPrivateQuarantine(
                    compatibilityFile,
                    managementDirectory,
                );
                try {
                    assertDirectoryIdentity(managementDirectory, parentIdentity);
                    assertDirectoryIdentity(compatibilityFile, identity);
                    if (readdirSync(compatibilityFile).length !== 0) {
                        throw new Error("Container worktree backpointer directory is no longer empty");
                    }
                    renameSync(compatibilityFile, quarantine.path);
                    assertQuarantinedIdentity(quarantine.path, identity, "directory");
                    // rmdir also rejects content added after the emptiness check.
                    rmdirSync(quarantine.path);
                    removePrivateQuarantine(quarantine);
                } catch (error) {
                    const preserved = pathExistsStrict(quarantine.path);
                    if (!preserved && pathExistsStrict(quarantine.directory)) removePrivateQuarantine(quarantine);
                    throw new Error(
                        `Container worktree backpointer repair failed: ${compatibilityFile}`
                        + (preserved ? `; displaced entry preserved at ${quarantine.path}` : ""),
                        { cause: error },
                    );
                }
                assertDirectoryIdentity(managementDirectory, parentIdentity);
                return ensureContainerWorktreeBackpointer(managementDirectory, containerGitFile);
            }
            throw new Error(
                `Container worktree backpointer is not a regular file: ${compatibilityFile}`,
            );
        }
        const identity = capturePathIdentity(compatibilityFile);
        normalizeWorktreeMetadataFile(
            compatibilityFile,
            expectedContent,
            identity,
        );
        assertDirectoryIdentity(managementDirectory, parentIdentity);
        return {
            path: compatibilityFile,
            identity: capturePathIdentity(compatibilityFile),
        };
    }
    try {
        writeFileSync(
            compatibilityFile,
            expectedContent,
            { flag: "wx", mode: 0o600 },
        );
        assertDirectoryIdentity(managementDirectory, parentIdentity);
        const identity = capturePathIdentity(compatibilityFile);
        if (readFileSync(compatibilityFile, "utf-8") !== expectedContent) {
            throw new Error(
                `Container worktree backpointer changed after creation: ${compatibilityFile}`,
            );
        }
        return { path: compatibilityFile, identity };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return ensureContainerWorktreeBackpointer(
                managementDirectory,
                containerGitFile,
            );
        }
        throw error;
    }
}

/**
 * Get additional Docker volume mounts needed for a worktree workspace.
 *
 * Git worktrees contain .git files (not directories) that reference the
 * source repo's .git directory via absolute or relative paths. These paths
 * don't resolve inside a Docker container because only the worktree directory
 * is mounted, not the source repo.
 *
 * Returns mounts for:
 * - Source repo's .git at the host's absolute path (for absolute gitdir refs)
 * - Source repo's .git at /project/<basename>/.git (for relative refs from submodules)
 * - Each nested git repo's .git directories similarly
 * - For Docker, mandatory registration guards at every exposed source alias
 */
export function getWorktreeGitMounts(
    worktreePath: string,
    required = false,
    containerWorkspacePath?: string,
): WorktreeGitMount[] {
    const resolved = resolve(worktreePath);
    const mounts: WorktreeGitMount[] = [];
    const protections: Omit<LinkedCheckout, "registrationAliases">[] = [];
    const protectedFiles = new Map<string, WorktreeMetadataSnapshot>();
    const seen = new Set<string>();
    const destinationSources = new Map<string, string>();

    function addMount(
        hostPath: string,
        containerPath: string,
        identity = captureDirectoryIdentity(hostPath),
        readonly = false,
    ): void {
        const existingSource = destinationSources.get(containerPath);
        if (existingSource && !sameObservedPath(existingSource, hostPath)) {
            throw new Error(
                `Conflicting Git mount sources target '${containerPath}': `
                + `'${existingSource}' and '${hostPath}'.`,
            );
        }
        destinationSources.set(containerPath, hostPath);
        const key = `${hostPath}:${containerPath}`;
        if (!seen.has(key)) {
            seen.add(key);
            mounts.push({ hostPath, containerPath, identity, presence: "core", ...(readonly ? { readonly } : {}) });
        } else if (Boolean(mounts.find(m => m.containerPath === containerPath)?.readonly) !== readonly) {
            throw new Error(`Conflicting Git mount access at '${containerPath}'.`);
        }
    }

    const rootGit = join(resolved, ".git");
    let unifiedSourceRoot: string | null = null;
    let trackedSourceRepositories: TrackedNestedRepository[] = [];
    if (pathExistsStrict(rootGit) && lstatSync(rootGit).isFile()) {
        try {
            unifiedSourceRoot = primarySourceRepositoryForWorktree(resolved);
            if (required && !unifiedSourceRoot) {
                throw new Error("worktree source ownership could not be established");
            }
            if (unifiedSourceRoot) {
                trackedSourceRepositories = trackedNestedRepositories(
                    unifiedSourceRoot,
                    required,
                );
            }
        } catch (error) {
            if (required) {
                throw new Error(`Required worktree metadata is invalid: ${rootGit}`, {
                    cause: error,
                });
            }
        }
    }
    const gitFiles = workspaceWorktreeGitFiles(
        resolved,
        required,
        trackedSourceRepositories,
    );
    const trackedSourceRepositoryByName = new Map(
        trackedSourceRepositories.map((entry) => [entry.name, entry]),
    );
    for (const gitFile of gitFiles) {
        let snapshot: StableGitLinkSnapshot;
        try {
            snapshot = stableGitLinkSnapshot(gitFile);
        } catch (error) {
            if (required) {
                throw new Error(`Required worktree metadata is invalid: ${gitFile}`, {
                    cause: error,
                });
            }
            continue;
        }
        if (snapshot.kind !== "worktree") {
            if (required) throw new Error(`Required worktree metadata is invalid: ${gitFile}`);
            continue;
        }
        const resolvedGitdir = snapshot.resolvedGitDirectory;
        const sourceGitDir = resolve(resolvedGitdir, "..", "..");
        const sourceIdentity = captureDirectoryIdentity(sourceGitDir);
        const repositoryRelativePath = relative(resolved, dirname(gitFile))
            .replace(/\\/g, "/");
        const sourceRepoDir = unifiedSourceRoot
            ? join(
                unifiedSourceRoot,
                ...repositoryRelativePath.split("/").filter(Boolean),
            )
            : dirname(sourceGitDir);
        const trackedSource = trackedSourceRepositoryByName.get(
            repositoryRelativePath,
        );
        if (trackedSource) {
            assertNestedRepositoryIdentity(trackedSource.path, trackedSource.identity);
            if (!sameDirectoryIdentity(
                sourceIdentity,
                trackedSource.identity.commonDirectory,
            )) {
                throw new Error(
                    `Tracked worktree common directory changed before mount: ${gitFile}`,
                );
            }
        }
        const validWorktree = trackedSource
            ? isValidWorktreeForNestedIdentity(
                dirname(gitFile),
                trackedSource.identity,
            )
            : isValidWorktree(dirname(gitFile), sourceRepoDir);
        if (!validWorktree) {
            throw new Error(`Worktree mount ownership could not be verified: ${gitFile}`);
        }
        assertStableGitLinkSnapshot(gitFile, snapshot);
        const { portableGitDirectory, publication } = normalizeWorktreeGitLink(
            gitFile,
            resolvedGitdir,
            snapshot.identity,
            snapshot.content,
        );
        const registrationFile = join(resolvedGitdir, "gitdir");
        const registrationIdentity = captureFileIdentity(registrationFile);
        const registrationContent = readFileSync(registrationFile, "utf-8");
        assertFileIdentity(registrationFile, registrationIdentity);
        const rawBackpointer = managementGitdirBackpointer(registrationFile);
        if (!rawBackpointer || !sameObservedPath(rawBackpointer, gitFile)) {
            throw new Error(
                `Worktree registration ownership could not be verified: ${registrationFile}`,
            );
        }
        const sourceBasename = basename(sourceRepoDir);
        const containerGitFileDirectory = containerWorkspacePath
            ? posix.join(
                containerWorkspacePath,
                relative(resolved, dirname(gitFile)).replace(/\\/g, "/"),
            )
            : dirname(gitFile);
        const sourceContainerPath = containerWorkspacePath
            ? containerGitSourceMountPath(
                containerGitFileDirectory,
                portableGitDirectory,
            )
            : sourceGitDir;
        addMount(sourceGitDir, sourceContainerPath, sourceIdentity);
        const relMountPath = `/project/${
            repositoryRelativePath || sourceBasename
        }/.git`;
        if (relMountPath !== sourceContainerPath) {
            addMount(sourceGitDir, relMountPath, sourceIdentity);
        }
        if (containerWorkspacePath) {
            assertFileIdentity(registrationFile, registrationIdentity);
            if (readFileSync(registrationFile, "utf-8") !== registrationContent) {
                throw new Error(
                    `Worktree registration changed during mount preparation: ${registrationFile}`,
                );
            }
            assertFileIdentity(registrationFile, registrationIdentity);
            const containerManagementDirectory = posix.resolve(
                containerGitFileDirectory,
                portableGitDirectory.replace(/\\/g, "/"),
            );
            const actualContainerGitFile = posix.join(
                containerGitFileDirectory,
                ".git",
            );
            const managementRelative = posix.relative(
                sourceContainerPath,
                containerManagementDirectory,
            );
            if (!managementRelative
                || managementRelative === ".."
                || managementRelative.startsWith("../")
                || posix.isAbsolute(managementRelative)) {
                throw new Error(
                    `Container worktree management path escapes its Git source mount: ${gitFile}`,
                );
            }
            const compatibility = ensureContainerWorktreeBackpointer(
                resolvedGitdir,
                actualContainerGitFile,
            );
            const commonPointer = join(resolvedGitdir, "commondir");
            protectedFiles.set(gitFile, publication);
            protectedFiles.set(compatibility.path, {
                identity: compatibility.identity,
                content: Buffer.from(actualContainerGitFile + "\n"),
            });
            protectedFiles.set(commonPointer, captureWorktreeMetadata(commonPointer));
            protections.push({
                gitFile, checkoutLink: actualContainerGitFile,
                registrations: dirname(resolvedGitdir), management: resolvedGitdir,
                activeRegistration: containerManagementDirectory,
                compatibility: compatibility.path, commonPointer,
            });
        }
        if (trackedSource) {
            assertNestedRepositoryIdentity(trackedSource.path, trackedSource.identity);
        }
    }

    // Resolve all aliases before overlaying any writable index. A submodule's
    // worktrees can also be reached through its parent's common Git mount.
    const sources = mounts.slice();
    for (const checkout of protections) {
        const registrationAliases = new Set<string>();
        for (const source of sources) {
            const suffix = relative(source.hostPath, checkout.registrations).replace(/\\/g, "/");
            if (suffix !== ".." && !suffix.startsWith("../") && !isAbsolute(suffix)) {
                registrationAliases.add(posix.join(source.containerPath, suffix));
            }
        }
        if (!registrationAliases.has(posix.dirname(checkout.activeRegistration))) {
            throw new Error(`Missing protected Git registration mount: ${checkout.gitFile}`);
        }
        for (const mount of metadataMounts({ ...checkout, registrationAliases: [...registrationAliases] })) {
            const file = protectedFiles.get(mount.hostPath);
            if (file && !worktreeMetadataMatches(mount.hostPath, file)) {
                throw new Error(`Worktree metadata changed during mount preparation: ${mount.hostPath}`);
            }
            addMount(mount.hostPath, mount.containerPath, file?.identity, mount.readonly);
        }
    }
    return mounts;
}

// === Broken Worktree Detection & Fix ===

export interface BrokenWorktreeEntry {
    name: string;
    sourcePath: string;
    destPath: string;
}

/**
 * Check if a directory is a valid git worktree of a given source repo.
 * Returns true only if:
 *   - The directory has a .git file (not directory)
 *   - The gitdir reference points back to the source repo's .git/worktrees/
 *
 * Uses direct .git file parsing + realpathSync instead of git rev-parse
 * to handle symlinks and macOS path resolution differences.
 */
export function isValidWorktree(
    dirPath: string,
    sourceRepoPath: string,
    reportFailure?: (reason: string) => void,
): boolean {
    const refuse = (reason: string): false => {
        reportFailure?.(reason);
        return false;
    };
    if (!existsSync(dirPath)) return refuse("workspace directory is missing");
    try {
        captureDirectoryIdentity(dirPath);
    } catch {
        return refuse("workspace path is not a real directory");
    }

    const gitPath = join(dirPath, ".git");
    if (!existsSync(gitPath)) return refuse("workspace .git file is missing");

    // Must be a file (gitlink), not a directory — directories are regular repos
    try {
        if (!lstatSync(gitPath).isFile()) return refuse("workspace .git is not a file");
    } catch {
        return refuse("workspace .git file cannot be inspected");
    }

    // Read and parse the .git file to get the gitdir reference
    try {
        const sourceIdentity = captureNestedRepositoryIdentity(sourceRepoPath);
        const content = readFileSync(gitPath, "utf-8").trim();
        const match = content.match(/^gitdir:\s*(.+)$/);
        if (!match) return refuse("workspace .git link is invalid");

        const gitdirPath = match[1].trim();
        const resolvedGitdir = resolve(dirPath, gitdirPath);
        const gitdirObserved = lstatSync(resolvedGitdir);
        if (!gitdirObserved.isDirectory() || gitdirObserved.isSymbolicLink()) {
            return refuse("management entry is not a real directory");
        }
        const registeredGitFile = readFileSync(
            join(resolvedGitdir, "gitdir"),
            "utf-8",
        ).trim();
        if (!registeredGitFile) return refuse("management backpointer is empty");
        try {
            const registeredPath = isAbsolute(registeredGitFile)
                ? registeredGitFile
                : resolve(resolvedGitdir, registeredGitFile);
            if (!sameDirectExistingObject(registeredPath, gitPath)) {
                return refuse("management backpointer does not name the workspace .git file");
            }
        } catch {
            return refuse("management backpointer cannot be resolved");
        }

        // gitdir format: <source>/.git/worktrees/<name>
        // Navigate up to find the common .git dir
        const commonGitDir = resolve(resolvedGitdir, "..", "..");

        // Compare with realpathSync to handle symlinks (common on macOS).
        // Observation failure cannot establish destructive ownership.
        try {
            const sourceGitRealpath = sourceIdentity.commonDirectory.realpath;
            if (!sameExistingObject(commonGitDir, sourceGitRealpath)) {
                return refuse("management entry belongs to a different common Git directory");
            }
            const managementRootPath = join(sourceGitRealpath, "worktrees");
            const managementRootObserved = lstatSync(managementRootPath);
            if (!managementRootObserved.isDirectory() || managementRootObserved.isSymbolicLink()) {
                return refuse("source worktree management root is not a real directory");
            }
            if (!isSourceWorktreeManagementRoot(dirname(resolvedGitdir), sourceGitRealpath)) {
                return refuse("workspace Git link crosses an untrusted management root");
            }
            const managementRoot = observedRealpath(managementRootPath);
            const managementEntry = observedRealpath(resolvedGitdir);
            if (!sameExistingObject(dirname(managementEntry), managementRoot)) {
                return refuse("management entry is outside the source worktrees directory");
            }
            const listed = listWorktrees({
                cwd: sourceIdentity.directory.realpath,
                env: pinnedNestedRepositoryEnvironment(sourceIdentity),
            });
            if (!listed) return refuse("git worktree list failed");
            assertNestedRepositoryIdentity(sourceRepoPath, sourceIdentity);
            const expectedPath = observedRealpath(dirPath);
            const records = listed.filter(({ path }) => sameDirectExistingObject(
                isAbsolute(path) ? path : resolve(resolvedGitdir, path), expectedPath,
            ));
            if (records.some(({ prunable }) => !prunable)) return true;
            if (records.length > 0) return refuse("Git marks the workspace registration prunable");
            return refuse("Git registry has no record for the relinked workspace path");
        } catch {
            return refuse("source Git registry or path identity could not be inspected");
        }
    } catch {
        return refuse("workspace Git metadata could not be inspected");
    }
}

/**
 * Detect nested git repo directories in a workspace that have content
 * but are NOT valid worktrees of the source repo.
 *
 * These are "broken" entries that need user intervention (backup + recreate).
 * Only operates in unified mode (source is a git repo).
 */
export function detectBrokenWorktrees(
    sourcePath: string,
    wsPath: string,
): BrokenWorktreeEntry[] {
    const resolved = resolve(sourcePath);

    if (!hasGitMetadata(resolved)) {
        return [];
    }

    const broken: BrokenWorktreeEntry[] = [];
    const sourceEntries = scanUnifiedNestedRepositories(
        resolved,
        {
            strict: true,
            allowRegisteredWorktrees: Boolean(
                primarySourceRepositoryForWorktree(resolved),
            ),
        },
    );

    for (const entry of sourceEntries) {
        if (!entry.isGitRepo) continue;

        const destPath = join(wsPath, entry.name);
        if (!existsSync(destPath)) continue;

        try {
            const contents = readdirSync(destPath);
            if (contents.length === 0) continue; // Empty — handled by repairWorkspace
        } catch {
            continue;
        }

        // Has content — check if it's a valid worktree
        if (isValidWorktree(destPath, entry.path)) {
            continue; // Valid, nothing broken
        }

        broken.push({
            name: entry.name,
            sourcePath: entry.path,
            destPath,
        });
    }

    return broken;
}

/**
 * Fix a broken worktree entry by:
 * 1. Backing up existing content (rename to .ccc-backup)
 * 2. Creating a proper git worktree
 * 3. Restoring non-.git files from the backup
 * 4. Cleaning up the backup
 *
 * If worktree creation fails, the backup is restored and null is returned.
 */
export function fixBrokenWorktree(
    sourcePath: string,
    wsPath: string,
    repoName: string,
    branch: string,
    confirmed = false,
    cleanupOperations: {
        removeMergedBackup?: (path: string) => void;
    } = {},
): WorktreeRepoResult | null {
    return noted("repair", sourcePath, wsPath, branch, () => withSanitizedGitRepositoryEnvironment(() => fixBrokenWorktreeSanitized(
        sourcePath,
        wsPath,
        repoName,
        branch,
        confirmed,
        cleanupOperations,
    )));
}

function noticeSkippedDependencyTrees(destPath: string, merge: PreservedContentMerge): void {
    process.stderr.write(
        `[ccc] NOTE: Recreated ${terminalSafe(destPath)} without ignored generated dependency trees that may contain platform-specific links.\n`
        + `      Skipped: ${merge.skippedIgnoredDependencyTrees.map((tree) => terminalSafe(tree.destinationPath)).join(", ")}\n`
        + "      Run the repository's package-manager install command in the repaired worktree.\n",
    );
}

const brokenWorkspaceRepair = createBrokenWorkspaceRepair<WorkspaceRepairNativeAuthority>({
    ...sharedRepairPorts,
    runPreparedWorktreeAdd: addedForRepair,
    registrationToDisplace: (...args) => registrationToDisplace(...args),
    createPrivateQuarantine: (...args) => createPrivateQuarantine(...args),
    assertQuarantinedIdentity: (...args) => assertQuarantinedIdentity(...args),
    rollbackQuarantinedPath: (...args) => rollbackQuarantinedPath(...args),
    removePrivateQuarantine: (...args) => removePrivateQuarantine(...args),
    commitQuarantinedMissingWorktreeRegistration: (...args) => commitQuarantinedMissingWorktreeRegistration(...args),
    warnDisplacedWorktreeRegistration: (...args) => warnDisplacedWorktreeRegistration(...args),
    warnWorktreeRepairFailure: (...args) => warnWorktreeRepairFailure(...args),
    mergePreservingContent: (...args) => mergePreservingContent(...args),
    readDirectoryEntries: path => readdirSync(path),
    renameBrokenCheckout: (source, destination) => renameSync(source, destination),
    startDeleting: quarantine => quarantine.note.change({ state: "deleting" }),
    keepRegistration: registration => registration.location.note.forget(),
    createPreservedContentMerge: (worktreeRoot, quarantine) => createPreservedContentMerge(worktreeRoot, quarantine.directory),
    createContentConflictError: (path, merge) => new WorktreeContentConflictError(path, merge.conflicts),
    defaultRemoveMergedBackup: () => (path: string) => rmSync(path, { recursive: true, force: true }),
    unlinkMergeDependencyLinks: merge => unlinkCapturedIgnoredDependencyLinks(merge.skippedIgnoredDependencyTrees),
    noticeSkippedDependencyTrees,
});

function fixBrokenWorktreeSanitized(
    sourcePath: string,
    wsPath: string,
    repoName: string,
    branch: string,
    confirmed: boolean,
    cleanupOperations: {
        removeMergedBackup?: (path: string) => void;
    },
): WorktreeRepoResult | null {
    return brokenWorkspaceRepair.fixBrokenWorktreeSanitized(sourcePath, wsPath, repoName, branch, confirmed, cleanupOperations);
}


const workspaceRemovalDispatch = createWorkspaceRemovalDispatch<DirectoryIdentity, ReturnType<typeof pathContent>, RemoveResult>({
    validateBranch: branch => validateBranchName(branch),
    resolveSource: sourcePath => resolve(sourcePath),
    workspacePath: (sourcePath, branch) => getWorkspacePath(sourcePath, branch),
    destinationExists: path => existsSync(path),
    assertRequestedBranch: (destinationPath, branch, sourcePath, force) => assertWorkspaceBranch(
        destinationPath, branch, spawnSync, sourcePath,
        { allowTrackedGitlinks: true, allowMissingRepositories: true, allowDetached: force },
    ),
    observeUnreachableRepositories: (destinationPath, unreachable, sourcePath) => {
        const repositories = scanUnifiedNestedRepositories(destinationPath, {
            allowRegisteredWorktrees: true, openingExistingWorkspace: true, unreachable,
        });
        // A submodule that only the workspace has initialized may hold commits that exist nowhere else.
        for (const { name, path } of repositories) {
            if (gitLinkKind(join(path, ".git")) === "gitlink" && !hasGitMetadata(join(sourcePath, name))) unreachable.push(path);
        }
    },
    observePathContent: path => pathContent(path),
    captureWorkspaceIdentity: path => captureDirectoryIdentity(path),
    sourceHasGitMetadata: sourcePath => hasGitMetadata(sourcePath),
    removeUnified: (request, identity) => removeUnifiedWorkspace(request, identity),
    removeMulti: (request, identity) => removeMultiRepoWorkspace(request, identity),
});

/**
 * Remove a workspace: remove git worktrees, delete copied items, remove directory.
 *
 * Without --force:
 *   - Dirty worktrees are reported as errors
 *   - Non-empty workspace directory is reported as error
 *
 * With --force:
 *   - Dirty worktrees are force-removed
 *   - Remaining files are deleted
 */
export function removeWorkspace(sourcePath: string, branch: string, opts?: { force?: boolean }): RemoveResult {
    const outcome = noted("remove", sourcePath, getWorkspacePath(resolve(sourcePath), branch), branch,
        () => workspaceRemovalDispatch.removeWorkspace(sourcePath, branch, opts));
    switch (outcome.kind) {
        case "missing":
            throw new Error(`Workspace not found: ${outcome.destinationPath}`);
        case "unmanaged":
            return { removed: [], errors: outcome.paths.map(({ path, content }) => unmanagedPathRefusal(path, content)) };
        case "dispatched":
            return outcome.result;
    }
}

/** The repositories that a workspace of this source has working trees of, as names below it. */
export function workspaceRepositoryNames(sourcePath: string): string[] {
    const source = resolve(sourcePath);
    const entries = hasGitMetadata(source)
        ? scanUnifiedNestedRepositories(source, {
            strict: true, allowRegisteredWorktrees: Boolean(primarySourceRepositoryForWorktree(source)),
        })
        : scanDirectory(source, { strict: true });
    return entries.filter(({ isGitRepo }) => isGitRepo).map(({ name }) => name);
}

const removeUnifiedWorkspace = createUnifiedWorkspaceRemoval<
    DirectoryIdentity,
    NestedRepositoryIdentity,
    ReturnType<typeof ensureNestedWorktreeParent>,
    WorktreeRegistrationFence,
    string
>({
    scanSource: (request) => scanUnifiedNestedRepositories(request.repositoryPath, {
        strict: true,
        allowRegisteredWorktrees: Boolean(primarySourceRepositoryForWorktree(request.repositoryPath)),
    }),
    destinationPath: (request, name) => join(request.destinationPath, name),
    pathExists: existsSync,
    captureSourceIdentity: captureNestedRepositoryIdentity,
    captureDestinationFence: (request, destination) => ensureNestedWorktreeParent(
        request.destinationPath, destination, new Map<string, DirectoryIdentity>(), false,
    ),
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    assertSourceIdentity: assertNestedRepositoryIdentity,
    assertDestinationFence: (request, destination, fence) => assertNestedWorktreeDestinationFence(
        request.destinationPath, destination, fence,
    ),
    metadataExists: (destination) => existsSync(join(destination, ".git")),
    metadataKind: (destination) => gitLinkKind(join(destination, ".git")),
    unreachableRecordedPath: unreachableRecordedGitPath,
    isTrackedGitlink: (request, repositories, entry) => isNestedTrackedGitlink(
        request.destinationPath, repositories, entry,
    ),
    inspectNestedStatus: (destination, mode) => {
        const status = spawnSync("git", [
            "status",
            "--porcelain=v1",
            // Whole ignored folders are named once, so a dependency tree does not outgrow the output buffer.
            ...(mode === "ignored" ? ["--ignored", "--untracked-files=normal"] : ["--untracked-files=all"]),
        ], {
            cwd: destination, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return status.error || status.status !== 0
            ? { kind: "failed", readDetail: () => (status.stderr ?? "").trim() || status.error?.message || "" }
            : {
                kind: "observed",
                readContent: () => (status.stdout ?? "").split("\n")
                    .filter(line => mode === "ordinary" || line.startsWith("!! ")).join("\n").trim(),
            };
    },
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    pathContent,
    unmanagedPathRefusal,
    unreadablePathRefusal: (destination) => `ccc cannot delete a directory it cannot read: ${terminalSafe(destination)}`
        + " — make it readable, then re-run with -f",
    captureDirectoryIdentity,
    captureRegistration: (request, source, destination, identity) => captureExistingWorktreeRegistrationFence(
        source, destination, request.branch, identity, request.options?.force === true,
    ),
    removeRegisteredNested: (request, source, destination, identity, registration, force, sourceIdentity, guard, veto) => removeRegisteredWorktree(
        source, destination, identity, force, dirname(request.destinationPath), registration,
        pinnedNestedRepositoryEnvironment(sourceIdentity), guard, veto,
    ),
    relayEntryError: relayNestedRemovalError,
    assertRootOwnership: (request) => assertWorkspaceRootOwnership(request.destinationPath, request.repositoryPath),
    inspectRootBranch: (request) => {
        const result = spawnSync("git", currentRefArguments, {
            cwd: request.destinationPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        const observedBranch = currentBranch(result);
        return { failed: !observedBranch, observedBranch };
    },
    inspectRootStatus: (request, sourceEntries, target, mode) => {
        const status = spawnSync("git", [
            "status",
            "--porcelain=v1",
            ...(mode === "ignored" ? ["--ignored"] : []),
            "--untracked-files=all",
            ...(mode === "ordinary" ? ["--ignore-submodules=all"] : []),
            "--",
            ".",
            ...sourceEntries.map(({ name }) => `:(exclude,literal)${name}`),
        ], {
            cwd: target.kind === "quarantined" ? target.root : request.destinationPath,
            encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return status.error || status.status !== 0
            ? { kind: "failed", readDetail: () => (status.stderr ?? "").trim() || status.error?.message || "" }
            : { kind: "observed", readContent: () => (status.stdout ?? "").trim() };
    },
    workspaceName: (request) => basename(request.destinationPath),
    sourceName: (request) => basename(request.repositoryPath),
    removeRegisteredRoot: (request, identity, registration, veto) => removeRegisteredWorktree(
        request.repositoryPath, request.destinationPath, identity, true,
        dirname(request.destinationPath), registration, undefined, undefined, veto,
    ),
});

/** Whether two files, links or folders hold the same. What cannot be read counts as different, because nobody knows. */
function isSameContent(first: string, second: string): boolean {
    try {
        const [a, b] = [lstatSync(first), lstatSync(second)];
        if (a.isSymbolicLink() || b.isSymbolicLink()) {
            return a.isSymbolicLink() && b.isSymbolicLink() && readlinkSync(first) === readlinkSync(second);
        }
        if (a.isDirectory() && b.isDirectory()) {
            // A pipe or socket was never copied.
            const names = readdirSync(first).filter(name => isCopied(join(first, name))).sort(), others = readdirSync(second).sort();
            return names.length === others.length
                && names.every((name, index) => name === others[index] && isSameContent(join(first, name), join(second, name)));
        }
        return a.isFile() && b.isFile() && a.size === b.size && readFileSync(first).equals(readFileSync(second));
    } catch {
        return false;
    }
}

/** What `git worktree remove` would refuse for, asked without starting the removal. */
function worktreeRemovalRefusal(source: string, destination: string, force: boolean): string | null {
    const gitDirectory = stableGitLinkSnapshot(join(destination, ".git")).resolvedGitDirectory;
    if (pathExistsStrict(join(gitDirectory, "locked"))) {
        return `worktree is locked. Unlock it first: git -C ${pasteableArgument(source)} worktree unlock ${pasteableArgument(destination)}`;
    }
    if (force) return null;
    const identity = captureNestedRepositoryIdentity(destination);
    const status = spawnSync("git", [
        "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none",
    ], {
        cwd: identity.directory.realpath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: Number.POSITIVE_INFINITY,
        env: pinnedNestedRepositoryEnvironment(identity),
    });
    if (status.error || status.status !== 0) {
        return (status.stderr ?? "").trim() || status.error?.message || "unable to inspect worktree status";
    }
    if (status.stdout.trim()) return "contains modified or untracked files, use --force to delete it";
    if (pathExistsStrict(join(gitDirectory, "modules"))
        || trackedGitlinkPaths(destination, true).some((name) => pathExistsStrict(join(destination, name, ".git")))) {
        return "contains submodules, use --force to delete it";
    }
    return ignoredContentRefusal(destination);
}

/** Git deletes ignored files together with a worktree and does not ask for --force, so this has to be asked before. */
function ignoredContentRefusal(worktreePath: string): string | null {
    const status = withSanitizedGitRepositoryEnvironment(() => spawnSync(
        "git", ["status", "--porcelain=v1", "--ignored", "--untracked-files=normal"],
        { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: Number.POSITIVE_INFINITY },
    ));
    if (status.error || status.status !== 0) {
        return (status.stderr ?? "").trim() || status.error?.message || "unable to inspect ignored worktree content";
    }
    return /^!! /m.test(status.stdout) ? "worktree contains ignored files, use --force to delete it" : null;
}

const removeMultiRepoWorkspace = createMultiWorkspaceRemoval<
    DirectoryIdentity, DirectoryIdentity, WorktreeRegistrationFence
>({
    scanSource: (request) => scanDirectory(request.repositoryPath, { strict: true }),
    destinationPath: (request, name) => join(request.destinationPath, name),
    pathExists: existsSync,
    assertWorkspaceIdentity: (request, identity) => assertDirectoryIdentity(request.destinationPath, identity),
    worktreeMatches: (source, destination) => isValidWorktree(destination, source),
    unmanagedPathRefusal: (destination) => unmanagedPathRefusal(destination, pathContent(destination)),
    captureWorktreeIdentity: captureDirectoryIdentity,
    captureRegistration: (request, source, destination, identity) => captureExistingWorktreeRegistrationFence(
        source,
        destination,
        request.branch,
        identity,
        request.options?.force === true,
    ),
    repositoryRefusal: (request, source, destination) => worktreeRemovalRefusal(
        source, destination, request.options?.force === true,
    ),
    removeRegisteredEntry: (request, source, destination, identity, receipt, force) => removeRegisteredWorktree(
        source,
        destination,
        identity,
        force,
        dirname(request.destinationPath),
        receipt,
        undefined,
        undefined,
        force ? undefined : (quarantinedPath) => {
            const refusal = ignoredContentRefusal(quarantinedPath);
            if (refusal !== null) throw new Error(refusal);
        },
    ),
    scanWorkspace: (request) => scanDirectory(request.destinationPath, { strict: true }),
    copiedEntryDiffers: (source, destination) => !isSameContent(source, destination),
    captureCopiedIdentity: capturePathIdentity,
    quarantineCopiedEntry: (request, destination, identity) => removePathByQuarantine(
        destination,
        identity,
        dirname(request.destinationPath),
    ),
    remainingNames: (request) => readdirSync(request.destinationPath),
    quarantineWorkspace: (request, identity) => removeDirectoryByQuarantine(request.destinationPath, identity),
    relayEntryError: relayNestedRemovalError,
});
