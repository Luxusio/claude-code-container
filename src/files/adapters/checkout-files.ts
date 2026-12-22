import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
    readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";

export const maxBytes = 2 * 1024 * 1024;
const maxEntries = 1000;
export interface Entry { name: string; kind: "folder" | "file" | "link" }

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const missing = () => new ServerError("file-missing","The file no longer exists. Refresh the list.");
const linked = () => new ServerError("file-link","CCC does not follow links here. Open the target through its own project.");
const refused = () => new ServerError("file-refused","Only ordinary files can be opened.");
const isOneOf = (error: unknown, codes: string[]) => codes.includes(String((error as NodeJS.ErrnoException)?.code));
/** Runs `use` and says why something in the folder cannot be reached. Only what is not there is missing: the page offers
 *  to create that again. A problem of the disk and an unexpected error stay what they are. */
function reach<T>(use: () => T): T {
    try { return use(); }
    catch (error) {
        if (isOneOf(error,["ENOENT","ENOTDIR","ENAMETOOLONG"])) throw missing();
        if (isOneOf(error,["EACCES","EPERM","EBUSY"])) throw new ServerError("file-unreadable","CCC may not read this file or folder. Change its permissions.");
        if (isOneOf(error,["ELOOP"])) throw linked();
        // A socket or a device without a driver.
        if (isOneOf(error,["ENXIO","EOPNOTSUPP"])) throw refused();
        throw error;
    }
}
/** The same for a step that needs the right to write. `refusal` says what is protected. */
const writing = <T>(use: () => T, refusal: () => ServerError): T => reach(() => {
    try { return use(); }
    catch (error) {
        if (!isOneOf(error,["EACCES","EPERM","EROFS"])) throw error;
        throw refusal();
    }
});
const inFolder = <T>(use: () => T): T => writing(use,() =>
    new ServerError("folder-readonly","The folder of this file is write-protected. Nothing was saved."));

function partsOf(path: string) {
    const parts = path === "" ? [] : path.split("/");
    if (path.includes("\0") || parts.some(p => !p || p === "." || p === "..") || (process.platform === "win32" && /[\\:]/.test(path)))
        throw new ServerError("file-outside","Select a file inside this folder.");
    // Hooks and configuration in there run programs. The Git panel is the way to change a repository.
    if (parts.some(p => /^(\.git[. ]*|git~\d+)$/i.test(p))) throw new ServerError("file-refused","Git's own data is not edited here.");
    return parts;
}
/** Turns a relative path of the page into a path below `root`. A link anywhere on the way is refused,
 *  because it could lead into another project. */
function locate(root: string, path: string) {
    const parts = partsOf(path);
    // The registered folder may be written in another letter case on this file system.
    const target = reach(() => join(realpathSync.native(root),...parts));
    if (reach(() => realpathSync.native(target)) !== target) throw linked();
    return target;
}
const identity = (path: string) => { const {dev,ino} = statSync(path,{bigint:true}); return dev + ":" + ino; };
/** Whether the path still leads to the folder that was opened there. */
function leads(target: string, fd: number) {
    const {dev,ino} = fstatSync(fd,{bigint:true});
    try { return identity(target) === dev + ":" + ino; }
    catch (error) { return !isOneOf(error,["ENOENT","ENOTDIR"]); }
}
/** Calls `use` with a name of the folder that does not depend on the way to it. A program that swaps a folder for a
 *  link after the check, such as an agent in a container that shares this folder, then redirects nothing.
 *  Systems without such names get the checked path, and `verify` compares it once more. */
function within<T>(root: string, folder: string, use: (at: string, verify: () => void) => T): T {
    const target = locate(root,folder);
    const checked = () => use(target,() => { if (reach(() => realpathSync.native(target)) !== target) throw linked(); });
    if (process.platform !== "darwin" && process.platform !== "linux") return checked();
    const fd = reach(() => openSync(target,constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW));
    try {
        const {dev,ino} = fstatSync(fd,{bigint:true});
        const at = process.platform === "linux" ? "/proc/self/fd/" + fd : "/.vol/" + dev + "/" + ino;
        let above: string;
        try {
            if (identity(at) !== dev + ":" + ino) return checked();
            above = identity(at + "/..".repeat(folder ? folder.split("/").length : 0));
        } catch { return checked(); } // for example a network volume
        if (above !== reach(() => identity(realpathSync.native(root)))) throw linked();
        return use(at,() => { /* cannot change */ });
    } catch (error) {
        // macOS answers a call with EINVAL too if the folder is deleted meanwhile. That code says nothing, so look for the folder.
        if (error instanceof ServerError || leads(target,fd)) throw error;
        throw missing();
    } finally { closeSync(fd); }
}
function parted(path: string) {
    if (!path) throw new ServerError("file-outside","Select a file.");
    const cut = path.lastIndexOf("/");
    return {folder:path.slice(0,Math.max(0,cut)),name:path.slice(cut + 1)};
}
/** How often a file is opened again that another program replaces at that moment. Editors and agents save by replacing. */
const attempts = 100;
/** `at`: a folder from `within`. */
function read(at: string, name: string, verify: () => void) {
    for (let n = 0; n < attempts; n++) {
        const found = readOnce(at,name,verify);
        if (found) return found;
    }
    throw new ServerError("changing","Another program keeps replacing this file. Try again.");
}
/** Undefined if another file took the name after it was opened. */
function readOnce(at: string, name: string, verify: () => void) {
    const target = join(at,name);
    const fd = reach(() => openSync(target,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)));
    try {
        const stat = fstatSync(fd), now = reach(() => lstatSync(target));
        if (!stat.isFile()) throw refused();
        if (now.isSymbolicLink()) throw linked();
        verify();
        // The path was checked before it was opened. Only a file that still has the name is surely the one of this folder.
        if (now.ino !== stat.ino || now.dev !== stat.dev) return undefined;
        if (stat.size > maxBytes) throw new ServerError("file-large","Only text files up to 2 MB can be opened.");
        return {mode:stat.mode & 0o7777,names:stat.nlink,bytes:readFileSync(fd)};
    } finally { closeSync(fd); }
}
function open(root: string, path: string) {
    locate(root,path);
    const {folder,name} = parted(path);
    return within(root,folder,(at,verify) => read(at,name,verify));
}

