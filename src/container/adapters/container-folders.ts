import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { CccError } from "../../failure/domain/index.js";
import { jsonStore } from "../../server/adapters/json-store.js";

/** Folders of this computer that a container could write in at any time. Its end does not undo what it wrote, so nothing is taken out.
 *  `since`: nobody wrote down what happened before. */
const store = jsonStore<{since: number; folders: string[]}>({file:"containers/folders.json",version:1,initial:() => ({since:Date.now(),folders:[]}),
    schema:z.object({since:z.number(),folders:z.array(z.string().min(1))})});

const real = (folder: string) => { try { return realpathSync.native(folder); } catch { return folder; } };
const within = (outer: string, inner: string) => { const way = relative(outer,inner); return way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way); };
/** Whether one of the two holds the other, or they are the same. */
export function touch(one: string, other: string): boolean {
    const a = real(one), b = real(other);
    return within(a,b) || within(b,a);
}

/** From now on every folder is written down. */
export const beginContainerFolders = () => { store.update(() => undefined); };

/** Call it before a container gets these folders. Throws if it cannot be written down, except where the file is damaged or of a later
 *  version: whoever asks cannot read it then either, and knows nothing. */
export function recordContainerFolders(paths: readonly string[]): void {
    try {
        const found = [...new Set(paths.map(real))], missing = (known: readonly string[]) => found.filter(path => !known.some(outer => within(outer,path)));
        if (!missing(store.read().folders).length) return;
        store.update(content => { for (const path of missing(content.folders)) content.folders = [...content.folders.filter(inner => !within(path,inner)),path]; });
    } catch (error) {
        if (!(error instanceof CccError) || !["state-unreadable","state-newer"].includes(error.code)) throw error;
    }
}

/** Whether a container could write in this folder. Undefined: not as far as anybody knows, but `from` is before the record began. */
export function hadContainer(path: string, from: number): boolean | undefined {
    const {since,folders} = store.read();
    if (folders.some(folder => touch(folder,path))) return true;
    return from < since ? undefined : false;
}
