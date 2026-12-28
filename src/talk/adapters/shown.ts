import { tmpdir } from "node:os";
import { basename, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { readFileNow, UnsafeFile } from "@ccc/safe-files";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { isElsewhere, realPath } from "../../real-path.js";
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
const real = (path: string) => { try { return realPath(path); } catch { return undefined; } };
/** `root` and `path` are real. A program in a container may swap a folder between them for a link at any moment. */
function readPlain(root: string, path: string) {
    try { return readFileNow(path,maxFileBytes,root); }
    catch (error) {
        if (!(error instanceof UnsafeFile)) throw error;
        throw new NotShown(error.trouble === "large" ? "A file may have at most " + maxFileBytes / 1024 / 1024 + " MB" : error.trouble === "special" ? "This is no file" : "The folder changed meanwhile");
    }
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
    const taken = (root: string, path: string) => {
        if (!mayShow(relative(root,path))) throw refused;
        return {name:basename(path),bytes:readPlain(root,path)};
    };
    for (const {root:folder,below = "."} of folders) {
        const root = real(folder), there = container && posix.join("/project",getProjectId(folder)), own = there && file.startsWith(there + "/") ? join(root ?? folder,file.slice(there.length + 1)) : resolve(root ?? folder,below,file);
        const path = root && !isElsewhere(own,root) ? real(own) : undefined;
        // The folder of the session itself may lie below one with sign-in data. Only what leads on from there tells.
        if (root && path && inside(root,path)) {
            if (!mayShow(inside(root,own) ? relative(root,own) : basename(own))) throw refused;
            return taken(root,path);
        }
    }
    if (!mayShow(file)) throw refused;
    if (container) {
        const found = file.startsWith("/tmp/") ? await readInContainer(container,file) : undefined;
        if (found) {
            if (!mayShow(found.path)) throw refused;
            return {name:posix.basename(found.path),bytes:found.bytes};
        }
    } else {
        const root = real(temporary), path = isAbsolute(file) && !isElsewhere(file,temporary) ? real(file) : undefined;
        if (root && path && inside(root,path)) return taken(root,path);
    }
    throw new NotShown("There is no such file in the folder of this session or among its temporary files");
}
