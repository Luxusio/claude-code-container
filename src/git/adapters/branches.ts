import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { lastValue } from "./settings.js";
import type { Outcome, Preview, Worktree } from "../domain/model.js";
import { commits, compare } from "./history.js";
import { aftermath, asking, blocked, branchName, contained, follow, headOf, listed, merged, must, names, plan, refusal, refused, sessionIds, sessionWarning, settle, stagesOf, unfinished, withHooks, withNote, type Context, type Of, type Plan } from "./plan.js";
import { withoutSubmodules } from "./process.js";
import { text as fileText } from "./files.js";
import { hooksAhead, hooksAlong } from "./hooks-ahead.js";
import { aliases } from "./reading.js";
import { commitOf, digest, fileState, followedBy, identify, isAncestor, isCutOff, isShallow, operation, published, repeated, series, snapshot, staged as stagedFiles, upcoming, type Repository, type Snapshot } from "./repository.js";
import { maybe, read, text, unableToWrite, updating, write, type Written } from "./run.js";
import { restIn, strangeText, unasked } from "./stopped.js";
import { absent, applied, displaced, hidden, protect, written as files, type Target } from "./unsaved.js";

const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//,"");
export const usedBy = <W extends Pick<Worktree,"branch" | "holds">>(list: W[], ref: string) => list.find(w => w.branch === ref || w.holds?.includes(ref));
const apart = {config:[withoutSubmodules]};
/** Git began this step elsewhere and wrote its message in the encoding of the settings. It has to read it in the same one. */
function writtenElsewhere(repo: Repository) {
    const own = lastValue(repo.settings,"i18n.commitencoding");
    const isOther = own !== undefined && ["MERGE_MSG","rebase-merge/message","rebase-apply/final-commit"].some(name => {
        try { return fileText(join(repo.gitDir,name),1024 * 1024).includes("\uFFFD"); } catch { return false; }
    });
    return isOther ? ["i18n.commitEncoding=" + own] : [];
}
const deepen = "최근 커밋만 받은 저장소(shallow clone)라 ", deepened = " 터미널에서 git fetch --unshallow로 나머지를 받은 뒤 다시 시도하세요.";
/** Without a common commit Git would take every file of both sides for a new one. */
const apartFrom = (repo: Repository, base: string | undefined) => base === undefined && isShallow(repo) ? blocked("missing",deepen + "두 쪽이 갈라진 커밋이 여기에 없습니다." + deepened) : undefined;
const symbolic = async (repo: Repository) => await maybe(repo,["symbolic-ref","--quiet","HEAD"]) ?? "";
const carried = (now: Snapshot) => now.all.length ? [`커밋하지 않은 변경 ${now.all.length}개는 그대로 따라갑니다. 겹치는 파일이 있으면 Git이 거절합니다.`] : [];

