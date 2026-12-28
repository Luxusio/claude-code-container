import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { within } from "./files.js";

/** Folders of the shared Git directory that are not looked through to the end, and how far. Git writes the files below only under names
 *  of its own and never opens one that is there. Below 0 not even the folder itself counts: Git only reads what is in there, and many
 *  people keep their hooks and patterns elsewhere. A submodule is a repository of its own. */
const depths: Record<string,number> = {objects:1,lfs:2,hooks:-1,info:-1,modules:0};
/** Where a link leads, also if nothing is there yet. */
function target(path: string) {
    try { return realpathSync(path); } catch { /* A link that leads nowhere still names the place where Git would write. */ }
    try { return resolve(realpathSync(dirname(path)),readlinkSync(path)); } catch { return undefined; }
}
/**
 * The first thing in a Git directory through which Git would write somewhere else on this computer, or on which it would wait
 * forever. Git opens its logs, messages and settings by name and follows a link there. `common` is the real path of the shared directory.
 */
export function strayIn(common: string): string | undefined {
    const open: {folder: string; left: number}[] = [{folder:common,left:Infinity}];
    for (let at; (at = open.pop());) {
        const {folder,left} = at;
        let entries;
        try { entries = readdirSync(folder,{withFileTypes:true}); }
        // Git can still write in a folder that nobody may list.
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; return folder; }
        for (const entry of entries) {
            const path = join(folder,entry.name), depth = folder === common ? depths[entry.name] ?? Infinity : left - 1;
            if (depth < 0 && folder === common) continue;
            if (entry.isDirectory()) { if (depth > 0) open.push({folder:path,left:depth}); }
            else if (entry.isSymbolicLink() || lstatSync(path,{throwIfNoEntry:false})?.isSymbolicLink()) { const to = target(path); if (!to || !within(common,to)) return path; }
            else if (entry.isFIFO() || entry.isCharacterDevice() || entry.isBlockDevice()) return path;
        }
    }
    return undefined;
}
declare const looked: unique symbol;
/** A shared Git directory in which nothing led elsewhere a moment ago. Only `closed` makes one. */
export type Closed = string & {readonly [looked]: true};
/** Has to stand directly before every change by Git. Git itself has no way to refuse such links. */
export function closed(common: string, refusal: (path: string) => Error): Closed {
    const path = strayIn(common);
    if (path) throw refusal(path);
    return common as Closed;
}
