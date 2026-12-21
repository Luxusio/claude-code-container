import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, lstat, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Conflict, ConflictSide, Outcome } from "../domain/model.js";
import { parsePatch, selectLines } from "../domain/patch.js";
import { canSplit, patchId, rawDiff } from "./diff.js";
import { compare } from "./history.js";
import { blocked, headOf, literal, must, plan, refused, rowsOf, unmerged, type Context, type Of, type Plan } from "./plan.js";
import { indexHash, published, type Item, type Repository } from "./repository.js";
import { maybe, read, text, write } from "./run.js";

const busy = (repo: Repository) => existsSync(join(repo.gitDir,"index.lock"))
    ? "Another program is changing the staged files. Try again when it has finished." : "Git could not change the staged files.";
const bytes = (path: string) => Buffer.from(path,"utf8").toString("latin1");

function tokens(files: string[], rows: (Item | undefined)[]) {
    return Object.fromEntries(files.map((id,i) => [id,rows[i]?.seen ?? "gone"]));
}
export async function stage({repo,now}: Context, {files}: Of<"stage" | "unstage">): Promise<Plan> {
    const rows = rowsOf(now,files,["unstaged","untracked"]);
    return plan(tokens(files,rows),{},async () => {
        // Exact paths, not patterns: a file that became a folder must not take the content of the folder along.
        const paths = rows.flatMap(row => row!.from ? [row!.from,row!.path] : [row!.path]);
        await must(repo,["update-index","--add","--remove","-z","--stdin"],"stage-failed",busy(repo),{input:paths.join("\0") + "\0"});
        return {state:"done"};
    });
}
export async function unstage({repo,now}: Context, {files}: Of<"stage" | "unstage">): Promise<Plan> {
    const rows = rowsOf(now,files,["staged"]);
    return plan(tokens(files,rows),{},async () => {
        const input = rows.map(row => {
            const {entry,path,from,code} = row!, [mode] = entry.modes, [hash] = entry.hashes;
            const none = "0 " + "0".repeat(hash.length) + "\t";
            if (code === "R") return none + path + "\0" + mode + " " + hash + "\t" + from + "\0";
            return (code === "A" || code === "C" ? none : mode + " " + hash + "\t") + path + "\0";
        }).join("");
        await must(repo,["update-index","-z","--index-info"],"unstage-failed",busy(repo),{input});
        return {state:"done"};
    });
}
export async function lines({repo,now}: Context, request: Of<"stage-lines" | "unstage-lines">): Promise<Plan> {
    const forward = request.kind === "stage-lines";
    const [row] = rowsOf(now,[request.file],forward ? ["unstaged","untracked"] : ["staged"]);
    if (!row) return plan({patch:"gone"},{},async () => ({state:"done"}));
    const {out,truncated} = await rawDiff(repo,row);
    const patch = parsePatch(out.toString("latin1"));
    const selected = canSplit(patch,row,truncated) ? selectLines(patch,new Set(request.lines),bytes(row.path),forward) : undefined;
    return plan({patch:patchId(patch,out)},{},async () => {
        await must(repo,["apply","--cached","--whitespace=nowarn",...(forward ? [] : ["--reverse"]),"-"],"stage-failed",busy(repo),
            {input:Buffer.from(selected!,"latin1"),config:["apply.ignoreWhitespace=no"]});
        return {state:"done"};
    },selected ? {} : blocked("whole-file","This change can only be staged as a whole file."));
}

/** Copies that a killed server left behind. A running commit is never a day old. */
async function forgetCopies(repo: Repository) {
    for (const name of await readdir(repo.gitDir)) if (name.startsWith("ccc-index-")) {
        const file = join(repo.gitDir,name), stat = await lstat(file).catch(() => undefined);
        if (stat && Date.now() - stat.mtimeMs > 86400000) await rm(file,{force:true});
    }
}
/** Replaces the index only if it still has the expected content. Uses the lock file of Git itself. */
async function installIndex(repo: Repository, from: string, expected: string) {
    const index = join(repo.gitDir,"index"), lock = index + ".lock";
    try { await writeFile(lock,await readFile(from),{flag:"wx"}); } catch { return false; }
    try {
        if (await indexHash(repo) !== expected) { await rm(lock,{force:true}); return false; }
        await rename(lock,index);
        return true;
    } catch (error) { await rm(lock,{force:true}); throw error; }
}
const parentsOf = async (repo: Repository, sha: string) => (await text(repo.cwd,["rev-list","--parents","--max-count=1",sha,"--"])).trim().split(" ").slice(1);

