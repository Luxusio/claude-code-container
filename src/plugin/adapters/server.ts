import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ExtensionError } from "../../extension/domain/index.js";
import type { PluginServer } from "../domain/index.js";

/** The user's keys and CCC's own variables stay out. Network settings are needed to reach company services. */
const passed = /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|SystemRoot|ComSpec|PATHEXT|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|https?_proxy|no_proxy|all_proxy)$/i;
const own = () => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string,string] => passed.test(entry[0]) && entry[1] !== undefined));

const attempts = 3, within = 600000, startLimit = 20000;

export interface ServerPlace { /** The verified copy. */ root: string; /** The data of one space. */ data: string }
/** One MCP server of a plugin in one space. All sessions of the space share it. It starts with the first use. */
export function pluginServer(server: PluginServer, {root,data}: ServerPlace, report: (error: unknown) => void) {
    const failures: number[] = [];
    let current: Promise<Client> | undefined, isEnded = false;

    const expand = (value: string) => value.replaceAll("${PLUGIN_ROOT}",() => root).replaceAll("${PLUGIN_DATA}",() => data);
    function transport() {
        if (server.type === "streamable-http") return new StreamableHTTPClientTransport(new URL(server.url),{requestInit:{headers:server.headers}});
        const command = server.command.startsWith("./") ? join(root,server.command) : server.command;
        const env = Object.fromEntries(Object.entries(server.env).map(([key,value]) => [key,expand(value)]));
        const stdio = new StdioClientTransport({command,args:server.args.map(expand),cwd:expand(server.cwd),env:{...own(),...env,PLUGIN_ROOT:root,PLUGIN_DATA:data},stderr:"pipe"});
        // Read, so that a full pipe never stops the server.
        stdio.stderr?.on("data",() => undefined);
        return stdio;
    }
    async function start(): Promise<Client> {
        const recent = failures.filter(at => Date.now() - at < within);
        if (recent.length >= attempts) throw new ExtensionError("gave-up","플러그인 서버가 10분 동안 " + attempts + "번 종료되어 다시 시작하지 않습니다.");
        await mkdir(data,{recursive:true,mode:0o700});
        const client = new Client({name:"ccc",version:"0.1.0"});
        client.onerror = report;
        try { await client.connect(transport(),{timeout:startLimit}); }
        catch (error) {
            failures.push(Date.now());
            await client.close().catch(report);
            throw new ExtensionError("activation-failed","플러그인 서버를 시작하지 못했습니다: " + (error instanceof Error ? error.message : String(error)));
        }
        return client;
    }
    return {
        /** The same connection for everybody. A server that ended starts again with the next use. */
        async connect(): Promise<Client> {
            if (isEnded) throw new ExtensionError("stopped","플러그인이 꺼져 있습니다.");
            if (current) return current;
            const starting = start();
            current = starting;
            const forget = () => { if (current === starting) current = undefined; };
            try {
                const client = await starting;
                client.onclose = () => {
                    if (!isEnded) failures.push(Date.now());
                    forget();
                };
                return client;
            } catch (error) { forget(); throw error; }
        },
        async stop() {
            isEnded = true;
            const client = await current?.catch(() => undefined);
            await client?.close();
        },
    };
}
export type RunningServer = ReturnType<typeof pluginServer>;
