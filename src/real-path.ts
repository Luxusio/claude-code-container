import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolve, toNamespacedPath, win32 } from "node:path";

const windows = process.platform === "win32";
/** Whether a plain path can lead to another computer. */
export const hasShares = windows;
const capital = (path: string) => /^[a-z]:/.test(path) ? path[0].toUpperCase() + path.slice(1) : path;

/** The real folder of a path, in one spelling. macOS and Windows open a name in other letter case too, and Git answers with its own form.
 *  Containers, conversations and saved projects are found by this text, so every path that comes from outside goes through here. */
export function realPath(path: string): string {
    if (process.platform !== "darwin" && !windows) return realpathSync(path);
    const real = realpathSync.native(path);
    // A drive that stands for a network folder keeps its letter, as the user knows it.
    return windows && real.startsWith("\\\\") && !path.startsWith("\\\\") ? capital(realpathSync(path)) : capital(real);
}
/** The same without waiting for a slow disk or a network folder. */
export async function realPathAsync(path: string): Promise<string> {
    // This one asks the system, as `realpathSync.native` does.
    const real = await realpath(path);
    if (!windows) return real;
    return real.startsWith("\\\\") && !path.startsWith("\\\\") ? realPath(path) : capital(real);
}
/** Windows has a second way to write a full path, `\\?\C:\x` or `\\?\UNC\server\share`. */
const usual = (path: string) => path.replace(/^[\\/]{2}\?[\\/](?:UNC(?=[\\/])|(?=[a-z]:))/i,(start: string) => /UNC$/i.test(start) ? "\\" : "");
const share = /^[\\/]{2}(?!wsl(?:\$|\.localhost)[\\/]\w)/i, rootOf = (path: string) => win32.parse(win32.resolve(path)).root.toLowerCase();
/** Whether a path that stands in `folder` leads to another computer than the folder itself. Windows turns to that computer at the first look, so only
 *  the text tells, before anything opens the path. The files of WSL are on this computer. */
export const isElsewhere = (path: string, folder: string, onWindows = windows) => onWindows && share.test(usual(path)) && rootOf(usual(path)) !== rootOf(usual(folder));
/** The place that a file in `folder` names, for the working tree at `tree` if it is a file of Git. One on another computer counts as missing. */
export function namedPlace(folder: string, name: string, tree = folder): string {
    if (isElsewhere(name,tree)) throw Object.assign(new Error("This path leads to another computer: " + name),{code:"ENOENT"});
    return resolve(folder,name);
}

/** Whether both name the same place without following a link. */
export const sameSpelling = (a: string, b: string) => windows ? toNamespacedPath(a).toLowerCase() === toNamespacedPath(b).toLowerCase() : a === b;

/** The folder in which a command was typed. A shell of Windows keeps what the user wrote after `cd`, in any letter case.
 *  A link stays the link that it is. */
export function typedPlace(path: string): string {
    if (!windows) return path;
    try {
        const real = realPath(path);
        return sameSpelling(real,path) ? real : capital(path);
    } catch { return capital(path); }
}
