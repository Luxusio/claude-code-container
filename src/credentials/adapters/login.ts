import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { withSharedMutationLock, withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { CccError } from "../../failure/domain/index.js";
import { runDir } from "../../home-layout.js";
import { codexCommand, codexNeedsLogin } from "../domain/session-account.js";
import { codexLogin, forgetLogin, keepLogin, keptCodexFile, keptDirectory, keptLogin, loginIdentity, mountedCodexFile, outdatedAccess,
    required, returnLogin, returnOf, shareAccess, shownEmail, type Login } from "./kept-login.js";
import { isRunning, readRenewal, renewalEnd, startRenewal, type Renewal } from "./renewal.js";

export { loginIdentity, type Login } from "./kept-login.js";
export type Tool = "claude" | "codex" | "agy";
export type LoginResult = {state: "ready"; login: Login} | {state: "changed" | "unavailable"}
    /** A place gave no answer, such as a locked Keychain. Nobody knows whether the login is there. */
    | {state: "unreadable"}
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
            (error, stdout) => error ? reject(Object.assign(new Error("Login program failed"), {status:error.code})) : resolve(stdout));
        child.stdin?.end();
    });
}
/** The place of a login gave no answer. That says nothing about the login. */
export class LoginUnreadable extends Error {
    constructor() { super("The Keychain gave no answer. Unlock it, then try again."); }
}
/** `security` ends with this code if the Keychain has no such item (errSecItemNotFound). Any other failure, a refused question
 *  and a missing answer leave open whether it has one. */
