import { createMcpConfigRegenerator, readCurrentHostMcpServers } from "./mcp/application/mcp-forward.js";
import { createNativeMcpConfigPorts, readHostMcpDocument } from "./mcp/adapters/mcp-forward.js";
import { isSeparate } from "./account/adapters/profile-settings.js";
import type { McpServerConfig } from "./mcp/domain/mcp-forward.js";

export { rewriteLocalhostUrl, processServerForContainer } from "./mcp/domain/mcp-forward.js";

/** Read current host MCP definitions with the original permissive fallback. */
export function readHostMcpServers(): Record<string, McpServerConfig> {
    return readCurrentHostMcpServers(readHostMcpDocument());
}

/** Regenerate both profile configs synchronously on each fresh/reused exec. */
export function buildMcpConfig(profile?: string, restoreAccess?: () => void): string[] {
    const native = createNativeMcpConfigPorts();
    // A separate profile keeps its own servers. The user's home is not a source for it.
    const ports = isSeparate(profile) ? {...native,readHostMcpDocument:() => native.readClaudeProfileDocument(native.resolveClaudeProfile(profile))} : native;
    return createMcpConfigRegenerator(ports).build(profile, restoreAccess);
}
