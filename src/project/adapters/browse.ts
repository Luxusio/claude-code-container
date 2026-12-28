import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Projects } from "../application/projects.js";
import { ProjectError } from "../domain/registry.js";
import { nativeFolders } from "./folders.js";

const most = 500;
/** What is above every drive of Windows. */
const drives = "\\";
/** macOS asks the user before a program looks into these. A list of the home folder must not cause such questions. */
const asks = process.platform === "darwin" ? ["Desktop","Documents","Downloads","Library","Movies","Music","Pictures"] : [];
const guarded = new Set(asks.map(n => join(homedir(),n)));
const silent = () => new ProjectError("folder-unreadable","This folder does not answer. Check the connection to its drive.");
export interface FolderListing {
    path: string;
    parent?: string;
    entries: {name: string; repository: boolean; /** The project that already has this folder. */ project?: string}[];
    /** There are more folders than this list shows. */
    cut?: true;
}

const late = Symbol("late");
/** Questions to the file system without an answer yet, and those that somebody stopped waiting for. Each of these occupies
 *  one of the few threads that all file access shares. */
const asked = new Map<string,Promise<unknown>>(), stuck = new Set<string>();
/** A network drive whose computer is gone answers after many seconds. Nobody waits that long, and it is asked once at a time. */
async function soon<T>(question: string, ask: () => Promise<T>, milliseconds: number): Promise<T | typeof late> {
    let answer = asked.get(question) as Promise<T> | undefined;
    if (!answer) {
        asked.set(question,answer = ask());
        const settled = () => { asked.delete(question); stuck.delete(question); };
        answer.then(settled,settled);
    }
    const stop = new AbortController();
    try {
        const found = await Promise.race([answer,delay(milliseconds,late,{signal:stop.signal})]);
        if (found === late && asked.has(question)) stuck.add(question);
        return found;
    } finally { stop.abort(); }
}
const exists = (path: string, milliseconds: number) => soon("exists " + path,() => access(path).then(() => true,() => false),milliseconds);
/** The other threads stay free for the rest of CCC. */
const mostStuck = 2;
const patience = 10000;

async function listDrives(connected: Map<string,string>): Promise<FolderListing> {
    const names: string[] = [];
    let cut = false;
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZAB") {
        const name = letter + ":\\";
        // A letter without a drive is known at once. One that does not answer has a drive, and opening it tells what is wrong.
        if (stuck.has("exists " + name)) names.push(name);
        else if (stuck.size >= mostStuck) cut = true;
        else if (await exists(name,1000)) names.push(name);
    }
    return {path:drives,entries:names.map(name => ({name,repository:false,...(connected.has(name) ? {project:connected.get(name)} : {})})),...(cut ? {cut:true as const} : {})};
}

/** Names of folders only, for choosing one to connect. It reads no file and starts nothing. */
export async function browseFolders(projects: ReturnType<Projects["list"]>, wanted = homedir()): Promise<FolderListing> {
    const connected = new Map(projects.flatMap(p => p.checkouts.map(c => [c.path,p.id] as const)));
    if (process.platform === "win32" && wanted === drives) return listDrives(connected);
    if (!isAbsolute(wanted) || wanted.includes("\0")) throw new ProjectError("folder-invalid","Enter the full path of a folder.");
    // What follows waits for the folder without a limit, so it has to answer once before.
    if (await soon("stat " + wanted,() => stat(wanted).catch(() => {}),patience) === late) throw silent();
    // The answer names the real folder, so a link that was typed is visible as such.
    const {path} = nativeFolders.canonical(wanted);
    const found = await soon("list " + path,() => readdir(path,{withFileTypes:true}),patience).catch(() => { throw new ProjectError("folder-unreadable","This folder cannot be read."); });
    if (found === late) throw silent();
    // A link is neither shown nor followed: it could lead anywhere without saying so.
    const names = found.filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name);
    names.sort((a,b) => a.localeCompare(b,undefined,{numeric:true,sensitivity:"base"}));
    const parent = dirname(path), entries: FolderListing["entries"] = [];
    // The names matter. Whether each is a repository is only told as long as the folder answers quickly.
    const end = Date.now() + 2000;
    for (const name of names.slice(0,most)) {
        const folder = join(path,name), project = connected.get(folder), left = end - Date.now();
        const repository = !guarded.has(folder) && left > 0 && stuck.size < mostStuck && await exists(join(folder,".git"),left) === true;
        entries.push({name,repository,...(project ? {project} : {})});
    }
    return {path,...(parent !== path ? {parent} : process.platform === "win32" ? {parent:drives} : {}),entries,...(names.length > most ? {cut:true as const} : {})};
}
