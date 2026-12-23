/** Names a profile for one CLI in a terminal. */
const variables = {claude:"CCC_CLAUDE_ACCOUNTS",codex:"CCC_CODEX_ACCOUNTS",agy:"CCC_AGY_ACCOUNTS"} as const;
export type NamedTool = keyof typeof variables;
export const isNamedTool = (tool: string | undefined): tool is NamedTool => tool !== undefined && Object.hasOwn(variables,tool);
/** The profile that the user named for this CLI. CCC never chooses among several accounts, so a list is for the user to decide.
 *  An earlier version took the login of the Mac for `mac`. */
export function namedProfile(tool: NamedTool, env: Readonly<Record<string, string | undefined>>): { variable: string; profile?: string; choose?: string[]; mac: boolean } | undefined {
    const variable = variables[tool], value = env[variable];
    if (env.CCC_PROFILE || !value) return;
    const names = [...new Set(value.split(",").map(name => name.trim()).filter(Boolean))], own = names.filter(name => name !== "mac");
    return { variable, mac: names.includes("mac"), ...(own.length > 1 ? { choose: own } : own.length ? { profile: own[0] } : {}) };
}

/** Without what would replace the login of the profile. */
export function accountEnvironment(entries: [string, string][]): [string, string][] {
    return entries.filter(([key]) => !/^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|API_|CUSTOM_HEADERS)|CLAUDE_CONFIG_DIR$|CODEX_(?:HOME|API_KEY|REFRESH_TOKEN|AUTH|ACCESS_TOKEN)|OPENAI_|CHATGPT_|GEMINI_|GOOGLE_API_KEY$|ANTIGRAVITY_|CCC_(?:CLAUDE|CODEX|AGY)_ACCOUNTS$)/i.test(key));
}
