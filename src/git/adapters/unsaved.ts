import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { blocked, names } from "./plan.js";
import type { Repository } from "./repository.js";
import { maybe, text } from "./run.js";

const split = (raw: string) => raw.split("\0").map(name => name.replace(/^\n/,"")).filter(Boolean);
const large = {limit:1024 * 1024 * 1024,timeout:60000};

/** Files that Git writes when it goes from one commit to another. */
export async function written(repo: Repository, from: string, to: string, env?: NodeJS.ProcessEnv) {
    const base = from || (await maybe(repo.cwd,["hash-object","-t","tree","--stdin"],{input:""}))!;
    return split(await text(repo.cwd,["diff-tree","-r","-z","--name-only","--no-renames","--diff-filter=d","--no-ext-diff","--end-of-options",base,to],{...large,env}));
}
/** Files that single commits add, although a later one may delete them again. */
export const added = async (repo: Repository, range: string[]) =>
    split(await text(repo.cwd,["log","--format=","--name-only","-z","--no-renames","--diff-filter=A","--no-ext-diff",...range,"--"],large));
/** Files of a commit that are not in the index. Going back to that commit writes them again. */
export const absent = async (repo: Repository, commit: string) =>
    split(await text(repo.cwd,["diff-index","--cached","-z","--name-only","--no-renames","--diff-filter=D","--no-ext-diff",commit,"--"],large));
export const contents = async (repo: Repository, commit: string) => split(await text(repo.cwd,["ls-tree","-r","-z","--name-only",commit],large));

/**
 * Files on disk that would be replaced by `paths` although Git has no copy of them. Git refuses this for new files,
 * but not for ignored ones, and only a few commands have an option against it.
 */
async function replaced(repo: Repository, paths: string[]) {
    if (!paths.length) return [];
    const [index,loose] = await Promise.all([text(repo.cwd,["ls-files","-z"],large),maybe(repo.cwd,["config","--type=bool","core.ignorecase"])]);
    // On such a disk another spelling of a name is the same file.
    const key = (name: string) => loose === "true" ? name.normalize("NFC").toLowerCase() : name;
    const tracked = new Set(split(index).map(key)), kinds = new Map<string,Promise<"folder" | "file" | undefined>>(), found = new Set<string>(), folders = new Set<string>();
    const kind = (path: string) => {
        const known = kinds.get(path) ?? lstat(join(repo.cwd,path)).then(s => s.isDirectory() ? "folder" as const : "file" as const,() => undefined);
        kinds.set(path,known);
        return known;
    };
    for (const path of new Set(paths)) if (!tracked.has(key(path))) {
        const parents: string[] = [];
        for (let at = dirname(path); at !== "."; at = dirname(at)) parents.unshift(at);
        let open = true;
        for (const parent of parents) {
            const is = await kind(parent);
            if (is === "folder") continue;
            // A file here has to make room for a folder.
            if (is === "file" && !tracked.has(key(parent))) found.add(parent);
            open = false;
            break;
        }
        const is = open ? await kind(path) : undefined;
        if (is === "file") found.add(path); else if (is === "folder") folders.add(path);
    }
    for (const folder of folders) for (const path of split(await text(repo.cwd,["ls-files","--others","-z","--",folder],large))) found.add(path);
    return [...found].sort();
}
/** Stops a change that would destroy the only copy of a file. */
export async function protect(repo: Repository, paths: string[]) {
    const files = await replaced(repo,paths);
    return files.length ? blocked("overwrites","Git에 저장되지 않은 파일을 덮어쓰게 됩니다. 먼저 다른 곳으로 옮기거나 이름을 바꾸세요: " + names(files)) : undefined;
}
