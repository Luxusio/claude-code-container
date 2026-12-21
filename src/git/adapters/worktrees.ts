import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome, Worktree } from "../domain/model.js";
import { usedBy } from "./branches.js";
import { parseWorktrees } from "../domain/porcelain.js";
import { blocked, branchName, must, plan, refused, sessionIds, type Context, type Of, type Plan, type Surroundings } from "./plan.js";
import { commitOf, digest, fileState, openRepository, snapshot, type Repository } from "./repository.js";
import { read, text, write } from "./run.js";

export type Found = Pick<Worktree,"id" | "path" | "name" | "main" | "here" | "head" | "branch" | "locked" | "missing" | "container" | "holds">;
const content = (file: string) => readFile(file,"utf8").then(value => value.trim(),() => "");
/** During a rebase or bisect HEAD has no branch, but Git will still go back to one or move it. */
async function holds(directory: string) {
    const [merge,apply,bisect,more] = await Promise.all(["rebase-merge/head-name","rebase-apply/head-name","BISECT_START","rebase-merge/update-refs"].map(name => content(join(directory,name))));
    return [merge,apply,bisect && "refs/heads/" + bisect,...more.split("\n")].filter(ref => ref.startsWith("refs/heads/"));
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
export async function worktrees(repo: Repository): Promise<Found[]> {
    const [raw,known,main] = await Promise.all([text(repo.cwd,["worktree","list","--porcelain","-z"]),registrations(repo),holds(repo.commonDir)]);
    return Promise.all(parseWorktrees(raw).map(async (w,i) => {
        const missing = !existsSync(w.path), path = missing ? w.path : await realpath(w.path), held = i === 0 ? main : known.get(w.path)?.holds ?? [];
        return {id:digest(w.path),path,name:basename(path),main:i === 0,here:path === repo.cwd,head:w.head,...(w.branch ? {branch:w.branch} : {}),
            ...(w.locked === undefined ? {} : {locked:w.locked}),missing,...(held.length ? {holds:held} : {}),container:known.get(w.path)?.container || (missing && w.path.startsWith("/project/"))};
    }));
}
async function ignored(cwd: string) {
    const raw = await text(cwd,["status","--porcelain=v1","-z","--ignored=traditional","--untracked-files=normal"],{limit:512 * 1024});
    return raw.split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3)).sort();
}

/** Edits of files that Git was told not to look at. `git status` keeps quiet about them, and so does `git worktree remove`. */
async function hidden(cwd: string) {
    const raw = await text(cwd,["ls-files","-v","-z"],{limit:256 * 1024 * 1024,timeout:60000}), found: string[] = [], regular: string[] = [];
    for (const path of raw.split("\0").filter(line => /^[a-zS] /.test(line)).map(line => line.slice(2))) {
        const stat = await lstat(join(cwd,path)).catch(() => undefined);
        if (stat?.isFile() && !path.includes("\n")) regular.push(path); else if (stat && !stat.isDirectory()) found.push(path);
    }
    if (!regular.length) return found;
    const [now,index] = await Promise.all([text(cwd,["hash-object","--stdin-paths"],{input:regular.join("\n") + "\n",limit:64 * 1024 * 1024,timeout:60000}),text(cwd,["ls-files","-s","-z"],{limit:256 * 1024 * 1024,timeout:60000})]);
    const kept = new Map(index.split("\0").map(line => [line.slice(line.indexOf("\t") + 1),line.split(" ")[1]])), hashes = now.split("\n");
    return [...found,...regular.filter((path,i) => kept.get(path) !== hashes[i])].sort();
}
/** The registration decides, not the exit code: a hook may fail after everything was made. */
async function made(repo: Repository, around: Surroundings, path: string, sha: string, name?: string): Promise<Outcome | undefined> {
    const real = await realpath(path).catch(() => undefined);
    const found = real && (await worktrees(repo)).find(w => w.path === real && w.head === sha && w.branch === (name && "refs/heads/" + name));
    if (!found) return undefined;
    const {checkout,note} = around.connect(real);
    return {state:"done",head:sha,branch:name,checkout,...(note ? {note} : {})};
}
/** After a lost answer. Connecting a folder again changes nothing. */
export const addedWorktree = (repo: Repository, around: Surroundings, request: Of<"worktree-add">, seen: Record<string,string>) =>
    seen.path && seen.from ? made(repo,around,seen.path,seen.from,request.branch) : undefined;

