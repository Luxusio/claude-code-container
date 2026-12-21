import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { runDir } from "../../home-layout.js";
import { codexLogin, keepLogin, keptCodexFile, keptDirectory, keptLogin, loginIdentity, mountedCodexFile, required, type Login } from "./kept-login.js";
import { isRunning, readRenewal, renewalEnd, startRenewal, type Renewal } from "./renewal.js";

export { loginIdentity, type Login } from "./kept-login.js";
export type Tool = "claude" | "codex" | "agy";
export type LoginResult = {state: "ready"; login: Login} | {state: "changed" | "unavailable"}
    /** `renewal`: a renewal failed or still runs, which can have a passing cause. Without it nobody on this computer can renew. */
    | {state: "expired"; renewal: boolean};
/** The official programs of this computer. Tests replace it with stand-ins. */
export interface LoginHost { platform: string; home: string; username: string; security: string; binaries: string[] }

export function nativeLoginHost(): LoginHost {
    const { homedir: account, username } = userInfo(), home = homedir();
    // The Keychain belongs to the OS account. With another HOME it would mix two sets of logins.
    const own = resolve(home) === resolve(account);
    return {platform:own ? process.platform : "redirected-home",home,username,security:"/usr/bin/security",
        binaries:[join(home, ".local/bin"), ...(own ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] : [])]};
}

/** Without the project's environment, which could redirect the login. */
const cleanEnvironment = (host: LoginHost) => ({ HOME: host.home, USER: host.username, LOGNAME: host.username, PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" });
/** Runs one official program that only reads. */
function run(host: LoginHost, file: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = execFile(file, args, { cwd: host.home, timeout: 15000, encoding: "utf8", env: cleanEnvironment(host) },
            // The native error object includes the output, which can be a credential.
            (error, stdout) => error ? reject(new Error("Login program failed")) : resolve(stdout));
        child.stdin?.end();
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
function renew(host: LoginHost, tool: Tool, source: string, file: string, expiresAt: number): Promise<Renewal | undefined> {
    const binary = program(host, tool)!, options = { cwd: host.home, env: cleanEnvironment(host) as Record<string, string> };
    if (tool === "agy") return startRenewal(file, expiresAt, [binary, "--no-server", "usage", "--json"], options);
    if (tool === "claude") return startRenewal(file, expiresAt, [binary, "auth", "status"], options);
    if (source !== "mac") options.env.CODEX_HOME = keptDirectory(source);
    const input = [
        { method: "initialize", id: 1, params: { clientInfo: { name: "ccc", title: "CCC", version: "1.0.0" } } },
        { method: "initialized", params: {} },
        { method: "account/read", id: 2, params: { refreshToken: false } },
    ].map(request => JSON.stringify(request) + "\n").join("");
    return startRenewal(file, expiresAt, [binary, "app-server", "--listen", "stdio://"], { ...options, input });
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
    const file = source === "mac" ? JSON.parse(readFileSync(join(host.home, ".codex/auth.json"), "utf8")) : keptCodexFile(source) ?? mountedCodexFile(source);
    return codexLogin(file);
}

// AGY refuses an access-only token during its final five minutes.
// Leave room for one polling interval and the host CLI's renewal.
const agyExpiryMargin = 5 * 60_000;
/** One failed renewal answers for everyone who waited for it. */
const retryAfter = 30_000;
/** Nobody waits longer. The CLI goes on, because stopping it could lose a used refresh token. */
const patience = 20_000;

const renewalFile = (tool: Tool, identity: string) => join(runDir(), "logins", tool + "-" + identity + ".renewal");
/** When the last renewal of exactly this login ended without a new one. */
export function failedRenewal(tool: Tool, { identity, expiresAt }: Pick<Login, "identity" | "expiresAt">): number | undefined {
    const last = readRenewal(renewalFile(tool, identity));
    return last?.expiresAt === expiresAt ? last.endedAt : undefined;
}
/** Moves the login of a profile to the host, unless its earlier copy is being renewed right now. */
export function takeLogin(source: string, identity: string) {
    const last = readRenewal(renewalFile("codex", identity));
    if (last && isRunning(last)) throw new Error("This login is being renewed.");
    keepLogin(source, identity);
}

/**
 * Current access of one real login, renewed at most once for all processes of this user.
 * `sources` are places that may hold the same login: "mac" or a profile name.
 */
export async function readLogin(tool: Tool, expected?: string, sources: readonly string[] = ["mac"], host = nativeLoginHost()): Promise<LoginResult> {
    const margin = tool === "agy" ? agyExpiryMargin : 0;
    const renewalWindow = tool === "agy" ? margin + 90_000 : 4 * 60_000;
    // The user's own login first. A copy that once lay in a container must not replace it while it works.
    const places = [...sources].sort((a, b) => Number(b === "mac") - Number(a === "mac"));
    let pinned = expected;
    const due = (login: Login) => login.expiresAt <= Date.now() + renewalWindow;
    async function current(): Promise<{login: Login; found: string[]} | "changed" | "unavailable"> {
        const found: {login: Login; source: string}[] = [];
        let other = false;
        for (const source of places) {
            let login: Login;
            try { login = await readLoginSnapshot(tool, source, host); }
            catch { continue; }
            pinned ??= login.identity;
            if (login.identity !== pinned) other = true;
            else found.push({login,source});
        }
        if (!found.length) return other ? "changed" : "unavailable";
        const best = found.find(f => !due(f.login)) ?? found.reduce((a, b) => b.login.expiresAt > a.login.expiresAt ? b : a);
        return {login:best.login,found:found.map(f => f.source)};
    }
    let now = await current(), renewal = false;
    if (typeof now !== "string" && due(now.login)) {
        const file = renewalFile(tool, pinned!);
        try {
            mkdirSync(join(runDir(), "logins"), { recursive: true, mode: 0o700 });
            // The lock covers the decision only. The run itself keeps others from starting a second one, also after this process ended.
            const running = await withSharedMutationLockAsync(file + ".lock", async () => {
                // Another process may have renewed it, or the user signed in to another account.
                const latest = await current();
                if (typeof latest === "string" || !due(latest.login)) return;
                const last = readRenewal(file);
                if (last && isRunning(last)) return last;
                if (last?.endedAt !== undefined && last.expiresAt === latest.login.expiresAt && Math.abs(Date.now() - last.endedAt) < retryAfter) return void (renewal = true);
                const source = latest.found.find(s => renewsOnHost(tool, s, host));
                if (!source) return;
                if (source !== "mac" && !keptLogin(source)) keepLogin(source, pinned!);
                renewal = true;
                return renew(host, tool, source, file, latest.login.expiresAt);
            }, { waitMs: patience, staleMs: 120000 });
            if (running) { renewal = true; await renewalEnd(running, patience); }
        } catch { renewal = true; }
        now = await current();
    }
    if (typeof now === "string") return {state:now};
    return now.login.expiresAt > Date.now() + margin ? {state:"ready",login:now.login} : {state:"expired",renewal};
}
