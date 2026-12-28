import { writeFileSync } from "node:fs";
import { createMcpConfigRegenerator, readCurrentHostMcpServers } from "./mcp/application/mcp-forward.js";
import { createNativeMcpConfigPorts, readHostMcpDocument } from "./mcp/adapters/mcp-forward.js";
import { copiedInto, isSeparate, rememberCopied } from "./account/adapters/profile-settings.js";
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
    /** The document with what happens to a damaged one. */
    const reading = (check: (file: string, text: string) => void) => (file: string) => {
        const read = native.readClaudeProfileDocument(file);
        if (!read) return undefined;
        const text = read();
        check(file, text);
        return () => text;
    };
    if (!isSeparate(profile)) {
        const names = createMcpConfigRegenerator({...native,copiedServers:copiedInto(profile),
            readClaudeProfileDocument:reading((file, text) => { if (text.trim()) keepUnreadable(file, text); })}).build(profile, restoreAccess);
        rememberCopied(names, profile);
        return names;
    }
    // A separate profile keeps its own servers. The user's home is not a source for it.
    const readOwn = reading((file, text) => {
        // Nothing else holds this list. Reading a damaged file as an empty one would delete it.
        let state: unknown;
        try { state = JSON.parse(text); } catch { /* Reported below. */ }
        if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error(`The settings of this profile are damaged and were left unchanged. Repair or remove ${file}, then try again.`);
    });
    const document = readOwn(native.resolveClaudeProfile(profile));
    return createMcpConfigRegenerator({...native,ownServers:true,readClaudeProfileDocument:readOwn,readHostMcpDocument:() => document}).build(profile, restoreAccess);
}
