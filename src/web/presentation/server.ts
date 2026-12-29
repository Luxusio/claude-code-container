import { createCipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { failed } from "../../failure/adapters/incidents.js";
import { answerOf, CccError } from "../../failure/domain/index.js";
import { builtAssets, type Assets, type Encoding } from "../adapters/assets.js";
import { maxPorts, type PageAddress } from "../adapters/address.js";
import { maxFileBytes } from "../../talk/adapters/attachments.js";
import { maxImageBytes } from "../adapters/images.js";
import { assetPath, linkHtml, pageHtml, placeHtml } from "./page.js";
import { startViews } from "./views.js";

/** Where the page stands that another computer shows: the addresses there, on loopback, which lead here. `around`: the page of CCC there. */
export interface Seen { page: string; views: string; around: string[] }
export interface PageRoutes {
    /** Number of the last event. A page asks for it before it reads anything, so that it misses nothing that happens meanwhile. */
    happened?(): number;
    /** Requests of the page. Refusals are answers too, so this does not throw. `other`: the page that asks says that it is of another version. */
    api(request: unknown, from?: Seen, other?: boolean): Promise<{status: number; body: unknown}>;
    image?(project: string, session: string, bytes: Buffer): Promise<{status: number; body: unknown}>;
    /** Any file that the user gives to an agent. */
    file?(project: string, name: string, bytes: Buffer): Promise<{status: number; body: unknown}>;
    /** `/control` and `/hooks/...`: programs of this computer. A browser always sends an Origin and is refused before. */
    outside?(req: IncomingMessage, res: ServerResponse): Promise<void>;
}

/** Fast rather than small: it is built anew for every request. */
const packed = (text: string, encoding?: Encoding) => encoding === "gzip" ? gzipSync(text)
    : encoding ? brotliCompressSync(text,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}) : text;
/** Takes the rest without keeping it, for a moment. Windows would drop the answer, which says why, together with a connection that is closed
 *  while more arrives. Whoever goes on sending for longer than that is cut off. */
