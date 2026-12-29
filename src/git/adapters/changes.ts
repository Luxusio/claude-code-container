import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Conflict, ConflictSide, Outcome } from "../domain/model.js";
import { parsePatch, selectLines } from "../domain/patch.js";
import { operations } from "../domain/words.js";
import { canSplit, patchId, rawDiff } from "./diff.js";
import { alsoIn, digest } from "./files.js";
import { compare, stashList } from "./history.js";
import { aftermath, blocked, headOf, listed, literal, must, names, plan, refused, rowsOf, unfinished, unmerged, type Context, type Of, type Plan } from "./plan.js";
import {
    commitOf, identify, indexHash, noteSettled, published, series, snapshot, type Snapshot, upcoming, staged as stagedFiles, type Item, type Repository,
} from "./repository.js";
import { maybe, read, text, write } from "./run.js";
import { absent, brought, displaced, hidden, protect, written as files } from "./unsaved.js";

const busy = (repo: Repository) => existsSync(join(repo.gitDir,"index.lock"))
    ? "다른 프로그램이 스테이징을 바꾸는 중입니다. 끝난 뒤 다시 시도하세요." : "스테이징을 바꾸지 못했습니다.";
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
    // The index has no room for a file and a folder of one name, so Git drops what is staged in the place of a file that comes back.
    const back = rows.flatMap(row => row && ["D","R"].includes(row.code) ? [row.from ?? row.path] : []), chosen = new Set(files);
    const dropped = now.all.filter(row => row.layer === "staged" && row.code !== "D" && !chosen.has(row.id) && back.some(path => path.startsWith(row.path + "/") || row.path.startsWith(path + "/")));
    // Nothing is lost of a file that is the same on the disk.
    const unlike = new Set(dropped.length ? await hidden(repo) : []), clash = dropped.filter(row => row.entry.code[1] !== "." || unlike.has(row.path)).map(row => row.path);
    // Such a file was added in spite of a pattern. Without the stage no list has it any more.
    const fresh = [...rows,...dropped].flatMap(row => row && ["A","C","R"].includes(row.code) ? [row.path] : []);
    const quiet = new Set(fresh.length ? (await text(repo,["ls-files","-z","--cached","--ignored","--exclude-standard"],{limit:16 * 1024 * 1024})).split("\0") : []);
    const ignored = fresh.filter(path => quiet.has(path));
    return plan(tokens(files,rows),ignored.length ? {ignored} : {},async () => {
        const input = rows.map(row => {
            const {entry,path,from,code} = row!, [mode] = entry.modes, [hash] = entry.hashes;
            const none = "0 " + "0".repeat(hash.length) + "\t";
            if (code === "R") return none + path + "\0" + mode + " " + hash + "\t" + from + "\0";
            return (code === "A" || code === "C" ? none : mode + " " + hash + "\t") + path + "\0";
        }).join("");
        await must(repo,["update-index","-z","--index-info"],"unstage-failed",busy(repo),{input});
        return {state:"done"};
    },clash.length ? blocked("overlap","삭제한 폴더나 파일의 자리에 같은 이름을 새로 스테이징했습니다. 이 파일도 함께 골라 스테이징을 해제하세요: " + names(clash)) : {});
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
    },selected ? {} : blocked("whole-file","이 변경은 파일 전체로만 스테이징할 수 있습니다."));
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
    const file = await open(lock,"wx").catch(() => undefined);
    if (!file) return false;
    // From here on the lock is ours. If it stayed, no Git could write the index any more.
    try { await file.writeFile(await readFile(from)).finally(() => file.close()); }
    catch { await rm(lock,{force:true}); return false; }
    try {
        if (await indexHash(repo) !== expected) { await rm(lock,{force:true}); return false; }
        await rename(lock,index);
        return true;
    } catch (error) { await rm(lock,{force:true}); throw error; }
}
const parentsOf = async (repo: Repository, sha: string) => (await text(repo,["rev-list","--parents","--max-count=1",sha,"--"])).trim().split(" ").slice(1);

/** Commits that HEAD was at, newest first. Empty if the repository keeps no such record. */
const positions = async (repo: Repository, most: number) =>
    (await text(repo,["log","-g","--no-show-signature","--max-count=" + most,"--format=%H","HEAD","--"])).split("\n").filter(Boolean);
