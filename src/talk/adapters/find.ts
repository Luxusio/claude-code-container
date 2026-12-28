import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { openRepository } from "../../git/adapters/repository.js";
import { text } from "../../git/adapters/run.js";

const longest = 20_000, freshMs = 10_000;
/** A folder without Git. What starts with a dot and installed packages are nothing that the user names. */
async function walk(root: string) {
    const found: string[] = [], waiting = [""];
    for (let folder = waiting.shift(); folder !== undefined && found.length < longest; folder = waiting.shift()) {
        const inside = await readdir(join(root,folder),{withFileTypes:true}).catch((): Dirent[] => []);
        for (const e of inside) {
            if (e.name.startsWith(".") || e.name === "node_modules") continue;
            const path = folder ? folder + "/" + e.name : e.name;
            if (e.isDirectory()) waiting.push(path); else if (e.isFile()) found.push(path);
        }
    }
    return found;
}
async function list(root: string) {
    try {
        const all = await text(await openRepository(root),["ls-files","-z","--cached","--others","--exclude-standard"],{limit:32 * 1024 * 1024});
        return [...new Set(all.split("\0").filter(Boolean))];
    } catch { return walk(root); }
}
/** The same files as a program names them that works in `folder`. Those beside it are there too. */
export function seenFrom(root: string, folder: string, paths: readonly string[]) {
    const way = relative(root,folder).split(sep).filter(Boolean);
    return way.length === 0 ? [...paths] : paths.map(path => {
        const parts = path.split("/");
        let same = 0;
        while (same < way.length && same < parts.length - 1 && parts[same] === way[same]) same++;
        return [...way.slice(same).map(() => ".."),...parts.slice(same)].join("/");
    });
}
/** The names of a project are asked for with every letter, so they are read once in a while only. */
export function projectFiles(now = Date.now) {
    let kept: {root: string; at: number; paths: Promise<string[]>} | undefined;
    return (root: string) => {
        if (kept?.root !== root || now() - kept.at > freshMs) kept = {root,at:now(),paths:list(root)};
        return kept.paths;
    };
}
