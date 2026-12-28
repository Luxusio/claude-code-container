import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, posix, relative } from "node:path";
import { createBelow, makeFolders, removeBelow, replaceBelow, within } from "@ccc/safe-files";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, DEFAULT_PROFILE_NAME } from "../../home-layout.js";
import { CONTAINER_ENV_VALUE } from "../../utils.js";
import type { CredentialMount } from "../../tooling/domain/index.js";
import { isOwnState, isLeftOut, toolFolders, type ToolFolder } from "../domain/tool-folders.js";

/** `optional`: a container without it can be used all the same. `replaced`: its tool may put another file in its place. */
export interface ToolBind { hostPath: string; containerPath: string; optional?: true; replaced?: true }

/** What containers of this profile have of these tools for themselves. No tool on this computer reads it. */
const ownRoot = (profile = DEFAULT_PROFILE_NAME) => join(cccHome(),"tools",profile);
/** The folder of such a tool as containers of this profile have it, without what they share with this computer. */
export const ownToolFolder = (hostDir: string, profile?: string) => join(ownRoot(profile),"home",hostDir);
export const forgetToolFolders = (profile: string) => { rmSync(ownRoot(profile),{recursive:true,force:true}); };

const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const stateOf = (path: string) => { try { return lstatSync(path); } catch (error) { if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return undefined; throw error; } };
/** Something in a container may have put anything in the place of what CCC expects there. */
function clear(root: string, path: string, isFine: (found: ReturnType<typeof lstatSync>) => boolean) {
    const parts = path.split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
        const at = parts.slice(0,depth).join("/"), found = stateOf(join(root,at));
        if (found && !(depth < parts.length ? found.isDirectory() : isFine(found))) removeBelow(root,at);
    }
}
function ownFolder(root: string, path: string) {
    clear(root,path,found => found!.isDirectory());
    makeFolders(root,path,0o700);
}
/** The place at which Docker puts a file. */
function ownFile(root: string, path: string) {
    clear(root,path,found => found!.isFile());
    if (!stateOf(join(root,path))) createBelow(root,path,"",{mode:0o600,folders:0o700});
}

const mostBytes = 32 * 1024 * 1024;
type Copied = Record<string,string>;
function copiedBefore(file: string): Copied {
    try {
        const known: unknown = JSON.parse(readFileSync(file,"utf8"));
        return typeof known === "object" && known !== null && !Array.isArray(known) ? known as Copied : {};
    } catch { return {}; } // Then everything is copied again.
}
/** Of a database that is in use, only SQLite itself can make a whole copy. A container could write in it before, so another process with
 *  a limit opens it. */
function databaseCopy(path: string): Buffer {
    const folder = mkdtempSync(join(tmpdir(),"ccc-copy-")), copy = join(folder,"copy.db");
    const script = "const {DatabaseSync} = require('node:sqlite'); new DatabaseSync(process.argv[1],{readOnly:true,timeout:2000}).prepare('VACUUM INTO ?').run(process.argv[2])";
    try {
        const {status,error,stderr} = spawnSync(process.execPath,["--no-warnings","-e",script,path,copy],{encoding:"utf8",timeout:15_000,killSignal:"SIGKILL",windowsHide:true});
        if (status !== 0) throw error ?? new Error(stderr.trim().split("\n").find(line => /Error/.test(line)) ?? "SQLite did not end in time");
        if (statSync(copy).size > mostBytes) throw new Error("it is too large");
        return readFileSync(copy);
    } finally { rmSync(folder,{recursive:true,force:true}); }
}
/** Brings the settings of this computer into the own folder. What changed here since the last time wins. Whatever else a container
 *  changed stays its own. */
