// The part of the X11 protocol that a live screen needs: one connection that reads
// changed areas and sends input. Starting a program for each move would be too slow.
import { connect } from "net";

const ERROR = 0, REPLY = 1, CONFIGURE_NOTIFY = 22, GENERIC = 35;
const ZPIXMAP = 2, STRUCTURE_NOTIFY = 1 << 17, EVENT_MASK = 1 << 11, BOUNDING_BOX = 2, WM_NAME = 39, LATIN = 31;
const pad = size => (4 - size % 4) % 4;

/** Collects bytes until a wanted number is there, without joining the same bytes again for every chunk. */
function byteQueue() {
    let parts = [], size = 0;
    return {
        push(chunk) { parts.push(chunk); size += chunk.length; },
        peek(length) {
            if (size < length) return null;
            if (parts[0].length < length) parts = [Buffer.concat(parts)];
            return parts[0].subarray(0, length);
        },
        take(length) {
            const bytes = this.peek(length);
            if (!bytes) return null;
            const rest = parts[0].subarray(length);
            if (rest.length) parts[0] = rest; else parts.shift();
            size -= length;
            return bytes;
        },
    };
}

function readSetup(reply) {
    const vendor = reply.readUInt16LE(24), formats = reply[29];
    const formatsAt = 40 + vendor + pad(vendor), at = formatsAt + formats * 8;
    const visual = reply.readUInt32LE(at + 32), depth = reply[at + 38];
    let bitsPerPixel = 0;
    for (let index = 0; index < formats; index++) if (reply[formatsAt + index * 8] === depth) bitsPerPixel = reply[formatsAt + index * 8 + 1];
    let masks = "";
    for (let left = reply[at + 39], next = at + 40; left > 0; left--) {
        const visuals = reply.readUInt16LE(next + 2);
        next += 8;
        for (let index = 0; index < visuals; index++, next += 24) {
            if (reply.readUInt32LE(next) === visual) masks = [8, 12, 16].map(offset => reply.readUInt32LE(next + offset).toString(16)).join();
        }
    }
    // The picture is read as blue, green, red, unused. Another layout would show wrong colors.
    if (reply[28] < 1 || reply[30] !== 0 || bitsPerPixel !== 32 || masks !== "ff0000,ff00,ff") throw new Error("x11-pixel-layout-unsupported");
    return {
        resource: reply.readUInt32LE(12), root: reply.readUInt32LE(at),
        width: reply.readUInt16LE(at + 20), height: reply.readUInt16LE(at + 22),
        firstKeycode: reply[34], lastKeycode: reply[35],
    };
}

