import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cccHome, runDir } from "./home-layout.js";
import { pasteableArgument } from "./typed-command.js";

/** `unsafe`: not a regular file that only this user can read, or larger than `limit`. `damaged`: not JSON. */
export type PrivateJson = {kind: "missing" | "unsafe" | "damaged"} | {kind: "value"; value: unknown};

/** Changes with every change of the file. Undefined if there is none. */
function markOf(path: string) {
    try { const {dev,ino,size,mtimeNs,ctimeNs} = lstatSync(path,{bigint:true}); return [path,dev,ino,size,mtimeNs,ctimeNs].join(":"); }
    catch { return undefined; }
}
function frozen<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) for (const inner of Object.values(Object.freeze(value))) frozen(inner);
    return value;
}
/** `read` for those who only look: it runs again once the file has changed. All get the same value, so nobody can change it. */
export function remembered<T>(path: () => string, read: () => T): () => T {
    let known: {mark: string; value: T} | undefined;
    return () => {
        // Before the reading: a change meanwhile is noticed the next time.
        const mark = markOf(path());
        if (mark !== undefined && known?.mark === mark) return known.value;
        const value = frozen(read());
        known = mark === undefined ? undefined : {mark,value};
        return value;
    };
}

/** The name of a file that CCC refuses, for its error. After a home folder was copied by hand it has other rights or another owner, but all of
 *  its content: then with the `command` that makes everything private again, so that nobody has to move it away. */
export function refusedFile(path: string): {file: string; command?: string} {
    if (process.platform === "win32") return {file:path};
    try {
        const stat = lstatSync(path), places = [join(cccHome(),"server"),join(runDir(),"agents")].filter(place => existsSync(place)).map(place => pasteableArgument(place)).join(" ");
        if (!places || stat.isSymbolicLink()) return {file:path};
        const own = "chmod -R go-rwx " + places;
        if (stat.uid !== process.getuid!()) return {file:path,command:`sudo chown -R "$(id -un)" ${places} && ${own}`};
        return (stat.mode & 0o077) !== 0 ? {file:path,command:own} : {file:path};
    } catch { return {file:path}; }
}

/** The one checked read of a private state file. The caller decides what each outcome means for it, and checks the shape of the value. */
export function readPrivateJson(path: string, limit = Infinity): PrivateJson {
    let source: string;
    try {
        const stat = lstatSync(path);
        const foreign = process.getuid !== undefined && stat.uid !== process.getuid();
        const shared = process.platform !== "win32" && (stat.mode & 0o077) !== 0;
        if (!stat.isFile() || foreign || shared || stat.size > limit) return {kind:"unsafe"};
        source = readFileSync(path,"utf8");
    } catch (error) {
        const {code} = error as NodeJS.ErrnoException;
        if (code === "ENOENT") return {kind:"missing"};
        if (code === "EACCES") return {kind:"unsafe"};
        throw error;
    }
    try { return {kind:"value",value:JSON.parse(source)}; }
    catch { return {kind:"damaged"}; }
}
