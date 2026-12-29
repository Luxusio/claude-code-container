import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { z } from "zod";
import { ProjectError } from "../../project/domain/registry.js";
import { outsideUsers } from "../../repository/adapters/users.js";
import { nativeWorkingCopies } from "../../repository/composition/working-copies.js";
import { RepositoryError } from "../../repository/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { inside, runningSessions } from "../../server/adapters/session-folders.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { commitDiff, rowDiff } from "../adapters/diff.js";
import { conflict } from "../adapters/changes.js";
import { commitDetail, compare, graphPage, lostCommits, references, reflog, search } from "../adapters/history.js";
import { asking, type Plan, type Surroundings } from "../adapters/plan.js";
import { inTurn, outcomeOf, planFor } from "../adapters/plans.js";
import { destination } from "../adapters/remotes.js";
import { pointState, pointStore } from "../adapters/points.js";
import { allow, noRepository, openRepository, operation, publicStatus, repositoryAbove, requireCommit, snapshot, trusted, type Repository, type Snapshot } from "../adapters/repository.js";
import { changing, initialize, read, strayText, writeWithout, type Trusted } from "../adapters/run.js";
import { askedLinks, straysIn } from "../adapters/links.js";
import { digest } from "../adapters/files.js";
import { forgetResult, keptResult } from "../adapters/settings.js";
import { worktrees } from "../adapters/worktrees.js";
import { differences } from "../application/guard.js";
import { createQueue } from "../application/queue.js";
import type { Point, RepositorySummary, Request, Status, Worktree } from "../domain/model.js";
import { schemas } from "./schemas.js";

