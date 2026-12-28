import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import { makeFolders, readBelow, removeBelow, replaceBelow, within } from "@ccc/safe-files";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { ownToolFolder, ownToolsDir } from "../../home-layout.js";
import { CONTAINER_ENV_VALUE } from "../../utils.js";
import type { CredentialMount } from "../../tooling/domain/index.js";
import { isOwnState, isLeftOut, toolFolders, type ToolFolder } from "../domain/tool-folders.js";

/** `shared`: the folder of this computer, which containers of earlier versions have in that place. */
export interface ToolBind { hostPath: string; containerPath: string; shared?: string }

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
type Stamps = Record<string,string>;
/** What one was when it was copied, and how large the copy became. The copy has its time. */
interface Told { at: number; size: number; copy: number }
/** `talks`: as long as they are still copied. */
interface Copied { settings: Stamps; talks?: Record<string,Told> }
/** Without a readable record everything is copied again. */
function copiedBefore(file: string): Copied {
    try {
        const known = JSON.parse(readFileSync(file,"utf8")) as Partial<Copied> | null, isMap = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
        if (known && isMap(known.settings) && (known.talks === undefined || isMap(known.talks))) return known as Copied;
    } catch { /* There is none, or it is damaged. */ }
    return {settings:{},talks:{}};
}
/** A database and the file beside it that has its newest changes, as both were at one moment: read twice, with nothing different. */
function databaseFiles(root: string, path: string) {
    const part = (end: string) => { try { return readBelow(root,path + end,mostBytes); } catch (error) { if (code(error) === "ENOENT") return Buffer.alloc(0); throw error; } };
    const read = () => ({main:readBelow(root,path,mostBytes),wal:part("-wal"),journal:part("-journal")});
    for (let n = 0, last = read(); n < 5; n++) {
        const next = read();
        // SQLite empties the journal, or its beginning, after each change. SQLite must not get one from here: it can name other files to delete.
        if (!next.journal[0] && next.main.equals(last.main) && next.wal.equals(last.wal)) return next;
        last = next;
    }
    throw new Error("another program is writing in it");
}
/** Only SQLite can join a database with the file beside it. It gets copies, never a path that a container can change. A container could
 *  write in it before, so another process with a limit opens it. */
function databaseCopy(root: string, path: string): Buffer {
    const {main,wal} = databaseFiles(root,path);
    const folder = mkdtempSync(join(tmpdir(),"ccc-copy-")), source = join(folder,"source.db"), copy = join(folder,"copy.db");
    const script = "const {DatabaseSync} = require('node:sqlite'); new DatabaseSync(process.argv[1]).prepare('VACUUM INTO ?').run(process.argv[2])";
    try {
        writeFileSync(source,main,{mode:0o600});
        if (wal.length) writeFileSync(source + "-wal",wal,{mode:0o600});
        const {status,error,stderr} = spawnSync(process.execPath,["--no-warnings","-e",script,source,copy],{encoding:"utf8",timeout:15_000,killSignal:"SIGKILL",windowsHide:true});
        if (status !== 0) throw error ?? new Error(stderr.trim().split("\n").find(line => /Error/.test(line)) ?? "SQLite did not end in time");
        if (statSync(copy).size > mostBytes) throw new Error("it is too large");
        return readFileSync(copy);
    } finally { rmSync(folder,{recursive:true,force:true}); }
}
/** Brings the settings of this computer into the own folder. What changed here since the last time wins. Whatever else a container
 *  changed stays its own. Containers of earlier versions could write in the folder of this computer, so its files are read without following a link. */
