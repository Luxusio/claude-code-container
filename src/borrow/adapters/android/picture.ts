import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { crc32, deflate } from "node:zlib";
import { Unfit } from "../../ports/index.js";
import type { Box } from "./windows.js";

/** What `screencap` gives without a format: a head of 16 bytes, on older Androids 12, and four bytes for each point. */
export function readCapture(raw: Buffer) {
    const width = raw.length > 16 ? raw.readUInt32LE(0) : 0, height = width && raw.readUInt32LE(4), format = width && raw.readUInt32LE(8), head = raw.length - width * height * 4;
    if (!width || !height || format !== 1 && format !== 2 || head !== 12 && head !== 16) throw new Unfit("Android gave no picture.");
    return {width,height,points:raw.subarray(head)};
}
const signature = Buffer.from([137,80,78,71,13,10,26,10]);
function chunk(name: string, data: Buffer) {
    const all = Buffer.alloc(data.length + 12);
    all.writeUInt32BE(data.length,0); all.write(name,4,"latin1"); data.copy(all,8); all.writeUInt32BE(crc32(all.subarray(4,data.length + 8)),data.length + 8);
    return all;
}
/** The same for the same look of this part of the screen. What lies over it does not count, like the clock. */
export function looksOf({width,height,points}: ReturnType<typeof readCapture>, {left,top,right,bottom}: Box, over: Box[]): string {
    const hash = createHash("sha256"), column = (x: number) => Math.min(width,Math.max(0,x)), from = column(left), to = column(right);
    for (let y = Math.max(0,top); y < Math.min(height,bottom); y++) {
        const row = Buffer.from(points.subarray((y * width + from) * 4,(y * width + to) * 4));
        for (const b of over) if (y >= b.top && y < b.bottom && b.right > from && b.left < to) row.fill(0,(Math.max(from,column(b.left)) - from) * 4,(Math.min(to,column(b.right)) - from) * 4);
        hash.update(row);
    }
    return hash.digest("hex");
}
/** A PNG that holds only what lies in `seen` and not in `over`. The rest never gets into it. */
export async function pictureOf({width,height,points}: ReturnType<typeof readCapture>, seen: Box[], over: Box[]) {
    const line = width * 3 + 1, rows = Buffer.alloc(line * height), column = (x: number) => Math.min(width,Math.max(0,x));
    const shown = new Uint8Array(width);
    for (let y = 0; y < height; y++) {
        const at = (b: Box) => y >= b.top && y < b.bottom;
        shown.fill(0);
        for (const b of seen) if (at(b)) shown.fill(1,column(b.left),column(b.right));
        for (const b of over) if (at(b)) shown.fill(0,column(b.left),column(b.right));
        // Each point as the difference to the one before it, which packs far better.
        const row = y * line, from = y * width * 4;
        rows[row] = 1;
        let red = 0, green = 0, blue = 0;
        for (let x = 0; x < width; x++) {
            const point = from + x * 4, to = row + 1 + x * 3, isShown = shown[x] === 1, r = isShown ? points[point] : 0, g = isShown ? points[point + 1] : 0, b = isShown ? points[point + 2] : 0;
            rows[to] = r - red; rows[to + 1] = g - green; rows[to + 2] = b - blue;
            red = r; green = g; blue = b;
        }
    }
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width,0); head.writeUInt32BE(height,4); head[8] = 8; head[9] = 2;
    return Buffer.concat([signature,chunk("IHDR",head),chunk("IDAT",await promisify<Buffer,object,Buffer>(deflate)(rows,{level:3})),chunk("IEND",Buffer.alloc(0))]);
}
