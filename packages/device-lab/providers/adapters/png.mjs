import { crc32, deflate } from "zlib";
import { promisify } from "util";

const compress = promisify(deflate);
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function chunk(type, data) {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
}
/** Encodes rows of blue, green, red, unused bytes. Speed matters more than size here. */
export async function encodeBgrxPng(pixels, width, height) {
    const rows = Buffer.allocUnsafe((width * 3 + 1) * height);
    let to = 0;
    for (let y = 0, from = 0; y < height; y++) {
        rows[to++] = 0;
        for (let x = 0; x < width; x++, from += 4) {
            rows[to++] = pixels[from + 2];
            rows[to++] = pixels[from + 1];
            rows[to++] = pixels[from];
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", await compress(rows, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}
