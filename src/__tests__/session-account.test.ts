import { expect, it } from "vitest";
import { accountEnvironment, isNamedTool, namedProfile } from "../credentials/domain/session-account.js";

it("takes the one profile that the user named for a tool and never chooses among several", () => {
    for (const [tool, variable] of [["claude", "CCC_CLAUDE_ACCOUNTS"], ["codex", "CCC_CODEX_ACCOUNTS"], ["agy", "CCC_AGY_ACCOUNTS"]] as const) {
        const named = (value: string) => namedProfile(tool, { [variable]: value });
        expect(named("work")).toEqual({ variable, profile: "work", mac: false });
        expect(named("mac, work,work")).toEqual({ variable, profile: "work", mac: true });
        expect(named("mac")).toEqual({ variable, mac: true });
        expect(named("work,team")).toEqual({ variable, choose: ["work", "team"], mac: false });
        expect(named("")).toBeUndefined();
        expect(namedProfile(tool, { [variable]: "work", CCC_PROFILE: "team" })).toBeUndefined();
    }
    expect(namedProfile("codex", { CCC_CLAUDE_ACCOUNTS: "work" })).toBeUndefined();
    expect(["claude", "codex", "agy", "antigravity", "toString", undefined].map(isNamedTool)).toEqual([true, true, true, false, false, false]);
});

it("drops ambient account overrides for agent commands", () => {
    const keys = ["OPENAI_API_KEY", "CODEX_HOME", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_BASE_URL", "CODEX_REFRESH_TOKEN_URL_OVERRIDE", "CUBIT_MCP_TOKEN"];
    expect(accountEnvironment(keys.map(key => [key, "fixture"]))).toEqual([["CUBIT_MCP_TOKEN", "fixture"]]);
});