function ignoreRest(req: IncomingMessage) {
    const timer = setTimeout(() => { req.destroy(); },3000);
    timer.unref();
    req.once("close",() => { clearTimeout(timer); });
    req.resume();
}
export async function received(req: IncomingMessage, limit: number) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.iterator({destroyOnReturn:false}) as AsyncIterable<Buffer>) {
        if ((size += chunk.length) > limit) {
            // Not before the loop has let go of the request.
            setImmediate(ignoreRest,req);
            throw new CccError("request-large","요청이 너무 큽니다. 한 번에 20 MB까지 보낼 수 있습니다.");
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
const json = async (req: IncomingMessage, limit: number) => JSON.parse((await received(req,limit)).toString("utf8")) as unknown;
export function reply(res: ServerResponse, status: number, value: unknown) {
    res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(value));
}
/** Bytes. A 2 MB file escaped as JSON needs 13 MB, a settings file with every screen that can be saved up to 20 MB. */
export const maxRequest = 20 * 1024 * 1024;

/** Views of plugins, and the pages of other computers. Those come and go while a page is open, each at a port of its own, and the page itself names them. */
/** Every program at 127.0.0.1 gets the cookies of all of them, and a page can set many. A smaller limit would refuse every request from then on. */
export const maxHeaderSize = 1024 * 1024;
/** Views of plugins, and the pages of other computers under names of their own. */
const allFrames = "http://127.0.0.1:* http://*.localhost:*";
/** One loopback address with a private path that is new at every start. Serves the page, its files and its requests, nothing else. */
export async function startPage(options: {address?: PageAddress; assets?: Assets; automation?: boolean} = {}) {
    const assets = options.assets ?? builtAssets();
    const instance = randomUUID(), path = "/" + randomBytes(24).toString("hex");
    const key = options.address?.key ?? randomBytes(32).toString("hex");
    /** For a page that another computer shows. That one keeps it for as long as it likes, so it is not the one of the pages here. */
    const guestKey = createHmac("sha256",key).update("another computer").digest("hex");
    /** The usual address first. Pages that an earlier server had to serve on another port still look for it there. */
    const hosts: string[] = [];
    let routes: PageRoutes | undefined;

    /** The current path, for a page that an earlier server gave the key. It is worthless to everyone else, for another
     *  question and on another port, so nobody can pass it on as an own answer. */
    function sealed(challenge: string, host: string, withKey: string) {
        const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm",Buffer.from(withKey,"hex"),iv).setAAD(Buffer.from(challenge + " " + host));
        return Buffer.concat([iv,cipher.update(JSON.stringify({path,instance,build:assets.build,happened:routes?.happened?.()})),cipher.final(),cipher.getAuthTag()]).toString("base64");
    }

    async function answer(req: IncomingMessage, res: ServerResponse, seen?: Seen) {
        const nonce = randomBytes(20).toString("hex");
        res.setHeader("Cache-Control","no-store");
        res.setHeader("Cross-Origin-Opener-Policy","same-origin");
        res.setHeader("Cross-Origin-Resource-Policy","same-origin");
        res.setHeader("Referrer-Policy","no-referrer");
        res.setHeader("X-Content-Type-Options","nosniff");
        // The page of another computer stands in a frame of this one, and both are the same site. One that never ends its work must not stop the other.
        res.setHeader("Origin-Agent-Cluster","?1");
        res.setHeader("Content-Security-Policy","default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src blob:; media-src blob:; frame-src data: " + (seen ? seen.views : allFrames) + "; frame-ancestors " + (seen ? seen.around.join(" ") : "'none'") + "; base-uri 'none'; form-action 'none'");
        const {host = ""} = req.headers;
        const {url = "",method} = req, origin = "http://" + host, isJson = req.headers["content-type"] === "application/json";
        const html = {"Content-Type":"text/html; charset=utf-8"}, isPage = url === "/" || /^\/[a-f0-9]{48}$/.test(url);
        if (seen ? origin !== seen.page : !hosts.includes(host)) return void (!seen && method === "GET" && isPage && !req.headers.origin && req.socket.localPort
            ? res.writeHead(404,html).end(placeHtml(req.socket.localPort)) : res.writeHead(404).end());
        if (method === "GET") {
            if (req.headers.origin && req.headers.origin !== origin) return void res.writeHead(404).end();
            const accepted = req.headers["accept-encoding"]?.split(",").map(e => e.trim()) ?? [];
            const encoding = (["br","gzip"] as const).find(e => accepted.includes(e));
            if (url === path && !req.headers.origin) {
                const text = pageHtml(seen ? guestKey : key,nonce,assets.build,assets.integrity,options.automation,seen);
                if (encoding) res.setHeader("Content-Encoding",encoding);
                return void res.writeHead(200,html).end(packed(text,encoding));
            }
            if (isPage) return void res.writeHead(404,html).end(linkHtml);
            const name = url.startsWith(assetPath) ? url.slice(assetPath.length) : "";
            if (!assets.has(name)) return void res.writeHead(404).end();
            if (encoding) res.setHeader("Content-Encoding",encoding);
            if (assets.fixed(name)) res.setHeader("Cache-Control","private, max-age=31536000, immutable");
            return void res.writeHead(200,{"Content-Type":assets.type(name)}).end(assets.read(name,encoding));
        }
        if (method !== "POST") return void res.writeHead(404).end();
        // Still starting. An open page asks again.
        if (!routes) return void res.writeHead(url === "/probe" ? 503 : 404).end();
        if (url === "/control" || url.startsWith("/hooks/")) return seen || req.headers.origin || !routes.outside ? void res.writeHead(403).end() : routes.outside(req,res);
        if (req.headers.origin !== origin) return void res.writeHead(403).end();
        const image = url.startsWith(path + "/image/") ? url.slice(path.length + 7).split("/") : undefined;
        if (image) {
            if (!routes.image || image.length !== 2 || !/^image\/[a-z]+$/.test(req.headers["content-type"] ?? "")) return void res.writeHead(403).end();
            if (Number(req.headers["content-length"]) > maxImageBytes) {
                req.resume();
                return reply(res,413,answerOf(new CccError("image-large","Images can have up to 20 MB.")));
            }
            const {status,body} = await routes.image(image[0],image[1],await received(req,maxImageBytes));
            return reply(res,status,body);
        }
        const file = url.startsWith(path + "/file/") ? url.slice(path.length + 6).split("/") : undefined;
        if (file) {
            let name: string | undefined;
            try { name = decodeURIComponent(file[1] ?? ""); } catch { /* no name */ }
            if (!routes.file || file.length !== 2 || !name || name.length > 1024 || req.headers["content-type"] !== "application/octet-stream") return void res.writeHead(403).end();
            if (Number(req.headers["content-length"]) > maxFileBytes) {
                req.resume();
                return reply(res,413,answerOf(new CccError("attachment-large","Files can have up to 30 MB.")));
            }
            const {status,body} = await routes.file(file[0],name,await received(req,maxFileBytes));
            return reply(res,status,body);
        }
        if (!isJson) return void res.writeHead(403).end();
        if (url === "/probe") {
            // An open page asks this before it sends anything private to whoever has this port now.
            let asked: {challenge?: unknown} | null | undefined;
            // Any program of this computer can ask, and what it sends is no failure of CCC to write down.
            try { asked = await json(req,1024) as typeof asked; } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
            const challenge = asked?.challenge;
            if (typeof challenge !== "string" || !/^[a-f0-9]{64}$/.test(challenge)) return void res.writeHead(400).end();
            return reply(res,200,{sealed:sealed(challenge,host,seen ? guestKey : key)});
        }
        if (url !== path + "/api") return void res.writeHead(404).end();
        let request: unknown;
        try { request = await json(req,maxRequest); }
        catch (error) { return refuse(res,
            error instanceof SyntaxError ? new CccError("bad-request","The page sent something that is not a request.",{cause:error}) : error); }
        const from = req.headers["ccc-build"];
        const {status,body} = await routes.api(request,seen,from !== undefined && from !== assets.build);
        reply(res,status,body);
    }
    /** Whatever happens here is no refusal of a feature. Those are answers of `routes`. */
    function refuse(res: ServerResponse, error: unknown) {
        // The page went away while it was still sending. Nobody waits for an answer.
        if (!res.req.complete && (error as NodeJS.ErrnoException | undefined)?.code === "ECONNRESET") return void res.destroy();
        const {status,body} = failed(error,{action:"page"});
        reply(res,status,body);
    }
    const handle = (req: IncomingMessage, res: ServerResponse, seen?: Seen) => void answer(req,res,seen).catch(error => { if (res.headersSent) res.destroy(); else refuse(res,error); });
    const create = () => createServer({maxHeaderSize},(req,res) => handle(req,res));
    const server = create(), servers = [server];
    const listen = async (port: number, on = server) => { on.listen(port,"127.0.0.1"); await once(on,"listening"); };
    const wanted = options.address?.ports ?? [];
    for (const port of [...wanted,0]) try { await listen(port); break; } catch (error) { if (!port) throw error; }
    const {port} = server.address() as {port: number};
    const others = wanted.slice(1).filter(p => p !== port);
    for (const other of others) try { const more = create(); await listen(other,more); servers.push(more); } catch { /* somebody has it */ }
    const origins = servers.map(s => "http://127.0.0.1:" + (s.address() as {port: number}).port), [origin] = origins;
    // After the page has its port, so that the frames cannot take it.
    const views = await startViews(options.address?.views,origins);
    hosts.push(...origins.map(o => o.slice(7)));
    // Unusual ports are kept next to the usual one, which the next server tries first.
    return {server,views,url:origin + path,origin,origins,port,address:{ports:[...new Set([wanted[0] ?? port,port,...others])].slice(0,maxPorts),key,views:views.port} satisfies PageAddress,serve(value: PageRoutes) { routes = value; },
        /** The present path, for another computer that may open the page. */ path,/** A request that came through the door from another computer, which has proven its key. */ through:handle,
        close:async () => {
            await Promise.all(servers.map(s => new Promise<void>(done => { s.close(() => done()); s.closeAllConnections(); })));
        }};
}
