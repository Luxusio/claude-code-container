import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Unfit } from "../../ports/index.js";
import type { Link } from "./link.js";

const program = fileURLToPath(new URL("../../../../scripts/scrcpy/scrcpy-server",import.meta.url)), release = "3.3.4", there = "/data/local/tmp/ccc-scrcpy-" + release + ".jar";
const startMs = 20_000, answerMs = 10_000, arriveMs = 5000, slowMs = 20_000, leftMs = 1000;
/** What the field that had the focus first holds, as `Place` has it. Undefined if nobody can tell now, null if the focus is somewhere else. */
export type Holds = () => Promise<string | number | undefined | null>;
/** `look`: the field that has the focus now, false if the screen cannot be read. */
export function follow(look: () => Promise<{holds?: string | number; which: string} | undefined | false>): Holds {
    let own: string | undefined;
    return async () => {
        const now = await look();
        if (now === false) return undefined;
        own ??= now?.which;
        return own === undefined ? undefined : now?.which === own ? now.holds : null;
    };
}
const control = 0x1000, keyA = 29;
function key(code: number, meta: number, down: boolean) {
    const message = Buffer.alloc(14);
    message[0] = 0; message[1] = down ? 0 : 1; message.writeUInt32BE(code,2); message.writeUInt32BE(meta,10);
    return message;
}
/** `isPaste`: into the field that has the focus too. */
function copied(text: string, isPaste: boolean) {
    const words = Buffer.from(text), head = Buffer.alloc(14);
    head[0] = 9; head.writeBigUInt64BE(1n,1); head[9] = isPaste ? 1 : 0; head.writeUInt32BE(words.length,10);
    return Buffer.concat([head,words]);
}
const whatIsCopied = Buffer.from([8,0]);
/** Until the field has the text. An app that is busy takes it only later. Fails if the field stays as it was. */
async function arrived(text: string, before: string | number | undefined, holds: Holds) {
    const began = Date.now(), had = (now: typeof before) => now === (typeof now === "number" ? text.length : text);
    // It looked like that before: a password of the same length, or a hint with the same words.
    const isBlind = had(before);
    for (let now = before, left = 0;;) {
        const is = await holds();
        if (is === null) left ||= Date.now(); else if (is !== undefined) { now = is; left = 0; }
        if (!isBlind && had(now)) return;
        // The app has handed on the focus or gone on by itself, as with one box for each digit. So it has come to the text.
        if (left) { if (is === null && Date.now() - left >= leftMs) return; await new Promise(done => { setTimeout(done,100); }); continue; }
        const took = Date.now() - began, isUntouched = !isBlind && !!text && typeof before === "string" && now === before;
        // Some fields write it in another way, such as with dashes, so this does not wait for ever.
        if (took > (isUntouched ? slowMs : arriveMs)) { if (isUntouched) throw new Unfit("The field did not take the text."); return; }
        await new Promise(done => { setTimeout(done,100); });
    }
}
/** Writes into the field that has the focus, over what is there. Android itself types only plain letters.
 *  `sure`: on a phone of the user, where what they had copied comes back afterwards. It fails if keys would now go somewhere else. */
export async function type(link: Link, text: string, holds: Holds, sure?: () => Promise<void>) {
    const first = await holds() ?? undefined, isTheirs = sure !== undefined;
    if (!(await link.shell("ls " + there + " 2>/dev/null",undefined,true)).trim()) await link.put(program,there);
    const id = randomInt(0x7fffffff).toString(16).padStart(8,"0"), no = () => new Unfit("Android does not take the text.");
    const server = await link.keep("CLASSPATH=" + there + " app_process / com.genymobile.scrcpy.Server " + release + " scid=" + id + " tunnel_forward=true video=false audio=false control=true cleanup=false send_device_meta=false clipboard_autosync=false");
    let isOver = false, way: Awaited<ReturnType<Link["open"]>> | undefined, got = Buffer.alloc(0), before: string | undefined;
    void server.ended.then(() => { isOver = true; });
    /** Reads until the server says that it has the text. What was copied before comes ahead of that. */
    const taken = async () => {
        for (;;) {
            if (got[0] === 1 && got.length >= 9) { got = got.subarray(9); return; }
            if (got[0] === 0 && got.length >= 5 && got.length >= 5 + got.readUInt32BE(1)) {
                const end = 5 + got.readUInt32BE(1);
                before = got.toString("utf8",5,end); got = got.subarray(end);
                continue;
            }
            const more = await way!.read(answerMs);
            if (!more || got.length > 10_000_000) throw no();
            got = Buffer.concat([got,more]);
        }
    };
    try {
        for (const until = Date.now() + startMs; !way;) {
            if (isOver || Date.now() > until) throw no();
            // It listens a moment after its start.
            way = await link.open("scrcpy_" + id).catch(() => undefined);
            if (!way) await new Promise(done => { setTimeout(done,100); });
        }
        // Its first byte says that it is there.
        const hello = await way.read(startMs);
        if (!hello) throw no();
        got = Buffer.from(hello.subarray(1));
        await sure?.();
        for (const down of [true,false]) await way.write(key(keyA,control,down));
        await sure?.();
        if (text) {
            if (isTheirs) await way.write(whatIsCopied);
            await way.write(copied(text,true));
            await taken();
        } else for (const down of [true,false]) await way.write(key(67,0,down));
        // The field asks for what is copied only when its app comes to it. Before that nothing else may be there, or the field would get what the user had copied.
        try { await arrived(text,first,holds); }
        finally { if (text && isTheirs) { await way.write(copied(before ?? "",false)); await taken(); } }
    } finally {
        way?.close();
        server.end();
    }
}
