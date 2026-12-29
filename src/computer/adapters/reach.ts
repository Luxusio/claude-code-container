import { Agent, request, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import type { Duplex } from "node:stream";
import { connect, type TLSSocket } from "node:tls";
import type { Address } from "../domain/index.js";
import { idOf, type Identity } from "./certificate.js";

const connectMs = 5000;
/** Another computer, or nobody, answers at this address. */
export class NotReached extends Error {}

/** A connection whose other side has proven its key. `wanted`: nothing is sent to a computer with another one. */
export function reach(address: Address, own: Identity, wanted?: string, signal?: AbortSignal): Promise<{socket: TLSSocket; id: string}> {
    return new Promise((done,fail) => {
        const socket = connect({host:address.host.replace(/^\[|\]$/g,""),port:address.port,key:own.key,cert:own.certificate,minVersion:"TLSv1.3",
            // Nobody signs these certificates. The key in it is what counts, and it is compared below.
            rejectUnauthorized:false});
        const failed = (reason: string) => { finish(); socket.on("error",() => undefined); socket.destroy(); fail(new NotReached(reason)); };
        const timer = setTimeout(() => failed("time"),connectMs), stop = () => failed("stopped");
        const lost = (error: NodeJS.ErrnoException) => failed(error.code ?? "tls"), closed = () => failed("closed");
        function finish() {
            clearTimeout(timer);
            signal?.removeEventListener("abort",stop);
            socket.off("error",lost);
            socket.off("close",closed);
        }
        if (signal?.aborted) return stop();
        signal?.addEventListener("abort",stop);
        socket.once("error",lost);
        socket.once("close",closed);
        socket.once("secureConnect",() => {
            const certificate = socket.getPeerX509Certificate(), id = certificate && idOf(certificate.publicKey);
            if (!id || wanted !== undefined && id !== wanted) return failed("other");
            finish();
            socket.setKeepAlive(true,30_000);
            done({socket,id});
        });
    });
}
/** Connections to one computer, all of them proven. `address` is asked for each new one. */
export class ProvenAgent extends Agent {
    private readonly made = new Set<Duplex>();
    private ended = false;
    constructor(private readonly open: () => Promise<Duplex>) { super({keepAlive:true,keepAliveMsecs:30_000,timeout:0}); }
    override createConnection(_options: unknown, done?: (error: Error | null, stream: Duplex) => void): undefined {
        this.open().then(socket => {
            if (this.ended) { socket.destroy(); return done?.(new NotReached("ended"),undefined as never); }
            this.made.add(socket);
            socket.once("close",() => this.made.delete(socket));
            done?.(null,socket);
        },(error: Error) => done?.(error,undefined as never));
    }
    /** One of them has died without a word, so all of them may have. Whoever waits for an answer hears it now, and the next request makes a new one. */
    drop() { for (const socket of this.made) socket.destroy(); }
    /** Also what is still being connected. */
    override destroy() { this.ended = true; this.drop(); super.destroy(); }
}
export interface Sent { method: string; path: string; headers?: OutgoingHttpHeaders; body?: Buffer | NodeJS.ReadableStream; signal?: AbortSignal; timeout?: number }
export const send = (agent: Agent, {method,path,headers,body,signal,timeout}: Sent) => new Promise<IncomingMessage>((done,fail) => {
    const out = request({agent,host:"ccc",method,path,headers,signal,...(timeout ? {timeout} : {})},done);
    out.once("error",fail);
    // After a sleep of this computer the time is over at once, although the answer has long been here. So it gets a moment to be read.
    if (timeout) out.on("timeout",() => {
        const before = out.socket?.bytesRead;
        setTimeout(() => { if (out.socket?.bytesRead === before) out.destroy(new NotReached("time")); },300);
    });
    if (body && !Buffer.isBuffer(body)) { body.once("error",error => out.destroy(error)); body.pipe(out); } else out.end(body);
});
/** Leads to a port that only the other computer reaches. Undefined: no program answers there. */
export const connectPort = (socket: Duplex, port: number) => new Promise<Duplex | undefined>((done,fail) => {
    const out = request({createConnection:() => socket,host:"ccc",method:"CONNECT",path:"localhost:" + port,timeout:10_000});
    // It is cut when the computer is removed or lost meanwhile. That is no failure of CCC.
    out.once("error",(error: NodeJS.ErrnoException) => fail(error instanceof NotReached ? error : new NotReached(error.code ?? "lost")));
    out.once("timeout",() => out.destroy(new NotReached("time")));
    out.once("connect",({statusCode},through,first: Buffer) => {
        if (statusCode !== 200) { through.destroy(); return done(undefined); }
        through.setTimeout(0);
        // An end is passed on as such. The other direction may still go on.
        through.allowHalfOpen = true;
        if (first.length) through.unshift(first);
        done(through);
    });
    out.end();
});
/** One question of CCC itself. */
export async function ask<T>(agent: Agent, path: string, value: unknown, options: {signal?: AbortSignal; timeout: number}): Promise<{status: number; body: T}> {
    const body = Buffer.from(JSON.stringify(value));
    const answer = await send(agent,{method:"POST",path,headers:{"Content-Type":"application/json","Content-Length":body.length},body,...options}), chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of answer as AsyncIterable<Buffer>) {
        if ((size += chunk.length) > 8 * 1024 * 1024) { answer.destroy(); throw new NotReached("large"); }
        chunks.push(chunk);
    }
    return {status:answer.statusCode ?? 0,body:JSON.parse(Buffer.concat(chunks).toString("utf8")) as T};
}