export function listFolder(root: string, folder: string): {entries: Entry[]; truncated: boolean} {
    const target = locate(root,folder);
    if (!reach(() => lstatSync(target)).isDirectory()) throw missing();
    const all = within(root,folder,(at,verify) => {
        const found = reach(() => readdirSync(at,{withFileTypes:true}));
        verify();
        return found;
    }).filter(e => e.name.toLowerCase() !== ".git");
    const entries = all.flatMap((e): Entry[] => {
        const kind = e.isDirectory() ? "folder" : e.isFile() ? "file" : e.isSymbolicLink() ? "link" : undefined;
        return kind ? [{name:e.name,kind}] : [];
    });
    const order = new Intl.Collator("ko",{numeric:true});
    entries.sort((a,b) => Number(b.kind === "folder") - Number(a.kind === "folder") || order.compare(a.name,b.name));
    return {entries:entries.slice(0,maxEntries),truncated:entries.length > maxEntries};
}

/** `known`: the revision the page already shows. The text is left out if it is still current. */
export function readText(root: string, path: string, known?: string) {
    const {bytes} = open(root,path);
    const revision = digest(bytes);
    if (known === revision) return {revision};
    if (bytes.includes(0)) throw new ServerError("file-binary","Binary files cannot be edited.");
    try { return {revision,text:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)}; }
    catch { throw new ServerError("file-binary","Only UTF-8 text files can be edited."); }
}

const changed = (now: string) => new ServerError("changed","Another program changed this file. Compare before you save.",{revision:now});
/** Creates a file that must not exist, for example one that was deleted while the user edited it. */
function create(root: string, path: string, wanted: Buffer) {
    const parts = partsOf(path), {folder,name} = parted(path);
    // Its folder may have gone with it. Each one is made inside of a folder that was checked.
    for (let depth = 0; depth < parts.length - 1; depth++) within(root,parts.slice(0,depth).join("/"),at => {
        try { inFolder(() => mkdirSync(join(at,parts[depth]))); }
        catch (error) { if (!isOneOf(error,["EEXIST"])) throw error; }
    });
    within(root,folder,(at,verify) => {
        const target = join(at,name);
        let fd: number;
        verify();
        try { fd = inFolder(() => openSync(target,"wx",0o666)); }
        catch (error) {
            if (!isOneOf(error,["EEXIST"])) throw error;
            const now = digest(read(at,name,verify).bytes);
            // The same save again, after its answer was lost.
            if (now === digest(wanted)) return;
            throw changed(now);
        }
        try {
            try { writeFileSync(fd,wanted); fsyncSync(fd); }
            finally { closeSync(fd); }
        } catch (error) {
            try { unlinkSync(target); } catch { /* already deleted */ }
            throw error;
        }
    });
}

/** Replaces the file in one step, only while it still has the revision the user edited. Null means that there is no file.
 *  Repeating the same save is harmless: the file then already has the wanted content. */
export function writeText(root: string, path: string, text: string, expected: string | null) {
    const wanted = Buffer.from(text,"utf8"), revision = digest(wanted);
    if (wanted.length > maxBytes) throw new ServerError("file-large","Only text files up to 2 MB can be saved.");
    if (expected === null) create(root,path,wanted); else replace(root,path,wanted,expected);
    if (digest(open(root,path).bytes) !== revision) throw new ServerError("unconfirmed","The saved content could not be confirmed. Read the file again.");
    return {revision};
}
function replace(root: string, path: string, wanted: Buffer, expected: string) {
    locate(root,path);
    const {folder,name} = parted(path);
    within(root,folder,(at,verify) => {
        const before = read(at,name,verify), current = digest(before.bytes);
        if (current === digest(wanted)) return;
        if (current !== expected) throw changed(current);
        // Replacing needs only the folder, so it would pass over the protection of the file and leave its other names behind.
        // Writing through a second name could reach a file of another project.
        writing(() => accessSync(join(at,name),constants.W_OK),() => new ServerError("file-readonly","This file is write-protected. Nothing was saved."));
        if (before.names > 1) throw new ServerError("file-shared","This file has other names (hard links). Nothing was saved.");
        const temporary = join(at,"." + name.slice(0,80) + "." + randomUUID().slice(0,8) + ".ccc");
        const fd = inFolder(() => openSync(temporary,"wx",0o600));
        try {
            try { writeFileSync(fd,wanted); fchmodSync(fd,before.mode); fsyncSync(fd); }
            finally { closeSync(fd); }
            const latest = digest(read(at,name,verify).bytes);
            if (latest !== expected) throw changed(latest);
            inFolder(() => renameSync(temporary,join(at,name)));
        } catch (error) {
            try { unlinkSync(temporary); } catch { /* already renamed */ }
            throw error;
        }
    });
}
