import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { ProjectError } from "../domain/registry.js";

/** REMOVE AT THE MERGE with claude/ccc-ux, which has the real `folderBrowse`. Only so that the page can be tried here. */
export function browseStandin(path = homedir()) {
    if (!isAbsolute(path)) throw new ProjectError("folder-invalid","Enter the full path of a folder.");
    let entries;
    try { path = realpathSync(path); }
    catch { throw new ProjectError("folder-missing","The folder does not exist."); }
    try { entries = readdirSync(path,{withFileTypes:true}); }
    catch { throw new ProjectError("folder-unreadable","This folder cannot be read."); }
    const folders = entries.filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name).sort((a,b) => a.localeCompare(b));
    return {path,...(dirname(path) === path ? {} : {parent:dirname(path)}),...(folders.length > 500 ? {cut:true} : {}),
        entries:folders.slice(0,500).map(name => ({name,repository:existsSync(join(path,name,".git"))}))};
}