export async function commit({repo,now}: Context, request: Of<"commit">): Promise<Plan> {
    const {message,amend = false} = request, active = now.operation;
    const staged = now.changes.filter(row => row.layer === "staged");
    const [identity,open] = await Promise.all([maybe(repo.cwd,["var","GIT_AUTHOR_IDENT"]),amend && now.head ? published(repo,now.head) : false]);
    const ids = {head:now.head,branch:now.branch,index:now.index,merging:active?.other ?? ""};
    const facts = {branch:now.branch,head:now.head,author:identity?.replace(/ \d+ [+-]\d+$/,""),files:staged.map(({path,from,code}) => ({path,from,code}))};
    const reason = now.conflicts ? blocked("conflicts","Resolve the conflicts first.")
        : !identity ? blocked("no-author","Git does not know your name and email address. Set user.name and user.email.")
        : amend && (!now.head || active) ? blocked("no-amend","There is no commit that can be changed now.")
        : !amend && !staged.length && active?.kind !== "merge" ? blocked("nothing-staged","Stage at least one change first.") : {};
    return plan(ids,facts,async (): Promise<Outcome> => {
        // Git commits this private copy, so nothing that someone else stages from now on can slip in.
        const copy = join(repo.gitDir,"ccc-index-" + randomUUID()), env = {GIT_INDEX_FILE:copy};
        try {
            await forgetCopies(repo);
            await copyFile(join(repo.gitDir,"index"),copy);
            if (await indexHash(repo,env) !== now.index) throw new ServerError("changed","The staged files changed in this moment. Look at them again.");
            const tree = (await text(repo.cwd,["write-tree"],{env})).trim();
            const before = amend ? await parentsOf(repo,now.head) : [now.head].filter(Boolean);
            const written = await write(repo.cwd,["commit","--file=-","--cleanup=whitespace",...(amend ? ["--amend"] : [])],{input:message,env});
            const head = await headOf(repo);
            if (written.code !== 0 || head === now.head) throw refused("commit-failed","Git did not commit. Your message is kept.",written);
            const parents = await parentsOf(repo,head);
            if (before.length ? parents[0] !== before[0] : parents.length) {
                // Someone else committed in between. This commit would undo that work, so it is taken back.
                await write(repo.cwd,["update-ref","-m","ccc: commit taken back","HEAD",parents[0],head]);
                throw new ServerError("changed","The branch moved in this moment. Nothing was committed.");
            }
            const made = (await text(repo.cwd,["rev-parse",head + "^{tree}"])).trim();
            const altered = made === tree ? undefined : (await compare(repo,tree,made)).files;
            const kept = await indexHash(repo,env) !== now.index && !await installIndex(repo,copy,now.index);
            return {state:"done",head,...(altered ? {altered} : {}),...(kept ? {indexKept:true} : {})};
        } finally { await rm(copy,{force:true}); await rm(copy + ".lock",{force:true}); }
    },{...reason,...(open ? {confirm:{field:"rewrite",message:"이 커밋은 이미 원격에 있습니다. 바꾸면 다음 push에서 원격 이력을 다시 써야 합니다."}} : {})});
}
/** After a lost answer: is HEAD exactly the commit that was asked for? */
export async function committed(repo: Repository, {message,amend}: Of<"commit">, seen: Record<string,string>): Promise<Outcome | undefined> {
    const head = await headOf(repo);
    if (!head || head === seen.head) return undefined;
    const [parents,body] = await Promise.all([parentsOf(repo,head),text(repo.cwd,["log","-1","--no-show-signature","--format=%B",head,"--"])]);
    const expected = amend ? (await parentsOf(repo,seen.head))[0] : seen.head || undefined;
    const same = (value: string) => value.replace(/[ \t]+$/gm,"").trim();
    return parents[0] === expected && same(body) === same(message) ? {state:"done",head} : undefined;
}

