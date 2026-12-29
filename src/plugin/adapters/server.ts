import { mkdir } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError, ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { PluginError } from "../domain/index.js";
import type { PluginServer } from "../domain/index.js";
import { printed } from "./printed.js";
import { environment } from "./process.js";
import { serverProcess } from "./server-process.js";

function own() {
    const kept = environment();
    // CCC started at login has a short PATH. The Node.js that runs CCC exists in any case, after everything the user chose.
    return {...kept,PATH:[kept.PATH,dirname(process.execPath)].filter(Boolean).join(delimiter)};
}

const attempts = 3, within = 600000, startLimit = 20000;

export interface ServerPlace {
    /** The copy of the plugin. */
    root: string;
    /** The data of one space. */
    data: string;
    /** Values that the user saved, under the names that the plugin declared. */
    env?: Readonly<Record<string,string>>;
    /** Those of them that must not appear in messages. */
    secrets?(): readonly string[];
    /** Before each start: checks the copy, and waits until an earlier version is gone. Two versions never write the same data. */
    prepare?(): Promise<unknown>;
    /** Its process runs with this number. The answer is called once it is gone. */
    started?(pid: number): () => void;
}
export interface ServerEvents {
    report(error: unknown): void;
    /** A followed resource. */
    changed?(uri: string): void;
    /** It did not start, or ended by itself. */
    failed?(error: unknown): void;
}
/** Time for open calls when the server ends. */
const grace = 3000;
/** A server on another computer no longer knows the connection, for example after a restart. It did not carry the request out.
 *  Many servers say 400 instead of 404 for it, the examples of the SDK too. A request that is wrong itself fails again on the new connection. */
