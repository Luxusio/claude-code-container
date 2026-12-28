import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { isElsewhere } from "../../real-path.js";
import type { WorkspaceEntry } from "../domain/source-entry.js";
import {
    assertDirectoryIdentity, captureDirectoryIdentity, pathExistsStrict, relativePathEscapesRoot, sameDirectExistingObject,
    sameObservedPath,
} from "./file-identity.js";
import {
    captureWorktreeMetadata, portableWorktreeBackpointer, worktreeMetadataMatches, type WorktreeMetadataSnapshot,
} from "./git-link-files.js";
import { type GitLinkKind, isValidWorktreeForNestedIdentity } from "./git-links.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, type NestedRepositoryIdentity,
    pinnedNestedRepositoryEnvironment, sanitizedGitRepositoryEnvironment,
} from "./repository-identity.js";
import { gitFailureReason, pasteableArgument, terminalSafe } from "./terminal-text.js";

function isTrackedGitlink(
    repositoryPath: string,
    entryName: string,
    identity: NestedRepositoryIdentity | null = null,
): boolean {
    const result = hostGit(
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

/**
 * The commit that a checkout wants for a repository in it, as `git submodule update` reads it. In an
 * unsettled merge that is the one of the checkout's own side. Null if it records none.
 */
export function recordedCommit(checkout: string, name: string, repository: string): string | null {
    const identity = captureNestedRepositoryIdentity(checkout);
    const listed = hostGit("git", ["ls-files", "--stage", "-z", "--", `:(literal)${name}`], {
        cwd: identity.directory.realpath, env: pinnedNestedRepositoryEnvironment(identity), encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    });
    if (listed.error || listed.status !== 0) {
        throw new Error(`Unable to read which commit '${terminalSafe(checkout)}' records for '${terminalSafe(name)}': ${gitFailureReason(listed.stderr ?? "") ?? listed.error?.message ?? "git gave no reason"}`);
    }
    const commit = (listed.stdout ?? "").split("\0").map(line => line.match(/^160000 ([0-9a-f]+) [02]\t(.+)$/i)).find(match => match?.[2] === name)?.[1];
    if (commit === undefined) return null;
    const known = hostGit("git", ["cat-file", "-e", `${commit}^{commit}`], { cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    if (known.error) throw known.error;
    if (known.status === 0) return commit;
    throw new Error(`This branch needs commit ${commit} of ${terminalSafe(name)}, which ${terminalSafe(repository)} does not have yet.`
        + `\nFetch it: git -C ${pasteableArgument(repository)} fetch origin ${commit}\nThen run this command again.`
        + "\nIf the server does not have it either, push it from the computer where it was made.");
}

export function isUntrackedNestedRepository(repositoryPath: string, entryName: string): boolean {
    const result = hostGit(
        "git",
        ["ls-files", "-z", "--", `:(literal)${entryName}`],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    return !result.error && result.status === 0 && (result.stdout ?? "") === "";
}

export function trackedGitlinkPaths(
    repositoryPath: string,
    strict: boolean,
    identity: NestedRepositoryIdentity | null = null,
): string[] {
    const inspect = () => hostGit(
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
    const tracked = hostGit(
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
    const configured = hostGit(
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

export function trackedSubmoduleGitDirectoryIsOwned(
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
        const gitDirectory = hostGit(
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
        if (!match || isElsewhere(match[1].trim(), candidatePath)) return null;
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

export function isOwnedTrackedWorkspaceRepository(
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
            const sharedIndex = hostGit("git", ["rev-parse", "--shared-index-path"], {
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

export function isNestedTrackedGitlink(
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

export type TrackedNestedRepository = {
    name: string;
    path: string;
    identity: NestedRepositoryIdentity;
};

export function trackedNestedRepositories(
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

/** What Git says about the repository in exactly this folder. */
function askRepository(root: string, ...args: string[]): string | undefined {
    const { status, stdout } = hostGit("git", args, {
        cwd: root, encoding: "utf-8", env: { ...sanitizedGitRepositoryEnvironment(), GIT_CEILING_DIRECTORIES: dirname(root) }, stdio: "pipe",
        maxBuffer: Number.POSITIVE_INFINITY,
    });
    return status === 0 ? stdout : undefined;
}

/** Whether a repository holds no commit and no name of one. If Git does not tell, only the files that Git made can. */
function holdsNoCommits(root: string): boolean {
    const metadata = join(root, ".git");
    const files = (name: string): string[] => !pathExistsStrict(join(metadata, name)) ? []
        : readdirSync(join(metadata, name), { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory() && !entry.name.endsWith(".lock")).map(entry => entry.name);
    if (!lstatSync(metadata).isDirectory() || files("refs").length > 0 || files("modules").length > 0 || pathExistsStrict(join(metadata, "packed-refs"))) return false;
    if (files("objects").length === 0) return true;
    return askRepository(root, "for-each-ref") === "" && askRepository(root, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype)")?.split(/\r?\n/).includes("commit") === false;
}

/** Takes back a repository around the others that was not finished. The other files and the repositories in the folder stay as they are.
 *  `kept`: it is not finished, but holds commits of the user. */
export function discardUnfinishedInitialization(root: string, earlierModules?: string): "finished" | "discarded" | "kept" {
    const metadata = join(root, ".git"), modules = join(root, ".gitmodules");
    if (!pathExistsStrict(metadata)) return "discarded";
    // With a commit it was finished, and the note about it is late.
    if (askRepository(root, "rev-parse", "--verify", "--quiet", "HEAD^{commit}") !== undefined) return "finished";
    if (!holdsNoCommits(root)) return "kept";
    rmSync(modules, { force: true });
    if (earlierModules !== undefined) writeFileSync(modules, earlierModules, { flag: "wx" });
    rmSync(metadata, { recursive: true, force: true, maxRetries: 3 });
    return "discarded";
}
