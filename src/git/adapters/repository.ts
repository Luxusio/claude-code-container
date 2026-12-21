import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { FileChange, Layer, Operation, OperationKind, Row, Status } from "../domain/model.js";
import { conflicted, parseRaw, parseStatus2, type Entry } from "../domain/porcelain.js";
import { surviving } from "./lock.js";
import { disarm, maybe, read, text } from "./run.js";

export interface Repository { cwd: string; gitDir: string; commonDir: string; name: string; common: string; untrusted?: Status["untrusted"] }
export interface Item extends Row { entry: Entry }
export type Unseen = Omit<Item,"seen">;
export interface Snapshot extends Omit<Status,"changes"> {
    changes: Item[];
    /** Every change, also those beyond the limit of the list. */
    all: Unseen[];
    /** Changes of tracked files that cannot be named here. */
    unlisted: number;
}
/** Per layer, so that many edited files never hide a staged one. */
const rowLimit = 1000;

export const digest = (...parts: (string | Buffer)[]) => {
    const hash = createHash("sha256");
    for (const part of parts) hash.update(part).update("\0");
    return hash.digest("hex").slice(0,24);
};
const rowId = (layer: Layer, path: string) => digest(layer,path);

const trust = jsonStore<Record<string,string>>({file:"git/trust.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.string())});
/**
 * Git runs content filters and merge drivers of the configuration even for a question. The configuration inside the
 * repository can be written by anything that can write there, for example a container. Such commands run only after the
 * user allowed exactly these. Until then reading goes without them and nothing is changed.
 */
async function ownCommands(cwd: string) {
    const {out,code} = await read(cwd,["config","--show-scope","-z","--get-regexp","^(filter\\..*\\.(clean|smudge|process)|merge\\..*\\.driver)$"],{codes:[0,1,128]});
    if (code === 128) return undefined;
    const parts = out.toString("utf8").split("\0"), user = new Set<string>(), own: string[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) if (["local","worktree"].includes(parts[i])) own.push(parts[i + 1]); else user.add(parts[i + 1]);
    return [...new Set(own)].filter(setting => !user.has(setting)).map(setting => { const at = setting.indexOf("\n"); return [setting.slice(0,at),setting.slice(at + 1)]; });
}
export function allow(repo: Repository, id: string) {
    if (repo.untrusted?.id !== id) throw new ServerError("changed","저장소 설정이 바뀌었습니다. 명령을 다시 확인하세요.");
    trust.update(all => { all[repo.common] = id; });
}

/** The folder itself must be the top of a working copy. A repository further up is not used silently. */
export async function openRepository(folder: string): Promise<Repository> {
    const none = () => new ServerError("not-a-repository","이 폴더는 Git 저장소의 최상위 폴더가 아닙니다.");
    const cwd = await realpath(folder);
    const marker = await lstat(join(cwd,".git")).catch(() => { throw none(); });
    if (!marker.isFile() && !marker.isDirectory()) throw none();
    const [paths,commands] = await Promise.all([maybe(cwd,["rev-parse","--path-format=absolute","--git-dir","--git-common-dir"]),ownCommands(cwd)]);
    const [gitDir,commonDir] = paths?.split("\n") ?? [];
    if (!commonDir || !commands) throw new ServerError("not-readable","Git이 이 폴더를 사용할 수 없습니다. 폴더 소유자와 .git 항목을 확인하세요.");
    const real = await realpath(commonDir), common = digest(real), id = digest(...commands.flat());
    const open = commands.length > 0 && trust.read()[common] !== id;
    disarm(cwd,!open ? [] : [...new Set(commands.map(([key]) => key.slice(0,key.lastIndexOf("."))))].flatMap((name): [string,string][] => name.startsWith("merge.") ? [[name + ".driver",""]]
        : [[name + ".clean",""],[name + ".smudge",""],[name + ".process",""],[name + ".required","false"]]));
    return {cwd,gitDir:await realpath(gitDir),commonDir:real,name:basename(cwd),common,...(open ? {untrusted:{id,commands:commands.map(([key,value]) => key + " = " + value)}} : {})};
}

/** Size, times and inode of a working file. Changes with every rewrite and needs no reading. */
export async function fileState(cwd: string, path: string) {
    try {
        const s = await lstat(join(cwd,path),{bigint:true});
        return [s.mode,s.size,s.mtimeNs,s.ctimeNs,s.ino].join(".");
    } catch { return "missing"; }
}

const indexes = new Map<string,{state: string; hash: string}>();
/** Hash of what is staged. Refreshed file times inside the index do not change it. */
export async function indexHash(repo: Repository, env?: NodeJS.ProcessEnv) {
    const state = env ? "" : await fileState(repo.gitDir,"index");
    const known = indexes.get(repo.gitDir);
    if (!env && known?.state === state) return known.hash;
    const hash = createHash("sha256");
    const {truncated} = await read(repo.cwd,["ls-files","-s","-z"],{env,limit:1024 * 1024 * 1024,timeout:60000,onData:chunk => hash.update(chunk)});
    if (truncated) throw new ServerError("too-large","저장소가 너무 커서 이 화면에서 다룰 수 없습니다.");
    const value = hash.digest("hex").slice(0,40);
    if (!env) indexes.set(repo.gitDir,{state,hash:value});
    return value;
}

const line = async (path: string) => { try { return (await readFile(path,"utf8")).trim(); } catch { return undefined; } };
/**
 * A cherry-pick or revert of several commits. `todo` starts with the commit of the last stop, and Git goes on after it,
 * whether it was applied or not. `moved`: somebody committed since that stop, so an abort leaves HEAD where it is.
 */
export async function series(repo: Repository) {
    const [todo,head,safe] = await Promise.all(["todo","head","abort-safety"].map(name => line(join(repo.gitDir,"sequencer",name))));
    const steps = todo?.split("\n").flatMap(text => { const found = /^(pick|revert) ([0-9a-f]+)/.exec(text); return found ? [found] : []; });
    if (!steps?.length) return undefined;
    return {kind:steps[0][1] === "pick" ? "cherry-pick" as const : "revert" as const,todo:steps.map(step => step[2]),
        began:head && await commitOf(repo,head),safe,moved:safe !== await maybe(repo.cwd,["rev-parse","--verify","--quiet","HEAD"])};
}
export type Series = NonNullable<Awaited<ReturnType<typeof series>>>;
/** Options of the series that applying one of its commits again has to repeat. Undefined: some that are not repeated here. */
export async function repeated(repo: Repository) {
    const raw = await maybe(repo.cwd,["config","--file",join(repo.gitDir,"sequencer","opts"),"-z","--list"]) ?? "", options: string[] = [];
    for (const entry of raw.split("\0").filter(Boolean)) {
        const [key,value = ""] = entry.split("\n");
        // Git also stores this one, without a key, if the user signs every commit.
        if (key === "options.gpg-sign") options.push("-S" + value);
        else if (key === "options.edit") options.push(value === "false" ? "--no-edit" : "--edit");
        else return undefined;
    }
    return options;
}
/** What the panel adds to the record of HEAD when it commits what a cherry-pick or revert stopped at. */
export const mark = (id: string, sha?: string) => " [ccc " + id + (sha ? " " + sha : "") + "]";
/** Changes of single commits as Git compares them, without line numbers. A merge counts against its first parent, as with `-m 1`. */
async function patchIds(repo: Repository, shas: string[]) {
    const {out,truncated} = await read(repo.cwd,["diff-tree","--stdin","--patch","--diff-merges=first-parent","--no-ext-diff","--no-textconv"],{input:shas.join("\n") + "\n",limit:64 * 1024 * 1024});
    const ids = truncated ? "" : await text(repo.cwd,["patch-id","--stable"],{input:out});
    return new Map(ids.split("\n").filter(Boolean).map(entry => entry.split(" ").reverse() as [string,string]));
}
/**
 * Between two commits Git does not record whether the first one of the list was applied. Another program may have done
 * that, or committed something else. So this looks for its traces in the new commits, and says if they do not settle it.
 */
async function handled(repo: Repository, {kind,began,safe,moved}: Series, sha: string): Promise<"yes" | "no" | "unknown"> {
    const from = moved && safe || began;
    const [raw,moves] = await Promise.all([maybe(repo.cwd,["log","-z","--no-show-signature","--max-count=500","--format=%H%n%an%n%ae%n%at%n%s%n%B","HEAD",...(from ? ["--not",from] : []),"--"],{limit:32 * 1024 * 1024}),
        maybe(repo.cwd,["log","-g","--no-show-signature","--max-count=500","--format=%H %gs","HEAD","--"])]);
    if (raw === undefined) return "unknown";
    const made = raw.split("\0").filter(Boolean).map(entry => { const [id,name,email,at,subject,...body] = entry.split("\n"); return {id,author:[name,email,at].join("\n"),subject,body:body.join("\n")}; });
    // Commits of the panel, with the commit whose conflict they settled.
    const marked = new Map(moves?.split("\n").flatMap(entry => { const found = /^(\w+) .* \[ccc \w+ (\w+)\]/.exec(entry); return found ? [[found[1],found[2]] as const] : []; }));
    const named = kind === "revert" ? "This reverts commit " + sha : "(cherry picked from commit " + sha + ")";
    if (made.some(commit => marked.get(commit.id) === sha || commit.body.includes(named))) return "yes";
    // A cherry-pick keeps the author and the time, also if its conflict was committed by hand.
    const [wanted,...earlier] = kind === "revert" ? [] : (await text(repo.cwd,["log","-z","--no-show-signature","--max-count=100","--format=%an%n%ae%n%at%n%s",sha,"--"])).split("\0");
    const [author,subject] = wanted ? [wanted.slice(0,wanted.lastIndexOf("\n")),wanted.slice(wanted.lastIndexOf("\n") + 1)] : [];
    const like = made.filter(commit => commit.author === author && !marked.has(commit.id));
    const same = like.filter(commit => commit.subject === subject).map(commit => commit.id);
    // Commits of a script share their second, so a copy may also be that of one before it in the source.
    const twins = earlier.filter(entry => entry.startsWith(author + "\n")), alone = !twins.includes(author + "\n" + subject);
    if (moved) return alone && (twins.length ? same : like).length ? "yes" : "unknown";
    if (!same.length) return like.some(commit => !earlier.includes(commit.author + "\n" + commit.subject)) ? "unknown" : "no";
    const ids = await patchIds(repo,[sha,...same]), change = ids.get(sha);
    return change !== undefined && same.some(id => ids.get(id) === change) ? "yes" : "unknown";
}
/** The next commit of a series between two of them. */
export async function upcoming(repo: Repository, queue: Series) {
    const first = await commitOf(repo,queue.todo[0]), done = first ? await handled(repo,queue,first) : "unknown", at = done === "yes" ? 1 : 0;
    return {at,first,next:at ? queue.todo[1] && await commitOf(repo,queue.todo[1]) : first,unsure:done === "unknown"};
}
/** What Git itself has recorded as unfinished. Nothing about it is kept in this server. */
export async function operation(repo: Repository, branch: string): Promise<Operation | undefined> {
    const at = (name: string) => join(repo.gitDir,name);
    const commit = async (sha?: string) => {
        if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) return undefined;
        const subject = await maybe(repo.cwd,["log","-1","--no-show-signature","--format=%s",sha,"--"]);
        return subject === undefined ? undefined : {sha,subject};
    };
    const short = (ref?: string) => ref?.replace(/^refs\/heads\//,"");
    if (existsSync(at("rebase-merge"))) {
        const file = (name: string) => line(join(at("rebase-merge"),name));
        const [head,onto,original,step,steps,stopped] = await Promise.all(["head-name","onto","orig-head","msgnum","end","stopped-sha"].map(file));
        return {kind:"rebase",branch:short(head),other:onto,original,step:Number(step) || undefined,steps:Number(steps) || undefined,current:await commit(stopped ?? await line(at("REBASE_HEAD")))};
    }
    if (existsSync(at("rebase-apply"))) {
        const file = (name: string) => line(join(at("rebase-apply"),name));
        const [head,onto,original,step,steps,current] = await Promise.all(["head-name","onto","orig-head","next","last","original-commit"].map(file));
        return {kind:existsSync(join(at("rebase-apply"),"applying")) ? "am" : "rebase",branch:short(head) ?? branch,other:onto,original,step:Number(step) || undefined,steps:Number(steps) || undefined,current:await commit(current)};
    }
    for (const [name,kind] of [["MERGE_HEAD","merge"],["CHERRY_PICK_HEAD","cherry-pick"],["REVERT_HEAD","revert"]] as [string,OperationKind][]) {
        const sha = (await line(at(name)))?.split("\n")[0];
        if (sha) return {kind,branch,other:sha,current:await commit(sha)};
    }
    // Between two commits only the list of the series is left, after a commit by hand or when the next one could not begin.
    const left = await series(repo);
    if (!left) return undefined;
    const {next,unsure} = await upcoming(repo,left);
    return {kind:left.kind,branch,waiting:true,...(unsure ? {unsure} : {}),...(next ? {other:next,current:await commit(next)} : {})};
}

/** Adds what identifies the present content of each row. */
export const identify = (repo: Repository, rows: Unseen[]) => Promise.all(rows.map(async (row): Promise<Item> => {
    const {modes,hashes} = row.entry, file = row.layer === "staged" ? "" : await fileState(repo.cwd,row.path);
    const sides = row.layer === "staged" ? [modes[0],modes[1],...hashes] : row.layer === "unstaged" ? [modes[1],hashes[1]] : [...modes.slice(0,3),...hashes];
    return {...row,seen:digest(row.code,row.from ?? "",...sides,file)};
}));
/** Everything a commit would contain now, read from the index itself. `id` and `seen` are those of the staged rows. */
export async function staged(repo: Repository, head: string): Promise<FileChange[]> {
    const {out,truncated} = await read(repo.cwd,["diff","--cached","--raw","-z","--no-abbrev","--find-renames","--no-ext-diff","--no-relative","--ignore-submodules=dirty",...(head ? [head] : []),"--"],{limit:256 * 1024 * 1024,timeout:60000});
    if (truncated) throw new ServerError("too-large","저장소가 너무 커서 이 화면에서 다룰 수 없습니다.");
    return parseRaw(out.toString("utf8")).map(({code,path,from,modes,hashes}) => ({id:rowId("staged",path),seen:digest(code,from ?? "",...modes,...hashes,""),path,code,...(from ? {from} : {})}));
}

export async function snapshot(repo: Repository): Promise<Snapshot> {
    const look = (renames: string) => read(repo.cwd,["status","--porcelain=v2","-z","--branch",renames,"--untracked-files=all","--ignore-submodules=dirty"],{limit:32 * 1024 * 1024});
    const [first,refs,config,index] = await Promise.all([
        look("--find-renames"),
        read(repo.cwd,["for-each-ref","--format=%(refname) %(objectname)"],{limit:32 * 1024 * 1024}),
        fileState(repo.commonDir,"config"), // a new remote has no refs yet
        indexHash(repo),
    ]);
    // Git takes a deleted file for the source of a similar one with a conflict, and then does not list it at all.
    const parse = ({out,truncated}: typeof first) => parseStatus2(out.toString("utf8"),truncated), found = parse(first);
    const again = found.entries.some(entry => conflicted(entry.code)) ? await look("--no-renames") : undefined, raw = again ?? first, status = again ? parse(again) : found;
    const all: Unseen[] = [], rows: Unseen[] = [], listed: Partial<Record<Layer,number>> = {};
    let conflicts = 0, truncated = status.truncated;
    for (const entry of status.entries) {
        const {code,path,from,submodule} = entry;
        const add = (layer: Layer, letter: string, earlier?: string) => {
            const row = {id:rowId(layer,path),path,code:letter,layer,entry,...(earlier ? {from:earlier} : {}),...(submodule ? {submodule} : {})};
            all.push(row);
            if ((listed[layer] = (listed[layer] ?? 0) + 1) > rowLimit) truncated = true; else rows.push(row);
        };
        if (code === "??") add("untracked","?");
        else if (conflicted(code)) { conflicts++; add("conflict","U"); }
        else {
            if (code[0] !== ".") add("staged",code[0],code[0] === "R" || code[0] === "C" ? from : undefined);
            if (code[1] !== ".") add("unstaged",code[1],code[1] === "R" || code[1] === "C" ? from : undefined);
        }
    }
    const changes = await identify(repo,rows), running = surviving(repo.commonDir)?.cwd === repo.cwd, {untrusted} = repo;
    const active = await operation(repo,status.branch);
    const refsHash = digest(refs.out,config,status.head,status.branch);
    return {repository:repo.name,common:repo.common,branch:status.branch,detached:status.detached,head:status.head,index,upstream:status.upstream,ahead:status.ahead,behind:status.behind,
        changes,all,unlisted:status.unlisted,conflicts,truncated,operation:active,...(running ? {running} : {}),...(untrusted ? {untrusted} : {}),refs:refsHash,
        stamp:digest(refsHash,index,raw.out,JSON.stringify([active,running,untrusted]),...changes.map(c => c.seen))};
}
export const publicStatus = ({changes,all:_all,unlisted:_unlisted,...rest}: Snapshot): Status => ({...rest,changes:changes.map(({entry:_entry,...row}) => row)});

/** Commit ID of a name that Git itself listed or created. */
export async function commitOf(repo: Repository, name: string) {
    const sha = await maybe(repo.cwd,["rev-parse","--verify","--quiet","--end-of-options",name + "^{commit}"]);
    return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}
export async function requireCommit(repo: Repository, name: string) {
    const sha = await commitOf(repo,name);
    if (!sha) throw new ServerError("missing","커밋이나 브랜치가 더 이상 없습니다. 현재 상태를 다시 확인하세요.");
    return sha;
}
export const isAncestor = async (repo: Repository, older: string, newer: string) =>
    (await read(repo.cwd,["merge-base","--is-ancestor",older,newer],{codes:[0,1]})).code === 0;
/** Known to be on a remote, as of the last fetch or push. */
export const published = async (repo: Repository, sha: string) =>
    (await text(repo.cwd,["for-each-ref","--count=1","--format=x","--contains",sha,"refs/remotes"])).trim() !== "";
