import { join, win32 } from "node:path";
import type { Tool } from "../domain/index.js";

/** Read from the install scripts of the makers on 2026-12-28. Gemini comes with npm and is in PATH, and so does OpenCode on Windows. */
export function officialFolder(tool: Tool, home: string, env: Record<string,string | undefined>, windows: boolean): string | undefined {
    const local = windows ? env.LOCALAPPDATA : undefined, own = windows ? win32.join(home,".local","bin") : join(home,".local","bin");
    if (tool === "claude") return own;
    if (tool === "codex") return env.CODEX_INSTALL_DIR || (windows ? local && win32.join(local,"Programs","OpenAI","Codex","bin") : own);
    if (tool === "antigravity") return windows ? local && win32.join(local,"agy","bin") : own;
    if (tool === "opencode" && !windows) return join(home,".opencode","bin");
    return undefined;
}
