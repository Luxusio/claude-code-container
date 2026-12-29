import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync, ftruncateSync, futimesSync, lstatSync, mkdirSync, opendirSync, openSync, readdirSync, readSync, realpathSync,
    renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, type Dirent } from "node:fs";
import { open as openHandle, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMainThread } from "node:worker_threads";

/**
 * Files in folders that a program in a container can write. Between any two steps of CCC such a program can put a link, a pipe or
 * an endless file in the place of what was there. So nothing here waits for a pipe, reads more than it was told to, or leaves
 * the folder that it was given. Every path is relative to a `root` that only the user chooses, with "/" between its parts.
 */
export type Trouble = "link" | "special" | "large" | "outside" | "changing";
const words: Record<Trouble,string> = {link:"A link is in the way",special:"This is no ordinary file",large:"The file is too large",
    outside:"The file is outside of its folder",changing:"Another program keeps replacing this file"};
export class UnsafeFile extends Error {
    override name = "UnsafeFile";
    constructor(readonly trouble: Trouble, readonly path: string) { super(words[trouble] + ": " + path); }
}
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** Never waits for the other end of a pipe. */
const quiet = constants.O_NONBLOCK ?? 0, noLink = constants.O_NOFOLLOW ?? 0;
export function partsOf(path: string) {
    const parts = path === "" ? [] : path.split("/");
    if (path.includes("\0") || parts.some(p => !p || p === "." || p === "..") || process.platform === "win32" && /[\\:]/.test(path)) throw new UnsafeFile("outside",path);
    return parts;
}
const parted = (path: string) => {
    const parts = partsOf(path), name = parts.pop();
    if (name === undefined) throw new UnsafeFile("outside",path);
    return {folder:parts.join("/"),name};
};
/** Turns a path into a real one below `root`, if no part of it is a link. */
function locate(root: string, path: string) {
    // The folder may be written in another letter case on this file system.
    const target = join(realpathSync.native(root),...partsOf(path));
    if (realpathSync.native(target) !== target) throw new UnsafeFile("link",target);
    return target;
}
const identity = (path: string) => { const {dev,ino} = statSync(path,{bigint:true}); return dev + ":" + ino; };
/** Whether the path still leads to the folder that was opened there. */
function leads(target: string, fd: number) {
    const {dev,ino} = fstatSync(fd,{bigint:true});
    try { return identity(target) === dev + ":" + ino; }
    catch (error) { return !["ENOENT","ENOTDIR"].includes(codeOf(error) ?? ""); }
}
/** A folder below a root. */
export interface Held {
    /** A name of the folder that does not depend on the way to it. */
    at: string;
    /** The way to it, for a person. */
    path: string;
    /** Throws if the way may lead elsewhere by now. Only needed where a system has no such names. */
    verify(): void;
}
/** Errors of the system name the way to a file, not the number under which it is open. */
function plainly(error: unknown, {at,path}: Held) {
    const found = error as NodeJS.ErrnoException & {dest?: unknown};
    if (at === path || typeof found?.path !== "string") return error;
    const whole = (name: string) => at === "." ? isAbsolute(name) ? name : join(path,name) : name.startsWith(at) ? path + name.slice(at.length) : name;
    for (const key of ["path","dest"] as const) {
        const name = found[key];
        if (typeof name !== "string") continue;
        found[key] = whole(name);
        found.message = found.message.replaceAll("'" + name + "'","'" + whole(name) + "'");
    }
    return error;
}
/** Whether what is open under `at` really lies `depth` folders below the root, by the names that lead there. */
function checkWay(at: string, target: string, depth: number, root: string) {
    let up = at, path = target;
    for (let n = 0; n < depth; n++, up += "/..", path = dirname(path)) {
        const {dev,ino} = lstatSync(path,{bigint:true}); // a link has a number of its own
        if (identity(up) !== dev + ":" + ino) throw new UnsafeFile("link",target);
    }
    if (identity(up) !== identity(root)) throw new UnsafeFile("link",target);
}
/** The folders that this thread works in, the innermost last. */
const entered: {target: string; fd: number}[] = [];
function enter({target,fd}: {target: string; fd: number}) {
    process.chdir(target);
    const {dev,ino} = fstatSync(fd,{bigint:true});
    if (identity(".") !== dev + ":" + ino) throw new UnsafeFile("link",target);
}
/** macOS looks up a number of a folder as a path again, so a swap at that moment leads elsewhere. The working folder stays the same one.
 *  It belongs to the whole process, so nothing may pause here, and only the main thread may change it. */
