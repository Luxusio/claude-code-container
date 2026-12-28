import { isServer, selectHostMcpServers, forwardHostMcpServers, profileOwnServers } from "../domain/mcp-forward.js";
import type { McpServerConfig } from "../domain/mcp-forward.js";
import { renderCodexManagedMcpConfig } from "../domain/mcp-managed-toml.js";
import type { McpConfigRegenerationPorts } from "../ports/mcp-forward.js";

/** Native read and host selection retain their shared fallback. */
export function readCurrentHostMcpServers(read: (() => string) | undefined): Record<string, McpServerConfig> {
    if (read === undefined) return {};
    try { return selectHostMcpServers(JSON.parse(read())); }
    catch { return {}; }
}

/** Synchronous profile regeneration retains the existing separate publications. */
export function createMcpConfigRegenerator<ClaudeBinding, CodexBinding>(ports: McpConfigRegenerationPorts<ClaudeBinding, CodexBinding>) {
    for (const name of ["resolveClaudeProfile", "withClaudeProfile", "readClaudeProfileDocument", "readHostMcpDocument", "createManagedMcpServers", "withCodexProfileLock", "prepareCodexProfile", "publishCodexProfile", "publishClaudeProfile"] as const) {
        if (!ports || typeof ports[name] !== "function") throw new TypeError(`MCP config regeneration requires ${name}`);
    }
    function build(profile?: string, restoreAccess?: () => void): string[] {
        const claude = ports.resolveClaudeProfile(profile);
        const managed = ports.createManagedMcpServers();
        const mcpServers: Record<string, McpServerConfig> = {
            "chrome-devtools": managed.chromeDevtools,
            "device-lab": managed.deviceLab,
        };
        const hostServers = readCurrentHostMcpServers(ports.readHostMcpDocument());
        const forwarded = forwardHostMcpServers(mcpServers, hostServers, ports.ownServers, ports.skipped);
        ports.withCodexProfileLock(profile, () => {
            restoreAccess?.();
            const found = ports.prepareCodexProfile(profile);
            if (!found) return;
            const {binding, existingText} = found;
            // Codex hands its environment on only by name. Claude hands on all of it.
            const next = renderCodexManagedMcpConfig({...mcpServers,"device-lab":{...managed.deviceLab,env_vars:["CCC_DEVICE_BROKER_PORT"]}}, existingText,
                () => readCurrentHostMcpServers(ports.peekClaudeProfileDocument?.(claude)));
            if (next !== existingText) ports.publishCodexProfile(binding, next);
        });
        // Read as late as possible: Claude keeps saving its own state in this file.
        ports.withClaudeProfile(claude, () => {
            const readDocument = ports.readClaudeProfileDocument(claude);
            let config: Record<string, unknown> = {}, isNew = true;
            if (readDocument !== undefined) {
                try { config = JSON.parse(readDocument()); isNew = false; }
                catch { config = {}; }
            }
            const before = JSON.stringify(config.mcpServers);
            // Nothing else holds the servers of a profile, so one that CCC cannot read stays as well.
            config.mcpServers = {...mcpServers, ...ports.ownServers ? Object.fromEntries(Object.entries(hostServers).filter(([name, server]) => !(name in mcpServers) && !isServer(server))) : profileOwnServers(config.mcpServers, forwarded, ports.copiedServers)};
            if (isNew || JSON.stringify(config.mcpServers) !== before) ports.publishClaudeProfile(claude, JSON.stringify(config, null, 2));
        });
        return forwarded;
    }
    return {build};
}
