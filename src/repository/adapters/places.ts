import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { setTimeout } from "node:timers/promises";
import { cccHome } from "../../home-layout.js";
import { nativeFolders, realPath } from "../../project/adapters/folders.js";
import { enclosingGitWorkingTree, getWorkspacePath, validateBranchName } from "../../worktree.js";
import { RepositoryError } from "../domain/index.js";
import type { Places } from "../ports/index.js";

/** Survives the deletion of run/ and holds only what CCC cloned. */
export const originalsDirectory = () => join(cccHome(),"repositories");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
/** Git on macOS creates files under the composed form of their name, whatever form it was given. */
export const composed = (name: string) => process.platform === "darwin" ? name.normalize("NFC") : name;
/** Git answers with real paths, so a plan needs them too. Works for a folder that does not exist yet. */
function resolved(path: string): string {
    try { return realPath(path); } catch { return dirname(path) === path ? path : join(resolved(dirname(path)),basename(path)); }
}
const exists = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };

const wholeMark = ".whole";
/** On Windows a scanner or an index opens new files for a moment, and their folder cannot be renamed meanwhile. */
async function rename(from: string, to: string) {
    for (let attempt = 1; ; attempt++) {
        try { return renameSync(from,to); }
        catch (error) {
            if (!["EPERM","EACCES","EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            if (attempt === 10) throw new RepositoryError("files-open","Another program uses the new folder " + from + ". It is complete. Close that program, then try again.",{path:from});
            await setTimeout(attempt * 100);
        }
    }
}

export const nativePlaces: Places = {
    exists,
    digest,
    canonical:path => nativeFolders.canonical(path).path,
    identity:path => nativeFolders.observe(path),
    below:(folder, path) => path.startsWith(folder.endsWith(sep) ? folder : folder + sep),
    // The same neighbour folder that `ccc @branch` uses. A bare or submodule Git directory is no place for files,
    // and beside a nested repository they would show up as new files of the outer one.
    beside(common, branch) {
        const source = basename(common) === ".git" ? dirname(common) : undefined;
        const beside = source && enclosingGitWorkingTree(dirname(source)) === null;
        const path = getWorkspacePath(beside ? source : join(resolved(originalsDirectory()),"worktrees-" + digest(common).slice(0,12),basename(source ?? common).replace(/\.git$/,"")),branch);
        return join(dirname(path),composed(basename(path)));
    },
    branchName(name) {
        try {
            if (name === "HEAD" || name.split("/").some(p => p.startsWith(".") || p.endsWith(".lock"))) throw new Error();
            // Git on macOS stores names in composed form. The plan must hold the name that Git will answer with.
            return validateBranchName(name.normalize("NFC"));
        } catch { throw new RepositoryError("branch-invalid","This branch name is not valid in Git. Use letters, numbers, / and -."); }
    },
    original:(key, name) => join(originalsDirectory(),digest(key).slice(0,12),name),
    async publish(directory, fill) {
        const parent = dirname(directory);
        mkdirSync(parent,{recursive:true,mode:0o700});
        const remove = (name: string) => rmSync(join(parent,name),{recursive:true,force:true,maxRetries:3});
        // A whole one that could not get its name is used again. The mark is beside it, because Git would show it inside.
        const earlier = readdirSync(parent).filter(name => name.startsWith(".partial-"));
        const whole = earlier.find(name => name.endsWith(wholeMark) && earlier.includes(name.slice(0,-wholeMark.length)))?.slice(0,-wholeMark.length);
        for (const name of earlier) if (whole === undefined || !name.startsWith(whole)) remove(name);
        const name = whole ?? ".partial-" + randomUUID();
        if (whole === undefined) {
            try { await fill(join(parent,name)); } catch (error) { remove(name); throw error; }
            writeFileSync(join(parent,name + wholeMark),"");
        }
        await rename(join(parent,name),directory);
        remove(name + wholeMark);
    },
};
