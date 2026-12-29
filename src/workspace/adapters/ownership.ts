import { workspaceMark } from "./workspace-command.js";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { namedPlace } from "../../real-path.js";
import { formatWorkspaceSiblingBasename, iterateWorkspaceSourceBasenames } from "../domain/workspace-naming.js";
import { assertWorkspaceBranchIsExclusive } from "./branch-conflicts.js";
import { pathExistsStrict, sameObservedPath } from "./file-identity.js";
import { isMissingOrEmpty } from "./files.js";
import {
    gitLinkKind, isLinkedWorktree, isSourceWorktreeManagementRoot, isValidWorktree, primarySourceRepositoryForWorktree,
} from "./git-links.js";
import { currentBranch, currentRefArguments, hasGitMetadata, registryContainsWorktree } from "./git-queries.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, pinnedNestedRepositoryEnvironment,
    withSanitizedGitRepositoryEnvironment,
} from "./repository-identity.js";
import { commitWithoutRef } from "./lost-commits.js";
import { formerRepository, repositoryAroundWorkspace } from "./repository-notices.js";
import { scanSourceDirectory, scanUnifiedNestedRepositories } from "./repository-scan.js";
import { commandsToFree, strandedBranchRegistrations } from "./stale-registration.js";
import { isNestedTrackedGitlink, isOwnedTrackedWorkspaceRepository, isUntrackedNestedRepository } from "./submodules.js";
import { pasteableArgument, terminalSafe, terminalSafeLiteral } from "./terminal-text.js";

