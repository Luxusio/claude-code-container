import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative } from "node:path";
import { folderMark, isMarked, type FolderMark } from "./container/adapters/folder-mark.js";
import { cccHome, readCccConfig, updateCccConfig } from "./home-layout.js";
import { getProjectId } from "./utils.js";

/** Folders of the computer that the user opened for the container of a project, by the ID that also names the container. */
const setting = "folderAccess";
/** Folders that the user took back while a container still had them. Nobody gets them any more, and CCC tries again.
 *  Apart from the others, because an earlier version would open them again. */
const leaving = "folderAccessLeaving";
export interface AllowedFolder { path: string; readonly?: true; /** When the user allowed it. */ at: number;
    /** Which folder it was, and which one the project. Earlier versions did not write that down. */ mark?: FolderMark; project?: FolderMark }

const all = (name = setting) => {
    const saved = readCccConfig()[name];
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string,unknown> : {};
};
const isAllowed = (value: unknown): value is AllowedFolder => typeof value === "object" && value !== null && typeof (value as AllowedFolder).path === "string";
const foldersOf = (name: string, project: string): AllowedFolder[] => {
    const own = all(name)[getProjectId(project)];
    return Array.isArray(own) ? own.filter(isAllowed) : [];
};
/** Everything that was opened at any time for a project at this path and not taken back. */
export const rememberedFolders = (project: string) => foldersOf(setting,project);
/** What was opened for this very project folder, and not for another one that was at its path before. */
export function allowedFolders(project: string): AllowedFolder[] {
    const own = foldersOf(setting,project);
    if (!own.length) return own;
    if (own.some(f => !f.mark || !f.project)) {
        // What an earlier version wrote down holds for the folders that are there now, and from now on only for those.
        const known = folderMark(project);
        for (const folder of own) if (!folder.mark || !folder.project) {
            const mark = folder.mark ?? folderMark(folder.path), owner = folder.project ?? known;
            if (mark && owner) allowFolder(project,{...folder,mark,project:owner});
        }
        return foldersOf(setting,project).filter(f => !f.project || isMarked(project,f.project));
    }
    return own.filter(f => isMarked(project,f.project!));
}
export const leavingFolders = (project: string) => foldersOf(leaving,project);
/** Whether it is still the folder that the user saw. Something in a container may have put a link to another one in its place. */
export function isSameFolder({path,mark}: Pick<AllowedFolder,"path" | "mark">, project: string) {
    const found = openableFolder(path,project);
    return "path" in found && found.path === path && (!mark || isMarked(path,mark));
}
/** Where a folder of the computer stands in a container. Projects have the same names there. */
export const placeInContainer = (path: string) => "/project/" + getProjectId(path);

/** Takes the folder out of both lists and puts it into one of them, in one step. */
function move(project: string, path: string, to?: {name: string; folder: AllowedFolder}) {
    updateCccConfig(config => {
        for (const name of [setting,leaving]) {
            const {[getProjectId(project)]:_before,...others} = all(name);
            const own = [...foldersOf(name,project).filter(f => f.path !== path),...(to?.name === name ? [to.folder] : [])];
            const next = own.length ? {...others,[getProjectId(project)]:own} : others;
            if (Object.keys(next).length) config[name] = next;
            else delete config[name];
        }
    });
}
export const allowFolder = (project: string, folder: AllowedFolder) => {
    move(project,folder.path,{name:setting,folder:{mark:folderMark(folder.path),project:folderMark(project),...folder}});
};
/** From now on no container gets it. `forgetFolder` follows once none has it any more. */
export function takeFolder(project: string, path: string) {
    const folder = allowedFolders(project).find(f => f.path === path);
    if (folder) move(project,path,{name:leaving,folder});
}
export const forgetFolder = (project: string, path: string) => { move(project,path); };

const holds = (outer: string, inner: string) => { const way = relative(outer,inner); return way === "" || !way.startsWith("..") && !isAbsolute(way); };
/** The real path, or the path itself for a folder that is not there. */
const realOf = (path: string) => { try { return realpathSync.native(path); } catch { return path; } };
/** Whether a container with this folder as its project could write everywhere in the home folder or in the settings of CCC. */
export function tooWideForProject(path: string): boolean {
    const real = realOf(path), settings = realOf(cccHome());
    // CCC makes folders for projects there itself.
    if (["sessions","projects"].some(name => real !== join(settings,name) && holds(join(settings,name),real))) return false;
    return holds(real,realOf(homedir())) || holds(real,settings) || holds(settings,real);
}
/** The real folder behind a path that an agent asks for, or why it cannot be opened at all. */
export function openableFolder(path: string, project: string): {path: string} | {refused: "not-absolute" | "missing" | "too-wide" | "settings" | "own"} {
    if (!isAbsolute(path)) return {refused:"not-absolute"};
    let real: string;
    try {
        real = realpathSync.native(path);
        if (!statSync(real).isDirectory()) return {refused:"missing"};
    } catch { return {refused:"missing"}; }
    // Whoever can write the settings of CCC could allow itself everything else.
    const settings = realOf(cccHome());
    if (parse(real).root === real || holds(real,realOf(homedir()))) return {refused:"too-wide"};
    if (holds(real,settings) || holds(settings,real)) return {refused:"settings"};
    return holds(project,real) ? {refused:"own"} : {path:real};
}
