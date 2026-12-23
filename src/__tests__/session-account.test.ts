import { expect, it } from "vitest";
import { accountEnvironment, claudeProfile, sessionPool } from "../credentials/domain/session-account.js";

it("uses opt-in pools and preserves explicit profiles and account management", () => {
    const env = { CCC_CODEX_ACCOUNTS: "mac" };
    expect(sessionPool("codex", ["exec", "test"], env)?.pool).toBe("mac");
    expect(sessionPool("codex", [], { ...env, CCC_PROFILE: "default" })).toBeUndefined();
    expect(sessionPool("codex", ["login"], env)).toBeUndefined();
    const agy = { CCC_AGY_ACCOUNTS: "mac" };
    expect(sessionPool("agy", ["-p", "hi"], agy)?.pool).toBe("mac");
    expect(sessionPool("agy", ["login", "--status"], agy)?.pool).toBe("mac");
    expect(sessionPool("agy", ["logout"], agy)).toBeUndefined();
    expect(sessionPool("antigravity", [], env)).toBeUndefined();
    expect(sessionPool("codex", [], {})).toBeUndefined();
});

it("takes the one Claude profile that the user named and never chooses among several", () => {
    const named = (pool: string) => claudeProfile({ CCC_CLAUDE_ACCOUNTS: pool });
    expect(sessionPool("claude", [], { CCC_CLAUDE_ACCOUNTS: "work" })).toBeUndefined();
    expect(named("work")).toEqual({ profile: "work", mac: false });
    expect(named("mac, work,work")).toEqual({ profile: "work", mac: true });
    expect(named("mac")).toEqual({ mac: true });
    expect(named("work,team")).toEqual({ choose: ["work", "team"], mac: false });
    expect(named("")).toBeUndefined();
    expect(claudeProfile({ CCC_CLAUDE_ACCOUNTS: "work", CCC_PROFILE: "team" })).toBeUndefined();
});

it("drops ambient account overrides for routed CLI commands", () => {
    const keys = ["OPENAI_API_KEY", "CODEX_HOME", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_BASE_URL", "CODEX_REFRESH_TOKEN_URL_OVERRIDE", "CUBIT_MCP_TOKEN"];
    expect(accountEnvironment(keys.map(key => [key, "fixture"]))).toEqual([["CUBIT_MCP_TOKEN", "fixture"]]);
});
