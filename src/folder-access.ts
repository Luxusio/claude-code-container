import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse, relative } from "node:path";
import { cccHome, readCccConfig, updateCccConfig } from "./home-layout.js";
import { getProjectId } from "./utils.js";

/** Folders of the computer that the user opened for the container of a project, by the ID that also names the container. */
const setting = "folderAccess";
export interface AllowedFolder { path: string; readonly?: true; /** When the user allowed it. */ at: number }

const all = () => {
    const saved = readCccConfig()[setting];
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string,unknown> : {};
};
const isAllowed = (value: unknown): value is AllowedFolder => typeof value === "object" && value !== null && typeof (value as AllowedFolder).path === "string";
export const allowedFolders = (project: string): AllowedFolder[] => {
    const own = all()[getProjectId(project)];
    return Array.isArray(own) ? own.filter(isAllowed) : [];
};
/** Whether it is still the folder that the user saw. Something in a container may have put a link to another one in its place. */
export function isSameFolder(path: string, project: string) {
    const found = openableFolder(path,project);
    return "path" in found && found.path === path;
}
/** Where a folder of the computer stands in a container. Projects have the same names there. */
export const placeInContainer = (path: string) => "/project/" + getProjectId(path);

function save(project: string, folders: AllowedFolder[]) {
    updateCccConfig(config => {
        const {[getProjectId(project)]:_before,...others} = all(), next = folders.length ? {...others,[getProjectId(project)]:folders} : others;
        if (Object.keys(next).length) config[setting] = next;
        else delete config[setting];
    });
}
export const allowFolder = (project: string, folder: AllowedFolder) => save(project,[...allowedFolders(project).filter(f => f.path !== folder.path),folder]);
export const takeFolder = (project: string, path: string) => save(project,allowedFolders(project).filter(f => f.path !== path));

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
