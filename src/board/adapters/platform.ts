import { createHash } from "node:crypto";

/** Version 8: made from the text, so asking twice gives the same ID. */
export function requestId(text: string) {
    const h = createHash("sha256").update("ccc-board|" + text).digest("hex");
    return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
