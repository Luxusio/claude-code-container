import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { Unfit } from "../../ports/index.js";
import type { Adb } from "./adb.js";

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
async function open(port: number, until: number): Promise<Socket> {
    for (;;) {
        const socket = connect(port,"127.0.0.1");
        // adb takes the connection before the program on the device listens. Only its first byte says that it does.
        const [first] = await Promise.race([once(socket,"data") as Promise<[Buffer]>,once(socket,"close").then(() => [undefined])]).catch(() => [undefined]);
        if (first) return socket;
        socket.destroy();
        if (Date.now() > until) throw new Unfit("Android does not take the text.");
        await new Promise(done => { setTimeout(done,100); });
    }
}
/** Writes into the field that has the focus, over what is there. adb itself types only plain letters. */
export async function type(program_: string, serial: string, adb: Adb, text: string) {
    if (!(await adb(["shell","ls",there]).catch(() => "")).trim()) await adb(["push",program,there],60_000);
    const id = randomInt(0x7fffffff).toString(16).padStart(8,"0");
    const server = spawn(program_,["-s",serial,"shell","CLASSPATH=" + there,"app_process","/","com.genymobile.scrcpy.Server",release,"scid=" + id,"tunnel_forward=true","video=false","audio=false","control=true","cleanup=false","send_device_meta=false","clipboard_autosync=false"],
        {stdio:"ignore",windowsHide:true});
    const failed = new Promise<never>((_done,no) => { server.once("error",no); server.once("exit",() => { no(new Unfit("Android does not take the text.")); }); });
    failed.catch(() => undefined);
    let port: string | undefined, socket: Socket | undefined;
    try {
        port = (await adb(["forward","tcp:0","localabstract:scrcpy_" + id])).trim();
        socket = await Promise.race([open(Number(port),Date.now() + startMs),failed]);
        for (const down of [true,false]) socket.write(key(keyA,control,down));
        if (text) {
            const taken = once(socket,"data",{signal:AbortSignal.timeout(answerMs)}).catch(() => { throw new Unfit("Android does not take the text."); });
            socket.write(paste(text));
            await taken;
        } else for (const down of [true,false]) socket.write(key(67,0,down));
        // The field gets it from the queue of Android.
        await new Promise(done => { setTimeout(done,300); });
    } finally {
        socket?.destroy();
        server.kill();
        if (port) await adb(["forward","--remove","tcp:" + port]).catch(() => undefined);
    }
}
