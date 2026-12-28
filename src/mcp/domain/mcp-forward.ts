export interface McpServerConfig {
    command?: string;
    args?: string[];
    url?: string;
    [key: string]: unknown;
}

/** Programs of earlier versions of CCC. */
export const RETIRED_MCP_SERVERS = new Set([
    "/opt/ccc/x11-mcp/server.mjs",
    "/opt/ccc/dist/x11-mcp/server.mjs",
    "/opt/ccc/lab-mcp/server.mjs",
    "/opt/ccc/dist/lab-mcp/server.mjs",
]);

/** Whether an entry has the form that the CLIs and CCC can read. Somebody may have written it by hand. */
export function isServer(value: unknown): value is McpServerConfig {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const {command, args, url} = value as Record<string, unknown>, textOrNone = (part: unknown) => part === undefined || typeof part === "string";
    return textOrNone(command) && textOrNone(url) && (args === undefined || Array.isArray(args) && args.every(arg => typeof arg === "string"));
}

function usesRetiredServer(server: McpServerConfig): boolean {
    return (typeof server.command === "string" && RETIRED_MCP_SERVERS.has(server.command))
        || (Array.isArray(server.args) && server.args.some((arg) => RETIRED_MCP_SERVERS.has(arg)));
}

/** The browser that the first versions of CCC wrote into a profile, word for word. Any other server of that name is the user's. */
const formerBrowsers = ["--vision", "--caps=vision --executable-path /usr/bin/chromium"].map(rest => `npx -y @playwright/mcp@latest --headless ${rest}`);
const isFormerBrowser = (name: string, {command, args}: McpServerConfig) =>
    name === "playwright" && Array.isArray(args) && formerBrowsers.includes([command, ...args].join(" "));

export function rewriteLocalhostUrl(url: string): string {
    return url
        .replace(/\/\/localhost([:/?)#]|$)/g, "//host.docker.internal$1")
        .replace(/\/\/127\.0\.0\.1([:/?)#]|$)/g, "//host.docker.internal$1");
}

/**
 * Process a single MCP server config for container use
 * - stdio servers: forward as-is (command + args)
 * - HTTP/SSE servers: rewrite localhost URLs
 */
export function processServerForContainer(_name: string, server: McpServerConfig): McpServerConfig {
    // SSE/HTTP server: rewrite URL
    if (server.url) {
        return { ...server, url: rewriteLocalhostUrl(server.url) };
    }
    // stdio server: forward as-is
    return { ...server };
}

const managedServers = ["chrome-devtools", "device-lab"];

/** What Linux can run instead of a command for Windows, or undefined. `cmd /c` only starts another program there. */
export function commandForLinux(server: McpServerConfig): McpServerConfig | undefined {
    if (typeof server.command !== "string") return server;
    if (/^(?:.*[\\/])?cmd(?:\.exe)?$/i.test(server.command) && Array.isArray(server.args)) {
        const at = server.args.findIndex(arg => /^\/c$/i.test(arg)), rest = server.args.slice(at + 1);
        // One text with quotes in it is read by rules of its own.
        const [command, ...args] = rest.length === 1 && !rest[0].includes('"') ? rest[0].trim().split(/\s+/) : rest;
        return at === -1 || !command ? undefined : commandForLinux({...server, command, args});
    }
    const command = server.command.replace(/\.cmd$/i, "");
    return /[\\]|^[A-Za-z]:|\.(exe|bat|ps1)$/i.test(command) ? undefined : {...server, command};
}

/** Servers of the profile that no start of CCC wrote there. */
export function profileOwnServers(existing: unknown, forwarded: readonly string[], copied: readonly string[] | undefined): Record<string, McpServerConfig> {
    const others = new Set([...managedServers, ...forwarded, ...copied ?? []]);
    return Object.fromEntries(Object.entries(selectHostMcpServers({mcpServers: existing}))
        .filter(([name, server]) => !others.has(name) && server && typeof server === "object" && !usesRetiredServer(server)
            && (copied !== undefined || !isFormerBrowser(name, server))));
}

export function selectHostMcpServers(parsed: unknown): Record<string, McpServerConfig> {
    const config = parsed as {mcpServers?: Record<string, McpServerConfig>} | null;
    if (config?.mcpServers && typeof config.mcpServers === "object") return config.mcpServers;
    return {};
}

export function forwardHostMcpServers(mcpServers: Record<string, McpServerConfig>, hostServers: Record<string, McpServerConfig>, own = false, skipped?: (name: string, command?: string) => void): string[] {
    const forwarded: string[] = [];
    for (const [name, server] of Object.entries(hostServers)) {
        if (managedServers.includes(name)) continue;
        if (!isServer(server)) {
            skipped?.(name);
            continue;
        }
        if (usesRetiredServer(server)) continue;
        // What a profile holds itself is not changed.
        const usable = own ? server : commandForLinux(server);
        if (!usable) {
            skipped?.(name, String(server.command));
            continue;
        }
        mcpServers[name] = processServerForContainer(name, usable);
        forwarded.push(name);
    }
    return forwarded;
}
