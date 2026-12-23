import { isCodexValueOption } from "../../tooling/domain/index.js";

const informs = (args: readonly string[]) => args.some(arg => ["--version", "-v", "--help", "-h"].includes(arg));
/** The word that Codex takes as its command. A prompt or the value of an option can contain the same words. */
export function codexCommand(args: readonly string[]): string | undefined {
    for (let at = 0; at < args.length && args[at] !== "--"; at++) {
        if (!args[at].startsWith("-")) return args[at];
        if (isCodexValueOption(args[at])) at++;
    }
    return undefined;
}
/** These commands change the profile itself. They need its own folder, not one of a session. */
const administrative = ["auth", "login", "logout", "setup-token", "update", "mcp", "plugin", "doctor", "help"];
function administers(tool: string, args: readonly string[]) {
    if (tool === "codex") return administrative.includes(codexCommand(args) ?? "");
    // CCC does not know which options of the other CLIs take a value, so any such word counts.
    return args.some(arg => administrative.includes(arg));
}

export const codexNeedsLogin = (args: readonly string[]) => !informs(args) && !administers("codex", args);

export function sessionPool(tool: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>) {
    if (env.CCC_PROFILE || (tool !== "codex" && tool !== "agy")) return;
    const pool = tool === "agy" ? env.CCC_AGY_ACCOUNTS : env.CCC_CODEX_ACCOUNTS;
    if (!pool || informs(args)) return;
    if (tool === "agy" && args[0] === "login" && args.includes("--status")) return { tool, pool } as const;
    if (administers(tool, args)) return;
    return { tool, pool } as const;
}

/** The profile that the user named for Claude. CCC never chooses among several Claude accounts, so a list is for the user to decide.
 *  An earlier version took the login of the Mac for `mac`. */
export function claudeProfile(env: Readonly<Record<string, string | undefined>>): { profile?: string; choose?: string[]; mac: boolean } | undefined {
    if (env.CCC_PROFILE || !env.CCC_CLAUDE_ACCOUNTS) return;
    const names = [...new Set(env.CCC_CLAUDE_ACCOUNTS.split(",").map(name => name.trim()).filter(Boolean))], own = names.filter(name => name !== "mac");
    return { mac: names.includes("mac"), ...(own.length > 1 ? { choose: own } : own.length ? { profile: own[0] } : {}) };
}

export function accountEnvironment(entries: [string, string][]): [string, string][] {
    return entries.filter(([key]) => !/^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|API_|CUSTOM_HEADERS)|CLAUDE_CONFIG_DIR$|CODEX_(?:HOME|API_KEY|REFRESH_TOKEN|AUTH|ACCESS_TOKEN)|OPENAI_|CHATGPT_|GEMINI_|GOOGLE_API_KEY$|ANTIGRAVITY_|CCC_(?:CLAUDE|CODEX|AGY)_ACCOUNTS$|CCC_SESSION_ACCOUNT$)/i.test(key));
}

/** Internal hand-over from the server to the `ccc` process of one session. Carries no credential. */
export interface SessionAccount { tool: "codex" | "agy"; identity: string; sources: string[] }
export const sessionAccountVariable = "CCC_SESSION_ACCOUNT";
/** Value for a session in which the user signs in to the profile itself. No pool and no connected account applies. */
export const ownLogin = "own";
export const formatSessionAccount = ({tool,identity,sources}: SessionAccount) => [tool,identity,sources.join(",")].join(":");
export function parseSessionAccount(value: string | undefined): SessionAccount | undefined {
    if (value === undefined) return;
    const match = /^(codex|agy):([a-f0-9]{64}):([a-z0-9][a-z0-9._-]{0,63}(?:,[a-z0-9][a-z0-9._-]{0,63})*)$/.exec(value);
    // Falling back to another account would be a silent switch.
    if (!match) throw new Error("Invalid session account. Start the session again.");
    return {tool:match[1] as SessionAccount["tool"],identity:match[2],sources:match[3].split(",")};
}
