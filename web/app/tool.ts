import type { Options } from "./store";

/** The programs that carry out what the user asks for in words. */
export type Tool = "claude" | "codex";
const tools: readonly Tool[] = ["claude","codex"];
/** The one that begins something new. The first of `wanted` that is one of them, by default the tool of the user, or else the one that is there. */
export function toolFor({defaultTool,missing}: Pick<Options,"defaultTool" | "missing">, wanted: readonly (string | undefined)[] = []): Tool {
    const chosen = [...wanted,defaultTool].find((t): t is Tool => (tools as readonly unknown[]).includes(t)) ?? "claude";
    return missing.includes(chosen) ? tools.find(t => !missing.includes(t)) ?? chosen : chosen;
}
