import { mkdir } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { PluginError } from "../domain/index.js";
import type { PluginServer } from "../domain/index.js";
import { environment } from "./process.js";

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
    /** Before each start: checks the copy, and waits until an earlier version is gone. Two versions never write the same data. */
    prepare?(): Promise<unknown>;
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
/** One MCP server of a plugin in one space. All sessions of the space share it. It starts with the first use. */
export function pluginServer(server: PluginServer, {root,data,env:saved = {},prepare}: ServerPlace, {report,changed = () => undefined,failed = () => undefined}: ServerEvents) {
    /** Resources whose changes somebody wants to hear about. */
    const followed = new Set<string>();
    const failures: number[] = [];
    /** Why it did not start the last time, in the words of the program or the system. */
    let cause = "";
    let current: Promise<Client> | undefined, isEnded = false, open = 0, quiet: (() => void) | undefined;

    const off = () => new PluginError("plugin-stopped","플러그인이 꺼졌거나 다른 버전으로 바뀌었습니다. 다시 시도하세요.");
    const expand = (value: string) => value.replaceAll("${PLUGIN_ROOT}",() => root).replaceAll("${PLUGIN_DATA}",() => data);
    function transport() {
        if (server.type === "streamable-http") return new StreamableHTTPClientTransport(new URL(server.url),{requestInit:{headers:server.headers}});
        const command = server.command.startsWith("./") ? join(root,server.command) : server.command;
        const env = Object.fromEntries(Object.entries(server.env).map(([key,value]) => [key,expand(value)]));
        const stdio = new StdioClientTransport({command,args:server.args.map(expand),cwd:expand(server.cwd),env:{...own(),...env,...saved,PLUGIN_ROOT:root,PLUGIN_DATA:data},stderr:"pipe"});
        // Read, so that a full pipe never stops the server.
        stdio.stderr?.on("data",() => undefined);
        return stdio;
    }
    async function start(): Promise<Client> {
        const recent = failures.filter(at => Date.now() - at < within);
        if (recent.length >= attempts) throw new PluginError("crashed","플러그인 서버가 10분 동안 " + attempts + "번 시작하지 못했거나 종료되어 다시 시작하지 않습니다." + (cause ? " 마지막 원인: " + cause.replace(/[.\\s]+$/,"") + "." : "") + " 원인을 고친 뒤 설정의 플러그인에서 껐다가 켜면 바로 다시 시작합니다.");
        await prepare?.();
        if (isEnded) throw off();
        await mkdir(data,{recursive:true,mode:0o700});
        const client = new Client({name:"ccc",version:"0.1.0"});
        client.onerror = report;
        try { await client.connect(transport(),{timeout:startLimit}); }
        catch (error) {
            failures.push(Date.now());
            await client.close().catch(report);
            cause = error instanceof Error ? error.message : String(error);
            const failure = new PluginError("activation-failed","플러그인 서버를 시작하지 못했습니다: " + cause);
            failed(failure);
            throw failure;
        }
        client.setNotificationHandler(ResourceUpdatedNotificationSchema,({params}) => { if (followed.has(params.uri)) changed(params.uri); });
        // It may have changed while no server ran.
        for (const uri of followed) {
            await subscribe(client,uri);
            changed(uri);
        }
        return client;
    }
    async function subscribe(client: Client, uri: string) {
        if (client.getServerCapabilities()?.resources?.subscribe) await client.subscribeResource({uri}).catch(report);
    }
    return {
        async follow(uri: string) {
            if (followed.has(uri)) return;
            const client = await this.connect();
            followed.add(uri);
            await subscribe(client,uri);
        },
        /** The same connection for everybody. A server that ended starts again with the next use. */
        async connect(): Promise<Client> {
            if (isEnded) throw off();
            if (current) return current;
            const starting = start();
            current = starting;
            const forget = () => { if (current === starting) current = undefined; };
            try {
                const client = await starting;
                client.onclose = () => {
                    if (!isEnded) {
                        failures.push(Date.now());
                        cause = "";
                        failed(new PluginError("crashed","플러그인 서버가 종료되었습니다. 다음에 쓸 때 다시 시작합니다."));
                    }
                    forget();
                };
                return client;
            } catch (error) { forget(); throw error; }
        },
        /** A call that is open when the server is replaced gets a moment to end. */
        async use<T>(work: (client: Client) => Promise<T>): Promise<T> {
            const client = await this.connect();
            open++;
            try { return await work(client); }
            finally { if (--open === 0) quiet?.(); }
        },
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
