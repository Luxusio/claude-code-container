export interface McpServerConfig {
    command?: string;
    args?: string[];
    url?: string;
    [key: string]: unknown;
}

export const RETIRED_X11_MCP_SERVERS = new Set([
    "/opt/ccc/x11-mcp/server.mjs",
    "/opt/ccc/dist/x11-mcp/server.mjs",
]);

function usesRetiredX11Server(server: McpServerConfig): boolean {
    return (typeof server.command === "string" && RETIRED_X11_MCP_SERVERS.has(server.command))
        || (Array.isArray(server.args) && server.args.some((arg) => RETIRED_X11_MCP_SERVERS.has(arg)));
}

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

/** The names of a home folder that belong to the host or to earlier versions of CCC. */
const formerServers = ["x11-display", "lab", "playwright"];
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
export function profileOwnServers(existing: unknown, hostServers: Record<string, McpServerConfig>, copied: readonly string[] | undefined): Record<string, McpServerConfig> {
    const others = new Set([...managedServers, ...Object.keys(hostServers), ...copied ?? formerServers]);
    return Object.fromEntries(Object.entries(selectHostMcpServers({mcpServers: existing}))
        .filter(([name, server]) => !others.has(name) && server && typeof server === "object" && !usesRetiredX11Server(server)));
}

export function selectHostMcpServers(parsed: unknown): Record<string, McpServerConfig> {
    const config = parsed as {mcpServers?: Record<string, McpServerConfig>} | null;
    if (config?.mcpServers && typeof config.mcpServers === "object") return config.mcpServers;
    return {};
}

export function forwardHostMcpServers(mcpServers: Record<string, McpServerConfig>, hostServers: Record<string, McpServerConfig>, own = false, skipped?: (name: string, command: string) => void): string[] {
    const forwarded: string[] = [];
    for (const [name, server] of Object.entries(hostServers)) {
        if (managedServers.includes(name)) continue;
        if (usesRetiredX11Server(server)) continue;
        // The user of a profile may choose these names freely.
        if (!own && formerServers.includes(name)) continue;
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
