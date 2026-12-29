import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isElsewhere, namedPlace } from "../../real-path.js";
import { iterateWorkspaceSourceBasenames } from "../domain/workspace-naming.js";
import {
    assertDirectoryIdentity, assertFileIdentity, assertPathIdentity, captureDirectoryIdentity, captureFileIdentity,
    capturePathIdentity, type DirectoryIdentity, observedRealpath, pathExistsStrict, sameDirectExistingObject,
    sameDirectoryIdentity, sameCanonicalObject, sameExistingObject, sameObservedPath, sameSpelling,
} from "./file-identity.js";
import { listWorktrees } from "./git-queries.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, type NestedRepositoryIdentity,
    pinnedNestedRepositoryEnvironment,
} from "./repository-identity.js";
import { errorChain } from "./terminal-text.js";

export type GitLinkKind = "directory" | "worktree" | "gitlink";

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

export function isBrokenWorktreeLink(error: unknown): boolean {
    for (const link of errorChain(error)) {
        if (link[BROKEN_WORKTREE_LINK as unknown as string] === true) return true;
    }
    return false;
}

export function gitLinkKind(gitPath: string): GitLinkKind {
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
        lstatSync(namedPlace(dirname(gitPath), match[1].trim()));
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
        let registeredPath: string;
        try {
            registeredPath = namedPlace(gitDir, registeredGitFile, dirname(gitPath));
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
        const commonGitDir = namedPlace(gitDir, commonDir, dirname(gitPath));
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

export function isSourceWorktreeManagementRoot(
    candidate: string,
    commonGitDirectory: string,
): boolean {
    const expected = join(commonGitDirectory, "worktrees");
    const resolvedCandidate = resolve(candidate);
    const resolvedExpected = resolve(expected);
    if (!sameSpelling(resolvedCandidate, resolvedExpected)
        && !sameCanonicalObject(candidate, expected)
        && !(basename(candidate) === "worktrees"
            && sameCanonicalObject(dirname(candidate), commonGitDirectory))) return false;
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

export function isLinkedWorktree(path: string): boolean {
    const gitFile = join(path, ".git");
    return pathExistsStrict(gitFile) && gitLinkKind(gitFile) === "worktree";
}

/** Where a repository has its data, if a file in the folder says it. */
function separateGitDirectory(repositoryPath: string): string | null {
    const recorded = readFileSync(join(repositoryPath, ".git"), "utf-8").trim().match(/^gitdir:\s*(.+)$/)?.[1];
    const directory = recorded && resolve(repositoryPath, recorded);
    return directory && !isElsewhere(directory, repositoryPath) && existsSync(directory) ? observedRealpath(directory) : null;
}

export function primarySourceRepositoryForWorktree(
    worktreePath: string,
): string | null {
    const gitFile = join(worktreePath, ".git");
    if (!isLinkedWorktree(worktreePath)) return null;
    const content = readFileSync(gitFile, "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (!match) return null;
    const worktreeGitDirectory = namedPlace(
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
    // A bare repository has worktrees only, and one with its data elsewhere (`git init --separate-git-dir`) lists the place of these.
    // The folder that a workspace was made from stands beside it and gave it its name.
    for (const name of iterateWorkspaceSourceBasenames(basename(worktreePath))) {
        const candidate = join(dirname(worktreePath), name);
        const git = join(candidate, ".git");
        // Also a folder around a bare repository, whose `.git` file leads to it.
        const isSource = listed[0]?.bare && listed.some(({ path }) => sameObservedPath(path, candidate))
            || pathExistsStrict(git) && lstatSync(git).isFile() && separateGitDirectory(candidate) === observedRealpath(commonGitDirectory);
        if (isSource && isValidWorktree(worktreePath, candidate)) return candidate;
    }
    return null;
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
export function recordedGitPathUnreachableHere(gitPath: string): string | null {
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

export const UNREACHABLE_PATH_CODES: readonly string[] = ["ENOENT", "ENOTDIR"];

/**
 * The Git directory a `.git` FILE points at, or null when the file is unreadable or is not
 * a gitfile at all. Resolution matches Git's own: the recorded path is taken relative to the
 * directory holding the gitfile.
 */
export function gitFileRecordedDirectory(gitPath: string): string | null {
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
export function isLinkedWorktreeCheckout(path: string): boolean {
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

/** The `.git` file that a registration names for the working tree at `tree`. A full path stays as it is written: a container may have written it. */
export function managementGitdirBackpointer(managementGitdir: string, tree: string): string {
    const recorded = readFileSync(managementGitdir, "utf-8").trim(), place = namedPlace(dirname(managementGitdir), recorded, tree);
    return isAbsolute(recorded) ? recorded : place;
}

export type StableGitLinkSnapshot = {
    identity: DirectoryIdentity;
    content: string;
    kind: GitLinkKind;
    resolvedGitDirectory: string;
};

export function stableGitLinkSnapshot(gitFile: string): StableGitLinkSnapshot {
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
        resolvedGitDirectory: namedPlace(dirname(gitFile), match[1].trim()),
    };
}

export function assertStableGitLinkSnapshot(
    gitFile: string,
    snapshot: StableGitLinkSnapshot,
): void {
    assertPathIdentity(gitFile, snapshot.identity);
    if (readFileSync(gitFile, "utf-8") !== snapshot.content) {
        throw new Error(`Worktree metadata changed after ownership validation: ${gitFile}`);
    }
    assertPathIdentity(gitFile, snapshot.identity);
}

export function isValidWorktreeForNestedIdentity(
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
        const registeredGitFile = managementGitdirBackpointer(registrationFile, worktreePath);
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
        const resolvedGitdir = namedPlace(dirPath, gitdirPath);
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
            const registeredPath = namedPlace(resolvedGitdir, registeredGitFile, dirPath);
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
