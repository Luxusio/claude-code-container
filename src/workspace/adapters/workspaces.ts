import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { createWorkspaceBranchValidation } from "../application/workspace-branch-validation.js";
import { formatWorkspaceSiblingBasename, WORKTREE_SEPARATOR } from "../domain/workspace-naming.js";
import { pathExistsStrict } from "./file-identity.js";
import { currentBranch, currentRefArguments } from "./git-queries.js";
import { scanDirectory } from "./repository-scan.js";
import { terminalSafe } from "./terminal-text.js";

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
    return repository === undefined ? undefined : currentBranch(hostGit("git", currentRefArguments, {
        cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
    })) || undefined;
}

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
export function warnWorkspaceInsideRepository(workspacePath: string, enclosing: string): void {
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
        // What a repair set aside is no workspace.
        if (!name.startsWith(prefix) || /\.ccc-conflict-\d{4}-\d\d-\d\dT[\d-]+Z$/.test(name)) {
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
        const expectedPath = current !== undefined ? getWorkspacePath(resolved, current) : undefined;
        const written = current !== undefined && expectedPath !== undefined && (process.platform === "win32" ? expectedPath.toLowerCase() === fullPath.toLowerCase() : expectedPath === fullPath);
        workspaces.push({
            branch: written && current !== undefined ? current : folderBranch,
            path: fullPath,
            ...(current && !written ? { current } : {}),
        });
    }

    return workspaces;
}
