import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { drives } from "../../project/adapters/drives.js";
import { realPathAsync } from "../../real-path.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome, Worktree } from "../domain/model.js";
import { operations } from "../domain/words.js";
import { awaited, dropBranch, realBranch, usedBy } from "./branches.js";
import type { LookOptions, Seen } from "../../repository/application/working-copies.js";
import { leftText, objections } from "../../repository/domain/index.js";
import { correctMarker, readLink, slashes } from "./files.js";
import { handOver } from "../../repository/adapters/git.js";
import { surviving } from "./lock.js";
import { blocked, branchName, late, must, names, plan, refusal, refused, sessionIds, withNote, type Context, type Of, type Plan, type Surroundings } from "./plan.js";
import { worktreeList } from "./reading.js";
import type { Settings } from "./settings.js";
import { commitOf, digest, openRepository, snapshot, type Repository } from "./repository.js";
import { maybe, read, text, write, writeWithout, type Trusted, type Written } from "./run.js";

export type Found = Pick<Worktree,"id" | "path" | "name" | "main" | "here" | "head" | "branch" | "locked" | "missing" | "away" | "elsewhere" | "container" | "holds">;
const content = (file: string) => readFile(file,"utf8").then(value => value.trim(),() => "");
/** During a rebase or bisect HEAD has no branch, but Git will still go back to one or move it. Of a branch with another
 *  name, `git worktree list` only gives the real one. */
async function holds(directory: string) {
    const files = ["rebase-merge/head-name","rebase-apply/head-name","BISECT_START","rebase-merge/update-refs","HEAD"];
    const [merge,apply,bisect,more,head] = await Promise.all(files.map(name => content(join(directory,name))));
    const refs = [merge,apply,head.replace(/^ref: /,""),bisect && "refs/heads/" + bisect,...more.split(/\r?\n/)];
    return refs.filter(ref => ref.startsWith("refs/heads/") && !ref.startsWith("refs/heads/."));
}
/** What the registrations say, by folder. CCC marks copies that containers use too. */
async function registrations(repo: Repository) {
    const root = join(repo.commonDir,"worktrees"), map = new Map<string,{container: boolean; holds: string[]}>();
    for (const name of await readdir(root).catch(() => [])) {
        const at = join(root,name);
        map.set(dirname(resolve(at,await content(join(at,"gitdir")))),{container:existsSync(join(at,".ccc-container-gitdir")),holds:await holds(at)});
    }
    return map;
}
/** For a submodule Git names its Git directory instead of the folder with the files. */
async function mainFolder(repo: Repository, path: string) {
    if (path !== repo.commonDir) return path;
    if (repo.gitDir === repo.commonDir) return repo.cwd;
    const folder = await maybe(repo,["config","--get","--file",join(repo.commonDir,"config"),"core.worktree"]);
    return folder ? resolve(repo.commonDir,folder) : path;
}
export async function worktrees(repo: Repository): Promise<Found[]> {
    const [list,known,main] = await Promise.all([worktreeList(args => text(repo,args)),registrations(repo),holds(repo.commonDir)]);
    return Promise.all(list.map(async (w,i) => {
        const folder = i === 0 ? await mainFolder(repo,w.path) : w.path, away = w.away ?? drives.isAway(folder), missing = !away && !existsSync(folder);
        const path = missing || away ? folder : await realPathAsync(folder), held = i === 0 ? main : known.get(w.path)?.holds ?? [];
        return {id:digest(w.path),path,name:basename(path),main:i === 0,here:path === repo.cwd,head:w.head,...(w.branch ? {branch:w.branch} : {}),
            ...(w.locked === undefined ? {} : {locked:w.locked}),missing,...(away ? {away} : {}),...(w.away ? {elsewhere:true as const} : {}),...(held.length ? {holds:held} : {}),container:known.get(w.path)?.container || (missing && w.path.startsWith("/project/"))};
    }));
}

