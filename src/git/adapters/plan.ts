import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome, Preview, Request, Worktree } from "../domain/model.js";
import { operation, type Item, type Repository, type Snapshot } from "./repository.js";
import { maybe, text, write, type WriteOptions, type Written } from "./run.js";

/** What a request would do right now. `run` is only called after the user's view was compared with `preview.ids`. */
export interface Plan {
    preview: Preview;
    run(): Promise<Outcome>;
}
export interface Surroundings {
    /** Working copies with the sessions that use them. */
    worktrees(repo: Repository): Promise<Worktree[]>;
    /** Sessions that still run in the checkout of this request, or undefined if that cannot be told. */
    sessions(): Promise<{id: string; title: string}[] | undefined>;
    connect(path: string): {checkout?: string; note?: string};
    /** Reason why this working copy must stay connected, for example as the only folder of a project. */
    keep(path: string): string | undefined;
    disconnect(path: string): void;
}
export type Of<K extends Request["kind"]> = Extract<Request,{kind: K}>;
export interface Context { repo: Repository; now: Snapshot; around: Surroundings }

export const plan = (ids: Preview["ids"], facts: Preview["facts"], run: () => Promise<Outcome>, more: Partial<Preview> = {}): Plan =>
    ({preview:{ids,facts,warnings:[],...more},run});
export const blocked = (code: string, message: string) => ({blocked:{code,message}});

/** Git refused and changed nothing that matters. Its own words go to the user only, never into a saved record. */
export const refused = (code: string, message: string, {output,timedOut}: Written) =>
    new ServerError(code,timedOut ? "Git needed too long and was stopped. " + message : message,{output});
export async function must(repo: Repository, args: string[], code: string, message: string, options?: WriteOptions) {
    const written = await write(repo.cwd,args,options);
    if (written.code !== 0) throw refused(code,message,written);
    return written;
}
export const headOf = async (repo: Repository) => await maybe(repo.cwd,["rev-parse","--verify","--quiet","HEAD"]) ?? "";
export const unmerged = async (repo: Repository) => (await text(repo.cwd,["ls-files","-u","-z"],{limit:16 * 1024 * 1024})) !== "";
/** Merge, rebase and the like: the state of the repository decides, not the exit code. */
export async function settle(repo: Repository, written: Written): Promise<Outcome> {
    const [active,open,head] = await Promise.all([operation(repo,""),unmerged(repo),headOf(repo)]);
    if (open) return {state:"conflict",head};
    if (active) throw new ServerError("stopped","Git stopped before the end. Read its message, then continue or abort.",{output:written.output});
    if (written.code !== 0) throw refused("git-refused","Git did not carry this out.",written);
    return {state:"done",head};
}
export function rowsOf(now: Snapshot, files: string[], layers: string[]): (Item | undefined)[] {
    const known = new Map(now.changes.filter(row => layers.includes(row.layer)).map(row => [row.id,row]));
    return files.map(id => known.get(id));
}
export const literal = (paths: string[]) => paths.map(path => ":(literal)" + path + "\0").join("");
export async function branchName(repo: Repository, name: string) {
    // Older rules of check-ref-format accept shortcuts such as @{-1}. Only a plain, new name is wanted here.
    if (name.startsWith("-") || name === "HEAD" || await maybe(repo.cwd,["check-ref-format","refs/heads/" + name]) === undefined)
        throw new ServerError("invalid-name","Git does not allow this branch name.");
    return name;
}
export const sessionIds = (sessions?: {id: string}[]) => sessions?.map(s => s.id).sort().join(" ") ?? "unknown";
export const sessionWarning = (sessions?: {title: string}[]) => sessions === undefined ? ["이 폴더에서 실행 중인 세션을 확인하지 못했습니다."]
    : sessions.length ? [`실행 중인 세션 ${sessions.length}개가 이 폴더를 사용합니다. 세션이 보는 파일도 함께 바뀝니다.`] : [];
