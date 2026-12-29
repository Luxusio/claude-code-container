import { constants } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import type { Overview } from "../domain/index.js";
import { idOf, type Identity } from "./certificate.js";
import { join } from "./join.js";

/** Where the page stands that a guest has open: the addresses on the computer of the guest. */
export interface Seen { page: string; views: string; around: string[] }
/** Names of the headers that say so. A guest sends every request of its page through the door. */
export const headers = {kind:"ccc-for",page:"ccc-page",views:"ccc-views",around:"ccc-around"} as const;
const local = z.string().regex(/^http:\/\/(127\.0\.0\.1|ccc-page-[a-f0-9]{16}\.localhost):\d{1,5}$/);
const seen = z.object({page:local,views:local,around:z.array(local).min(1).max(8)});
const asked = z.looseObject({name:z.string().trim().min(1).max(100),proof:z.string().max(100)});
const waitMs = 25_000;
/** While it waits it says so often that it is still there. A connection that ends without a word is noticed by that. */
export const signOfLifeMs = 3000;

export interface DoorPorts {
    identity: Identity;
    allowed(guest: string): boolean;
    /** A computer that nobody knows yet brings the proof that its user has read the code. */
    enter(guest: string, name: string, proof: string, from: string, gone: AbortSignal): Promise<{answer?: string} | "busy" | undefined>;
    /** What it tells a computer that has just been let in. */
    self(): {name: string; machine: string};
    /** Answers once there is something else than `known`, or after `waitMs`. */
    overview(known: string, wait: number, signal: AbortSignal): Promise<{mark: string; overview: Overview}>;
    /** Path of the page. */
    path(): string;
    page(req: IncomingMessage, res: ServerResponse, seen: Seen): void;
    view(req: IncomingMessage, res: ServerResponse, seen: Seen): void;
    /** Ports of CCC itself, which are reached only as this door allows it. */
    own(): number[];
    /** The guest itself gives up its right. */
    left(guest: string): void;
    /** The first connection of a guest is there, or the last one is gone. */
    changed(guest: string): void;
    report(error: unknown): void;
}
async function small(req: IncomingMessage) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        if ((size += chunk.length) > 4096) throw new SyntaxError("Too large.");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
const reply = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(value)); };

/** The only part of CCC that listens to other computers. Both sides prove their key within TLS 1.3 before the first request. Whoever is not let in
 *  can only offer a proof of the code. `/control` and `/hooks/` are not reached from here: `page` refuses them. */
