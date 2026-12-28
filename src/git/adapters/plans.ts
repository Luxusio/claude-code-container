import { ServerError } from "../../server/adapters/errors.js";
import type { Queue } from "../application/queue.js";
import type { Outcome, Request } from "../domain/model.js";
import { createBranch, createTag, deleteBranch, landed, merge, pick, proceed, rebase, renameBranch, switchBranch, uncommit } from "./branches.js";
import { authorOf, commit, committed, lines, noAuthor, resolve, stage, stash, stashApply, unstage } from "./changes.js";
import { stashList } from "./history.js";
import { withRepositoryLock } from "./lock.js";
import type { Context, Plan, Surroundings } from "./plan.js";
import { fetch, push, pushed } from "./remotes.js";
import { snapshot, type Repository } from "./repository.js";
import { addedWorktree, addWorktree, changeWorktree } from "./worktrees.js";

/** They make commits, and Git asks for a name only when it is about to write one. */
const signs = new Set<Request["kind"]>(["merge","rebase","cherry-pick","revert","stash","continue"]);
export async function planFor(context: Context, request: Request): Promise<Plan> {
    const plan = await planOf(context,request);
    // Such a merge is possible without a commit, but the user wants one.
    const needsNone = plan.preview.facts.fastForward && !(request.kind === "merge" && request.mode === "no-ff");
    if (plan.preview.blocked || !signs.has(request.kind) || needsNone || await authorOf(context.repo)) return plan;
    return {preview:{...plan.preview,...noAuthor}};
}
async function planOf(context: Context, request: Request): Promise<Plan> {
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
        case "cherry-pick": case "revert": return pick(context,request);
        case "uncommit": return uncommit(context,request);
        case "tag-create": return createTag(context,request);
        case "continue": case "skip": case "abort": return proceed(context,request);
        case "resolve": return resolve(context,request);
        case "worktree-add": return addWorktree(context,request);
        case "worktree-remove": case "worktree-lock": case "worktree-connect": return changeWorktree(context,request);
        case "stash": return stash(context,request);
        case "stash-apply": case "stash-drop": return stashApply(context,request,await stashList(context.repo));
    }
}
/** Work on one index waits for its checkout. Work on branches and worktrees waits for the whole repository, also in
 *  other CCC processes. Fetch and push depend on a network that may hang, so nothing local waits for them. Git itself
 *  updates every fetched ref in one step, and a merge or switch compares the commit that the user saw. */
export async function inTurn<T>(serial: Queue, repo: Repository, {kind}: Request, work: () => Promise<T>): Promise<T> {
    const index = () => serial(repo.gitDir + "\0index",work); // in the main working copy both folders are the same
    if (["stage","unstage","stage-lines","unstage-lines","resolve"].includes(kind)) return index();
    if (kind === "push" || kind === "fetch") return serial(repo.commonDir + "\0" + kind,work);
    // The index is only taken once the repository is free, so staging goes on during a long fork.
    return serial(repo.commonDir,() => withRepositoryLock(repo.commonDir,index,
        () => new ServerError("busy","다른 작업이 이 저장소를 바꾸는 중입니다. 끝난 뒤 다시 실행하세요."),120000));
}
/** Looks up what became of a request whose answer was lost. Undefined: nobody can tell. Never writes. */
export async function outcomeOf(repo: Repository, around: Surroundings, request: Request, seen: Record<string,string>): Promise<{result: Outcome} | "not-done" | undefined> {
    const found = async (result?: Outcome) => result && {result};
    switch (request.kind) {
        case "fetch": return "not-done"; // safe to repeat
        case "commit": return found(await committed(repo,request,seen));
        case "push": return found(await pushed(repo,request,seen));
        case "worktree-add": return found(await addedWorktree(repo,around,request,seen));
        case "merge": case "rebase": case "branch-create": return found(await landed(repo,await snapshot(repo),request,seen));
        default: return undefined;
    }
}