/** Git gives a folder without a commit the files of the first one, but forgets what is staged there. */
const newborn = (now: Snapshot) => !now.head && now.all.some(row => row.layer === "staged") ? blocked("staged","아직 커밋이 없는 폴더라서 스테이징한 내용이 사라질 수 있습니다. 먼저 커밋하거나 스테이징을 해제하세요.") : undefined;
/** What stops Git from going to a commit that has these files. Of a folder that makes room for a file, Git also deletes what is only staged in there. */
async function inTheWay(repo: Repository, now: Snapshot, writes: Target[], direct?: boolean) {
    const files = new Set(writes.flatMap(target => target.rule === "gone" ? [] : [target.path]));
    const isBelow = (path: string) => { for (let at = dirname(path); at !== "."; at = dirname(at)) if (files.has(at)) return true; return false; };
    const lost = now.all.filter(row => row.layer === "staged" && ["A","C","R"].includes(row.code) && isBelow(row.path)).map(row => row.path);
    return lost.length ? blocked("staged","새로 스테이징한 파일이 있는 폴더 자리에 같은 이름의 파일이 들어와 지워지게 됩니다. 먼저 커밋하거나 stash에 넣으세요: " + names(lost)) : await protect(repo,writes,undefined,direct);
}
/** The folder that is on this branch, although the branch has no commit yet. Git would show every file there as deleted once it has one. */
export const awaited = <W extends Pick<Worktree,"branch" | "path">>(list: W[], ref: string) => {
    // Their disks take "Main" and "main" for one file.
    const exact = !["win32","darwin"].includes(process.platform), plain = (name?: string) => exact ? name : name?.toLowerCase();
    const user = list.find(w => plain(w.branch) === plain(ref));
    return user && blocked("branch-in-use","아직 커밋이 없는 폴더가 이 이름의 브랜치에 있습니다. 그 폴더에서 Pull을 누르거나 첫 커밋을 만드세요: " + user.path);
};
/** Commits that only a HEAD without a branch leads to. After a switch nothing would show them any more. */
async function loose(repo: Repository, now: Snapshot, next: string): Promise<{facts: Preview["facts"]; confirm: Partial<Preview>}> {
    const only = now.detached && now.head ? await commits(repo,[now.head,"--not",next,"--branches","--remotes","--tags"]) : undefined;
    return !only?.total ? {facts:{},confirm:{}} : {facts:{lost:only.commits,commitCount:only.total},
        confirm:{confirm:{field:"loose",message:`어느 브랜치에도 없는 커밋 ${only.total}개가 남겨집니다. 계속 쓰려면 먼저 그 커밋에 브랜치를 만드세요.`}}};
}
/** The branch itself, if this is only another name of it. */
export const realBranch = async (repo: Repository, ref: string) => await maybe(repo,["rev-parse","--verify","--quiet","--symbolic-full-name",ref]) || ref;
/** Files that a switch did not write, because a program opened them at the last moment. Git says so and answers with success. */
async function unwritten(repo: Repository, before: Snapshot, head: string) {
    const known = new Set(before.all.map(row => row.path)), fresh = new Set((await snapshot(repo)).all.map(row => row.path).filter(path => !known.has(path)));
    return fresh.size && before.head !== head ? (await files(repo,before.head,head)).map(target => target.path).filter(path => fresh.has(path)) : [];
}
/** Uncommitted files that `next` has in another version, for which Git refuses to switch. */
async function overlapping(repo: Repository, before: Snapshot, next: string) {
    const target = await commitOf(repo,next);
    if (!before.head || !target) return [];
    const other = new Set((await files(repo,before.head,target)).map(({path}) => path));
    return [...new Set(before.all.flatMap(row => [row.path,...(row.from ? [row.from] : [])]).filter(path => other.has(path)))];
}
async function switchTo(repo: Context["repo"], before: Snapshot, ref: string, failure = "브랜치를 전환하지 못했습니다. "): Promise<Outcome> {
    const written = await write(repo,["switch","--quiet","--progress","--no-guess","--no-overwrite-ignore",short(ref)],{...apart,...updating()});
    // Of a branch that is another name, Git answers with the real one.
    const now = await symbolic(repo);
    if (now !== ref && now !== await realBranch(repo,ref)) {
        const left = await aftermath(repo,before), overlap = written.timedOut ? [] : await overlapping(repo,before,ref);
        throw refused("switch-refused",failure + left
            + (overlap.length ? " 커밋하지 않은 변경이 그 브랜치의 내용과 겹칩니다. 먼저 커밋하거나 stash에 넣으세요: " + names(overlap) : ""),written);
    }
    const head = await headOf(repo), left = process.platform === "win32" ? await unwritten(repo,before,head) : [];
    return {state:"done",head,branch:short(ref),...(left.length ? {note:"다른 프로그램이 열고 있어 이전 브랜치의 내용으로 남은 파일이 있습니다. 그 프로그램에서 닫고 변경 목록에서 이 파일의 변경을 버리세요: " + names(left)} : {})};
}
export async function switchBranch({repo,now,around,direct}: Context, {branch}: Of<"switch">): Promise<Plan> {
    const [target,sessions,list,outside,real] = await Promise.all([commitOf(repo,branch),around.sessions(),around.worktrees(repo),around.copies.outside(repo.cwd),
        realBranch(repo,branch)]);
    // Takes about as long as the look at the files, so both go on together.
    const differs = target && now.head ? compare(repo,now.head,target) : undefined;
    const elsewhere = list.filter(w => !w.here), other = usedBy(elsewhere,branch) ?? usedBy(elsewhere,real);
    const reason = unfinished(now) ?? newborn(now) ?? (!branch.startsWith("refs/heads/") ? blocked("invalid","로컬 브랜치를 선택하세요.") : !target ? blocked("missing","브랜치가 더 이상 없습니다.")
        : short(branch).startsWith("-") ? blocked("invalid-name","-로 시작하는 브랜치는 Git이 옵션으로 읽습니다. 먼저 이름을 바꾸세요.")
        : other ? blocked("branch-in-use","다른 작업 사본에서 사용 중인 브랜치입니다: " + other.path) : now.branch === short(branch) ? blocked("same","이미 이 브랜치에서 작업 중입니다.")
        : await inTheWay(repo,now,await files(repo,now.head,target),direct));
    const left = reason ? undefined : await loose(repo,now,target!);
    return plan({head:now.head,branch:now.branch,target:target ?? "gone",sessions:sessionIds(sessions)},{...left?.facts,branch:now.branch,target:short(branch),targetSha:target,
        files:(await differs)?.files ?? []},() => switchTo(repo,now,branch),
    {...reason,...left?.confirm,warnings:[...sessionWarning(sessions),...(outside === "unknown" ? ["Docker가 답하지 않아 이 폴더를 쓰는 컨테이너가 있는지 확인하지 못했습니다."]
        : outside ? ["실행 중인 컨테이너나 ccc 세션이 이 폴더를 사용합니다."] : []),...carried(now)]});
}
/** The first commit of a folder that has none, with its files. */
const begin = async (repo: Context["repo"], now: Snapshot, sha: string) =>
    settle(repo,await write(repo,["merge","--ff-only","--no-autostash","--no-stat","--no-overwrite-ignore",sha],apart),undefined,now);
