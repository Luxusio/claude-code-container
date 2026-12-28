// The stream between a live screen and its viewer.
// To the viewer: length (u32 LE), kind (u8), body. Kind 1 is an event as JSON.
// Kind 2 is a picture: length of its description (u16 LE), description as JSON, image bytes.
// From the viewer: one JSON request per line.
export const LIVE_WIRE_VERSION = 1;
const EVENT = 1, FRAME = 2;
const LINE_LIMIT = 64 * 1024;
const MESSAGE_LIMIT = 64 * 1024 * 1024;
/** What an event tells is short. Only pictures are large. */
const EVENT_LIMIT = 1024 * 1024;

function message(kind, ...parts) {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(parts.reduce((size, part) => size + part.length, 1));
    head[4] = kind;
    return Buffer.concat([head, ...parts]);
}
export const encodeLiveEvent = event => message(EVENT, Buffer.from(JSON.stringify(event)));
export function encodeLiveFrame(number, { data, ...description }) {
    const text = Buffer.from(JSON.stringify({ frame: number, ...description })), size = Buffer.alloc(2);
    size.writeUInt16LE(text.length);
    return message(FRAME, size, text, data);
}

/** Calls back once per message of a source. Throws on a stream that is not this contract. */
export function readLiveMessages(onMessage) {
    let parts = [], size = 0;
    return chunk => {
        parts.push(chunk);
        size += chunk.length;
        for (;;) {
            if (size < 5) return;
            if (parts[0].length < 5) parts = [Buffer.concat(parts)];
            const length = parts[0].readUInt32LE(0);
            // Before the rest arrives: whoever sends too much is not waited for.
            if (length < 1 || length > (parts[0][4] === EVENT ? EVENT_LIMIT : MESSAGE_LIMIT)) throw new Error("live-wire-invalid");
            if (size < length + 4) return;
            const all = parts.length === 1 ? parts[0] : Buffer.concat(parts), kind = all[4], body = all.subarray(5, length + 4), rest = all.subarray(length + 4);
            parts = rest.length ? [rest] : [];
            size = rest.length;
            if (kind === EVENT) onMessage({ event: JSON.parse(body.toString("utf8")) });
            else if (kind === FRAME) {
                const end = 2 + body.readUInt16LE(0);
                onMessage({ frame: { ...JSON.parse(body.subarray(2, end).toString("utf8")), data: body.subarray(end) } });
            } else throw new Error("live-wire-invalid");
        }
    };
}

/** Calls back once per line of the viewer. A line that is not JSON becomes undefined, which no request is. */
export function readLiveLines(onRequest) {
    let rest = Buffer.alloc(0);
    return chunk => {
        rest = Buffer.concat([rest, chunk]);
        for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
            const line = rest.subarray(0, end).toString("utf8");
            rest = rest.subarray(end + 1);
            let request;
            try { request = JSON.parse(line); } catch { request = undefined; }
            onRequest(request);
        }
        if (rest.length > LINE_LIMIT) throw new Error("live-wire-invalid");
    };
}