function standing<T>(target: string, fd: number, use: () => T): T {
    const outer = entered.at(-1);
    let back = "/";
    if (!outer) try { back = process.cwd(); } catch { /* it was deleted */ }
    entered.push({target,fd});
    try { enter({target,fd}); return use(); }
    finally {
        entered.pop();
        if (outer) enter(outer);
        // It may have been renamed or deleted meanwhile. That is no failure of the work, and nobody may stay in this folder.
        else try { process.chdir(back); } catch { process.chdir("/"); }
    }
}
const stands = () => process.platform === "darwin" && isMainThread;
function hold(root: string, folder: string): {held: Held; fd?: number} {
    const target = locate(root,folder), real = realpathSync.native(root), depth = partsOf(folder).length;
    const checked = {at:target,path:target,verify() { if (realpathSync.native(target) !== target) throw new UnsafeFile("link",target); }};
    if (process.platform !== "darwin" && process.platform !== "linux") return {held:checked};
    const fd = openSync(target,constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
        const held = (at: string) => ({at,path:target,verify() { /* cannot change */ }});
        if (stands()) {
            standing(target,fd,() => { checkWay(".",target,depth,real); });
            return {held:held("."),fd};
        }
        const {dev,ino} = fstatSync(fd,{bigint:true});
        const at = process.platform === "linux" ? "/proc/self/fd/" + fd : "/.vol/" + dev + "/" + ino;
        try { if (identity(at) !== dev + ":" + ino) return {held:checked,fd}; }
        catch { return {held:checked,fd}; } // for example a network volume
        checkWay(at,target,depth,real);
        return {held:held(at),fd};
    } catch (error) { closeSync(fd); throw error; }
}
const gone = (path: string) => Object.assign(new Error("ENOENT: no such file or directory, '" + path + "'"),{code:"ENOENT",errno:-2,syscall:"open",path});
/** macOS answers a call with EINVAL too if the folder is deleted meanwhile. That code says nothing, so look for the folder. */
const settled = (error: unknown, held: Held, fd: number | undefined) =>
    fd === undefined || !/^E[A-Z\d]+$/.test(codeOf(error) ?? "") || leads(held.path,fd) ? plainly(error,held) : gone(held.path);
/** Calls `use` with a folder below `root` that stays the same one, even if a program swaps a folder on the way for a link after the check.
 *  `use` must not pause, and may name other files only by their full path. */
export function within<T>(root: string, folder: string, use: (held: Held) => T): T {
    const {held,fd} = hold(root,folder);
    try { return fd !== undefined && held.at === "." ? standing(held.path,fd,() => use(held)) : use(held); }
    catch (error) { throw settled(error,held,fd); }
    finally { if (fd !== undefined) closeSync(fd); }
}

