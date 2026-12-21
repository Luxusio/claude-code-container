import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import type { BoundNativeRuntimeRunner } from "../../container-runtime.js";
import { runDir } from "../../home-layout.js";

type Tool = "claude" | "codex" | "agy";
interface Login {
    identity: string;
    expiresAt: number;
    payload: string;
}

function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) throw new Error("Incomplete macOS login");
    return value;
}

function identity(account: unknown, tenant: unknown): string {
    return createHash("sha256").update(required(account) + ":" + required(tenant)).digest("hex");
}

function claims(token: unknown) {
    return JSON.parse(Buffer.from(required(token).split(".")[1], "base64url").toString());
}

function nativeOptions() {
    const { homedir: home, username } = userInfo();
    return {
        cwd: home,
        env: {
            HOME: home, USER: username, LOGNAME: username,
            PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
        },
        timeout: 15000,
        encoding: "utf8" as const,
    };
}

// Only the installed CLI renews credentials. Never parse a refresh response or
// write to Keychain/auth.json ourselves. Do not inherit project env overrides.
function renew(tool: Tool): void {
    const options = nativeOptions();
    const binary = [join(options.cwd, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"]
        .map(dir => join(dir, tool)).find(file => existsSync(file));
    if (!binary) return;
    if (tool === "agy") {
        spawnSync(binary, ["--no-server", "usage", "--json"], { ...options, stdio: "ignore" });
        return;
    }
    if (tool === "claude") {
        spawnSync(binary, ["auth", "status"], { ...options, stdio: "ignore" });
        return;
    }
    const input = [
        { method: "initialize", id: 1, params: { clientInfo: { name: "ccc", title: "CCC", version: "1.0.0" } } },
        { method: "initialized", params: {} },
        { method: "account/read", id: 2, params: { refreshToken: false } },
    ].map(request => JSON.stringify(request) + "\n").join("");
    spawnSync(binary, ["app-server", "--listen", "stdio://"], { ...options, input });
}

export function readMacSnapshot(tool: Tool): Login {
    const options = nativeOptions();
    if (tool === "agy") {
        const result = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "gemini",
            "-a", "antigravity-unified", "-w"], options);
        if (result.status !== 0) throw new Error("Antigravity login unavailable");
        const raw = required(result.stdout).trim();
        const prefix = "go-keyring-base64:";
        const { token, auth_method, unified, id_token_email } = JSON.parse(raw.startsWith(prefix)
            ? Buffer.from(raw.slice(prefix.length), "base64").toString("utf8") : raw);
        const { access_token, token_type, expiry } = token;
        required(access_token);
        return { identity: identity(id_token_email, "agy"), expiresAt: Date.parse(required(expiry)),
            payload: JSON.stringify({ token: { access_token, token_type, expiry }, auth_method, unified, id_token_email }) };
    }
    if (tool === "claude") {
        const account = () => {
            const data = JSON.parse(readFileSync(join(options.cwd, ".claude.json"), "utf8")).oauthAccount;
            return identity(data.accountUuid, data.organizationUuid);
        };
        const id = account();
        const result = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "Claude Code-credentials",
            "-a", options.env.USER, "-w"], options);
        if (result.status !== 0 || id !== account()) throw new Error("Claude login unavailable");
        const { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } = JSON.parse(result.stdout).claudeAiOauth;
        required(accessToken);
        if (!Number.isSafeInteger(expiresAt)) throw new Error("Claude expiration missing");
        return { identity: id, expiresAt, payload: JSON.stringify({
            claudeAiOauth: { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier },
        }) };
    }
    const { tokens } = JSON.parse(readFileSync(join(options.cwd, ".codex/auth.json"), "utf8"));
    const { account_id, id_token, access_token } = tokens;
    const access = claims(access_token);
    const auth = access["https://api.openai.com/auth"];
    const id = claims(id_token)["https://api.openai.com/auth"];
    if (auth.chatgpt_account_id !== account_id || id.chatgpt_account_id !== account_id
        || auth.chatgpt_user_id !== id.chatgpt_user_id || !Number.isSafeInteger(access.exp)) {
        throw new Error("Inconsistent Codex login");
    }
    return {
        identity: identity(account_id, auth.chatgpt_user_id), expiresAt: access.exp * 1000,
        payload: JSON.stringify({
            auth_mode: "chatgpt", tokens: { account_id, id_token, access_token, refresh_token: "" },
            last_refresh: new Date(access.iat * 1000).toISOString(),
        }),
    };
}

// AGY refuses an access-only token during its final five minutes.
// Leave room for one polling interval and the host CLI's renewal.
const agyExpiryMargin = 5 * 60_000;

