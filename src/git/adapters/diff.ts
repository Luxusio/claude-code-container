import { createHash } from "node:crypto";
import { ServerError } from "../../server/adapters/errors.js";
import type { DiffResult } from "../domain/model.js";
import { parsePatch, type Patch } from "../domain/patch.js";
import { isWithoutContent, type Item, type Repository } from "./repository.js";
import { maybe, read, type Result } from "./run.js";

const byteLimit = 1024 * 1024, lineLimit = 20000;
// Every setting that could change the form of a patch is fixed here, because lines are chosen by their number in it.
export const patchFormat = ["--patch","--full-index","--no-color","--no-ext-diff","--no-textconv","--unified=3","--inter-hunk-context=0","--src-prefix=a/","--dst-prefix=b/",
    "--submodule=short","--diff-algorithm=default","--no-relative"];
const config = ["diff.suppressBlankEmpty=false"];

/** Raw patch of one row, exactly as Git would stage or unstage it. */
export async function rawDiff(repo: Repository, row: Item, whitespace = true): Promise<Result> {
    const options = [...patchFormat,...(whitespace ? [] : ["--ignore-all-space"])];
    const limit = byteLimit;
    // Compared inside the repository, so line end conversion and filters apply like for tracked files.
    if (row.layer === "untracked") return read(repo,["diff","--no-index",...options,"--","/dev/null","./" + row.path],{limit,config,codes:[0,1]});
    const paths = row.from ? [row.from,row.path] : [row.path];
    return read(repo,["diff",...options,"--ignore-submodules=dirty",...(row.layer === "staged" ? ["--cached","--find-renames"] : row.from ? ["--find-renames"] : ["--no-renames"]),"--",...paths],{limit,config});
}
/** Changes with either side of the file, its mode, or the way it is shown. */
export const patchId = (patch: Patch, raw: Buffer) => createHash("sha256").update(patch.hunks.length ? patch.header : raw).digest("hex").slice(0,40);
export const canSplit = (patch: Patch, row: {submodule?: boolean; from?: string; layer: string}, truncated: boolean) =>
    !truncated && patch.hunks.length > 0 && !patch.several && !patch.binary && !row.submodule && !row.from && row.layer !== "conflict" && !/\b1[26]0000\b/.test(patch.header);

function shown(raw: Buffer, truncated: boolean): {result: Omit<DiffResult,"partial" | "patch">; patch: Patch} {
    const patch = parsePatch(raw.toString("latin1"));
    // Each line is decoded alone, so one unreadable line does not damage the others.
    const all = raw.toString("utf8").split("\n");
    if (all.at(-1) === "") all.pop(); else if (truncated) all.pop();
    const lines = patch.binary ? [] : all.slice(0,lineLimit);
    return {patch,result:{lines,binary:patch.binary,truncated:truncated || all.length > lineLimit,
        ...(patch.oldMode && patch.newMode && patch.oldMode !== patch.newMode ? {oldMode:patch.oldMode,newMode:patch.newMode} : {})}};
}
export async function rowDiff(repo: Repository, row: Item, whitespace = true): Promise<DiffResult> {
    const {out,truncated} = await rawDiff(repo,row,whitespace);
    const {patch,result} = shown(out,truncated);
    return {...result,seen:row.seen,patch:patchId(patch,out),partial:whitespace && canSplit(patch,row,result.truncated)};
}
/** The two commits come from the repository. `path` only selects an entry of their trees, never a file on disk. */
export async function commitDiff(repo: Repository, from: string | undefined, to: string, path: string, earlier?: string, whitespace = true): Promise<DiffResult> {
    const base = from ?? await maybe(repo,["hash-object","-t","tree","--stdin"],{input:""});
    if (!base) throw new ServerError("missing","커밋이 더 이상 없습니다.");
    const {code,out,truncated} = await read(repo,["diff",...patchFormat,...(whitespace ? [] : ["--ignore-all-space"]),"--find-renames","--end-of-options",base,to,"--",...(earlier ? [earlier] : []),path],
        {limit:byteLimit,config,codes:isWithoutContent(repo) ? [0,128] : [0]});
    // The statistics need every content of both sides, so Git gets all of it at once.
    if (code === 128) throw new ServerError("missing","파일 내용을 나중에 받는 저장소(partial clone)라 이 커밋의 파일 내용이 아직 여기에 없습니다. 터미널에서 git diff --stat "
        + `${base.slice(0,12)} ${to.slice(0,12)}을 실행하면 Git이 받아 옵니다. 그 뒤 파일을 다시 선택하세요.`);
    const {patch,result} = shown(out,truncated);
    return {...result,patch:patchId(patch,out),partial:false};
}
