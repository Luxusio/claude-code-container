import {lstatSync} from "node:fs";
import {basename, dirname} from "node:path";
import {createBelow} from "@ccc/safe-files";

/** A link counts too, wherever it leads. */
export function isThere(path: string): boolean {
    try { lstatSync(path); return true; } catch { return false; }
}
/** Never touches a file that is already there. */
export function writeMiseConfig(path: string, text: string): undefined {
    createBelow(dirname(path), basename(path), text);
    return undefined;
}