function bring(from: string, to: string, folder: ToolFolder, before: Copied): Copied {
    const now: Copied = {};
    const each = (path: string) => {
        const source = path ? join(from,path) : from;
        for (const name of readdirSync(source)) {
            const inner = path ? path + "/" + name : name, at = join(source,name);
            if (isLeftOut(folder,inner)) continue;
            try {
                const found = lstatSync(at);
                if (found.isDirectory()) { each(inner); continue; }
                if (!found.isFile() && !found.isSymbolicLink() || found.size > mostBytes) continue;
                if (isOwnState(folder,inner)) {
                    if (!stateOf(join(to,inner))) replaceBelow(to,inner,inner.endsWith(".db") ? databaseCopy(at) : readFileSync(at),{mode:0o600,folders:0o700});
                    continue;
                }
                const stamp = [found.size,found.mtimeMs,found.ino,found.mode].join(" ");
                if (before[inner] !== stamp) {
                    clear(to,inner,old => !old!.isDirectory());
                    if (found.isSymbolicLink()) {
                        // Between folders that lie beside each other in a container too, such as a skill of ~/.agents.
                        const target = readlinkSync(at);
                        if (isAbsolute(target)) continue;
                        makeFolders(to,posix.dirname(inner) === "." ? "" : posix.dirname(inner),0o700);
                        removeBelow(to,inner);
                        within(to,posix.dirname(inner) === "." ? "" : posix.dirname(inner),held => { held.verify(); symlinkSync(target,join(held.at,name)); });
                    } else replaceBelow(to,inner,readFileSync(at),{mode:found.mode & 0o700 | 0o600,folders:0o700});
                }
                now[inner] = stamp;
            } catch (error) {
                // One file does not keep a session from starting. The next start tries again.
                console.error(`[ccc] ${at} could not be copied for the container: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    };
    each("");
    for (const path of Object.keys(before)) if (!(path in now) && !stateOf(join(from,path))) try { removeBelow(to,path); } catch { /* A container has something else there. */ }
    return now;
}

/** Whether this really lies in the folder of the user and is no link, which something in a container could have put there before. */
function isPlain(root: string, path: string) {
    try { return relative(realpathSync.native(root),realpathSync.native(join(root,path))).split("\\").join("/") === path; }
    catch { return false; }
}

/** Prepares what a container gets in the place of this folder of the user: the login and the conversations themselves, and copies of the
 *  settings, because those can name programs that the tool would run on this computer. */
export function toolBinds({hostDir,containerDir}: CredentialMount, hostPath: string, profile?: string): ToolBind[] {
    const folder = toolFolders[hostDir];
    // A profile with settings of its own has a folder that no tool on this computer reads. CCC in a container passes on what that one has.
    if (!folder || hostPath !== join(homedir(),hostDir) || process.env.container === CONTAINER_ENV_VALUE) return [{hostPath,containerPath:containerDir}];
    const root = ownRoot(profile), own = ownToolFolder(hostDir,profile), record = join(root,"copied",hostDir.replaceAll("/","-") + ".json");
    mkdirSync(own,{recursive:true,mode:0o700});
    const bind = (path: string, more: Partial<ToolBind> = {}): ToolBind => ({hostPath:join(hostPath,path),containerPath:posix.join(containerDir,path),...more});
    const ownBind = (path: string): ToolBind => ({hostPath:join(own,path),containerPath:posix.join(containerDir,path)});
    if (folder.whole) try {
        // The names must be there before, or Docker makes them in the folder of the user.
        for (const path of folder.covered) makeFolders(hostPath,path,0o700);
        for (const path of folder.covered) ownFolder(own,path);
        return [{hostPath,containerPath:containerDir},...folder.covered.map(ownBind)];
    } catch (error) {
        console.error(`[ccc] ${hostPath} is not shared with the container: ${error instanceof Error ? error.message : String(error)}`);
        return [{hostPath:own,containerPath:containerDir}];
    }
    mkdirSync(join(root,"copied"),{recursive:true,mode:0o700});
    const before = copiedBefore(record), after = bring(hostPath,own,folder,before);
    if (JSON.stringify(after) !== JSON.stringify(before)) writeJsonFileAtomically(record,after);
    const binds: ToolBind[] = [{hostPath:own,containerPath:containerDir}];
    // One of them that can't be shared keeps no session from starting. The container then has its own.
    const share = (path: string, prepare: () => boolean, more?: Partial<ToolBind>) => {
        try {
            if (!prepare()) return;
            if (!isPlain(hostPath,path)) throw new Error("it is a link");
            (stateOf(join(hostPath,path))!.isDirectory() ? ownFolder : ownFile)(own,path);
            binds.push(bind(path,more));
        } catch (error) {
            console.error(`[ccc] ${join(hostPath,path)} is not shared with the container: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    const there = (path: string) => stateOf(join(hostPath,path)) !== undefined;
    for (const path of folder.folders) share(path,() => { makeFolders(hostPath,path,0o700); return true; });
    for (const path of folder.files) share(path,() => { if (!there(path)) createBelow(hostPath,path,"",{mode:0o600}); return true; });
    // Where such a login is missing, the tool signs in in the container, and that login stays with the containers.
    for (const path of folder.logins) share(path,() => {
        if (there(path)) return true;
        // Left from when there was one, only for Docker to put it there. The tool could take it for a login.
        if (stateOf(join(own,path))?.size === 0) removeBelow(own,path);
        return false;
    },{optional:true,replaced:true});
    for (const path of folder.covered) if (binds.some(b => b.containerPath === posix.join(containerDir,posix.dirname(path)))) {
        try {
            makeFolders(hostPath,path,0o700);
            ownFolder(own,path);
            binds.push(ownBind(path));
        } catch (error) {
            // Sharing the folder around it without this cover would share the programs in it.
            const around = posix.join(containerDir,posix.dirname(path));
            binds.splice(binds.findIndex(b => b.containerPath === around),1);
            console.error(`[ccc] ${join(hostPath,posix.dirname(path))} is not shared with the container: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return binds;
}
