import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { z } from "zod";
import type { Provider, SavedSession } from "../domain/session.js";
import type { Finish } from "../ports/host.js";
import { createRegistry } from "../application/registry.js";
import { agentTools, send } from "./rpc.js";

const secret = () => randomBytes(32).toString("hex");
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
export type Launch = (key: string, provider: Provider, prompt: string, finish: Finish, id: string, parent?: string) => () => void;

const subagentEvent = z.object({event:z.enum(["SubagentStart","SubagentStop"]),id:z.string().regex(/^[\w.-]{1,128}$/),type:z.string().max(200).transform(t => t.slice(0,60))});
const conversationEvent = z.object({id:z.guid()});
const clientProcess = z.object({pid:z.int().positive(),started:z.string().min(1).max(256)});
const savedState = z.object({
    port:z.int().min(1).max(65535),
    keys:z.array(z.object({hash:z.string().regex(/^[a-f0-9]{64}$/),id:z.uuid()})),
    sessions:z.array(z.object({id:z.uuid(),parent:z.uuid().optional(),provider:z.enum(["claude","codex","antigravity"]),
        phase:z.enum(["open","running","completed","failed","cancelling","cancelled","unknown"]),retrieved:z.int(),peers:z.array(z.uuid()),
        job:z.boolean().optional(),lost:z.int().optional()})).max(256),
    /** Terminals the user opened with `ccc agent open`. null: an older client that did not say. */
    external:z.record(z.uuid(),clientProcess.nullable()),
});
/** Key hashes and relations. Never a usable key, a message, a task or a result. */
export type SavedCoordinator = z.infer<typeof savedState>;
export const parseCoordinator = (value: unknown): SavedCoordinator => savedState.parse(value);
export interface Continuity {
    saved?: SavedCoordinator;
    save(state: SavedCoordinator): void;
    resume(id: string, provider: Provider, finish: Finish): () => void;
}

