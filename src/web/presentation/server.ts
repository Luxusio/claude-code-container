import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { builtAssets, type Assets } from "../adapters/assets.js";
import type { PageAddress } from "../adapters/address.js";
import { maxImageBytes } from "../adapters/images.js";
import { pageHtml } from "./page.js";

export interface PageRoutes {
    /** Requests of the page. Refusals are answers too, so this does not throw. */
    api(request: unknown): Promise<{status: number; body: unknown}>;
    /** Older requests on the page address itself. */
    rpc?(action: string, params: Record<string,unknown>): Promise<unknown>;
    image?(project: string, session: string, bytes: Buffer): Promise<{status: number; body: unknown}>;
    /** Requests that do not come from a page. */
    control?(req: IncomingMessage, res: ServerResponse, body: () => Promise<unknown>): Promise<void>;
}

async function received(req: IncomingMessage, limit: number) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        if ((size += chunk.length) > limit) throw new Error("Request too large");
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
const json = async (req: IncomingMessage, limit: number) => JSON.parse((await received(req,limit)).toString("utf8")) as unknown;
export function reply(res: ServerResponse, status: number, value: unknown) {
    res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(value));
}
// A 2 MB file, escaped as JSON.
const maxRequest = 13 * 1024 * 1024;

/** One loopback address with a private path. Serves the page, its files and its requests, nothing else. */
export async function startPage(options: {address?: PageAddress; assets?: Assets} = {}) {
    const assets = options.assets ?? builtAssets();
    const instance = randomUUID();
    let path = "/" + randomBytes(24).toString("hex"), host = "";
    let routes: PageRoutes | undefined;

    async function answer(req: IncomingMessage, res: ServerResponse) {
        const nonce = randomBytes(20).toString("hex");
        res.setHeader("Cache-Control","no-store");
        res.setHeader("Cross-Origin-Opener-Policy","same-origin");
        res.setHeader("Cross-Origin-Resource-Policy","same-origin");
        res.setHeader("Referrer-Policy","no-referrer");
        res.setHeader("X-Content-Type-Options","nosniff");
        res.setHeader("Content-Security-Policy","default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; frame-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        if (!host || req.headers.host !== host) return void res.writeHead(404).end();
        const {url = "",method} = req, origin = "http://" + host, isJson = req.headers["content-type"] === "application/json";
        if (method === "GET") {
            if (req.headers.origin && req.headers.origin !== origin) return void res.writeHead(404).end();
            if (url === path && !req.headers.origin) return void res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(pageHtml(path,nonce,assets.build));
            const name = url.startsWith(path + "/") ? url.slice(path.length + 1) : "";
            if (!assets.has(name)) return void res.writeHead(404).end();
            const gzip = req.headers["accept-encoding"]?.split(",").some(e => e.trim() === "gzip") ?? false;
            let bytes: Buffer;
            try { bytes = await assets.read(name,gzip); }
            catch { return void res.writeHead(404).end(); } // CCC was updated while this server runs
            if (gzip) res.setHeader("Content-Encoding","gzip");
            if (assets.fixed(name)) res.setHeader("Cache-Control","private, max-age=31536000, immutable");
            return void res.writeHead(200,{"Content-Type":assets.type(name)}).end(bytes);
        }
        if (method !== "POST" || !routes) return void res.writeHead(404).end();
        if (url === "/control" && routes.control) return isJson ? routes.control(req,res,() => json(req,131072)) : void res.writeHead(403).end();
        if (req.headers.origin !== origin) return void res.writeHead(403).end();
        const image = url.startsWith(path + "/image/") ? url.slice(path.length + 7).split("/") : undefined;
        if (image) {
            if (!routes.image || image.length !== 2 || !/^image\/[a-z]+$/.test(req.headers["content-type"] ?? "")) return void res.writeHead(403).end();
            const {status,body} = await routes.image(image[0],image[1],await received(req,maxImageBytes));
            return reply(res,status,body);
        }
        if (!isJson) return void res.writeHead(403).end();
        if (url === "/probe") {
            // An open page asks this before it sends its private address to whoever has this port now.
            const {challenge} = await json(req,1024) as {challenge?: unknown};
            if (typeof challenge !== "string" || !/^[a-f0-9]{64}$/.test(challenge)) return void res.writeHead(400).end();
            return reply(res,200,{proof:createHmac("sha256",path).update(challenge).digest("hex"),instance,build:assets.build});
        }
        if (url === path + "/api") {
            let request: unknown;
            try { request = await json(req,maxRequest); }
            catch { return reply(res,409,{code:"invalid",message:"Invalid request."}); }
            const {status,body} = await routes.api(request);
            return reply(res,status,body);
        }
        if (url !== path || !routes.rpc) return void res.writeHead(404).end();
        try {
            const {action,...params} = await json(req,32768) as Record<string,unknown>;
            if (typeof action !== "string") throw new Error("Invalid request");
            reply(res,200,await routes.rpc(action,params));
        } catch { res.writeHead(409).end(); }
    }
    const server = createServer((req,res) => void answer(req,res).catch(() => { if (res.headersSent) res.destroy(); else res.writeHead(409).end(); }));
    const listen = async (port: number) => { server.listen(port,"127.0.0.1"); await once(server,"listening"); };
    if (options.address) {
        const {address} = options;
        await listen(address.port).then(() => { path = address.path; },() => listen(0));
    } else await listen(0);
    const {port} = server.address() as {port: number};
    host = "127.0.0.1:" + port;
    return {server,url:"http://" + host + path,origin:"http://" + host,address:{port,path},serve(value: PageRoutes) { routes = value; }};
}
