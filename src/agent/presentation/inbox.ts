import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "../../home-layout.js";
import type { Notice } from "../domain/session.js";
import { endpoint } from "../adapters/endpoint.js";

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
        if (typeof key !== "string" || !valid.test(key)) throw new Error("Invalid coordinator ID");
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

/** Older requests on the page address: notices of every coordinator, until the Inbox panel keeps its own. */
export const inboxRequests = (source = inboxSource()) => async (action: string, {key,id,reply}: Record<string,unknown>): Promise<unknown> =>
    action === "list" ? source.list() : source.action(key as string,id as string,action,reply as string | undefined);
