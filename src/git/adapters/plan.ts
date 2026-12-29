import { rm } from "node:fs/promises";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { WorkingCopies } from "../../repository/application/working-copies.js";
import type { FileChange, Operation, Outcome, Preview, Request, Worktree } from "../domain/model.js";
import { names } from "./files.js";
import { commandsOf, type Later } from "./hooks.js";
import type { Args } from "./process.js";
import { operation, shownHooks, snapshot, type Item, type Repository, type Snapshot } from "./repository.js";
import { commandsId, notAllowed, temporaryPlace, trust, type Setting } from "./settings.js";
import { maybe, read, text, write, type Trusted, type WriteOptions, type Written } from "./run.js";

/** What a request would do right now. `run` is only called after the user's view was compared with `preview.ids`.
 *  What is refused has nothing to run. */
export type Plan = {preview: Preview & {blocked: NonNullable<Preview["blocked"]>}; run?: undefined; /** The user has read `untrusted`. */ allow?(): void}
    | {preview: Preview & {blocked?: undefined}; run(): Promise<Outcome>; allow?: undefined};
export interface Surroundings {
    /** Working copies with the sessions that use them. */
    worktrees(repo: Repository): Promise<Worktree[]>;
    /** Sessions that still run in the checkout of this request, or undefined if that cannot be told. */
    sessions(): Promise<{id: string; title: string}[] | undefined>;
    /** Place, inspection and removal, the same as for the repositories. */
    copies: WorkingCopies;
    connect(path: string): {checkout?: string; note?: string};
    /** Reason why something else of CCC still needs this folder, for example its running container. */
    needed(path: string): Promise<{code: string; message: string} | undefined>;
    /** Call it while the folder is still there. The answer takes the folder from its project, or says what the project keeps. */
    disconnecting(repo: Repository, path: string): Promise<() => string | undefined>;
}
export type Of<K extends Request["kind"]> = Extract<Request,{kind: K}>;
export interface Context { repo: Trusted<Repository>; now: Snapshot; around: Surroundings; signal?: AbortSignal;
    /** Only a look before the change itself follows at once, which then asks everything. What takes long and can only refuse is left to that. */
    direct?: boolean }

export const plan = (ids: Preview["ids"], facts: Preview["facts"], run: () => Promise<Outcome>, {blocked,...more}: Partial<Preview> = {}): Plan =>
    blocked ? {preview:{ids,facts,warnings:[],...more,blocked}} : {preview:{ids,facts,warnings:[],...more},run};
/** A plan that can only say why not. */
export const refusal = (ids: Preview["ids"], facts: Preview["facts"], {blocked}: {blocked: NonNullable<Preview["blocked"]>}): Plan =>
    ({preview:{ids,facts,warnings:[],blocked}});
/** What is only in the way until the user has allowed these commands or links of the repository `common`. */
export const asking = (common: string, settings: Setting[], commands: string[], message: string, facts: Preview["facts"] = {}): Plan =>
    ({preview:{ids:{},facts,warnings:[],blocked:{code:"untrusted",message},untrusted:{id:commandsId(settings),commands}},allow:() => trust(common,settings)});
/**
 * A plan for a change that writes hooks or files next to them, and then has Git start some of them. The user reads their content before it begins,
 * and `run` gets the repository that knows them. `ahead`: what is there after each part of the change (hooks-ahead.ts).
 */
