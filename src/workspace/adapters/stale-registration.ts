import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { commandsToFreeBranch, type UnreachableRegistration, type WorkspaceStrandedRegistration } from "../domain/removal-result.js";
import {
    assertDirectoryIdentity, assertFileIdentity, captureDirectoryIdentity, captureFileIdentity, type DirectoryIdentity,
    type FileIdentity, pathExistsStrict, sameObservedPath,
} from "./file-identity.js";
import { managementGitdirBackpointer } from "./git-links.js";
import { hasGitMetadata, listWorktrees, registeredWorktreePath } from "./git-queries.js";
import {
    assertQuarantinedIdentity, createPrivateQuarantine, type QuarantineLocation, removePrivateQuarantine,
    rollbackQuarantinedPath,
} from "./quarantine.js";
import { missingWorktreeManagementMatches, type MissingWorktreeRegistrationFence } from "./registration.js";
import { noticeKeptSubmodules } from "./repository-notices.js";
import { scanSourceDirectory, scanUnifiedNestedRepositories } from "./repository-scan.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

export type QuarantinedMissingWorktreeRegistration = {
    fence: MissingWorktreeRegistrationFence;
    location: QuarantineLocation;
    parentIdentity: DirectoryIdentity;
    tree: CapturedDirectoryTree;
};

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
 * which names no remedy. `git worktree remove` for the named path is the whole fix. Not
 * `git worktree prune`: it also forgets the working trees whose drive is not connected now and
 * those made in a container, with every commit that only they have.
 *
 * Best effort by construction: this runs after a successful removal and must never turn one
 * into a failure, so every step that can throw is contained.
 */
// `held` with the paths because `git worktree unlock` and `remove` take the worktree PATH —
// measured, without one they exit 129 with a usage line. Naming only the repository sent the most-stuck
// operator to a usage error, which is the same shape as sending them to a command that does
// nothing; that was the defect the locked branch was added to avoid.
export type StrandedBranchRegistration = WorkspaceStrandedRegistration;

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
            : scanSourceDirectory(resolved, { strict: false });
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
            const registry = hostGit(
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
            // entry is where the operator is MOST stuck, since Git keeps it until it is unlocked, and
            // two holders means there is MORE to clean up, not less. Inheriting either made
            // `ccc rm -f` print "Workspace removed." and nothing else.
            const held = registrationsHoldingBranch(repository, branch);
            if (held.length === 0) continue;
            stranded.push({ repository, held });
        } catch {
            // A repository we cannot inspect is one we cannot advise about.
        }
    }
    return stranded;
}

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
        .map(({ path, locked }) => {
            // Git doesn't remove a path that isn't a full one here, such as one of Windows seen from Linux.
            const registration = isAbsolute(path) ? undefined : registrationRecording(repositoryPath, path);
            return { path, locked: locked !== undefined, ...(registration === undefined ? {} : { registration }) };
        });
}