/** The positions that came after `known`, newest first, without those that left HEAD where it was. */
async function movesSince(repo: Repository, known: string[]) {
    const all = await positions(repo,known.length + 50);
    const count = known.length ? all.findIndex((_,i) => known.every((sha,n) => all[i + n] === sha)) : -1;
    return count < 0 ? [] : all.slice(0,count).filter((sha,i) => sha !== all[i + 1]);
}
/** The commit that Git says it made. Its answer to a commit begins with `[main 1234abc] subject`, or `[main (root-commit) 1234abc] subject`. */
async function madeBy(repo: Repository, answer = "") {
    const short = /^\[.*? ([0-9a-f]{4,64})\] /.exec(answer)?.[1];
    return short && await commitOf(repo,short);
}
export const noAuthor = blocked("no-author","Git이 변경을 저장할 때 적을 이름과 이메일이 아직 없습니다.");
/** Undefined if Git has no name or address of the user. */
export async function authorOf(repo: Repository) {
    const {code,out} = await read(repo,["var","GIT_AUTHOR_IDENT"],{codes:[0,128]});
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}
const hookNames: string[] = ["pre-commit","prepare-commit-msg","commit-msg","post-commit"];
/** What the panel shows before a commit. The user has allowed their content already, see hooks.ts. */
function commitHooks({hooks}: Repository) {
    const used = hooks.list.filter(({name}) => hookNames.includes(name));
    return {names:used.map(({name}) => name),state:used.length ? digest(...used.flatMap(({name,path,hash}) => [name,path,hash ?? ""])) : ""};
}