export function withHooks(repo: Trusted<Repository>, ahead: (Later | undefined)[], found: Plan, run: (repo: Trusted<Repository>) => Promise<Outcome>): Plan {
    const later = ahead.filter(next => next !== undefined);
    if (found.preview.blocked || !later.length) return found;
    const all = new Map(later.flatMap(({hooks}) => commandsOf(hooks)).map(command => [command[0] + "\0" + command[2],command])), asks = notAllowed(repo.commonDir,[...all.values()]);
    if (asks.length) return asking(repo.commonDir,asks,shownHooks(asks),"가져올 커밋이 이 저장소의 훅을 바꿉니다. 훅은 이 컴퓨터에서 실행되니 바뀔 내용을 먼저 확인하고 허용하세요. 그 전에는 시작하지 않습니다.",found.preview.facts);
    return {preview:found.preview,run:() => run({...repo,hooks:{...repo.hooks,later}})};
}
/** The same reason, found only when the plan was carried out. */
export const late = ({blocked}: {blocked: NonNullable<Preview["blocked"]>}) => new ServerError(blocked.code,blocked.message);
export const blocked = (code: string, message: string) => ({blocked:{code,message}});
export const unfinished = (now: Snapshot) => now.operation ? blocked("unfinished","진행 중인 " + now.operation.kind + "을(를) 먼저 끝내거나 중단하세요.") : undefined;
const listLimit = 5000;
export const listed = (rows: FileChange[]) => ({files:rows.slice(0,listLimit).map(({id,seen,path,from,code}) => ({id,seen,path,code,...(from ? {from} : {})})),fileCount:rows.length});
export { names };
/** What to say about the files after Git failed. Only a new look can tell. */
export async function aftermath(repo: Repository, before: Snapshot, otherwise = "그 사이 저장소 상태가 바뀌었습니다.") {
    const now = await snapshot(repo);
    if (now.stamp === before.stamp) return "파일은 그대로입니다.";
    const other = (rows: Item[], than: Item[]) => { const known = new Set(than.map(row => row.id + row.seen)); return rows.filter(row => !known.has(row.id + row.seen)).map(row => row.path); };
    const files = [...new Set([...other(now.changes,before.changes),...other(before.changes,now.changes)])].sort();
    return otherwise + (files.length ? " 달라진 파일: " + names(files) + "." : "") + " 변경 목록을 확인하세요.";
}

/** Git refused and changed nothing that matters. Its own words go to the user only, never into a saved record. */
export const refused = (code: string, message: string, {output,timedOut,lock}: Pick<Written,"output" | "timedOut" | "lock">) =>
    // Git keeps a branch or a tag in a file of that name. How long it may be depends on the disk, and a Korean letter takes the room of three others.
    /refs\/(?:heads|tags)\/.*(?:file name|filename) too long/is.test(output) ? new ServerError("invalid-name","이름이 너무 깁니다. 한글은 80자, 영문은 240자 안으로 줄여 다시 시도하세요.")
    : new ServerError(code,(timedOut ? "시간이 너무 오래 걸려 중단했습니다. " : "") + message
        // Only the user knows whether that Git still runs.
        + (lock ? " 다른 Git이 이 저장소에서 작업하는 중이면 끝난 뒤 다시 시도하세요. 실행 중인 Git이 없다면 도중에 꺼진 Git이 남긴 잠금 파일이니 지우고 다시 시도하세요: " + lock : ""),{output});
export async function must(repo: Trusted, args: Args<"change" | "note">, code: string, message: string, options?: WriteOptions) {
    const written = await write(repo,args,options);
    if (written.code !== 0) throw refused(code,message,written);
    return written;
}
/** Connects a branch with the one of a remote. The branch itself is there already, so a failure is only told. */
export async function follow(repo: Trusted, branch: string, remote: string, ref: string): Promise<string | undefined> {
    for (const [key,value] of [["remote",remote],["merge",ref]])
        if ((await write(repo,["config","--replace-all","branch." + branch + "." + key,value])).code !== 0)
            return `브랜치 ${branch}을(를) 원격 브랜치와 연결하지 못했습니다. 앞섬·뒤처짐과 Pull이 보이지 않을 수 있습니다. `
                + "다른 프로그램이 Git 설정을 바꾸고 있지 않은지 확인하고, 업스트림으로 설정해 다시 Push하세요.";
    return undefined;
}
export const withNote = (outcome: Outcome, note?: string): Outcome => note ? {...outcome,note:[note,outcome.note].filter(Boolean).join(" ")} : outcome;
export const headOf = async (repo: Repository) => await maybe(repo,["rev-parse","--verify","--quiet","HEAD"]) ?? "";
export const stagesOf = (repo: Repository) => text(repo,["ls-files","-u","-z"],{limit:16 * 1024 * 1024});
export const unmerged = async (repo: Repository) => await stagesOf(repo) !== "";
/** Merges in memory. New objects go to a folder that is deleted afterwards. `stages`: the conflicts as `ls-files -u -z` lists them. Undefined if Git cannot tell. */
export async function merged<T>(repo: Repository, args: string[], use: (tree: string, conflicts: string[], env: NodeJS.ProcessEnv, stages: string) => Promise<T>): Promise<T | undefined> {
    const folder = temporaryPlace("merge");
    try {
        const env = {GIT_OBJECT_DIRECTORY:folder,GIT_ALTERNATE_OBJECT_DIRECTORIES:join(repo.commonDir,"objects")};
        const {code,out} = await read(repo,["merge-tree","--write-tree","--no-messages","-z",...args],{codes:[0,1,128,129],limit:64 * 1024 * 1024,timeout:15000,env,
            // Nobody needs the folder after a loss of power, and on Windows and a Mac Git would wait for the disk after each file in it.
            config:["core.fsync=none"]});
        if (code !== 0 && code !== 1) return undefined;
        const [tree,...entries] = out.toString("utf8").split("\0").filter(Boolean);
        return await use(tree,[...new Set(entries.map(entry => entry.slice(entry.indexOf("\t") + 1)))],env,entries.map(entry => entry + "\0").join(""));
    } catch { return undefined; }
    finally { await rm(folder,{recursive:true,force:true}); }
}
/** Whether applying the next commit of a series would change nothing. Git has many other reasons not to begin it. */
export async function contained(repo: Repository, {kind,other}: Operation, head: string) {
    const [parent,second,tree] = await Promise.all([other + "^",other + "^2",head + "^{tree}"].map(name => maybe(repo,["rev-parse","--verify","--quiet",name])));
    if (!other || !parent || second) return false;
    return await merged(repo,kind === "revert" ? ["--merge-base=" + other,head,parent] : ["--merge-base=" + parent,head,other],async (after,conflicts) => !conflicts.length && after === tree) ?? false;
}
/** Merge, rebase and the like: the state of the repository decides, not the exit code. `before`: HEAD until then, if the
 *  only thing left to do was a commit. `was`: how everything looked, to tell which files a refused change has touched. */
