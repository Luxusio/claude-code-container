import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Layer, Operation, OperationKind, Row, Status } from "../domain/model.js";
import { conflicted, parseStatus2, type Entry } from "../domain/porcelain.js";
import { maybe, read, text } from "./run.js";

export interface Repository { cwd: string; gitDir: string; commonDir: string; name: string; common: string }
export interface Item extends Row { entry: Entry }
export interface Snapshot extends Omit<Status,"changes"> { changes: Item[] }
const rowLimit = 1000;

export const digest = (...parts: (string | Buffer)[]) => {
    const hash = createHash("sha256");
    for (const part of parts) hash.update(part).update("\0");
    return hash.digest("hex").slice(0,24);
};
const rowId = (layer: Layer, path: string) => digest(layer,path);

/** The folder itself must be the top of a working copy. A repository further up is not used silently. */
export async function openRepository(folder: string): Promise<Repository> {
    const none = () => new ServerError("not-a-repository","This folder is not the top of a Git working copy.");
    const cwd = await realpath(folder);
    const marker = await lstat(join(cwd,".git")).catch(() => { throw none(); });
    if (!marker.isFile() && !marker.isDirectory()) throw none();
    const paths = await maybe(cwd,["rev-parse","--path-format=absolute","--git-dir","--git-common-dir"]);
    const [gitDir,commonDir] = paths?.split("\n") ?? [];
    if (!commonDir) throw new ServerError("not-readable","Git cannot use this folder. Check its owner and its .git entry.");
    return {cwd,gitDir:await realpath(gitDir),commonDir:await realpath(commonDir),name:basename(cwd),common:digest(await realpath(commonDir))};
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
    if (truncated) throw new ServerError("too-large","This repository is too large for the Git panel.");
    const value = hash.digest("hex").slice(0,40);
    if (!env) indexes.set(repo.gitDir,{state,hash:value});
    return value;
}

const line = async (path: string) => { try { return (await readFile(path,"utf8")).trim(); } catch { return undefined; } };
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
}

export async function snapshot(repo: Repository): Promise<Snapshot> {
    const [raw,refs,index] = await Promise.all([
        read(repo.cwd,["status","--porcelain=v2","-z","--branch","--find-renames","--untracked-files=all","--ignore-submodules=dirty"],{limit:4 * 1024 * 1024}),
        read(repo.cwd,["for-each-ref","--format=%(refname) %(objectname)"],{limit:32 * 1024 * 1024}),
        indexHash(repo),
    ]);
    const status = parseStatus2(raw.out.toString("utf8"),raw.truncated);
    const rows: Omit<Item,"seen">[] = [];
    let conflicts = 0, truncated = status.truncated;
    for (const entry of status.entries) {
        const {code,path,from,submodule} = entry;
        const add = (layer: Layer, letter: string, earlier?: string) => {
            if (rows.length >= rowLimit) { truncated = true; return; }
            rows.push({id:rowId(layer,path),path,code:letter,layer,entry,...(earlier ? {from:earlier} : {}),...(submodule ? {submodule} : {})});
        };
        if (code === "??") add("untracked","?");
        else if (conflicted(code)) { conflicts++; add("conflict","U"); }
        else {
            if (code[0] !== ".") add("staged",code[0],code[0] === "R" || code[0] === "C" ? from : undefined);
            if (code[1] !== ".") add("unstaged",code[1],code[1] === "R" || code[1] === "C" ? from : undefined);
        }
    }
    const changes = await Promise.all(rows.map(async row => {
        const {modes,hashes} = row.entry, file = row.layer === "staged" ? "" : await fileState(repo.cwd,row.path);
        const sides = row.layer === "staged" ? [modes[0],modes[1],...hashes] : row.layer === "unstaged" ? [modes[1],hashes[1]] : [...modes.slice(0,3),...hashes];
        return {...row,seen:digest(row.code,row.from ?? "",...sides,file)};
    }));
    const active = await operation(repo,status.branch);
    const refsHash = digest(refs.out,status.head,status.branch);
    return {repository:repo.name,common:repo.common,branch:status.branch,detached:status.detached,head:status.head,index,upstream:status.upstream,ahead:status.ahead,behind:status.behind,
        changes,conflicts,truncated,operation:active,refs:refsHash,
        stamp:digest(refsHash,index,raw.out,JSON.stringify(active ?? null),...changes.map(c => c.seen))};
}
export const publicStatus = ({changes,...rest}: Snapshot): Status => ({...rest,changes:changes.map(({entry:_entry,...row}) => row)});

/** Commit ID of a name that Git itself listed or created. */
export async function commitOf(repo: Repository, name: string) {
    const sha = await maybe(repo.cwd,["rev-parse","--verify","--quiet","--end-of-options",name + "^{commit}"]);
    return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}
export async function requireCommit(repo: Repository, name: string) {
    const sha = await commitOf(repo,name);
    if (!sha) throw new ServerError("missing","This commit or branch no longer exists. Look at the current state again.");
    return sha;
}
export const isAncestor = async (repo: Repository, older: string, newer: string) =>
    (await read(repo.cwd,["merge-base","--is-ancestor",older,newer],{codes:[0,1]})).code === 0;
/** Known to be on a remote, as of the last fetch or push. */
export const published = async (repo: Repository, sha: string) =>
    (await text(repo.cwd,["for-each-ref","--count=1","--format=x","--contains",sha,"refs/remotes"])).trim() !== "";
