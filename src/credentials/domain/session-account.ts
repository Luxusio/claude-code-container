export function sessionPool(tool: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>) {
    if (env.CCC_PROFILE || (tool !== "claude" && tool !== "codex" && tool !== "agy")) return;
    const pool = tool === "agy" ? env.CCC_AGY_ACCOUNTS : tool === "claude" ? env.CCC_CLAUDE_ACCOUNTS : env.CCC_CODEX_ACCOUNTS;
    if (!pool || args.some(arg => ["--version", "-v", "--help", "-h"].includes(arg))) return;
    if (tool === "agy" && args[0] === "login" && args.includes("--status")) return { tool, pool } as const;
    if (args.some(arg => ["auth", "login", "logout", "setup-token", "update", "mcp", "plugin", "doctor", "help"].includes(arg))) return;
    return { tool, pool } as const;
}

export function accountEnvironment(entries: [string, string][]): [string, string][] {
    return entries.filter(([key]) => !/^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|API_|CUSTOM_HEADERS)|CLAUDE_CONFIG_DIR$|CODEX_(?:HOME|API_KEY|REFRESH_TOKEN|AUTH|ACCESS_TOKEN)|OPENAI_|CHATGPT_|GEMINI_|GOOGLE_API_KEY$|ANTIGRAVITY_|CCC_(?:CLAUDE|CODEX|AGY)_ACCOUNTS$)/i.test(key));
}
