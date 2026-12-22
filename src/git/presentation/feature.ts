import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { z } from "zod";
import { ProjectError } from "../../project/domain/registry.js";
import { outsideUsers } from "../../repository/adapters/users.js";
import { nativeWorkingCopies } from "../../repository/composition/working-copies.js";
import { RepositoryError } from "../../repository/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { inside, sessionsAround } from "../../server/adapters/session-folders.js";
import { action, type FeatureFactory } from "../../server/presentation/feature.js";
import { commitDiff, rowDiff } from "../adapters/diff.js";
import { conflict } from "../adapters/changes.js";
import { commitDetail, compare, graphPage, lostCommits, references, reflog, search } from "../adapters/history.js";
import type { Plan, Surroundings } from "../adapters/plan.js";
import { inTurn, outcomeOf, planFor } from "../adapters/plans.js";
import { pointState, pointStore } from "../adapters/points.js";
import { allow, openRepository, operation, publicStatus, requireCommit, snapshot, trusted, type Repository, type Snapshot } from "../adapters/repository.js";
import { changing, read } from "../adapters/run.js";
import { worktrees } from "../adapters/worktrees.js";
import { differences } from "../application/guard.js";
import { createQueue } from "../application/queue.js";
import type { Point, RepositorySummary, Request, Worktree } from "../domain/model.js";
import { schemas } from "./schemas.js";

/** The shared part for working copies speaks to several pages, so it only gives a code and the words of Git. */
async function inKorean<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
        if (!(error instanceof RepositoryError)) throw error;
        throw new ServerError(error.code,"작업 사본을 확인하거나 바꾸지 못했습니다. (" + error.message + ")",error.details);
    }
}
type In<K extends keyof typeof schemas> = z.infer<typeof schemas[K]>;
interface Place { project: string; checkout?: string }
const pointLimit = 1000;