const reading = constants.O_RDONLY | quiet, readingHere = reading | noLink;
/** A link has another code on some systems, and a socket or a device without a driver cannot be opened at all. */
function refusal(error: unknown, path: string) {
    if (codeOf(error) === "ELOOP") return new UnsafeFile("link",path);
    return ["ENXIO","EOPNOTSUPP"].includes(codeOf(error) ?? "") ? new UnsafeFile("special",path) : error;
}
/** Whether an open file is an ordinary one that still has this name. False: another file took the name meanwhile. */
function isOf(held: Held, name: string, fd: number) {
    const target = join(held.at,name), path = join(held.path,name), stat = fstatSync(fd,{bigint:true}), now = lstatSync(target,{bigint:true});
    if (!stat.isFile()) throw new UnsafeFile("special",path);
    if (now.isSymbolicLink()) throw new UnsafeFile("link",path);
    held.verify();
    return now.ino === stat.ino && now.dev === stat.dev;
}
/** How often a file is opened again that another program replaces at that moment. Editors and agents save by replacing. */
const attempts = 100;
/** Opens an ordinary file of a held folder. `flags`: to change it. */
export function openIn(held: Held, name: string, flags = readingHere): number {
    for (let n = 0; n < attempts; n++) {
        let fd: number;
        try { fd = openSync(join(held.at,name),flags); }
        catch (error) { throw refusal(error,join(held.path,name)); }
        try { if (isOf(held,name,fd)) return fd; }
        catch (error) { closeSync(fd); throw error; }
        closeSync(fd);
    }
    throw new UnsafeFile("changing",join(held.path,name));
}
/** One more byte than expected, to see the end. The files of the kernel in /proc say that they are empty, and byte by byte they would take a while. */
const partOf = (left: number) => Buffer.allocUnsafe(left > 0 ? Math.min(left + 1,1024 * 1024) : 4096);
/** All of an open file, as long as it has no more than `most` bytes. Its size is not trusted: it can grow meanwhile. */
export function readAll(fd: number, most: number, path = ""): Buffer {
    const {size} = fstatSync(fd);
    if (size > most) throw new UnsafeFile("large",path);
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
        const part = partOf(size - total), length = readSync(fd,part,0,part.length,null);
        if (!length) return Buffer.concat(parts,total);
        total += length;
        if (total > most) throw new UnsafeFile("large",path);
        parts.push(part.subarray(0,length));
    }
}
async function readHandle(file: FileHandle, most: number, path: string) {
    const {size} = await file.stat(), parts: Buffer[] = [];
    if (size > most) throw new UnsafeFile("large",path);
    for (let total = 0;;) {
        const part = partOf(size - total), {bytesRead} = await file.read(part,0,part.length,null);
        if (!bytesRead) return Buffer.concat(parts,total);
        total += bytesRead;
        if (total > most) throw new UnsafeFile("large",path);
        parts.push(part.subarray(0,bytesRead));
    }
}
/** A file of a held folder with what is needed to replace it. */
export function readIn(held: Held, name: string, most: number) {
    const fd = openIn(held,name);
    try {
        const {mode,nlink,uid,gid} = fstatSync(fd);
        return {mode:mode & 0o7777,uid,gid,names:nlink,bytes:readAll(fd,most,join(held.path,name))};
    } finally { closeSync(fd); }
}
/** Reads a file below `root`. No part of the way may be a link. */
export function readBelow(root: string, path: string, most: number): Buffer {
    const {folder,name} = parted(path);
    return within(root,folder,held => readIn(held,name,most)).bytes;
}

/** Where a file really lies below `root`, after all links. */
function realBelow(root: string, path: string) {
    const real = realpathSync.native(root), way = relative(real,realpathSync.native(path));
    if (way === "" || way === ".." || way.startsWith(".." + sep) || isAbsolute(way)) throw new UnsafeFile("outside",path);
    return {root:real,...parted(way.split(sep).join("/"))};
}
/**
 * Opens an ordinary file for reading, by its full path. `root`: whatever links lead to it, it has to lie below this folder, which is
 * needed for every folder that a container can write. Without it links may lead anywhere, as the user set them.
 */
export async function openFile(path: string, root?: string): Promise<FileHandle> {
    if (root !== undefined) {
        const {root:real,folder,name} = realBelow(root,path);
        for (let n = 0; n < attempts; n++) {
            const file = await openHandle(join(real,...partsOf(folder),name),readingHere).catch((error: unknown) => { throw refusal(error,path); });
            // Whatever way led there: only the file that the checked folder has under this name is given out.
            try { if (within(real,folder,held => isOf(held,name,file.fd))) return file; } catch (error) { await file.close(); throw error; }
            await file.close();
        }
        throw new UnsafeFile("changing",path);
    }
    const file = await openHandle(path,reading).catch((error: unknown) => { throw refusal(error,path); });
    try {
        if (!(await file.stat()).isFile()) throw new UnsafeFile("special",path);
        return file;
    } catch (error) { await file.close(); throw error; }
}
export async function readFile(path: string, most: number, root?: string): Promise<Buffer> {
    const file = await openFile(path,root);
    try { return await readHandle(file,most,path); } finally { await file.close(); }
}
/** The same without a pause. */
export function readFileNow(path: string, most: number, root?: string): Buffer {
    if (root !== undefined) {
        const {root:real,folder,name} = realBelow(root,path);
        return within(real,folder,held => readIn(held,name,most)).bytes;
    }
    let fd: number;
    try { fd = openSync(path,reading); } catch (error) { throw refusal(error,path); }
    try {
        if (!fstatSync(fd).isFile()) throw new UnsafeFile("special",path);
        return readAll(fd,most,path);
    } finally { closeSync(fd); }
}