export async function commit({repo,now}: Context, request: Of<"commit">): Promise<Plan> {
    const {message,amend = false} = request, active = now.operation;
    const hooks = commitHooks(repo);
    const [staged,identity,shared] = await Promise.all([
        now.conflicts ? [] : stagedFiles(repo,now.head),
        authorOf(repo),
        amend && now.head ? published(repo,now.head) : false,
    ]);
    const queue = active?.kind === "cherry-pick" || active?.kind === "revert" ? await series(repo) : undefined, more = queue && queue.kind === active?.kind ? queue.todo.length - 1 : 0;
    const open = queue && active?.waiting && (await upcoming(repo,queue)).at === 0 ? active.current : undefined;
    const ids = {head:now.head,branch:now.branch,index:now.index,merging:active?.other ?? "",hooks:hooks.state};
    const facts = {branch:now.branch,head:now.head,author:identity?.replace(/ \d+ [+-]\d+$/,""),...listed(staged),...(hooks.names.length ? {hooks:hooks.names} : {})};
    const reason = now.conflicts ? blocked("conflicts","충돌을 먼저 해결하세요.")
        : !identity ? noAuthor
        : amend && (!now.head || active) ? blocked("no-amend","지금 고칠 수 있는 커밋이 없습니다.")
        : !amend && !staged.length && active?.kind !== "merge" ? blocked("nothing-staged","커밋할 변경을 먼저 스테이징하세요.") : {};
    return plan(ids,facts,async (): Promise<Outcome> => {
        // Git commits this private copy, so nothing that someone else stages from now on can slip in. Git tells its place to every hook, and
        // one that works in another repository would use it there. So with hooks it is the real one, and `altered` names what got in.
        const copy = join(repo.gitDir,"ccc-index-" + randomUUID()), isCopy = !repo.hooks.list.length && ![...repo.settings.user,...repo.settings.own].some(([key]) => key.startsWith("hook.")), env = isCopy ? {GIT_INDEX_FILE:copy} : undefined;
        try {
            await forgetCopies(repo);
            if (isCopy) await copyFile(join(repo.gitDir,"index"),copy);
            if (await indexHash(repo,env) !== now.index) throw new ServerError("changed","방금 스테이징이 바뀌었습니다. 다시 확인하세요.");
            const tree = (await text(repo,["write-tree"],{env})).trim();
            const known = now.head ? await positions(repo,50) : [];
            const before = amend ? await parentsOf(repo,now.head) : [now.head].filter(Boolean);
            const written = await write(repo,["commit","--file=-","--cleanup=whitespace",...(amend ? ["--amend"] : [])],{input:message,env,answer:true});
            const failed = () => refused("commit-failed","메시지는 그대로 남아 있습니다."
                + (written.output || written.timedOut ? "" : " 막은 훅이 이유를 적지 않았으니 pre-commit이나 commit-msg 훅의 내용을 확인하세요."),written);
            // Git answers 1 only if it stopped before the commit. Whatever is there then was made by a hook.
            if (written.code === 1) throw failed();
            const moves = await movesSince(repo,known), last = await headOf(repo);
            if (!moves.length && last === now.head) throw failed();
            // Everybody who commits the same index gets the same content, so only Git itself can say which commit is this one.
            const made = written.code === 0 ? await madeBy(repo,written.answer) : undefined;
            if (!made)
                throw new ServerError("unconfirmed","커밋됐는지 확인할 수 없습니다. 기록 화면에서 마지막 커밋들을 확인하세요.",{output:written.output});
            // Some programs move HEAD without a record. Then only the parents can tell what was replaced.
            const at = known[0] === now.head ? moves.lastIndexOf(made) : -1, replaced = at < 0 ? undefined : moves[at + 1] ?? now.head;
            const parents = await parentsOf(repo,made);
            if (replaced === undefined ? parents[0] !== before[0] : replaced !== now.head) {
                // Someone else committed in between. This commit would undo that work, so the branch goes back to theirs.
                const theirs = replaced ?? (amend ? undefined : parents[0]);
                if (!theirs || last !== made || (await write(repo,["update-ref","--deref","-m","ccc: commit taken back","HEAD",theirs,made])).code !== 0)
                    throw new ServerError("raced","다른 프로그램이 동시에 커밋했습니다. 기록 화면에서 마지막 커밋들을 확인하세요.");
                throw new ServerError("changed","방금 브랜치가 이동했습니다. 커밋하지 않았습니다.");
            }
            // A hook may have amended it. What HEAD is at then stands in its place, on the same parents.
            const amended = last !== made && last !== "" && (await parentsOf(repo,last)).join() === parents.join();
            const head = amended ? last : made;
            const settled = queue && !active?.waiting ? active?.current?.sha : undefined;
            // Without the note the panel only says later that it cannot tell.
            if (settled) await noteSettled(repo,head,settled).catch(() => undefined);
            const content = (await text(repo,["rev-parse",head + "^{tree}"])).trim();
            const altered = content === tree ? undefined : (await compare(repo,tree,content)).files;
            return {state:"done",head,...(altered ? {altered} : {})};
        } finally { await rm(copy,{force:true}); await rm(copy + ".lock",{force:true}); }
    },{...reason,warnings:open ? [`이 커밋은 남은 ${operations[active!.kind]} 작업에 속하지 않습니다. 커밋한 뒤 이 패널의 '계속'을 누르세요. 터미널에서 git ${active!.kind} --continue를 실행하면 Git이 다음 커밋을 빼고 넘어갑니다: ${open.sha.slice(0,8)} ${open.subject}`]
        : more ? [`${operations[active!.kind]} 작업에 커밋이 ${more}개 더 남아 있습니다. 커밋한 뒤 '계속'을 누르세요.`] : [],...(shared ? {confirm:{field:"rewrite",message:"이 커밋은 이미 원격에 있습니다. 바꾸면 다음 push에서 원격 이력을 다시 써야 합니다."}} : {})});
}
const messageOf = (repo: Repository, sha: string) => text(repo,["log","-1","--no-show-signature","--format=%B",sha,"--"]);
function sameMessage(one: string, other: string) {
    const clean = (value: string) => value.replace(/(?<![ \t])[ \t]+$/gm,"").trim();
    return clean(one) === clean(other);
}
/** After a lost answer: is HEAD exactly the commit that was asked for? */
export async function committed(repo: Repository, {message,amend}: Of<"commit">, seen: Record<string,string>): Promise<Outcome | undefined> {
    const head = await headOf(repo);
    if (!head || head === seen.head) return undefined;
    const [parents,body] = await Promise.all([parentsOf(repo,head),messageOf(repo,head)]);
    const expected = amend ? (await parentsOf(repo,seen.head))[0] : seen.head || undefined;
    return parents[0] === expected && sameMessage(body,message) ? {state:"done",head} : undefined;
}

