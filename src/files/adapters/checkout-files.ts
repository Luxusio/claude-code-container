import { createHash } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { createBelow, exchangeIn, listIn, partsOf as plainParts, readIn, UnsafeFile, within as withinRoot, type Held, type Trouble } from "@ccc/safe-files";
import { ServerError } from "../../server/adapters/errors.js";

export const maxBytes = 2 * 1024 * 1024;
const maxEntries = 1000;
export interface Entry { name: string; kind: "folder" | "file" | "link" }

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const missing = () => new ServerError("file-missing","The file no longer exists. Refresh the list.");
const linked = () => new ServerError("file-link","CCC does not follow links here. Open the target through its own project.");
const unsafe: Record<Trouble,() => ServerError> = {
    link:linked,
    special:() => new ServerError("file-refused","Only ordinary files can be opened."),
    large:() => new ServerError("file-large","Only text files up to 2 MB can be opened."),
    outside:() => new ServerError("file-outside","Select a file inside this folder."),
    changing:() => new ServerError("changing","Another program keeps replacing this file. Try again."),
};
const isOneOf = (error: unknown, codes: string[]) => codes.includes(String((error as NodeJS.ErrnoException)?.code));
/** Runs `use` and says why something in the folder cannot be reached. Only what is not there is missing: the page offers
 *  to create that again. A problem of the disk and an unexpected error stay what they are. */
function reach<T>(use: () => T): T {
    try { return use(); }
    catch (error) {
        if (error instanceof UnsafeFile) throw unsafe[error.trouble]();
        if (isOneOf(error,["ENOENT","ENOTDIR","ENAMETOOLONG"])) throw missing();
        if (isOneOf(error,["EACCES","EPERM"])) throw new ServerError("file-unreadable","CCC may not read this file or folder. Change its permissions.");
        if (isOneOf(error,["EBUSY"])) throw new ServerError("busy","Another program is using this file or folder. Close it there, then try again.");
        if (isOneOf(error,["ELOOP"])) throw linked();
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
const inFolder = <T>(use: () => T): T => writing(() => {
    try { return use(); }
    catch (error) {
        // A new file was just made in the same folder, so that one is not the reason.
        if (process.platform === "win32" && (error as NodeJS.ErrnoException)?.syscall === "rename" && isOneOf(error,["EPERM","EACCES","EBUSY"]))
            throw new ServerError("busy","Another program has this file open. Close it there, then save again. Nothing was saved.");
        throw error;
    }
},() => new ServerError("folder-readonly","The folder of this file is write-protected. Nothing was saved."));

/** `.git`, Windows trailing dots/spaces, and NTFS 8.3 short names (both `GIT~n` and hash-collision `GIxxxx~n`). */
const isGitName = (name: string) => /^(\.git|git~\d+|gi[0-9a-f]{4}~\d+)$/i.test(name.replace(/[. ]+$/,""));
const isWinDevice = (name: string) => /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])( *\.|$)/i.test(name.replace(/[. ]+$/,""));

function partsOf(path: string) {
    const parts = reach(() => plainParts(path));
    // Hooks and configuration in there run programs. The Git panel is the way to change a repository.
    if (parts.some(isGitName)) throw new ServerError("file-refused","Git's own data is not edited here.");
    if (process.platform === "win32" && parts.some(isWinDevice)) throw new ServerError("file-refused","Only ordinary files can be opened.");
    return parts;
}
/** A link anywhere on the way is refused, because it could lead into another project. */
function within<T>(root: string, folder: string, use: (held: Held) => T): T {
    partsOf(folder);
    return reach(() => withinRoot(root,folder,use));
}
function parted(path: string) {
    const parts = partsOf(path), name = parts.pop();
    if (name === undefined) throw new ServerError("file-outside","Select a file.");
    return {folder:parts.join("/"),name};
}
const read = (held: Held, name: string) => reach(() => readIn(held,name,maxBytes));
function open(root: string, path: string) {
    const {folder,name} = parted(path);
    return within(root,folder,held => read(held,name));
}

