import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse, relative } from "node:path";
import { cccHome, readCccConfig, updateCccConfig } from "./home-layout.js";
import { getProjectId } from "./utils.js";

/** Folders of the computer that the user opened for the container of a project, by the ID that also names the container. */
const setting = "folderAccess";
/** Folders that the user took back while a container still had them. Nobody gets them any more, and CCC tries again.
 *  Apart from the others, because an earlier version would open them again. */
const leaving = "folderAccessLeaving";
export interface AllowedFolder { path: string; readonly?: true; /** When the user allowed it. */ at: number }

const all = (name = setting) => {
    const saved = readCccConfig()[name];
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string,unknown> : {};
};
const isAllowed = (value: unknown): value is AllowedFolder => typeof value === "object" && value !== null && typeof (value as AllowedFolder).path === "string";
const foldersOf = (name: string, project: string): AllowedFolder[] => {
    const own = all(name)[getProjectId(project)];
    return Array.isArray(own) ? own.filter(isAllowed) : [];
};
export const allowedFolders = (project: string) => foldersOf(setting,project);
export const leavingFolders = (project: string) => foldersOf(leaving,project);
/** Whether it is still the folder that the user saw. Something in a container may have put a link to another one in its place. */
export function isSameFolder(path: string, project: string) {
    const found = openableFolder(path,project);
    return "path" in found && found.path === path;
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
export const allowFolder = (project: string, folder: AllowedFolder) => { move(project,folder.path,{name:setting,folder}); };
/** From now on no container gets it. `forgetFolder` follows once none has it any more. */
export function takeFolder(project: string, path: string) {
    const folder = allowedFolders(project).find(f => f.path === path);
    if (folder) move(project,path,{name:leaving,folder});
}
export const forgetFolder = (project: string, path: string) => { move(project,path); };

const holds = (outer: string, inner: string) => { const way = relative(outer,inner); return way === "" || !way.startsWith("..") && !isAbsolute(way); };
/** The real folder behind a path that an agent asks for, or why it cannot be opened at all. */
export function openableFolder(path: string, project: string): {path: string} | {refused: "not-absolute" | "missing" | "too-wide" | "settings" | "own"} {
    if (!isAbsolute(path)) return {refused:"not-absolute"};
    let real: string;
    try {
        real = realpathSync.native(path);
        if (!statSync(real).isDirectory()) return {refused:"missing"};
    } catch { return {refused:"missing"}; }
    // Whoever can write the settings of CCC could allow itself everything else.
    let settings = cccHome();
    try { settings = realpathSync.native(settings); } catch { /* not made yet */ }
    if (parse(real).root === real || holds(real,homedir())) return {refused:"too-wide"};
    if (holds(real,settings) || holds(settings,real)) return {refused:"settings"};
    return holds(project,real) ? {refused:"own"} : {path:real};
}