/** Changes the index before a larger step. Answers how to take that back if the step itself then changed nothing. */
async function prepareIndex(repo: Context["repo"], now: Snapshot, from: {entries: string; added: string}) {
    const copy = join(repo.gitDir,"ccc-index-" + randomUUID()), done = () => rm(copy,{force:true});
    try {
        await copyFile(join(repo.gitDir,"index"),copy);
        if (await indexHash(repo,{GIT_INDEX_FILE:copy}) !== now.index) throw new ServerError("changed","방금 스테이징이 바뀌었습니다. 다시 확인하세요.");
        if (from.entries) await must(repo,["update-index","-z","--index-info"],"stash-failed",busy(repo),{input:from.entries});
        if (from.added) await must(repo,["update-index","--add","-z","--stdin"],"stash-failed",busy(repo),{input:from.added});
        const mine = await indexHash(repo);
        return {done,back:() => installIndex(repo,copy,mine)};
    } catch (error) { await done(); throw error; }
}
export async function stash({repo,now}: Context, {message,untracked,files:chosen}: Of<"stash">): Promise<Plan> {
    const picked = chosen && rowsOf(now,chosen,["staged","unstaged","untracked"]);
    const paths = new Set(picked?.flatMap(row => row ? row.from ? [row.from,row.path] : [row.path] : []));
    // Git puts whole files aside, staged and unstaged parts together, so both are shown and confirmed.
    const rows = await identify(repo,now.all.filter(row => picked ? paths.has(row.path) || (row.from !== undefined && paths.has(row.from)) : untracked || row.layer !== "untracked"));
    for (const row of picked ? rows : []) { paths.add(row.path); if (row.from) paths.add(row.from); }
    const layers = (layer: string) => new Set(rows.filter(row => row.layer === layer).map(row => row.path)), loose = layers("untracked"), twice = layers("unstaged");
    const both = [...layers("staged")].filter(path => twice.has(path)), others = picked ? [...new Set(now.all.filter(row => row.layer === "staged" && !paths.has(row.path)).map(row => row.path))] : [];
    const nameless = untracked ? now.unlisted : now.unlisted - now.unlistedNew;
    // For the whole folder Git resets everything, also what it was told not to look at and what took the place of a file.
    const quiet = picked ? [] : await hidden(repo,"reset"), back = picked || !now.head ? [] : [...await absent(repo,now.head),...displaced(now)];
    // Between two commits of a series nothing is being applied, and Git keeps its list. A local edit may be all that is in the way.
    const active = now.operation?.waiting ? undefined : unfinished(now);
    const stored = new Set([...back.map(target => target.path),...rows.filter(row => row.layer === "untracked").map(row => row.path)]);
    const ids = {...(picked ? tokens(chosen!,picked) : {head:now.head,index:now.index}),...tokens(rows.map(r => r.id),rows)};
    // Git takes the entry of a submodule along, but leaves its folder as it is.
    const inner = [...new Set(rows.flatMap(row => row.submodule ? [row.path] : []))];
    // Git finds a chosen file only by its name in the index, and gives up at one that `git add -N` has only announced.
    const entries = picked ? rows.flatMap(({layer,code,path,from,entry}) => layer === "staged" && (code === "D" || code === "R") ? [entry.modes[0] + " " + entry.hashes[0] + "\t" + (from ?? path) + "\0"] : []).join("") : "";
    const announced = (row: Pick<Item,"layer" | "code">) => row.layer === "unstaged" && ["A","R","C"].includes(row.code);
    const added = rows.filter(announced).map(row => row.path + "\0").join("");
    // The index has no room for a file and a folder of one name.
    const gone = picked ? rows.flatMap(row => row.layer === "staged" && ["D","R"].includes(row.code) ? [row.from ?? row.path] : []) : [];
    const under = (path: string, folder: string) => path.startsWith(folder + "/");
    const clash = now.all.filter(row => (row.layer === "staged" ? row.code !== "D" : announced(row)) && gone.some(path => under(path,row.path) || under(row.path,path))).map(row => row.path);
    const run = async (undo?: () => Promise<unknown>): Promise<Outcome> => {
        const before = await maybe(repo,["rev-parse","--verify","--quiet","refs/stash"]);
        const written = await write(repo,["stash","push","--message",message || (now.branch ? `${now.branch}에서 작업 중` : "임시 저장"),...(untracked || (picked && loose.size) ? ["--include-untracked"] : []),
            ...(picked ? ["--pathspec-from-file=-","--pathspec-file-nul"] : [])],picked ? {input:literal([...paths])} : {});
        const head = await maybe(repo,["rev-parse","--verify","--quiet","refs/stash"]);
        // A file that only the index had left is as it was before by now, so there was nothing to keep.
        if (entries && written.code === 0 && head === before && !(await snapshot(repo)).all.some(row => paths.has(row.path)))
            return {state:"done",note:"파일 내용은 바뀐 것이 없어 스테이징만 되돌렸습니다. stash는 만들지 않았습니다."};
        if (!head || head === before) {
            await undo?.();
            throw refused("stash-failed","변경을 stash에 넣지 못했습니다. " + await aftermath(repo,now),written);
        }
        if (written.code !== 0) throw refused("stash-partial","변경은 stash에 넣었지만 작업 폴더를 정리하지 못했습니다. 변경 목록을 확인하세요.",written);
        return {state:"done",head};
    };
    return plan(ids,listed(rows),async () => {
        if (!entries && !added) return run();
        const prepared = await prepareIndex(repo,now,{entries,added});
        try { return await run(prepared.back); } finally { await prepared.done(); }
    },{warnings:[...(inner.length ? ["서브모듈은 stash에 넣어도 되돌아가지 않습니다. 그 폴더에서 직접 되돌리세요: " + names(inner)] : []),...(both.length ? ["스테이징한 부분과 작업 중인 부분이 함께 들어갑니다: " + names(both)] : []),...(nameless && !picked ? [`이름을 표시할 수 없는 변경 ${nameless}개도 함께 들어갑니다.`] : [])],
        ...(now.conflicts ? blocked("conflicts","충돌을 먼저 해결하세요.") : active ?? (others.length ? blocked("others-staged","선택하지 않은 스테이징 파일도 stash에 들어갑니다. 먼저 커밋하거나 스테이징을 해제하세요: " + names(others)) : !now.head ? blocked("no-commit","첫 커밋을 만든 뒤 stash를 사용할 수 있습니다.")
        : clash.length ? blocked("overlap","삭제한 폴더나 파일의 자리에 같은 이름을 새로 스테이징해서, 고른 파일만 stash에 넣을 수 없습니다. 파일을 고르지 않고 모두 stash에 넣거나 먼저 커밋하세요: " + names(clash))
        : !rows.length ? blocked("nothing","stash에 넣을 변경이 없습니다.")
        : quiet.length ? blocked("hidden","Git에 숨긴 수정(assume-unchanged)은 stash에 들어가지 않고 사라집니다. 넣을 파일만 선택해서 stash하세요: " + names(quiet)) : await protect(repo,back,path => stored.has(path))
            ?? (rows.every(row => row.submodule) ? blocked("submodule","서브모듈의 변경은 여기서 되돌리거나 stash에 넣을 수 없습니다. 서브모듈 폴더에서 원하는 커밋으로 전환하세요: " + names(inner)) : {})))});
}
/** The shape that `git stash` gives its commits. A stash that is in no list any more can still be applied. */
async function isStash(repo: Repository, sha: string) {
    const [base,index] = await commitOf(repo,sha) ? await parentsOf(repo,sha) : [];
    return index !== undefined && (await parentsOf(repo,index))[0] === base && (await text(repo,["log","-1","--no-show-signature","--format=%s",index,"--"])).startsWith("index on ");
}
/** What a stash had staged, as `update-index --index-info` takes it. */
async function stagedIn(repo: Repository, base: string, index: string) {
    const parts = (await text(repo,["diff-tree","-r","--raw","-z","--no-renames","--no-abbrev","--end-of-options",base,index],{limit:256 * 1024 * 1024})).split("\0"), list: {path: string; line: string}[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const [,mode,,sha] = parts[i].split(" "), path = parts[i + 1];
        list.push({path,line:Number(mode) ? mode + " " + sha + "\t" + path + "\0" : "0 " + sha + "\t" + path + "\0"});
    }
    return list;
}
export async function stashApply({repo,now}: Context, request: Of<"stash-apply" | "stash-drop">, list: {sha: string; name: string; message?: string}[]): Promise<Plan> {
    const found = list.find(s => s.sha === request.stash) ?? (request.kind === "stash-apply" && await isStash(repo,request.stash) ? {sha:request.stash,name:""} : undefined);
    const facts = {targetSha:found?.sha,...(found?.message ? {target:found.message} : {})};
    const gone = found ? undefined : blocked("missing","stash가 더 이상 없습니다."), ids = {stash:found?.sha ?? "gone",...(request.kind === "stash-apply" ? {head:now.head,index:now.index} : {name:found?.name ?? ""})};
    const drop = async (name: string) => {
        // Git only knows positions here. If another program added a stash meanwhile, its one was hit and is put back.
        const {output} = await must(repo,["stash","drop",name],"stash-failed","stash를 지우지 못했습니다."), sha = /\b[0-9a-f]{40,64}\b/.exec(output)?.[0];
        if (sha && sha !== found!.sha) {
            await must(repo,["stash","store","--message",(await text(repo,["log","-1","--no-show-signature","--format=%s",sha,"--"])).trim(),sha],"stash-failed","다른 stash가 지워졌습니다. 다음 커밋에서 되살리세요: " + sha);
            throw new ServerError("changed","방금 stash 목록이 바뀌었습니다. 아무것도 지우지 않았습니다. 다시 확인하세요.");
        }
    };
    if (request.kind === "stash-drop") return plan(ids,facts,async () => {
        await drop(found!.name);
        return {state:"done",note:found!.sha};
    },gone);
    const [base,index,fresh] = found ? await parentsOf(repo,found.sha) : [];
    const reason = now.conflicts ? blocked("conflicts","충돌을 먼저 해결하세요.") : gone ?? await protect(repo,[...await files(repo,base,found!.sha),...(fresh ? await brought(repo,found!.sha,fresh) : [])]);
    return plan(ids,facts,async () => {
        const before = await snapshot(repo), part = await stagedIn(repo,base,index), staging = part.length > 0, others = before.all.filter(row => row.layer === "staged");
        const note = "스테이징한 상태는 되살리지 못했습니다. 모두 작업 중인 변경으로 적용했습니다.";
        // With `--index` Git first forgets everything else that is staged, and only then sees whether it can go on. So the staged part goes there after the files.
        const apart = staging && others.length > 0;
        let written = await write(repo,["stash","apply","--quiet",...(staging && !apart ? ["--index"] : []),found!.sha]), plain = false;
        if (apart && written.code === 0) {
            const moved = new Set([...others.flatMap(row => row.from ? [row.path,row.from] : [row.path]),...(await files(repo,base,before.head)).map(target => target.path)]);
            const movedDirs = new Set<string>();
            for (const p of moved) for (let at = dirname(p); at !== "."; at = dirname(at)) movedDirs.add(at);
            const clash = part.some(({path,line}) => {
                if (moved.has(path)) return true;
                if (line.startsWith("0 ")) return false;
                if (movedDirs.has(path)) return true;
                for (let at = dirname(path); at !== "."; at = dirname(at)) if (moved.has(at)) return true;
                return false;
            });
            if (clash) plain = true;
            else {
                const post = await indexHash(repo), copy = join(repo.gitDir,"ccc-index-" + randomUUID());
                try {
                    await copyFile(join(repo.gitDir,"index"),copy);
                    const applied = (await write(repo,["update-index","-z","--index-info"],{env:{GIT_INDEX_FILE:copy},input:part.map(({line}) => line).join("")})).code === 0;
                    plain = !applied || !await installIndex(repo,copy,post);
                } finally { await rm(copy,{force:true}); await rm(copy + ".lock",{force:true}); }
            }
        }
        // Git tries the staged part first and stops before it touches a file if that does not fit.
        if (staging && !apart && written.code !== 0 && (await snapshot(repo)).stamp === before.stamp) { written = await write(repo,["stash","apply","--quiet",found!.sha]); plain = true; }
        if (written.code === 0 && plain) return {state:"done",note:note + (request.drop ? " stash는 남겨 두었습니다." : "")};
        if (written.code === 0 && request.drop) {
            // The changes are back, whatever becomes of the stash.
            const name = (await stashList(repo)).find(s => s.sha === found!.sha)?.name;
            try { if (name) await drop(name); }
            catch { return {state:"done",note:"변경을 꺼냈지만 stash를 목록에서 지우지 못했습니다."}; }
        }
        if (written.code === 0) return {state:"done"};
        if (await unmerged(repo)) {
            // Git keeps it until somebody has seen that everything of it is in the files.
            const notes = [staging ? note : "",request.drop ? "stash는 지우지 않았습니다. 다 해결한 뒤 필요 없으면 직접 지우세요." : ""].filter(Boolean).join(" ");
            return {state:"conflict",...(notes ? {note:notes} : {})};
        }
        const both = written.timedOut ? [] : alsoIn(before.all,await files(repo,base,found!.sha));
        throw refused("stash-failed","stash를 적용하지 못했습니다. " + await aftermath(repo,before,"일부만 적용되었을 수 있습니다.")
            + (both.length ? " 커밋하지 않은 변경이 stash의 내용과 겹칩니다. 먼저 커밋하거나 따로 stash에 넣으세요: " + names(both) : ""),written);
    },reason);
}

