import { writeFileSync } from "node:fs";
import { createMcpConfigRegenerator, readCurrentHostMcpServers } from "./mcp/application/mcp-forward.js";
import { createNativeMcpConfigPorts, readHostMcpDocument } from "./mcp/adapters/mcp-forward.js";
import { isSeparate, rememberCopied } from "./account/adapters/profile-settings.js";
import type { McpServerConfig } from "./mcp/domain/mcp-forward.js";

export { rewriteLocalhostUrl, processServerForContainer } from "./mcp/domain/mcp-forward.js";

/** Read current host MCP definitions with the original permissive fallback. */
export function readHostMcpServers(): Record<string, McpServerConfig> {
    return readCurrentHostMcpServers(readHostMcpDocument());
}

/** A profile starts with fresh settings if its own cannot be read. They stay next to them, because nothing else holds them. */
function keepUnreadable(file: string, text: string) {
    try { JSON.parse(text); }
    catch { writeFileSync(`${file}.unreadable-${Date.now()}`,text,{mode:0o600,flag:"wx"}); }
}

/** Regenerate both profile configs synchronously on each fresh/reused exec. */
export function buildMcpConfig(profile?: string, restoreAccess?: () => void): string[] {
    const native = createNativeMcpConfigPorts();
    if (!isSeparate(profile)) {
        const own = native.resolveClaudeProfile(profile), text = native.readClaudeProfileDocument(own)?.();
        if (text?.trim()) keepUnreadable(own, text);
        const names = createMcpConfigRegenerator(native).build(profile, restoreAccess);
        rememberCopied(names, profile);
        return names;
    }
    // A separate profile keeps its own servers. The user's home is not a source for it.
    const file = native.resolveClaudeProfile(profile), document = native.readClaudeProfileDocument(file);
    if (document) {
        // Nothing else holds this list. Reading a damaged file as an empty one would delete it.
        let state: unknown;
        try { state = JSON.parse(document()); } catch { /* Reported below. */ }
        if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error(`The settings of this profile are damaged and were left unchanged. Repair or remove ${file}, then try again.`);
    }
    return createMcpConfigRegenerator({...native,ownServers:true,readHostMcpDocument:() => document}).build(profile, restoreAccess);
}