/** Whether its path leads to the held folder. The number of its names does not tell: macOS keeps it for a deleted folder. */
function stillThere({at,path}: Held) {
    try {
        const {dev,ino} = lstatSync(path,{bigint:true});
        return identity(at) === dev + ":" + ino;
    } catch (error) {
        if (["ENOENT","ENOTDIR"].includes(codeOf(error) ?? "")) return false;
        throw error;
    }
}
function firstIn(path: string, most: number) {
    const folder = opendirSync(path), found: Dirent[] = [];
    try { for (let e; found.length < most && (e = folder.readSync());) found.push(e); } finally { folder.closeSync(); }
    return found;
}
/** What lies in a held folder. `most`: for one that can hold any number of names, when some of them are enough. */
export function listIn(held: Held, most?: number): Dirent[] {
    const found = most === undefined ? readdirSync(held.at,{withFileTypes:true}) : firstIn(held.at,most);
    held.verify();
    // Linux and macOS show a folder that was deleted meanwhile as an empty one.
    if (!found.length && !stillThere(held)) throw gone(held.path);
    return found;
}
export interface Found { path: string; kind: "file" | "folder" | "other" }
const kindOf = (e: Dirent): Found["kind"] => e.isDirectory() ? "folder" : e.isFile() ? "file" : "other";
/** Reads all files below `folder`, one after the other. `take`: says how many bytes of a file are wanted at most, nothing to leave it out,
 *  and is asked about folders and links too. */
export async function readTree(root: string, folder: string, take: (found: Found) => number | undefined, use: (path: string, bytes: Buffer) => void): Promise<void> {
    for (const e of within(root,folder,listIn)) {
        const path = folder ? folder + "/" + e.name : e.name, kind = kindOf(e), most = take({path,kind});
        if (most === undefined) continue;
        if (kind === "folder") { await readTree(root,path,take,use); continue; }
        use(path,within(root,folder,held => readIn(held,e.name,most)).bytes);
        // Others get their turn between two files.
        await new Promise(done => setImmediate(done));
    }
}

