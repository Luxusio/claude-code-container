import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { CccError } from "./failure/domain/index.js";
import { jsonStore } from "./server/adapters/json-store.js";

/** Folders of this computer that a container could write in at any time. Its end does not undo what it wrote, so nothing is taken out.
 *  `since`: nobody wrote down what happened before. `earlier`: the containers that existed at that time are asked and written down.
 *  `known`: the same folders, so that one that was moved or renamed since is found. */
const store = jsonStore<{since: number; folders: string[]; earlier?: true; known?: string[]}>({file:"containers/folders.json",version:2,migrate:content => content,initial:() => ({since:Date.now(),folders:[]}),
    schema:z.object({since:z.number(),folders:z.array(z.string().min(1)),earlier:z.literal(true).optional(),known:z.array(z.string()).optional()})});

/** Every place through which this path leads: as it is written, at each link on the way, and the folder at the end. Whoever can write in one of them decides what is found. */
function placesOf(path: string): string[] {
    const places = new Set<string>();
    let next: string | undefined = resolve(path);
    while (next !== undefined && !places.has(next) && places.size < 40) {
        const at: string = next;
        places.add(at);
        next = undefined;
        const outer = [at];
        while (dirname(outer[0]) !== outer[0]) outer.unshift(dirname(outer[0]));
        for (const place of outer) try {
            if (!lstatSync(place).isSymbolicLink()) continue;
            next = join(resolve(dirname(place),readlinkSync(place)),relative(place,at));
            break;
        } catch { break; } // Nothing is there, or nobody may look.
    }
    try { places.add(realpathSync.native(path)); } catch { /* It is gone. */ }
    return [...places];
}
/** The folder itself, whatever its name. */
function identityOf(folder: string): string | undefined {
    try {
        const {dev,ino} = statSync(folder,{bigint:true});
        return ino === 0n ? undefined : dev + ":" + ino;
    } catch { return undefined; }
}
const within = (outer: string, inner: string) => { const way = relative(outer,inner); return way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way); };
/** Whether one of the two holds the other, or they are the same. */
export function touch(one: string, other: string): boolean {
    const others = placesOf(other);
    return placesOf(one).some(a => others.some(b => within(a,b) || within(b,a)));
}

/** From now on every folder is written down. */
export const beginContainerFolders = () => { store.update(() => undefined); };

/** Call it before a container gets these folders. Throws if it cannot be written down, except where the file is damaged or of a later
 *  version: whoever asks cannot read it then either, and knows nothing. */
export function recordContainerFolders(paths: readonly string[], earlier = false): void {
    try {
        const found = [...new Set(paths.flatMap(placesOf))], identities = [...new Set(paths.flatMap(path => identityOf(path) ?? []))];
        const missing = (folders: readonly string[]) => found.filter(path => !folders.some(outer => within(outer,path)));
        const unknown = (known: readonly string[] = []) => identities.filter(id => !known.includes(id));
        const now = store.read();
        if (!missing(now.folders).length && !unknown(now.known).length && (!earlier || now.earlier)) return;
        store.update(content => {
            for (const path of missing(content.folders)) content.folders = [...content.folders.filter(inner => !within(path,inner)),path];
            content.known = [...content.known ?? [],...unknown(content.known)];
            if (earlier) content.earlier = true;
        });
    } catch (error) {
        if (!(error instanceof CccError) || !["state-unreadable","state-newer"].includes(error.code)) throw error;
    }
}
/** Writes down once what the containers have that were there before the record began. `ask`: undefined if the engine does not answer.
 *  Returns whether it is known. */
export async function recordEarlierContainers(ask: () => Promise<string[] | undefined>): Promise<boolean> {
    if (store.read().earlier) return true;
    const folders = await ask();
    if (folders) recordContainerFolders(folders,true);
    return folders !== undefined;
}

/** Whether a container could write in this folder. Undefined: not as far as anybody knows, but `from` is before the record began. */
export function hadContainer(path: string, from: number): boolean | undefined {
    const {since,folders,known = []} = store.read();
    if (folders.some(folder => touch(folder,path))) return true;
    for (const place of known.length ? placesOf(path) : []) for (let at = place;; at = dirname(at)) {
        const id = identityOf(at);
        if (id !== undefined && known.includes(id)) return true;
        if (dirname(at) === at) break;
    }
    return from < since ? undefined : false;
}
