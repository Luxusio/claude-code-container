import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { WorkspaceEntry } from "../domain/source-entry.js";
import { pathExistsStrict } from "./file-identity.js";
import { isLinkedWorktreeCheckout } from "./git-links.js";
import { gitFailureReason, pasteableArgument, terminalSafe } from "./terminal-text.js";

/** Somebody ran `git init` in the folder of a workspace that has several repositories. */
export function repositoryAroundWorkspace(workspacePath: string): Error {
    const metadata = join(workspacePath, ".git");
    return new Error(`Workspace contains a mixture of a root repository and child worktrees: a Git repository was made in ${terminalSafe(metadata)}, where ccc has none.`
        + `\nIf you do not need it, delete ${pasteableArgument(metadata)}. Otherwise move it elsewhere. Then run this command again.`);
}

/** A working tree whose repository was renamed or moved out of the source after the workspace was made. */
export function formerRepository({ name, path }: WorkspaceEntry): Error | null {
    let recorded: string;
    try {
        const text = readFileSync(join(path, ".git"), "utf-8").trim().match(/^gitdir:\s*(.+)$/)?.[1];
        if (!text) return null;
        recorded = resolve(path, text);
    } catch { return null; }
    const metadata = dirname(dirname(recorded));
    if (basename(dirname(recorded)) !== "worktrees") return null;
    const intro = `'${name}' in this workspace belongs to the repository ${terminalSafe(metadata)}, which the source folder does not have under that name any more.`;
    return new Error(pathExistsStrict(recorded)
        ? `${intro}\nTo delete this working tree: git --git-dir ${pasteableArgument(metadata)} worktree remove ${pasteableArgument(path)}\nThen run this command again.`
        : `${intro} There is no repository there now. Give it its old name again, or move ${pasteableArgument(path)} away. Then run this command again.`);
}

const warnedUnreachableNestedRepositories = new Set<string>();

