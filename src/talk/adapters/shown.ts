import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import { getProjectId } from "../../utils.js";
import { mayShow, nothingShown, shownLimits, type ShownState } from "../domain/shown.js";
import { maxFileBytes } from "./attachments.js";

const id = z.string().max(200), percent = z.number().min(0).max(100);
const state = z.object({
    shown:z.array(z.object({id,at:z.number(),session:id,conversation:id.optional(),caption:z.string().max(shownLimits.caption).optional(),by:id.optional(),
        files:z.array(z.object({id,name:z.string().max(200),size:z.number()})).max(shownLimits.files)})),
    pins:z.record(id,z.array(z.object({x:percent,y:percent,text:z.string().max(shownLimits.words)}))),
});
/** Which files sessions gave the user, for each project. The files themselves lie with the attached ones. */
export const shownStore = (project: string) => jsonStore<ShownState>({file:"shown/" + project + ".json",version:1,schema:state,initial:nothingShown});

/** Why a file is not shown, for the agent that wants to show it. */
export class NotShown extends Error {}
/** Where a session works: its folders on this computer, and its container if it has one. */
export interface Ground { folders: {root: string; below?: string}[]; container?: PreparedDocker }

const inside = (folder: string, path: string) => { const way = relative(folder,path); return way !== "" && way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way); };
const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
/**
 * Opens a file whose folders a program in a container may swap for links at any moment. From inside of a folder its real
 * place no longer changes, whatever happens to its name. Without a pause, so that nobody else sees the other folder.
 */
function openWithin(root: string, path: string) {
    const before = process.cwd();
    process.chdir(dirname(path));
    try {
        const folder = process.cwd();
        if (folder !== root && !inside(root,folder)) throw new NotShown("The folder changed meanwhile");
        // Not a pipe, which would never end, and not a link that was put there meanwhile.
        return openSync("." + sep + basename(path),constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    } finally { process.chdir(before); }
}
function readPlain(root: string, path: string) {
    const handle = openWithin(root,path);
    try {
        const stat = fstatSync(handle);
        if (!stat.isFile()) throw new NotShown("This is no file");
        if (stat.size > maxFileBytes) throw new NotShown("A file may have at most " + maxFileBytes / 1024 / 1024 + " MB");
        return readFileSync(handle);
    } finally { closeSync(handle); }
}
/** From the temporary folder of a container, which this computer does not see. */
async function readInContainer({invocation,containerId}: PreparedDocker, path: string) {
    const send = `f=$(readlink -f -- "$1") && case "$f" in /tmp/*) ;; *) exit 3;; esac && [ -f "$f" ] && [ "$(stat -c %s -- "$f")" -le ${maxFileBytes} ] && printf '%s\\0' "$f" && cat -- "$f"`;
    const child = bindNativeRuntimeInvocation(invocation).spawn(["exec",containerId,"/bin/sh","-c",send,"ccc",path],{stdio:["ignore","pipe","ignore"]});
    const timer = setTimeout(() => child.kill("SIGKILL"),60_000), parts: Buffer[] = [];
    let size = 0;
    child.stdout?.on("data",(part: Buffer) => { size += part.length; if (size > maxFileBytes + 8192) child.kill("SIGKILL"); else parts.push(part); });
    const code = await new Promise<number | null>(done => { child.once("error",() => done(null)); child.once("close",done); }).finally(() => clearTimeout(timer));
    const all = Buffer.concat(parts), end = all.indexOf(0);
    return code === 0 && end >= 0 ? {path:all.subarray(0,end).toString("utf8"),bytes:all.subarray(end + 1)} : undefined;
}

/** Reads a file that a session gives the user. Only from its own folders and from the folder for temporary files, also after links were followed. */
export async function readShown({folders,container}: Ground, file: string, temporary = tmpdir()): Promise<{name: string; bytes: Buffer}> {
    const refused = new NotShown("Files that can hold keys or sign-in data are not shown");
    if (!mayShow(file)) throw refused;
    const taken = (root: string, path: string) => {
        if (!mayShow(relative(root,path))) throw refused;
        return {name:basename(path),bytes:readPlain(root,path)};
    };
    for (const {root:folder,below = "."} of folders) {
        const root = real(folder), there = container && posix.join("/project",getProjectId(folder)), own = there && file.startsWith(there + "/") ? join(root ?? folder,file.slice(there.length + 1)) : resolve(root ?? folder,below,file);
        const path = root && real(own);
        if (path && inside(root,path)) return taken(root,path);
    }
    if (container) {
        const found = file.startsWith("/tmp/") ? await readInContainer(container,file) : undefined;
        if (found) {
            if (!mayShow(found.path)) throw refused;
            return {name:posix.basename(found.path),bytes:found.bytes};
        }
    } else {
        const root = real(temporary), path = isAbsolute(file) ? real(file) : undefined;
        if (root && path && inside(root,path)) return taken(root,path);
    }
    throw new NotShown("There is no such file in the folder of this session or among its temporary files");
}
