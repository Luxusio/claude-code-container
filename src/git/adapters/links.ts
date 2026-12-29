import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { RepositoryError } from "../../repository/domain/index.js";
import { notAllowed } from "./allowed.js";
import { clear, line, named, readLink, real, text, within } from "./files.js";
import type { Setting } from "./settings.js";

/** Folders of the shared Git directory that are not looked through to the end, and how far. Git writes the files below only under names
 *  of its own and never opens one that is there. Below 0 not even the folder itself counts: Git only reads what is in there, and many
 *  people keep their hooks and patterns elsewhere. A submodule is a repository of its own. */
const depths: Record<string,number> = {objects:1,lfs:2,hooks:-1,info:-1,modules:0};
/** Where Git writes for a working copy: in the shared directory and in the one of its own. */
export interface Directories { commonDir: string; gitDir: string }
/** Something in a Git directory through which Git would write somewhere else on this computer, or on which it would wait forever. */
export interface Stray { path: string;
    /** Where the link leads, by the names of the real folders. Undefined: no link, or one without an end. The user cannot allow that. */
    to?: string }
/** Where a link leads, also if nothing is there yet. */
function target(path: string) {
    try { return realpathSync(path); } catch { /* A link that leads nowhere still names the place where Git would write. */ }
    try { return resolve(realpathSync(dirname(path)),readlinkSync(path)); } catch { return undefined; }
}
const kindOf = (path: string) => statSync(path,{throwIfNoEntry:false});
/** As a command that needs the permission of the user, for exactly this link to this place. The name cannot belong to a setting. */
const permission = ({path,to}: Stray): Setting => ["\0link",clear(path + " → " + to),createHash("sha256").update(path + "\0" + to).digest("hex")];
/**
 * What Git would write through although the user has not allowed it. Git opens its logs, messages and settings by name and follows a
 * link there. Both are real paths. A folder behind an allowed link follows the same rules.
 */
export function straysIn({commonDir:common,gitDir}: Directories): Stray[] {
    const open: {folder: string; left: number; root: string}[] = [common,...(within(common,gitDir) ? [] : [gitDir])].map(folder => ({folder,left:Infinity,root:folder})), strays: Stray[] = [], followed = new Set<string>();
    for (let at; (at = open.pop());) {
        const {folder,left,root} = at;
        let entries;
        try { entries = readdirSync(folder,{withFileTypes:true}); }
        // Git can still write in a folder that nobody may list.
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") strays.push({path:folder}); continue; }
        for (const entry of entries) {
            const key = process.platform === "win32" ? entry.name.toLowerCase() : entry.name;
            const path = join(folder,entry.name), depth = folder === common ? (Object.hasOwn(depths,key) ? depths[key] : Infinity) : left - 1;
            if (depth < 0 && folder === common) continue;
            if (entry.isDirectory()) { if (depth > 0) open.push({folder:path,left:depth,root}); }
            // Some file systems do not tell of what kind an entry is.
            else if (entry.isSymbolicLink() || (!entry.isFile() && lstatSync(path,{throwIfNoEntry:false})?.isSymbolicLink())) {
                const to = target(path);
                if (to && (within(common,to) || within(root,to))) continue;
                const found = to ? kindOf(to) : undefined, isUsable = to !== undefined && (!found || found.isFile() || found.isDirectory());
                if (!isUsable) strays.push({path});
                else if (notAllowed(common,[permission({path,to})]).length) strays.push({path,to});
                else if (found?.isDirectory() && depth > 0 && !followed.has(to)) { followed.add(to); open.push({folder:to,left:depth,root:to}); }
            } else if (entry.isFIFO() || entry.isCharacterDevice() || entry.isBlockDevice()) strays.push({path});
        }
    }
    return strays;
}
/** What the user reads before allowing these links, and what allowing them means. Undefined: one of them can only be removed. */
export function askedLinks(strays: Stray[]) {
    const settings = strays.map(permission);
    return strays.every(({to}) => to !== undefined) ? {settings,lines:settings.map(([,shown]) => "링크 " + shown)} : undefined;
}

/** A value as it stands in a file of settings. Git marks backslashes, and puts a path with some other signs in quotes. */
const plain = (value: string) => value.trim().replace(/\\(.)|"/g,(_,sign: string | undefined) => sign === undefined ? "" : ({n:"\n",t:"\t",b:"\b"} as Record<string,string>)[sign] ?? sign);
/** Whether this Git directory says itself that it belongs to the folder: Git writes that for a working copy and for a submodule. */
function namesBack(path: string, directory: string) {
    try { if (named(directory,line(join(directory,"gitdir")),path) === join(path,".git")) return true; } catch { /* no working copy */ }
    // With `extensions.worktreeConfig`, as for a sparse checkout, it is in the second file.
    return ["config","config.worktree"].some(name => {
        try { return [...text(join(directory,name),1024 * 1024).matchAll(/^[ \t]*worktree[ \t]*=[ \t]*(.*)$/gm)].some(([,value]) => named(directory,plain(value),path) === path); } catch { return false; }
    });
}
/**
 * A `.git` that leads to a Git directory elsewhere, which does not know this folder. Whoever can write in the folder can name any
 * repository of this computer there. Both are real paths. Empty once the user has allowed exactly this.
 */
export const unaskedPlace = (path: string, directory: string, common: string): Setting[] => within(path,directory) || namesBack(path,directory) ? []
    : notAllowed(common,[["\0place",clear(join(path,".git") + " → " + directory),createHash("sha256").update(path + "\0" + directory).digest("hex")]]);
/** The links of a working tree, checked in both directions. */
export function linked(path: string) {
    const link = readLink(path), at = real(path);
    if (link.kind === "none" || link.kind === "broken" || !at) throw new RepositoryError("links-broken","The Git links of this folder do not match its path.");
    if (unaskedPlace(at,link.directory,link.common).length) throw new RepositoryError("not-permitted",lstatSync(join(at,".git")).isSymbolicLink()
        ? "The .git of this folder is a link to a repository elsewhere. Replace it with a file that says `gitdir: " + link.directory + "`, then open the Git panel to allow it: " + at
        : "The .git file of this folder names a repository elsewhere. Open the folder in the Git panel to read and allow that: " + at + " → " + link.directory);
    return link;
}

declare const looked: unique symbol;
/** A shared Git directory in which nothing led elsewhere a moment ago. Only `closed` makes one. */
export type Closed = string & {readonly [looked]: true};
/** The first thing that stands in the way of a change. One that the user cannot allow comes first. */
export function strayIn(directories: Directories): Stray | undefined {
    const strays = straysIn(directories);
    return strays.find(({to}) => to === undefined) ?? strays[0];
}
/** Has to stand directly before every change by Git. Git itself has no way to refuse such links. */
export function closed(directories: Directories, refusal: (stray: Stray) => Error): Closed {
    const stray = strayIn(directories);
    if (stray) throw refusal(stray);
    return directories.commonDir as Closed;
}