const noItem = 44;
function keychain(host: LoginHost, ...item: string[]): Promise<string> {
    return run(host, host.security, ["find-generic-password", ...item, "-w"]).catch(error => {
        if (error.status === noItem) throw error;
        throw new LoginUnreadable();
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

/** Undefined if the Antigravity CLI is not installed. */
export async function readAntigravityUsage(host = nativeLoginHost()): Promise<unknown> {
    const binary = program(host, "agy");
    if (!binary) return undefined;
    return JSON.parse(await run(host, binary, ["--no-server", "usage", "--json"]));
}

const claudeRecord = (home: string) => {
    const data = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).oauthAccount;
    return { identity: loginIdentity(data.accountUuid, data.organizationUuid), ...shownEmail(data.emailAddress) };
};
const claudeAccount = (home: string) => claudeRecord(home).identity;
const codexFile = (home: string) => JSON.parse(readFileSync(join(home, ".codex/auth.json"), "utf8"));
/** These make a CLI use something else than the login of this computer. */
const redirected = { claude: /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(?:OAUTH|USE_)|CLAUDE_CONFIG_DIR$)/, codex: /^CODEX_(?:HOME|API_KEY|ACCESS_TOKEN)$/ };
/** The account that a CLI started directly on this computer uses now. Reads no token from the Keychain. Undefined if CCC cannot tell. */
export function computerAccount(tool: Tool, host = nativeLoginHost(), env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (tool === "agy" || Object.keys(env).some(name => env[name] && redirected[tool].test(name))) return undefined;
    try { return tool === "claude" ? claudeAccount(host.home) : codexLogin(codexFile(host.home)).identity; }
    catch { return undefined; }
}

export async function readLoginSnapshot(tool: Tool, source: string, host = nativeLoginHost()): Promise<Login> {
    if (source === "mac" && host.platform !== "darwin") throw new Error("No macOS login here");
    if (tool === "agy") {
        if (source !== "mac") throw new Error("Unsupported login");
        const raw = required(await keychain(host, "-s", "gemini", "-a", "antigravity-unified")).trim();
        const prefix = "go-keyring-base64:";
        const { token, auth_method, unified, id_token_email } = JSON.parse(raw.startsWith(prefix)
            ? Buffer.from(raw.slice(prefix.length), "base64").toString("utf8") : raw);
        const { access_token, token_type, expiry } = token;
        required(access_token);
        return { identity: loginIdentity(id_token_email, "agy"), ...shownEmail(id_token_email), expiresAt: Date.parse(required(expiry)),
            payload: JSON.stringify({ token: { access_token, token_type, expiry }, auth_method, unified, id_token_email }) };
    }
    if (tool === "claude") {
        if (source !== "mac") throw new Error("Unsupported login");
        const { identity, ...email } = claudeRecord(host.home);
        const stored = await keychain(host, "-s", "Claude Code-credentials", "-a", host.username);
        // The token and the account name live in two places. Refuse a pair read across a login change.
        if (identity !== claudeAccount(host.home)) throw new Error("Login changed while reading");
        const { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } = JSON.parse(stored).claudeAiOauth;
        required(accessToken);
        if (!Number.isSafeInteger(expiresAt)) throw new Error("Claude expiration missing");
        return { identity, ...email, expiresAt, payload: JSON.stringify({ claudeAiOauth: { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } }) };
    }
    const file = source === "mac" ? codexFile(host.home) : keptCodexFile(source) ?? mountedCodexFile(source);
    return codexLogin(file);
}

// AGY refuses an access-only token during its final five minutes.
// Leave room for one polling interval and the host CLI's renewal.
const agyExpiryMargin = 5 * 60_000;
/** One failed renewal answers for everyone who waited for it. */
const retryAfter = 30_000;
/** Nobody waits longer. The CLI goes on, because stopping it could lose a used refresh token. */
const patience = 20_000;
/** A program that may never call Codex waits only this long for its copy. */
const copyPatience = 2000;

const renewals = () => join(runDir(), "logins");
const lockFile = (tool: Tool, identity: string) => join(renewals(), tool + "-" + identity + ".lock");
/** Each stored copy of a login has its own refresh token, so each has its own result. */
const renewalFile = (tool: Tool, identity: string, source: string) => join(renewals(), tool + "-" + identity + "-" + source + ".renewal");
/** A run on any copy of this login, whoever started it. */
function runningRenewal(tool: Tool, identity: string): Renewal | undefined {
    return readdirSync(renewals()).filter(name => name.startsWith(tool + "-" + identity) && name.endsWith(".renewal"))
        .map(name => readRenewal(join(renewals(), name))).find(run => run && isRunning(run));
}
const marginOf = (tool: Tool) => tool === "agy" ? agyExpiryMargin : 0;
/** A CLI may leave a login alone that still works. That is no failure. */
const beganExpired = (tool: Tool, run: Renewal) => run.startedAt >= run.expiresAt - marginOf(tool);
/** When the last renewal of exactly this expired copy ended without a new login. */
export function failedRenewal(tool: Tool, source: string, { identity, expiresAt }: Pick<Login, "identity" | "expiresAt">): number | undefined {
    const last = readRenewal(renewalFile(tool, identity, source));
    return last?.expiresAt === expiresAt && beganExpired(tool, last) ? last.endedAt : undefined;
}
function whileNotRenewed(identity: string, move: () => void) {
    mkdirSync(renewals(), { recursive: true, mode: 0o700 });
    withSharedMutationLock(lockFile("codex", identity), () => {
        if (runningRenewal("codex", identity)) throw new CccError("login-renewing", "This login is being renewed. Try again in a moment.");
        move();
    }, { waitMs: 5000, staleMs: 120000 });
}
/** Another process works on the login. The same call can succeed in a moment. */
export const isLoginBusy = (error: unknown) => ["login-renewing", "shared-mutation-lock-timeout"].includes((error as { code?: string } | undefined)?.code ?? "");
/** Moves the login of a profile to the host, unless a copy of it is being renewed right now. */
export function takeLogin(source: string, identity: string) {
    const move = () => whileNotRenewed(identity, () => keepLogin(source, identity)), before = keptLogin(source)?.identity;
    // A renewal of the login that was there before would write over the new one.
    if (before && before !== identity) whileNotRenewed(before, move);
    else move();
}
/** The opposite. Nothing happens if CCC holds no login of this profile, or the profile has a sign-in to another account. */
export function giveLogin(source: string) {
    const kept = keptLogin(source);
    if (kept && returnOf(source) !== "stays") whileNotRenewed(kept.identity, () => returnLogin(source));
}

/** For a profile that is removed. A renewal that still runs would write the login again. */
export function dropLogin(source: string) {
    const kept = keptLogin(source);
    if (kept) whileNotRenewed(kept.identity, () => forgetLogin(source));
    else forgetLogin(source);
}

async function updateCopy(profile: string) {
    const identity = keptLogin(profile)?.identity;
    if (!identity || !outdatedAccess(profile)) return;
    mkdirSync(renewals(), { recursive: true, mode: 0o700 });
    await withSharedMutationLockAsync(lockFile("codex", identity),
        () => { if (keptLogin(profile)?.identity === identity) shareAccess(profile); }, { waitMs: 1000, staleMs: 120000 });
}

/** What a plain session of this profile gets from the host. Undefined: its programs use the login in the profile folder. */
export async function plainLogin(profile: string, tool: string | undefined, args: readonly string[], host = nativeLoginHost()) {
    const kept = keptLogin(profile);
    if (!kept) return;
    if (tool === "codex") {
        // Signing out ends the login itself, so the CLI needs the complete one, and an older login of the same account must not stay in use.
        // If the profile has a sign-in to another account, the CLI ends only that.
        // `codex mcp logout <server>` concerns only that server.
        if (codexCommand(args) === "logout") giveLogin(profile);
        else if (codexNeedsLogin(args) && !mountedCodexFile(profile)) return { tool: "codex" as const, identity: kept.identity, sources: [profile] };
    } else {
        // Codex may be called inside. Renews and updates the copy if necessary. A slow renewal goes on without this start.
        let timer: NodeJS.Timeout | undefined;
        const late = await Promise.race([readLogin("codex", kept.identity, [profile], host).then(() => false, () => false),
            new Promise<boolean>(done => { timer = setTimeout(done, copyPatience, true); })]);
        clearTimeout(timer);
        if (late) await updateCopy(profile).catch(() => { /* As after a failed renewal. */ });
    }
    return undefined;
}

/**
 * Current access of one real login, renewed at most once for all processes of this user.
 * `sources` are places that may hold the same login: "mac" or a profile name. If one copy cannot be renewed, the next one is tried.
 */
export async function readLogin(tool: Tool, expected?: string, sources: readonly string[] = ["mac"], host = nativeLoginHost()): Promise<LoginResult> {
    const margin = marginOf(tool);
    const renewalWindow = tool === "agy" ? margin + 90_000 : 4 * 60_000;
    // The user's own login first. A copy that once lay in a container must not replace it while it works.
    const places = [...sources].sort((a, b) => Number(b === "mac") - Number(a === "mac"));
    let pinned = expected;
    const due = (login: Login) => login.expiresAt <= Date.now() + renewalWindow;
    const works = (login: Login) => login.expiresAt > Date.now() + margin;
    async function current(): Promise<{login: Login; found: {login: Login; source: string}[]} | "changed" | "unavailable" | "unreadable"> {
        const found: {login: Login; source: string}[] = [];
        let other = false, unread = false;
        for (const source of places) {
            let login: Login;
            try { login = await readLoginSnapshot(tool, source, host); }
            catch (error) {
                unread ||= error instanceof LoginUnreadable;
                continue;
            }
            pinned ??= login.identity;
            if (login.identity !== pinned) other = true;
            else found.push({login,source});
        }
        if (!found.length) return unread ? "unreadable" : other ? "changed" : "unavailable";
        const best = found.find(f => !due(f.login)) ?? found.reduce((a, b) => b.login.expiresAt > a.login.expiresAt ? b : a);
        return {login:best.login,found};
    }
    let now = await current(), renewal = false;
    const end = Date.now() + patience;
    // Another copy is worth a try only if the login does not work any more.
    for (let tries = 0; typeof now !== "string" && (tries ? !works(now.login) : due(now.login)) && tries <= places.length && Date.now() < end; tries++) {
        let running: Renewal | undefined;
        try {
            mkdirSync(renewals(), { recursive: true, mode: 0o700 });
            // The lock covers the decision only. The run itself keeps others from starting a second one, also after this process ended.
            running = await withSharedMutationLockAsync(lockFile(tool, pinned!), async () => {
                // Another process may have renewed it, or the user signed in to another account.
                const latest = await current();
                if (typeof latest === "string" || !due(latest.login)) return;
                const other = runningRenewal(tool, pinned!);
                if (other) return other;
                for (const { source, login } of latest.found) {
                    // Only a login that no container can write to.
                    if (!renewsOnHost(tool, source, host) || (source !== "mac" && keptLogin(source)?.identity !== pinned)) continue;
                    const file = renewalFile(tool, pinned!, source), last = readRenewal(file);
                    const recent = last?.endedAt !== undefined && last.expiresAt === login.expiresAt && Math.abs(Date.now() - last.endedAt) < retryAfter;
                    if (recent && (beganExpired(tool, last) || works(login))) { renewal = true; continue; }
                    renewal = true;
                    return renew(host, tool, source, file, login.expiresAt);
                }
            }, { waitMs: Math.max(1, end - Date.now()), staleMs: 120000 });
            if (running) { renewal = true; await renewalEnd(running, end - Date.now()); }
        } catch { renewal = true; }
        now = await current();
        if (!running) break;
    }
    if (tool === "codex") for (const source of places) if (source !== "mac") try { await updateCopy(source); } catch { /* Only programs inside other sessions miss it. */ }
    if (typeof now === "string") return {state:now};
    return works(now.login) ? {state:"ready",login:now.login} : {state:"expired",renewal};
}
