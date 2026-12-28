import { crc32, deflate } from "zlib";
import { promisify } from "util";

const compress = promisify(deflate);
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** @param {string} type @param {Buffer} data */
function chunk(type, data) {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
}
/** The size of a picture stands in its first 24 bytes.
 * @param {unknown} base64 @returns {{width:number,height:number}|null} */
export function pngSize(base64) {
    const bytes = Buffer.from(typeof base64 === "string" ? base64.slice(0, 64) : "", "base64");
    return bytes.length >= 24 && bytes.subarray(0, 8).equals(SIGNATURE) ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : null;
}
/** The picture in the output of a command, or null when it is missing or its end is.
 * A tool may write a warning before it.
 * @param {Buffer} output */
export function wholePng(output) {
    const start = output.indexOf(SIGNATURE);
    if (start < 0) return null;
    for (let at = start + SIGNATURE.length; at + 12 <= output.length;) {
        const end = at + 12 + output.readUInt32BE(at);
        if (end > output.length) return null;
        if (output.toString("latin1", at + 4, at + 8) === "IEND") return output.subarray(start, end);
        at = end;
    }
    return null;
}
/** Encodes rows of blue, green, red, unused bytes. Speed matters more than size here.
 * @param {Buffer} pixels @param {number} width @param {number} height */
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