export async function settle(repo: Repository, written: Written, before?: string, was?: Snapshot): Promise<Outcome> {
    const [active,open,head] = await Promise.all([operation(repo,""),unmerged(repo),headOf(repo)]);
    // If Git refused and nothing is in progress, another Git has left the conflicts.
    if (open && (active || written.code === 0)) return {state:"conflict",head};
    // An older series may still be open after another operation has ended.
    if (active && !(active.waiting && written.code === 0)) {
        // An empty revert leaves no commit in progress, just like a commit that Git could not begin.
        const empty = ["cherry-pick","revert"].includes(active.kind) && (active.waiting ? await contained(repo,active,head)
            : (await read(repo,["diff","--cached","--quiet","--ignore-submodules=dirty","--no-ext-diff","HEAD","--"],{codes:[0,1]})).code === 0);
        throw new ServerError("stopped",empty ? "지금 커밋의 내용은 이미 들어 있어 새로 커밋할 것이 없습니다. '건너뛰기'를 누르면 다음으로 넘어갑니다." : "Git이 도중에 멈췄습니다. 메시지를 확인한 뒤 계속하거나 중단하세요.",{output:written.output});
    }
    // Git makes the last commit of a cherry-pick and may then complain about the index, for example after `git add -N`.
    if (written.code !== 0 && before !== undefined && !active && head !== before) return {state:"done",head,note:"마지막 커밋까지 만들었습니다. 그 뒤 Git이 마무리하다 오류를 알렸습니다. 변경 목록을 확인하세요."};
    if (written.code !== 0) throw refused("git-refused","Git이 실행하지 못했습니다." + (was ? " " + await aftermath(repo,was,"일부 파일이 이미 바뀌었습니다.") : ""),written);
    return {state:"done",head};
}
export function rowsOf(now: Snapshot, files: string[], layers: string[]): (Item | undefined)[] {
    const known = new Map(now.changes.filter(row => layers.includes(row.layer)).map(row => [row.id,row]));
    return files.map(id => known.get(id));
}
export const literal = (paths: string[]) => paths.map(path => ":(literal)" + path + "\0").join("");
export async function branchName(repo: Repository, name: string, what = "브랜치") {
    // Older rules of check-ref-format accept shortcuts such as @{-1}. Only a plain, new name is wanted here.
    if (name.startsWith("-") || name === "HEAD" || await maybe(repo,["check-ref-format","refs/heads/" + name]) === undefined)
        throw new ServerError("invalid-name",`사용할 수 없는 ${what} 이름입니다.`);
    return name;
}
export const sessionIds = (sessions?: {id: string}[]) => sessions?.map(s => s.id).sort().join(" ") ?? "unknown";
export const sessionWarning = (sessions?: {title: string}[]) => sessions === undefined ? ["이 폴더에서 실행 중인 세션을 확인하지 못했습니다."]
    : sessions.length ? [`실행 중인 세션 ${sessions.length}개가 이 폴더를 사용합니다. 세션이 보는 파일도 함께 바뀝니다.`] : [];
