import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome, Preview, Worktree } from "../domain/model.js";
import { commits, compare } from "./history.js";
import { blocked, branchName, headOf, must, plan, refused, sessionIds, sessionWarning, settle, type Context, type Of, type Plan } from "./plan.js";
import { commitOf, digest, isAncestor, type Repository, type Snapshot } from "./repository.js";
import { maybe, read, text, write } from "./run.js";

const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//,"");
const usedBy = (list: Worktree[], ref: string) => list.find(w => w.branch === ref);
const symbolic = async (repo: Repository) => await maybe(repo.cwd,["symbolic-ref","--quiet","HEAD"]) ?? "";
const unfinished = (now: Snapshot) => now.operation ? blocked("unfinished","Finish or abort the running " + now.operation.kind + " first.") : undefined;
const carried = (now: Snapshot) => now.changes.length ? [`커밋하지 않은 변경 ${now.changes.length}${now.truncated ? "개 이상" : "개"}은 그대로 따라갑니다. 겹치는 파일이 있으면 Git이 거절합니다.`] : [];

async function switchTo(repo: Repository, ref: string): Promise<Outcome> {
    const written = await write(repo.cwd,["switch","--quiet","--no-guess",short(ref)]);
    if (await symbolic(repo) !== ref) throw refused("switch-refused","Git did not switch the branch. Your files were left as they are.",written);
    return {state:"done",head:await headOf(repo),branch:short(ref)};
}
export async function switchBranch({repo,now,around}: Context, {branch}: Of<"switch">): Promise<Plan> {
    const [target,sessions,list] = await Promise.all([commitOf(repo,branch),around.sessions(),around.worktrees(repo)]);
    const other = usedBy(list,branch);
    return plan({head:now.head,branch:now.branch,target:target ?? "gone",sessions:sessionIds(sessions)},{branch:now.branch,target:short(branch),targetSha:target,
        files:target && now.head ? (await compare(repo,now.head,target)).files : []},() => switchTo(repo,branch),
    {warnings:[...sessionWarning(sessions),...carried(now)],...(unfinished(now) ?? (!branch.startsWith("refs/heads/") ? blocked("invalid","Select a local branch.")
        : other && !other.here ? blocked("branch-in-use","This branch is open in " + other.path + ".") : other ? blocked("same","This branch is already open here.") : {}))});
}
export async function createBranch({repo,now,around}: Context, request: Of<"branch-create">): Promise<Plan> {
    const name = await branchName(repo,request.name), ref = "refs/heads/" + name;
    const source = request.track ?? request.from;
    const [from,taken,sessions] = await Promise.all([commitOf(repo,source),commitOf(repo,ref),request.switch ? around.sessions() : []]);
    const remotes = (await text(repo.cwd,["remote"])).split("\n").filter(Boolean).sort((a,b) => b.length - a.length);
    const tracked = request.track && short(request.track), remote = remotes.find(r => tracked?.startsWith(r + "/"));
    if (request.track && !remote) throw new ServerError("invalid","Select a branch of a remote.");
    return plan({from:from ?? "gone",name:taken ?? "free",...(request.switch ? {head:now.head,branch:now.branch,sessions:sessionIds(sessions)} : {})},
        {target:name,targetSha:from},async () => {
            await must(repo,["branch","--no-track",name,from!],"branch-failed","Git did not create the branch.");
            if (remote) { await write(repo.cwd,["config","branch." + name + ".remote",remote]); await write(repo.cwd,["config","branch." + name + ".merge","refs/heads/" + tracked!.slice(remote.length + 1)]); }
            if (!request.switch) return {state:"done",head:from,branch:name};
            try { return await switchTo(repo,ref); }
            catch (error) {
                if (error instanceof ServerError) throw new ServerError("switch-refused","The branch was created, but Git did not switch to it. Your files were left as they are.",error.details);
                throw error;
            }
        },{warnings:request.switch ? [...sessionWarning(sessions),...carried(now)] : [],...(!from ? blocked("missing","The starting point no longer exists.")
            : taken ? blocked("name-taken","A branch with this name exists already.") : (request.switch && unfinished(now)) || {})});
}
export async function renameBranch({repo}: Context, request: Of<"branch-rename">): Promise<Plan> {
    const name = await branchName(repo,request.name), [sha,taken] = await Promise.all([commitOf(repo,request.branch),commitOf(repo,"refs/heads/" + name)]);
    return plan({branch:sha ?? "gone",name:taken ?? "free"},{branch:short(request.branch),target:name},async () => {
        await must(repo,["branch","-m",short(request.branch),name],"branch-failed","Git did not rename the branch.");
        return {state:"done",branch:name,head:sha};
    },{...(taken ? blocked("name-taken","A branch with this name exists already.") : {}),warnings:["원격에 있는 브랜치 이름은 바뀌지 않습니다."]});
}
export async function deleteBranch({repo,around}: Context, {branch}: Of<"branch-delete">): Promise<Plan> {
    const [sha,list] = await Promise.all([commitOf(repo,branch),around.worktrees(repo)]);
    const user = usedBy(list,branch);
    // Commits that no other branch, tag or remote branch leads to.
    const only = sha ? await commits(repo,[sha,"--not","--exclude=" + branch,"--glob=refs/heads/*","--remotes","--tags"]) : {commits:[],total:0};
    return plan({branch:sha ?? "gone"},{branch:short(branch),targetSha:sha,lost:only.commits,commitCount:only.total},async () => {
        // The expected commit is part of the deletion, so a branch that moved meanwhile stays.
        await must(repo,["update-ref","-d",branch,sha!],"branch-failed","Git did not delete the branch.");
        await write(repo.cwd,["config","--remove-section","branch." + short(branch)]);
        return {state:"done",head:sha,branch:short(branch)};
    },{...(user ? blocked("branch-in-use","This branch is open in " + user.path + ".") : {}),
        ...(only.total ? {confirm:{field:"unmerged",message:`이 브랜치에만 있는 커밋 ${only.total}개를 더 이상 브랜치로 찾을 수 없게 됩니다.`}} : {})});
}

