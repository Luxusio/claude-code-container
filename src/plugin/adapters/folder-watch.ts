import { watch, type FSWatcher } from "node:fs";

/** Tells that a connected folder changed, once things are quiet. What changed is decided by reading it. */
export function folderWatches(changed: (extension: string) => void, failed: (extension: string) => void, quiet = 250) {
    let ended = false;
    const active = new Map<string,{path: string; watcher: FSWatcher; timer?: NodeJS.Timeout}>();
    function stop(extension: string) {
        const entry = active.get(extension);
        active.delete(extension);
        clearTimeout(entry?.timer);
        entry?.watcher.close();
    }
    function follow(extension: string, path: string | undefined) {
        if (active.get(extension)?.path === path && path !== undefined) return;
        stop(extension);
        if (path === undefined || ended) return;
        try {
            const watcher = watch(path,{recursive:true},(_event,name) => {
                if (name && /(^|[\\/])\.git([\\/]|$)/.test(name)) return;
                clearTimeout(entry.timer);
                entry.timer = setTimeout(() => changed(extension),quiet);
            });
            const entry: {path: string; watcher: FSWatcher; timer?: NodeJS.Timeout} = {path,watcher};
            watcher.on("error",() => { stop(extension); failed(extension); });
            // It may have changed while nobody watched.
            entry.timer = setTimeout(() => changed(extension),quiet);
            active.set(extension,entry);
        } catch { failed(extension); }
    }
    return {follow,end() { ended = true; for (const extension of [...active.keys()]) stop(extension); }};
}
