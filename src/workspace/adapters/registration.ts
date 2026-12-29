import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { slashes } from "../../git/adapters/files.js";
import { hostGit } from "../../git/adapters/host-git.js";
import { namedPlace } from "../../real-path.js";
import {
    assertDirectoryIdentity, assertFileIdentity, captureDirectoryIdentity, captureFileIdentity, type DirectoryIdentity,
    type FileIdentity, observedRealpath, pathExistsStrict, sameObservedPath, spellingOfGit,
} from "./file-identity.js";
import {
    captureWorktreeMetadata, gitDirectoryForRemoval, normalizeWorktreeMetadataFile, portableWorktreeBackpointer,
    worktreeMetadataMatches, type WorktreeMetadataPublication,
} from "./git-link-files.js";
import { isSourceWorktreeManagementRoot, isValidWorktree, managementGitdirBackpointer } from "./git-links.js";
import { currentRef, currentRefArguments, managedHeadIs, worktreeRegistryEntryMatches } from "./git-queries.js";
import { isBranchMissing, noticeLostCommit } from "./lost-commits.js";
import {
    assertQuarantinedIdentity, createPrivateQuarantine, deleteRest, type QuarantineLocation, removePrivateQuarantine,
    moveAside, rollbackQuarantinedPath, UndeletableRestError,
} from "./quarantine.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, pinnedNestedRepositoryEnvironment,
    withSanitizedGitRepositoryEnvironment,
} from "./repository-identity.js";

