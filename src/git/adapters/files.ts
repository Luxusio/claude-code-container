import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isElsewhere, realPath } from "../../real-path.js";
import { RepositoryError, type GitLink } from "../../repository/domain/index.js";

export const digest = (...parts: (string | Buffer)[]) => {
    const hash = createHash("sha256");
    for (const part of parts) hash.update(part).update("\0");
    return hash.digest("hex").slice(0,24);
};
/** Size, times and inode of a working file. Changes with every rewrite and needs no reading. */
export async function fileState(cwd: string, path: string) {
    try {
        const s = await lstat(join(cwd,path),{bigint:true});
        return [s.mode,s.size,s.mtimeNs,s.ctimeNs,s.ino].join(".");
    } catch { return "missing"; }
}
const program = /\.(exe|dll|node|com|scr|ocx)$/i;
/** Whether Windows keeps this file from being replaced, because another program has it open or runs it. Git would go on without
 *  it, some commands even without an error, and what stays would look like an edit of the user. */
export async function isHeld(path: string) {
    const refused = (error: NodeJS.ErrnoException) => error.code === "EBUSY";
    // To its own name: this asks for the same right as deleting and changes nothing, not even a date.
    if (await rename(path,path).then(() => false,refused)) return true;
    return program.test(path) && await open(path,"r+").then(async file => { await file.close(); return false; },refused);
}
/** Whether another program of Windows lets nobody read this file, as Excel does with the small one beside an open table. */
export const isShut = (path: string) => open(path,"r").then(async file => { await file.close(); return false; },(error: NodeJS.ErrnoException) => error.code === "EBUSY");
/** A session can put a pipe or a device where Git keeps a small file. Opening one normally would stop the whole server. */
export function text(path: string, limit = 65536) {
    const file = openSync(path,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
        if (!fstatSync(file).isFile()) throw new RepositoryError("git-failed","This is not a Git file: " + path);
        const buffer = Buffer.alloc(limit + 1);
        let size = 0;
        for (let more = 1; more && size <= limit; size += more) more = readSync(file,buffer,size,buffer.length - size,null);
        if (size > limit) throw new RepositoryError("git-failed","This Git file is too large: " + path);
        return buffer.toString("utf8",0,size);
    } finally { closeSync(file); }
}
export const line = (path: string) => text(path).replace(/\r?\n$/,"");
export const real = (path: string) => { try { return realPath(path); } catch { return undefined; } };
/** The real place that a file of Git in `folder` names for the working tree at `tree`. Both may lie on the same network folder. */
export const named = (folder: string, name: string, tree = folder) => isElsewhere(name,tree) ? undefined : real(resolve(folder,name));
/** Reads the links between a folder and its Git directory. They are compared and never repaired. */
export function readLink(path: string): GitLink {
    const marker = join(path,".git");
    let stat;
    try { stat = lstatSync(marker); if (stat.isSymbolicLink()) stat = statSync(marker); }
    catch { return {kind:"none"}; }
    if (stat.isDirectory()) return existsSync(join(marker,"HEAD")) ? {kind:"repository",common:realPath(marker),directory:realPath(marker)} : {kind:"none"};
    let target: string | undefined;
    try { target = /^gitdir: (.+)$/.exec(line(marker))?.[1]; } catch { /* reported as broken */ }
    const directory = target && named(path,target);
    if (!directory) return {kind:"broken",reason:"source-missing"};
    try {
        // A submodule has a Git directory of its own, without a shared one.
        if (!existsSync(join(directory,"commondir"))) return existsSync(join(directory,"HEAD"))
            ? {kind:"repository",common:directory,directory} : {kind:"broken",reason:"source-missing"};
        const common = named(directory,line(join(directory,"commondir")),path);
        if (!common) return {kind:"broken",reason:"source-missing"};
        const back = named(directory,line(join(directory,"gitdir")),path);
        return back && back === real(marker) ? {kind:"worktree",common,directory} : {kind:"broken",reason:"path-mismatch"};
    } catch { return {kind:"broken",reason:"path-mismatch"}; }
}

/** The answer in place of Git's own. */
export const awayText = (away: string) => "fatal: The Git files of this folder lead to another computer. Correct or remove this entry, then try again: " + clear(away);

/** Text out of a repository for the user to read. A hidden sign must not push a part out of sight or change the order. */
export const clear = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu,sign => sign === "\n" || sign === "\t" ? sign : "\\u" + sign.codePointAt(0)!.toString(16).padStart(4,"0"));
/** Whether `path` is this folder or lies in it. */
export function within(folder: string, path: string) {
    const way = relative(folder,path);
    return way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way);
}
/** Whether a Git directory may name `common` as the shared one. Git also believes a main one that names any other folder. */
export const isOwnDirectory = (directory: string, common: string) => directory === common || dirname(directory) === real(join(common,"worktrees"));
/** Git for Windows refuses a longer GIT_DIR ("too big"), counted in bytes, whatever `core.longpaths` says. A letter of Korean has three. */
const longestDirectory = 220;
/** The Git directory as Git takes it in `cwd`: a long one is named from there, with the slashes that a hook gets to see. */
export const namedFrom = (cwd: string, directory: string, windows = process.platform === "win32") =>
    windows && Buffer.byteLength(directory) > longestDirectory ? relative(cwd,directory).replaceAll("\\","/") || "." : directory;
/** Git writes paths with these on Windows too, and runs commands there with its own shell, which wants them. */
export const slashes = (path: string) => process.platform === "win32" ? path.replaceAll("\\","/") : path;
/** Git before 2.48 writes the place of private settings into the folder of a new working copy. This puts in the real one. */
export function correctMarker(path: string, common: string) {
    const marker = join(path,".git"), target = resolve(path,line(marker).replace(/^gitdir: /,"")), directory = real(join(common,"worktrees",basename(target)));
    if (!directory || directory === target) return;
    // Git hides this file on Windows, and there a hidden file can be written but not created anew.
    const text = Buffer.from("gitdir: " + slashes(directory) + "\n");
    writeFileSync(marker,text,{flag:"r+"});
    truncateSync(marker,text.length);
}

export const names = (all: string[]) => all.slice(0,5).join(", ") + (all.length > 5 ? ` 외 ${all.length - 5}개` : "");