export function readMacLogin(tool: Tool, expected?: string): Login | undefined {
    if (process.platform !== "darwin") return;
    try {
        const margin = tool === "agy" ? agyExpiryMargin : 0;
        const renewalWindow = tool === "agy" ? margin + 90_000 : 4 * 60_000;
        let current = readMacSnapshot(tool);
        const pinned = expected ?? current.identity;
        if (current.identity !== pinned) return;
        if (current.expiresAt <= Date.now() + renewalWindow) {
            const dir = runDir();
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            current = withSharedMutationLock(join(dir, "mac-login-" + tool + ".lock"), () => {
                const latest = readMacSnapshot(tool);
                if (latest.identity !== pinned || latest.expiresAt > Date.now() + renewalWindow) return latest;
                renew(tool);
                return readMacSnapshot(tool);
            }, { waitMs: 20000, staleMs: 120000 });
        }
        if (current.identity === pinned && current.expiresAt > Date.now() + margin) return current;
    } catch {
        // Native error objects may include credential bytes.
    }
}

export function stageMacLogin(tool: Tool, pinned: string, target: string, runner: BoundNativeRuntimeRunner) {
    const directory = "/dev/shm/ccc-login-" + randomUUID();
    const file = tool === "agy" ? ".gemini/antigravity-cli/antigravity-oauth-token" : tool === "claude" ? ".credentials.json" : "auth.json";
    const environment: [string, string][] = [[tool === "agy" ? "HOME" : tool === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME", directory]];
    function exec(script: string, input?: string): boolean {
        try {
            const result = runner.spawnSync(["exec", "-i", target, "/bin/sh", "-ec", script, "ccc-login", directory, file, "/home/ccc/.ccc-mac-" + pinned],
                { timeout: 10000, input, stdio: ["pipe", "ignore", "ignore"] });
            return result.status === 0 && !result.error;
        } catch {
            return false;
        }
    }
    const destroy = () => exec('/bin/rm -rf -- "$1"');
    // Stage with exclusive creation and an atomic rename. Never forward token
    // values through Docker argv, environment, logs or host temporary files.
    const update = 'umask 077; set -C; test ! -L "$1"; cd "$1"; /bin/cat > .pending; /bin/mv -fT .pending "$2"';
    // Preserve ordinary settings and resumable transcripts in the container.
    // Per-invocation auth files and the CLI's disposable caches stay in tmpfs.
    const setup = [
        'umask 077; /bin/mkdir "$1"; /bin/mkdir -p "$3"',
        tool === "agy"
            ? '/bin/mkdir -p "$1/.gemini/antigravity-cli"; dirs=""; files=""; /bin/ln -s /home/ccc/.local "$1/.local"; for d in conversations brain media_cas; do /bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "$1/.gemini/antigravity-cli/$d"; done'
            : tool === "claude"
            ? 'dirs="projects plugins skills agents"; files="settings.json"; echo \'{"hasCompletedOnboarding":true,"theme":"dark"}\' > "$1/.claude.json"'
            : '/bin/ln -s /home/ccc/.codex/packages "$1/packages"; dirs="sessions archived_sessions skills plugins"; files="config.toml history.jsonl session_index.jsonl"',
        'for d in $dirs; do /bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "$1/$d"; done',
        'for f in $files; do /bin/ln -s "$3/$f" "$1/$f"; done',
    ].join("; ");
    const login = readMacLogin(tool, pinned);
    if (!login || !exec(setup + "; " + update, login.payload)) {
        destroy();
        throw new Error("Could not stage macOS login. Check the selected account and restart CCC.");
    }
    let current = login;
    let warned = false;
    let advisedResume = false;
    const timer = setInterval(() => {
        const next = readMacLogin(tool, pinned);
        if (!next || (next.payload !== current.payload && !exec(update, next.payload))) {
            if (!warned) console.error("[ccc] Cannot renew macOS login. Check the original account. No account switch was attempted.");
            warned = true;
            return;
        }
        // The embedded server in AGY 1.6.1 caches its initial token. Never
        // interrupt an active turn or replay a prompt to force a reload.
        if (tool === "agy" && next.payload !== login.payload && !advisedResume) {
            console.error("[ccc] Antigravity login renewed. If this CLI reports token expiry, resume with ccc agy --conversation <id>.");
            advisedResume = true;
        }
        current = next;
        warned = false;
    }, 60_000);
    timer.unref();
    return {
        environment,
        dispose() {
            clearInterval(timer);
            if (!destroy()) console.error("[ccc] Login cleanup could not be verified. Stop the container to clear its shared memory.");
        },
    };
}