export function removeRegisteredWorktree(
    sourceRepository: string,
    worktreePath: string,
    expectedIdentity: DirectoryIdentity,
    force: boolean,
    quarantineBase = dirname(worktreePath),
    registrationFence?: WorktreeRegistrationFence,
    sourceEnvironment?: NodeJS.ProcessEnv,
    mutationGuard?: () => void,
    quarantinedContentGuard?: (quarantinedPath: string) => void,
    /** Whether the next command may delete edits as well, if this one is killed. */
    mayLoseEdits = force,
): void {
    mutationGuard?.();
    const sourceIdentity = captureNestedRepositoryIdentity(sourceRepository);
    const environment = { ...(sourceEnvironment ?? pinnedNestedRepositoryEnvironment(sourceIdentity)) };
    // Git passes it on when it looks for changes in the copy, and would compare the copy with the index of the source.
    if (process.platform === "win32") {
        for (const actual of Object.keys(environment)) if (actual.toUpperCase() === "GIT_INDEX_FILE") delete environment[actual];
    } else delete environment.GIT_INDEX_FILE;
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
    if (registration.expectedRef === "HEAD" || registration.expectedOid === noCommit) noticeLostCommit(sourceRepository, worktreePath);
    quarantine = createPrivateQuarantine(worktreePath, quarantineBase, {
        links: {
            repository: sourceIdentity.commonDirectory.realpath,
            registration: managementDirectory,
            gitFile: originalGitFile.content.toString("utf-8"),
            gitdir: originalGitdir.content.toString("utf-8"),
            force: mayLoseEdits,
        },
    });
    try {
        assertTargetGeneration();
        assertDirectoryIdentity(worktreePath, expectedIdentity);
        assertDirectoryIdentity(dirname(worktreePath), parentIdentity);
        moveAside(worktreePath, quarantine.path);
        assertSource();
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        relocateTargetIdentity(quarantine.path);
        // Git's repair command also rewrites unrelated linked worktrees. Publish only the
        // two admitted target links, retaining the exact generations for rollback.
        gitFilePublication = normalizeWorktreeMetadataFile(
            join(currentPath, ".git"),
            `gitdir: ${gitDirectoryForRemoval(currentIdentity.realpath, managementDirectory)}\n`,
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
        const args = ["worktree", "remove", slashes(spellingOfGit(quarantine.path))];
        if (force) args.push("--force");
        quarantine.note.change({ state: "deleting" });
        const removed = hostGit(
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
            if (pathExistsStrict(quarantine.path)) assertTargetGeneration();
            // The folder goes back before anything is written, because the disk may be full.
            const restored = rollbackQuarantinedPath(
                worktreePath,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "directory",
                true,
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
                quarantine.note.forget();
            } else if (pathExistsStrict(quarantine.path)) {
                throw new Error("Worktree path was recreated; original content remains in its private quarantine");
            }
        } catch (rollbackError) {
            // The next command puts it back.
            try { if (pathExistsStrict(quarantine.path)) quarantine.note.change({ state: "aside" }); } catch { /* Without it, only edits keep it from being deleted. */ }
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}

export type WorktreeRegistrationFence = {
    destinationIdentity: DirectoryIdentity;
    managementIdentity: DirectoryIdentity;
    worktreeGitFileIdentity: FileIdentity;
    managementGitdirIdentity: FileIdentity;
    managementHeadIdentity: FileIdentity;
    expectedOid: string;
    expectedRef: string;
};

export type MissingWorktreeRegistrationFence = {
    managementIdentity: DirectoryIdentity;
    managementGitdirIdentity: FileIdentity;
    managementHeadIdentity: FileIdentity;
    expectedOid: string;
    expectedRef: string;
};

export function requireWorktreeRegistrationFence(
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
    return captureDirectoryIdentity(namedPlace(worktreePath, match[1].trim()));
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
        const resolvedManagement = namedPlace(worktreePath, match[1].trim());
        assertDirectoryIdentity(resolvedManagement, fence.managementIdentity);
        const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
        const managementHead = join(fence.managementIdentity.realpath, "HEAD");
        assertFileIdentity(managementGitdir, fence.managementGitdirIdentity);
        assertFileIdentity(managementHead, fence.managementHeadIdentity);
        const registeredGitFile = managementGitdirBackpointer(managementGitdir, worktreePath);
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

export function refreshWorktreeRegistrationFenceFileIdentities(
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
        namedPlace(worktreePath, match[1].trim()),
        fence.managementIdentity,
    );
    const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
    const managementHead = join(fence.managementIdentity.realpath, "HEAD");
    if (!sameObservedPath(
        managementGitdirBackpointer(managementGitdir, worktreePath),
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

export function refreshMissingWorktreeRegistrationFenceFileIdentities(
    repositoryPath: string,
    worktreePath: string,
    fence: WorktreeRegistrationFence,
): WorktreeRegistrationFence {
    const managementGitdir = join(fence.managementIdentity.realpath, "gitdir");
    const managementHead = join(fence.managementIdentity.realpath, "HEAD");
    assertDirectoryIdentity(fence.managementIdentity.realpath, fence.managementIdentity);
    if (!sameObservedPath(
        managementGitdirBackpointer(managementGitdir, worktreePath),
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

export function missingWorktreeManagementMatches(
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
        const registeredGitFile = managementGitdirBackpointer(managementGitdir, worktreePath);
        if (!sameObservedPath(registeredGitFile, join(worktreePath, ".git"))
            || !managedHeadIs(fence.managementIdentity.realpath, fence.expectedRef, fence.expectedOid)) {
            return false;
        }
        const branchHead = hostGit(
            "git",
            ["rev-parse", "--verify", "--quiet", `${fence.expectedRef === "HEAD" ? fence.expectedOid : fence.expectedRef}^{commit}`],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (branchHead.error || branchHead.status !== 0
            || (branchHead.stdout ?? "").trim() !== fence.expectedOid) {
            return false;
        }
        const common = hostGit(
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
                        managementGitdirBackpointer(join(candidate, "gitdir"), worktreePath),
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

/** What Git lists as the commit of a branch that is not there. */
const noCommit = "0".repeat(40);

export function captureExistingWorktreeRegistrationFence(
    repositoryPath: string,
    worktreePath: string,
    branch: string,
    expectedDestinationIdentity?: DirectoryIdentity,
    allowAnyBranch = false,
): WorktreeRegistrationFence {
    const destinationIdentity = captureDirectoryIdentity(worktreePath);
    if (expectedDestinationIdentity) {
        assertDirectoryIdentity(worktreePath, expectedDestinationIdentity);
    }
    const head = hostGit(
        "git",
        ["rev-parse", "--verify", "HEAD^{commit}"],
        { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const managementIdentity = captureWorktreeManagementIdentity(worktreePath);
    const observedRef = allowAnyBranch ? currentRef(hostGit("git", currentRefArguments, {
        cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    })) : "";
    const expectedRef = observedRef === "HEAD" || observedRef.startsWith("refs/heads/") ? observedRef : `refs/heads/${branch}`;
    const unborn = head.status !== 0 && !head.error && expectedRef === observedRef && isBranchMissing(repositoryPath, expectedRef);
    if (!unborn && (head.error || head.status !== 0)) {
        throw new Error(`Unable to capture worktree HEAD ownership: ${worktreePath}`);
    }
    const fence: WorktreeRegistrationFence = {
        destinationIdentity,
        managementIdentity,
        worktreeGitFileIdentity: captureFileIdentity(join(worktreePath, ".git")),
        managementGitdirIdentity: captureFileIdentity(join(managementIdentity.realpath, "gitdir")),
        managementHeadIdentity: captureFileIdentity(join(managementIdentity.realpath, "HEAD")),
        expectedOid: unborn ? noCommit : (head.stdout ?? "").trim(),
        expectedRef,
    };
    if (!worktreeRegistrationMatches(
        repositoryPath,
        worktreePath,
        expectedRef === "HEAD" ? branch : expectedRef.slice("refs/heads/".length),
        fence.expectedOid,
        fence,
    )) {
        throw new Error(`Worktree registration ownership changed before deletion: ${worktreePath}`);
    }
    return fence;
}

export function worktreeRegistrationOwnershipMatches(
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
        const symbolicHead = hostGit(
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

export function worktreeRegistrationMatches(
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
        const branchResult = hostGit(
            "git",
            ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
            { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const worktreeResult = hostGit(
            "git",
            ["rev-parse", "--verify", "HEAD^{commit}"],
            { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const symbolicHead = hostGit(
            "git",
            currentRefArguments,
            { cwd: worktreePath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        const expectedRef = fence?.expectedRef ?? `refs/heads/${branch}`;
        const unborn = expectedOid === noCommit;
        const matches = (!requireBranchRef || expectedRef === "HEAD" || (unborn ? isBranchMissing(repositoryPath, expectedRef) : (
            branchResult.status === 0
            && (branchResult.stdout ?? "").trim() === expectedOid
        )))
            && (unborn || worktreeResult.status === 0)
            && currentRef(symbolicHead) === expectedRef
            && worktreeRegistryEntryMatches(
                repositoryPath,
                worktreePath,
                expectedRef,
                expectedOid,
            )
            && (unborn || (worktreeResult.stdout ?? "").trim() === expectedOid);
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
