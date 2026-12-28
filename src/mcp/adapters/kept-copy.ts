import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { readBelow, removeBelow, replaceBelow } from "@ccc/safe-files";

// Containers mount or share these files, so they are written in place. A full disk or a sudden end would leave half of one. Until the new
// text is complete, the earlier one lies beside the file, for this user alone.

const copyOf = (file: string) => basename(file) + ".ccc-copy";

/** `write` puts a text into the file. If it fails, the earlier text comes back. */
export function writeWithCopy(file: string, before: string, text: string, write: (text: string) => void): void {
    replaceBelow(dirname(file),copyOf(file),before,{mode:0o600,flush:true});
    try { write(text); }
    catch (error) {
        // The copy stays if this does not succeed either.
        try { write(before); } catch { throw error; }
        removeBelow(dirname(file),copyOf(file));
        throw error;
    }
    removeBelow(dirname(file),copyOf(file));
}
/** The text of the file. If a write of CCC was cut off, the earlier text is put back first. */
export function readWithCopy(file: string, longest: number, text: string, isWhole: (text: string) => boolean, write: (text: string) => void): string {
    const folder = dirname(file), copy = copyOf(file);
    if (!existsSync(file + ".ccc-copy")) return text;
    if (!isWhole(text)) {
        text = readBelow(folder,copy,longest).toString("utf8");
        write(text);
        console.warn(`[ccc] ${file} was cut off while CCC wrote it. CCC put the earlier content back.`);
    }
    removeBelow(folder,copy);
    return text;
}
