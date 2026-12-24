import { lstat, open, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { blocked, names } from "./plan.js";
import { entries, hiddenEdits, type Read } from "./reading.js";
import type { Repository, Snapshot } from "./repository.js";
import { maybe, text } from "./run.js";

/**
 * A path that Git is about to write. `link`: only the entry of a submodule, for which Git never empties a folder.
 * `fresh`: Git stops at anything that is there. `reset`: written even if a tracked file is there, whatever took its place.
 */
export interface Target { path: string; link?: boolean; rule?: "fresh" | "reset" | /** Git deletes it. */ "gone" }
const large = {limit:1024 * 1024 * 1024,timeout:60000}, gitlink = "160000";
const split = (raw: string) => raw.split("\0").filter(Boolean);
/** Raw format: a line with the modes before and after, then the path. */
function targets(raw: string, side: "before" | "after"): Target[] {
    const parts = split(raw), list: Target[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const [before,after,,,sign] = parts[i].slice(parts[i].indexOf(":") + 1).split(" "), gone = side === "after" && sign === "D";
        list.push({path:parts[i + 1],link:(side === "before" || gone ? before : after) === gitlink,...(gone ? {rule:"gone"} : {})});
    }
    return list;
}
const format = ["--raw","-z","--no-renames","--no-ext-diff"];

/** Files that Git writes or deletes when it goes from one commit to another. */
export async function written(repo: Repository, from: string, to: string, env?: NodeJS.ProcessEnv) {
    const base = from || (await maybe(repo,["hash-object","-t","tree","--stdin"],{input:""}))!;
    return targets(await text(repo,["diff-tree","-r",...format,"--end-of-options",base,to],{...large,env}),"after");
}
/** Files that single commits write, although a later one may delete them again. Also a changed file counts: where it is gone, Git writes it for the conflict. */
export const applied = async (repo: Repository, range: string[]) =>
    targets(await text(repo,["log","--format=",...format,"--diff-filter=d",...range,"--"],large),"after");
/** Files of a commit that are not in the index. Going back to that commit writes them again. */
export const absent = async (repo: Repository, commit: string) =>
    targets(await text(repo,["diff-index","--cached",...format,"--diff-filter=D",commit,"--"],large),"before");
/** Untracked files that a stash brings back. Those that its tracked part has as well are not needed twice. */
export async function brought(repo: Repository, stash: string, fresh: string): Promise<Target[]> {
    const [own,all] = (await Promise.all([stash,fresh].map(commit => text(repo,["ls-tree","-r","-z","--name-only",commit],large)))).map(split), known = new Set(own);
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
    const [index,loose] = await Promise.all([text(repo,["ls-files","-s","-z"],large),maybe(repo,["config","--get","--type=bool","core.ignorecase"])]);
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
        if (rule === "gone") continue;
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
    for (const folder of folders) for (const path of split(await text(repo,["ls-files","--others","-z","--",folder],large))) found.add(path);
    return [...found].sort();
}
const program = /\.(exe|dll|node|com|scr|ocx)$/i;
/** Whether Windows keeps this file from being replaced, because another program has it open or runs it. Git would go on without
 *  it, some commands even without an error, and what stays would look like an edit of the user. */
async function isHeld(path: string) {
    const refused = (error: NodeJS.ErrnoException) => error.code === "EBUSY";
    // To its own name: this asks for the same right as deleting and changes nothing, not even a date.
    if (await rename(path,path).then(() => false,refused)) return true;
    return program.test(path) && await open(path,"r+").then(async file => { await file.close(); return false; },refused);
}
export async function held(repo: Repository, all: Target[]) {
    if (process.platform !== "win32") return [];
    const open = [...new Set(all.filter(target => !target.link).map(target => target.path))], found: string[] = [];
    await Promise.all(Array.from({length:16},async () => { for (let path; (path = open.pop()) !== undefined;) if (await isHeld(join(repo.cwd,path))) found.push(path); }));
    return found.sort();
}
/** Stops a change that would destroy the only copy of a file. `kept`: this change stores that file itself. */
export async function protect(repo: Repository, all: Target[], kept?: (path: string) => boolean) {
    const files = (await replaced(repo,all)).filter(path => !kept?.(path));
    if (files.length) return blocked("overwrites","Git에 저장되지 않은 파일을 덮어쓰게 됩니다. 먼저 다른 곳으로 옮기거나 이름을 바꾸세요: " + names(files));
    const busy = await held(repo,all);
    return busy.length ? blocked("files-open","다른 프로그램이 열고 있어 바꿀 수 없는 파일이 있습니다. 그 프로그램에서 닫은 뒤 다시 시도하세요: " + names(busy)) : undefined;
}

export async function hidden(repo: Repository, by?: "all" | "reset") {
    const ask: Read = args => text(repo,args,{limit:256 * 1024 * 1024,timeout:60000});
    return hiddenEdits(ask,repo.cwd,await entries(ask),by);
}
