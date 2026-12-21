import { realpathSync } from "node:fs";
import { createTerminalService } from "../../terminal/presentation/service.js";
import { createGitPanel } from "../../git/presentation/panel.js";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "../../home-layout.js";
import { portableSettings, previewSettings, applySettings } from "../../home/presentation/settings.js";
import type { Notice } from "../domain/session.js";
import { endpoint } from "../adapters/endpoint.js";
import { collectQuota } from "../../credentials/adapters/quota.js";
import { names, quotaList, quotaSummary } from "../../credentials/presentation/quota-list.js";
import type { Provider, Quota } from "../../credentials/domain/quota.js";
import { inboxPage } from "./inbox-page.js";

const valid = /^[a-f0-9]{24}$/;
export function inboxSource(dir = join(runDir(), "agents")) {
    function keys() {
        if (!existsSync(dir)) return [];
        const info = lstatSync(dir);
        if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid()))
            throw new Error("Unsafe agent directory");
        return readdirSync(dir).filter(f => /^[a-f0-9]{24}\.json$/.test(f)).map(f => f.slice(0,24));
    }
    async function request(key: string, route: "overview" | "respond" | "result", body: object) {
        if (!valid.test(key)) throw new Error("Invalid coordinator ID");
        const data = endpoint(join(dir, key + ".json"));
        process.kill(data.pid, 0);
        const response = await fetch("http://127.0.0.1:" + data.port + "/" + route, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(2500),
            headers: {Authorization: "Bearer " + data.admin, "Content-Type":"application/json"},
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error("Coordinator refused request");
        return { project: data.project ?? key, value: await response.json() };
    }
    return {
        async list() {
            const projects = keys();
            let unavailable = 0;
            const rows = await Promise.all(projects.map(async key => {
                try {
                    const { project, value } = await request(key, "overview", {});
                    const {sessions, notices} = value as {sessions: object[]; notices: Notice[]};
                    return {key, project, sessions, items: notices.map(n => ({ ...n, project, key }))};
                } catch { unavailable++; return {key, project:key, sessions:[], items:[]}; }
            }));
            return { projects: projects.length, unavailable, tree: rows.map(({key,project,sessions}) => ({key,project,sessions})),
                rows: rows.flatMap(entry => entry.items).sort((a,b) => b.at - a.at) };
        },
        async action(key: string, id: string, action: string, reply?: string) {
            if (!keys().includes(key) || typeof id !== "string") throw new Error("Invalid target");
            if (action === "result") return (await request(key, "result", {id})).value;
            if (action === "read") return (await request(key, "respond", {id})).value;
            if (action === "reply" && typeof reply === "string" && reply.trim() && reply.length <= 8192)
                return (await request(key, "respond", {id, reply})).value;
            throw new Error("Invalid action");
        },
    };
}

export async function startInbox(source = inboxSource(), load = collectQuota, directory = process.cwd()) {
    const root = realpathSync(directory);
    const terminal = createTerminalService(root);
    const git = createGitPanel(root);
    const cache = new Map<Provider, { until: number; data: Promise<{rows: Quota[]; at: number}> }>();
    async function quota(runtime: unknown) {
        const provider = runtime === "antigravity" ? "agy" : runtime;
        const providers = Object.keys(names) as Provider[];
        const keys = provider === undefined || provider === "local" ? providers : providers.filter(p => p === provider);
        if (!keys.length) throw new Error("Unknown runtime");
        // Share in-flight reads between local (all runtimes) and scoped sessions.
        const now = Date.now();
        const missing = keys.filter(key => (cache.get(key)?.until ?? 0) <= now);
        if (missing.length) {
            const data = load(missing).then(rows => ({rows, at: Date.now()})).catch(error => {
                for (const key of missing) if (cache.get(key)?.data === data) cache.delete(key);
                throw error;
            });
            for (const key of missing) cache.set(key, {until: now + 60000, data});
        }
        const results = await Promise.all(keys.map(key => cache.get(key)!.data));
        const rows = results.flatMap((result, i) => result.rows.filter(row => row.provider === keys[i]));
        const html = quotaList(rows, Math.min(...results.map(r => r.at)), portableSettings().usage.warningPercent);
        return runtime === undefined ? html : {summary: quotaSummary(rows), html};
    }
    const path = "/" + randomBytes(24).toString("hex");
    const nonce = randomBytes(20).toString("hex");
    let host = "";
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; frame-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        if (!host || req.headers.host !== host) return void res.writeHead(404).end();
        if (req.method === "GET" && req.url?.startsWith(path + "/")) {
            const name = req.url.slice(path.length + 1);
            if (!["workbench.js","workbench.css","editor.js","git.js","terminal.js","terminal.css"].includes(name)
                || (req.headers.origin && req.headers.origin !== "http://" + host)) return void res.writeHead(404).end();
            try {
                const compressed = req.headers["accept-encoding"]?.split(",").some(e => e.trim() === "gzip");
                const bytes = await readFile(new URL("../../../dist/web/" + name + (compressed ? ".gz" : ""), import.meta.url));
                res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
                if (compressed) res.setHeader("Content-Encoding", "gzip");
                res.writeHead(200, {"Content-Type":name.endsWith(".css") ? "text/css" : "text/javascript"}).end(bytes);
            } catch { res.writeHead(404).end(); }
            return;
        }
        if (req.url !== path || (req.method === "GET" && req.headers.origin)) return void res.writeHead(404).end();
        if (req.method === "GET" && !req.headers.origin) {
            try {
                const page = inboxPage(nonce, portableSettings().inbox);
                res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}).end(page);
            } catch { res.writeHead(503).end("Unable to read CCC settings. Check the local configuration file."); }
            return;
        }
        if (req.method !== "POST" || req.headers.origin !== "http://" + host || req.headers["content-type"] !== "application/json")
            return void res.writeHead(403).end();
        try {
            let input = "";
            req.setEncoding("utf8");
            for await (const chunk of req) {
                input += chunk;
                if (input.length > 32768) throw new Error();
            }
            const {action, ...params} = JSON.parse(input);
            if (typeof action !== "string") throw new Error("Invalid request");
            const {key,id,reply,candidate,expected} = params;
            let value: unknown;
            switch (action) {
                case "settings": value = portableSettings(); break;
                case "previewSettings": value = previewSettings(candidate); break;
                case "applySettings": value = applySettings(candidate, expected); break;
                case "usage": value = await quota(params.provider); break;
                case "list": value = {...await source.list(), localRoot: root}; break;
                case "panelContext": value = {root}; break;
                case "gitStatus": case "gitDiff": value = await git(action, params); break;
                case "terminalList": case "terminalStart": case "terminalRead":
                case "terminalInput": case "terminalResize": case "terminalStop": case "terminalClaim":
                    value = await terminal.handle(action, params); break;
                default: value = await source.action(key, id, action, reply);
            }
            res.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify(value));
        } catch { res.writeHead(409).end(); }
    });
    server.once("close", () => terminal.dispose());
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Inbox unavailable");
    host = "127.0.0.1:" + addr.port;
    return { server, url: "http://" + host + path };
}