export async function createBranch({repo,now,around,direct}: Context, request: Of<"branch-create">): Promise<Plan> {
    const name = await branchName(repo,request.name), ref = "refs/heads/" + name;
    const source = request.track ?? request.from;
    // The folder is on it already, and only the first commit is missing.
    const isHere = !now.head && now.branch === name, enters = request.switch || isHere;
    const [from,taken,sessions,list] = await Promise.all([commitOf(repo,source),commitOf(repo,ref),enters ? around.sessions() : [],around.worktrees(repo)]);
    const remotes = (await text(repo,["remote"])).split("\n").filter(Boolean).sort((a,b) => b.length - a.length);
    const tracked = request.track ?? request.follow, there = tracked?.startsWith("refs/remotes/") ? short(tracked) : undefined;
    const remote = remotes.find(r => there?.startsWith(r + "/")), {restore} = request;
    if (tracked && !remote) throw new ServerError("invalid","원격 브랜치를 선택하세요.");
    const reason = !from ? blocked("missing","시작할 커밋이 더 이상 없습니다.") : taken ? blocked("name-taken","같은 이름의 브랜치가 있습니다.")
        : awaited(list.filter(w => !w.here),ref) ?? (enters ? unfinished(now) ?? newborn(now) ?? await inTheWay(repo,now,await files(repo,now.head,from),direct) : undefined);
    const left = enters && !reason ? await loose(repo,now,from!) : undefined;
    return plan({from:from ?? "gone",name:taken ?? "free",...(enters ? {head:now.head,branch:now.branch,sessions:sessionIds(sessions)} : {})},
        {...left?.facts,target:name,targetSha:from},async () => {
            if (!isHere) await must(repo,["branch","--no-track",name,from!],"branch-failed","브랜치를 만들지 못했습니다.");
            const first = isHere ? await begin(repo,now,from!) : undefined;
            // The settings of a branch can also hold an address instead of a name.
            const isGone = restore && restore.remote !== "." && !remotes.includes(restore.remote) && !/[/\\:]/.test(restore.remote);
            const note = isGone ? `이 브랜치가 따라가던 원격 ${restore.remote}이(가) 더 이상 없어 지금은 원격 브랜치를 따라가지 않습니다.`
                : restore ? await follow(repo,name,restore.remote,restore.merge)
                : remote && await follow(repo,name,remote,"refs/heads/" + there!.slice(remote.length + 1));
            return withNote(first ? {...first,branch:name} : request.switch ? await switchTo(repo,await snapshot(repo),ref,"브랜치는 만들었지만 전환하지 못했습니다. ") : {state:"done",head:from,branch:name},note);
        },{...reason,...left?.confirm,warnings:enters ? [...sessionWarning(sessions),...carried(now)] : []});
}
export async function renameBranch({repo,around}: Context, request: Of<"branch-rename">): Promise<Plan> {
    const name = await branchName(repo,request.name), [sha,taken,list] = await Promise.all([commitOf(repo,request.branch),commitOf(repo,"refs/heads/" + name),around.worktrees(repo)]);
    return plan({branch:sha ?? "gone",name:taken ?? "free"},{branch:short(request.branch),target:name},async () => {
        await must(repo,["branch","-m","--",short(request.branch),name],"branch-failed","브랜치 이름을 바꾸지 못했습니다.");
        const old = "branch." + short(request.branch) + ".";
        // Git moves them only in the settings that it was given.
        if (repo.settings.own.some(([key]) => key.startsWith(old))) await write(repo,["config","--rename-section",old.slice(0,-1),"branch." + name]);
        return {state:"done",branch:name,head:sha};
    },{...(!sha || !request.branch.startsWith("refs/heads/") ? blocked("missing","브랜치가 더 이상 없습니다.") : taken ? blocked("name-taken","같은 이름의 브랜치가 있습니다.") : awaited(list,"refs/heads/" + name) ?? {}),warnings:["원격에 있는 브랜치 이름은 바뀌지 않습니다."]});
}
/** The expected commit is part of the deletion, so a branch that moved meanwhile stays. */
export const dropBranch = (repo: Context["repo"], ref: string, at: string) => write(repo,["update-ref","-d",ref,at]);
export async function deleteBranch({repo,around}: Context, {branch}: Of<"branch-delete">): Promise<Plan> {
    const [sha,list,links] = await Promise.all([commitOf(repo,branch),around.worktrees(repo),aliases(args => text(repo,args,{limit:32 * 1024 * 1024}))]);
    const real = links.get(branch), upstream = followedBy(repo,short(branch));
    // In this format no file tells which name a folder uses, so the real branch decides.
    const unknown = real !== undefined && existsSync(join(repo.commonDir,"reftable"));
    const user = usedBy(list,branch) ?? (unknown ? usedBy(list,real) : undefined);
    // Another name of this branch leads nowhere without it.
    const others = [...links].filter(([,target]) => target === branch).map(([name]) => name);
    // Commits that no other branch, tag or remote branch leads to.
    const places = [...[branch,...others].map(name => "--exclude=" + name),"--glob=refs/heads/*","--remotes","--tags"];
    const only = sha ? await commits(repo,[sha,"--not",...places]) : {commits:[],total:0};
    const warnings = [...(real ? [`${short(real)} 브랜치의 다른 이름입니다. 이 이름만 지우고 ${short(real)} 브랜치는 그대로 둡니다.`] : []),
        ...(others.length ? ["이 브랜치의 다른 이름은 더 이상 쓸 수 없게 됩니다: " + names(others.map(short))] : [])];
    return plan({branch:sha ?? "gone",alias:real ?? ""},{branch:short(branch),targetSha:sha,lost:only.commits,commitCount:only.total},async () => {
        const written = await dropBranch(repo,branch,sha!);
        if (written.code !== 0) throw refused("branch-failed","브랜치를 지우지 못했습니다.",written);
        await write(repo,["config","--remove-section","branch." + short(branch)]);
        return {state:"done",head:sha,branch:short(branch),...(upstream ? {upstream} : {})};
    },{warnings,...(!sha || !branch.startsWith("refs/heads/") ? blocked("missing","브랜치가 더 이상 없습니다.") : user ? blocked("branch-in-use","작업 사본에서 사용 중이거나 rebase 중인 브랜치입니다: " + user.path) : {}),
        ...(only.total ? {confirm:{field:"unmerged",message:`이 브랜치에만 있는 커밋 ${only.total}개를 더 이상 브랜치로 찾을 수 없게 됩니다.`}} : {})});
}

/** Likely conflicts, the files that will be written and the hooks after that. Only a forecast: the merge itself decides. */
const forecast = (repo: Repository, sides: string[], ours: string) => merged(repo,sides,async (tree,conflicts,env) => {
    const [writes,hooks] = await Promise.all([files(repo,ours,tree,env),conflicts.length ? undefined : hooksAhead(repo,ours,tree,env)]);
    return {conflicts,writes,hooks};
});
/** The last answer. The preview asks for it and the change that follows asks again, and on Windows that takes seconds for a thousand files.
 *  It only counts while everything that it comes from is the same: the commits, the folder with its attributes, the settings and the hooks. */
let foretold: {key: string; value: Awaited<ReturnType<typeof forecast>>} | undefined;
async function predicted(repo: Repository, now: Snapshot, sides: string[], ours: string) {
    const key = digest(repo.cwd,JSON.stringify([sides,ours,now.stamp,repo.settings,repo.refused,repo.hooks]),await fileState(repo.commonDir,"info/attributes"));
    if (foretold?.key === key) return foretold.value;
    const value = await forecast(repo,sides,ours);
    // Git may be able to tell the next time.
    if (value) foretold = {key,value};
    return value;
}
/** Every way to bring a commit into a folder without one is the same. */
async function firstPull(repo: Context["repo"], now: Snapshot, sha: string, target: string, ids: Preview["ids"], sessions: Awaited<ReturnType<Context["around"]["sessions"]>>): Promise<Plan> {
    const [incoming,writes] = await Promise.all([commits(repo,[sha]),files(repo,"",sha)]);
    return plan(ids,{branch:now.branch,head:now.head,target,targetSha:sha,fastForward:true,commits:incoming.commits,commitCount:incoming.total},() => begin(repo,now,sha),
        {...(unfinished(now) ?? newborn(now) ?? await protect(repo,writes)),warnings:sessionWarning(sessions)});
}
/** Git notes a merge also when it could not write the index, because another Git had it. Going on would commit that as merged, with nothing of the
 *  other side. A merge driver can print the same words in one that was applied, so the merge only goes on if the index holds exactly what it gives.
 *  Conflicts alone prove nothing: they can be those of the other Git. */
