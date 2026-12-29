import { once } from "node:events";
import { createServer, type Server } from "node:net";
import type { Duplex } from "node:stream";

/** A program of another computer that answers only there, such as the web server of what an AI builds, at the same port of this one if it is free.
 *  Only this computer reaches it. `through`: one connection to that program. */
export async function openPort(wanted: number, through: () => Promise<Duplex>) {
    const open = new Set<Duplex>();
    const serve = () => createServer(socket => {
        const keep = (end: Duplex) => { open.add(end); end.on("error",() => undefined); end.once("close",() => open.delete(end)); };
        keep(socket);
        through().then(far => {
            keep(far);
            if (socket.destroyed) return void far.destroy();
            far.once("close",() => socket.destroy());
            socket.once("close",() => far.destroy());
            socket.pipe(far).pipe(socket);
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
    const {port,servers} = await both(wanted).catch(() => both(0));
    return {port,close() { for (const server of servers) server.close(); for (const end of open) end.destroy(); }};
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