/** Answers with a new copy, once Git knows it at this place. */
async function made(repo: Repository, around: Surroundings, path: string): Promise<Outcome | undefined> {
    const real = await realPathAsync(path).catch(() => undefined), found = real && (await worktrees(repo)).find(w => w.path === real);
    if (!found) return undefined;
    const {checkout,note} = around.connect(real);
    return {state:"done",head:found.head,branch:found.branch?.replace("refs/heads/",""),checkout,...(note ? {note} : {})};
}
const noFiles = "작업 사본은 만들었지만 파일을 쓰지 못했습니다. 그 폴더의 터미널에서 git reset --hard를 실행하세요.";
/** Git writes the index last, once all files are there. */
function filled(path: string) {
    const link = readLink(path);
    return link.kind === "worktree" && existsSync(join(link.directory,"index"));
}
/** After a lost answer. Connecting a folder again changes nothing. */
export async function addedWorktree(repo: Repository, around: Surroundings, request: Of<"worktree-add">, seen: Record<string,string>) {
    if (!seen.path || !seen.from) return undefined;
    // Git goes on without the server that started it.
    if (surviving(repo.commonDir)) return undefined;
    const branch = request.branch && await realBranch(repo,"refs/heads/" + request.branch);
    const known = (await worktrees(repo)).some(w => w.path === seen.path && w.head === seen.from && w.branch === branch);
    const result = known ? await made(repo,around,seen.path) : undefined;
    return result && withNote(result,filled(seen.path) ? undefined : noFiles);
}
/**
 * Settings can count for this folder or its branch only (`includeIf`), so the user may never have been asked about their
 * commands. They show in the new copy while it has no files. If there are such commands, the files are written without them.
 * Answers what the user has to know, or the settings with which Git may do the rest.
 */
async function guardedFiles(path: string): Promise<string | Settings> {
    const opened = await openRepository(path).catch(() => undefined);
    if (!opened) return noFiles;
    const {refused,settings} = opened;
    if (!refused.length) return settings;
    await writeWithout(opened,["reset","--hard","--quiet","--no-recurse-submodules"]);
    if (!filled(path)) return noFiles;
    return "저장소 설정에 이 사본에서만 쓰이는 명령이 있습니다. 실행하지 않고 파일을 만들었으니 사본을 열어 확인하세요: " + names(refused.map(([key]) => key));
}

