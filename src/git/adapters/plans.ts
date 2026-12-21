import { ServerError } from "../../server/adapters/errors.js";
import type { Queue } from "../application/queue.js";
import type { Outcome, Request } from "../domain/model.js";
import { createBranch, deleteBranch, landed, merge, proceed, rebase, renameBranch, switchBranch } from "./branches.js";
import { commit, committed, lines, resolve, stage, stash, stashApply, unstage } from "./changes.js";
import { stashList } from "./history.js";
import { withRepositoryLock } from "./lock.js";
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
/** Work on one index waits for its checkout. Work on branches, worktrees and fetched refs waits for the whole
 *  repository, also in other CCC processes. A push changes the remote, so it only waits for other pushes. */
export async function inTurn<T>(serial: Queue, repo: Repository, {kind}: Request, work: () => Promise<T>): Promise<T> {
    const index = () => serial(repo.gitDir + "\0index",work); // in the main working copy both folders are the same
    if (["stage","unstage","stage-lines","unstage-lines","resolve"].includes(kind)) return index();
    if (kind === "push") return serial(repo.commonDir + "\0push",work);
    // The index is only taken once the repository is free, so staging goes on during a long fetch or fork.
    return serial(repo.commonDir,() => withRepositoryLock(repo.commonDir,kind === "fetch" ? work : index,
        () => new ServerError("busy","다른 작업이 이 저장소를 바꾸는 중입니다. 끝난 뒤 다시 실행하세요."),120000));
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
