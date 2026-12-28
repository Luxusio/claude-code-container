import type { McpServerConfig } from "../domain/mcp-forward.js";

export interface McpConfigRegenerationPorts<ClaudeBinding, CodexBinding> {
    readonly resolveClaudeProfile: (profile?: string) => ClaudeBinding;
    /** Nobody else in CCC reads or writes the document meanwhile. */
    readonly withClaudeProfile: <T>(binding: ClaudeBinding, operation: () => T) => T;
    readonly readClaudeProfileDocument: (binding: ClaudeBinding) => (() => string) | undefined;
    /** The same document as it lies there, only to look something up. */
    readonly peekClaudeProfileDocument?: (binding: ClaudeBinding) => (() => string) | undefined;
    readonly readHostMcpDocument: () => (() => string) | undefined;
    /** The host document is the list of the profile itself. */
    readonly ownServers?: boolean;
    /** Names that an earlier start copied from the host. Any other server in the profile is its own. Undefined: nobody knows. */
    readonly copiedServers?: readonly string[];
    /** A server of the host that cannot run in a container. */
    readonly skipped?: (name: string, command?: string) => void;
    readonly createManagedMcpServers: () => {chromeDevtools: McpServerConfig; deviceLab: McpServerConfig};
    readonly withCodexProfileLock: <T>(profile: string | undefined, operation: () => T) => T;
    /** Undefined: its file must not be touched, and the user knows. */
    readonly prepareCodexProfile: (profile?: string) => {binding: CodexBinding; existingText: string} | undefined;
    readonly publishCodexProfile: (binding: CodexBinding, text: string) => undefined;
    readonly publishClaudeProfile: (binding: ClaudeBinding, text: string) => undefined;
}