export async function stash({repo,now}: Context, {message,untracked,files}: Of<"stash">): Promise<Plan> {
    const all = now.changes.filter(row => untracked || row.layer !== "untracked");
    const rows = files ? rowsOf(now,files,["staged","unstaged","untracked"]) : all;
    const ids = files ? tokens(files,rows) : {head:now.head,index:now.index,...tokens(all.map(r => r.id),all)};
    return plan(ids,{files:rows.flatMap(r => r ? [{path:r.path,from:r.from,code:r.code}] : [])},async () => {
        const before = await maybe(repo.cwd,["rev-parse","--verify","--quiet","refs/stash"]);
        const paths = rows.flatMap(row => row!.from ? [row!.from,row!.path] : [row!.path]);
        const written = await write(repo.cwd,["stash","push","--message",message || "CCC",...(untracked ? ["--include-untracked"] : []),
            ...(files ? ["--pathspec-from-file=-","--pathspec-file-nul"] : [])],files ? {input:literal(paths)} : {});
        const head = await maybe(repo.cwd,["rev-parse","--verify","--quiet","refs/stash"]);
        if (written.code !== 0 || !head || head === before) throw refused("stash-failed","Git did not put the changes aside.",written);
        return {state:"done",head};
    },now.conflicts ? blocked("conflicts","Resolve the conflicts first.") : !now.head ? blocked("no-commit","Make a first commit before you put changes aside.")
        : !rows.length ? blocked("nothing","There are no changes to put aside.") : {});
}
export async function stashApply({repo,now}: Context, request: Of<"stash-apply" | "stash-drop">, list: {sha: string; name: string}[]): Promise<Plan> {
    const found = list.find(s => s.sha === request.stash), ids = {stash:found?.sha ?? "gone",...(request.kind === "stash-apply" ? {head:now.head,index:now.index} : {name:found?.name ?? ""})};
    if (request.kind === "stash-drop") return plan(ids,{targetSha:found?.sha},async () => {
        await must(repo,["stash","drop","--quiet",found!.name],"stash-failed","Git did not remove the stash.");
        return {state:"done",note:found!.sha};
    });
    return plan(ids,{targetSha:found?.sha},async () => {
        const written = await write(repo.cwd,["stash","apply","--quiet",found!.sha]);
        if (written.code === 0) return {state:"done"};
        if (await unmerged(repo)) return {state:"conflict"};
        throw refused("stash-failed","Git did not apply the stash. Your files were left as they are.",written);
    },now.conflicts ? blocked("conflicts","Resolve the conflicts first.") : {});
}

