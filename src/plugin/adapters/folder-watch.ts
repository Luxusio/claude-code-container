import { watch, type FSWatcher } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isPrivateFolder, limits } from "../domain/index.js";
import { isLeftOut } from "./copies.js";

/** Changes whenever a file that counts was written, added or removed. Reads no contents: the system sets the change time of every write, and nobody can set it back. */
async function stateOf(root: string): Promise<string> {
    const lines: string[] = [];
    async function walk(directory: string, inside: string): Promise<void> {
        const entries = await readdir(directory,{withFileTypes:true}).catch((error: NodeJS.ErrnoException) => { lines.push(inside + " " + error.code); return []; });
        for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : 1)) {
            // Such a folder cannot be copied anyway.
            if (lines.length > limits.files * 2) return;
            const path = inside + entry.name, full = join(directory,entry.name);
            if (isLeftOut(path) || entry.isDirectory() && isPrivateFolder(path)) continue;
            if (entry.isDirectory()) { await walk(full,path + "/"); continue; }
            const found = await lstat(full,{bigint:true}).catch(() => undefined);
            lines.push(path + " " + (found ? [found.ino,found.size,found.mtimeNs,found.ctimeNs].join(" ") : "gone"));
        }
    }
    await walk(root,"");
    return lines.join("\n");
}

type Watch = (path: string, heard: () => void) => Pick<FSWatcher,"close">;
const events: Watch = (path,heard) => watch(path,{recursive:true},(_event,name) => { if (!name || !isLeftOut(name.replaceAll("\\","/"))) heard(); }).on("error",heard);
interface Followed { path: string; watcher?: Pick<FSWatcher,"close">; timer?: NodeJS.Timeout; /** What was told last, and what was found last. */ told?: string; seen?: string; looking?: true; heard?: true }

/** Tells that a connected folder changed, once things are quiet. What changed is decided by reading it.
 *  The system loses events when it is busy, so an event only makes the next look come sooner. A look every `pause` milliseconds finds the rest. */
export function folderWatches(changed: (plugin: string) => void, {quiet = 250,pause = 2000,watcher = events}: {quiet?: number; pause?: number; watcher?: Watch} = {}) {
    let ended = false;
    const active = new Map<string,Followed>();
    function stop(plugin: string) {
        const entry = active.get(plugin);
        active.delete(plugin);
        clearTimeout(entry?.timer);
        entry?.watcher?.close();
    }
    /** `settled`: nothing was heard for a while, so what is found now is complete. */
    function later(plugin: string, entry: Followed, time: number, settled = false) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => void look(plugin,entry,settled),time);
        entry.timer.unref();
    }
    async function look(plugin: string, entry: Followed, settled: boolean) {
        const began = performance.now();
        entry.looking = true;
        entry.heard = undefined;
        const found = await stateOf(entry.path), time = performance.now() - began;
        entry.looking = undefined;
        if (active.get(plugin) !== entry) return;
        if (entry.heard) return later(plugin,entry,quiet,true);
        const complete = settled || found === entry.seen, isNew = found !== entry.told;
        entry.seen = found;
        // Somebody may still be writing.
        if (isNew && !complete) return later(plugin,entry,quiet);
        // A large folder or a busy computer gets longer pauses, so that looking never takes more than a small part of the time.
        later(plugin,entry,Math.max(pause,time * 50));
        if (!isNew) return;
        entry.told = found;
        changed(plugin);
    }
    function follow(plugin: string, path: string | undefined) {
        if (active.get(plugin)?.path === path && path !== undefined) return;
        stop(plugin);
        if (path === undefined || ended) return;
        const entry: Followed = {path};
        active.set(plugin,entry);
        // Without events, for example because the folder is gone, the looks still find what happens to it.
        try { entry.watcher = watcher(path,() => { if (entry.looking) entry.heard = true; else if (active.get(plugin) === entry) later(plugin,entry,quiet,true); }); } catch { /* see above */ }
        // It may have changed while nobody watched.
        later(plugin,entry,quiet,true);
    }
    return {follow,end() { ended = true; for (const plugin of [...active.keys()]) stop(plugin); }};
}
