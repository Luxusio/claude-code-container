import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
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
        for (const name of readdirSync(parent)) if (/^\.partial-/.test(name)) rmSync(join(parent,name),{recursive:true,force:true,maxRetries:3});
        const partial = join(parent,".partial-" + randomUUID());
        try {
            const result = await fill(partial);
            renameSync(partial,directory);
            return result;
        } catch (error) { rmSync(partial,{recursive:true,force:true,maxRetries:3}); throw error; }
    },
};