/** `conversation` hears which conversation the CLI of a session shows. */
export function coordinator(launch: Launch, heartbeatMs = 20000, continuity?: Continuity, conversation?: (session: string, id: string) => void) {
    const admin = secret();
    const keys = new Map<string, string>((continuity?.saved?.keys ?? []).map(k => [k.hash,k.id]));
    const external = new Map(Object.entries(continuity?.saved?.external ?? {}));
    const signals = new Map<string, () => void>();
    let previous = "";
    let detached = false;
    function save(again = false) {
        const address = server.address();
        if (!continuity || detached || !address || typeof address === "string") return;
        const state: SavedCoordinator = {port:address.port, keys:Array.from(keys,([hash,id]) => ({hash,id})),
            sessions:registry.saved() as SavedSession[], external:Object.fromEntries(external)};
        const text = JSON.stringify(state);
        if (text === previous && !again) return;
        previous = text;
        continuity.save(state);
    }
    function grant(id: string) {
        const key = secret();
        keys.set(digest(key), id);
        return key;
    }
    function revoke(id: string) {
        for (const [hash,owner] of keys) if (owner === id) keys.delete(hash);
    }
    /** The job is over: its key must stop working before anyone hears about it. */
    const settle = (id: string, finish: Finish): Finish => (ok, result) => { revoke(id); finish(ok, result); save(); };
    const registry = createRegistry({
        id: randomUUID,
        now: Date.now,
        notify: id => signals.get(id)?.(),
        launch(id, provider, task, finish, parent) {
            const key = grant(id);
            try {
                return launch(key, provider, task, settle(id, finish), id, parent);
            } catch (error) { revoke(id); throw error; }
        },
        ...(continuity ? {resume: (id: string, provider: Provider, finish: Finish) => continuity.resume(id, provider, settle(id, finish))} : {}),
    }, continuity?.saved?.sessions);
    function close(id: string) {
        registry.close(id);
        revoke(id);
        external.delete(id);
        save();
    }
    /** Takes back `open` when no terminal came out of it. */
    function discard(id: string) {
        registry.discard(id);
        revoke(id);
        save();
    }
    const server = createServer(async (req, res) => {
        const authorization = req.headers.authorization ?? "";
        const key = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
        const caller = keys.get(digest(key));
        if ((!caller && key !== admin) || req.headers.origin || req.method !== "POST") {
            res.writeHead(403).end();
            return;
        }
        const reply = (data: unknown) => {
            res.writeHead(200, {"Content-Type": "application/json", "Cache-Control": "no-store"});
            res.end(JSON.stringify(data));
            save();
        };
        try {
            let body = "";
            req.setEncoding("utf8");
            for await (const chunk of req) {
                body += chunk;
                if (body.length > 65536) throw new Error("Request too large");
            }
            const data = JSON.parse(body);
            if (caller && req.url === "/mcp") {
                await agentTools(registry, caller, req, res, data);
                return save();
            }
            if (caller && req.url === "/inbox") return reply(registry.inbox(caller));
            if (caller && req.url === "/subagent") {
                const {event, id, type} = subagentEvent.parse(data);
                registry.subagent(caller, id, type, event === "SubagentStart" ? "running" : "ended");
                return reply({});
            }
            if (caller && req.url === "/conversation") {
                conversation?.(caller, conversationEvent.parse(data).id);
                return reply({});
            }
            if (caller && req.url === "/notify") {
                if (signals.has(caller)) throw new Error("Already subscribed");
                res.writeHead(200, {"Content-Type": "text/event-stream"});
                res.write(": ready\n\n");
                const notify = () => res.write("data: inbox\n\n");
                signals.set(caller, notify);
                // A silent fetch stream can time out during long stretches of typing.
                // SSE comments keep it open without triggering the terminal bell.
                const timer = setInterval(() => res.write(": keepalive\n\n"), heartbeatMs);
                timer.unref();
                res.on("close", () => {
                    clearInterval(timer);
                    signals.delete(caller);
                });
                if (registry.list(caller).some(s => s.id === caller && s.queued)) notify();
                return;
            }
            if (req.url === "/a2a" && data.jsonrpc === "2.0" && data.method === "SendMessage") {
                return reply({jsonrpc: "2.0", id: data.id, result: send(registry, caller, data.params)});
            }
            if (!caller) {
                switch (req.url) {
                    case "/open": {
                        const id = registry.open(data.provider);
                        external.set(id, clientProcess.safeParse(data.process).data ?? null);
                        return reply({id, key: grant(id)});
                    }
                    case "/close": {
                        const id = keys.get(digest(String(data.key)));
                        if (!id) throw new Error("Session expired");
                        close(id);
                        return reply({closed: true});
                    }
                    case "/spawn": return reply({id: registry.spawn(undefined, data.provider, data.text)});
                    case "/link":
                    case "/unlink":
                        registry.link(data.id, data.peer, req.url === "/link");
                        return reply({linked: req.url === "/link"});
                    case "/overview": return reply({notices:registry.notifications(), sessions:registry.list()});
                    case "/notifications": return reply(registry.notifications());
                    case "/respond": return reply(registry.respond(data.id, data.reply));
                    case "/list": return reply(registry.list());
                    case "/preview": return reply(registry.preview(data.id));
                    case "/result": return reply(registry.result(undefined, data.id));
                    case "/cancel": registry.cancel(undefined, data.id); return reply({state: "cancelling"});
                }
            }
            res.writeHead(403).end();
        } catch {
            if (!res.headersSent) res.writeHead(400);
            res.end("Invalid or unavailable operation");
        }
    });
    function end() {
        server.close();
        server.closeAllConnections();
    }
    return {server, admin, registry, external: () => Array.from(external), close, discard, save,
        /** Identity for a terminal that this server starts itself. */
        open(provider: Provider, parent?: string) {
            const id = registry.open(provider, parent);
            const key = grant(id);
            save();
            return {id, key};
        },
        /** Ends the delegated work together with the coordinator. */
        shutdown() {
            for (const job of registry.list()) if (job.phase === "running") registry.cancel(undefined, job.id);
            keys.clear();
            end();
        },
        /** Only this server ends. Jobs and keys stay valid for the next one. */
        detach() {
            save();
            detached = true;
            end();
        },
    };
}
export type Coordinator = ReturnType<typeof coordinator>;
