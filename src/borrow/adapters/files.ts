import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { openFile, UnsafeFile } from "@ccc/safe-files";
import { placeInContainer } from "../../folder-access.js";

/** `below`: the folder of the project in which the session works, from which it names files. An agent in a container names the file as it sees it. The copy is taken once, so that nobody exchanges the file or a folder on the way afterwards. */
export async function withCopy<T>(root: string, below: string, path: string, use: (copy: string) => Promise<T>): Promise<T | {state: string; why: string}> {
    const inside = placeInContainer(root), at = path.startsWith(inside + "/") ? path.slice(inside.length + 1) : isAbsolute(path) ? relative(root,path) : join(below,path);
    const folder = mkdtempSync(join(tmpdir(),"ccc-app-"));
    try {
        const copy = join(folder,basename(at));
        try {
            const file = await openFile(join(root,at),root);
            try { await pipeline(file.createReadStream({autoClose:false}),createWriteStream(copy,{mode:0o600})); } finally { await file.close(); }
        } catch (error) {
            if (error instanceof UnsafeFile || ["ENOENT","ENOTDIR","EISDIR","EACCES"].includes((error as {code?: string}).code ?? "")) return {state:"refused",why:"There is no file " + path + " in the project that CCC can read."};
            throw error;
        }
        return await use(copy);
    } finally { rmSync(folder,{recursive:true,force:true,maxRetries:5}); }
}
