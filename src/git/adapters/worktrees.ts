import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Worktree } from "../domain/model.js";
import { parseWorktrees } from "../domain/porcelain.js";
import { blocked, branchName, headOf, must, plan, sessionIds, type Context, type Of, type Plan } from "./plan.js";
import { commitOf, digest, openRepository, snapshot, type Repository } from "./repository.js";
import { read, text } from "./run.js";

export type Found = Pick<Worktree,"id" | "path" | "name" | "main" | "here" | "head" | "branch" | "locked" | "missing" | "container">;
/** Working copies that containers use too. CCC marks their registration. */
async function shared(repo: Repository) {
    const root = join(repo.commonDir,"worktrees"), paths = new Set<string>();
    for (const name of await readdir(root).catch(() => []))
        if (existsSync(join(root,name,".ccc-container-gitdir"))) paths.add(dirname((await readFile(join(root,name,"gitdir"),"utf8").catch(() => "")).trim()));
    return paths;
}
export async function worktrees(repo: Repository): Promise<Found[]> {
    const [raw,containers] = await Promise.all([text(repo.cwd,["worktree","list","--porcelain","-z"]),shared(repo)]);
    return Promise.all(parseWorktrees(raw).map(async (w,i) => {
        const missing = !existsSync(w.path), path = missing ? w.path : await realpath(w.path);
        return {id:digest(w.path),path,name:basename(path),main:i === 0,here:path === repo.cwd,head:w.head,...(w.branch ? {branch:w.branch} : {}),
            ...(w.locked === undefined ? {} : {locked:w.locked}),missing,container:containers.has(w.path) || (missing && w.path.startsWith("/project/"))};
    }));
}
async function ignored(cwd: string) {
    const raw = await text(cwd,["status","--porcelain=v1","-z","--ignored=traditional","--untracked-files=normal"],{limit:512 * 1024});
    return raw.split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3)).sort();
}

export async function addWorktree({repo,around}: Context, request: Of<"worktree-add">): Promise<Plan> {
    const list = await around.worktrees(repo), main = list[0];
    const name = request.branch === undefined ? undefined : await branchName(repo,request.branch), ref = "refs/heads/" + name;
    const existing = name ? await commitOf(repo,ref) : undefined;
    const from = existing ?? await commitOf(repo,request.from), user = existing && list.find(w => w.branch === ref);
    // The place is chosen here, next to the main working copy. The page only chooses the branch.
    const base = join(dirname(main.path),basename(main.path).replace(/\.git$/,"") + "--" + (name ?? from?.slice(0,8) ?? "copy").replace(/[^\p{L}\p{N}._-]+/gu,"-").replace(/^[.-]+/,""));
    let path = base;
    for (let n = 2; existsSync(path) || list.some(w => w.path === path); n++) path = base + "-" + n;
    return plan({from:from ?? "gone",branch:existing ?? "new",path},{target:name,targetSha:from,path},async () => {
        await must(repo,["worktree","add","--no-track","--no-guess-remote",...(name ? existing ? [] : ["-b",name] : ["--detach"]),"--",path,existing ? name! : from!],
            "worktree-failed","작업 사본을 만들지 못했습니다.");
        const real = await realpath(path), head = await headOf(await openRepository(real)), {checkout,note} = around.connect(real);
        return {state:"done",head,branch:name,checkout,...(note ? {note} : {})};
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
    const kept = around.keep(path);
    const facts = {path,branch:found.branch?.replace("refs/heads/",""),head:found.head};
    const run = async () => {
        // Without --force Git checks once more for changes.
        await must(repo,["worktree","remove","--",path],"worktree-failed","작업 사본을 제거하지 못했습니다.");
        around.disconnect(path);
        return {state:"done" as const,head:found.head};
    };
    if (reason || kept || found.missing) return plan(ids,facts,run,reason ?? (kept ? blocked("last-folder",kept) : {}));
    const target = await openRepository(path), [outside,state,extra,anchor] = await Promise.all([around.outside(path),snapshot(target),ignored(path),
        read(repo.cwd,["for-each-ref","--count=1","--format=x","--contains",found.head]).then(r => r.out.length > 0)]);
    Object.assign(ids,{stamp:digest(state.index,...state.changes.map(c => c.id + c.seen)),ignored:digest(...extra)});
    const files = state.changes.map(({path,from,code}) => ({path,from,code}));
    return plan(ids,{...facts,files,ignored:extra.slice(0,200)},run,{
        warnings:found.container ? ["컨테이너에서도 쓰는 사본입니다. 해당 컨테이너를 먼저 멈추세요."] : [],
        ...(outside ? blocked("in-use","실행 중인 컨테이너나 ccc 세션이 이 폴더를 사용합니다. 먼저 끝내세요.") : state.operation ? blocked("unfinished","끝나지 않은 " + state.operation.kind + " 작업이 있습니다.")
            : state.changes.length || state.truncated ? blocked("dirty",`커밋하지 않은 변경 ${files.length}개가 있습니다. 먼저 커밋하거나 stash에 넣으세요.`)
            : !anchor ? blocked("lost-commits","어느 브랜치에도 없는 커밋이 있습니다. 먼저 그 커밋에 브랜치를 만드세요.") : {}),
        ...(extra.length ? {confirm:{field:"ignored",message:`Git이 무시하는 파일 ${extra.length}개 항목도 함께 삭제되고 되돌릴 수 없습니다.`}} : {})});
}
