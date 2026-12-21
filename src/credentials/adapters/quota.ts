import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { readProfileJson } from "./account-routing.js";
import { readMacSnapshot } from "./mac-login.js";
import { windowsFrom } from "./quota-response.js";
import type { Quota, Provider } from "../domain/quota.js";

async function quota(provider: Provider, profile: string): Promise<Quota> {
    const row: Quota = { provider, profile, windows: [], state: "failed" };
    try {
        let data: unknown;
        if (provider === "agy") {
            if (profile !== "mac") return { ...row, state: "unsupported" };
            const { homedir, username } = userInfo();
            const { stdout } = await promisify(execFile)(join(homedir, ".local/bin/agy"), ["--no-server","usage","--json"], {
                cwd: homedir, timeout: 18000, env: { HOME: homedir, USER: username, PATH: "/usr/bin:/bin:/opt/homebrew/bin" },
            });
            data = JSON.parse(stdout);
        } else {
            const claude = provider === "claude";
            const auth = profile === "mac" ? JSON.parse(readMacSnapshot(provider).payload)
                : readProfileJson(claude ? join(profileClaudeDir(profile), ".credentials.json") : join(profileCodexDir(profile), "auth.json"));
            const token = claude ? auth?.claudeAiOauth?.accessToken : auth?.tokens?.access_token;
            if (typeof token !== "string" || !token) return { ...row, state: "login" };
            const headers: Record<string,string> = { Authorization: "Bearer " + token, Accept: "application/json" };
            if (claude) headers["anthropic-beta"] = "oauth-2025-04-20";
            else if (auth.tokens.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
            const response = await fetch(claude ? "https://api.anthropic.com/api/oauth/usage" : "https://chatgpt.com/backend-api/wham/usage",
                { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
            if (response.status === 401) return { ...row, state: "login" };
            if (response.status === 429) return { ...row, state: "limited" };
            if (!response.ok) return row;
            data = await response.json();
        }
        row.windows = windowsFrom(provider, data);
        row.state = row.windows.length ? "ready" : "unsupported";
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") row.state = provider === "agy" ? "unsupported" : "login";
    }
    return row;
}

export async function collectQuota(providers: Provider[] = ["claude", "codex", "agy"]): Promise<Quota[]> {
    const jobs: Promise<Quota>[] = [];
    for (const provider of providers) {
        const configured = process.env.CCC_PROFILE || process.env["CCC_" + provider.toUpperCase() + "_ACCOUNTS"];
        const defaults = process.platform === "darwin" ? provider === "agy" ? "mac" : "mac,default" : "default";
        const profiles = new Set((configured || defaults).split(",").map(s => s.trim()));
        for (const profile of profiles) {
            if (!validateProfileName(profile)) throw new Error("Invalid profile in account pool");
            if (profile !== "mac" || process.platform === "darwin") jobs.push(quota(provider, profile));
        }
    }
    return Promise.all(jobs);
}