/** Makes the folders on the way to `path` that are missing, and that one. */
export function makeFolders(root: string, path: string, mode = 0o777) {
    const parts = partsOf(path);
    for (let depth = 0; depth < parts.length; depth++) within(root,parts.slice(0,depth).join("/"),({at,verify}) => {
        verify();
        try { mkdirSync(join(at,parts[depth]),{mode}); }
        catch (error) { if (codeOf(error) !== "EEXIST") throw error; }
    });
}
export interface Writing { mode?: number; /** The new file gets all of `mode`, also what the user's umask takes from others. */ exact?: boolean; /** Of folders that are made on the way. */ folders?: number; /** Waits until the disk has it. */ flush?: boolean }
function fill(fd: number, bytes: string | Uint8Array, flush = false, time?: number) {
    writeFileSync(fd,bytes);
    if (time !== undefined) futimesSync(fd,time / 1000,time / 1000);
    if (flush) fsyncSync(fd);
}
/** Opens a new file of a held folder, never one that a link of this name leads to. */
function openNew(held: Held, name: string, mode: number) {
    const target = join(held.at,name);
    held.verify();
    // Windows follows a link that leads to no file yet, and creates that one. The other systems refuse by themselves.
    if (process.platform !== "win32") return openSync(target,"wx",mode);
    if (lstatSync(target,{throwIfNoEntry:false}))
        throw Object.assign(new Error("EEXIST: file already exists, open '" + target + "'"),{code:"EEXIST",syscall:"open",path:target});
    const fd = openSync(target,"wx",mode);
    try { if (!isOf(held,name,fd)) throw new UnsafeFile("changing",join(held.path,name)); }
    catch (error) { closeSync(fd); throw error; }
    return fd;
}
/** Creates a file that must not exist. */
export function createBelow(root: string, path: string, bytes: string | Uint8Array, {mode = 0o666,exact,folders,flush}: Writing = {}) {
    const {folder,name} = parted(path);
    makeFolders(root,folder,folders);
    within(root,folder,held => {
        const target = join(held.at,name), fd = openNew(held,name,mode);
        try { try { if (exact) fchmodSync(fd,mode); fill(fd,bytes,flush); } finally { closeSync(fd); } }
        catch (error) {
            try { unlinkSync(target); } catch { /* already deleted */ }
            throw error;
        }
    });
}
/** Puts a file there in one step, whatever was there. Nobody ever reads half of it. `time`: when it was written, in milliseconds, for a copy of another. */
export function replaceBelow(root: string, path: string, bytes: string | Uint8Array, {mode = 0o666,folders,flush,time}: Writing & {time?: number} = {}) {
    const {folder,name} = parted(path);
    makeFolders(root,folder,folders);
    within(root,folder,({at,verify}) => {
        const fresh = join(at,name + ".new-" + randomUUID());
        verify();
        const fd = openSync(fresh,"wx",mode);
        try {
            try { fill(fd,bytes,flush,time); } finally { closeSync(fd); }
            verify();
            renameSync(fresh,join(at,name));
        } catch (error) {
            try { unlinkSync(fresh); } catch { /* already renamed */ }
            throw error;
        }
    });
}
/** Writes into the file that is there, so that its owner and its permissions stay, or creates it. */
export function overwriteBelow(root: string, path: string, bytes: string | Uint8Array, {mode = 0o666,flush}: Writing = {}) {
    const {folder,name} = parted(path);
    within(root,folder,held => {
        let fd: number;
        try { fd = openIn(held,name,constants.O_WRONLY | quiet | noLink); }
        catch (error) {
            if (codeOf(error) !== "ENOENT") throw error;
            fd = openNew(held,name,mode);
        }
        try {
            ftruncateSync(fd);
            fill(fd,bytes,flush);
        } finally { closeSync(fd); }
    });
}
/** Moves a file or folder within its folder to a name that is free. */
export function renameBelow(root: string, path: string, to: string) {
    const {folder,name} = parted(path);
    if (partsOf(to).length !== 1) throw new UnsafeFile("outside",to);
    within(root,folder,({at,verify}) => { verify(); renameSync(join(at,name),join(at,to)); });
}
/** Deletes a file, a link or a folder with all that is in it. What a link leads to stays. Nothing there is no error. */
export function removeBelow(from: string, path: string) {
    const root = resolve(from); // the working folder can change below
    const {folder,name} = parted(path);
    const absent = (error: unknown) => ["ENOENT","ENOTDIR"].includes(codeOf(error) ?? "");
    try {
        within(root,folder,({at,verify}) => {
            const target = join(at,name);
            if (!lstatSync(target).isDirectory()) { verify(); unlinkSync(target); return; }
            within(root,path,inside => {
                for (const e of listIn(inside)) {
                    if (e.isDirectory()) removeBelow(root,path + "/" + e.name);
                    else { inside.verify(); try { unlinkSync(join(inside.at,e.name)); } catch (error) { if (!absent(error)) throw error; } }
                }
            });
            verify();
            rmdirSync(target);
        });
    } catch (error) { if (!absent(error)) throw error; }
}
/** For a file that `readIn` read: puts another in its place, with the same permissions and, as far as the
 *  system allows, the same owner and group. `still`: called right before, and throws if it must not. */
export function exchangeIn(held: Held, name: string, bytes: Uint8Array, {mode,uid,gid}: {mode: number; uid: number; gid: number}, still: () => void) {
    const fresh = join(held.at,"." + name.slice(0,80) + "." + randomUUID().slice(0,8) + ".ccc");
    const fd = openSync(fresh,"wx",0o600);
    try {
        try {
            writeFileSync(fd,bytes);
            const made = fstatSync(fd);
            // One after the other, because a user may give a file to another group but not to another user. Before the permissions, as it can take some away.
            if (made.gid !== gid) try { fchownSync(fd,-1,gid); } catch { /* not allowed */ }
            if (made.uid !== uid) try { fchownSync(fd,uid,-1); } catch { /* not allowed */ }
            fchmodSync(fd,mode);
            fsyncSync(fd);
        }
        finally { closeSync(fd); }
        still();
        renameSync(fresh,join(held.at,name));
    } catch (error) {
        try { unlinkSync(fresh); } catch { /* already renamed */ }
        throw error;
    }
}
