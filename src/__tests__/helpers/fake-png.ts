function part(name: string, data: Buffer): Buffer {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([size, Buffer.from(name, "latin1"), data, Buffer.alloc(4)]);
}
/** Has the parts of a picture from its first to its last, and nothing to see. */
export function fakePng(bytes = 7, width = 0, height = 0): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", header), part("IDAT", Buffer.alloc(bytes)), part("IEND", Buffer.alloc(0))]);
}
/** What the screen of the pretend iPhones looks like: three pixels to a point. */
export const fakeIosScreenshot = fakePng(7, 1170, 2532).toString("base64");
export const fakeIosScreenInfo = { scale: 3, screenSize: { width: 390, height: 844 }, statusBarSize: { width: 390, height: 47 } };
