import { stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { openFile } from "@ccc/safe-files";
import { talk, unknown, type Told } from "../domain/entry.js";
import { isPacked, mostUnpacked, pieces } from "./pieces.js";

/** Of a long conversation only the end is read. */
const longest = 8 * 1024 * 1024, chunk = 256 * 1024, longestLine = 64 * 1024 * 1024;

const unpackedName = (path: string) => path.replace(/\.zst$/,"");
/** Follows the files of one conversation, the oldest first. The CLI only adds to the last one, so each look reads what is new. `root`: the folder in which they have to lie. */
export function transcript(given: string[], meaning: (line: unknown, number: number, path: string) => Told[], root?: string) {
    let paths = given, on = -1, known = talk(), at = 0, number = 0, rest = "", decoder = new StringDecoder("utf8"), skipped = false, isCut = false, version = 0, packedAt = "", going: Promise<void> | undefined;
    function begin(from: number) {
        known = talk();
        number = 0;
        // The first line is cut then.
        skipped = isCut = from > 0;
        enter(from);
        version++;
    }
    function enter(from: number) {
        at = from;
        rest = packedAt = "";
        decoder = new StringDecoder("utf8");
    }
    /** Begins so far before the end as CCC reads. */
    async function open() {
        let left = longest, i = paths.length - 1, size = (await stat(paths[i])).size;
        while (i > 0 && left > size) { left -= size; i--; ({size} = await stat(paths[i])); }
        on = i;
        begin(isPacked(paths[i]) ? 0 : Math.max(0,size - left));
        if (i > 0) skipped = true;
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
            for (const told of meaning(value,number,paths[on])) { known.take(told); version++; }
        }
    }
    /** Nobody adds to a compressed file. It is read again only if another one took its place. */
    async function unpack(path: string) {
        const {size,mtimeMs} = await stat(path), now = size + ":" + mtimeMs;
        if (now === packedAt) return;
        const file = await openFile(path,root);
        // Another one took its place, so what the old one said does not count.
        if (packedAt) { file.close().catch(() => undefined); on = -1; await look(); return; }
        packedAt = now;
        let total = 0;
        try {
            for await (const piece of pieces(file,0,size,true)) {
                take(piece);
                if ((total += piece.length) > mostUnpacked) { skipped = true; return; }
            }
            take(Buffer.from("\n"));
        } catch (error) {
            // Damaged. What came before that place is shown.
            if (!/^(ZSTD_|Z_|ERR_)/.test((error as NodeJS.ErrnoException).code ?? "")) { on = -1; throw error; }
            known.take(unknown); version++;
        }
    }
    async function look() {
        if (on < 0) await open();
        for (;;) {
            await readOn(paths[on]);
            if (on >= paths.length - 1) return;
            // The last line has no end if Codex was stopped there.
            if (rest) take(Buffer.from("\n"));
            on++;
            enter(0);
        }
    }
    async function readOn(path: string) {
        if (isPacked(path)) { await unpack(path); return; }
        const {size} = await stat(path);
        if (size < at || size - at > longest) await open();
        if (paths[on] !== path) { await readOn(paths[on]); return; }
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
        /** The files that there are now. False: these are others than before, so the conversation has to be read from its beginning. */
        goOn(now: string[]) {
            const isSame = now.length >= paths.length && paths.every((p,i) => unpackedName(p) === unpackedName(now[i])) && (on < 0 || paths[on] === now[on]);
            if (isSame) paths = now;
            return isSame;
        },
        /** Looks once more. Two that ask at the same time share one look. */
        async read() {
            await (going ??= look().finally(() => { going = undefined; }));
            const {entries,more,missed} = known.read();
            return {entries,more:more || skipped,missed,version};
        },
    };
}
export type Transcript = ReturnType<typeof transcript>;
