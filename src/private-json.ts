import { lstatSync, readFileSync } from "node:fs";

/** `unsafe`: not a regular file that only this user can read, or larger than `limit`. `damaged`: not JSON. */
export type PrivateJson = {kind: "missing" | "unsafe" | "damaged"} | {kind: "value"; value: unknown};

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
