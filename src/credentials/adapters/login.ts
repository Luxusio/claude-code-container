import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { withSharedMutationLockAsync, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { profileCodexDir, runDir } from "../../home-layout.js";
import { readProfileJson } from "./private-file.js";

export type Tool = "claude" | "codex" | "agy";
export interface Login {
    /** Hash of the provider's account and tenant. The same login has the same value on every source. */
    identity: string;
    expiresAt: number;
    /** Credential file for one session. Never contains a refresh token. */
    payload: string;
}
export type LoginResult = {state: "ready"; login: Login} | {state: "changed" | "expired" | "unavailable"};
/** The official programs of this computer. Tests replace it with stand-ins. */
export interface LoginHost { platform: string; home: string; username: string; security: string; binaries: string[] }

export function nativeLoginHost(): LoginHost {
    const { homedir: account, username } = userInfo(), home = homedir();
    // The Keychain belongs to the OS account. With another HOME it would mix two sets of logins.
    const own = resolve(home) === resolve(account);
    return {platform:own ? process.platform : "redirected-home",home,username,security:"/usr/bin/security",
        binaries:[join(home, ".local/bin"), ...(own ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] : [])]};
}

function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) throw new Error("Incomplete login");
    return value;
}
export function loginIdentity(account: unknown, tenant: unknown): string {
    return createHash("sha256").update(required(account) + ":" + required(tenant)).digest("hex");
}
function claims(token: unknown) {
    return JSON.parse(Buffer.from(required(token).split(".")[1], "base64url").toString());
}

/** Runs one official program without the project's environment, which could redirect the login. */
function run(host: LoginHost, file: string, args: string[], input?: string, env: Record<string, string> = {}): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = execFile(file, args, {
            cwd: host.home, timeout: 15000, encoding: "utf8",
            env: { HOME: host.home, USER: host.username, LOGNAME: host.username, PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ...env },
        // The native error object includes the output, which can be a credential.
        }, (error, stdout) => error ? reject(new Error("Login program failed")) : resolve(stdout));
        child.stdin?.on("error", () => { /* The program ended first. Its exit is reported above. */ });
        child.stdin?.end(input ?? "");
    });
}
const program = (host: LoginHost, tool: Tool) => host.binaries.map(dir => join(dir, tool)).find(file => existsSync(file));

/** CCC can renew this login on the host. Otherwise only the CLI inside the profile's container does. */
export function renewsOnHost(tool: Tool, source: string, host = nativeLoginHost()): boolean {
    // Claude moves a file login into the Keychain on macOS, so a container profile would lose it.
    return (source === "mac" ? host.platform === "darwin" : tool === "codex") && program(host, tool) !== undefined;
}

// Only the installed CLI renews credentials. Never parse a refresh response or
// write to Keychain/auth.json ourselves.
async function renew(host: LoginHost, tool: Tool, source: string): Promise<void> {
    const binary = program(host, tool);
    if (!binary) return;
    if (tool === "agy") { await run(host, binary, ["--no-server", "usage", "--json"]); return; }
    if (tool === "claude") { await run(host, binary, ["auth", "status"]); return; }
    const input = [
        { method: "initialize", id: 1, params: { clientInfo: { name: "ccc", title: "CCC", version: "1.0.0" } } },
        { method: "initialized", params: {} },
        { method: "account/read", id: 2, params: { refreshToken: false } },
    ].map(request => JSON.stringify(request) + "\n").join("");
    await run(host, binary, ["app-server", "--listen", "stdio://"], input, source === "mac" ? {} : { CODEX_HOME: profileCodexDir(source) });
}

/** Fails with ENOENT if the Antigravity CLI is not installed. */
export async function readAntigravityUsage(host = nativeLoginHost()): Promise<unknown> {
    const binary = program(host, "agy");
    if (!binary) throw Object.assign(new Error("Antigravity CLI not installed"), { code: "ENOENT" });
    return JSON.parse(await run(host, binary, ["--no-server", "usage", "--json"]));
}

