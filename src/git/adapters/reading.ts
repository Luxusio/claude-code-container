import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { parseWorktrees } from "../domain/porcelain.js";
import type { Args } from "./process.js";

/**
 * Questions that the Git panel and the repositories both ask. Each brings its own way to ask Git, with its settings,
 * limits and kind of error. What the answer means is decided only here.
 */
export type Read = (args: Args<"safe" | "question">, input?: string) => Promise<string>;

/** `flag`: how `git ls-files -v` marks the file. */
export interface Entry { flag: string; mode: string; sha: string; name: string }
export const entries = async (read: Read) => (await read(["ls-files","-v","--stage","-z"])).split("\0").filter(Boolean).map((row): Entry => {
    const tab = row.indexOf("\t"), [flag,mode,sha] = row.slice(0,tab).split(" ");
    return {flag,mode,sha,name:row.slice(tab + 1)};
});
/**
 * Edits of files that Git was told not to look at. `git status` keeps quiet about them.
 * A reset spares files with skip-worktree, but not those that only have assume-unchanged.
 */
export async function hiddenEdits(read: Read, folder: string, rows: Entry[], by: "all" | "reset" = "all") {
    const marked = by === "reset" ? /^h$/ : /^[a-zS]$/, found: string[] = [], files: Entry[] = [];
    for (const row of rows) if (marked.test(row.flag) && row.mode !== "160000") {
        const stat = await lstat(join(folder,row.name)).catch(() => undefined);
        if (!stat) continue; // left out on purpose, for example by a sparse checkout
        // Git reads the names one per line.
        if (stat.isFile() && row.mode !== "120000" && !row.name.includes("\n")) files.push(row); else found.push(row.name);
    }
    if (files.length) {
        const now = (await read(["hash-object","--stdin-paths"],files.map(row => row.name + "\n").join(""))).split("\n");
        found.push(...files.filter((row,i) => row.sha !== now[i]).map(row => row.name));
    }
    return found.sort();
}
/** Branches that are only another name, made with `git symbolic-ref`, and the branch that each one stands for. They lead nowhere without it. */
export async function aliases(read: Read) {
    const rows = (await read(["for-each-ref","--format=%(refname) %(symref)","refs/heads"])).split("\n");
    return new Map(rows.map(row => row.split(" ") as [string,string]).filter(([,target]) => target));
}
export const worktreeList = async (read: Read) => parseWorktrees(await read(["worktree","list","--porcelain","-z"]));
