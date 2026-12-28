import type { FileHandle } from "node:fs/promises";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";

/** Codex compresses conversations that it does not go on with. */
export const isPacked = (path: string) => path.endsWith(".zst");
/** A compressed file has no end to begin at, so all of it is unpacked, but not more than this. */
export const mostUnpacked = 512 * 1024 * 1024;
/** The bytes of an open file between two places, unpacked if it is compressed. Closes the file. */
export async function* pieces(handle: FileHandle, from: number, size: number, packed: boolean): AsyncGenerator<Buffer> {
    // Not more than it had, however fast it grows.
    const file = handle.createReadStream({start:from,end:Math.max(from,size - 1)}), plain = packed ? createZstdDecompress() : undefined;
    if (plain) file.on("error",error => plain.destroy(error));
    try { yield* (plain ? file.pipe(plain) : file) as AsyncIterable<Buffer>; }
    finally { file.destroy(); plain?.destroy(); }
}
