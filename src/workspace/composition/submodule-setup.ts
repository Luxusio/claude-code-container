import { join, resolve } from "node:path";
import { read } from "../adapters/files.js";
import { discardUnfinishedInitialization } from "../adapters/submodules.js";
import { hostGit } from "../../git/adapters/host-git.js";
import { pathExistsStrict } from "../adapters/file-identity.js";
import { currentBranch, currentRefArguments, hasGitMetadata } from "../adapters/git-queries.js";
import { noteCreation } from "../adapters/moves.js";
import { scanSourceDirectory } from "../adapters/repository-scan.js";
import { terminalSafe } from "../adapters/terminal-text.js";
import { createWorkspaceSubmoduleInitialization } from "../application/submodule-initialization.js";

/**
 * Get the remote origin URL of a git repo.
 * Returns empty string if no remote is configured.
 */
function getRemoteUrl(repoPath: string): string {
    const result = hostGit(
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

function runForInitialization(root: string, ...args: string[]): undefined {
    const result = hostGit("git", args, {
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
    scanEntries: root => scanSourceDirectory(root, {}),
    localBranchExists: (repository, branch) => {
        const result = hostGit("git", ["rev-parse", "--verify", `refs/heads/${branch}`], {
            cwd: repository, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
        });
        return result.status === 0;
    },
    currentBranch: repository => {
        const result = hostGit("git", currentRefArguments, {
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
        const result = hostGit("git", args, {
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
    const earlierModules = pathExistsStrict(modules) ? read(modules).toString("utf-8") : undefined;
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
