import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import type { Duplex } from "node:stream";
import { askedName } from "./asked-name.js";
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
/** So long a connection may say nothing. Browsers open some for later. */
const waitMs = 5 * 60_000;

/** A program of another computer that answers only there, such as the web server of what an AI builds, at the same port of this one if it is free.
 *  Only this computer reaches it, and only as `name`: under a name that programs of this computer use, too, the other one would get what a browser
 *  keeps for them. `through`: one connection to that program. `closed`: also when nobody has used it for long. */
export async function openPort(name: string, wanted: number, through: () => Promise<Duplex>, closed: () => void, idle = idleMs) {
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
    /** For somebody who has typed the address. A browser that speaks TLS only sees that it ends. */
    const refuse = (socket: Duplex) => {
        const text = "이 포트는 다른 컴퓨터의 프로그램으로 이어집니다. http://" + name + ":" + made.port + " 주소로 여세요.\n";
        socket.end("HTTP/1.1 421 Misdirected Request\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: " + Buffer.byteLength(text) + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n" + text,() => { socket.destroy(); });
    };
    const serve = () => createServer({allowHalfOpen:true},socket => {
        const keep = (end: Duplex) => { open.add(end); end.on("error",() => undefined); end.once("close",() => { open.delete(end); rest(); }); };
        clearTimeout(timer);
        keep(socket);
        let said = Buffer.alloc(0);
        const hear = (part: Buffer) => {
            const asked = askedName(said = Buffer.concat([said,part]));
            if (asked === "more") return;
            socket.off("data",hear).off("end",over).pause();
            socket.setTimeout(0);
            if (asked.name !== name) return refuse(socket);
            socket.unshift(said);
            through().then(far => {
                keep(far);
                if (socket.destroyed) return void far.destroy();
                join(socket,far);
            },() => { socket.destroy(); });
        }, over = () => { socket.destroy(); };
        socket.setTimeout(waitMs,over);
        socket.on("data",hear).once("end",over);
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
