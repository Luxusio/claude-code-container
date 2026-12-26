import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** A recorder writes the list of the pictures (`moov`) last. A file that is no MP4 at all is not judged here. */
export function isUnfinishedMp4(path: string): boolean {
    let file: number;
    try { file = openSync(path, "r"); } catch { return false; }
    try {
        const { size } = fstatSync(file), head = Buffer.alloc(16);
        if (size === 0) return true;
        for (let at = 0; at + 8 <= size;) {
            readSync(file, head, 0, 16, at);
            const type = head.toString("latin1", 4, 8), short = head.readUInt32BE(0);
            if (at === 0 && type !== "ftyp") return false;
            if (type === "moov") return at + short > size;
            const length = short === 1 ? Number(head.readBigUInt64BE(8)) : short;
            // Its length comes with the end, too.
            if (length < 8) return true;
            at += length;
        }
        return true;
    } finally { closeSync(file); }
}