export function warnBrokenWorktreeLink(candidatePath: string): void {
    // The scan runs more than once per invocation; one line per directory, not per scan.
    if (warnedUnreachableNestedRepositories.has(`broken-link:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`broken-link:${candidatePath}`);
    process.stderr.write(
        `[ccc] NOTE: Skipping nested Git repository ${terminalSafe(candidatePath)}: it is a linked\n`
        + "      worktree whose registration no longer points back to it. Your files are\n"
        + "      untouched; only the link is broken, and `git worktree repair` relinks it.\n"
        + "      Run `ccc @<branch>` from the source repository and ccc will offer to do it.\n",
    );
}

type PathContent = "absent" | "empty" | "unreadable" | "content" | "repository" | "broken-worktree";

// Exported alongside the refusal it feeds: the classification is what decides which sentence
// an operator gets, and telling a broken worktree link apart from a repository of its own is
// the distinction that decides whether they are told to repair or to delete.
export function pathContent(path: string): PathContent {
    try {
        const entries = readdirSync(path);
        if (entries.length === 0) return "empty";
        // The listing already answers this, so distinguishing costs one comparison. It matters
        // because the refusal below called every non-empty path "a nested Git repository" —
        // false for the shape that actually blocked `ccc rm -f`, which is a tracked
        // submodule's path holding ordinary files and no `.git` at all.
        if (!entries.includes(".git")) return "content";
        // A linked worktree records its administrative directory in a `.git` FILE. The scan
        // has already told the operator when such a checkout's registration no longer points
        // back to it, and calling the same directory unmanaged two lines later contradicts
        // that: it is ccc's own worktree with a broken link, not a stranger's repository.
        return isLinkedWorktreeCheckout(path) ? "broken-worktree" : "repository";
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        return code === "ENOENT" ? "absent" : code === "ENOTDIR" ? "content" : "unreadable";
    }
}

// The whole sentence per state, because the fixed prefix was false on two of them: on an empty
// directory there is no repository and ccc DID inspect it — a successful read returning nothing
// is how that state is recognised — and on an unreadable one "could not inspect" is the one
// accurate description and was the only state not being told so. That is this file's own first
// rule, print a diagnosis only where its evidence exists, broken by a branch added to serve it.
// Only reached without `--force`. Every branch therefore ends by naming `-f`, which is the way
// through: a workspace removal takes what is inside it, and this message is the one chance the
// operator gets to know that before it happens.
// Exported for the branch-coverage test: the two assertions that pinned "-f" both landed on
// the `default` arm, so stripping it from `empty` and `content` left the suite green. A message
// that stops naming the way through is the whole safety story failing silently.
export function unmanagedPathRefusal(path: string, content: PathContent): string {
    const where = terminalSafe(path);
    const anyway = " — re-run with -f to delete it along with the workspace";
    switch (content) {
        case "empty":
            return `workspace holds an empty directory where a tracked submodule belongs: ${where}`
                + " — remove the directory yourself" + anyway;
        case "unreadable":
            // Its own tail, not the shared `anyway`. Everywhere else the two clauses are
            // ALTERNATIVES — keep it by moving it out, or delete it with -f. Here they are
            // sequential: -f refuses an unreadable directory, because `rm -rf` cannot
            // enumerate one, so appending "or re-run with -f" sends the operator to a command
            // that turns them straight back. That is the defect this whole family of fixes
            // opened on, one message further along.
            return `workspace holds a nested Git repository ccc could not read: ${where}`
                + " — make it readable to see what is in it,"
                + " then re-run with -f to delete it along with the workspace";
        case "content":
            return `workspace holds files where a tracked submodule belongs: ${where}`
                + " — move them out of the workspace to keep them" + anyway;
        case "broken-worktree":
            // Says what is knowable here and no more. This function is given a path, not the
            // repository the worktree belongs to, so it cannot tell one ccc made from a
            // stranger's -- but either way it is a linked worktree whose link is broken, not
            // an unmanaged repository. The old wording contradicted the NOTE printed moments
            // earlier and left -f as the only apparent way out, which deletes a checkout that
            // repairing would have kept.
            return `workspace holds a linked Git worktree whose registration is broken: ${where}`
                + " — your files are there and only the link is broken;"
                + " `git worktree repair` relinks it, and ccc offers to do that when the"
                + " worktree is its own — move it out of the workspace to keep it" + anyway
                // For another one nobody can tell what would be lost, so there -f refuses as well.
                + " if it is its own, or delete it yourself";
        case "absent":
            // Not reachable from either veto — both guard with `existsSync` first — but this
            // function is exported and enumerable, and without this arm `absent` fell through
            // to `repository` and produced a byte-identical message claiming a repository is
            // at a path with nothing at it.
            return `nothing is at a tracked submodule's path: ${where}`
                + " — there is nothing here for ccc to keep or delete";
        default:
            return `workspace holds a nested Git repository ccc does not manage: ${where}`
                + " — move it out of the workspace to keep it" + anyway;
    }
}

export function warnUnmanagedNestedRepository(candidatePath: string, protectedFromDeletion: boolean): void {
    // Keyed by kind as well as path. Sharing the key with the unreachable-metadata NOTE meant
    // whichever fired first silenced the other for that path forever, and the one that gets
    // dropped is the more useful of the two: the container-boundary explanation.
    if (warnedUnreachableNestedRepositories.has(`unmanaged:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`unmanaged:${candidatePath}`);
    // Same stream, same escaping and same dedup as the unreachable-metadata NOTE: the path
    // comes from the index and is chosen by whoever authored the repository.
    // The remedy is `ccc` itself, and specifically NOT `git submodule update --init`. That was
    // this NOTE's first advice and it was measured to make things worse: in a ccc workspace it
    // clones a plain submodule where a linked worktree belongs, after which ccc cannot open the
    // workspace at all ("Workspace tracked submodule is not a linked worktree") and there is no
    // way back. Running ccc against the workspace repairs it, which is what it was already
    // trying to do.
    process.stderr.write(
        `[ccc] NOTE: Tracked submodule ${terminalSafe(candidatePath)} is not initialized.\n`
        + (protectedFromDeletion
            // "will not delete it" was true when unmanaged meant undeletable. It stopped
            // being true when the owner decided a command that deletes a workspace deletes
            // the git inside it: under -f this exact path is deleted, and this NOTE is
            // printed by a scan that runs before removal and does not know the flag. Rather
            // than thread `force` through four scan call sites to fix a sentence, say the
            // thing that is true either way and names the flag that decides it.
            ? "      Continuing without it; ccc is not managing it, and `ccc @<branch> rm`\n"
                + "      will not delete it unless you pass -f.\n"
            : "      Continuing without it; there is nothing at that path for ccc to manage.\n")
        + "      To have ccc set it up as a linked worktree, run `ccc @<branch>` from the source\n"
        + "      repository — that is the only invocation that repairs; plain `ccc` inside the\n"
        + "      workspace will keep printing this. If the directory already holds files, ccc\n"
        + "      asks before touching them.\n",
    );
}

// A repair that fails returns null, and the CLI's line for that is "failed to fix (content
// unchanged)" — true, and useless: it names no cause, so the operator cannot act and cannot
// even tell whether the cause is something they control. git already wrote the reason; this
// carries it instead of discarding it. Same channel as the NOTE above, for the same reason:
// console binds its stream once, so a test proving this reaches stderr would see nothing.
// A displaced registration is moved aside, never deleted — see settleStaleRegistration. The
// operator has to be told, because the only other party who could is the machine that cannot
// be reached: if that path comes back, its worktree will have lost its registration, and this
// line is the one record of where the contents went.
// Removal runs git against the QUARANTINED copy, so git's refusal names a path inside
// `.ccc-worktree-quarantine-*` — and the quarantine is rolled back before the operator reads
// the line. The one concrete noun in the sentence is therefore a path that does not exist by
// the time it is printed:
//
//     services/web: fatal: '…/.ccc-worktree-quarantine-6JLX1n/web' contains modified or
//                   untracked files, use --force to delete it
//
// while the operator's dirty files are at `<workspace>/services/web`. ccc knows that path —
// it is already prefixing the line with it. Only the quarantine token is substituted; git's
// sentence is otherwise passed through, because its wording is the accurate part.
const QUARANTINED_PATH_IN_MESSAGE =
    // A quote right before a path begins one. Any other may end the one before it.
    /'(?:[A-Za-z]:)?[\\/][^'\n]*\.ccc-worktree-quarantine-[^'\n]*'|"(?:[A-Za-z]:)?[\\/][^"\n]*\.ccc-worktree-quarantine-[^"\n]*"|[^\s'"]*\.ccc-worktree-quarantine-[^\s'"]*/g;

export function relayNestedRemovalError(
    name: string,
    operatorPath: string,
    error: unknown,
): string {
    const message = (error as Error)?.message ?? String(error);
    return `${name}: ${atOperatorPath(message, operatorPath)}`;
}

/** The place that a message names, as the user knows it. What is still in the private folder is named there. */
export function atOperatorPath(message: string, operatorPath: string): string {
    return message.replace(QUARANTINED_PATH_IN_MESSAGE, (match) => {
        const quote = match.startsWith("'") || match.startsWith('"') ? match[0] : "", path = quote ? match.slice(1, -1) : match;
        const below = /\.ccc-worktree-quarantine-[^/\\]*(?:[/\\]+[^/\\]+)?(.*)$/s.exec(path)?.[1] ?? "";
        return existsSync(quote === '"' ? path.replaceAll("\\\\", "\\") : path) ? match : `${quote}${operatorPath}${below}${quote}`;
    });
}

export function noticeKeptSubmodules(place: string, kept: string): void {
    process.stderr.write(`[ccc] NOTE: The old Git data of ${terminalSafe(place)} has submodules, which may hold commits that are nowhere else.\n`
        + `      ccc keeps it in ${terminalSafe(kept)}. Each folder below "modules" there is a Git repository.\n`
        + "      Delete it when you have what you need.\n");
}

export function warnDisplacedWorktreeRegistration(recordedPath: string, quarantine: string): void {
    process.stderr.write(
        `[ccc] NOTE: A worktree registration recorded at ${terminalSafe(recordedPath)}\n`
        + "      held this branch, and that path cannot be reached from here. It was moved\n"
        + `      aside to ${terminalSafe(quarantine)} rather than deleted,\n`
        + "      because ccc cannot see whether a working tree is still using it.\n"
        // Said because this is the only place it can be said. The name is now free, so the
        // new worktree takes it, and the working tree at the recorded path — whose own `.git`
        // file still names that entry — resolves to the NEW worktree's index and HEAD. A
        // commit made there moves the branch and writes through this workspace's index. "It
        // was moved aside rather than deleted" reads as "deregistered, contents kept", which
        // is only half of what happened.
        // `git worktree repair` was this line's first advice and it is WRONG here, measured:
        // the premise of this whole path is that the source repository is the SAME directory
        // on both sides of the mount, so repair rewrites the one registration back to the
        // other side's path — un-repairing this workspace, aborting `ccc` again, and leaving
        // both working trees on one gitdir. The operator was stuck until they undid it by
        // hand. Do not name a command whose effect depends on a premise this message cannot
        // check; name the state and the artefact instead.
        + "      If that path comes back, its working tree resolves to THIS workspace's index\n"
        + "      and HEAD — a commit made there would write through them. Do not use it until\n"
        + "      one of the two working trees has been re-created. The directory above is the\n"
        + "      only copy of the other side's HEAD, index and reflog, and ccc will not\n"
        + "      reclaim it.\n",
    );
}

export function warnWorktreeRepairFailure(destinationPath: string, gitStderr: string): void {
    const reason = gitFailureReason(gitStderr);
    process.stderr.write(
        `[ccc] NOTE: Could not recreate the worktree at ${terminalSafe(destinationPath)}.\n`
        + `      git said: ${reason ? terminalSafe(reason) : "nothing"}\n`
        + "      The directory was left exactly as it was.\n",
    );
}

export function warnUnreachableNestedRepository(
    candidatePath: string,
    recorded: string,
    // Whether `ccc @<branch>` repairs this, and whether `ccc rm -f` deletes it. Both are true
    // in the unified layout and neither is in the multi-repo one, where `ccc @<branch>` dies
    // with a raw `Workspace repository '<name>' is not owned by its source repository` and
    // `ccc rm -f` refuses with the same. An earlier version of this NOTE asserted both
    // unconditionally, which is the fourth time in this task a claim was measured in one
    // layout and shipped for both — and the third of those is what put "run it in both
    // layouts before it ships" in the guide.
    managedLayout: boolean,
): void {
    // The scan runs more than once per invocation, and repeating the same line
    // teaches an operator to skim past it.
    if (warnedUnreachableNestedRepositories.has(`unreachable:${candidatePath}`)) return;
    warnedUnreachableNestedRepositories.add(`unreachable:${candidatePath}`);
    // The container-boundary sentence is a diagnosis, and it is now the only case that
    // reaches here: the caller skips only when it has a recorded path that is not there.
    // There used to be a second branch for skips with no recorded path, which was how a
    // malformed-metadata failure got this diagnosis attached to it; narrowing the skip
    // removed those failures from this function rather than rewording them.
    // Written straight to the stream rather than through console.warn: console binds its
    // stream once, so a test that intercepts process.stderr.write to prove this line goes
    // to stderr would see nothing, and the channel would stop being pinned.
    process.stderr.write(
        `[ccc] NOTE: Skipping nested Git repository ${terminalSafe(candidatePath)}: its Git metadata\n`
        // "It is left as ordinary files" was true about the SCAN's decision and false about
        // the run: `ccc rm -f` prints this line and then deletes those files with the
        // workspace. That is the same defect as the sibling NOTE's "will not delete it",
        // fixed once already; this one was missed in that sweep and only became reachable
        // when the -f path stopped crashing and started deleting. Say what holds on both
        // sides of the flag.
        + `      names ${terminalSafe(recorded)}, which does not exist here. It is left as ordinary\n`
        + (managedLayout
            ? "      files — which `ccc @<branch> rm -f` deletes along with the workspace, unless you repair\n"
                + "      it first by running `ccc @<branch>` from the source repository — the same\n"
                + "      invocation the sibling NOTE names, and the only one that repairs.\n"
            // Multi-repo: measured, `ccc @<branch>` raises `Workspace repository '<name>' is
            // not owned by its source repository` and `ccc rm -f` refuses with the same, so
            // neither claim above is true here. Say what the operator can actually do, which
            // is the remedy the ownership refusal already gives and which was verified to
            // terminate in this layout.
            // "in the source repository if it is one" is not filler. The arm is chosen by the
            // WORKSPACE's layout, and the ownership check that makes the two claims above true
            // or false branches on the SOURCE's — they agree in the ordinary layouts and come
            // apart in real ones, e.g. a workspace whose root `.git` was removed by a partial
            // removal while the source is unified and still holds the branch at its root.
            // Pruning only the nested repositories there leaves that registration, and the
            // next `ccc @<branch>` dies on it. This is the sentence ccc already ships in the
            // ownership refusal, and it terminates in both.
            : "      files. ccc cannot repair or delete this layout's nested repository while it\n"
                + "      cannot prove it owns it: move what you want to keep out of the workspace,\n"
                + "      delete the workspace directory yourself, then run `git worktree prune` in\n"
                + "      the source repository if it is one, and in each nested repository.\n")
        // The container boundary is the common cause, not the only one: a workspace that was
        // moved or renamed leaves the same unresolvable back-pointer with no container
        // anywhere near it, and an operator told "registered inside the container" about a
        // directory they dragged across their disk will go looking for a container.
        + "      Usually this is the container boundary — a worktree registered inside the\n"
        + "      container records a container path the host cannot resolve, and the reverse.\n"
        + "      A workspace that was moved or renamed leaves the same trace.\n",
    );
}