const sideLimit = 512 * 1024, editLimit = 90000;
const markers = /^(<{7}|>{7})( |\r?$)/m;
async function working(repo: Repository, path: string) {
    // Parents of the file must be real folders inside the working copy.
    const full = join(repo.cwd,path), parent = dirname(full);
    const inside = async (folder: string): Promise<boolean> => { try { return relative(repo.cwd,await realpath(folder)) === relative(repo.cwd,folder); } catch { return folder !== repo.cwd && inside(dirname(folder)); } };
    if (relative(repo.cwd,full).startsWith(".." + sep) || !await inside(parent)) throw new ServerError("outside","This file is not inside the working copy.");
    const stat = await lstat(full).catch(() => undefined);
    return {full,stat};
}
async function workingBytes(repo: Repository, path: string) {
    const {full,stat} = await working(repo,path);
    if (!stat?.isFile()) return {exists:stat !== undefined,regular:false};
    if (stat.size > sideLimit) return {exists:true,regular:true};
    const file = await open(full,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try { return {exists:true,regular:true,data:await file.readFile()}; } finally { await file.close(); }
}
function decode(data: Buffer | undefined, label: string, exists: boolean): ConflictSide {
    if (!data) return {label,exists,...(exists ? {tooLarge:true} : {})};
    const value = data.toString("utf8");
    return value.includes("\0") || !Buffer.from(value,"utf8").equals(data) ? {label,exists,binary:true} : {label,exists,text:value};
}
const kinds: Record<string,string> = {DD:"양쪽에서 삭제",AU:"현재 쪽에서 추가",UD:"가져온 쪽에서 삭제",UA:"가져온 쪽에서 추가",DU:"현재 쪽에서 삭제",AA:"양쪽에서 추가",UU:"양쪽에서 수정"};
export async function conflict({repo,now}: Context, id: string): Promise<Conflict> {
    const [row] = rowsOf(now,[id],["conflict"]);
    if (!row) throw new ServerError("changed","This file has no conflict any more.");
    const {hashes,code,modes} = row.entry, active = now.operation;
    const side = async (n: number, label: string) => {
        if (/^0*$/.test(modes[n])) return decode(undefined,label,false);
        if (modes[n] === "160000") return {label,exists:true,binary:true};
        const {out,truncated} = await read(repo.cwd,["cat-file","blob",hashes[n]],{limit:sideLimit});
        return decode(truncated ? undefined : out,label,true);
    };
    const short = (sha?: string) => sha?.slice(0,8) ?? "";
    const replay = active && active.kind !== "merge";
    const [ours,theirs] = active?.kind === "rebase" ? ["새 기준 " + short(active.other) + " 위의 결과","다시 적용하는 커밋 " + short(active.current?.sha) + " " + (active.current?.subject ?? "")]
        : replay ? ["현재 브랜치 " + now.branch,"적용하는 커밋 " + short(active.current?.sha) + " " + (active.current?.subject ?? "")]
        : ["현재 브랜치 " + (now.branch || short(now.head)),active ? "가져오는 커밋 " + short(active.other) + " " + (active.current?.subject ?? "") : "가져온 내용"];
    const file = await workingBytes(repo,row.path), result = decode(file.data,"결과",file.exists);
    const crlf = (result.text?.match(/\r\n/g)?.length ?? 0), lf = (result.text?.match(/\n/g)?.length ?? 0);
    return {id,seen:row.seen,path:row.path,kind:kinds[code] ?? "",base:await side(0,"공통 조상"),ours:await side(1,ours),theirs:await side(2,theirs),
        result:{...result,crlf:crlf > 0,editable:(file.regular || !file.exists) && !row.submodule && !result.binary && !result.tooLarge && (result.text?.length ?? 0) <= editLimit && (crlf === 0 || crlf === lf)}};
}
export async function resolve({repo,now}: Context, request: Of<"resolve">): Promise<Plan> {
    const [row] = rowsOf(now,[request.file],["conflict"]), {choice} = request;
    if (!row) return plan({[request.file]:"gone"},{},async () => ({state:"done"}));
    const {modes} = row.entry, absent = (n: number) => /^0*$/.test(modes[n]);
    const remove = choice === "delete" || (choice === "ours" && absent(1)) || (choice === "theirs" && absent(2));
    const update = () => must(repo,["update-index","--add","--remove","-z","--stdin"],"stage-failed",busy(repo),{input:row.path + "\0"});
    const left = choice === "file" ? await workingBytes(repo,row.path) : undefined;
    const marked = !request.markers && markers.test(choice === "content" ? request.content ?? "" : left?.data?.toString("latin1") ?? "");
    return plan({[row.id]:row.seen},{},async () => {
        const {full,stat} = await working(repo,row.path);
        if (remove) {
            if (row.submodule || stat?.isDirectory()) throw new ServerError("whole-file","Resolve this submodule or folder in a terminal.");
            await rm(full,{force:true});
        } else if (choice === "ours" || choice === "theirs") {
            await must(repo,["checkout","--" + choice,"--",":(literal)" + row.path],"resolve-failed","Git could not write this version of the file.");
        } else if (choice === "content") {
            if (stat && !stat.isFile()) throw new ServerError("whole-file","This is not an ordinary file. Resolve it in a terminal.");
            const next = join(dirname(full),"." + basename(full).slice(0,100) + ".ccc-" + randomUUID());
            // A complete new file replaces the old one, so an interruption never leaves half of it.
            try { await writeFile(next,request.content ?? "",{flag:"wx",mode:stat ? stat.mode & 0o777 : 0o644}); await rename(next,full); }
            finally { await rm(next,{force:true}); }
        }
        await update();
        return {state:"done"};
    },marked ? {confirm:{field:"markers",message:"충돌 표시(<<<<<<<)가 남아 있습니다."}} : {});
}