async function notApplied(repo: Repository, other: string, {output}: Written) {
    if (!unableToWrite.test(output) || !/^Automatic merge failed;/m.test(output)) return false;
    const noted = await operation(repo,"");
    if (noted?.kind !== "merge" || noted.other !== other) return false;
    return !await merged(repo,["HEAD",other],async (tree,_,env,stages) => await stagesOf(repo) === stages
        && await text(repo,["diff-index","--cached","--name-only","--diff-filter=u",tree,"--"],{env}) === "");
}
/** Ends the merge without touching a file or the index. The message can be the one that the other Git has left for its own commit. */
async function forget(repo: Context["repo"], title: string) {
    const file = join(repo.gitDir,"MERGE_MSG"), message = await readFile(file).catch(() => undefined);
    await must(repo,["merge","--quit"],"stopped","병합한 내용이 없는데 Git이 병합 중으로 표시했고, 그 표시를 지우지 못했습니다. 병합 커밋을 만들지 말고, 터미널에서 git merge --quit를 실행한 뒤 다시 병합하세요.");
    if (message && !message.toString("utf8").startsWith(title)) await writeFile(file,message,{flag:"wx"});
}
export async function merge({repo,now,around,direct}: Context, {source,mode}: Of<"merge">): Promise<Plan> {
    const [sha,sessions] = await Promise.all([commitOf(repo,source),around.sessions()]);
    const ids = {head:now.head,branch:now.branch,index:now.index,source:sha ?? "gone"};
    const change = async (repo: Context["repo"]): Promise<Outcome> => {
        const title = "Merge " + (source.startsWith("refs/heads/") ? "branch '" + short(source) + "'" : source.startsWith("refs/remotes/") ? "remote-tracking branch '" + short(source) + "'" : "commit '" + sha + "'") + (now.branch ? " into " + now.branch : "");
        const written = await write(repo,["merge","--no-edit","--no-autostash","--no-squash","--commit","--no-stat","--progress","--no-overwrite-ignore","--" + mode,"-m",title,sha!],updating());
        if (written.code !== 0 && await notApplied(repo,sha!,written)) {
            await forget(repo,title);
            throw refused("git-refused","Git이 병합을 끝내지 못해 취소했습니다. " + await aftermath(repo,now)
                + (written.lock ? "" : " 잠시 뒤 다시 시도하세요. 계속 안 되면 디스크의 남은 공간과 .git 폴더의 권한을 확인하세요."),written);
        }
        return settle(repo,written,undefined,now);
    }, run = () => change(repo);
    if (!sha) return plan(ids,{target:short(source)},run,blocked("missing","병합할 커밋이 없습니다."));
    if (!now.head) return firstPull(repo,now,sha,short(source),ids,sessions);
    const [base,incoming] = await Promise.all([maybe(repo,["merge-base",now.head,sha]),commits(repo,[sha,"--not",now.head])]);
    const fastForward = base === now.head, forward = fastForward && mode !== "no-ff";
    const incomingFiles = base ? (await compare(repo,base,sha)).files : [];
    const touched = new Set(incomingFiles.flatMap(f => f.from ? [f.path,f.from] : [f.path]));
    const overlap = [...new Set(now.all.flatMap(row => touched.has(row.path) || row.from && touched.has(row.from) ? [row.path] : []))];
    const staged = now.all.some(row => row.layer === "staged");
    const known: Partial<Preview> | undefined = unfinished(now) ?? apartFrom(repo,base) ?? (!base ? blocked("missing",`두 쪽에 공통 커밋이 없습니다. 따로 시작한 저장소의 기록이 맞고 정말 합치려면 터미널에서 git merge --allow-unrelated-histories ${sha.slice(0,8)}를 실행하세요.`) : base === sha ? blocked("up-to-date","이미 현재 브랜치에 들어 있습니다.")
        : mode === "ff-only" && !fastForward ? blocked("diverged","양쪽에 새 커밋이 있습니다. 병합이나 rebase를 선택하세요.")
        : overlap.length ? blocked("overlap","커밋하지 않은 변경과 겹칩니다. 먼저 커밋하거나 stash에 넣으세요: " + names(overlap))
        : staged && !forward ? blocked("staged","스테이징한 변경을 먼저 커밋하거나 해제하세요.") : undefined);
    const outlook = fastForward || known ? undefined : await predicted(repo,now,[now.head,sha],now.head);
    const writes = known ? [] : outlook?.writes ?? await files(repo,fastForward ? now.head : base!,sha);
    for (const {path} of writes) touched.add(path);
    // If Git refuses a merge, it still puts back files whose edits are hidden from it.
    const quiet = known || forward ? [] : (await hidden(repo)).filter(path => touched.has(path));
    const reason = known ?? (quiet.length ? blocked("hidden","Git에 숨긴 수정(assume-unchanged, skip-worktree)과 겹칩니다. 숨김을 풀고 커밋하거나 파일을 다른 곳으로 옮기세요: " + names(quiet)) : await inTheWay(repo,now,writes,direct));
    const hooks = reason || forward ? undefined : fastForward ? await hooksAhead(repo,now.head,sha) : outlook?.hooks;
    return withHooks(repo,[hooks],plan(ids,{branch:now.branch,head:now.head,target:short(source),targetSha:sha,base,fastForward,commits:incoming.commits,commitCount:incoming.total,files:incomingFiles,conflicts:outlook?.conflicts},run,{...reason,warnings:sessionWarning(sessions)}),change);
}
export async function rebase({repo,now,around}: Context, {onto}: Of<"rebase">): Promise<Plan> {
    const [sha,sessions,upstream] = await Promise.all([commitOf(repo,onto),around.sessions(),realBranch(repo,"@{upstream}")]);
    // What the remote has had and then removed is not work of this branch. `git pull --rebase` leaves it out as well.
    const isPull = sha && now.head && upstream.startsWith("refs/remotes/") && await realBranch(repo,onto) === upstream, fork = isPull ? await maybe(repo,["merge-base","--fork-point",upstream,now.head]) : undefined;
    const removed = fork ? await commits(repo,[fork,"--not",sha!]) : undefined, from = removed?.total ? [fork!] : [], without = [sha!,...from];
    const ids = {head:now.head,branch:now.branch,index:now.index,onto:sha ?? "gone",...(from.length ? {from:fork!} : {})};
    const change = async (repo: Context["repo"]) => settle(repo,await write(repo,["rebase","--no-autostash","--no-update-refs","--no-stat",...(from.length ? ["--onto",sha!,...from] : [sha!])]),undefined,now), run = () => change(repo);
    if (!sha) return plan(ids,{target:short(onto)},run,blocked("missing","rebase할 커밋이 없습니다."));
    if (!now.head) return firstPull(repo,now,sha,short(onto),ids,sessions);
    const [base,moved,merges] = await Promise.all([maybe(repo,["merge-base",now.head,sha]),commits(repo,[now.head,"--not",...without]),text(repo,["rev-list","--count","--merges",now.head,"--not",...without,"--"])]);
    // The oldest commit that moves is on a remote as soon as any of them is.
    const open = moved.total ? Number(await text(repo,["rev-list","--count",now.head,"--not",...without,"--"])) - Number(await text(repo,["rev-list","--count",now.head,"--not",...without,"--remotes","--"])) : 0;
    // With this setting of Git they are made again instead.
    const keepsMerges = !/^(false|no|off|0|)$/i.test(lastValue(repo.settings,"rebase.rebasemerges") ?? "");
    const dirty = now.all.filter(row => row.layer !== "untracked");
    const known = unfinished(now) ?? apartFrom(repo,base) ?? (base === sha && !from.length ? blocked("up-to-date","이미 그 커밋 위에 있습니다.") : dirty.length ? blocked("dirty","먼저 커밋하거나 stash에 넣으세요: " + names([...new Set(dirty.map(r => r.path))])) : undefined);
    const outlook = known || base === now.head ? undefined : await merged(repo,[sha,now.head],(tree,_,env) => files(repo,sha,tree,env));
    // The outcome of a merge has files that no commit names, if the other side renamed their folder.
    const reason = known ?? await protect(repo,[...await files(repo,now.head,sha),...await applied(repo,[now.head,"--not",...without]),...outlook ?? []]);
    // First Git goes to the other commit, and then it makes the own ones again.
    const hooks = reason || base === now.head ? [] : await hooksAlong(repo,now.head,sha,without[1] ?? base,[now.head,"--not",...without],[]);
    return withHooks(repo,hooks ?? [],plan(ids,{branch:now.branch,head:now.head,target:short(onto),targetSha:sha,base,fastForward:base === now.head,commits:moved.commits,commitCount:moved.total},run,{...reason,
        // Git cannot go on after a hook has stopped it in the middle of a rebase.
        ...(hooks ? {} : blocked("hooks","여기에 들어올 커밋이 훅 파일을 미리 확인할 수 없는 내용으로 바꿉니다. 도중에 멈추면 이어 갈 수 없어 시작하지 않았습니다. 병합을 선택하거나, 터미널에서 git rebase를 실행하세요.")),
        ...(open > 0 ? {confirm:{field:"published",message:`이미 원격에 있는 커밋 ${open}개의 이력이 바뀝니다. 다음 push에서 원격 이력을 다시 써야 합니다.`}} : {}),
        warnings:[...sessionWarning(sessions),...(from.length ? [`원격에서 없앤 커밋 ${removed!.total}개는 이 브랜치에서도 빠집니다: ` + names(removed!.commits.map(commit => commit.sha.slice(0,8) + " " + commit.subject))] : []),...(Number(merges) && !keepsMerges ? [`병합 커밋 ${Number(merges)}개는 풀려서 한 줄로 이어집니다.`] : [])]}),change);
}
/** Applies one commit once more, or its opposite. */
export async function pick({repo,now,around}: Context, {kind,commit}: Of<"cherry-pick" | "revert">): Promise<Plan> {
    const back = kind === "revert", [sha,parent,second,sessions] = await Promise.all([commitOf(repo,commit),commitOf(repo,commit + "^"),commitOf(repo,commit + "^2"),around.sessions()]);
    const ids = {head:now.head,branch:now.branch,index:now.index,source:sha ?? "gone"}, facts = {branch:now.branch,head:now.head,targetSha:sha};
    const change = async (repo: Context["repo"]) => settle(repo,await write(repo,[kind,...(back ? ["--no-edit"] : []),sha!],apart),undefined,now), run = () => change(repo);
    if (!sha || !now.head) return plan(ids,facts,run,blocked("missing","커밋이 없습니다."));
    if (second) return plan(ids,facts,run,blocked("merge-commit",`병합 커밋은 어느 부모를 기준으로 할지 정해야 합니다. 터미널에서 git ${kind} -m 1 ${sha.slice(0,8)}을 실행하세요.`));
    if (!parent) return plan(ids,facts,run,isCutOff(repo,sha) ? blocked("root-commit",deepen + "이 커밋이 무엇을 바꿨는지 알 수 없습니다." + deepened) : blocked("root-commit",back
        // Its opposite takes away every file that it brought. Who looks for the files of that day wants the other thing.
        ? "첫 커밋을 되돌리면 그때 들어온 파일이 모두 지워지므로 여기서 하지 않습니다. 그때의 파일로 돌아가려면 이 커밋의 메뉴에서 ‘여기서 새 브랜치’를 고르고 ‘만든 뒤 전환’을 켜세요."
        : `첫 커밋은 터미널에서 git ${kind} ${sha.slice(0,8)}로 처리하세요.`));
    const changes = (await compare(repo,parent,sha)).files, touched = new Set(changes.flatMap(f => f.from ? [f.path,f.from] : [f.path]));
    const overlap = [...new Set(now.all.flatMap(row => touched.has(row.path) || row.from && touched.has(row.from) ? [row.path] : []))];
    const known = unfinished(now) ?? (back && !await isAncestor(repo,sha,now.head) ? blocked("elsewhere","현재 브랜치에 없는 커밋입니다.")
        : now.all.some(row => row.layer === "staged") ? blocked("staged","스테이징한 변경을 먼저 커밋하거나 해제하세요.")
        : overlap.length ? blocked("overlap","커밋하지 않은 변경과 겹칩니다. 먼저 커밋하거나 stash에 넣으세요: " + names(overlap))
        : await contained(repo,{kind,other:sha},now.head) ? blocked("up-to-date","이 커밋의 내용은 이미 현재 브랜치에 있습니다.") : undefined);
    const [base,theirs] = back ? [sha,parent] : [parent,sha];
    const outlook = known ? undefined : await predicted(repo,now,["--merge-base=" + base,now.head,theirs],now.head);
    // Without a forecast every file of the commit may be written.
    const writes = known ? [] : outlook?.writes ?? await files(repo,base,theirs);
    for (const {path} of writes) touched.add(path);
    const quiet = known ? [] : (await hidden(repo)).filter(path => touched.has(path));
    const reason = known ?? (quiet.length ? blocked("hidden","Git에 숨긴 수정(assume-unchanged, skip-worktree)과 겹칩니다. 숨김을 풀고 커밋하거나 파일을 다른 곳으로 옮기세요: " + names(quiet)) : await protect(repo,writes));
    const {commits:list,total} = await commits(repo,["--no-walk=unsorted",sha]);
    return withHooks(repo,reason ? [] : [outlook?.hooks],plan(ids,{...facts,commits:list,commitCount:total,files:changes,conflicts:outlook?.conflicts},run,{...reason,warnings:sessionWarning(sessions)}),change);
}
/**
 * Commits what the user has resolved, if a line of its message begins like a comment. Git itself would take that line out, because it believes
 * that the user has seen the message in an editor. Undefined: Git can do this step.
 */
