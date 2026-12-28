import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { clear, within } from "./files.js";
import { notAllowed, type Setting } from "./settings.js";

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
            const path = join(folder,entry.name), depth = folder === common ? depths[entry.name] ?? Infinity : left - 1;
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