export async function addWorktree({repo,around}: Context, request: Of<"worktree-add">): Promise<Plan> {
    const list = await around.worktrees(repo), main = list[0];
    const name = request.branch === undefined ? undefined : await branchName(repo,request.branch), ref = "refs/heads/" + name;
    const existing = name ? await commitOf(repo,ref) : undefined;
    const from = existing ?? await commitOf(repo,request.from), user = existing && usedBy(list,ref);
    // The place is chosen here, next to the main working copy. The page only chooses the branch.
    const base = join(dirname(main.path),basename(main.path).replace(/\.git$/,"") + "--" + (name ?? from?.slice(0,8) ?? "copy").replace(/[^\p{L}\p{N}._-]+/gu,"-").replace(/^[.-]+/,""));
    let path = base;
    for (let n = 2; existsSync(path) || list.some(w => w.path === path); n++) path = base + "-" + n;
    return plan({from:from ?? "gone",branch:existing ?? "new",path},{target:name,targetSha:from,path},async () => {
        const written = await write(repo.cwd,["worktree","add","--no-guess-remote",...(name ? existing ? [] : ["--no-track","-b",name] : ["--detach"]),"--",path,existing ? name! : from!]);
        const result = await made(repo,around,path,from!,name);
        if (!result) throw refused("worktree-failed","작업 사본을 만들지 못했습니다.",written);
        const hook = written.code === 0 ? undefined : "작업 사본은 만들었지만 Git이 마지막에 오류를 알렸습니다. post-checkout 훅을 확인하세요.";
        return hook ? {...result,note:[hook,result.note].filter(Boolean).join(" ")} : result;
    },!from ? blocked("missing","시작할 커밋이 더 이상 없습니다.") : user ? blocked("branch-in-use","다른 작업 사본에서 사용 중인 브랜치입니다: " + user.path)
        : !name && !request.detach ? blocked("invalid","브랜치 이름을 입력하세요.") : {});
}
export async function changeWorktree({repo,around}: Context, request: Of<"worktree-remove" | "worktree-lock" | "worktree-connect">): Promise<Plan> {
    const found = (await around.worktrees(repo)).find(w => w.id === request.worktree);
    if (!found) throw new ServerError("missing","등록되지 않은 작업 사본입니다.");
    const {path} = found, ids: Record<string,string> = {worktree:path};
    if (request.kind === "worktree-connect") return plan(ids,{path},async () => {
        const {checkout,note} = around.connect(path);
        if (!checkout) throw new ServerError("not-connected",note ?? "폴더를 연결하지 못했습니다.");
        return {state:"done",checkout};
    },found.missing ? blocked("folder-missing","이 컴퓨터에 폴더가 없습니다.") : {});
    if (request.kind === "worktree-lock") return plan({...ids,locked:found.locked ?? "open"},{path},async () => {
        await must(repo,request.locked ? ["worktree","lock","--reason","CCC","--",path] : ["worktree","unlock","--",path],"worktree-failed","잠금을 바꾸지 못했습니다.");
        return {state:"done"};
    },found.main ? blocked("invalid","원본 작업 폴더는 잠글 수 없습니다.") : {});

    Object.assign(ids,{head:found.head,branch:found.branch ?? "",sessions:sessionIds(found.sessions)});
    const reason = found.main ? blocked("main","저장소 원본입니다. 제거할 수 없습니다.") : found.here ? blocked("here","지금 보고 있는 사본입니다. 다른 사본을 연 뒤 제거하세요.")
        : found.locked !== undefined ? blocked("locked","잠긴 사본입니다. 먼저 잠금을 푸세요.")
        : found.sessions.length ? blocked("sessions",`실행 중인 세션 ${found.sessions.length}개를 먼저 끝내세요.`)
        : found.missing && found.container ? blocked("container","컨테이너에서 만든 사본입니다. 여기서는 사용 여부를 확인할 수 없어 정리하지 않습니다.") : undefined;
    const kept = around.keep(path), needed = reason || kept ? undefined : await around.needed(path);
    const facts = {path,branch:found.branch?.replace("refs/heads/",""),head:found.head};
    const run = async () => {
        // Without --force Git checks once more for changes.
        await must(repo,["worktree","remove","--",path],"worktree-failed","작업 사본을 제거하지 못했습니다.");
        around.disconnect(path);
        return {state:"done" as const,head:found.head};
    };
    if (reason || kept) return plan(ids,facts,run,reason ?? blocked("last-folder",kept!));
    if (needed) return plan(ids,facts,run,blocked("in-use",needed));
    const anchor = /^0*$/.test(found.head) || (await read(repo.cwd,["for-each-ref","--count=1","--format=x","--contains",found.head])).out.length > 0;
    const lost = anchor ? undefined : blocked("lost-commits","어느 브랜치에도 없는 커밋이 있습니다. 먼저 그 커밋에 브랜치를 만드세요: " + found.head);
    if (found.missing) return plan(ids,facts,run,lost ?? {confirm:{field:"missing",
        message:"폴더를 찾을 수 없습니다. 옮겼거나 연결하지 않은 디스크에 있다면, 정리한 뒤에는 그 폴더를 Git으로 쓸 수 없고 스테이징한 내용도 사라집니다."}});
    const target = await openRepository(path), [outside,state,unseen,quiet] = await Promise.all([around.outside(path),snapshot(target),ignored(path),hidden(path)]);
    const extra = [...unseen,...quiet];
    Object.assign(ids,{stamp:digest(state.index,...state.changes.map(c => c.id + c.seen)),ignored:digest(...extra,...await Promise.all(quiet.map(name => fileState(path,name))))});
    const files = state.changes.map(({path,from,code}) => ({path,from,code}));
    return plan(ids,{...facts,files,ignored:extra.slice(0,200)},run,{
        warnings:found.container ? ["컨테이너에서도 쓰는 사본입니다. 해당 컨테이너를 먼저 멈추세요."] : [],
        ...(target.untrusted ? blocked("untrusted","이 사본의 설정에 허용하지 않은 명령이 있습니다. 그 사본을 열어 먼저 확인하세요.") : outside ? blocked("in-use","실행 중인 컨테이너나 ccc 세션이 이 폴더를 사용합니다. 먼저 끝내세요.") : state.operation ? blocked("unfinished","끝나지 않은 " + state.operation.kind + " 작업이 있습니다.")
            : state.changes.length || state.truncated ? blocked("dirty",`커밋하지 않은 변경 ${state.all.length}개가 있습니다. 먼저 커밋하거나 stash에 넣으세요.`)
            : lost ?? {}),
        ...(extra.length ? {confirm:{field:"ignored",message:[...(unseen.length ? [`Git이 무시하는 파일 ${unseen.length}개 항목`] : []),...(quiet.length ? [`Git에 숨긴 수정(skip-worktree) ${quiet.length}개`] : [])].join("과 ") + "도 함께 삭제되고 되돌릴 수 없습니다."}} : {})});
}
