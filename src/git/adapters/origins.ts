import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { sameSpelling } from "../../real-path.js";
import { iterateWorkspaceSourceBasenames } from "../domain/copy-names.js";
import { line, named, readLink, real } from "./files.js";

/** Another working tree of a repository. `origin`: the folder it was made from. `branch`: missing if it is on none.
 *  `sure`: both sides say so. Otherwise the repository no longer knows it, and only the folder itself names its origin. */
export interface Tree { origin: string; branch?: string; sure: boolean }

/** The folder with the repository itself. A bare one and a submodule have none. */
function mainOf(common: string) {
    const main = dirname(common);
    return basename(common) === ".git" && readLink(main).kind === "repository" ? main : undefined;
}
function branchAt(directory: string) {
    try { return /^ref: refs\/heads\/(.+)$/.exec(line(join(directory,"HEAD")))?.[1]; } catch { return undefined; }
}
/** What Git wrote into this folder and into the repository. The name of the folder says nothing. */
export function treeOf(path: string): Tree | undefined {
    const link = readLink(path);
    if (link.kind === "none") return workspaceOf(path);
    if (link.kind === "repository") return undefined;
    if (link.kind === "worktree") {
        const origin = mainOf(link.common), branch = branchAt(link.directory);
        return origin === undefined ? undefined : {origin,...(branch === undefined ? {} : {branch}),sure:true};
    }
    // Its registration was removed, for example by `git worktree prune`, but the folder is still here.
    let target: string | undefined;
    try { target = /^gitdir: (.+)$/.exec(line(join(path,".git")))?.[1]; } catch { return undefined; }
    const common = target && named(path,target + "/../..");
    if (!common || basename(dirname(resolve(path,target!))) !== "worktrees") return undefined;
    const origin = mainOf(common);
    return origin === undefined || sameSpelling(origin,path) ? undefined : {origin,sure:false};
}
const foldersIn = (path: string) => {
    try { return readdirSync(path,{withFileTypes:true}).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => join(path,e.name)); } catch { return []; }
};
/** Whether `ccc @branch` could have named `path` after `origin`. */
const isNamedAfter = (path: string, origin: string) =>
    [...iterateWorkspaceSourceBasenames(basename(path))].some(name => sameSpelling(join(dirname(origin),name),origin));
/** The home folder and the top of a disk hold everything of a person, so no working tree stands for them. */
const holdsEverything = (path: string) => dirname(path) === path || sameSpelling(path,real(homedir()) ?? homedir());
/** `ccc @branch` makes one of a folder with several repositories as well: a folder with a working tree of each, under the same names.
 *  A person can collect working trees under the same names too. Only the name of the folder tells the two apart. */
function workspaceOf(path: string): Tree | undefined {
    const inside = foldersIn(path).filter(folder => readLink(folder).kind !== "none");
    if (!inside.length) return undefined;
    const trees = inside.map(folder => readLink(folder).kind === "worktree" ? treeOf(folder) : undefined), first = trees[0];
    if (!first) return undefined;
    const origin = dirname(first.origin);
    if (holdsEverything(origin) || !isNamedAfter(path,origin) || !trees.every((t,i) => t && sameSpelling(t.origin,join(origin,basename(inside[i]))))) return undefined;
    return {origin,...(first.branch !== undefined && trees.every(t => t!.branch === first.branch) ? {branch:first.branch} : {}),sure:true};
}
/** The working trees that were made from this folder and are still there. */
export function treesOf(path: string): string[] {
    const link = readLink(path);
    if (link.kind === "repository") return registered(link.common,path).filter(tree => { const t = treeOf(tree); return t !== undefined && sameSpelling(t.origin,path); });
    if (link.kind !== "none") return [];
    const all = foldersIn(path).flatMap(folder => { const one = readLink(folder); return one.kind === "repository" ? registered(one.common,folder) : []; });
    return [...new Set(all.map(tree => dirname(tree)))].filter(folder => { const t = treeOf(folder); return t !== undefined && sameSpelling(t.origin,path); });
}
function registered(common: string, tree: string) {
    const place = join(common,"worktrees");
    let names: string[];
    try { names = readdirSync(place); } catch { return []; }
    return names.flatMap(name => {
        try {
            const folder = named(join(place,name),dirname(line(join(place,name,"gitdir"))),tree);
            return folder === undefined ? [] : [folder];
        } catch { return []; }
    });
}
/** The working tree around a folder inside of one, and where the folder is in it. */
export function around(path: string): {root: string; below: string} | undefined {
    for (let root = dirname(path), last = path; root !== last; last = root, root = dirname(root))
        if (readLink(root).kind !== "none") return {root,below:relative(root,path)};
    return undefined;
}
