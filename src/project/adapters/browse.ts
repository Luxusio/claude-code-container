import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Projects } from "../application/projects.js";
import { ProjectError } from "../domain/registry.js";
import { nativeFolders } from "./folders.js";

const most = 500;
/** What is above every drive of Windows. */
const drives = "\\";
/** macOS asks the user before a program looks into these. A list of the home folder must not cause such questions. */
const asks = process.platform === "darwin" ? ["Desktop","Documents","Downloads","Library","Movies","Music","Pictures"] : [];
const guarded = new Set(asks.map(n => join(homedir(),n)));
export interface FolderListing {
    path: string;
    parent?: string;
    entries: {name: string; repository: boolean; /** The project that already has this folder. */ project?: string}[];
    /** There are more folders than this list shows. */
    cut?: true;
}

/** Names of folders only, for choosing one to connect. It reads no file and starts nothing. */
export function browseFolders(projects: ReturnType<Projects["list"]>, wanted = homedir()): FolderListing {
    if (process.platform === "win32" && wanted === drives) {
        const connected = new Map(projects.flatMap(p => p.checkouts.map(c => [c.path,p.id] as const)));
        return {path:drives,entries:[..."CDEFGHIJKLMNOPQRSTUVWXYZAB"].map(letter => letter + ":\\").filter(path => existsSync(path))
            .map(name => ({name,repository:false,...(connected.has(name) ? {project:connected.get(name)} : {})}))};
    }
    if (!isAbsolute(wanted) || wanted.includes("\0")) throw new ProjectError("folder-invalid","Enter the full path of a folder.");
    // The answer names the real folder, so a link that was typed is visible as such.
    const {path} = nativeFolders.canonical(wanted);
    let names: string[];
    try {
        // A link is neither shown nor followed: it could lead anywhere without saying so.
        names = readdirSync(path,{withFileTypes:true}).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name);
    } catch { throw new ProjectError("folder-unreadable","This folder cannot be read."); }
    names.sort((a,b) => a.localeCompare(b,undefined,{numeric:true,sensitivity:"base"}));
    const connected = new Map(projects.flatMap(p => p.checkouts.map(c => [c.path,p.id] as const)));
    const parent = dirname(path);
    return {path,...(parent !== path ? {parent} : process.platform === "win32" ? {parent:drives} : {}),
        entries:names.slice(0,most).map(name => {
            const folder = join(path,name), project = connected.get(folder);
            return {name,repository:!guarded.has(folder) && existsSync(join(folder,".git")),...(project ? {project} : {})};
        }),
        ...(names.length > most ? {cut:true as const} : {})};
}