const sideLimit = 512 * 1024, editLimit = 90000;
/** A project can choose longer marks for a file, for example because its text has lines like these. */
async function markerSize(repo: Repository, path: string) {
    const [,,value] = (await text(repo,["check-attr","-z","--stdin","conflict-marker-size"],{input:path + "\0"})).split("\0");
    return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : 7;
}
const markers = (size: number) => new RegExp(`\\n(<{${size}}|>{${size}})( |\\r?\\n)`);
/** Looks through the whole file, however large it is. */
async function markedFile(repo: Repository, path: string, size: number) {
    const mark = markers(size);
    const {full,stat} = await working(repo,path);
    if (!stat?.isFile()) return false;
    const file = await open(full,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let tail = "\n";
    for await (const chunk of file.createReadStream({encoding:"latin1"})) {
        tail += chunk;
        if (mark.test(tail)) return true;
        tail = tail.slice(-size - 3);
    }
    return mark.test(tail + "\n");
}
async function working(repo: Repository, path: string) {
    const full = join(repo.cwd,path), outside = () => new ServerError("outside","작업 폴더 안의 파일이 아닙니다.");
    if (relative(repo.cwd,full).split(sep)[0] === "..") throw outside();
    // No parent of the file may be a link. Its name on the disk can have other letters than the one that Git knows.
    for (let parent = dirname(full); parent !== repo.cwd; parent = dirname(parent))
        if ((await lstat(parent).catch(() => undefined))?.isSymbolicLink()) throw outside();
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
export async function conflict({repo,now}: {repo: Repository; now: Snapshot}, id: string): Promise<Conflict> {
    const [row] = rowsOf(now,[id],["conflict"]);
    if (!row) throw new ServerError("changed","이 파일의 충돌은 이미 해결되었습니다.");
    const {hashes,code,modes} = row.entry, active = now.operation?.waiting ? undefined : now.operation;
    const side = async (n: number, label: string) => {
        if (/^0*$/.test(modes[n])) return decode(undefined,label,false);
        if (modes[n] === "160000") return {label,exists:true,binary:true};
        const {out,truncated} = await read(repo,["cat-file","blob",hashes[n]],{limit:sideLimit});
        return decode(truncated ? undefined : out,label,true);
    };
    const short = (sha?: string) => sha?.slice(0,8) ?? "";
    const replay = active && active.kind !== "merge";
    const [ours,theirs] = active?.kind === "rebase" ? ["새 기준 " + short(active.other) + " 위의 결과","다시 적용하는 커밋 " + short(active.current?.sha) + " " + (active.current?.subject ?? "")]
        : replay ? ["현재 브랜치 " + now.branch,"적용하는 커밋 " + short(active.current?.sha) + " " + (active.current?.subject ?? "")]
        : ["현재 브랜치 " + (now.branch || short(now.head)),active ? "가져오는 커밋 " + short(active.other) + " " + (active.current?.subject ?? "") : "가져온 내용"];
    const file = await workingBytes(repo,row.path), result = decode(file.data,"결과",file.exists);
    const crlf = (result.text?.match(/\r\n/g)?.length ?? 0), lf = (result.text?.match(/\n/g)?.length ?? 0);
    const size = await markerSize(repo,row.path);
    return {id,seen:row.seen,path:row.path,kind:kinds[code] ?? "",...(size === 7 ? {} : {markers:size}),base:await side(0,"공통 조상"),ours:await side(1,ours),theirs:await side(2,theirs),
        result:{...result,crlf:crlf > 0,editable:(file.regular || !file.exists) && !row.submodule && !result.binary && !result.tooLarge && (result.text?.length ?? 0) <= editLimit && (crlf === 0 || crlf === lf)
            // A text field makes a line end of a single CR.
            && !/\r(?!\n)/.test(result.text ?? "")}};
}
export async function resolve({repo,now}: Context, request: Of<"resolve">): Promise<Plan> {
    const [row] = rowsOf(now,[request.file],["conflict"]), {choice} = request;
    if (!row) return plan({[request.file]:"gone"},{},async () => ({state:"done"}));
    const {modes} = row.entry, absent = (n: number) => /^0*$/.test(modes[n]);
    const remove = choice === "delete" || (choice === "ours" && absent(1)) || (choice === "theirs" && absent(2));
    // A disk without executable bits or links does not tell what the file is. Git then keeps what the index says, so that has to name one side first.
    const side = choice === "ours" ? 1 : choice === "theirs" || absent(1) || (!absent(2) && modes[1] === modes[0]) ? 2 : 1;
    const known = remove || row.submodule || absent(side) ? [] : ["--cacheinfo",[modes[side],row.entry.hashes[side],row.path].join(",")];
    const update = () => must(repo,["update-index","--add","--remove",...known,"-z","--stdin"],"stage-failed",busy(repo),{input:row.path + "\0"});
    const size = await markerSize(repo,row.path);
    const open = !request.markers && (choice === "content" ? markers(size).test("\n" + (request.content ?? "") + "\n") : choice === "file" && await markedFile(repo,row.path,size));
    return plan({[row.id]:row.seen},{},async () => {
        const {full,stat} = await working(repo,row.path);
        // Git would delete a folder in this place with everything in it.
        if (row.submodule ? remove : stat?.isDirectory()) throw new ServerError("whole-file","서브모듈이나 폴더의 충돌은 터미널에서 해결하세요.");
        // And a file or link in the place of a parent folder.
        for (let at = dirname(row.path); at !== "." && !remove && choice !== "file"; at = dirname(at)) {
            const parent = await lstat(join(repo.cwd,at)).catch(() => undefined);
            if (parent && !parent.isDirectory()) throw new ServerError("whole-file","폴더가 있던 자리에 파일이 있습니다. 먼저 다른 곳으로 옮기세요: " + at);
        }
        if (remove) { if (stat) await rm(full,{force:true}); }
        else if (choice === "ours" || choice === "theirs") {
            const side = choice === "ours" ? 1 : 2;
            if (modes[side] === "160000") {
                // Only the commit is recorded. Git would take the one the folder is at now, or with submodule.recurse replace the files in there.
                await must(repo,["update-index","-z","--index-info"],"stage-failed",busy(repo),{input:`160000 ${row.entry.hashes[side]}\t${row.path}\0`});
                return {state:"done"};
            }
            if (row.submodule) throw new ServerError("whole-file","서브모듈이나 폴더의 충돌은 터미널에서 해결하세요.");
            await must(repo,["checkout","--" + choice,"--",":(literal)" + row.path],"resolve-failed","선택한 내용을 파일에 쓰지 못했습니다.");
        } else if (choice === "content") {
            if (stat && !stat.isFile()) throw new ServerError("whole-file","일반 파일이 아닙니다. 터미널에서 해결하세요.");
            await mkdir(dirname(full),{recursive:true});
            const next = join(dirname(full),"." + basename(full).slice(0,100) + ".ccc-" + randomUUID());
            // A complete new file replaces the old one, so an interruption never leaves half of it.
            try { await writeFile(next,request.content ?? "",{flag:"wx",mode:stat ? stat.mode & 0o777 : 0o644,flush:true}); await rename(next,full); }
            finally { await rm(next,{force:true}); }
        }
        await update();
        return {state:"done"};
    },open ? {confirm:{field:"markers",message:"충돌 표시(<<<<<<<)가 남아 있습니다."}} : {});
}