export function listFolder(root: string, folder: string): {entries: Entry[]; truncated: boolean} {
    const all = within(root,folder,held => reach(() => listIn(held))).filter(e => !isGitName(e.name));
    const entries = all.flatMap((e): Entry[] => {
        const kind = e.isDirectory() ? "folder" : e.isFile() ? "file" : e.isSymbolicLink() ? "link" : undefined;
        return kind ? [{name:e.name,kind}] : [];
    });
    const order = new Intl.Collator("ko",{numeric:true});
    entries.sort((a,b) => Number(b.kind === "folder") - Number(a.kind === "folder") || order.compare(a.name,b.name));
    return {entries:entries.slice(0,maxEntries),truncated:entries.length > maxEntries};
}

/** `known`: the revision the page already shows. The text is left out if it is still current. `mode`: the permissions, for the case that the
 *  file has to be made again. */
export function readText(root: string, path: string, known?: string) {
    const {bytes,mode:all} = open(root,path);
    const revision = digest(bytes), mode = all & 0o777;
    if (known === revision) return {revision,mode};
    if (bytes.includes(0)) throw new ServerError("file-binary","Binary files cannot be edited.");
    try { return {revision,mode,text:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)}; }
    catch { throw new ServerError("file-binary","Only UTF-8 text files can be edited.",{encoding:true}); }
}

const changed = (now: string) => new ServerError("changed","Another program changed this file. Compare before you save.",{revision:now});
/** Creates a file that must not exist, for example one that was deleted while the user edited it. Its folder may have gone with it. */
function create(root: string, path: string, wanted: Buffer, mode?: number) {
    partsOf(path);
    try { inFolder(() => { createBelow(root,path,wanted,{flush:true,mode,exact:mode !== undefined}); }); }
    catch (error) {
        if (!isOneOf(error,["EEXIST"])) throw error;
        const now = digest(open(root,path).bytes);
        // The same save again, after its answer was lost.
        if (now !== digest(wanted)) throw changed(now);
    }
}

function hasLoneSurrogate(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xDC00 && next <= 0xDFFF) i++;
            else return true;
        } else if (code >= 0xDC00 && code <= 0xDFFF) {
            return true;
        }
    }
    return false;
}

/** Replaces the file in one step, only while it still has the revision the user edited. Null means that there is no file.
 *  Repeating the same save is harmless: the file then already has the wanted content. `mode`: the permissions of a file that is made. */
export function writeText(root: string, path: string, text: string, expected: string | null, mode?: number) {
    if (Buffer.byteLength(text,"utf8") > maxBytes) throw new ServerError("file-large","Only text files up to 2 MB can be saved.");
    if (text.includes("\0") || hasLoneSurrogate(text)) throw new ServerError("file-binary","Only valid UTF-8 text without NUL bytes can be saved.");
    const wanted = Buffer.from(text,"utf8"), revision = digest(wanted);
    if (expected === null) create(root,path,wanted,mode); else replace(root,path,wanted,expected);
    let confirmed: Buffer;
    try { confirmed = open(root,path).bytes; }
    catch { throw new ServerError("unconfirmed","The saved content could not be confirmed. Read the file again."); }
    if (digest(confirmed) !== revision) throw new ServerError("unconfirmed","The saved content could not be confirmed. Read the file again.");
    return {revision};
}
function replace(root: string, path: string, wanted: Buffer, expected: string) {
    const {folder,name} = parted(path);
    within(root,folder,held => {
        const before = read(held,name), current = digest(before.bytes);
        if (current === digest(wanted)) return;
        if (current !== expected) throw changed(current);
        // Replacing needs only the folder, so it would pass over the protection of the file and leave its other names behind.
        // Writing through a second name could reach a file of another project.
        writing(() => accessSync(join(held.at,name),constants.W_OK),() => new ServerError("file-readonly","This file is write-protected. Nothing was saved."));
        if (before.names > 1) throw new ServerError("file-shared","This file has other names (hard links). Nothing was saved.");
        inFolder(() => { exchangeIn(held,name,wanted,before,() => {
            const latest = digest(read(held,name).bytes);
            if (latest !== expected) throw changed(latest);
        }); });
    });
}
