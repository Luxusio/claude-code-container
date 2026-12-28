import { createHash } from "node:crypto";
import { existsSync, statSync, truncateSync, writeFileSync } from "fs";
import { join } from "node:path";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { readFileNow } from "@ccc/safe-files";
import { locksDir } from "../../home-layout.js";
import { readWithCopy, writeWithCopy } from "./kept-copy.js";

// The claude.json of a profile holds everything that Claude remembers. Running containers mount this very file and write it too, so it is
// never replaced by another file, and no reader may find it empty or cut off.

/** More than any CLI writes into its settings, so that a file without an end does not fill the memory. */
export const longestDocument = 256 * 1024 * 1024;
/** Editors of Windows can put a mark before the text, which no JSON may begin with. */
export const textOf = (file: string) => readFileNow(file,longestDocument).toString("utf8").replace(/^\uFEFF/,"");
const isJson = (text: string) => { try { JSON.parse(text); return true; } catch { return false; } };

/** One process of CCC at a time reads and writes the file. */
export function withClaudeDocument<T>(file: string, operation: () => T): T {
    const key = createHash("sha256").update(file).digest("hex");
    return withSharedMutationLock(join(locksDir(),`claude-json-${key}.lock`),operation,{waitMs:60_000});
}
/** Claude may be saving at this moment. Only what stays unreadable is damaged. */
export function readClaudeDocument(file: string): string {
    let text = textOf(file);
    for (let tries = 0; tries < 5 && !isJson(text); tries++) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
        text = textOf(file);
    }
    return readWithCopy(file,longestDocument,text,isJson,earlier => { writeOver(file,earlier); });
}
export function writeClaudeDocument(file: string, text: string): void {
    if (!existsSync(file)) return writeFileSync(file,text,{mode:0o600,flush:true});
    const before = textOf(file);
    // Nothing is lost of a file that was damaged before.
    if (isJson(before)) writeWithCopy(file,before,text,next => { writeOver(file,next); });
    else writeOver(file,text);
}
/** Writes over the present text before the rest of it is cut off. Spaces after the end keep it readable until then. */
function writeOver(file: string, text: string): void {
    const length = Buffer.byteLength(text), before = statSync(file).size;
    writeFileSync(file,text + " ".repeat(Math.max(0,before - length)),{flag:"r+",flush:true});
    if (before > length) truncateSync(file,length);
}
