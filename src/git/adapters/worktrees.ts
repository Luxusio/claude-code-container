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
            "worktree-failed","Git did not create the working copy.");
        const real = await realpath(path), head = await headOf(await openRepository(real)), {checkout,note} = around.connect(real);
        return {state:"done",head,branch:name,checkout,...(note ? {note} : {})};
    },!from ? blocked("missing","The starting point no longer exists.") : user ? blocked("branch-in-use","This branch is open in " + user.path + ".")
        : !name && !request.detach ? blocked("invalid","Enter a branch name.") : {});
}
export async function changeWorktree({repo,around}: Context, request: Of<"worktree-remove" | "worktree-lock" | "worktree-connect">): Promise<Plan> {
    const found = (await around.worktrees(repo)).find(w => w.id === request.worktree);
    if (!found) throw new ServerError("missing","This working copy is no longer registered.");
    const {path} = found, ids: Record<string,string> = {worktree:path};
    if (request.kind === "worktree-connect") return plan(ids,{path},async () => {
        const {checkout,note} = around.connect(path);
        if (!checkout) throw new ServerError("not-connected",note ?? "This folder could not be connected.");
        return {state:"done",checkout};
    },found.missing ? blocked("folder-missing","This folder does not exist on this computer.") : {});
    if (request.kind === "worktree-lock") return plan({...ids,locked:found.locked ?? "open"},{path},async () => {
        await must(repo,request.locked ? ["worktree","lock","--reason","CCC","--",path] : ["worktree","unlock","--",path],"worktree-failed","Git did not change the lock.");
        return {state:"done"};
    },found.main ? blocked("invalid","The main working copy cannot be locked.") : {});

    Object.assign(ids,{head:found.head,branch:found.branch ?? "",sessions:sessionIds(found.sessions)});
    const reason = found.main ? blocked("main","This is the main working copy. It holds the repository itself.") : found.here ? blocked("here","Open another working copy first, then remove this one.")
        : found.locked !== undefined ? blocked("locked","This working copy is locked. Unlock it first.")
        : found.sessions.length ? blocked("sessions",`End the ${found.sessions.length} running sessions in this folder first.`)
        : found.missing && found.container ? blocked("container","This working copy was registered inside a container. CCC cannot see from here whether it is still used.") : undefined;
    const kept = around.keep(path);
    const facts = {path,branch:found.branch?.replace("refs/heads/",""),head:found.head};
    const run = async () => {
        // Without --force Git checks once more for changes.
        await must(repo,["worktree","remove","--",path],"worktree-failed","Git did not remove the working copy.");
        around.disconnect(path);
        return {state:"done" as const,head:found.head};
    };
    if (reason || kept || found.missing) return plan(ids,facts,run,reason ?? (kept ? blocked("last-folder",kept) : {}));
    const target = await openRepository(path), [state,extra,anchor] = await Promise.all([snapshot(target),ignored(path),
        read(repo.cwd,["for-each-ref","--count=1","--format=x","--contains",found.head]).then(r => r.out.length > 0)]);
    Object.assign(ids,{stamp:digest(state.index,...state.changes.map(c => c.id + c.seen)),ignored:digest(...extra)});
    const files = state.changes.map(({path,from,code}) => ({path,from,code}));
    return plan(ids,{...facts,files,ignored:extra.slice(0,200)},run,{
        warnings:found.container ? ["컨테이너에서도 쓰는 사본입니다. 해당 컨테이너를 먼저 멈추세요."] : [],
        ...(state.operation ? blocked("unfinished","An unfinished " + state.operation.kind + " is in this working copy.")
            : state.changes.length || state.truncated ? blocked("dirty",`This working copy has ${files.length} uncommitted changes. Commit or stash them first.`)
            : !anchor ? blocked("lost-commits","No branch leads to the commits of this working copy. Create a branch there first.") : {}),
        ...(extra.length ? {confirm:{field:"ignored",message:`Git이 무시하는 파일 ${extra.length}개 항목도 함께 삭제되고 되돌릴 수 없습니다.`}} : {})});
}
