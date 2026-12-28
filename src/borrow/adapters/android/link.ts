import { webcrypto } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { connect } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Adb, AdbDaemonTransport, AdbPacket, AdbPacketSerializeStream, type AdbCredentialStore, type AdbDaemonConnection, type AdbSocket } from "@yume-chan/adb";
import { MaybeConsumable, PushReadableStream, StructDeserializeStream, type ReadableStream } from "@yume-chan/stream-extra";
import { Unfit } from "../../ports/index.js";

/** What CCC does with one Android. It speaks to the device itself and needs no adb server: such a server is open to every program
 *  that reaches this computer, also from a container, and hands out the phones of the user too. */
export interface Link {
    /** What a command of the shell says. Fails if the command does, unless `anyway`. */
    bytes(command: string, limit?: number, anyway?: boolean): Promise<Buffer>;
    shell(command: string, limit?: number, anyway?: boolean): Promise<string>;
    /** Copies a file of this computer to the device. */
    put(file: string, there: string, limit?: number): Promise<void>;
    /** A command that runs until `end`, or until it ends by itself. */
    keep(command: string): Promise<{ended: Promise<unknown>; end(): void}>;
    /** Where a program on the device listens. Fails if none does. */
    open(name: string): Promise<{read(limit: number): Promise<Uint8Array | undefined>; write(data: Uint8Array): Promise<void>; close(): void}>;
    close(): Promise<void>;
}
const answerMs = 60_000;
/** For the shell of the device, which reads the words once more. */
export const quoted = (word: string) => "'" + word.replaceAll("'","'\\''") + "'";

function within<T>(work: Promise<T>, limit: number, late?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    work.catch(() => undefined);
    return Promise.race([work,new Promise<never>((_done,failed) => { timer = setTimeout(() => { late?.(); failed(new Unfit("Android did not answer in " + limit / 1000 + " seconds.")); },limit); })]).finally(() => { clearTimeout(timer); });
}
/** An emulator listens on a port of this computer. */
async function byPort(port: number): Promise<{connection: AdbDaemonConnection; close(): void}> {
    const socket = connect(port,"127.0.0.1");
    // It ends with the connection. What was asked last gets the reason there.
    socket.on("error",() => undefined);
    await once(socket,"connect",{signal:AbortSignal.timeout(5000)});
    socket.setNoDelay(true);
    const ended = once(socket,"close").catch(() => undefined);
    const readable = new PushReadableStream<Uint8Array>(async to => {
        socket.on("data",(data: Buffer) => { socket.pause(); void to.enqueue(new Uint8Array(data)).then(() => { socket.resume(); },() => { socket.destroy(); }); });
        await ended;
    });
    const packets = new AdbPacketSerializeStream();
    void packets.readable.pipeTo(new MaybeConsumable.WritableStream<Uint8Array>({
        write:data => new Promise<void>((done,failed) => { socket.write(data,error => { if (error) failed(error); else done(); }); }),
        close() { socket.end(); },
    })).catch(() => { socket.destroy(); });
    return {connection:{readable:readable.pipeThrough(new StructDeserializeStream(AdbPacket)),writable:packets.writable},close() { socket.destroy(); }};
}
/** An emulator with the shop of Google lets in only who has the key that it found in this place. Others ask for none. */
const keys: AdbCredentialStore = {
    async generateKey() {
        const {privateKey} = await webcrypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-1"},true,["sign","verify"]);
        return {buffer:new Uint8Array(await webcrypto.subtle.exportKey("pkcs8",privateKey)),name:"ccc"};
    },
    async *iterateKeys() {
        const pem = await readFile(join(homedir(),".android","adbkey"),"utf8").catch(() => "");
        if (pem.includes("BEGIN PRIVATE KEY")) yield {buffer:new Uint8Array(Buffer.from(pem.replace(/-----[^-]+-----|\s/g,""),"base64")),name:"ccc"};
    },
};
/** Connects at once, and again when Android closed the connection. */
export async function linkTo(port: number, limit = 10_000): Promise<Link> {
    let live: Promise<{adb: Adb; close(): void}> | undefined, over = false;
    const start = async () => {
        const {connection,close} = await byPort(port);
        try {
            const adb = new Adb(await within(AdbDaemonTransport.authenticate({serial:"port " + port,connection,credentialStore:keys}),limit,close));
            void adb.disconnected.catch(() => undefined).then(() => { live = undefined; close(); });
            return {adb,close};
        } catch (error) { close(); throw error; }
    };
    const current = async () => {
        if (over) throw new Unfit("This Android is gone.");
        live ??= start().catch((error: unknown) => { live = undefined; throw error instanceof Unfit ? error : new Unfit("Android does not answer."); });
        return (await live).adb;
    };
    await current();
    /** A device that hangs keeps its connection too, so a new one is made for whatever comes next. */
    const drop = () => { void live?.then(l => { l.close(); }).catch(() => undefined); live = undefined; };
    const bytes: Link["bytes"] = (command, limit = answerMs, anyway = false) => within((async () => {
        const {shellProtocol,noneProtocol} = (await current()).subprocess;
        if (!shellProtocol) return Buffer.from(await noneProtocol.spawnWait([command]));
        const {stdout,stderr,exitCode} = await shellProtocol.spawnWait([command]);
        if (exitCode && !anyway) throw new Unfit(Buffer.from(stderr.length ? stderr : stdout).toString("utf8").trim().split("\n").slice(-5).join("\n").slice(0,2000) || "Android did not do it.");
        return Buffer.from(stdout);
    })(),limit,drop);
    return {
        bytes,shell:async (command,limit,anyway) => (await bytes(command,limit,anyway)).toString("utf8").replaceAll("\r\n","\n"),
        put:(file,there,limit = answerMs) => within((async () => {
            const sync = await (await current()).sync();
            try { await sync.write({filename:there,file:Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>,permission:0o644}); } finally { await sync.dispose(); }
        })(),limit,drop),
        async keep(command) {
            const process = await (await current()).subprocess.noneProtocol.spawn([command]), silent = new WritableStream<Uint8Array>();
            return {ended:process.output.pipeTo(silent as never).catch(() => undefined),end() { void Promise.resolve(process.kill()).catch(() => undefined); }};
        },
        async open(name) {
            const socket: AdbSocket = await within((await current()).createSocket("localabstract:" + name),5000), reader = socket.readable.getReader(), writer = socket.writable.getWriter();
            return {read:async limit => (await within(reader.read(),limit)).value,write:async data => { await writer.write(data); },close() { void Promise.resolve(socket.close()).catch(() => undefined); }};
        },
        async close() { over = true; drop(); await Promise.resolve(); },
    };
}
