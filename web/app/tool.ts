import type { Options } from "./store";
import { toolRuntimes, type ToolProvider } from "../../src/agent/domain/runtimes.js";

/** The programs that carry out what the user asks for in words. */
export type Tool = "claude" | "codex";
/** Those with which the user can hold the main conversation of a project. */
export type MainTool = ToolProvider;
export const mainTools: readonly MainTool[] = toolRuntimes;
const tools: readonly Tool[] = ["claude","codex"];
/** The one that begins something new. The first of `wanted` that is one of `from`, by default the tool of the user, or else the one that is there. */
export function toolFor<T extends string = Tool>({defaultTool,missing}: Pick<Options,"defaultTool" | "missing">, wanted: readonly (string | undefined)[] = [], from: readonly T[] = tools as readonly string[] as readonly T[]): T {
    const chosen = [...wanted,defaultTool].find((t): t is T => (from as readonly unknown[]).includes(t)) ?? from[0];
    return missing.includes(chosen) ? from.find(t => !missing.includes(t)) ?? chosen : chosen;
}
