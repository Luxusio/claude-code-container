import { lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { type LinkedCheckout, metadataMounts } from "../domain/metadata-mounts.js";
import {
    assertDirectoryIdentity, assertFileIdentity, captureDirectoryIdentity, captureFileIdentity, capturePathIdentity,
    type DirectoryIdentity, observedRealpath, pathExistsStrict, relativePathEscapesRoot, sameDirectoryIdentity,
    sameObservedPath,
} from "./file-identity.js";
import {
    captureWorktreeMetadata, normalizeWorktreeGitLink, normalizeWorktreeMetadataFile, worktreeMetadataMatches,
    type WorktreeMetadataSnapshot,
} from "./git-link-files.js";
import {
    assertStableGitLinkSnapshot, isValidWorktree, isValidWorktreeForNestedIdentity, managementGitdirBackpointer,
    primarySourceRepositoryForWorktree, recordedGitPathUnreachableHere, type StableGitLinkSnapshot, stableGitLinkSnapshot,
} from "./git-links.js";
import { hasGitMetadata } from "./git-queries.js";
import { assertQuarantinedIdentity, createPrivateQuarantine, removePrivateQuarantine } from "./quarantine.js";
import { assertNestedRepositoryIdentity } from "./repository-identity.js";
import { pathContent, warnUnmanagedNestedRepository, warnUnreachableNestedRepository } from "./repository-notices.js";
import { scanDirectory, scanUnifiedNestedRepositories } from "./repository-scan.js";
import { trackedGitlinkPaths, trackedNestedRepositories, type TrackedNestedRepository } from "./submodules.js";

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
                // In a source, each of them gets its mount. In a workspace only its own ones do.
                everyWorktree: lstatSync(rootGit).isDirectory(),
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
        const rawBackpointer = managementGitdirBackpointer(registrationFile, dirname(gitFile));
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
