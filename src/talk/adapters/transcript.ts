import { stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { openFile } from "@ccc/safe-files";
import { talk, unknown, type Told } from "../domain/entry.js";
import { isPacked, mostUnpacked, pieces } from "./pieces.js";

/** Of a long conversation only the end is read. */
const longest = 8 * 1024 * 1024, chunk = 256 * 1024, longestLine = 64 * 1024 * 1024;

/** Follows one conversation file. The CLI only adds to it, so each look reads what is new. `root`: the folder in which it has to lie. */
export function transcript(path: string, meaning: (line: unknown, number: number) => Told[], root?: string) {
    let known = talk(), at = 0, number = 0, rest = "", decoder = new StringDecoder("utf8"), skipped = false, isCut = false, version = 0, packedAt = "", going: Promise<void> | undefined;
    function begin(from: number) {
        known = talk();
        at = from;
        number = 0;
        rest = "";
        decoder = new StringDecoder("utf8");
        // The first line is cut then.
        skipped = isCut = from > 0;
        version++;
    }
    /** All lines that these bytes end. */
    function take(bytes: Buffer) {
        const lines = (rest + decoder.write(bytes)).split("\n");
        rest = lines.pop()!;
        // No line of a conversation is this long.
        if (rest.length > longestLine) { rest = ""; isCut = skipped = true; known.take(unknown); version++; }
        for (const line of lines) {
            number++;
            if (isCut) { isCut = false; continue; }
            if (!line.trim()) continue;
            let value: unknown;
            try { value = JSON.parse(line); } catch { known.take(unknown); version++; continue; }
            for (const told of meaning(value,number)) { known.take(told); version++; }
        }
    }
    /** Nobody adds to a compressed file. It is read again only if another one took its place. */
    async function unpack() {
        const {size,mtimeMs} = await stat(path), now = size + ":" + mtimeMs;
        if (now === packedAt) return;
        const file = await openFile(path,root);
        packedAt = now;
        begin(0);
        let total = 0;
        try {
            for await (const piece of pieces(file,0,size,true)) {
                take(piece);
                if ((total += piece.length) > mostUnpacked) { skipped = true; return; }
            }
            take(Buffer.from("\n"));
        } catch (error) {
            // Damaged. What came before that place is shown.
            if (!/^(ZSTD_|Z_|ERR_)/.test((error as NodeJS.ErrnoException).code ?? "")) { packedAt = ""; throw error; }
            known.take(unknown); version++;
        }
    }
    async function look() {
        if (isPacked(path)) { await unpack(); return; }
        const {size} = await stat(path);
        if (size < at || size - at > longest) begin(Math.max(0,size - longest));
        if (size === at) return;
        const file = await openFile(path,root), buffer = Buffer.alloc(chunk);
        try {
            while (at < size) {
                const {bytesRead} = await file.read(buffer,0,Math.min(chunk,size - at),at);
                if (!bytesRead) break;
                at += bytesRead;
                take(buffer.subarray(0,bytesRead));
            }
        } finally { await file.close(); }
    }
    return {
        path,
        /** Looks once more. Two that ask at the same time share one look. */
        async read() {
            await (going ??= look().finally(() => { going = undefined; }));
            const {entries,more,missed} = known.read();
            return {entries,more:more || skipped,missed,version};
        },
    };
}
export type Transcript = ReturnType<typeof transcript>;
