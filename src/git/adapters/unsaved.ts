import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { blocked, names } from "./plan.js";
import type { Repository, Snapshot } from "./repository.js";
import { maybe, text } from "./run.js";

/**
 * A path that Git is about to write. `link`: only the entry of a submodule, for which Git never empties a folder.
 * `fresh`: Git stops at anything that is there. `reset`: written even if a tracked file is there, whatever took its place.
 */
export interface Target { path: string; link?: boolean; rule?: "fresh" | "reset" }
const large = {limit:1024 * 1024 * 1024,timeout:60000}, gitlink = "160000";
const split = (raw: string) => raw.split("\0").filter(Boolean);
/** Raw format: a line with the modes before and after, then the path. */
function targets(raw: string, side: "before" | "after"): Target[] {
    const parts = split(raw), list: Target[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) list.push({path:parts[i + 1],link:parts[i].slice(parts[i].indexOf(":") + 1).split(" ")[side === "before" ? 0 : 1] === gitlink});
    return list;
}
const format = ["--raw","-z","--no-renames","--no-ext-diff"];

/** Files that Git writes when it goes from one commit to another. */
export async function written(repo: Repository, from: string, to: string, env?: NodeJS.ProcessEnv) {
    const base = from || (await maybe(repo.cwd,["hash-object","-t","tree","--stdin"],{input:""}))!;
    return targets(await text(repo.cwd,["diff-tree","-r",...format,"--diff-filter=d","--end-of-options",base,to],{...large,env}),"after");
}
/** Files that single commits write, although a later one may delete them again. Also a changed file counts: where it is gone, Git writes it for the conflict. */
export const applied = async (repo: Repository, range: string[]) =>
    targets(await text(repo.cwd,["log","--format=",...format,"--diff-filter=d",...range,"--"],large),"after");
/** Files of a commit that are not in the index. Going back to that commit writes them again. */
export const absent = async (repo: Repository, commit: string) =>
    targets(await text(repo.cwd,["diff-index","--cached",...format,"--diff-filter=D",commit,"--"],large),"before");
/** Untracked files that a stash brings back. Those that its tracked part has as well are not needed twice. */
export async function brought(repo: Repository, stash: string, fresh: string): Promise<Target[]> {
    const [own,all] = (await Promise.all([stash,fresh].map(commit => text(repo.cwd,["ls-tree","-r","-z","--name-only",commit],large)))).map(split), known = new Set(own);
    return all.filter(path => !known.has(path)).map(path => ({path,rule:"fresh"}));
}
/** Tracked files that a folder or another file may have replaced on disk. A reset writes them all again. */
export const displaced = (now: Snapshot): Target[] => now.all.filter(row => row.layer === "conflict" || row.layer === "unstaged" && "DTR".includes(row.code))
    .map(({path,from,layer,entry:{modes}}) => ({path:from ?? path,link:layer === "conflict" ? modes.slice(0,3).includes(gitlink) : modes[1] === gitlink,rule:"reset"}));

/**
 * Files on disk that would be replaced although Git has no copy of them. Git refuses this for new files, but not for
 * ignored ones, and only a few commands have an option against it.
 */
async function replaced(repo: Repository, all: Target[]) {
    if (!all.length) return [];
    const [index,loose] = await Promise.all([text(repo.cwd,["ls-files","-s","-z"],large),maybe(repo.cwd,["config","--type=bool","core.ignorecase"])]);
    // On such a disk another spelling of a name is the same file.
    const key = (name: string) => loose === "true" ? name.normalize("NFC").toLowerCase() : name;
    const tracked = new Map(split(index).map(line => [key(line.slice(line.indexOf("\t") + 1)),line.startsWith(gitlink)]));
    const kinds = new Map<string,Promise<"folder" | "file" | undefined>>(), found = new Set<string>(), folders = new Set<string>();
    const kind = (path: string) => {
        const known = kinds.get(path) ?? lstat(join(repo.cwd,path)).then(s => s.isDirectory() ? "folder" as const : "file" as const,() => undefined);
        kinds.set(path,known);
        return known;
    };
    for (const {path,link,rule} of all) {
        const own = tracked.get(key(path)); // true for a submodule
        if (own === false && !rule) continue;
        const parents: string[] = [];
        for (let at = dirname(path); at !== "."; at = dirname(at)) parents.unshift(at);
        let open = true;
        for (const parent of parents) {
            const is = await kind(parent);
            if (is === "folder") continue;
            // A file here has to make room for a folder.
            if (is === "file" && (rule === "fresh" || !tracked.has(key(parent)))) found.add(parent);
            open = false;
            break;
        }
        const is = open ? await kind(path) : undefined;
        if (!is) continue;
        if (rule === "fresh") found.add(path);
        else if (is === "file") { if (own === undefined) found.add(path); }
        else if (!link) {
            // A submodule or another repository. For a file of that name Git deletes it with everything that is only in there.
            if (await kind(path + "/.git")) found.add(path + "/"); else folders.add(path);
        }
    }
    for (const folder of folders) for (const path of split(await text(repo.cwd,["ls-files","--others","-z","--",folder],large))) found.add(path);
    return [...found].sort();
}
/** Stops a change that would destroy the only copy of a file. `kept`: this change stores that file itself. */
export async function protect(repo: Repository, all: Target[], kept?: (path: string) => boolean) {
    const files = (await replaced(repo,all)).filter(path => !kept?.(path));
    return files.length ? blocked("overwrites","Git에 저장되지 않은 파일을 덮어쓰게 됩니다. 먼저 다른 곳으로 옮기거나 이름을 바꾸세요: " + names(files)) : undefined;
}

/** Edits of files that Git was told not to look at. `git status` keeps quiet about them, and so does `git worktree remove`.
 *  A reset spares files with skip-worktree, but not those that only have assume-unchanged. */
export async function hidden(cwd: string, by: "reset" | "removal" = "removal") {
    const raw = await text(cwd,["ls-files","-v","-z"],{limit:256 * 1024 * 1024,timeout:60000}), found: string[] = [], regular: string[] = [];
    for (const path of raw.split("\0").filter(line => (by === "reset" ? /^h / : /^[a-zS] /).test(line)).map(line => line.slice(2))) {
        const stat = await lstat(join(cwd,path)).catch(() => undefined);
        if (stat?.isFile() && !path.includes("\n")) regular.push(path); else if (stat && !stat.isDirectory()) found.push(path);
    }
    if (!regular.length) return found;
    const [now,index] = await Promise.all([text(cwd,["hash-object","--stdin-paths"],{input:regular.join("\n") + "\n",limit:64 * 1024 * 1024,timeout:60000}),text(cwd,["ls-files","-s","-z"],{limit:256 * 1024 * 1024,timeout:60000})]);
    const kept = new Map(index.split("\0").map(line => [line.slice(line.indexOf("\t") + 1),line.split(" ")[1]])), hashes = now.split("\n");
    return [...found,...regular.filter((path,i) => kept.get(path) !== hashes[i])].sort();
}
