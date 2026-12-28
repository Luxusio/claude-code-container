import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readBelow, replaceBelow } from "@ccc/safe-files";
import { RepositoryError } from "../domain/index.js";
import { line } from "../../git/adapters/files.js";
import { namedPlace } from "../../real-path.js";

/** Finds out whether another program keeps this folder: Windows then refuses to give it another name. It has its own name again afterwards. */
export async function tryMove(path: string, rename: (from: string, to: string) => void = renameSync) {
    const aside = join(dirname(path),".ccc-removing-" + randomUUID().slice(0,8));
    try { rename(path,aside); } catch { throw new RepositoryError("files-open","Another program uses this folder or a file in it."); }
    // A virus scanner opens a folder just because its name is new.
    for (let tries = 1;; tries++) {
        try { rename(aside,path); return; }
        catch {
            if (tries === 40) throw new RepositoryError("files-open","Another program uses this folder. It is complete, but has another name now: " + aside
                + ". Close the program and rename the folder back to " + path + ".",{left:[aside]});
            await delay(100);
        }
    }
}
/** Gives a copy its name back that a server ended in the middle of `tryMove`. Answers whether there was one. */
export function movedBack(path: string) {
    const parent = dirname(path);
    for (const name of existsSync(parent) ? readdirSync(parent) : []) if (name.startsWith(".ccc-removing-")) {
        const aside = join(parent,name);
        try {
            const directory = namedPlace(path,line(join(aside,".git")).replace(/^gitdir: /,""));
            if (resolve(directory,line(join(directory,"gitdir"))) !== join(path,".git")) continue;
            renameSync(aside,path);
            return true;
        } catch { /* Not one of these copies, or in use. */ }
    }
    return false;
}
/**
 * Git on a Mac starts a relative link at the folder with the syllables of its name put together, and compares the text of the whole path with the place
 * of the repository. Answers with a function that puts the link back.
 */
export function wholeLink(path: string): () => void {
    // The files of a project can change at any moment, so only the link itself is replaced, never what something in its place leads to.
    const before = readBelow(path,".git",4096), to = before.toString().trim().replace(/^gitdir: /,"");
    if (isAbsolute(to)) return () => undefined;
    replaceBelow(path,".git","gitdir: " + resolve(path,to) + "\n");
    return () => { if (lstatSync(join(path,".git"),{throwIfNoEntry:false})) replaceBelow(path,".git",before); };
}