export async function readLoginSnapshot(tool: Tool, source: string, host = nativeLoginHost()): Promise<Login> {
    if (source === "mac" && host.platform !== "darwin") throw new Error("No macOS login here");
    if (tool === "agy") {
        if (source !== "mac") throw new Error("Unsupported login");
        const raw = required(await run(host, host.security, ["find-generic-password", "-s", "gemini", "-a", "antigravity-unified", "-w"])).trim();
        const prefix = "go-keyring-base64:";
        const { token, auth_method, unified, id_token_email } = JSON.parse(raw.startsWith(prefix)
            ? Buffer.from(raw.slice(prefix.length), "base64").toString("utf8") : raw);
        const { access_token, token_type, expiry } = token;
        required(access_token);
        return { identity: loginIdentity(id_token_email, "agy"), expiresAt: Date.parse(required(expiry)),
            payload: JSON.stringify({ token: { access_token, token_type, expiry }, auth_method, unified, id_token_email }) };
    }
    if (tool === "claude") {
        if (source !== "mac") throw new Error("Unsupported login");
        const account = () => {
            const data = JSON.parse(readFileSync(join(host.home, ".claude.json"), "utf8")).oauthAccount;
            return loginIdentity(data.accountUuid, data.organizationUuid);
        };
        const identity = account();
        const stored = await run(host, host.security, ["find-generic-password", "-s", "Claude Code-credentials", "-a", host.username, "-w"]);
        // The token and the account name live in two places. Refuse a pair read across a login change.
        if (identity !== account()) throw new Error("Login changed while reading");
        const { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } = JSON.parse(stored).claudeAiOauth;
        required(accessToken);
        if (!Number.isSafeInteger(expiresAt)) throw new Error("Claude expiration missing");
        return { identity, expiresAt, payload: JSON.stringify({ claudeAiOauth: { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } }) };
    }
    const { tokens } = source === "mac" ? JSON.parse(readFileSync(join(host.home, ".codex/auth.json"), "utf8"))
        : readProfileJson(join(profileCodexDir(source), "auth.json"));
    const { account_id, id_token, access_token } = tokens;
    const access = claims(access_token);
    const auth = access["https://api.openai.com/auth"];
    const id = claims(id_token)["https://api.openai.com/auth"];
    if (auth.chatgpt_account_id !== account_id || id.chatgpt_account_id !== account_id
        || auth.chatgpt_user_id !== id.chatgpt_user_id || !Number.isSafeInteger(access.exp)) throw new Error("Inconsistent Codex login");
    return {
        identity: loginIdentity(account_id, auth.chatgpt_user_id), expiresAt: access.exp * 1000,
        payload: JSON.stringify({
            auth_mode: "chatgpt", tokens: { account_id, id_token, access_token, refresh_token: "" },
            last_refresh: new Date(access.iat * 1000).toISOString(),
        }),
    };
}

// AGY refuses an access-only token during its final five minutes.
// Leave room for one polling interval and the host CLI's renewal.
const agyExpiryMargin = 5 * 60_000;
/** One failed renewal answers for everyone who waited for it. */
const retryAfter = 30_000;

/**
 * Current access of one real login, renewed at most once for all processes of this user.
 * `sources` are places that may hold the same login: "mac" or a profile name.
 */
export async function readLogin(tool: Tool, expected?: string, sources: readonly string[] = ["mac"], host = nativeLoginHost()): Promise<LoginResult> {
    const margin = tool === "agy" ? agyExpiryMargin : 0;
    const renewalWindow = tool === "agy" ? margin + 90_000 : 4 * 60_000;
    let pinned = expected;
    async function newest(): Promise<{login: Login; source: string} | "changed" | "unavailable"> {
        let best: {login: Login; source: string} | undefined, other = false;
        for (const source of sources) {
            let login: Login;
            try { login = await readLoginSnapshot(tool, source, host); }
            catch { continue; }
            pinned ??= login.identity;
            if (login.identity !== pinned) { other = true; continue; }
            if (!best || login.expiresAt > best.login.expiresAt) best = {login,source};
        }
        return best ?? (other ? "changed" : "unavailable");
    }
    const due = (login: Login) => login.expiresAt <= Date.now() + renewalWindow;
    let current = await newest();
    if (typeof current !== "string" && due(current.login)) {
        const directory = join(runDir(), "logins"), file = join(directory, tool + "-" + pinned);
        try {
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            current = await withSharedMutationLockAsync(file + ".lock", async () => {
                // Whoever held the lock before may have renewed it, or the user signed in to another account.
                const latest = await newest();
                if (typeof latest === "string" || !due(latest.login)) return latest;
                const {expiresAt} = latest.login;
                const tried = lastFailure(file + ".json");
                if (tried?.expiresAt === expiresAt && Math.abs(Date.now() - tried.at) < retryAfter) return latest;
                const source = [latest.source, ...sources].find(s => renewsOnHost(tool, s, host));
                if (!source) return latest;
                await renew(host, tool, source).catch(() => undefined);
                const after = await newest();
                if (typeof after !== "string" && after.login.expiresAt === expiresAt) writeJsonFileAtomically(file + ".json", { at: Date.now(), expiresAt });
                return after;
            }, { waitMs: 20000, staleMs: 120000 });
        } catch { current = await newest(); }
    }
    if (typeof current === "string") return {state:current};
    return current.login.expiresAt > Date.now() + margin ? {state:"ready",login:current.login} : {state:"expired"};
}

function lastFailure(file: string): {at: number; expiresAt: number} | undefined {
    try { return JSON.parse(readFileSync(file, "utf8")); }
    catch { return undefined; }
}