export function createDoor(ports: DoorPorts) {
    const guests = new Map<string,Set<TLSSocket>>(), names = new WeakMap<object,string>(), all = new Set<Duplex>();
    let closed = false;
    const server = createServer({key:ports.identity.key,cert:ports.identity.certificate,minVersion:"TLSv1.3",requestCert:true,rejectUnauthorized:false,
        // A connection that goes on with an earlier one would not show the key of the other side again.
        secureOptions:constants.SSL_OP_NO_TICKET,handshakeTimeout:10_000,headersTimeout:15_000,keepAliveTimeout:60_000,maxHeaderSize:32_768},
    (req,res) => void answer(req,res).catch(error => {
        if (!(error instanceof SyntaxError || error instanceof z.ZodError || (error as NodeJS.ErrnoException).code === "ECONNRESET")) ports.report(error);
        if (res.headersSent) res.destroy(); else reply(res,400,{code:"bad-request"});
    }));
    // Also those that have not said yet who they are: none may outlive the door.
    server.on("connection",socket => {
        if (closed) return void socket.destroy();
        all.add(socket);
        socket.once("close",() => all.delete(socket));
    });
    server.on("secureConnection",socket => {
        if (closed) return void socket.destroy();
        const certificate = socket.getPeerX509Certificate();
        if (!certificate) return void socket.destroy();
        const guest = idOf(certificate.publicKey);
        names.set(socket,guest);
        const open = guests.get(guest) ?? new Set();
        guests.set(guest,open.add(socket));
        if (open.size === 1 && ports.allowed(guest)) ports.changed(guest);
        socket.setKeepAlive(true,30_000);
        socket.once("close",() => {
            open.delete(socket);
            if (open.size) return;
            guests.delete(guest);
            if (ports.allowed(guest)) ports.changed(guest);
        });
    });
    // Whatever knocks at an open port and speaks no TLS is no failure of CCC.
    server.on("tlsClientError",() => undefined);
    server.on("clientError",(_,socket) => { socket.destroy(); });

    /** To a program that answers only on this computer. Whoever may use the terminals here reaches it anyway. */
    server.on("connect",(req: IncomingMessage, socket: Duplex, first: Buffer) => {
        const guest = names.get(req.socket), port = Number(/^localhost:(\d{1,5})$/.exec(req.url ?? "")?.[1]);
        socket.on("error",() => { socket.destroy(); });
        socket.allowHalfOpen = true;
        const refuse = (status: string) => { socket.end("HTTP/1.1 " + status + "\r\n\r\n",() => { socket.destroy(); }); };
        if (closed || guest === undefined || !ports.allowed(guest) || !(port > 0 && port < 65536) || ports.own().includes(port)) return refuse("403 Forbidden");
        const near = connect({host:"localhost",port,allowHalfOpen:true}), gone = () => { near.destroy(); }, absent = () => { refuse("502 Bad Gateway"); };
        socket.once("close",gone);
        near.once("error",absent);
        near.once("connect",() => {
            near.off("error",absent);
            near.on("error",() => undefined);
            socket.off("close",gone);
            socket.write("HTTP/1.1 200 OK\r\n\r\n");
            near.write(first);
            join(socket,near);
        });
    });

    async function answer(req: IncomingMessage, res: ServerResponse) {
        const guest = names.get(req.socket);
        if (closed || guest === undefined) return void res.destroy();
        const {url = "",method} = req, kind = req.headers[headers.kind];
        // Also from a computer that was let in before. Its user has to know that this is the computer with the code.
        if (method === "POST" && url === "/pair" && kind === undefined) {
            const {name,proof} = asked.parse(await small(req)), gone = new AbortController();
            res.once("close",() => gone.abort());
            if (res.destroyed) return;
            const entered = await ports.enter(guest,name,proof,req.socket.remoteAddress ?? "",gone.signal);
            if (entered === "busy") return reply(res,403,{code:"code-busy"});
            return entered?.answer === undefined ? reply(res,403,{code:entered ? "code-wrong" : "code-over"}) : reply(res,200,{proof:entered.answer,...ports.self()});
        }
        if (!ports.allowed(guest)) {
            res.setHeader("Connection","close");
            return reply(res,403,{code:"unpaired"});
        }
        if (kind !== undefined) {
            const at = seen.safeParse({page:req.headers[headers.page],views:req.headers[headers.views],around:String(req.headers[headers.around]).split(" ")});
            if (!at.success) return reply(res,400,{code:"bad-request"});
            for (const name of Object.values(headers)) delete req.headers[name];
            return (kind === "view" ? ports.view : ports.page)(req,res,at.data);
        }
        if (method !== "POST") return reply(res,404,{code:"unknown"});
        if (url === "/overview") {
            const {known = "",wait = false} = await small(req) as {known?: unknown; wait?: unknown}, gone = new AbortController();
            res.once("close",() => gone.abort());
            res.writeHead(200,{"Content-Type":"application/json"});
            // Spaces in front of JSON mean nothing.
            const alive = setInterval(() => { res.write(" "); },signOfLifeMs);
            try {
                const answered = await ports.overview(String(known),wait === true ? waitMs : 0,gone.signal);
                if (!gone.signal.aborted) res.end(JSON.stringify(answered));
            } finally { clearInterval(alive); }
            return;
        }
        if (url === "/open") return reply(res,200,{path:ports.path()});
        if (url === "/leave") {
            res.once("finish",() => { ports.left(guest); });
            return reply(res,200,{});
        }
        // One that knows more asks an earlier one.
        reply(res,404,{code:"unknown"});
    }
    function cut(guest: string) { for (const socket of guests.get(guest) ?? []) socket.destroy(); }
    return {
        /** Resolves with the port. It listens for every network of this computer. */
        async open(port: number) {
            const ready = once(server,"listening");
            try { server.listen(port); await ready; }
            catch (error) {
                // Without IPv6 the system knows no address that means all.
                if ((error as NodeJS.ErrnoException).code !== "EAFNOSUPPORT") throw error;
                const again = once(server,"listening");
                server.listen(port,"0.0.0.0");
                await again;
            }
            server.on("error",ports.report);
            return (server.address() as {port: number}).port;
        },
        isHere: (guest: string) => guests.has(guest),
        cut,
        close:() => new Promise<void>(done => {
            closed = true;
            server.close(() => done());
            for (const guest of [...guests.keys()]) cut(guest);
            for (const socket of all) socket.destroy();
        }),
    };
}
export type Door = ReturnType<typeof createDoor>;
