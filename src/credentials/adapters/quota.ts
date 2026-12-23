import { lstatSync } from "node:fs";
import { join } from "node:path";
import { profileCodexDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import type { AskedProvider, Quota, Provider } from "../domain/quota.js";
import { profileLogin } from "./account-routing.js";
import { keptLogin, mountedCodexFile, mountedLogin } from "./kept-login.js";
import { nativeLoginHost, readAntigravityUsage, readLogin, type LoginHost } from "./login.js";
import { windowsFrom } from "./quota-response.js";

const services = {codex:"https://chatgpt.com/backend-api/wham/usage"};

/** Asks the provider for the remaining quota of one login. Never starts a model. `sources`: every place that may hold the login `expected`. */
export async function quota(provider: AskedProvider, profile: string, host: LoginHost = nativeLoginHost(), urls = services, expected?: string, sources: readonly string[] = [profile]): Promise<Quota> {
    const row: Quota = { provider, profile, windows: [], state: "failed" };
    try {
        let data: unknown;
        if (provider === "agy" && profile !== "mac") return { ...row, state: "unsupported" };
        let payload;
        const held = sources.filter(source => {
            const kept = provider === "codex" && source !== "mac" ? keptLogin(source) : undefined;
            return source === "mac" || (kept && (expected === undefined ? !mountedLogin(source) : kept.identity === expected));
        });
        const others = sources.filter(source => !held.includes(source));
        if (held.length) {
            // An expired token is not a missing login. Renew it like a session would.
            const found = await readLogin(provider, expected, held, host);
            if (found.state === "ready") payload = JSON.parse(found.login.payload);
            else if (!others.length) return { ...row, state: found.state === "expired" || found.state === "unreadable" ? "failed" : "login" };
        }
        if (!payload) {
            // The CLI in the container renews such a login when it is used next. Until then its usage is unknown.
            const logins = others.map(source => ({ source, login: profileLogin(provider, source) }));
            const working = logins.find(({ login }) => login?.expiresAt !== undefined && login.expiresAt > Date.now() && (expected === undefined || login.identity === expected));
            if (!working && logins.some(({ login }) => login)) return row;
            profile = working?.source ?? others[0];
        }
        if (provider === "agy") {
            data = await readAntigravityUsage(host);
            if (data === undefined) return { ...row, state: "unsupported" };
        } else {
            // Fails if the system does not say whether there is a login.
            if (!payload) lstatSync(join(profileCodexDir(profile),"auth.json"),{throwIfNoEntry:false});
            const auth = payload ?? mountedCodexFile(profile);
            const token = auth?.tokens?.access_token;
            if (typeof token !== "string" || !token) return { ...row, state: "login" };
            const headers: Record<string,string> = { Authorization: "Bearer " + token, Accept: "application/json" };
            if (auth.tokens.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
            const response = await fetch(urls[provider], { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
            if (response.status === 401) return { ...row, state: "login" };
            if (response.status === 429) return { ...row, state: "limited" };
            if (!response.ok) return row;
            data = await response.json();
        }
        row.windows = windowsFrom(provider, data);
        row.state = row.windows.length ? "ready" : "unsupported";
    } catch { /* It stays "failed". */ }
    return row;
}

export async function collectQuota(providers: Provider[] = ["claude", "codex", "agy"]): Promise<Quota[]> {
    const jobs: Promise<Quota>[] = [];
    for (const provider of providers) {
        // Only Claude itself says what is left. See `reportedWindows`.
        if (provider === "claude") continue;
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
