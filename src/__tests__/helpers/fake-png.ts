function part(name: string, data: Buffer): Buffer {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([size, Buffer.from(name, "latin1"), data, Buffer.alloc(4)]);
}
/** Has the parts of a picture from its first to its last, and nothing to see. */
export function fakePng(bytes = 7): Buffer {
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", Buffer.alloc(13)), part("IDAT", Buffer.alloc(bytes)), part("IEND", Buffer.alloc(0))]);
}
