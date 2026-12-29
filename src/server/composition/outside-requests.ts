import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { received, reply } from "../../web/presentation/server.js";
import { typedSession, type TypedSession } from "../adapters/state.js";
import type { Feature } from "../presentation/feature.js";

const largestHook = 262144;
interface Ports {
    /** Of this server, and the key that proves to it that a program of this user asks. */
    server: {id: string; key: string; /** Where it serves pages. */ origins: string[]; /** Which copy of its version it is, if it came with the app. */ build?: string};
    features: Feature[];
    /** Connects a folder. */
    open(path: string): Promise<void>;
    /** Opens what somebody typed as `ccc` in a terminal. */
    start(session: TypedSession): Promise<{id: string; project: string}>;
    /** Puts files of the server back that were deleted. */
    repair(): void;
    report(error: unknown): void;
}

/** Requests that do not come from the page: of another `ccc agent serve`, and hooks of outside services. */
export function outsideRequests({server:{id,key,origins,build},features,open,start,repair,report}: Ports) {
    const expected = Buffer.from("Bearer " + key);
    /** Another `ccc agent serve` of this user. */
    async function control(req: IncomingMessage, res: ServerResponse) {
        const given = Buffer.from(req.headers.authorization ?? "");
        const isAllowed = req.headers["content-type"] === "application/json" && given.length === expected.length && timingSafeEqual(given,expected);
        if (!isAllowed) return void res.writeHead(403).end();
        try {
            // The environment of a terminal can be large.
            const {action,path,session} = JSON.parse((await received(req,2097152)).toString("utf8")) as {action?: string; path?: unknown; session?: unknown};
            if (action === "start") {
                const {id,project} = await start(typedSession.parse(session));
                return reply(res,200,{id,project});
            }
            const command = features.find(f => action !== undefined && Object.hasOwn(f.commands ?? {},action))?.commands?.[action!];
            if (command) return reply(res,200,await command());
            if (action === "open" && typeof path === "string") await open(path);
            else if (action === "hello") {
                repair();
                return reply(res,200,{id,origins,...(build === undefined ? {} : {build})});
            } else throw new Error("Unknown request");
            reply(res,200,{id});
        } catch (error) { reply(res,409,{message:(error as Error).message,code:(error as {code?: string}).code}); }
    }

    const hooks = new Map(features.flatMap(f => Object.entries(f.hooks ?? {})));
    /** Undefined if it is too large, or if it did not arrive completely. */
    async function contentOf(req: IncomingMessage, tooLarge: () => void) {
        if (Number(req.headers["content-length"] ?? 0) > largestHook) return tooLarge();
        try { return await received(req,largestHook); }
        catch (error) { if ((error as {code?: string}).code === "request-large") tooLarge(); }
    }
    async function hook(req: IncomingMessage, res: ServerResponse) {
        const [,name,path] = /^\/hooks\/([a-z-]{1,40})\/([A-Za-z0-9-]{1,100})$/.exec(req.url ?? "") ?? [];
        const handle = hooks.get(name);
        if (!handle) return void res.writeHead(403).end();
        const body = await contentOf(req,() => {
            for (const {hookTooLarge} of features) try { hookTooLarge?.[name]?.(path); } catch (error) { report(error); }
        });
        if (!body) {
            res.setHeader("Connection","close");
            return reply(res,413,{code:"too-large"});
        }
        const answer = await handle({path,headers:req.headers,body});
        reply(res,answer.status,answer.body);
    }
    return (req: IncomingMessage, res: ServerResponse) => req.url === "/control" ? control(req,res) : hook(req,res).catch(error => {
        report(error);
        res.destroy();
    });
}
