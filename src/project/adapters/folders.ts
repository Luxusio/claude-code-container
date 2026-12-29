import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ProjectError, type FolderIdentity } from "../domain/registry.js";
import type { Folders } from "../ports/store.js";
import { drives } from "./drives.js";
import { workFolders } from "../../home-layout.js";
import { realPath, sameSpelling } from "../../real-path.js";

export { realPath };
const realPathOr = (path: string) => { try { return realPath(path); } catch { return path; } };
function observe(path: string): FolderIdentity | undefined {
    if (drives.isAway(path)) return undefined;
    try {
        // A path that has become a link no longer names the registered directory.
        if (!sameSpelling(realpathSync(path),path)) return undefined;
        const stat = statSync(path,{bigint:true});
        return stat.isDirectory() ? {device:String(stat.dev),inode:String(stat.ino),born:String(stat.birthtimeNs)} : undefined;
    } catch { return undefined; }
}
/** Below ~/.ccc like everything that CCC makes, but the content is the user's: CCC never deletes or empties these two. Folders of
 *  earlier versions stay in ~/ccc-sessions, where their projects know them. */
const {loose:looseFolders,projects:newProjects} = workFolders;
/** A new empty folder. Fails for a name that is taken, so nobody gets the folder of someone else. */
function numbered(parent: string, name: string, joint: string): string {
    mkdirSync(parent,{recursive:true,mode:0o700});
    for (let i = 1; ; i++) {
        const path = join(parent,i === 1 ? name : name + joint + i);
        try { mkdirSync(path,{mode:0o700}); return path; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
}
/** Shows a folder in the file manager of this computer. */
export function revealFolder(path: string): Promise<void> {
    const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
    return new Promise((done,failed) => {
        const child = spawn(command,[path],{stdio:"ignore",detached:true});
        child.once("error",() => failed(new ProjectError("folder-not-shown","This computer has no program to show the folder.")));
        child.once("spawn",() => { child.unref(); done(); });
    });
}
const isFolder = (path: string) => statSync(path).isDirectory();
const aFile = () => new ProjectError("folder-file","This is a file. Select the folder that it is in.");
export const nativeFolders: Omit<Folders,"tree"> = {
    observe,
    fresh(at) {
        const day = new Date(at), two = (n: number) => String(n).padStart(2,"0"), name = [day.getFullYear(),two(day.getMonth() + 1),two(day.getDate())].join("-");
        return numbered(looseFolders(),name,"-");
    },
    isFresh:path => dirname(path) === realPathOr(looseFolders()),
    named(name) {
        if (/[/\\:*?"<>|\p{Cc}]/u.test(name) || /^\.|[. ]$/.test(name)) throw new ProjectError("name-invalid","This name cannot be the name of a folder.");
        try { return numbered(newProjects(),name," "); }
        catch (error) {
            // Systems count bytes, and most letters outside of English have more than one.
            if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG") throw new ProjectError("name-invalid","This name is too long for a folder. Use a shorter one.");
            throw error;
        }
    },
    empty(path) { try { return !readdirSync(path).length; } catch { return false; } },
    canonical(path) {
        if (!isAbsolute(path) || path.includes("\0")) throw new ProjectError("folder-invalid","Enter the full path of a folder.");
        if (drives.isAway(path)) throw new ProjectError("folder-away","The drive of this folder does not answer. Connect it again, then try again.");
        let real: string;
        try { real = realPath(path); }
        catch { throw new ProjectError("folder-missing","The folder does not exist."); }
        const identity = observe(real);
        if (!identity) throw isFolder(real) ? new ProjectError("folder-invalid","Select a folder.") : aFile();
        return {path:real,name:basename(real) || real,identity};
    },
    within(root, folder) {
        const outside = () => new ProjectError("folder-outside","Select a folder inside the project.");
        if (isAbsolute(folder) || folder.includes("\0")) throw outside();
        let real: string, path: string;
        try { real = realPath(resolve(root,folder)); path = relative(realPath(root),real); }
        catch { throw new ProjectError("folder-missing","The folder does not exist."); }
        if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) throw outside();
        if (!isFolder(real)) throw aFile();
        // The user may have changed only the letter case of the project. All else knows it by the path that is recorded.
        return join(root,path);
    },
};