/** @param {string} display such as ":99" @param {{damaged(area):void,resized(size):void,closed(reason:string):void}} signals */
export async function connectX11(display, signals) {
    const number = /^:(\d{1,5})$/.exec(display)?.[1];
    if (!number) throw new Error("x11-display-invalid");
    const socket = connect(`/tmp/.X11-unix/X${number}`), bytes = byteQueue(), replies = new Map();
    let sequence = 0, setup, damage, closed = false;
    const opened = Promise.withResolvers();
    const close = reason => {
        if (closed) return;
        closed = true;
        socket.destroy();
        const error = new Error(reason);
        opened.reject(error);
        for (const waiting of replies.values()) waiting.reject(error);
        replies.clear();
        signals.closed(reason);
    };
    function read() {
        if (!setup) {
            const head = bytes.peek(8);
            if (!head) return;
            const reply = bytes.take(8 + head.readUInt16LE(6) * 4);
            if (!reply) return;
            if (reply[0] !== 1) throw new Error("x11-connection-refused");
            setup = readSetup(reply);
            opened.resolve();
        }
        for (;;) {
            const head = bytes.peek(32);
            if (!head) return;
            const type = head[0] & 0x7f;
            const message = bytes.take(32 + (type === REPLY || type === GENERIC ? head.readUInt32LE(4) * 4 : 0));
            if (!message) return;
            if (type === REPLY || type === ERROR) {
                const waiting = replies.get(message.readUInt16LE(2));
                if (waiting) {
                    replies.delete(message.readUInt16LE(2));
                    if (type === REPLY) waiting.resolve(message); else waiting.reject(new Error(`x11-error-${message[1]}`));
                }
            } else if (type === CONFIGURE_NOTIFY && message.readUInt32LE(8) === setup.root) {
                signals.resized({ width: message.readUInt16LE(20), height: message.readUInt16LE(22) });
            } else if (damage && type === damage.event) {
                signals.damaged({ x: message.readInt16LE(16), y: message.readInt16LE(18), width: message.readUInt16LE(20), height: message.readUInt16LE(22) });
            }
        }
    }
    socket.on("data", chunk => { try { bytes.push(chunk); read(); } catch (error) { close(error instanceof Error ? error.message : "x11-protocol-invalid"); } });
    socket.on("error", () => close("x11-display-unavailable"));
    socket.on("close", () => close("x11-display-closed"));
    socket.on("connect", () => { const hello = Buffer.alloc(12); hello[0] = 0x6c; hello.writeUInt16LE(11, 2); socket.write(hello); });
    await opened.promise;

    /** @param {number} opcode @param {number} detail @param {Buffer} body */
    function send(opcode, detail, body) {
        if (closed) throw new Error("x11-display-closed");
        const head = Buffer.alloc(4);
        head[0] = opcode;
        head[1] = detail;
        head.writeUInt16LE(1 + body.length / 4, 2);
        sequence = (sequence + 1) & 0xffff;
        socket.write(Buffer.concat([head, body]));
        return sequence;
    }
    function ask(opcode, detail, body) {
        const waiting = Promise.withResolvers();
        try { replies.set(send(opcode, detail, body), waiting); } catch (error) { waiting.reject(error); }
        return waiting.promise;
    }
    const words = (...values) => { const body = Buffer.alloc(values.length * 4); values.forEach((value, index) => body.writeUInt32LE(value >>> 0, index * 4)); return body; };
    async function extension(name) {
        const body = Buffer.alloc(4 + name.length + pad(name.length));
        body.writeUInt16LE(name.length);
        body.write(name, 4, "latin1");
        const reply = await ask(98, 0, body);
        if (!reply[8]) throw new Error(`x11-extension-missing-${name.toLowerCase()}`);
        return { opcode: reply[9], event: reply[10] };
    }
    try {
        const test = await extension("XTEST"), changes = await extension("DAMAGE");
        await ask(changes.opcode, 0, words(1, 1));
        const area = setup.resource;
        damage = changes;
        send(2, 0, words(setup.root, EVENT_MASK, STRUCTURE_NOTIFY));
        send(changes.opcode, 1, words(area, setup.root, BOUNDING_BOX));
        return {
            size: { width: setup.width, height: setup.height },
            /** Later changes are reported again. Call it before image, so that no change is lost between them. */
            clearDamage() { send(changes.opcode, 3, words(area, 0, 0)); },
            async image({ x, y, width, height }) {
                const body = Buffer.alloc(16);
                body.writeUInt32LE(setup.root);
                [x, y].forEach((value, index) => body.writeInt16LE(value, 4 + index * 2));
                [width, height].forEach((value, index) => body.writeUInt16LE(value, 8 + index * 2));
                body.writeUInt32LE(0xffffffff, 12);
                return (await ask(73, ZPIXMAP, body)).subarray(32);
            },
            /** Names of the windows that a person can see, the front one last. */
            async windows() {
                const tree = await ask(15, 0, words(setup.root)), names = [];
                for (let index = 0; index < tree.readUInt16LE(16); index++) {
                    const window = tree.readUInt32LE(32 + index * 4);
                    try {
                        const shown = await ask(3, 0, words(window));
                        // Of the class that has pixels, and viewable.
                        if (shown.readUInt16LE(12) !== 1 || shown[26] !== 2) continue;
                        const name = await ask(20, 0, words(window, WM_NAME, 0, 0, 64)), text = name.subarray(32, 32 + (name[1] === 8 ? name.readUInt32LE(16) : 0));
                        names.push(text.toString(name.readUInt32LE(8) === LATIN ? "latin1" : "utf8"));
                    } catch (error) {
                        // It was closed meanwhile.
                        if (!(error instanceof Error && error.message === "x11-error-3")) throw error;
                    }
                }
                return names;
            },
            /** Resolves when the server has handled the input and everything before it. */
            async fake(events) {
                for (const { type, detail = 0, x = 0, y = 0 } of events) {
                    const body = Buffer.alloc(32);
                    body[0] = type;
                    body[1] = detail;
                    body.writeUInt32LE(type === 6 ? setup.root : 0, 8);
                    body.writeInt16LE(x, 20);
                    body.writeInt16LE(y, 22);
                    send(test.opcode, 2, body);
                }
                await ask(43, 0, Buffer.alloc(0));
            },
            /** What every key gives, in column 0 alone and in column 1 together with Shift. Read again for each key, because other programs
             *  change it too. @returns {Promise<{ code: number, symbols: number[] }[]>} */
            async keys() {
                const count = setup.lastKeycode - setup.firstKeycode + 1;
                const reply = await ask(101, 0, Buffer.from([setup.firstKeycode, count, 0, 0])), each = reply[1];
                return Array.from({ length: count }, (_, key) => ({ code: setup.firstKeycode + key,
                    symbols: Array.from({ length: each }, (_, column) => reply.readUInt32LE(32 + (key * each + column) * 4)) }));
            },
            /** Makes a key give this symbol, with and without Shift. 0 frees the key. @param {number} code @param {number} symbol */
            setKey(code, symbol) { send(100, 1, Buffer.concat([Buffer.from([code, 2, 0, 0]), words(symbol, symbol)])); },
            close() { close("x11-closed"); },
        };
    } catch (error) { close("x11-setup-failed"); throw error; }
}
