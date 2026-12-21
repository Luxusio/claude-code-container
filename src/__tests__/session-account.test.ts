import { expect, it } from "vitest";
import { accountEnvironment, sessionPool } from "../credentials/domain/session-account.js";

it("uses opt-in pools and preserves explicit profiles and account management", () => {
    const env = { CCC_CLAUDE_ACCOUNTS: "mac,team", CCC_CODEX_ACCOUNTS: "mac" };
    expect(sessionPool("claude", [], env)?.pool).toBe("mac,team");
    expect(sessionPool("codex", ["exec", "test"], env)?.pool).toBe("mac");
    expect(sessionPool("codex", [], { ...env, CCC_PROFILE: "default" })).toBeUndefined();
    expect(sessionPool("claude", ["auth", "logout"], env)).toBeUndefined();
    expect(sessionPool("codex", ["login"], env)).toBeUndefined();
    const agy = { CCC_AGY_ACCOUNTS: "mac" };
    expect(sessionPool("agy", ["-p", "hi"], agy)?.pool).toBe("mac");
    expect(sessionPool("agy", ["login", "--status"], agy)?.pool).toBe("mac");
    expect(sessionPool("agy", ["logout"], agy)).toBeUndefined();
    expect(sessionPool("antigravity", [], env)).toBeUndefined();
    expect(sessionPool("codex", [], {})).toBeUndefined();
});

it("drops ambient account overrides for routed CLI commands", () => {
    const keys = ["OPENAI_API_KEY", "CODEX_HOME", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_BASE_URL", "CODEX_REFRESH_TOKEN_URL_OVERRIDE", "CUBIT_MCP_TOKEN"];
    expect(accountEnvironment(keys.map(key => [key, "fixture"]))).toEqual([["CUBIT_MCP_TOKEN", "fixture"]]);
});
