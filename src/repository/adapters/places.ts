import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { cccHome } from "../../home-layout.js";
import { nativeFolders } from "../../project/adapters/folders.js";
import { getWorkspacePath, validateBranchName } from "../../worktree.js";
import { RepositoryError } from "../domain/index.js";
import type { Places } from "../ports/index.js";

/** Survives the deletion of run/ and holds only what CCC cloned. */
export const originalsDirectory = () => join(cccHome(),"repositories");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const exists = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };

export const nativePlaces: Places = {
    exists,
    digest,
    canonical:path => nativeFolders.canonical(path).path,
    identity:path => nativeFolders.observe(path),
    // The same neighbour folder that `ccc @branch` uses. A bare or submodule Git directory is no place for files.
    beside(common, branch) {
        const source = basename(common) === ".git" ? dirname(common) : join(originalsDirectory(),"worktrees-" + digest(common).slice(0,12),basename(common).replace(/\.git$/,""));
        return getWorkspacePath(source,branch);
    },
    branchName(name) {
        try {
            if (name === "HEAD" || name.split("/").some(p => p.startsWith(".") || p.endsWith(".lock"))) throw new Error();
            return validateBranchName(name);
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
