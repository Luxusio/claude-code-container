import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import { makeFolders, removeBelow, replaceBelow, within } from "@ccc/safe-files";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { ownToolFolder, ownToolsDir } from "../../home-layout.js";
import { CONTAINER_ENV_VALUE } from "../../utils.js";
import type { CredentialMount } from "../../tooling/domain/index.js";
import { isOwnState, isLeftOut, toolFolders, type ToolFolder } from "../domain/tool-folders.js";

export const forgetToolFolders = (profile: string) => { rmSync(ownToolsDir(profile),{recursive:true,force:true}); };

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
function bring(from: string, to: string, folder: ToolFolder, before: Copied, first: boolean): Copied {
    const now: Copied = {};
    const each = (path: string) => {
        const source = path ? join(from,path) : from;
        for (const name of readdirSync(source)) {
            const inner = path ? path + "/" + name : name, at = join(source,name);
            if (isLeftOut(folder,inner,first)) continue;
            try {
                const found = lstatSync(at);
                if (found.isDirectory()) { now[inner + "/"] = "folder"; each(inner); continue; }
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
    // Inner ones first. A folder stays as long as a container has something in it.
    for (const path of Object.keys(before).sort().reverse()) if (!(path in now) && !stateOf(join(from,path))) try {
        if (!path.endsWith("/")) removeBelow(to,path);
        else if (!readdirSync(join(to,path)).length) removeBelow(to,path.slice(0,-1));
    } catch { /* A container has something else there. */ }
    return now;
}

/** `shared`: containers of earlier versions have this folder of the computer itself in that place. */
export interface ToolBind { hostPath: string; containerPath: string; shared?: { hostDir: string; path: string } }

/** The folder that a new container of this profile gets in the place of this one of the user. Neither a login nor anything else of this
 *  computer is shared, so nothing that a tool does here changes what a container needs. */
export function toolBind({hostDir,containerDir}: CredentialMount, hostPath: string, profile?: string): ToolBind {
    // A profile with settings of its own has a folder that no tool on this computer reads. CCC in a container passes on what that one has.
    if (!toolFolders[hostDir] || hostPath !== join(homedir(),hostDir) || process.env.container === CONTAINER_ENV_VALUE) return {hostPath,containerPath:containerDir};
    const own = ownToolFolder(hostDir,profile);
    mkdirSync(own,{recursive:true,mode:0o700});
    return {hostPath:own,containerPath:containerDir,shared:{hostDir,path:hostPath}};
}
const noteOf = (container: string, profile?: string) => join(ownToolsDir(profile),"shared",container);
const recordOf = (hostDir: string, profile?: string) => join(ownToolsDir(profile),"copied",hostDir.replaceAll("/","-") + ".json");
/** Brings the present settings of this computer into the own folders. Call it when a container is made or used that has these folders, never for one
 *  that still shares those of the computer. Conversations come along for the first container, and for one made in the place of one that shared them. */
export function copyToolSettings(binds: readonly ToolBind[], container: string, profile?: string): void {
    const shared = !!stateOf(noteOf(container,profile));
    for (const {hostPath,shared:from} of binds) {
        const folder = from && toolFolders[from.hostDir];
        if (!folder || folder.empty) continue;
        const record = recordOf(from.hostDir,profile);
        mkdirSync(join(record,".."),{recursive:true,mode:0o700});
        const isNew = !stateOf(record), before = copiedBefore(record), after = bring(from.path,hostPath,folder,before,isNew || shared);
        if (isNew || JSON.stringify(after) !== JSON.stringify(before)) writeJsonFileAtomically(record,after);
    }
}
/** What a container that exists has to have. One that was made with the folder of the computer goes on with that one. `source` only tells which
 *  of the two places of CCC to look for. The caller proves that the container has it. */
export function earlierToolBind(bind: ToolBind, source: unknown, profile = "default"): ToolBind {
    if (!bind.shared || typeof source !== "string") return bind;
    const isOwn = source.replaceAll("\\","/").toLowerCase().endsWith(("/tools/" + profile + "/home/" + bind.shared.hostDir).toLowerCase());
    return isOwn ? bind : {hostPath:bind.shared.path,containerPath:bind.containerPath};
}
/** This container goes on with the folders of the computer. Returns whether that is new. */
export function noteShared(container: string, profile?: string): boolean {
    const note = noteOf(container,profile);
    if (stateOf(note)) return false;
    mkdirSync(join(note,".."),{recursive:true,mode:0o700});
    writeFileSync(note,"",{mode:0o600});
    return true;
}
/** Another container is there in its place, with everything that was copied for it. */
export const forgetShared = (container: string, profile?: string) => { rmSync(noteOf(container,profile),{force:true}); };
/** Whether a container of this profile goes on with the folders of the computer. */
export function areShared(profile?: string): boolean {
    const notes = join(ownToolsDir(profile),"shared");
    return !!stateOf(notes) && readdirSync(notes).length > 0;
}
