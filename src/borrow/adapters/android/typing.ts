import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Unfit } from "../../ports/index.js";
import type { Link } from "./link.js";

const program = fileURLToPath(new URL("../../../../scripts/scrcpy/scrcpy-server",import.meta.url)), release = "3.3.4", there = "/data/local/tmp/ccc-scrcpy-" + release + ".jar";
const startMs = 20_000, answerMs = 10_000;
const control = 0x1000, keyA = 29;
function key(code: number, meta: number, down: boolean) {
    const message = Buffer.alloc(14);
    message[0] = 0; message[1] = down ? 0 : 1; message.writeUInt32BE(code,2); message.writeUInt32BE(meta,10);
    return message;
}
function paste(text: string) {
    const words = Buffer.from(text), head = Buffer.alloc(14);
    head[0] = 9; head.writeBigUInt64BE(1n,1); head[9] = 1; head.writeUInt32BE(words.length,10);
    return Buffer.concat([head,words]);
}
/** Writes into the field that has the focus, over what is there. Android itself types only plain letters. */
export async function type(link: Link, text: string) {
    if (!(await link.shell("ls " + there + " 2>/dev/null",undefined,true)).trim()) await link.put(program,there);
    const id = randomInt(0x7fffffff).toString(16).padStart(8,"0"), no = () => new Unfit("Android does not take the text.");
    const server = await link.keep("CLASSPATH=" + there + " app_process / com.genymobile.scrcpy.Server " + release + " scid=" + id + " tunnel_forward=true video=false audio=false control=true cleanup=false send_device_meta=false clipboard_autosync=false");
    let isOver = false, way: Awaited<ReturnType<Link["open"]>> | undefined;
    void server.ended.then(() => { isOver = true; });
    try {
        for (const until = Date.now() + startMs; !way;) {
            if (isOver || Date.now() > until) throw no();
            // It listens a moment after its start.
            way = await link.open("scrcpy_" + id).catch(() => undefined);
            if (!way) await new Promise(done => { setTimeout(done,100); });
        }
        // Its first byte says that it is there.
        if (!await way.read(startMs)) throw no();
        for (const down of [true,false]) await way.write(key(keyA,control,down));
        if (text) {
            await way.write(paste(text));
            if (!await way.read(answerMs)) throw no();
        } else for (const down of [true,false]) await way.write(key(67,0,down));
        // The field gets it from the queue of Android.
        await new Promise(done => { setTimeout(done,300); });
    } finally {
        way?.close();
        server.end();
    }
}
