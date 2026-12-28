import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

// What the compositions of this feature hand to its application as ports.

export const isThere = (path: string) => existsSync(path);
export const namesIn = (folder: string) => readdirSync(folder);
/** Whether nothing is at a path, or only a folder without anything in it. Then nothing there can be damaged or lost. */
export function isMissingOrEmpty(path: string): boolean {
    const found = lstatSync(path, { throwIfNoEntry: false });
    return found === undefined || found.isDirectory() && readdirSync(path).length === 0;
}
export const makeFolder = (path: string): undefined => { mkdirSync(path); };
export const makeFolderAround = (path: string): undefined => { mkdirSync(dirname(path), { recursive: true }); };
export const removeEmptyFolder = (path: string): undefined => { rmdirSync(path); };
export const removeLink = (path: string): undefined => { unlinkSync(path); };
export const removeTree = (path: string): undefined => { rmSync(path, { recursive: true, force: true }); };
export const move = (from: string, to: string): undefined => { renameSync(from, to); };
export const read = (path: string) => readFileSync(path);
export const linksWithFile = (checkout: string) => lstatSync(join(checkout, ".git")).isFile();
