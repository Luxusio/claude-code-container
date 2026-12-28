import { dirname, resolve } from "node:path";
import { nativeFolders, realPath } from "../../project/adapters/folders.js";
import { survivor } from "./node-pty.js";
import { ownerDirectory, readJournal } from "./state.js";

const real = (path: string) => { try { return realPath(path); } catch { return resolve(path); } };

/**
 * Titles of the sessions that the page or the app started and that still work in this folder. They run on this computer as well
 * as in containers, and their owner notes them on the disk, so they are found while no CCC server runs. Throws if the notes
 * cannot be read.
 */
export function localSessionsIn(folder: string): string[] {
    const place = real(folder), identity = nativeFolders.observe(place);
    const isBelow = (path: string) => {
        for (let at = real(path); ; at = dirname(at)) {
            if (at === place) return true;
            if (at === dirname(at)) return false;
        }
    };
    return readJournal(ownerDirectory())
        .filter(session => ["running","unknown"].includes(session.state) && survivor(session) !== "gone")
        .filter(({cwd,refs:{startFolder,otherFolders = []}}) => {
            const given = [startFolder,...otherFolders].filter(one => one !== undefined);
            // The folder may have moved since. It is still the same one.
            return [cwd,...given.map(one => one.path)].some(isBelow)
                || (identity !== undefined && given.some(one => (["device","inode","born"] as const).every(part => one.identity[part] === identity[part])));
        })
        .map(session => session.title);
}