export function assertWorkspaceBranch(
    workspacePath: string,
    expectedBranch: string,
    git: typeof hostGit = hostGit,
    sourcePath?: string,
    options: { allowTrackedGitlinks?: boolean; allowMissingRepositories?: boolean; allowAnyBranch?: boolean } = {},
): void {
    if (!existsSync(workspacePath)) {
        const commands = sourcePath === undefined ? [] : strandedBranchRegistrations(sourcePath, expectedBranch)
            .flatMap(({ repository }) => commandsToFree(repository, expectedBranch));
        throw new Error(`Workspace for branch '${expectedBranch}' no longer exists.`
            + (commands.length === 0 ? ` To see the workspaces: ccc ${workspaceMark("")}` : `\nGit still keeps the branch for the deleted folder. To free it:\n${commands.map(command => `  ${command}`).join("\n")}`));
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
    const branches = new Set<string>();
    for (const repository of repositories) {
        const identity = captureNestedRepositoryIdentity(repository.path);
        const result = git(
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
        // The commits stay on that branch, whatever happens to the folder.
        const found = options.allowMissingRepositories && actualBranch !== "HEAD" ? commitWithoutRef(repository.path) : undefined;
        branches.add(actualBranch);
        if (options.allowAnyBranch) {
            if (found?.kind !== "unknown") continue;
            throw new Error(`Workspace repository '${repository.name}' is on the branch '${actualBranch}', which has no commit, and Git does not say what it had before.`
                + ` Save what is there with \`git -C ${pasteableArgument(repository.path)} commit --allow-empty -m "Keep"\`, then run this command again.`);
        }
        if (found?.kind === "lost") {
            throw new Error(`The branch '${actualBranch}' of workspace repository '${repository.name}' was deleted, and its last commit ${found.commit} is on no other one.`
                + ` Bring it back with \`git -C ${pasteableArgument(repository.path)} ${found.command}\`, or use -f to delete the workspace.`);
        }
        if (actualBranch === "HEAD") {
            const git = `git -C ${pasteableArgument(repository.path)}`;
            const rebasing = ["rebase-merge", "rebase-apply"].some(name => existsSync(join(identity.gitDirectory.realpath, name)));
            throw new Error(rebasing
                ? `Workspace repository '${repository.name}' is in the middle of a rebase.`
                    + ` Finish it with \`${git} rebase --continue\` or \`${git} rebase --abort\`, or use -f to delete it.`
                : `Workspace repository '${repository.name}' is on no branch (detached HEAD).`
                    + ` Go back with \`${git} switch ${pasteableArgument(expectedBranch)}\`, or use -f to delete it.`);
        }
        if (actualBranch !== expectedBranch) {
            const known = git("git", ["show-ref", "--verify", "--quiet", `refs/heads/${expectedBranch}`], {
                cwd: identity.directory.realpath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], env: pinnedNestedRepositoryEnvironment(identity),
            }).status !== 1;
            const way = known ? `switch ${pasteableArgument(expectedBranch)}` : `branch -m ${pasteableArgument(actualBranch)} ${pasteableArgument(expectedBranch)}`;
            throw new Error(
                `Workspace repository '${repository.name}' belongs to branch '${actualBranch}', not '${expectedBranch}'.`
                + ` ${known ? "Go back" : "Give it its old name again"} with \`git -C ${pasteableArgument(repository.path)} ${way}\`,`
                + ` or use \`ccc ${workspaceMark(expectedBranch)} rm -f\` to delete the workspace. The branch stays.`,
            );
        }
    }
    const folderOf = (branch: string) => formatWorkspaceSiblingBasename("", branch);
    const other = [...branches].find(branch => folderOf(branch) === folderOf(expectedBranch));
    if (options.allowAnyBranch && other !== undefined && !branches.has(expectedBranch)) {
        throw new Error(`This workspace belongs to the branch '${other}', which has the same folder as '${expectedBranch}'.`
            + ` To delete it: ccc ${workspaceMark(other)} rm -f`);
    }
}

export function siblingRegisteredWorkspacePaths(workspacePath: string): string[] {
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
                : scanSourceDirectory(sourcePath);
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

export function siblingSourceRegistersWorkspace(workspacePath: string): boolean {
    return siblingRegisteredWorkspacePaths(workspacePath).length > 0;
}

export function branchRepositories(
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
    const repositories = scanSourceDirectory(workspacePath).filter((entry) => entry.isGitRepo);
    // One that somebody put beside the worktrees may be on any branch.
    const worktrees = repositories.filter(({ path }) => lstatSync(join(path, ".git")).isFile());
    return (worktrees.length > 0 ? worktrees : repositories).map(({ name, path }) => ({ name, path }));
}

/** Such as one that a program made again while CCC deleted the workspace. */
const withoutGit = (name: string, place: string) => new Error(`${terminalSafe(place)} has no Git data, so it is not the worktree of '${terminalSafeLiteral(name)}' that ccc made.`
    + " Another program may have made this folder again. Move what you want to keep elsewhere and delete the folder. Then run this command again.");

/** The rest of `git worktree add` for a repository that the workspace lacks. The others there show the branch. */
function additionArguments(source: string, destination: string, others: readonly string[]): string {
    const ask = (cwd: string, ...args: string[]) => hostGit("git", args, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const present = others.find(path => pathExistsStrict(join(path, ".git")));
    const branch = present === undefined ? "" : currentBranch(ask(present, ...currentRefArguments));
    // Git keeps its entry of a working tree whose folder was deleted, and adds none in its place without -f.
    const again = registryContainsWorktree(source, destination) ? "-f " : "";
    if (!branch || branch === "HEAD") return `${again}-b <branch> ${pasteableArgument(destination)}`;
    return again + (ask(source, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 1
        ? `-b ${pasteableArgument(branch)} ${pasteableArgument(destination)}` : `${pasteableArgument(destination)} ${pasteableArgument(branch)}`);
}

export function assertWorkspaceOwnership(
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
                if (pathExistsStrict(join(workspacePath, source.name))) throw withoutGit(source.name, join(workspacePath, source.name));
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
                throw new Error(`Workspace contains unowned Git repository '${destination.name}'. Move ${terminalSafe(destination.path)} elsewhere, or delete it. Then run this command again.`);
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

    const sourceRepositories = scanSourceDirectory(resolvedSource).filter((entry) => entry.isGitRepo);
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
        if (!pathExistsStrict(destination) || !options.allowMissingRepositories && isMissingOrEmpty(destination)) {
            if (options.allowMissingRepositories) continue;
            const places = sourceRepositories.map(({ name }) => join(workspacePath, name)), isLeft = places.some(place => !isMissingOrEmpty(place));
            // `ccc rm` takes a folder without Git data for one that somebody made, also an empty one.
            const emptied = places.filter(place => pathExistsStrict(place) && isMissingOrEmpty(place)).map(terminalSafe).join(", ");
            throw new Error(
                `Workspace repository '${source.name}' is missing: ${terminalSafe(destination)}`
                + `\nTo add it: git -C ${pasteableArgument(source.path)} worktree add ${additionArguments(source.path, destination, places)}`
                + (isLeft ? `\nTo delete the rest of the workspace${emptied && `, first delete what is empty (${emptied}), then run`}: ccc rm ${workspaceMark("<branch>")}`
                    : `\nIt has no worktree left. If you do not need what is in the folder, delete its content yourself and run: ccc rm ${workspaceMark("<branch>")}`),
            );
        }
        if (!isValidWorktree(destination, source.path)) {
            if (!pathExistsStrict(join(destination, ".git"))) throw withoutGit(source.name, destination);
            throw new Error(`Workspace repository '${source.name}' is not owned by its source repository.`);
        }
    }
    const sourceNames = new Set(sourceRepositories.map(({ name }) => name));
    for (const destination of scanSourceDirectory(workspacePath).filter((entry) => entry.isGitRepo)) {
        if (!sourceNames.has(destination.name)) {
            const former = formerRepository(destination);
            // Somebody works with a repository of their own in there.
            if (!former && gitLinkKind(join(destination.path, ".git")) === "directory") continue;
            throw former ?? new Error(`Workspace contains unowned Git repository '${destination.name}'. Move ${terminalSafe(destination.path)} elsewhere, or delete it. Then run this command again.`);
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
                    const managementEntry = namedPlace(workspacePath, match[1].trim());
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