export async function addWorktree({repo,around}: Context, request: Of<"worktree-add">): Promise<Plan> {
    const list = await around.worktrees(repo);
    const name = request.branch === undefined ? undefined : await branchName(repo,request.branch), ref = "refs/heads/" + name;
    const existing = name ? await commitOf(repo,ref) : undefined;
    const from = existing ?? await commitOf(repo,request.from), user = existing && (usedBy(list,ref) ?? usedBy(list,await realBranch(repo,ref)));
    // The place is chosen here, next to the main working copy. The page only chooses the branch.
    // It is the one where `ccc @branch` looks. Windows has no folders with these characters, so nothing looks for them there.
    const wanted = name ?? from?.slice(0,8) ?? "copy", label = process.platform === "win32" ? wanted.replace(/[<>"|]+/g,"-") : wanted;
    const path = around.copies.vacant(repo.commonDir,label,list.map(w => w.path));
    return plan({from:from ?? "gone",branch:existing ?? "new",path},{target:name,targetSha:from,path},async () => {
        /** The hooks are always those of this folder, which the user has allowed. */
        const add = async (options: string[], from: Trusted<Repository> = repo) => {
            const written = await write(from,["worktree","add","--no-guess-remote",...options]);
            // Git has written these with the private settings that only this command had.
            if (existsSync(join(path,".git"))) { correctMarker(path,repo.commonDir); await handOver(path); }
            return written;
        };
        const failed = (written?: Pick<Written,"output" | "timedOut">) =>
            refused("worktree-failed","작업 사본을 만들지 못했습니다.",written ?? {output:"",timedOut:false});
        const empty = (start: string[], commit: string) => add(["--no-checkout",...start,"--",path,commit]);
        const start = name ? [] : ["--detach"], again = name ?? from!;
        const own = around.copies.maker(repo.commonDir), isNew = name !== undefined && !existing;
        if (isNew) await must(repo,["branch","--no-track",name,from!],"worktree-failed","작업 사본을 만들지 못했습니다.");
        /** The new branch goes with the copy that it was made for, unless it has moved since. */
        const without = async (error: Error) => {
            if (isNew && !usedBy(await worktrees(repo),ref)) await dropBranch(repo,ref,from!);
            return error;
        };
        await own.addFolder(path,async () => {
            const first = await empty(start,again);
            if (first.code !== 0) throw failed(first);
        }).catch(async error => { throw await without(error as Error); });
        // As `git worktree list` names it: the name can stand for another branch.
        const branch = name && await realBranch(repo,ref);
        const allowed = await guardedFiles(path);
        let note = typeof allowed === "string" ? allowed : undefined;
        if (typeof allowed !== "string") {
            // Only `git worktree add` runs the hook with the right variables, so the empty copy makes room for a complete one.
            const cleared = await own.takeBack(true).then(() => true,() => false);
            const whole = cleared ? await add([...start,"--",path,again],{...repo,settings:allowed}) : undefined;
            // Git takes the copy away again if a filter fails. A hook may fail after everything was made.
            if (whole?.code !== 0 && !existsSync(path) && (await empty(start,again)).code !== 0) throw await without(failed(whole));
            if (!filled(path)) note = noFiles;
            else if (whole?.code !== 0) note = "작업 사본은 만들었지만 Git이 마지막에 오류를 알렸습니다. post-checkout 훅을 확인하세요.";
        }
        const result = await made(repo,around,path);
        if (!result) throw failed();
        const moved = result.head !== from || result.branch !== branch?.replace("refs/heads/","");
        if (moved) note = [note,"작업 사본은 만들었지만 post-checkout 훅이 다른 곳으로 옮겼습니다. 지금 위치: "
            + [result.branch,result.head!.slice(0,8)].filter(Boolean).join(" ")].filter(Boolean).join(" ");
        return withNote(result,note);
    },!from ? blocked("missing","시작할 커밋이 더 이상 없습니다.") : user ? blocked("branch-in-use","다른 작업 사본에서 사용 중인 브랜치입니다: " + user.path)
        : name && !existing && awaited(list,ref) ? awaited(list,ref)! : !name && !request.detach ? blocked("invalid","브랜치 이름을 입력하세요.") : {});
}
const noAnswer = ({elsewhere}: Found) => blocked("folder-away",elsewhere ? "다른 컴퓨터에 있는 사본이라 여기서는 열거나 바꾸지 않습니다. 그 폴더를 프로젝트에 추가한 뒤 그곳에서 작업하세요."
    : "이 사본이 있는 드라이브가 응답하지 않습니다. 드라이브나 네트워크 연결을 확인한 뒤 다시 시도하세요.");
/** Git writes zeros for a branch without a commit. */
const headOf = ({head}: Pick<Found,"head">) => /^0*$/.test(head) ? undefined : head;
export async function changeWorktree({repo,around}: Context, request: Of<"worktree-remove" | "worktree-lock" | "worktree-connect">): Promise<Plan> {
    const found = (await around.worktrees(repo)).find(w => w.id === request.worktree);
    if (!found) throw new ServerError("missing","등록되지 않은 작업 사본입니다.");
    const {path} = found, ids: Record<string,string> = {worktree:path};
    if (request.kind === "worktree-connect") return plan(ids,{path},async () => {
        const {checkout,note} = around.connect(path);
        if (!checkout) throw new ServerError("not-connected",note ?? "폴더를 연결하지 못했습니다.");
        return {state:"done",checkout};
    },found.away ? noAnswer(found) : found.missing ? blocked("folder-missing","이 컴퓨터에 폴더가 없습니다.") : {});
    if (request.kind === "worktree-lock") return plan({...ids,locked:found.locked ?? "open"},{path},async () => {
        await must(repo,request.locked ? ["worktree","lock","--reason","CCC","--",slashes(path)] : ["worktree","unlock","--",slashes(path)],"worktree-failed","잠금을 바꾸지 못했습니다.");
        return {state:"done"};
    },found.main ? blocked("invalid","원본 작업 폴더는 잠글 수 없습니다.") : found.elsewhere ? noAnswer(found) : {});

    Object.assign(ids,{head:found.head,branch:found.branch ?? ""});
    const reason = found.main ? blocked("main","저장소 원본입니다. 제거할 수 없습니다.") : found.here ? blocked("here","지금 보고 있는 사본입니다. 다른 사본을 연 뒤 제거하세요.")
        : found.locked !== undefined ? blocked("locked","잠긴 사본입니다. 먼저 잠금을 푸세요.")
        : found.away ? noAnswer(found) : found.missing && found.container ? blocked("container","컨테이너에서 만든 사본입니다. 여기서는 사용 여부를 확인할 수 없어 정리하지 않습니다.") : undefined;
    const needed = reason ? undefined : await around.needed(path);
    const facts = {path,branch:found.branch?.replace("refs/heads/",""),head:found.head};
    // The plan took a moment. Sessions, folders and files that came meanwhile count too.
    const removing = (options: LookOptions) => () => around.copies.vacate(path,async () => {
        const now = await around.copies.look(path,options);
        const agreed = {head:headOf(found),contents:ids.ignored,missing:found.missing};
        const {removal,refused} = around.copies.clear(repo.commonDir,now,agreed);
        if (refused) throw late(wording(refused,now,0));
        const disconnect = await around.disconnecting(repo,path);
        const {containers} = await around.copies.remove(removal);
        return withNote(withNote({state:"done",head:found.head},disconnect()),leftText(containers));
    });
    if (reason) return refusal(ids,facts,reason);
    if (needed) return refusal(ids,facts,blocked(needed.code,needed.message));
    if (found.missing) {
        const kept = headOf(found) === undefined || (await read(repo,["for-each-ref","--count=1","--format=x",`--contains=${found.head}`])).out.length > 0;
        if (!kept) return refusal(ids,facts,blocked("lost-commits",lostText + found.head));
        const options = {gone:repo.commonDir}, seen = await around.copies.look(path,options), [objection] = objections(seen.facts);
        Object.assign(ids,{sessions:sessionIds(seen.sessions),ignored:seen.contents});
        if (objection) return refusal(ids,facts,wording(objection,seen,0));
        return plan(ids,{...facts,tags:seen.tags},removing(options),{confirm:{field:"missing",
            message:"폴더를 찾을 수 없습니다. 옮겼거나 연결하지 않은 디스크에 있다면, 정리한 뒤에는 그 폴더를 Git으로 쓸 수 없고 스테이징한 내용도 사라집니다."
                + [...(seen.tags.length ? [tagText(seen)] : []),...unlocatedText(seen),...containerText(seen)].map(text => " " + text).join("")}});
    }
    const target = await openRepository(path), links = readLink(path);
    if (target.refused.length) return refusal(ids,facts,blocked("untrusted","이 사본의 설정에 허용하지 않은 명령이 있습니다. 그 사본을 열어 먼저 확인하세요."));
    if (links.kind !== "worktree") return refusal(ids,facts,blocked("links-broken","폴더 위치와 Git 연결 정보가 다릅니다. 그 폴더에서 git worktree repair를 실행한 뒤 다시 시도하세요."));
    const options = {links};
    const [seen,state] = await Promise.all([around.copies.look(path,options),snapshot(target)]);
    Object.assign(ids,{sessions:sessionIds(seen.sessions),stamp:digest(state.index,...state.changes.map(c => c.id + c.seen)),ignored:seen.contents});
    const files = state.changes.map(({path,from,code}) => ({path,from,code})), [objection] = objections(seen.facts);
    const losses = [...(seen.ignored.length ? [`Git이 무시하는 파일 ${seen.ignored.length}개 항목도 함께 삭제되고 되돌릴 수 없습니다.`] : []),
        ...(seen.tags.length ? [tagText(seen)] : []),...unlocatedText(seen)];
    return plan(ids,{...facts,files,ignored:seen.ignored.slice(0,200),tags:seen.tags,lost:seen.commits.map(commit => ({...commit,author:"",at:0}))},removing(options),{
        warnings:[...(found.container ? ["터미널에서 실행한 ccc가 이 사본을 쓰고 있다면 먼저 끝내세요."] : []),...containerText(seen)],
        ...(objection ? wording(objection,seen,state.all.length) : {}),
        ...(losses.length ? {confirm:{field:"ignored",message:losses.join(" ")}} : {})});
}
const lostText = "어느 브랜치에도 없는 커밋이 있습니다. 먼저 그 커밋에 브랜치를 만드세요: ";
const tagText = ({tags}: Seen) => `다른 곳에 없는 커밋이 함께 지워지고 되찾을 수 없습니다(${tags.length}건).`;
const unlocatedText = ({unlocated}: Seen) => unlocated.length ? ["작업 폴더를 찾을 수 없는 세션이 이 사본에서 작업하고 있을 수 있습니다: "
    + names(unlocated.map(({title,projectName}) => `${title} (프로젝트 ${projectName})`)) + ". 그렇다면 제거하지 말고 먼저 그 세션을 끝내세요."] : [];
const containerText = ({containers}: Seen) => containers.length ? ["이 사본에서 쓰던 멈춘 컨테이너도 함께 지웁니다. 그 안에 따로 설치한 프로그램과 파일은 사라집니다: " + names(containers)] : [];
const worktreeOps: Record<string,string> = {...operations,bisect:"Bisect"};
/** The words of this panel for what the shared check found. */
function wording({code,message}: {code: string; message: string}, {facts,hidden,status,sessions,release,onlyOf}: Seen, changes: number) {
    switch (code) {
        case "in-use":
            const running = sessions.filter(s => !s.closing).length;
            if (running) return blocked("sessions",`실행 중인 세션 ${running}개를 먼저 끝내세요.`);
            if (sessions.length) return blocked("closing","방금 닫은 세션이 끝나기를 기다리는 중입니다. 30초쯤 걸리고, 끝나면 여기서 바로 제거할 수 있습니다.");
            return blocked(code,"이 폴더나 그 안의 폴더를 쓰는 세션 또는 컨테이너가 있습니다. 먼저 끝내세요.");
        case "operation": return blocked("unfinished","끝나지 않은 " + (facts.operation && Object.hasOwn(worktreeOps,facts.operation) ? worktreeOps[facts.operation] : "Git") + " 작업이 있습니다.");
        case "files-open": return blocked(code,"다른 프로그램이 이 사본의 파일을 열고 있습니다. 그 프로그램에서 닫은 뒤 다시 시도하세요: " + names(facts.open ?? []));
        case "dirty": return changes || !hidden.length ? blocked(code,`커밋하지 않은 변경 ${changes || facts.changes}개가 있습니다. 먼저 커밋하거나 stash에 넣으세요.`)
            : blocked("hidden",`Git에 숨긴 수정(assume-unchanged, skip-worktree) ${hidden.length}개가 있습니다. 숨김을 풀고 커밋하거나 파일을 다른 곳으로 옮기세요: ` + names(hidden));
        case "unpushed": return blocked("lost-commits",lostText + status?.head);
        case "submodule-work": return blocked(code,"서브모듈에 다른 곳에 없는 작업이 있습니다. 먼저 저장하세요: " + names(facts.submoduleWork));
        case "used-elsewhere":
            return blocked(code,"다른 폴더가 이 사본 안의 저장소를 사용합니다. 제거하면 그 폴더를 Git으로 쓸 수 없습니다: " + names(facts.users));
        case "not-readable": return blocked(code,"Git이 읽지 못하는 저장소가 안에 있어 무엇이 사라지는지 알 수 없습니다. 제거하지 않습니다: " + names(facts.unreadable));
        case "last-folder": return blocked(code,"프로젝트 " + onlyOf + "의 유일한 폴더입니다. 다른 폴더를 먼저 연결하세요.");
        case "nested": return blocked(code,release ?? "다른 작업 폴더나 저장소가 안에 있습니다. 먼저 정리하거나 옮기세요: " + names(facts.nested));
        case "changed": return blocked(code,"확인한 뒤 작업 사본이 바뀌었습니다. 현재 상태를 확인하고 다시 실행하세요.");
        case "locked": return blocked(code,"잠긴 사본입니다. 먼저 잠금을 푸세요.");
        default: return blocked(code,message);
    }
}
