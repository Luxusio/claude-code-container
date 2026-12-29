import { realPath } from "../../real-path.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { askLocal, type LocalAnswer } from "../../local-request.js";
import { nativeProjects } from "../../project/composition/native.js";
import { allowComputer, coordinatorFile, runningServer } from "../../server/adapters/state.js";
import { AgentError, isProvider, type Provider } from "../domain/session.js";
import { agentEnvironment, containerAgent } from "../adapters/launch.js";
import { envelope } from "../adapters/rpc.js";
import { endpoint } from "../adapters/endpoint.js";

/** Every refusal here is meant for the user, so it is shown without a stack. */
const refused = (message: string) => new AgentError("unavailable",message);

function start(entry: string, port: number, key: string, provider: Provider, plugins?: string[]) {
    const profile = process.env.CCC_PROFILE || "default", {file,args} = containerAgent(entry, provider, port, profile, undefined, undefined, {plugins});
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string,string] => e[1] !== undefined));
    return spawn(file, args, {stdio: "inherit", env: {...env, ...agentEnvironment(provider, port, key, env, {profile, plugins})}});
}

export async function agentCli(args: string[], entry: string) {
    const [action, target, ...rest] = args;
    const folder = realPath(process.cwd());
    if (action === "serve") {
        const more = args.slice(1);
        if (more.length) console.error("ccc agent serve has no options. Ignored: " + more.join(" "));
        const { serveUser } = await import("../../server/composition/user-server.js");
        return serveUser(entry, folder);
    }
    if (action === "allow") {
        const server = await runningServer();
        if (!server) throw refused("Run ccc agent serve first.");
        const {name,address,code,left} = await allowComputer(server);
        console.log("This computer can now be used from another one with CCC. There, open Settings, Computers and add it.\n"
            + "Name     " + name + (address ? "\nAddress  " + address : "") + "\nCode     " + code + "  (" + Math.ceil(left / 60000) + " minutes, once)");
        return;
    }
    let file = coordinatorFile(folder);
    // Folders of one project share one coordinator.
    if (!existsSync(file)) {
        try { file = nativeProjects().find(folder)?.project.checkouts.map(c => coordinatorFile(c.path)).find(existsSync) ?? file; }
        catch { /* Without a readable project list only this folder can match. */ }
    }
    let data: ReturnType<typeof endpoint>;
    try { data = endpoint(file); } catch { throw refused("Run ccc agent serve first in the same project."); }
    // Another process can have the number by now. The request below finds that out.
    if (probeDeviceRuntimeProcessLiveness(data.pid) === "exited") throw refused("Coordinator is no longer available. Start ccc agent serve again.");
    async function post(path: string, params: object, key = data.admin, stream = false) {
        const response = await askLocal(data.port, "/" + path, key, params, stream ? undefined : AbortSignal.timeout(5000)).catch((error: unknown) => {
            if ((error as {code?: string}).code === "ECONNREFUSED") throw refused("Coordinator is no longer available. Start ccc agent serve again.");
            throw refused("The coordinator did not confirm this request. It may have been carried out all the same. "
                + "Check ccc agent list before you repeat it.");
        });
        if (!response.ok) throw refused(await response.text() || "Agent request refused. Check the session, capacity and command.");
        return response;
    }
    if (action === "open" && (target === "claude" || target === "codex")) {
        // The page shows it at the folder in which it works, and not at another one of the same project.
        let checkout: string | undefined;
        try { checkout = nativeProjects().find(folder)?.checkout.id; } catch { /* Then nobody knows its place. */ }
        const {id, key, plugins} = await (await post("open", {provider: target, checkout, profile: process.env.CCC_PROFILE || "default",
            process: {pid: process.pid, started: readStableProcessStart(process.pid) ?? undefined}})).json() as {id: string; key: string; plugins?: string[]};
        console.error("CCC session " + id + " (bell signals pending inbox)");
        let news: LocalAnswer["body"] | undefined;
        let ended = false;
        const listeners: (() => void)[] = [];
        const subscribe = async () => { news = (await post("notify", {}, key, true)).body; };
        try {
            await subscribe();
            const child = start(entry, data.port, key, target, plugins);
            const closed = once(child, "close").then(([code]) => (code as number | null) ?? 1);
            // The window was closed or this process was told to end. The CLI hears it as well and gets a moment to finish.
            const signalled = new Promise<number>(done => {
                for (const [signal,code] of [["SIGHUP",129],["SIGTERM",143]] as const) {
                    const listener = () => {
                        child.kill(signal);
                        setTimeout(() => done(code),3000).unref();
                    };
                    process.on(signal,listener);
                    listeners.push(() => { process.off(signal,listener); });
                }
            });
            // Writing to a window that is gone fails. That must not keep the session from being closed.
            for (const stream of [process.stdout,process.stderr]) stream.on("error",() => {});
            const listen = async () => {
                let buffer = "";
                for await (const part of news!) {
                    buffer += String(part);
                    const frames = buffer.split("\n\n");
                    buffer = frames.pop() ?? "";
                    if (frames.includes("data: inbox")) process.stderr.write("\x07");
                }
            };
            // The server can be restarted while this terminal works. Its key stays valid.
            void (async () => {
                for (let announced = false; !ended;) {
                    await listen().catch(() => undefined);
                    if (ended) return;
                    if (!announced) console.error("Agent notifications disconnected. Reconnecting when the CCC server is back.");
                    announced = true;
                    for (;;) {
                        await pause(1000, undefined, {ref: false});
                        if (ended) return;
                        try { data = endpoint(file); await subscribe(); announced = false; break; }
                        catch { /* not back yet */ }
                    }
                }
            })();
            process.exitCode = await Promise.race([closed,signalled]);
            child.unref();
        } finally {
            ended = true;
            news?.destroy();
            try { data = endpoint(file); } catch { /* The next server notices that this process ended. */ }
            await post("close", {key}).catch(() => undefined);
            for (const remove of listeners) remove();
        }
        return;
    }
    const text = rest.join(" ");
    if (action === "graph") {
        const rows = await (await post("list", {})).json() as Array<{id:string; provider:string; phase:string; parent?:string; peers:string[]}>;
        console.log("flowchart LR");
        for (const row of rows) {
            console.log(`  s${row.id}["${row.provider} · ${row.phase} · ${row.id.slice(0,8)}"]`);
            for (const peer of row.peers) if (peer > row.id || !rows.some(other => other.id === peer)) console.log(`  s${row.id} <--> s${peer}`);
            if (row.parent) console.log(`  s${row.parent} --> s${row.id}`);
        }
        return;
    }
    const response = action === "send" ? await post("a2a", {jsonrpc: "2.0", id: randomUUID(), method: "SendMessage",
        params: {message: envelope(target, text)}})
        : action === "spawn" && isProvider(target) ? await post("spawn", {provider: target, text})
        : ["link","unlink"].includes(action) ? await post(action, {id: target, peer: rest[0]})
        : ["list","preview","result","cancel"].includes(action) ? await post(action, {id: target})
        : undefined;
    if (!response) throw refused("Usage: ccc agent serve|allow|open|spawn|list|graph|link|unlink|send|preview|result|cancel");
    console.log(JSON.stringify(await response.json(), null, 2));
}