/** Git's folder of the registration that records exactly this path. */
function registrationRecording(repositoryPath: string, path: string): string | undefined {
    const { status, stdout } = hostGit("git", ["rev-parse", "--git-common-dir"], { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    if (status !== 0) return undefined;
    const root = join(resolve(repositoryPath, (stdout ?? "").trim()), "worktrees");
    return readdirSync(root).map((name) => join(root, name)).find((entry) => {
        try {
            return readFileSync(join(entry, "gitdir"), "utf-8").trim() === `${path}/.git`;
        } catch {
            return false;
        }
    });
}

/** The commands that make Git forget the deleted folders in which it still has a branch checked out. */
export function commandsToFree(repositoryPath: string, branch: string): string[] {
    return commandsToFreeBranch({ repository: repositoryPath, held: registrationsHoldingBranch(repositoryPath, branch) }, pasteableArgument);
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
export function registrationToDisplace(
    repositoryPath: string,
    destinationPath: string,
    branch: string,
): UnreachableRegistration | null {
    const candidates = registrationsHoldingBranch(repositoryPath, branch)
        .filter((holder) => !sameObservedPath(holder.path, destinationPath))
        .filter((holder) => !holder.locked);
    return candidates.length === 1 ? candidates[0] : null;
}

export function captureMissingWorktreeRegistrationFence(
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
    const [{ path: registeredPath, head: expectedOid, branch: registeredBranch, locked }] = records;
    if (locked !== undefined) {
        throw new Error(`Stale worktree registration is locked: ${worktreePath}`
            + `\nIf the working tree that was there is gone for good, run: git -C ${pasteableArgument(repositoryPath)} worktree unlock -- ${pasteableArgument(worktreePath)}\nThen run this command again.`);
    }
    if (registeredBranch !== expectedRef || !expectedOid) {
        const had = registeredBranch ? `the branch ${terminalSafe(registeredBranch.replace(/^refs\/heads\//, ""))}` : `commit ${expectedOid} and no branch`;
        throw new Error(`Stale worktree registration belongs to another branch: ${worktreePath}`
            + `\nThe folder is gone, and it had ${had}.`
            + (registeredBranch || !expectedOid ? "" : ` To keep that commit: git -C ${pasteableArgument(repositoryPath)} branch <name> ${expectedOid}`)
            + `\nTo let Git forget the folder: git -C ${pasteableArgument(repositoryPath)} worktree remove --force -- ${pasteableArgument(registeredPath)}\nThen run this command again.`);
    }
    const branchHead = hostGit(
        "git",
        ["rev-parse", "--verify", "--quiet", `${expectedRef}^{commit}`],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (branchHead.error || branchHead.status !== 0
        || (branchHead.stdout ?? "").trim() !== expectedOid) {
        throw new Error(`Stale worktree branch ownership changed: ${worktreePath}`);
    }
    const common = hostGit(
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
            const registeredGitFile = managementGitdirBackpointer(gitdirPath, worktreePath);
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

export function quarantineMissingWorktreeRegistration(
    repositoryPath: string,
    worktreePath: string,
    fence: MissingWorktreeRegistrationFence,
    requireMissingDestination = false,
    /** The working tree whose repair needs its place. */
    checkout = worktreePath,
): QuarantinedMissingWorktreeRegistration {
    const recordedPath = dirname(managementGitdirBackpointer(
        join(fence.managementIdentity.realpath, "gitdir"), worktreePath,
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

/** Sets aside what Git has written down about a deleted folder, so that a working tree can be made there again. */
export function displaceMissingRegistration(repositoryPath: string, worktreePath: string, branch: string): QuarantinedMissingWorktreeRegistration | null {
    if (pathExistsStrict(worktreePath)) return null;
    const fence = captureMissingWorktreeRegistrationFence(repositoryPath, worktreePath, branch);
    return fence && quarantineMissingWorktreeRegistration(repositoryPath, worktreePath, fence, true);
}

/** Once a new working tree has taken the place. What was set aside stays: it can hold the only trace of staged work. */
export function keepDisplacedRegistration(worktreePath: string, { location }: QuarantinedMissingWorktreeRegistration): void {
    location.note.forget();
    process.stderr.write(
        `[ccc] NOTE: Preserved the previous Git worktree registration for ${terminalSafe(worktreePath)} at ${terminalSafe(location.path)}. If the old workspace reappears, do not use it until its Git link is repaired.\n`,
    );
}

export function restoreQuarantinedMissingWorktreeRegistration(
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

export type CapturedDirectoryTree = {
    identity: DirectoryIdentity;
    files: Array<{ name: string; identity: FileIdentity; written: string }>;
    directories: Array<{ name: string; tree: CapturedDirectoryTree }>;
};

/** Shows whether a file was written to, without reading it: a registration can hold whole submodules. */
function lastWrite(path: string): string {
    const { size, mtimeNs } = lstatSync(path, { bigint: true });
    return `${size}:${mtimeNs}`;
}

export function captureDirectoryTree(path: string, depth = 0): CapturedDirectoryTree {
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

export function assertCapturedDirectoryTree(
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

/** The last name of something before it is gone. A folder gets it when nothing is in it any more. */
export const emptied = ".ccc-delete-";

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
                `${emptied}${randomBytes(16).toString("hex")}`,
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
            `${emptied}${randomBytes(16).toString("hex")}`,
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

/** Git keeps the submodules of a working tree in its registration, with commits that may be nowhere else. */
export const holdsSubmodules = (registration: string): boolean => {
    const modules = join(registration, "modules");
    return pathExistsStrict(modules) && readdirSync(modules).length > 0;
};

export function commitQuarantinedMissingWorktreeRegistration(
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
    if (holdsSubmodules(registration.location.path)) {
        noticeKeptSubmodules(registration.fence.managementIdentity.realpath, registration.location.path);
        return registration.location.note.forget();
    }
    registration.location.note.change({ state: "deleting" });
    removeCapturedDirectoryTree(registration.location.path, registration.tree);
    if (pathExistsStrict(registration.location.path)) {
        throw new Error("Failed to remove quarantined stale worktree registration.");
    }
    removePrivateQuarantine(registration.location);
}
