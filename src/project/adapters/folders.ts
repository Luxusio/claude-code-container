import { mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ProjectError, type FolderIdentity } from "../domain/registry.js";
import type { Folders } from "../ports/store.js";

/** One spelling per folder. macOS opens a name in other letter case or Unicode form too, and Git answers with its own form. */
export const realPath = (path: string) => process.platform === "darwin" ? realpathSync.native(path) : realpathSync(path);
function observe(path: string): FolderIdentity | undefined {
    try {
        // A path that has become a link no longer names the registered directory.
        if (realpathSync(path) !== path) return undefined;
        const stat = statSync(path,{bigint:true});
        return stat.isDirectory() ? {device:String(stat.dev),inode:String(stat.ino),born:String(stat.birthtimeNs)} : undefined;
    } catch { return undefined; }
}
/** In the open and not below ~/.ccc: what an agent writes there is the user's. */
export const looseFolders = () => join(homedir(),"ccc-sessions");
export const nativeFolders: Folders = {
    observe,
    fresh(at) {
        const day = new Date(at), two = (n: number) => String(n).padStart(2,"0"), name = [day.getFullYear(),two(day.getMonth() + 1),two(day.getDate())].join("-");
        mkdirSync(looseFolders(),{recursive:true});
        for (let i = 1; ; i++) {
            const path = join(looseFolders(),i === 1 ? name : name + "-" + i);
            // Fails if anything has this name, so nobody gets the folder of someone else.
            try { mkdirSync(path); return path; }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        }
    },
    empty(path) { try { return !readdirSync(path).length; } catch { return false; } },
    canonical(path) {
        if (!isAbsolute(path) || path.includes("\0")) throw new ProjectError("folder-invalid","Enter the full path of a folder.");
        let real: string;
        try { real = realPath(path); }
        catch { throw new ProjectError("folder-missing","The folder does not exist."); }
        const identity = observe(real);
        if (!identity) throw new ProjectError("folder-invalid","Select a folder.");
        return {path:real,name:basename(real) || real,identity};
    },
    within(root, folder) {
        const outside = () => new ProjectError("folder-outside","Select a folder inside the project.");
        if (isAbsolute(folder) || folder.includes("\0")) throw outside();
        let real: string;
        try { real = realpathSync(resolve(root,folder)); }
        catch { throw new ProjectError("folder-missing","The folder does not exist."); }
        const path = relative(root,real);
        if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) throw outside();
        if (!statSync(real).isDirectory()) throw new ProjectError("folder-invalid","Select a folder.");
        return real;
    },
};
