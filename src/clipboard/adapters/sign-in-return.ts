import { randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect, Server as NetServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

// A CLI that signs in waits on a port of its own `localhost` for the browser. In a container that is not the `localhost` of the
// browser. This side listens there on the computer, only for that visit, and the container fetches it over the connection that
// it opened the browser with. What the visit carries is a sign-in code: it stays in memory and is never written or logged.

/** Where the browser is sent after a sign-in, if that is a port of this computer. */
export function returnAddress(opened: string): {port: number; path: string} | undefined {
    try {
        const page = new URL(opened), back = new URL(page.searchParams.get("redirect_uri") ?? "");
        const port = Number(back.port);
        if (page.protocol !== "https:" || back.protocol !== "http:" || !["localhost","127.0.0.1","[::1]"].includes(back.hostname) || port < 1024) return undefined;
        return {port,path:back.pathname};
    } catch { return undefined; }
}

/** Whether some program of this computer answers there. A port can also be kept without one: WSL with a mirrored network does that with thousands. */
const isAnswered = (port: number) => new Promise<boolean>(done => {
    const link = connect({port,host:"127.0.0.1"}), end = (value: boolean) => { link.destroy(); done(value); };
    link.once("connect",() => end(true)).once("error",() => end(false)).setTimeout(500,() => end(false));
});

/** What the CLI answered to the browser. */
export interface Answer { status: number; location?: string; type?: string; body?: string }
interface Visit { target: string; res: ServerResponse }
interface Return { port: number; paths: Set<string>; servers: Server[]; visits: Visit[]; asked?: Visit; alone?: NodeJS.Timeout; wake?: () => void; end: () => void }

const limits = {open:4,visits:4,target:16_384,wait:25_000,life:10 * 60_000,alone:5_000,asked:40_000};
const page = (res: ServerResponse, status: number, text: string) => {
    res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});
    res.end(text);
};
/** Only the text of the page is wanted. Without its scripts it cannot reach other programs on this computer. */
const guarded = {"Content-Security-Policy":"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};

export function createSignInReturns(life = limits.life, wait = limits.wait, patience: {alone: number; asked: number} = limits) {
    const open = new Map<string,Return>();
    /** Ends it unless the container comes for a visit, or with the answer, in time. It may have stopped, and the browser would load for minutes. */
    function limit(own: Return, time: number) {
        clearTimeout(own.alone);
        own.alone = setTimeout(() => own.end(),time);
        own.alone.unref();
    }
    /** The container came, or there is nothing left to come for. The answer that it still owes keeps its own time. */
    function here(own: Return) { if (!own.asked) clearTimeout(own.alone); }
    function visited(own: Return, target: string, host: string | undefined, res: ServerResponse) {
        const path = target.split("?")[0];
        if (host !== `localhost:${own.port}` && host !== `127.0.0.1:${own.port}` && host !== `[::1]:${own.port}` || !own.paths.has(path)) return page(res,404,"Not found");
        if (target.length > limits.target || own.visits.length >= limits.visits) return page(res,429,"Too many requests");
        const visit = {target,res};
        own.visits.push(visit);
        res.once("close",() => { own.visits = own.visits.filter(v => v !== visit); if (!own.visits.length) here(own); });
        if (own.wake) own.wake(); else if (!own.asked) limit(own,patience.alone);
    }
    async function listen(own: Return, address: string) {
        const server = createServer((req,res) => {
            if (req.method !== "GET") return page(res,405,"Not allowed");
            visited(own,req.url ?? "/",req.headers.host,res);
        });
        server.unref();
        const isOpen = await new Promise<boolean>(done => {
            server.once("error",() => done(false));
            server.listen({port:own.port,host:address,exclusive:true},() => done(true));
        });
        if (isOpen) own.servers.push(server);
        return isOpen;
    }
    return {
        /** Undefined: nothing to wait for. Where the container shares the network of the computer, its own CLI has the port already.
         *  Unreachable: the browser would end on a page that does not load. */
        async expect(opened: string): Promise<{id: string} | "unreachable" | undefined> {
            const back = returnAddress(opened);
            if (!back) return undefined;
            // A second try of the same CLI takes the place of the first one.
            const earlier = [...open.values()].filter(other => other.port === back.port);
            for (const other of earlier) other.end();
            const withoutPort = async () => await isAnswered(back.port) ? undefined : "unreachable";
            if (open.size >= limits.open) return withoutPort();
            const id = randomBytes(16).toString("hex"), own: Return = {port:back.port,paths:new Set([back.path]),servers:[],visits:[],end() {
                if (!open.delete(id)) return;
                clearTimeout(timer);
                clearTimeout(own.alone);
                for (const {res} of [...own.visits,...own.asked ? [own.asked] : []]) if (!res.headersSent) page(res,504,"The sign-in is over. Start it again in CCC.");
                for (const server of own.servers) {
                    // That of an HTTP server would also cut off connections whose answer is still on its way, and Windows drops it then.
                    NetServer.prototype.close.call(server);
                    // A browser opens connections ahead and keeps them.
                    setTimeout(() => server.closeAllConnections(),1000).unref();
                }
                own.wake?.();
            }};
            const timer = setTimeout(() => own.end(),life);
            timer.unref();
            open.set(id,own);
            let isOpen = await listen(own,"127.0.0.1");
            // The port of the first try is free a moment after its end.
            for (let i = 0; !isOpen && earlier.length && i < 10; i++) { await pause(50); isOpen = await listen(own,"127.0.0.1"); }
            if (!isOpen) { own.end(); return withoutPort(); }
            // Browsers try this one first for `localhost`. Not every computer has it.
            await listen(own,"::1");
            return {id};
        },
        /** The next visit of the browser. Null: none yet. Undefined: it is over. `left`: whoever asks is gone, so the visit stays for the next one. */
        async next(id: string, left?: AbortSignal): Promise<{port: number; target: string} | null | undefined> {
            const own = open.get(id);
            if (!own) return undefined;
            here(own);
            if (!own.visits.length) await new Promise<void>(done => {
                const wake = () => { clearTimeout(timer); left?.removeEventListener("abort",wake); if (own.wake === wake) delete own.wake; done(); };
                const timer = setTimeout(wake,wait);
                own.wake = wake;
                left?.addEventListener("abort",wake);
            });
            if (!open.has(id)) return undefined;
            if (left?.aborted) {
                if (own.visits.length && !own.asked) limit(own,patience.alone);
                return null;
            }
            const visit = own.visits.shift();
            if (!visit) return null;
            own.asked = visit;
            limit(own,patience.asked);
            return {port:own.port,target:visit.target};
        },
        /** Undefined: it is over. True: the CLI sends the browser to another page of its own, so another visit follows. */
        answer(id: string, {status,location,type,body}: Answer): boolean | undefined {
            const own = open.get(id), visit = own?.asked;
            if (!own || !visit) return undefined;
            delete own.asked;
            clearTimeout(own.alone);
            if (own.visits.length) limit(own,patience.alone);
            let next: URL | undefined;
            try { next = location === undefined ? undefined : new URL(location,`http://localhost:${own.port}${visit.target}`); } catch { /* No address: shown without. */ }
            const isWeb = next?.protocol === "https:" || next?.protocol === "http:", stays = isWeb && next!.protocol === "http:" && next!.port === String(own.port);
            if (stays) own.paths.add(next!.pathname);
            if (!visit.res.destroyed) {
                visit.res.writeHead(status >= 200 && status < 600 ? status : 502,{...guarded,"Content-Type":type && /^text\/(?:html|plain)\b/.test(type) ? type : "text/plain; charset=utf-8",...(isWeb ? {Location:next!.href} : {})});
                visit.res.end(Buffer.from(body ?? "","base64"));
            }
            // The CLI refuses a visit that is not its own. The right one may still come.
            if (!stays && status < 400) { if (visit.res.writableFinished) own.end(); else visit.res.once("close",() => own.end()); }
            return stays;
        },
        /** Nobody comes back: the browser was not opened, or whoever asked for it is gone. */
        end(id: string) { open.get(id)?.end(); },
        close() { for (const own of [...open.values()]) own.end(); },
    };
}
