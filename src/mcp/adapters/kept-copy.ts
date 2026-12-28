import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { readBelow, removeBelow, replaceBelow } from "@ccc/safe-files";

// Containers mount or share these files, so they are written in place. A full disk or a sudden end would leave a mixture of two texts.
// Until the new text is complete, both lie beside the file, for this user alone.

const copyOf = (file: string) => basename(file) + ".ccc-copy";
/** The length of the earlier text comes first, then both texts. */
const packed = (before: string, next: string) => `ccc-copy ${Buffer.byteLength(before)}\n${before}${next}`;
function unpacked(copy: Buffer): {before: Buffer; next?: Buffer} {
    const head = /^ccc-copy (\d+)\n/.exec(copy.subarray(0,40).toString("latin1"));
    if (!head) return {before:copy}; // of an earlier CCC
    const start = head[0].length, end = start + Number(head[1]);
    return {before:copy.subarray(start,end),next:copy.subarray(end)};
}

/** `write` puts a text into the file. If it fails, the earlier text comes back. */
export function writeWithCopy(file: string, before: string, text: string, write: (text: string) => void): void {
    replaceBelow(dirname(file),copyOf(file),packed(before,text),{mode:0o600,flush:true});
    try { write(text); }
    catch (error) {
        // The copy stays if this does not succeed either.
        try { write(before); } catch { throw error; }
        removeBelow(dirname(file),copyOf(file));
        throw error;
    }
    removeBelow(dirname(file),copyOf(file));
}
/** Whether a write from one text to the other can have stopped here. Such a mixture can by chance be readable. */
function isBetween(found: Buffer, before: Buffer, next: Buffer): boolean {
    const text = found.toString("utf8").trimEnd();
    if (text === before.toString("utf8").trimEnd() || text === next.toString("utf8").trimEnd()) return false;
    // A disk that lost its power keeps the parts in any order, and those that it lacks are zero. Spaces cover the rest of a longer text.
    return found.length <= Math.max(before.length,next.length)
        && found.every((byte,i) => byte === before[i] || byte === (i < next.length ? next[i] : 32) || byte === 0);
}
/** The text of the file. If a write of CCC was cut off, the earlier text is put back first. What others wrote since then stays.
 *  `isWhole` decides for a copy of an earlier CCC, which lacks the new text. */
export function readWithCopy(file: string, longest: number, text: string, isWhole: (text: string) => boolean, write: (text: string) => void): string {
    const folder = dirname(file), copy = copyOf(file);
    if (!existsSync(file + ".ccc-copy")) return text;
    const {before,next} = unpacked(readBelow(folder,copy,2 * longest + 40));
    if (next ? isBetween(readBelow(folder,basename(file),longest),before,next) : !isWhole(text)) {
        text = before.toString("utf8");
        write(text);
        console.warn(`[ccc] ${file} was cut off while CCC wrote it. CCC put the earlier content back.`);
    }
    removeBelow(folder,copy);
    return text;
}
