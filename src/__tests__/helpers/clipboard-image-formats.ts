import { existsSync } from "node:fs";

/** The library that the container has as a part of scrot. */
export const hasImlib = ["x86_64", "aarch64"].some(name => existsSync(`/usr/lib/${name}-linux-gnu/libImlib2.so.1`));
/** The same picture of 9 x 5 points, as other programs save it. */
export const otherFormats = {
    JPEG: Buffer.from("/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAFAAkDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAWEAEBAQAAAAAAAAAAAAAAAAAAAhT/xAAVAQEBAAAAAAAAAAAAAAAAAAADBv/EABkRAAIDAQAAAAAAAAAAAAAAAAABAxRSBP/aAAwDAQACEQMRAD8AltNmmwVdLnwhbc+mf//Z", "base64"),
    GIF: Buffer.from("R0lGODlhCQAFAPIAAOkAFrUASn8AgEoAtRYA6QAAAAAAAAAAACH5BAAAAAAAIf8LSW1hZ2VNYWdpY2sOZ2FtbWE9MC40NTQ1NDUALAAAAAAJAAUAAAMNCLob/k/IOYe9l+i9EwA7", "base64"),
    WebP: Buffer.from("UklGRkwAAABXRUJQVlA4IEAAAACwAgCdASoJAAUAAgA0JagCdGuA/gGEAfoAB2a3CXAA/vktyPdNv/1DE1B//yGJqD//vtL/Xt/On5b+IKZLJoAA", "base64"),
};
export const sizeOfPng = (image: Buffer) => image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? [image.readUInt32BE(16), image.readUInt32BE(20)] : "no PNG";
