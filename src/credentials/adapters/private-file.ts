import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { cccHome } from "../../home-layout.js";

export function ownedDirectory(path: string): boolean {
    const info = lstatSync(path);
    return info.isDirectory() && (!process.getuid || info.uid === process.getuid());
}

/** Reads one JSON file below ~/.ccc without following links. Undefined if it is not a private file of this user. */
export function readProfileJson(file: string, limit = 2 ** 20) {
    if (!ownedDirectory(cccHome())) return undefined;
    for (let parent = dirname(file); parent !== cccHome(); parent = dirname(parent)) {
        if (parent === dirname(parent) || !ownedDirectory(parent)) return undefined;
    }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size > limit || (process.getuid && info.uid !== process.getuid())) return undefined;
        return JSON.parse(readFileSync(fd, "utf8"));
    } finally {
        closeSync(fd);
    }
}