const isForgotten = (error: unknown) => error instanceof StreamableHTTPError && (error.code === 404 || error.code === 400);
/** Why a server did not start, for the user. Anything else is said in the words of the program or the system. */
function reasonOf(error: unknown, server: PluginServer): string {
    const {code,syscall,cause} = error as NodeJS.ErrnoException & {cause?: {code?: unknown; message?: unknown}};
    if (error instanceof McpError && error.code === (ErrorCode.ConnectionClosed as number)) return "프로그램이 연결되기 전에 끝났습니다.";
    if (error instanceof McpError && error.code === (ErrorCode.RequestTimeout as number)) return startLimit / 1000 + "초 안에 응답하지 않았습니다.";
    if (server.type === "stdio") return code === "ENOENT" && syscall?.startsWith("spawn") ? "이 컴퓨터에 없는 프로그램입니다: " + server.command : error instanceof Error ? error.message : String(error);
    // `fetch` tells the reason only below.
    return cause ? "서버에 연결하지 못했습니다: " + new URL(server.url).host + " (" + String(cause.code ?? cause.message) + ")" : error instanceof Error ? error.message : String(error);
}
/** One MCP server of a plugin in one space. All sessions of the space share it. It starts with the first use. */
export function pluginServer(server: PluginServer, {root,data,env:saved = {},secrets = () => [],prepare,started}: ServerPlace, {report,changed = () => undefined,failed = () => undefined}: ServerEvents) {
    /** Resources whose changes somebody wants to hear about. */
    const followed = new Set<string>();
    const failures: number[] = [], output = printed(secrets);
    /** Why it did not start the last time, in the words of the program or the system. */
    let cause = "";
    /** `live`: the client of `current` once its start succeeded. */
    /** How many calls each client carries. */
    const busy = new Map<Client,number>();
    let current: Promise<Client> | undefined, live: Client | undefined, isEnded = false, open = 0, quiet: (() => void) | undefined;

    const off = () => new PluginError("plugin-stopped","플러그인이 꺼졌거나 다른 버전으로 바뀌었습니다. 다시 시도하세요.");
    const expand = (value: string) => value.replaceAll("${PLUGIN_ROOT}",() => root).replaceAll("${PLUGIN_DATA}",() => data);
    async function transport(heard: (text: string) => void) {
        await mkdir(data,{recursive:true,mode:0o700});
        if (server.type === "streamable-http") return new StreamableHTTPClientTransport(new URL(server.url),{requestInit:{headers:server.headers}});
        const command = server.command.startsWith("./") ? join(root,server.command) : server.command, cwd = expand(server.cwd);
        const env = Object.fromEntries(Object.entries(server.env).map(([key,value]) => [key,expand(value)]));
        // A folder in the copy exists since the installation. One in the data is the server's own, and it cannot make it before it starts.
        if (cwd.startsWith(data)) await mkdir(cwd,{recursive:true,mode:0o700});
        return serverProcess({command,args:server.args.map(expand),cwd,env:{...own(),...env,...saved,PLUGIN_ROOT:root,PLUGIN_DATA:data},printed:heard,started});
    }
    /** Nobody gets this client any more. */
    function forget(client: Client) {
        if (live !== client) return false;
        live = current = undefined;
        return true;
    }
    async function start(): Promise<Client> {
        const recent = failures.filter(at => Date.now() - at < within);
        if (recent.length >= attempts) throw new PluginError("crashed","플러그인 서버가 10분 동안 " + attempts + "번 시작하지 못했거나 종료되어 다시 시작하지 않습니다." + (cause ? " 마지막 원인: " + cause.replace(/[.\s]+$/,"") + "." : "") + " 원인을 고친 뒤 설정의 플러그인에서 껐다가 켜세요.");
        await prepare?.();
        if (isEnded) throw off();
        const client = new Client({name:"ccc",version:"0.1.0"}), latest = printed(secrets), way = await transport(text => { output.add(text); latest.add(text); });
        let isGone = false, told: Error | undefined;
        client.onerror = error => {
            // It only tells that nobody reads any more.
            if ((error as NodeJS.ErrnoException).code !== "EPIPE") told = error;
            report(error);
        };
        client.onclose = () => {
            isGone = true;
            if (!forget(client) || isEnded) return;
            failures.push(Date.now());
            cause = "";
            failed(new PluginError("crashed","플러그인 서버가 종료되었습니다. 다음에 쓸 때 다시 시작합니다."));
        };
        try {
            await client.connect(way,{timeout:startLimit});
            client.setNotificationHandler(ResourceUpdatedNotificationSchema,({params}) => { if (followed.has(params.uri)) changed(params.uri); });
            for (const uri of followed) await subscribe(client,uri).catch(report);
            if (isGone) throw new Error("시작한 직후 종료되었습니다.");
        } catch (error) {
            failures.push(Date.now());
            await client.close().catch(report);
            // Windows starts a program that it does not have all the same, and says only then that there is none.
            const real = told && error instanceof McpError && error.code === (ErrorCode.ConnectionClosed as number) ? told : error;
            cause = output.mask(reasonOf(real,server));
            const last = latest.text().trim().slice(-600);
            const failure = new PluginError("activation-failed","플러그인 서버를 시작하지 못했습니다: " + cause + (last ? "\n마지막 출력: " + last : ""));
            failed(failure);
            throw failure;
        }
        live = client;
        // It may have changed while no server ran.
        for (const uri of followed) changed(uri);
        return client;
    }
    async function subscribe(client: Client, uri: string) {
        if (client.getServerCapabilities()?.resources?.subscribe) await client.subscribeResource({uri});
    }
    /** The same connection for everybody. A server that ended starts again with the next use. */
    function connect(): Promise<Client> {
        if (isEnded) return Promise.reject(off());
        if (current) return current;
        const starting = current = start();
        starting.catch(() => { if (current === starting) current = undefined; });
        return starting;
    }
    async function carry<T>(client: Client, work: (client: Client) => Promise<T>): Promise<T> {
        busy.set(client,(busy.get(client) ?? 0) + 1);
        try { return await work(client); }
        finally {
            const left = busy.get(client)! - 1;
            if (left) busy.set(client,left);
            else {
                busy.delete(client);
                // It was replaced meanwhile. Closing it earlier would have ended the calls of others.
                if (live !== client) void client.close().catch(report);
            }
        }
    }
    /** A call that is open when the server is replaced gets a moment to end. */
    async function use<T>(work: (client: Client) => Promise<T>): Promise<T> {
        const client = await connect(), hasSession = client.transport?.sessionId !== undefined;
        open++;
        try {
            return await carry(client,work).catch(async (error: unknown) => {
                if (!hasSession || !isForgotten(error)) throw error;
                if (forget(client) && !busy.has(client)) void client.close().catch(report);
                return carry(await connect(),work);
            });
        } finally { if (--open === 0) quiet?.(); }
    }
    return {
        connect,use,
        async follow(uri: string) {
            if (followed.has(uri)) return;
            await connect();
            followed.add(uri);
            await use(client => subscribe(client,uri)).catch(report);
        },
        /** Last lines that it printed as errors. */
        output:output.text,
        async stop() {
            isEnded = true;
            if (open) await new Promise<void>(done => {
                const timer = setTimeout(done,grace);
                quiet = () => { clearTimeout(timer); done(); };
            });
            const client = await current?.catch(() => undefined);
            await client?.close();
        },
    };
}
export type RunningServer = ReturnType<typeof pluginServer>;
