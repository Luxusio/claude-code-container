import type { Outcome, Request } from "../domain/model.js";
import { createBranch, deleteBranch, landed, merge, proceed, rebase, renameBranch, switchBranch } from "./branches.js";
import { commit, committed, lines, resolve, stage, stash, stashApply, unstage } from "./changes.js";
import { stashList } from "./history.js";
import type { Context, Plan } from "./plan.js";
import { fetch, push, pushed } from "./remotes.js";
import { snapshot, type Repository } from "./repository.js";
import { addWorktree, changeWorktree } from "./worktrees.js";

export async function planFor(context: Context, request: Request): Promise<Plan> {
    switch (request.kind) {
        case "stage": return stage(context,request as Extract<Request,{kind: "stage" | "unstage"}>);
        case "unstage": return unstage(context,request as Extract<Request,{kind: "stage" | "unstage"}>);
        case "stage-lines": case "unstage-lines": return lines(context,request);
        case "commit": return commit(context,request);
        case "fetch": return fetch(context,request);
        case "push": return push(context,request);
        case "branch-create": return createBranch(context,request);
        case "branch-rename": return renameBranch(context,request);
        case "branch-delete": return deleteBranch(context,request);
        case "switch": return switchBranch(context,request);
        case "merge": return merge(context,request);
        case "rebase": return rebase(context,request);
        case "continue": case "skip": case "abort": return proceed(context,request);
        case "resolve": return resolve(context,request);
        case "worktree-add": return addWorktree(context,request);
        case "worktree-remove": case "worktree-lock": case "worktree-connect": return changeWorktree(context,request);
        case "stash": return stash(context,request);
        case "stash-apply": case "stash-drop": return stashApply(context,request,await stashList(context.repo));
    }
}
/** Work on one index waits for its checkout, work on branches for the whole repository. Talking to a
 *  remote only moves remote branches, which Git locks itself, so it does not hold up commits. */
export function locksFor(repo: Repository, {kind}: Request) {
    if (["stage","unstage","stage-lines","unstage-lines","resolve"].includes(kind)) return [repo.gitDir];
    return kind === "fetch" || kind === "push" ? [repo.commonDir + "\0remote"] : [repo.commonDir,repo.gitDir];
}
/** Looks up what became of a request whose answer was lost. Undefined: nobody can tell. Never writes. */
export async function outcomeOf(repo: Repository, request: Request, seen: Record<string,string>): Promise<{result: Outcome} | "not-done" | undefined> {
    const found = async (result?: Outcome) => result && {result};
    switch (request.kind) {
        case "fetch": return "not-done"; // safe to repeat
        case "commit": return found(await committed(repo,request,seen));
        case "push": return found(await pushed(repo,request,seen));
        case "merge": case "rebase": case "branch-create": return found(await landed(repo,await snapshot(repo),request,seen));
        default: return undefined;
    }
}
