import { watch, type FSWatcher } from "node:fs";

/** Tells that a connected folder changed, once things are quiet. What changed is decided by reading it. */
export function folderWatches(changed: (plugin: string) => void, failed: (plugin: string) => void, quiet = 250) {
    let ended = false;
    const active = new Map<string,{path: string; watcher: FSWatcher; timer?: NodeJS.Timeout}>();
    function stop(plugin: string) {
        const entry = active.get(plugin);
        active.delete(plugin);
        clearTimeout(entry?.timer);
        entry?.watcher.close();
    }
    function follow(plugin: string, path: string | undefined) {
        if (active.get(plugin)?.path === path && path !== undefined) return;
        stop(plugin);
        if (path === undefined || ended) return;
        try {
            const watcher = watch(path,{recursive:true},(_event,name) => {
                if (name && /(^|[\\/])\.git([\\/]|$)/.test(name)) return;
                clearTimeout(entry.timer);
                entry.timer = setTimeout(() => changed(plugin),quiet);
            });
            const entry: {path: string; watcher: FSWatcher; timer?: NodeJS.Timeout} = {path,watcher};
            watcher.on("error",() => { stop(plugin); failed(plugin); });
            // It may have changed while nobody watched.
            entry.timer = setTimeout(() => changed(plugin),quiet);
            active.set(plugin,entry);
        } catch { failed(plugin); }
    }
    return {follow,end() { ended = true; for (const plugin of [...active.keys()]) stop(plugin); }};
}