export const gitFeature = (outside = outsideUsers): FeatureFactory => context => {
    const {projects,sessions,events,operations} = context;
    const serial = createQueue(), copies = nativeWorkingCopies(context,outside);
    const reading = new Map<string,Promise<Snapshot>>();
    /** Last state that this server saw, to notice changes by other programs. */
    const stamps = new Map<string,{common: string; stamp: string}>();

    /** Fetches that the user can still stop. */
    const stops = new Map<string,AbortController>();

    const locate = async ({project,checkout}: Place) => {
        const found = projects.resolve(project,checkout);
        return {id:found.checkout.id,repo:await openRepository(found.cwd)};
    };
    const look = (repo: Repository) => {
        const task = reading.get(repo.cwd) ?? snapshot(repo).finally(() => reading.delete(repo.cwd));
        reading.set(repo.cwd,task);
        return task;
    };
    /** Sessions that may still run, by checkout. */
    async function active(project: string) {
        const map = new Map<string,{id: string; title: string; project: string}[]>();
        const first = projects.list(true).find(p => p.id === project)?.checkouts[0]?.id;
        for (const s of (await sessions.list(project)).sessions) if (s.state === "running" || s.state === "unknown") {
            // A session from the user's own terminal does not say where it works. It was opened in the project folder.
            const used = "checkouts" in s.refs ? [...s.refs.checkouts,s.refs.cwdRef] : [first ?? ""];
            for (const id of new Set(used)) map.set(id,[...map.get(id) ?? [],{id:s.id,title:s.title,project}]);
        }
        return map;
    }
    /** The connections that lead to this folder or have its path. Every worktree is a place where a folder may have been moved to. */
    async function connectionsOf(repo: Repository, path: string) {
        const all = projects.located((await worktrees(repo)).map(w => w.path)).flatMap(p => p.checkouts.map(c => ({...c,project:p.id,name:p.name})));
        return all.filter(c => c.path === path || c.recorded === path);
    }
    function around(project: string, checkout: string): Surroundings {
        return {
            async worktrees(repo): Promise<Worktree[]> {
                const all = await worktrees(repo), paths = all.map(w => w.path);
                const open = await sessionsAround(projects,sessions,paths,{known:paths});
                // A copy can lie inside another one. A folder belongs to the innermost.
                const copyOf = (folder: string) => paths.filter(path => inside(path,folder)).sort((a,b) => b.length - a.length)[0];
                return all.map(found => {
                    const at = projects.find(found.path);
                    const here = open.filter(s => s.folders.some(folder => copyOf(folder) === found.path));
                    return {...found,...(at ? {project:at.project.id,checkout:at.checkout.id} : {}),
                        sessions:here.map(({id,title,project}) => ({id,title,project}))};
                });
            },
            sessions:() => active(project).then(map => map.get(checkout) ?? [],() => undefined),
            outside,
            copies,
            connect(path) {
                try {
                    projects.connect(project,path);
                    events.publish({type:"project.changed",project});
                    return {checkout:projects.find(path)?.checkout.id};
                } catch (error) { if (error instanceof ProjectError) return {note:error.message}; throw error; }
            },
            async needed(repo,path) {
                // Containers go by the path, whatever folder is there now.
                try { for (const c of await connectionsOf(repo,path)) await context.beforeDisconnect?.(c.project,c.id); }
                catch (error) {
                    if (!(error instanceof ServerError)) throw error;
                    return error.code === "environment-running" ? "이 폴더의 컨테이너가 계속 실행 중입니다. 설정의 실행 환경에서 먼저 중지하세요." : error.message;
                }
            },
            async disconnecting(repo,path) {
                const here = (await connectionsOf(repo,path)).filter(c => c.path === path);
                const own = here.find(c => c.state !== "replaced"), lost = here.filter(c => c.state === "replaced");
                return () => {
                    if (own) {
                        projects.disconnect(own.project,own.id);
                        events.publish({type:"project.changed",project:own.project});
                    }
                    // It was made for another folder. That one may be deleted, or be where CCC cannot see it, with sessions in it.
                    if (lost.length) return `프로젝트 ${lost.map(c => c.name).join(", ")}에는 전에 이 경로에 있던 다른 폴더의 연결이 남아 있습니다. `
                        + "그 폴더가 지금 어디에 있는지는 알 수 없습니다. 더 쓰지 않으면 프로젝트에서 연결을 해제하세요.";
                };
            },
        };
    }
    async function changed(project: string, checkout: string, repo: Repository, data: Record<string,string | boolean>) {
        for (const [id,{common}] of stamps) if (common === repo.common) stamps.delete(id);
        events.publish({type:"git.changed",project,data:{checkout,repository:repo.common,...data}});
    }

    async function gitStatus({project,checkout,known}: In<"gitStatus">) {
        const {id,repo} = await locate({project,checkout}), now = await look(repo);
        const last = stamps.get(id);
        stamps.set(id,{common:repo.common,stamp:now.stamp});
        if (last && last.stamp !== now.stamp) events.publish({type:"git.changed",project,data:{checkout:id,repository:repo.common,outside:true}});
        return known === now.stamp ? {unchanged:true} : publicStatus(now);
    }
    async function gitRepositories({project}: In<"gitRepositories">): Promise<{repositories: RepositorySummary[]}> {
        const found = projects.list(true).find(p => p.id === project), used = await active(project).catch(() => new Map());
        return {repositories:await Promise.all((found?.checkouts ?? []).map(async c => {
            const base = {checkout:c.id,name:basename(c.path),path:c.path,sessions:(used.get(c.id) ?? []).length};
            try {
                const {repo} = await locate({project,checkout:c.id}), now = await look(repo);
                return {...base,common:repo.common,branch:now.branch,detached:now.detached,head:now.head,changes:new Set(now.changes.map(r => r.path)).size,truncated:now.truncated,
                    ahead:now.ahead,behind:now.behind,...(now.operation ? {operation:now.operation.kind} : {})};
            } catch (error) { return {...base,problem:(error as {code?: string}).code ?? "not-readable"}; }
        }))};
    }
    async function gitDiff({project,checkout,id,whitespace}: In<"gitDiff">) {
        const {repo} = await locate({project,checkout});
        for (let tries = 0;; tries++) {
            const row = (await snapshot(repo)).changes.find(r => r.id === id);
            if (!row) throw new ServerError("changed","이 변경은 더 이상 없습니다. 목록을 다시 확인하세요.");
            const diff = await rowDiff(repo,row,whitespace);
            // The lines and `seen` must describe the same moment.
            if ((await snapshot(repo)).changes.find(r => r.id === id)?.seen === row.seen) return diff;
            if (tries) throw new ServerError("changing","파일이 계속 바뀌고 있습니다. 잠시 뒤 다시 시도하세요.");
        }
    }
    async function prepare<R extends Repository>(place: Place, repo: R, id: string) {
        return {repo,now:await snapshot(repo),around:around(place.project,id)};
    }
    async function planned(place: Place, repo: Repository, id: string, request: Request, signal?: AbortSignal): Promise<Plan> {
        // A plan may run filters and merge drivers, so the question whether they are allowed comes first.
        const stop = (code: string, message: string): Plan => ({preview:{ids:{},facts:{},warnings:[],blocked:{code,message}}});
        if (!trusted(repo)) return stop("untrusted","이 저장소의 설정에 허용하지 않은 명령이 있습니다. 먼저 내용을 확인하고 허용하세요.");
        const now = await prepare(place,repo,id);
        if (now.now.running) return stop("running","Git이 이 폴더에서 아직 작업 중입니다. 끝난 뒤 다시 확인하세요.");
        const plan = await inKorean(() => planFor({...now,signal},request)), {run} = plan;
        return run ? {preview:plan.preview,run:() => changing(() => inKorean(run))} : plan;
    }
    async function gitPreview(input: In<"gitPreview">) {
        const {id,repo} = await locate(input);
        return (await planned(input,repo,id,input.request)).preview;
    }
    async function gitRun(input: In<"gitRun">) {
        const {project,requestId,request,seen} = input, {id,repo} = await locate(input);
        // Only a hash is stored: messages and file contents do not belong into the record of requests.
        const meaning = "git " + request.kind + " " + createHash("sha256").update(JSON.stringify([project,id,request,seen])).digest("hex");
        const stop = new AbortController();
        if (request.kind === "fetch" && !stops.has(requestId)) stops.set(requestId,stop);
        return operations.run(requestId,meaning,() => inTurn(serial,repo,request,async () => {
            const plan = await planned(input,await openRepository(repo.cwd),id,request,stop.signal), {preview} = plan;
            const refuse = ({code,message}: {code: string; message: string}) => new ServerError(code,message);
            // Without an answer to these two the repository was not looked at, so there is nothing to compare.
            if (preview.blocked && ["untrusted","running"].includes(preview.blocked.code)) throw refuse(preview.blocked);
            const differs = differences(preview.ids,seen);
            if (differs.length) throw new ServerError("changed","확인한 뒤 저장소가 바뀌었습니다. 현재 상태를 확인하고 다시 실행하세요.",{differs,now:preview});
            if (!plan.run) throw refuse(plan.preview.blocked);
            if (preview.confirm && !(request as unknown as Record<string,unknown>)[preview.confirm.field])
                throw new ServerError("confirm",preview.confirm.message,{field:preview.confirm.field});
            // A refused change may still have moved something, so everybody looks again in both cases.
            try { return await plan.run(); } finally { await changed(project,id,repo,{action:request.kind}); }
        }),() => outcomeOf(repo,around(project,id),request,seen)).finally(() => { if (stops.get(requestId) === stop) stops.delete(requestId); });
    }

    async function gitPointAdd({project,session,requestId,note}: In<"gitPointAdd">): Promise<Point> {
        const found = (await sessions.list(project)).sessions.find(s => s.id === session);
        if (!found) throw new ServerError("not-found","이 프로젝트의 세션을 선택하세요.");
        const all = projects.list(true).find(p => p.id === project)!.checkouts;
        const used = "checkouts" in found.refs ? all.filter(c => (found.refs as {checkouts: string[]}).checkouts.includes(c.id)) : all.slice(0,1);
        const earlier = pointStore.read().find(p => p.id === requestId);
        if (earlier) return earlier;
        const states = await Promise.all(used.slice(0,20).map(c => pointState(c.id,basename(c.path),c.path)));
        const point: Point = {id:requestId,project,session,at:Date.now(),note,states};
        return pointStore.update(points => {
            const known = points.find(p => p.id === requestId);
            if (known) return known;
            if (points.length >= pointLimit) throw new ServerError("limit","기록이 너무 많습니다. 필요 없는 기록을 지우세요.");
            points.push(point);
            return point;
        });
    }

    context.services.git = {async summary(project,checkout) {
        const {repo} = await locate({project,checkout}), now = await look(repo), kind = now.operation?.kind;
        return {head:now.head,...(now.branch ? {branch:now.branch} : {}),dirty:now.changes.length > 0 || now.truncated,...(kind && kind !== "am" ? {operation:kind} : {})};
    },async unfinished(project,checkout) {
        const {repo} = await locate({project,checkout}), now = await operation(repo,""), kind = now?.kind;
        return kind && kind !== "am" ? {operation:kind,conflicted:(await read(repo,["ls-files","--unmerged","-z"],{limit:4096})).out.length > 0,...(now.current ? {current:now.current.sha} : {})} : undefined;
    }};
    const at = async (place: Place) => (await locate(place)).repo;
    return {
        actions:{
            gitStatus:action(schemas.gitStatus,gitStatus),
            gitDiff:action(schemas.gitDiff,gitDiff),
            gitRepositories:action(schemas.gitRepositories,gitRepositories),
            gitGraph:action(schemas.gitGraph,async input => graphPage(await at(input),input)),
            gitSearch:action(schemas.gitSearch,async input => ({commits:await search(await at(input),input.words)})),
            gitCommitDetail:action(schemas.gitCommitDetail,async input => commitDetail(await at(input),input.commit,input.parent)),
            gitCompare:action(schemas.gitCompare,async input => { const repo = await at(input); return compare(repo,await requireCommit(repo,input.from),await requireCommit(repo,input.to)); }),
            gitCommitDiff:action(schemas.gitCommitDiff,async input => {
                const repo = await at(input), to = await requireCommit(repo,input.to), from = input.from && await requireCommit(repo,input.from);
                return commitDiff(repo,from,to,input.path,input.earlier,input.whitespace);
            }),
            gitReferences:action(schemas.gitReferences,async input => {
                const {id,repo} = await locate(input), [refs,list] = await Promise.all([references(repo),around(input.project,id).worktrees(repo)]);
                return {...refs,worktrees:list};
            }),
            gitReflog:action(schemas.gitReflog,async input => ({entries:await reflog(await at(input),input.ref)})),
            gitLost:action(schemas.gitLost,async input => lostCommits(await at(input))),
            gitTrust:action(schemas.gitTrust,async input => { allow(await at(input),input.id); events.publish({type:"git.changed",project:input.project}); }),
            gitCancel:action(schemas.gitCancel,({requestId}) => { const stop = stops.get(requestId); stop?.abort(); return {stopped:stop !== undefined}; }),
            gitConflict:action(schemas.gitConflict,async input => { const {id,repo} = await locate(input); return conflict(await prepare(input,repo,id),input.id); }),
            gitPreview:action(schemas.gitPreview,gitPreview),
            gitRun:action(schemas.gitRun,gitRun),
            gitPointAdd:action(schemas.gitPointAdd,gitPointAdd),
            gitPointList:action(schemas.gitPointList,({project,session}) => ({points:pointStore.read().filter(p => p.project === project && (!session || p.session === session)).reverse()})),
            gitPointRemove:action(schemas.gitPointRemove,({project,id}) => pointStore.update(points => {
                const found = points.findIndex(p => p.id === id && p.project === project);
                if (found >= 0) points.splice(found,1);
            })),
        },
    };
};
export const createGitFeature = gitFeature();
