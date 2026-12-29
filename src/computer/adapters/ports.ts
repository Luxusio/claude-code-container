import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import type { Duplex } from "node:stream";
import { join } from "./join.js";

/** Whether a program answers there. Windows and macOS let two programs have the same port, one for all addresses and one for loopback, and then only
 *  one of them is seen. A program on this computer answers at once, but Windows takes seconds to say that there is none. */
const answers = (host: string, port: number) => new Promise<boolean>(done => {
    const socket = connect({host,port}), end = (found: boolean) => { socket.destroy(); done(found); };
    socket.setTimeout(300,() => { end(false); });
    socket.once("connect",() => { end(true); });
    socket.once("error",() => { end(false); });
});
/** So long nobody has to use such a port before it is given back. Pages that show changes by themselves keep a connection. */
const idleMs = 30 * 60_000;

/** A program of another computer that answers only there, such as the web server of what an AI builds, at the same port of this one if it is free.
 *  Only this computer reaches it. `through`: one connection to that program. `closed`: also when nobody has used it for long. */
export async function openPort(wanted: number, through: () => Promise<Duplex>, closed: () => void, idle = idleMs) {
    const open = new Set<Duplex>();
    let servers: Server[] = [], timer: NodeJS.Timeout | undefined, ended = false;
    function close() {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        for (const server of servers) server.close();
        for (const end of open) end.destroy();
        closed();
    }
    function rest() {
        clearTimeout(timer);
        if (!open.size && !ended) (timer = setTimeout(close,idle)).unref();
    }
    const serve = () => createServer({allowHalfOpen:true},socket => {
        const keep = (end: Duplex) => { open.add(end); end.on("error",() => undefined); end.once("close",() => { open.delete(end); rest(); }); };
        clearTimeout(timer);
        keep(socket);
        through().then(far => {
            keep(far);
            if (socket.destroyed) return void far.destroy();
            join(socket,far);
        },() => { socket.destroy(); });
    });
    async function listen(host: string, port: number) {
        const server = serve(), ready = once(server,"listening");
        server.listen(port,host);
        await ready;
        return server;
    }
    /** A browser may take `localhost` for either address. If another program had one of them, the user would see that one. */
    async function both(port: number): Promise<{port: number; servers: Server[]}> {
        const four = await listen("127.0.0.1",port), at = (four.address() as {port: number}).port;
        try { return {port:at,servers:[four,await listen("::1",at)]}; }
        catch (error) {
            if (["EADDRNOTAVAIL","EAFNOSUPPORT"].includes((error as NodeJS.ErrnoException).code ?? "")) return {port:at,servers:[four]};
            four.close();
            throw error;
        }
    }
    const taken = (await Promise.all(["127.0.0.1","::1"].map(host => answers(host,wanted)))).includes(true);
    const made = await (taken ? both(0) : both(wanted).catch(() => both(0)));
    servers = made.servers;
    rest();
    return {port:made.port,close};
}
export type OpenPort = Awaited<ReturnType<typeof openPort>>;

/** The place of a web page that only the computer itself reaches. */
export function localPage(address: string) {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (!url || !/^https?:$/.test(url.protocol) || !/^(localhost|.*\.localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0)$/.test(url.hostname)) return undefined;
    return {port:Number(url.port) || (url.protocol === "https:" ? 443 : 80),at(port: number) {
        const here = new URL(url);
        if (/^[\d[]/.test(here.hostname) && here.hostname !== "127.0.0.1") here.hostname = "localhost";
        here.port = String(port);
        return here.href;
    }};
}
