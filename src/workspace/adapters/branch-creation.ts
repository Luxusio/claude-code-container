import { join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import type { WorktreeRepoResult } from "../domain/creation-result.js";
import { assertDirectoryIdentity, assertPathIdentity, captureDirectoryIdentity, capturePathIdentity } from "./file-identity.js";
import { gitFailureReason, pasteableArgument, terminalSafe } from "./terminal-text.js";

export function expectedFailedCreationBranchOid(
    repositoryPath: string,
    branch: string,
    action: WorktreeRepoResult["action"],
    start = "HEAD",
): string {
    const sourceRef = action === "worktree-existing"
        ? `refs/heads/${branch}^{commit}`
        : action === "worktree-remote"
            ? `refs/remotes/origin/${branch}^{commit}`
            : `${start}^{commit}`;
    const resolved = hostGit(
        "git",
        ["rev-parse", "--verify", sourceRef],
        { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const oid = (resolved.stdout ?? "").trim();
    if (resolved.error || resolved.status !== 0 || !/^[a-f0-9]{40,64}$/i.test(oid)) {
        if (action === "worktree-new" && !resolved.error && hostGit("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repositoryPath, stdio: "pipe" }).status === 0) {
            throw new Error(`${terminalSafe(repositoryPath)} has no commit yet, so no branch can start there.`
                + `\nMake the first one, for example: git -C ${pasteableArgument(repositoryPath)} commit --allow-empty -m "First commit"\nThen run this command again.`);
        }
        throw new Error(`Unable to snapshot branch creation source for '${branch}'.`);
    }
    return oid;
}

type BranchTrackingConfig = {
    remote: string[];
    merge: string[];
    rebase: string[];
};

export type BranchCreationFence = {
    expectedOid: string;
    configBefore: BranchTrackingConfig;
    configAfter: BranchTrackingConfig;
};

export function readBranchTrackingConfig(
    repositoryPath: string,
    branch: string,
    configFile?: string,
): BranchTrackingConfig {
    const readValues = (suffix: keyof BranchTrackingConfig): string[] => {
        const result = hostGit(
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

export function replaceBranchTrackingConfig(
    repositoryPath: string,
    branch: string,
    expected: BranchTrackingConfig,
    replacement: BranchTrackingConfig,
    beforeCommit: () => void = () => {},
): void {
    const commonDirResult = hostGit(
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
        const changed = hostGit("git", ["config", "--file", configPath, ...args], {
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

export function rollbackFailedCreatedBranch(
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
    const current = hostGit(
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
            const removed = hostGit(
                "git",
                ["update-ref", "-d", ref, expectedOid],
                { cwd: repositoryPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
            );
            const remaining = hostGit(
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
