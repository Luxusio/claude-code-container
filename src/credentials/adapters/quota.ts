import { join } from "node:path";
import { profileClaudeDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import type { Quota, Provider } from "../domain/quota.js";
import { profileLogin } from "./account-routing.js";
import { keptLogin, mountedCodexFile, mountedLogin } from "./kept-login.js";
import { nativeLoginHost, readAntigravityUsage, readLogin, type LoginHost } from "./login.js";
import { readProfileJson } from "./private-file.js";
import { windowsFrom } from "./quota-response.js";

const services = {claude:"https://api.anthropic.com/api/oauth/usage",codex:"https://chatgpt.com/backend-api/wham/usage"};

/** Asks the provider for the remaining quota of one login. Never starts a model. */
export async function quota(provider: Provider, profile: string, host: LoginHost = nativeLoginHost(), urls = services, expected?: string): Promise<Quota> {
    const row: Quota = { provider, profile, windows: [], state: "failed" };
    try {
        let data: unknown;
        if (provider === "agy" && profile !== "mac") return { ...row, state: "unsupported" };
        let payload;
        const kept = provider === "codex" && profile !== "mac" ? keptLogin(profile) : undefined;
        if (profile === "mac" || (kept && (expected === undefined ? !mountedLogin(profile) : kept.identity === expected))) {
            // An expired token is not a missing login. Renew it like a session would.
            const held = await readLogin(provider, expected, [profile], host);
            if (held.state !== "ready") return { ...row, state: held.state === "expired" ? "failed" : "login" };
            payload = JSON.parse(held.login.payload);
        }
        // The CLI in the container renews this login when it is used next. Until then its usage is unknown.
        else if ((profileLogin(provider, profile)?.expiresAt ?? Infinity) <= Date.now()) return row;
        if (provider === "agy") data = await readAntigravityUsage(host);
        else {
            const claude = provider === "claude";
            const auth = payload ?? (claude ? readProfileJson(join(profileClaudeDir(profile), ".credentials.json")) : mountedCodexFile(profile));
            const token = claude ? auth?.claudeAiOauth?.accessToken : auth?.tokens?.access_token;
            if (typeof token !== "string" || !token) return { ...row, state: "login" };
            const headers: Record<string,string> = { Authorization: "Bearer " + token, Accept: "application/json" };
            if (claude) headers["anthropic-beta"] = "oauth-2025-04-20";
            else if (auth.tokens.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
            const response = await fetch(urls[provider], { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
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