function bring(from: string, to: string, folder: ToolFolder, {settings:before,talks}: Copied): Copied & {missed: boolean} {
    const now: Stamps = {}, told = talks && {...talks};
    let missed = false;
    /** Of what a tool writes itself, the copy is only replaced as long as nothing in a container has touched it. */
    function bringState(inner: string, at: string, found: Stats) {
        // What is new in a database can still be only in the file beside it.
        const isDatabase = inner.endsWith(".db"), beside = isDatabase ? stateOf(at + "-wal") : undefined;
        const time = Math.round(Math.max(found.mtimeMs,beside?.mtimeMs ?? 0)), size = found.size + (beside?.size ?? 0), known = talks?.[inner], copy = stateOf(join(to,inner));
        const isNews = talks !== undefined && (known?.at !== time || known.size !== size);
        const isUntouched = copy === undefined || !stateOf(join(to,inner + "-wal")) && known !== undefined && copy.isFile() && copy.size === known.copy && Math.round(copy.mtimeMs) === known.at;
        if (!(isNews && isUntouched) && !(folder.own.includes(inner) && copy === undefined)) return;
        if (size > mostBytes) {
            // Said once, and nothing waits for it: no later start could copy it either.
            if (told && isNews) { console.error(`[ccc] ${at} is larger than 32 MB, so containers do not get it. It stays there.`); told[inner] = {at:time,size,copy:known?.copy ?? 0}; }
            return;
        }
        const bytes = isDatabase ? databaseCopy(from,inner) : readBelow(from,inner,mostBytes);
        // The lists of conversations go by the time of the file.
        replaceBelow(to,inner,bytes,{mode:0o600,folders:0o700,time});
        if (told) told[inner] = {at:time,size,copy:bytes.length};
    }
    const each = (path: string) => {
        const source = path ? join(from,path) : from;
        for (const name of readdirSync(source)) {
            const inner = path ? path + "/" + name : name, at = join(source,name);
            if (isLeftOut(folder,inner,talks !== undefined)) continue;
            let found: Stats | undefined;
            try {
                found = lstatSync(at);
                if (found.isDirectory()) { now[inner + "/"] = "folder"; each(inner); continue; }
                if (isOwnState(folder,inner)) { if (found.isFile()) bringState(inner,at,found); continue; }
                if (!found.isFile() && !found.isSymbolicLink() || found.size > mostBytes) continue;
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
                    } else replaceBelow(to,inner,readBelow(from,inner,mostBytes),{mode:found.mode & 0o700 | 0o600,folders:0o700});
                }
                now[inner] = stamp;
            } catch (error) {
                // One file does not keep a session from starting. The next start tries again.
                if (!found || found.isDirectory() || isOwnState(folder,inner)) missed = true;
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
    return {settings:now,missed,...(told ? {talks:told} : {})};
}

/** Prepares the folder that containers of this profile have in the place of this one of the user, with the present settings of this computer.
 *  Neither a login nor anything else of this computer is shared, so nothing that a tool does here changes what a container needs.
 *  `isShared`: a container of an earlier version, which writes its conversations in the folder of this computer, may still be there. */
export function toolBind({hostDir,containerDir}: CredentialMount, hostPath: string, profile?: string, isShared: () => boolean = () => false): ToolBind {
    const folder = toolFolders[hostDir];
    // A profile with settings of its own has a folder that no tool on this computer reads. CCC in a container passes on what that one has.
    if (!folder || hostPath !== join(homedir(),hostDir) || process.env.container === CONTAINER_ENV_VALUE) return {hostPath,containerPath:containerDir};
    const root = ownToolsDir(profile), own = ownToolFolder(hostDir,profile), record = join(root,"copied",hostDir.replaceAll("/","-") + ".json");
    mkdirSync(own,{recursive:true,mode:0o700});
    if (!folder.empty) {
        mkdirSync(join(root,"copied"),{recursive:true,mode:0o700});
        const before = copiedBefore(record);
        // Asked first: what such a container wrote until it was gone is copied then. As long as something of it could not be, it is not the last time.
        const isLast = before.talks !== undefined && !(folder.conversations.length && isShared());
        const {settings,talks,missed} = bring(hostPath,own,folder,before), after: Copied = {settings,...(isLast && !missed || !talks ? {} : {talks})};
        if (JSON.stringify(after) !== JSON.stringify(before)) writeJsonFileAtomically(record,after);
    }
    return {hostPath:own,containerPath:containerDir,shared:hostPath};
}

/** What a note says about the container of a project: it goes on with the folders of the computer (`noted`), and the user was told so (`told`),
 *  or it did until it was gone (`before`). */
type Note = "noted" | "told" | "before";
const notesOf = (profile?: string) => join(ownToolsDir(profile),"shared");
function note(project: string, profile: string | undefined, now: Note) {
    mkdirSync(notesOf(profile),{recursive:true,mode:0o700});
    writeFileSync(join(notesOf(profile),project),now,{mode:0o600});
}
/** The projects whose container in this profile goes on with the folders of the computer (true), or did until it was gone (false). */
export function sharedTools(profile?: string): Map<string,boolean> {
    const folder = notesOf(profile);
    return new Map(stateOf(folder) ? readdirSync(folder).map(project => [project,readFileSync(join(folder,project),"utf8") !== "before"]) : []);
}
/** The user joins such a container. Returns whether they have to be told. */
export function noteSharedTools(project: string, profile?: string): boolean {
    if (sharedTools(profile).get(project) && readFileSync(join(notesOf(profile),project),"utf8") === "told") return false;
    note(project,profile,"told");
    return true;
}
/** That container is gone. */
export function forgetSharedTools(project: string, profile?: string) { if (sharedTools(profile).get(project)) note(project,profile,"before"); }
/** `left`: all such containers that the engine has. */
export function noteEarlierContainers(left: {project: string; profile: string}[], profiles: string[]) {
    for (const profile of profiles) {
        const known = sharedTools(profile), here = left.filter(one => one.profile === profile).map(one => one.project);
        for (const project of here) if (!known.get(project)) note(project,profile,"noted");
        for (const project of known.keys()) if (!here.includes(project)) forgetSharedTools(project,profile);
    }
}