/** Merges in memory to name likely conflicts. New objects go to a folder that is deleted afterwards. */
async function predicted(repo: Repository, ours: string, theirs: string) {
    const folder = await mkdtemp(join(tmpdir(),"ccc-merge-"));
    try {
        const {code,out,truncated} = await read(repo.cwd,["merge-tree","--write-tree","--name-only","--no-messages","-z",ours,theirs],{codes:[0,1,128,129],limit:512 * 1024,timeout:15000,
            env:{GIT_OBJECT_DIRECTORY:folder,GIT_ALTERNATE_OBJECT_DIRECTORIES:join(repo.commonDir,"objects")}});
        if (code === 0) return [];
        return code === 1 || truncated ? out.toString("utf8").split("\0").slice(1).filter(Boolean) : undefined;
    } catch { return undefined; } // Only a forecast. The merge itself decides.
    finally { await rm(folder,{recursive:true,force:true}); }
}
const lines = (names: string[]) => names.slice(0,5).join(", ") + (names.length > 5 ? " …" : "");
export async function merge({repo,now,around}: Context, {source,mode}: Of<"merge">): Promise<Plan> {
    const [sha,sessions] = await Promise.all([commitOf(repo,source),around.sessions()]);
    const ids = {head:now.head,branch:now.branch,index:now.index,source:sha ?? "gone"};
    const run = async (): Promise<Outcome> => {
        const title = "Merge " + (source.startsWith("refs/heads/") ? "branch '" + short(source) + "'" : source.startsWith("refs/remotes/") ? "remote-tracking branch '" + short(source) + "'" : "commit '" + sha + "'") + (now.branch ? " into " + now.branch : "");
        return settle(repo,await write(repo.cwd,["merge","--no-edit","--no-autostash","--no-squash","--commit","--no-stat","--" + mode,"-m",title,sha!]));
    };
    if (!sha || !now.head) return plan(ids,{target:short(source)},run,blocked("missing","There is nothing to merge."));
    const [base,incoming] = await Promise.all([maybe(repo.cwd,["merge-base",now.head,sha]),commits(repo,[sha,"--not",now.head])]);
    const fastForward = base === now.head, forward = fastForward && mode !== "no-ff";
    const files = base ? (await compare(repo,base,sha)).files : [];
    const touched = new Set(files.flatMap(f => f.from ? [f.path,f.from] : [f.path]));
    const overlap = [...new Set(now.changes.flatMap(row => touched.has(row.path) || row.from && touched.has(row.from) ? [row.path] : []))];
    const staged = now.changes.some(row => row.layer === "staged");
    const reason: Partial<Preview> = unfinished(now) ?? (base === sha ? blocked("up-to-date","This is already part of the current branch.")
        : mode === "ff-only" && !fastForward ? blocked("diverged","Both sides have new commits. Choose merge or rebase.")
        : overlap.length ? blocked("overlap","Commit or stash these files first: " + lines(overlap))
        : staged && !forward ? blocked("staged","Commit or unstage the staged changes first.") : {});
    const conflicts = fastForward || reason.blocked ? undefined : await predicted(repo,now.head,sha);
    return plan(ids,{branch:now.branch,head:now.head,target:short(source),targetSha:sha,base,fastForward,commits:incoming.commits,commitCount:incoming.total,files,conflicts},run,{...reason,warnings:sessionWarning(sessions)});
}
export async function rebase({repo,now,around}: Context, {onto}: Of<"rebase">): Promise<Plan> {
    const [sha,sessions] = await Promise.all([commitOf(repo,onto),around.sessions()]);
    const ids = {head:now.head,branch:now.branch,index:now.index,onto:sha ?? "gone"};
    const run = async () => settle(repo,await write(repo.cwd,["rebase","--no-autostash","--no-update-refs","--no-stat",sha!]));
    if (!sha || !now.head) return plan(ids,{target:short(onto)},run,blocked("missing","There is nothing to rebase."));
    const [base,moved,merges] = await Promise.all([maybe(repo.cwd,["merge-base",now.head,sha]),commits(repo,[now.head,"--not",sha]),text(repo.cwd,["rev-list","--count","--merges",now.head,"--not",sha,"--"])]);
    // The oldest commit that moves is on a remote as soon as any of them is.
    const open = moved.total ? Number(await text(repo.cwd,["rev-list","--count",now.head,"--not",sha,"--"])) - Number(await text(repo.cwd,["rev-list","--count",now.head,"--not",sha,"--remotes","--"])) : 0;
    const dirty = now.changes.filter(row => row.layer !== "untracked");
    const reason = unfinished(now) ?? (base === sha ? blocked("up-to-date","The branch already starts there.") : dirty.length ? blocked("dirty","Commit or stash your changes first: " + lines([...new Set(dirty.map(r => r.path))])) : {});
    return plan(ids,{branch:now.branch,head:now.head,target:short(onto),targetSha:sha,base,fastForward:base === now.head,commits:moved.commits,commitCount:moved.total},run,{...reason,
        ...(open > 0 ? {confirm:{field:"published",message:`이미 원격에 있는 커밋 ${open}개의 이력이 바뀝니다. 다음 push에서 원격 이력을 다시 써야 합니다.`}} : {}),
        warnings:[...sessionWarning(sessions),...(Number(merges) ? [`병합 커밋 ${Number(merges)}개는 풀려서 한 줄로 이어집니다.`] : [])]});
}
const stateOf = ({operation:o}: Snapshot) => o ? [o.kind,o.other ?? "",o.step ?? "",o.current?.sha ?? ""].join(" ") : "none";
export async function proceed({repo,now}: Context, {kind}: Of<"continue" | "skip" | "abort">): Promise<Plan> {
    const active = now.operation, tracked = now.changes.filter(row => row.layer !== "untracked");
    const ids: Preview["ids"] = {operation:stateOf(now),head:now.head,index:now.index};
    // Abort and skip put tracked files back. Everything that would be lost is part of what the user confirms.
    if (kind !== "continue") ids.files = digest(...tracked.map(row => row.id + row.seen));
    const facts = {branch:active?.branch,head:now.head,targetSha:active?.other,files:tracked.map(({path,from,code}) => ({path,from,code}))};
    return plan(ids,facts,async () => {
        const written = await write(repo.cwd,[active!.kind,"--" + kind]);
        if (kind !== "abort") return settle(repo,written);
        const gone = !["rebase-merge","rebase-apply","MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD"].some(name => existsSync(join(repo.gitDir,name)));
        if (!gone) throw refused("abort-failed","Git did not abort. Nothing more was tried.",written);
        return {state:"done",head:await headOf(repo)};
    },!active ? blocked("no-operation","There is no unfinished operation any more.") : kind === "continue" && now.conflicts ? blocked("conflicts","Resolve all conflicts first.")
        : kind === "skip" && active.kind === "merge" ? blocked("invalid","A merge cannot be skipped. Abort it instead.")
        : kind === "abort" ? {warnings:["작업을 시작하기 전 커밋으로 돌아갑니다. 추적 중인 파일에서 커밋하지 않은 해결 내용과 수정은 사라집니다."]}
        : kind === "skip" ? {warnings:["지금 적용하던 커밋을 빼고 계속합니다. 이 커밋에서 해결하던 내용은 사라집니다."]} : {});
}

/** After a lost answer: what the repository says about a merge, rebase or new branch. */
export async function landed(repo: Repository, now: Snapshot, request: Of<"merge" | "rebase" | "branch-create">, seen: Record<string,string>): Promise<Outcome | undefined> {
    if (request.kind === "branch-create") {
        if (await commitOf(repo,"refs/heads/" + request.name) !== seen.from) return undefined;
        return !request.switch || now.branch === request.name ? {state:"done",head:seen.from,branch:request.name} : undefined;
    }
    const target = request.kind === "merge" ? seen.source : seen.onto;
    if (now.operation?.kind === request.kind && now.operation.other === target) return now.conflicts ? {state:"conflict",head:now.head} : undefined;
    if (now.operation || now.head === seen.head || now.branch !== seen.branch || !await commitOf(repo,target)) return undefined;
    if (request.kind === "rebase") return await isAncestor(repo,target,now.head) && !await isAncestor(repo,seen.head,now.head) ? {state:"done",head:now.head} : undefined;
    const parents = (await text(repo.cwd,["rev-list","--parents","--max-count=1",now.head,"--"])).trim().split(" ").slice(1);
    return now.head === target || (parents[0] === seen.head && parents[1] === target) ? {state:"done",head:now.head} : undefined;
}