const notAllowed = "이 저장소의 설정이나 훅에 허용하지 않은 명령이 있습니다. 먼저 내용을 확인하고 허용하세요.";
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
    /** Looks that go on now, by folder. Several questions share one. */
    const looks = new Map<string,{common: string; task: Promise<Snapshot>}>();
    /** Those among them that began before a change made here. What they find is over. */
    const outdated = new WeakSet<Promise<Snapshot>>();
    /** Last state that this server saw, to notice changes by other programs. */
    const stamps = new Map<string,{common: string; stamp: string; status: Status}>();

    /** Questions to a remote that the user can still stop. */
    const stops = new Map<string,AbortController>();
    async function stoppable<T>(id: string | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
        const stop = new AbortController();
        if (id && !stops.has(id)) stops.set(id,stop);
        try { return await work(stop.signal); } finally { if (id && stops.get(id) === stop) stops.delete(id); }
    }

    const locate = async ({project,checkout}: Place) => {
        const found = projects.resolve(project,checkout);
        return {id:found.checkout.id,repo:await openRepository(found.cwd)};
    };
    function startLook(repo: Repository) {
        const task: Promise<Snapshot> = snapshot(repo).finally(() => { if (looks.get(repo.cwd)?.task === task) looks.delete(repo.cwd); });
        looks.set(repo.cwd,{common:repo.common,task});
        return task;
    }
    const look = (repo: Repository) => {
        const task = looks.get(repo.cwd)?.task ?? startLook(repo);
        return task;
    };
    /** For what changes nothing. A folder that goes away meanwhile lets Git fail in many ways, so the registry looks at it again. */
    async function asked<P extends Place, T>(place: P, run: (place: P) => Promise<T>): Promise<T> {
        try { return await run(place); }
        catch (error) {
            projects.resolve(place.project,place.checkout);
            throw error;
        }
    }
    /** Sessions that may still run, by checkout. `unlocated`: an older client did not say where one works. */
    async function active(project: string) {
        let unlocated = false;
        const map = new Map<string,{id: string; title: string; project: string}[]>();
        for (const s of (await sessions.list(project)).sessions) if (s.state === "running" || s.state === "unknown") {
            if (!("checkouts" in s.refs)) { unlocated = true; continue; }
            for (const id of new Set([...s.refs.checkouts,s.refs.cwdRef])) map.set(id,[...map.get(id) ?? [],{id:s.id,title:s.title,project}]);
        }
        return {map,unlocated};
    }
    function around(project: string, checkout: string): Surroundings {
        return {
            async worktrees(repo): Promise<Worktree[]> {
                const all = await worktrees(repo), paths = all.filter(w => !w.elsewhere).map(w => w.path);
                const open = await runningSessions(projects,sessions,paths);
                // A copy can lie inside another one. A folder belongs to the innermost.
                const copyOf = (folder: string) => paths.filter(path => inside(path,folder)).sort((a,b) => b.length - a.length)[0];
                return all.map(found => {
                    const at = found.elsewhere ? undefined : projects.find(found.path);
                    const here = open.filter(s => s.folders.some(folder => copyOf(folder) === found.path));
                    return {...found,...(at ? {project:at.project.id,checkout:at.checkout.id} : {}),
                        sessions:here.map(({id,title,project}) => ({id,title,project}))};
                });
            },
            sessions:() => active(project).then(({map,unlocated}) => map.get(checkout) ?? (unlocated ? undefined : []),() => undefined),
            copies,
            connect(path) {
                try {
                    projects.connect(project,path);
                    events.publish({type:"project.changed",project});
                    return {checkout:projects.find(path)?.checkout.id};
                } catch (error) { if (error instanceof ProjectError) return {note:error.message}; throw error; }
            },
            async needed(path) {
                try { await copies.checkNeeded(path); }
                catch (error) {
                    if (!(error instanceof ServerError)) throw error;
                    if (error.code === "environment-running") return {code:error.code,message:"이 폴더의 컨테이너가 계속 실행 중입니다. 실행 환경에서 먼저 중지하세요."};
                    if (error.code === "environment-unknown") return {code:error.code,message:"이 폴더의 컨테이너가 아직 실행 중인지 확인하지 못했습니다. Docker가 응답하는지 확인한 뒤 다시 시도하세요."};
                    return {code:"in-use",message:error.message};
                }
            },
            async disconnecting(repo,path) {
                // Every worktree is a place where a connected folder may have been moved to.
                const all = projects.located((await worktrees(repo)).filter(w => !w.elsewhere).map(w => w.path)).flatMap(p => p.checkouts.map(c => ({...c,project:p.id,name:p.name})));
                const here = all.filter(c => c.path === path);
                const own = here.find(c => c.state !== "replaced"), lost = here.filter(c => c.state === "replaced");
                return () => {
                    const end = own && projects.release(own.project,own.id,own.identity);
                    if (own && end === "done") events.publish({type:"project.changed",project:own.project});
                    if (own && end === "last") return `프로젝트 ${own.name}에 다른 폴더가 없어 이 폴더의 연결을 남겨 두었습니다. `
                        + "다른 폴더를 연결한 뒤 이 연결을 해제하세요.";
                    // It was made for another folder. That one may be deleted, or be where CCC cannot see it, with sessions in it.
                    if (lost.length) return `프로젝트 ${lost.map(c => c.name).join(", ")}에는 전에 이 경로에 있던 다른 폴더의 연결이 남아 있습니다. `
                        + "그 폴더가 지금 어디에 있는지는 알 수 없습니다. 더 쓰지 않으면 프로젝트에서 연결을 해제하세요.";
                };
            },
        };
    }
    async function changed(project: string, checkout: string, repo: Repository, data: Record<string,string | boolean>) {
        // A look that began before the change may show the time before it.
        for (const {common,task} of looks.values()) if (common === repo.common) outdated.add(task);
        for (const map of [stamps,looks]) for (const [id,{common}] of map) if (common === repo.common) map.delete(id);
        events.publish({type:"git.changed",project,data:{checkout,repository:repo.common,...data}});
    }

    /** `heard`: somebody else's look found a change and told of it. What it found is the answer: if everybody who hears of it looked anew
     *  while a program changes one file after the other, each of these looks would find and tell something new again. */
    async function gitStatus({project,checkout,known,heard}: In<"gitStatus">) {
        const told = heard ? stamps.get(projects.resolve(project,checkout).checkout.id)?.status : undefined, status = told ?? await lookAnew({project,checkout});
        return known === status.stamp ? {unchanged:true} : status;
    }
    async function lookAnew(place: Place): Promise<Status> {
        const {id,repo} = await locate(place), task = look(repo), now = await task, last = stamps.get(id);
        const kept = keptResult(repo.gitDir), status = {...publicStatus(now),...(kept ? {stamp:digest(now.stamp,kept.id),kept} : {})};
        // Only for who asked. Nobody else is told of it, because newer looks may have ended before.
        if (outdated.has(task)) return status;
        stamps.set(id,{common:repo.common,stamp:now.stamp,status});
        if (last && last.stamp !== now.stamp) events.publish({type:"git.changed",project:place.project,data:{checkout:id,repository:repo.common,outside:true}});
        return status;
    }
    async function gitRepositories({project}: In<"gitRepositories">): Promise<{repositories: RepositorySummary[]}> {
        const found = projects.list(true).find(p => p.id === project), used = await active(project).then(({map}) => map,() => new Map<string,unknown[]>());
        return {repositories:await Promise.all((found?.checkouts ?? []).map(async c => {
            const base = {checkout:c.id,name:basename(c.path),path:c.path,sessions:(used.get(c.id) ?? []).length};
            try {
                const {repo,now} = await asked({project,checkout:c.id},async place => {
                    const {repo} = await locate(place);
                    return {repo,now:await look(repo)};
                });
                const standIn = copies.standIn(c.path);
                return {...base,...(standIn ? {standIn} : {}),common:repo.common,branch:now.branch,detached:now.detached,head:now.head,changes:new Set(now.changes.map(r => r.path)).size,truncated:now.truncated || now.unlisted > 0,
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
    async function planned(place: Place, repo: Repository, id: string, request: Request, signal?: AbortSignal, direct?: boolean): Promise<Plan> {
        // A plan may run filters and merge drivers, so the question whether they are allowed comes first.
        const stop = (code: string, message: string): Plan => ({preview:{ids:{},facts:{},warnings:[],blocked:{code,message}}});
        // No hook runs in a push that nobody looks at.
        const settled = (found: Repository): found is Trusted<Repository> =>
            trusted(found) || (!found.refused.length && request.kind === "push" && !!request.unattended);
        if (!settled(repo)) return stop("untrusted",notAllowed);
        const strays = straysIn(repo), links = strays.length ? askedLinks(strays) : undefined;
        if (links) return asking(repo.commonDir,links.settings,links.lines,"이 저장소의 .git 안에 저장소 밖으로 이어지는 링크가 있어 Git이 그곳의 파일도 바꿉니다. 내용을 확인하고 허용하면 다음부터 묻지 않습니다.");
        if (strays.length) return stop("not-permitted",strayText(strays.find(({to}) => to === undefined)!));
        const now = await prepare(place,repo,id);
        if (now.now.running) return stop("running","Git이 이 폴더에서 아직 작업 중입니다. 끝난 뒤 다시 확인하세요.");
        const plan = await inKorean(() => planFor({...now,signal,direct},request)), {run} = plan;
        return run ? {preview:plan.preview,run:() => changing(() => inKorean(run),(done,total) => events.publish({type:"git.progress",project:place.project,data:{checkout:id,kind:request.kind,done,total}}))} : plan;
    }
    async function gitPreview(input: In<"gitPreview">) {
        const {id,repo} = await locate(input);
        return stoppable(input.requestId,async signal => (await planned(input,repo,id,input.request,signal,input.direct)).preview);
    }
    async function gitRun(input: In<"gitRun">) {
        const {project,requestId,request,seen} = input, {id,repo} = await asked(input,locate);
        // Only a hash is stored: messages and file contents do not belong into the record of requests.
        const meaning = "git " + request.kind + " " + createHash("sha256").update(JSON.stringify([project,id,request,seen])).digest("hex");
        return stoppable(["fetch","push"].includes(request.kind) ? requestId : undefined,signal => operations.run(requestId,meaning,() => inTurn(serial,repo,request,async () => {
            // Until the plan runs nothing is changed.
            const plan = await asked(input,async () => planned(input,await openRepository(repo.cwd),id,request,signal)), {preview} = plan;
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
        }),() => outcomeOf(repo,around(project,id),request,seen)));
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
        return {head:now.head,...(now.branch ? {branch:now.branch} : {}),dirty:now.changes.length + now.unlisted > 0,...(kind && kind !== "am" ? {operation:kind} : {})};
    },async unfinished(project,checkout) {
        const {repo} = await locate({project,checkout}), now = await operation(repo,""), kind = now?.kind;
        return kind && kind !== "am" ? {operation:kind,conflicted:(await read(repo,["ls-files","--unmerged","-z"],{limit:4096})).out.length > 0,...(now.current ? {current:now.current.sha} : {})} : undefined;
    }};
    /** Only adds commits to a branch of its own. Whatever would need an answer of the user is refused. A repetition finds its commits there and sends nothing. */
    context.services.git.publish = async (project,checkout) => {
        const place = {project,checkout}, {id,repo} = await locate(place);
        // Even the question which branch is the default one goes to an address that these settings name.
        if (repo.refused.length) throw new ServerError("untrusted",notAllowed);
        const now = await look(repo);
        if (!now.branch || !now.head) throw new ServerError("no-branch","커밋이 있는 브랜치로 먼저 전환하세요.");
        const {remote,base} = await destination(repo,now.branch), request = {kind:"push" as const,remote,target:now.branch,upstream:true,unattended:true};
        if (now.branch === base) throw new ServerError("not-permitted","기본 브랜치 " + base + "에는 바로 올리지 않습니다. 따로 만든 브랜치에서 작업하세요.");
        const {ids,facts,blocked,confirm} = await gitPreview({...place,request}), sent = {checkout:id,branch:now.branch,base,head:now.head,dirty:now.changes.length + now.unlisted > 0};
        const isThere = blocked?.code === "up-to-date";
        if (blocked && !isThere) throw new ServerError(blocked.code,blocked.message);
        // The remote took a while to answer. By now the folder can be on another branch.
        if (facts.branch !== now.branch || facts.head !== now.head) throw new ServerError("changed","원격에 묻는 동안 이 폴더의 브랜치나 커밋이 바뀌었습니다. 보낸 내용은 없습니다. 다시 시도하세요.");
        if (isThere) return sent;
        if (confirm) throw new ServerError("diverged","원격의 " + now.branch + " 브랜치에 이 폴더에 없는 커밋이 있습니다. 확인하고 직접 올리세요.");
        if (!facts.targetSha && !facts.commitCount) throw new ServerError("nothing","올릴 커밋이 없습니다." + (sent.dirty ? " 커밋하지 않은 변경만 있습니다." : ""));
        await gitRun({...place,requestId:randomUUID(),request,seen:ids});
        return sent;
    };
    const at = async (place: Place) => (await locate(place)).repo;
    const question = <P extends Place, T>(schema: z.ZodType<P>, run: (input: P) => Promise<T>) => reading(schema,input => asked(input,run));
    return {
        actions:{
            gitStatus:question(schemas.gitStatus,gitStatus),
            gitDiff:question(schemas.gitDiff,gitDiff),
            gitRepositories:reading(schemas.gitRepositories,gitRepositories),
            gitGraph:question(schemas.gitGraph,async input => graphPage(await at(input),input)),
            gitSearch:question(schemas.gitSearch,async input => ({commits:await search(await at(input),input.words)})),
            gitCommitDetail:question(schemas.gitCommitDetail,async input => commitDetail(await at(input),input.commit,input.parent)),
            gitCompare:question(schemas.gitCompare,async input => { const repo = await at(input); return compare(repo,await requireCommit(repo,input.from),await requireCommit(repo,input.to)); }),
            gitCommitDiff:question(schemas.gitCommitDiff,async input => {
                const repo = await at(input), to = await requireCommit(repo,input.to), from = input.from && await requireCommit(repo,input.from);
                return commitDiff(repo,from,to,input.path,input.earlier,input.whitespace);
            }),
            gitReferences:question(schemas.gitReferences,async input => {
                const {id,repo} = await locate(input), [refs,list] = await Promise.all([references(repo),around(input.project,id).worktrees(repo)]);
                return {...refs,worktrees:list};
            }),
            gitReflog:question(schemas.gitReflog,async input => ({entries:await reflog(await at(input),input.ref)})),
            gitLost:question(schemas.gitLost,async input => lostCommits(await at(input))),
            /** Begins to keep what changes in a folder. It records nothing yet. */
            gitInit:action(schemas.gitInit,async ({project,checkout,inside}) => {
                const {cwd} = projects.resolve(project,checkout);
                if (existsSync(join(cwd,".git"))) return;
                const above = inside ? undefined : await repositoryAbove(cwd);
                if (above) throw noRepository(above);
                const {code,output} = await initialize(cwd);
                if (code !== 0) throw new ServerError("git-refused","변경 기록을 시작하지 못했습니다.",{output});
                events.publish({type:"project.changed",project});
                events.publish({type:"git.changed",project});
            }),
            /** For every repository of the user, like Git asks for it. What one of them says about itself still comes first. */
            gitAuthor:action(schemas.gitAuthor,async ({project,checkout,name,email}) => {
                const repo = await at({project,checkout});
                for (const [key,value] of [["user.name",name],["user.email",email]]) {
                    const {code,output} = await writeWithout(repo,["config","--global",key,value]);
                    if (code !== 0) throw new ServerError("git-refused","Git 설정에 저장하지 못했습니다.",{output});
                }
                events.publish({type:"git.changed",project});
            }),
            gitTrust:action(schemas.gitTrust,async input => {
                const {id,repo} = await locate(input);
                if (input.request) {
                    const {preview,allow:agree} = await planned(input,repo,id,input.request);
                    if (!agree || preview.untrusted?.id !== input.id) throw new ServerError("changed","확인한 뒤 내용이 바뀌었습니다. 다시 확인하세요.");
                    agree();
                } else allow(repo,input.id);
                events.publish({type:"git.changed",project:input.project});
            }),
            gitKeptForget:action(schemas.gitKeptForget,async ({id,project,checkout}) => {
                const {repo} = await locate({project,checkout});
                forgetResult(repo.gitDir,id);
                events.publish({type:"git.changed",project});
            }),
            gitCancel:action(schemas.gitCancel,({requestId}) => { const stop = stops.get(requestId); stop?.abort(); return {stopped:stop !== undefined}; }),
            gitConflict:question(schemas.gitConflict,async input => { const {id,repo} = await locate(input); return conflict(await prepare(input,repo,id),input.id); }),
            gitPreview:question(schemas.gitPreview,gitPreview),
            gitRun:action(schemas.gitRun,gitRun),
            gitPointAdd:action(schemas.gitPointAdd,gitPointAdd),
            gitPointList:reading(schemas.gitPointList,({project,session}) => ({points:pointStore.read().filter(p => p.project === project && (!session || p.session === session)).reverse()})),
            gitPointRemove:action(schemas.gitPointRemove,({project,id}) => pointStore.update(points => {
                const found = points.findIndex(p => p.id === id && p.project === project);
                if (found >= 0) points.splice(found,1);
            })),
        },
    };
};
export const createGitFeature = gitFeature();
