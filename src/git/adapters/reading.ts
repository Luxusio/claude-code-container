import { lstat, readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { parseWorktrees } from "../domain/porcelain.js";
import type { Args } from "./process.js";

/**
 * Questions that the Git panel and the repositories both ask. Each brings its own way to ask Git, with its settings,
 * limits and kind of error. What the answer means is decided only here.
 */
export type Read = (args: Args<"safe" | "question">) => Promise<string>;

/** `flag`: how `git ls-files -v` marks the file. */
export interface Entry { flag: string; mode: string; sha: string; name: string }
export const entries = async (read: Read) => (await read(["ls-files","-v","--stage","-z"])).split("\0").filter(Boolean).map((row): Entry => {
    const tab = row.indexOf("\t"), [flag,mode,sha] = row.slice(0,tab).split(" ");
    return {flag,mode,sha,name:row.slice(tab + 1)};
});
/** Names for the arguments of one command each. Windows takes about 32000 characters. */
function* batches(rows: Entry[], limit = 16000) {
    let part: Entry[] = [], size = 0;
    for (const row of rows) {
        if (part.length && size + row.name.length > limit) {
            yield part;
            part = [];
            size = 0;
        }
        part.push(row);
        size += row.name.length + 1;
    }
    if (part.length) yield part;
}
/** Undefined only if nothing is there. With any other error nobody knows. */
const unlessMissing = (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    return "unknown" as const;
};
/** A name that is not UTF-8 was read with this character in it and leads to no file, or to another one. */
const isInexact = (name: string) => name.includes("\ufffd");
/** Whether something on disk reads like this inexact name. */
async function mayExist(folder: Buffer, [name,...rest]: string[]): Promise<boolean> {
    const all = await readdir(folder,{encoding:"buffer"}).catch(unlessMissing);
    if (all === "unknown") return true;
    for (const entry of all ?? []) {
        if (entry.toString("utf8") !== name) continue;
        if (!rest.length || await mayExist(Buffer.concat([folder,Buffer.from(sep),entry]),rest)) return true;
    }
    return false;
}
/**
 * Edits of files that Git was told not to look at. `git status` keeps quiet about them.
 * A reset spares files with skip-worktree, but not those that only have assume-unchanged.
 * A file that cannot be compared counts as edited, because nobody knows.
 */
export async function hiddenEdits(read: Read, folder: string, rows: Entry[], by: "all" | "reset" = "all") {
    const marked = by === "reset" ? /^h$/ : /^[a-zS]$/, found: string[] = [], files: Entry[] = [];
    for (const row of rows) if (marked.test(row.flag) && row.mode !== "160000") {
        if (isInexact(row.name)) {
            if (await mayExist(Buffer.from(folder),row.name.split("/"))) found.push(row.name);
            continue;
        }
        const stat = await lstat(join(folder,row.name)).catch(unlessMissing);
        if (!stat) continue; // left out on purpose, for example by a sparse checkout
        if (stat !== "unknown" && stat.isFile() && row.mode !== "120000") files.push(row); else found.push(row.name);
    }
    // As arguments, because `--stdin-paths` changes names: it drops a carriage return at the end and removes quotation marks.
    for (const part of batches(files)) {
        const now = (await read(["hash-object","--",...part.map(row => row.name)])).split("\n");
        found.push(...part.filter((row,i) => row.sha !== now[i]).map(row => row.name));
    }
    return found.sort();
}
/** Branches that are only another name, made with `git symbolic-ref`, and the branch that each one stands for. They lead nowhere without it. */
export async function aliases(read: Read) {
    const rows = (await read(["for-each-ref","--format=%(refname) %(symref)","refs/heads"])).split("\n");
    return new Map(rows.map(row => row.split(" ") as [string,string]).filter(([,target]) => target));
}
/** Git writes C:/a/b on Windows, everything else C:\a\b. A copy that a container made keeps the path that it has there. */
const native = (path: string) => /^([a-z]:\/|\/\/)/i.test(path) ? resolve(path) : path;
export const worktreeList = async (read: Read) => parseWorktrees(await read(["worktree","list","--porcelain","-z"])).map(w => ({...w,path:process.platform === "win32" ? native(w.path) : w.path}));
