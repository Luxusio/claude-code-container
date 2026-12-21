import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";

export const maxBytes = 2 * 1024 * 1024;
const maxEntries = 1000;
export interface Entry { name: string; kind: "folder" | "file" | "link" }

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const missing = () => new ServerError("file-missing","The file no longer exists. Refresh the list.");
const linked = () => new ServerError("file-link","CCC does not follow links here. Open the target through its own project.");

/** Turns a relative path of the page into a path below `root`. A link anywhere on the way is refused,
 *  because it could lead into another project. */
function locate(root: string, path: string) {
    const parts = path === "" ? [] : path.split("/");
    if (path.includes("\0") || parts.some(p => !p || p === "." || p === "..") || (process.platform === "win32" && /[\\:]/.test(path)))
        throw new ServerError("file-outside","Select a file inside this folder.");
    // Hooks and configuration in there run programs. The Git panel is the way to change a repository.
    if (parts.some(p => /^(\.git[. ]*|git~\d+)$/i.test(p))) throw new ServerError("file-refused","Git's own data is not edited here.");
    let target: string, real: string;
    // The registered folder may be written in another letter case on this file system.
    try { target = join(realpathSync.native(root),...parts); real = realpathSync.native(target); }
    catch { throw missing(); }
    if (real !== target) throw linked();
    return target;
}
function open(root: string, path: string) {
    if (!path) throw new ServerError("file-outside","Select a file.");
    const target = locate(root,path);
    let fd: number;
    try { fd = openSync(target,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
    catch { throw missing(); }
    try {
        const stat = fstatSync(fd), now = lstatSync(target);
        if (!stat.isFile()) throw new ServerError("file-refused","Only ordinary files can be opened.");
        // The path was checked before it was opened. Make sure both saw the same file.
        if (now.ino !== stat.ino || now.dev !== stat.dev || realpathSync.native(target) !== target) throw linked();
        if (stat.size > maxBytes) throw new ServerError("file-large","Only text files up to 2 MB can be opened.");
        return {target,mode:stat.mode & 0o7777,bytes:readFileSync(fd)};
    } finally { closeSync(fd); }
}

export function listFolder(root: string, folder: string): {entries: Entry[]; truncated: boolean} {
    const target = locate(root,folder);
    if (!lstatSync(target).isDirectory()) throw missing();
    const all = readdirSync(target,{withFileTypes:true}).filter(e => e.name.toLowerCase() !== ".git");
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

/** Replaces the file in one step, only while it still has the revision the user edited.
 *  Repeating the same save is harmless: the file then already has the wanted content. */
export function writeText(root: string, path: string, text: string, expected: string) {
    const wanted = Buffer.from(text,"utf8"), revision = digest(wanted);
    if (wanted.length > maxBytes) throw new ServerError("file-large","Only text files up to 2 MB can be saved.");
    const before = open(root,path), current = digest(before.bytes);
    if (current === revision) return {revision};
    const changed = (now: string) => new ServerError("changed","Another program changed this file. Compare before you save.",{revision:now});
    if (current !== expected) throw changed(current);
    const temporary = join(dirname(before.target),"." + basename(before.target).slice(0,80) + "." + randomUUID().slice(0,8) + ".ccc");
    const fd = openSync(temporary,"wx",0o600);
    try {
        try { writeFileSync(fd,wanted); fchmodSync(fd,before.mode); fsyncSync(fd); }
        finally { closeSync(fd); }
        const latest = digest(open(root,path).bytes);
        if (latest !== expected) throw changed(latest);
        renameSync(temporary,before.target);
    } catch (error) {
        try { unlinkSync(temporary); } catch { /* already renamed */ }
        throw error;
    }
    if (digest(open(root,path).bytes) !== revision) throw new ServerError("unconfirmed","The saved content could not be confirmed. Read the file again.");
    return {revision};
}
