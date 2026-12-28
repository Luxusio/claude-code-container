import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { named } from "../../git/adapters/files.js";
import { hostGit } from "../../git/adapters/host-git.js";
import { currentRef, currentRefArguments } from "./git-queries.js";
import { withGitRepositorySelectors } from "./repository-identity.js";
import { pasteableArgument, terminalSafe } from "./terminal-text.js";

/** `directory`: the registration of the working tree, for one whose own link does not lead there from here. */
export interface Checkout { path: string; directory?: string }
export const askIn = ({ path, directory }: Checkout, ...args: string[]) => withGitRepositorySelectors(
    directory ? { GIT_DIR: directory, GIT_WORK_TREE: path } : {},
    () => hostGit("git", args, { cwd: path, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: Number.POSITIVE_INFINITY }),
);

/** Whether no branch of this name is there. That it never had a commit is not said by that. */
export const isBranchMissing = (path: string, ref: string, directory?: string) =>
    ref.startsWith("refs/heads/") && askIn({ path, directory }, "show-ref", "--verify", "--quiet", ref).status === 1;

/** The commit that a working tree was on last. Git notes it for each working tree, so a branch that was deleted does not hide it. */
function lastCommit(checkout: Checkout): string | null {
    const head = askIn(checkout, "rev-parse", "--verify", "--quiet", "HEAD^{commit}");
    if (!head.error && head.status === 0) return head.stdout.trim();
    const recorded = checkout.directory ?? /^gitdir: (.+)$/.exec(readFileSync(join(checkout.path, ".git"), "utf-8").trim())?.[1];
    const directory = recorded && named(checkout.path, recorded), log = directory && join(directory, "logs", "HEAD");
    if (!log || !existsSync(log)) return null;
    const [, before, after] = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(readFileSync(log, "utf-8").trimEnd().split("\n").at(-1) ?? "") ?? [];
    // A branch that was deleted in this working tree ends its log with zeros.
    return [after, before].find(commit => commit && !/^0+$/.test(commit)) ?? null;
}

/** Whether a branch, tag or stash has the commit. Other refs, such as those of a bisect, are gone sooner or later. */
function isHeld(checkout: Checkout, commit: string): boolean {
    const common = askIn(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir");
    if (common.error || common.status !== 0) return false;
    const directory = common.stdout.replace(/\r?\n$/, "");
    const holders = askIn({ path: directory }, `--git-dir=${directory}`, "for-each-ref", "--count=1", "--contains", commit, "refs/heads", "refs/tags", "refs/remotes", "refs/stash");
    return !holders.error && holders.status === 0 && holders.stdout.trim() !== "";
}

type Commit = { kind: "kept" } | { kind: "unknown"; ref: string } | { kind: "lost"; commit: string; command: string };
/** Whether deleting this working tree leaves its commits on no branch, tag or remote branch. */
export function commitWithoutRef(worktreePath: string, directory?: string): Commit {
    const checkout = { path: worktreePath, directory };
    const ref = currentRef(askIn(checkout, ...currentRefArguments));
    if (ref !== "HEAD" && !isBranchMissing(worktreePath, ref, directory)) return { kind: "kept" };
    const commit = lastCommit(checkout);
    if (!commit) return { kind: "unknown", ref };
    // Git does not have it any more, so there is nothing to keep. Any other failure proves nothing.
    if (askIn(checkout, "cat-file", "-e", commit).status === 1) return { kind: "kept" };
    if (isHeld(checkout, commit)) return { kind: "kept" };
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