async function ownStep(repo: Context["repo"], kind: string) {
    const at = (name: string) => join(repo.gitDir,name), rebasing = kind === "rebase";
    // Git puts several messages together there, with comments of its own. In the other folder it keeps the message as it is.
    if (kind === "am" || (rebasing && (!existsSync(at("rebase-merge")) || ["message-squash","message-fixup","amend","cdate_is_adate","ignore_date"].some(name => existsSync(at("rebase-merge/" + name)))))) return undefined;
    const sign = lastValue(repo.settings,"core.commentstring") ?? lastValue(repo.settings,"core.commentchar") ?? "#", mark = sign === "auto" ? "#" : sign;
    let message;
    try { message = fileText(at("MERGE_MSG"),1024 * 1024).split("\n"); } catch { return undefined; }
    // With `commit.cleanup=scissors` everything after this line is help. So is the request for a reason.
    const cut = message.indexOf(mark + " ------------------------ >8 ------------------------");
    message = message.slice(0,cut < 0 ? undefined : cut).filter(entry => !entry.startsWith(mark + " *** SAY WHY WE ARE REVERTING"));
    // The files with conflicts, which Git names at the end.
    const hint = message.lastIndexOf(mark + " Conflicts:"), body = hint >= 0 && message.slice(hint + 1).every(entry => !entry || entry.startsWith(mark)) ? message.slice(0,hint) : message;
    if (!body.some(entry => entry.startsWith(mark)) || (await read(repo,["diff","--cached","--quiet","--ignore-submodules=dirty","--no-ext-diff","HEAD","--"],{codes:[0,1]})).code === 0) return undefined;
    let key;
    try { key = fileText(at("rebase-merge/gpg_sign_opt")).trim(); } catch { /* as the settings say */ }
    // Only a cherry-pick tells `git commit` whose work it is.
    const [name,email,date] = rebasing ? (await text(repo,["log","-1","--no-show-signature","--no-mailmap","--date=raw","--format=%an%x00%ae%x00%ad","REBASE_HEAD","--"])).trimEnd().split("\0") : [];
    // A rebase asks no hook about a message that the user has written before.
    return write(repo,["commit","--file=-","--cleanup=whitespace",...(rebasing ? ["--no-verify",...(key?.startsWith("-S") ? [key] : [])] : [])],{...apart,input:body.join("\n"),...(rebasing ? {env:{GIT_AUTHOR_NAME:name,GIT_AUTHOR_EMAIL:email,GIT_AUTHOR_DATE:date}} : {})});
}
/** Moves the branch back by one commit. Neither the index nor a file changes, so what was committed is staged again. */
export async function uncommit({repo,now}: Context, {commit}: Of<"uncommit">): Promise<Plan> {
    const [parent,second,shared] = await Promise.all([commitOf(repo,commit + "^"),commitOf(repo,commit + "^2"),published(repo,commit)]);
    const own = now.head === commit, list = own ? (await commits(repo,["--no-walk=unsorted",commit])).commits : [];
    return plan({head:now.head,branch:now.branch},{branch:now.branch,targetSha:parent,commits:list,commitCount:list.length},async () => {
        // The expected commit is part of the move, so a branch that went on meanwhile stays.
        await must(repo,["update-ref","--deref","-m","ccc: commit taken back","HEAD",parent!,commit],"branch-failed","커밋을 취소하지 못했습니다.");
        return {state:"done",head:parent};
    },{...(unfinished(now) ?? (!own ? blocked("moved","마지막 커밋이 아니어서 취소할 수 없습니다.") : second ? blocked("merge-commit","병합 커밋은 여기서 취소할 수 없습니다.")
        : !parent ? blocked("root-commit",isCutOff(repo,commit) ? deepen + "이 커밋 앞의 커밋이 여기에 없습니다." + deepened : "첫 커밋은 취소할 수 없습니다.") : {})),
    ...(own && shared ? {confirm:{field:"published",message:"이 커밋은 이미 원격에 있습니다. 취소하면 다음 push에서 원격 이력을 다시 써야 합니다."}} : {})});
}
export async function createTag({repo}: Context, request: Of<"tag-create">): Promise<Plan> {
    const name = await branchName(repo,request.name,"태그"), ref = "refs/tags/" + name;
    const [from,taken] = await Promise.all([commitOf(repo,request.from),maybe(repo,["rev-parse","--verify","--quiet",ref])]);
    return plan({from:from ?? "gone",name:taken ?? "free"},{target:name,targetSha:from},async () => {
        // The empty value stands for a name that must not exist yet.
        await must(repo,["update-ref",ref,from!,""],"tag-failed","태그를 만들지 못했습니다.");
        return {state:"done",head:from};
    },!from ? blocked("missing","태그를 붙일 커밋이 더 이상 없습니다.") : taken ? blocked("name-taken","같은 이름의 태그가 있습니다.") : {});
}
const unnamed = ({unlisted,unlistedNew}: Snapshot) => unlisted > unlistedNew ? [`이름을 표시할 수 없는 변경 ${unlisted - unlistedNew}개는 목록에 없습니다.`] : [];
const stateOf = ({operation:o}: Snapshot) => o ? [o.kind,o.other ?? "",o.step ?? "",o.current?.sha ?? "",o.waiting ?? "",o.unsure ?? ""].join(" ") : "none";
export async function proceed({repo,now}: Context, {kind}: Of<"continue" | "skip" | "abort">): Promise<Plan> {
    const active = now.operation, rest = active && active.kind !== "merge" && kind !== "abort" ? restIn(repo.gitDir) : undefined;
    if (rest?.strange) return refusal({},{branch:active?.branch},blocked("options",strangeText(rest.strange)));
    const asks = rest ? unasked(repo.commonDir,rest) : [];
    if (asks.length) return asking(repo.commonDir,asks,asks.map(([,shown]) => "rebase가 실행할 명령: " + shown),"이 rebase의 남은 작업에 이 컴퓨터에서 실행할 명령이 있습니다. 내용을 확인하고 허용한 뒤 계속하세요.");
    // Rebase puts back every tracked file. The others only touch what belongs to them, and Git keeps further edits.
    const all = active?.kind === "rebase" || active?.kind === "am", single = active?.kind === "cherry-pick" || active?.kind === "revert";
    // Only these have a list. One that an earlier series left behind says nothing about a merge.
    const queue = single ? await series(repo) : undefined, waiting = active?.waiting === true, committed = waiting && queue?.moved === true;
    const coming = waiting && queue ? await upcoming(repo,queue) : undefined, done = coming?.at === 1;
    // Git would leave out a commit that it could not begin, so that one is applied on its own first.
    const retry = kind === "continue" && waiting && !done, options = retry ? await repeated(repo) : [];
    const ofMerge = retry && !!coming?.first && !!await commitOf(repo,coming.first + "^2");
    const left = queue && queue.kind === active?.kind ? queue.todo.slice(retry ? 0 : 1) : [], began = all ? active?.original : queue?.moved ? undefined : queue?.began;
    const back = kind === "continue" || committed ? [] : await identify(repo,now.all.filter(row => row.layer !== "untracked" && (all || row.layer !== "unstaged")));
    const quiet = kind !== "continue" && all ? await hidden(repo,"reset") : [];
    const ids: Preview["ids"] = {operation:stateOf(now),head:now.head,index:now.index};
    // Abort and skip put tracked files back. Everything that would be lost is part of what the user confirms.
    if (kind !== "continue") ids.files = digest(...back.map(row => row.id + row.seen),...quiet,...await Promise.all(quiet.map(path => fileState(repo.cwd,path))));
    const target = (kind === "abort" && began) || now.head;
    const facts = {...(quiet.length ? {ignored:quiet} : {}),branch:active?.branch,head:now.head,targetSha:kind === "abort" ? target : active?.other,...listed(kind === "continue" && !now.conflicts ? await stagedFiles(repo,now.head) : back)};
    if (left.length && kind !== "abort") { const {commits:next,total} = await commits(repo,["--no-walk=unsorted",...left]); Object.assign(facts,{commits:next,commitCount:total}); }
    // Also what somebody committed in between, since a stop later in the series lets Git go back over it.
    if (queue && began && kind === "abort") { const {commits:lost,total} = await commits(repo,[now.head,"--not",began]); Object.assign(facts,{lost,commitCount:total}); }
    // Of a rebase only what the branch did not have before: a copy of one of its commits is no loss.
    if (active?.kind === "rebase" && began && kind === "abort") { const {commits:lost,total} = await commits(repo,["--cherry-pick","--right-only",began + "..." + now.head,...(active.other ? ["--not",active.other] : [])]); Object.assign(facts,{lost,commitCount:total}); }
    const remains = left.length ? ["-m","--first-parent","--no-walk=unsorted",...(active?.kind === "revert" ? ["-R"] : []),...left]
        : active?.kind === "rebase" && active.original && active.other ? [active.original,"--not",active.other] : undefined;
    const own = new Set(now.all.flatMap(row => row.layer === "unstaged" ? [] : [row.path]));
    const unsafe = active && await protect(repo,[...(kind === "continue" || committed || !target ? [] : [...await absent(repo,target),...displaced(now).filter(({path}) => all || own.has(path))]),
        ...(kind !== "abort" && remains ? await applied(repo,remains) : [])]);
    const name = (active?.current?.sha ?? (waiting ? queue?.todo[0] : undefined))?.slice(0,8) ?? "", title = [name,active?.current?.subject].filter(Boolean).join(" ");
    const others = all ? "" : " 이 작업과 관계없는 수정은 그대로 둡니다.";
    const confirm = quiet.length ? {confirm:{field:"hidden",message:`Git에 숨긴 수정(assume-unchanged) ${quiet.length}개도 함께 사라지고 되돌릴 수 없습니다: ${names(quiet)}.`}} : {};
    const step = active?.kind === "rebase" && active.original && (kind === "skip" || kind === "continue" && !now.conflicts) ? active.current?.sha : undefined;
    // What the skipped commit changes is not there for the next ones, and its files are put back first.
    const before = step && (kind === "skip" ? step : await maybe(repo,["rev-parse","--verify","--quiet",step + "^"]));
    // Later commits of the list can change the hooks again.
    const hooks = before ? await hooksAlong(repo,now.head,now.head,before,[active!.original!,"--not",step!],kind === "skip" ? back.flatMap(row => row.from ? [row.path,row.from] : [row.path]) : undefined) : undefined;
    const change = async (repo: Context["repo"]): Promise<Outcome> => {
        // After another commit Git refuses to skip. Its --continue leaves the first commit of the list out as well.
        const encoding = writtenElsewhere(repo), goOn = (...args: string[]) => write(repo,[active!.kind,...args],{config:[...apart.config,...encoding]});
        const settled = kind === "continue" && !waiting && !encoding.length ? await ownStep(repo,active!.kind) : undefined;
        // One commit alone, or a merge, is finished with that.
        if (settled && (settled.code !== 0 || !await operation(repo,""))) return settle(repo,settled,single ? now.head : undefined);
        let written = await (retry ? goOn(...options!,coming!.first!) : goOn("--" + (kind === "skip" && committed ? "continue" : kind)));
        if (retry && written.code === 0 && await series(repo)) written = await goOn("--continue");
        if (kind !== "abort") return settle(repo,written,kind === "continue" && single ? now.head : undefined);
        // A list that an older series left behind does not belong to this operation.
        const still = await operation(repo,""), gone = !still || (still.waiting && !single);
        if (!gone) throw refused("abort-failed","중단하지 못했습니다. 다른 작업은 하지 않았습니다.",written);
        return {state:"done",head:await headOf(repo)};
    };
    return withHooks(repo,hooks ?? [],plan(ids,facts,() => change(repo),!active ? blocked("no-operation","진행 중인 Git 작업이 없습니다.") : kind === "continue" && now.conflicts ? blocked("conflicts","모든 충돌을 먼저 해결하세요.")
        : kind === "skip" && active.kind === "merge" ? blocked("invalid","병합은 건너뛸 수 없습니다. 중단하세요.")
        : kind === "skip" && done ? blocked("invalid","멈췄던 커밋은 이미 처리했습니다. 계속하거나 중단하세요.")
        : (kind === "continue" || kind === "skip" && committed) && waiting && now.all.some(row => row.layer === "staged") ? blocked("staged","스테이징한 변경을 먼저 커밋하거나 해제하세요.")
        : retry && !coming!.first ? blocked("missing",`다음 커밋을 찾을 수 없습니다. 터미널에서 git ${active.kind} --continue나 --abort로 끝내세요.`)
        : retry && !options ? blocked("options",`추가 옵션(-x 등)으로 시작한 작업이라 여기서는 이 커밋을 적용할 수 없습니다. 터미널에서 git ${active.kind} <옵션> ${name}으로 적용하고, 이어서 git ${active.kind} --continue를 실행하세요.${ofMerge ? " 병합 커밋이라 -m 옵션도 있어야 합니다." : ""} 빼려면 건너뛰기를 누르세요.`)
        : ofMerge ? blocked("merge-commit",`병합 커밋은 어느 부모를 기준으로 할지 정해야 해서 여기서는 적용할 수 없습니다: ${title}. 터미널에서 git ${active.kind} -m 1 ${name}을 실행하고, 이어서 git ${active.kind} --continue를 실행하세요. 빼거나 이미 적용했다면 건너뛰기를 누르세요.`)
        : unsafe ?? (kind === "abort" && committed ? {warnings:["남은 커밋을 적용하지 않고 끝냅니다. 이미 만든 커밋과 작업 파일은 그대로 둡니다."]}
        : kind === "abort" ? {...confirm,warnings:["작업을 시작하기 전 커밋으로 돌아갑니다. 되돌아가는 파일에서 커밋하지 않은 해결 내용과 수정은 사라집니다." + others,...unnamed(now)]}
        : kind === "skip" && committed ? {warnings:["이 커밋을 적용하지 않고 계속합니다: " + title]}
        // Nothing of it was begun, but Git also takes staged edits back.
        : kind === "skip" && waiting ? {warnings:["이 커밋을 적용하지 않고 계속합니다: " + title,...(back.length ? ["되돌아가는 파일의 커밋하지 않은 변경은 사라집니다." + others] : []),...unnamed(now)]}
        : kind === "skip" ? {...confirm,warnings:["지금 적용하던 커밋을 빼고 계속합니다" + (title ? ": " + title : "") + ". 이 커밋에서 해결하던 내용은 사라집니다." + others,...unnamed(now)]}
        : retry && active.unsure ? {warnings:[`이 커밋을 이미 적용했는지 확인할 수 없습니다: ${title}. '계속'은 이 커밋부터 적용합니다. 이미 적용했다면 '건너뛰기'를 누르거나 터미널에서 git ${active.kind} --continue를 실행하세요.`]}
        : done && coming.first ? {warnings:["이미 적용한 커밋이라 다시 적용하지 않습니다: " + coming.first.slice(0,8)]} : {})),change);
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
    const parents = (await text(repo,["rev-list","--parents","--max-count=1",now.head,"--"])).trim().split(" ").slice(1);
    return now.head === target || (parents[0] === seen.head && parents[1] === target) ? {state:"done",head:now.head} : undefined;
}
