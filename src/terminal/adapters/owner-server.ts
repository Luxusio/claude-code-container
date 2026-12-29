import { timingSafeEqual } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import { ZodError } from "zod";
import { failed } from "../../failure/adapters/incidents.js";
import type { TerminalSessions } from "../application/sessions.js";
import { TerminalError } from "../domain/session.js";
import { CLI_VERSION } from "../../utils.js";
import { protocol } from "./state.js";
import type { HeldPorts } from "./held-ports.js";
import { requests, type OwnerRequests } from "./protocol.js";

const bodyLimit = 4 * 1024 * 1024; // includes the environment of a new shell

/** The socket is private to the user. The key also proves which owner a client means. */
export function ownerListener(id: string, key: string, sessions: TerminalSessions, ports: HeldPorts, active: () => void, retire: () => void): RequestListener {
    const expected = Buffer.from("Bearer " + key);
    async function call(method: string, params: unknown): Promise<unknown> {
        if (!Object.hasOwn(requests,method)) throw new TerminalError("bad-request","Unknown terminal request.");
        const input = requests[method as keyof OwnerRequests].parse(params);
        switch (method as keyof OwnerRequests) {
            case "hello": return {id,protocol,pid:process.pid,release:CLI_VERSION};
            case "retire":
                if (sessions.busy()) throw new TerminalError("busy","A session is still running.");
                return void retire();
            case "list": return sessions.list(requests.list.parse(input).project);
            case "start": return sessions.start(requests.start.parse(input));
            case "opened": { const r = requests.opened.parse(input); return {owner:id,...sessions.opened(r.project,r.id)}; }
            case "read": { const r = requests.read.parse(input); return sessions.read(r.project,r.id,r.after,r.client,r.wait); }
            case "settled": { const r = requests.settled.parse(input); return sessions.settled(r.project,r.id,r.wait); }
            case "claim": { const r = requests.claim.parse(input); return sessions.claim(r.project,r.id,r.client,r.open); }
            case "fence": { const r = requests.fence.parse(input); return sessions.fence(r.project,r.id,r.client,r.lease,r.sequence); }
            case "input": { const r = requests.input.parse(input); return sessions.input(r.project,r.id,r.client,r.data,r.lease,r.sequence,r.bytes); }
            case "say": { const r = requests.say.parse(input); return sessions.say(r.project,r.id,r.text,r.since); }
            case "interrupt": { const {project,id} = requests.interrupt.parse(input); return sessions.interrupt(project,id); }
            case "resize": { const r = requests.resize.parse(input); return sessions.resize(r.project,r.id,r.client,{cols:r.cols,rows:r.rows},r.lease); }
            case "stop": {
                const r = requests.stop.parse(input);
                await sessions.stop(r.project,r.id,r.client,r.lease);
                return;
            }
            case "forget": { const r = requests.forget.parse(input); return sessions.forget(r.project,r.id); }
            case "seen": { const r = requests.seen.parse(input); return sessions.seen(r.project,r.id); }
            case "hold": { const r = requests.hold.parse(input); return {owner:id,...await ports.hold(r.path,r.port)}; }
            case "complete": { const r = requests.complete.parse(input); return sessions.complete(r.project,r.id,r.completed); }
        }
    }
    return async (req,res) => {
        const given = Buffer.from(req.headers.authorization ?? "");
        if (given.length !== expected.length || !timingSafeEqual(given,expected) || req.method !== "POST") return void res.writeHead(403).end();
        active();
        let status = 200, reply: unknown;
        try {
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const chunk of req) {
                length += (chunk as Buffer).length;
                if (length > bodyLimit) throw new TerminalError("bad-request","The request is too large.");
                chunks.push(chunk as Buffer);
            }
            reply = await call((req.url ?? "").slice(1),JSON.parse(Buffer.concat(chunks).toString("utf8"))) ?? {};
        } catch (error) {
            status = 409;
            const unreadable = error instanceof ZodError || error instanceof SyntaxError;
            const method = (req.url ?? "").slice(1);
            reply = failed(unreadable ? new TerminalError("bad-request","Invalid terminal request.") : error,
                {action:Object.hasOwn(requests,method) ? "owner " + method : "owner"}).body;
        }
        res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(reply));
    };
}
export const ownerHttp = (listener: RequestListener) => createServer({requestTimeout:30000},listener);
