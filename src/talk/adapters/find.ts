import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { withinSlowly } from "@ccc/safe-files";
import { openRepository } from "../../git/adapters/repository.js";
import { text } from "../../git/adapters/run.js";

const longest = 20_000, freshMs = 10_000;
/** A folder without Git. What starts with a dot and installed packages are nothing that the user names. */
async function walk(root: string) {
    const found: string[] = [], waiting = [""];
    for (let folder = waiting.shift(); folder !== undefined && found.length < longest; folder = waiting.shift()) {
        const inside = await withinSlowly(root,folder,async held => {
            const names = await readdir(held.at,{withFileTypes:true});
            held.verify();
            return names;
        }).catch((): Dirent[] => []);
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
/** The names of a project are asked for with every letter, so they are read once in a while only. */
export function projectFiles(now = Date.now) {
    let kept: {root: string; at: number; paths: Promise<string[]>} | undefined;
    return (root: string) => {
        if (kept?.root !== root || now() - kept.at > freshMs) kept = {root,at:now(),paths:list(root)};
        return kept.paths;
    };
}
