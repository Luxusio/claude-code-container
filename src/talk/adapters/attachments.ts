import { randomUUID } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { ServerError } from "../../server/adapters/errors.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { plainName } from "../domain/files.js";

export const maxFileBytes = 30 * 1024 * 1024;
/** The same for a container. */
export const attachedInContainer = "/tmp/ccc-files";
const id = /^[0-9a-f-]{36}$/;
/** Of one project, so that a session can be allowed to read this folder and sees nothing of another project. */
export function attachmentFolder(project: string) {
    if (!id.test(project)) throw new ServerError("unknown-project","Select a registered project.");
    const folder = join(featureDirectory("attachments"),project);
    mkdirSync(folder,{recursive:true,mode:0o700});
    return folder;
}
/** Lies beside a file that the page got and no message names yet. No file gets such a name, see `plainName`. */
const unsent = ".unsent";
const unsentKeptMs = 30 * 86400000;
/** Kept as long as the user keeps it: the conversation of the CLI goes on naming this path.
 *  `waits`: only until a while has passed, unless `markSent` says that a message names it. */
export function keepFile(project: string, name: string, bytes: Buffer, waits = false) {
    const own = randomUUID(), folder = join(attachmentFolder(project),own), path = join(folder,plainName(name));
    mkdirSync(folder,{mode:0o700});
    try {
        if (waits) writeFileSync(join(folder,unsent),"",{flag:"wx",mode:0o600});
        writeFileSync(path,bytes,{flag:"wx",mode:0o600});
    }
    catch (error) { dropFile(project,own); throw error; }
    return {path,own};
}
/** Call it before a message with this file goes on its way. */
export function markSent(path: string) { rmSync(join(dirname(path),unsent),{force:true}); }
/** At every start of the server: files that the user chose and then did not send. */
export function removeUnsent(now: number, report: (error: unknown) => void) {
    const root = featureDirectory("attachments"), below = (folder: string) => readdirSync(folder,{withFileTypes:true}).filter(e => e.isDirectory() && id.test(e.name)).map(e => join(folder,e.name));
    try {
        for (const folder of below(root).flatMap(below)) {
            const mark = statSync(join(folder,unsent),{throwIfNoEntry:false});
            if (mark && now - mark.mtimeMs > unsentKeptMs) rmSync(folder,{recursive:true,force:true});
        }
    } catch (error) { report(error); }
}
/** Only for a file that nothing names yet. */
export function dropFile(project: string, own: string) {
    if (id.test(own)) rmSync(join(attachmentFolder(project),own),{recursive:true,force:true});
}
/** Containers have no mount for this. The bytes travel over the input of one docker exec, and the path there names the copy here. */
export async function copyIntoContainer({invocation,containerId}: PreparedDocker, own: string, name: string, bytes: Buffer) {
    // The input also ends when the copy is given up halfway.
    const receive = `d="${attachedInContainer}/$1"; mkdir -p "$d" && cat > "$d/.$$" && [ "$(wc -c < "$d/.$$")" -eq "$3" ] && chmod 644 "$d/.$$" && mv -f "$d/.$$" "$d/$2" || { rm -f "$d/.$$"; exit 1; }`;
    const child = bindNativeRuntimeInvocation(invocation).spawn(["exec","-i",containerId,"/bin/sh","-c",receive,"ccc",own,plainName(name),String(bytes.length)],{stdio:["pipe","ignore","ignore"]});
    const timer = setTimeout(() => child.kill("SIGKILL"),60_000);
    const code = await new Promise<number | null>(done => {
        child.once("error",() => done(null));
        child.once("close",done);
        child.stdin?.on("error",() => { /* the exit code tells */ });
        child.stdin?.end(bytes);
    }).finally(() => clearTimeout(timer));
    if (code !== 0) throw new ServerError("attachment-undelivered","The file could not be copied into the container. Check that it still runs.");
    return [attachedInContainer,own,plainName(name)].join("/");
}
/** Such a name leads to nothing but a file in the folder. An earlier CCC also kept names that `plainName` changes now. */
const isInside = (name: string) => !/^\.|[\x00-\x1f\x7f/\\:]/.test(name);
/** The name that a copy in a container got from `plainName`, back to that of the one file in this folder. */
function ownName(folder: string, name: string) {
    const all = readdirSync(folder).filter(isInside);
    return all.includes(name) ? name : all.find(other => plainName(other) === name) ?? name;
}
/** A file that CCC keeps for this project, by the path of any of its copies. Any other path in a conversation stays a name. */
export function keptFile(project: string, path: string) {
    const [own,named] = path.split(/[/\\]/).slice(-2);
    if (!own || !named || !id.test(own) || !isInside(named)) return undefined;
    const folder = join(attachmentFolder(project),own);
    try {
        const name = ownName(folder,named), file = join(folder,name), stat = lstatSync(file);
        return stat.isFile() && stat.size <= maxFileBytes ? {path:file,own,name,size:stat.size} : undefined;
    } catch { return undefined; }
}
/** Keeps a file of another project here too. */
export function copyKept(project: string, {path,own,name,size}: NonNullable<ReturnType<typeof keptFile>>) {
    const folder = join(attachmentFolder(project),own), to = join(folder,name);
    mkdirSync(folder,{recursive:true,mode:0o700});
    copyFileSync(path,to);
    return {path:to,own,name,size};
}
/** The same for the page. */
export function attached(project: string, path: string) {
    const found = keptFile(project,path);
    try { return found && readFileSync(found.path); } catch { return undefined; }
}
