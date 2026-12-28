import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { currentRef, currentRefArguments } from "./git-queries.js";
import { sanitizedGitRepositoryEnvironment } from "./repository-identity.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

const ask = (cwd: string, ...args: string[]) => hostGit("git", args, {
    cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], env: sanitizedGitRepositoryEnvironment(),
});

/** Whether no branch of this name is there. That it never had a commit is not said by that. */
export const isBranchMissing = (repositoryPath: string, ref: string) =>
    ref.startsWith("refs/heads/") && ask(repositoryPath, "show-ref", "--verify", "--quiet", ref).status === 1;

/** The commit that a working tree was on last. Git notes it for each working tree, so a branch that was deleted does not hide it. */
function lastCommit(worktreePath: string): string | null {
    const head = ask(worktreePath, "rev-parse", "--verify", "--quiet", "HEAD^{commit}");
    if (!head.error && head.status === 0) return head.stdout.trim();
    const recorded = /^gitdir: (.+)$/.exec(readFileSync(join(worktreePath, ".git"), "utf-8").trim())?.[1];
    const log = recorded && join(resolve(worktreePath, recorded), "logs", "HEAD");
    if (!log || !existsSync(log)) return null;
    return /^[0-9a-f]+ ([0-9a-f]{40,64}) /.exec(readFileSync(log, "utf-8").trimEnd().split("\n").at(-1) ?? "")?.[1] ?? null;
}

type Commit = { kind: "kept" } | { kind: "unknown"; ref: string } | { kind: "lost"; commit: string; command: string };
/** Whether deleting this working tree leaves its commits on no branch, tag or remote branch. */
export function commitWithoutRef(worktreePath: string): Commit {
    const ref = currentRef(ask(worktreePath, ...currentRefArguments));
    if (ref !== "HEAD" && !isBranchMissing(worktreePath, ref)) return { kind: "kept" };
    const commit = lastCommit(worktreePath);
    if (!commit) return { kind: "unknown", ref };
    const holders = ask(worktreePath, "for-each-ref", "--count=1", "--contains", commit);
    // Git answers with an error if it does not have the commit any more, so there is nothing to keep.
    if (holders.error || holders.status !== 0 || holders.stdout.trim()) return { kind: "kept" };
    const name = ref === "HEAD" ? `kept-${commit.slice(0, 8)}` : ref.slice("refs/heads/".length);
    return { kind: "lost", commit, command: `branch ${pasteableArgument(name)} ${commit}` };
}

/** The last chance to learn the name of a commit that `-f` leaves without a branch. */
export function noticeLostCommit(sourceRepository: string, worktreePath: string): void {
    const found = commitWithoutRef(worktreePath);
    if (found.kind !== "lost") return;
    process.stderr.write(`[ccc] NOTE: Commit ${found.commit} of ${terminalSafe(worktreePath)} is on no branch, and Git deletes such commits after a while.\n`
        + `      To keep it: git -C ${pasteableArgument(sourceRepository)} ${found.command}\n`);
}
