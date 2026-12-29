import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { headers } from "./door.js";
import type { Sent } from "./reach.js";

/** They are about one connection, not about the request, or belong to all programs at 127.0.0.1 of one computer: a browser does not tell its ports apart. */
const ofConnection = ["cookie","set-cookie","connection","keep-alive","proxy-connection","te","trailer","upgrade"];
const without = (all: IncomingMessage["headers"], more: string[] = []) => Object.fromEntries(Object.entries(all).filter(([name]) => !ofConnection.includes(name) && !more.includes(name)));

/** Every program at 127.0.0.1 gets the cookies of all of them, and a page can set many. A smaller limit would refuse every request from then on. */
const maxHeaderSize = 1024 * 1024;
/** The page of another computer at two addresses of this one, on loopback only. A browser takes only such an address, or one with a certificate that it
 *  trusts, for safe enough to check whom it talks to. The other CCC answers every request, so its version may be another one. */
export async function openTunnel({ports,around,send}: {ports: {page?: number; views?: number}; /** Addresses of the page of CCC here, which shows it in a frame. */ around(): string[]; send(what: Sent): Promise<IncomingMessage>}) {
    const at = {page:"",views:""};
    function lead(kind: "page" | "views") {
        const own = (req: IncomingMessage) => req.headers.host === at[kind].slice(7);
        async function pass(req: IncomingMessage, res: ServerResponse) {
            const over = new AbortController();
            res.once("close",() => over.abort());
            const answer = await send({method:req.method ?? "GET",path:req.url ?? "/",body:req,signal:over.signal,headers:{...without(req.headers,Object.values(headers)),
                [headers.kind]:kind === "page" ? "page" : "view",[headers.page]:at.page,[headers.views]:at.views,[headers.around]:around().join(" ")}});
            res.writeHead(answer.statusCode ?? 502,without(answer.headers));
            answer.once("error",() => res.destroy());
            answer.pipe(res);
        }
        // Without an answer the page takes the connection for lost, and tries again by itself.
        return createServer({maxHeaderSize},(req,res) => { if (own(req)) void pass(req,res).catch(() => { res.destroy(); }); else res.writeHead(404).end(); });
    }
    const servers = {page:lead("page"),views:lead("views")};
    async function listen(kind: "page" | "views") {
        for (const port of [ports[kind] ?? 0,0]) try {
            const ready = once(servers[kind],"listening");
            servers[kind].listen(port,"127.0.0.1");
            await ready;
            break;
        } catch (error) { if (!port) throw error; }
        const {port} = servers[kind].address() as {port: number};
        at[kind] = "http://127.0.0.1:" + port;
        return port;
    }
    const page = await listen("page"), views = await listen("views");
    return {ports:{page,views},origin:at.page,
        close:() => Promise.all(Object.values(servers).map(s => new Promise<void>(done => { s.close(() => done()); s.closeAllConnections(); })))};
}
export type Tunnel = Awaited<ReturnType<typeof openTunnel>>;
