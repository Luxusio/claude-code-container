import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, profileClaudeDir, profileClaudeJsonFile, profileCodexDir, runDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { discoverAccounts } from "../application/account-routing.js";
import { leastBusyAccount, type AccountCandidate } from "../domain/account-routing.js";
import type { Tool } from "./login.js";
import { ownedDirectory, readProfileJson } from "./private-file.js";

type Mac = { identity: string; expiresAt: number } | undefined;

function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function present(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

/** Undefined unless this login can start a session. `stable` is false if the account behind it is not recorded yet. */
export function profileLogin(tool: Tool, name: string): {identity: string; stable: boolean; expiresAt: number} | undefined {
    try {
        if (tool === "agy") return;
        if (tool === "claude") {
            const login = readProfileJson(join(profileClaudeDir(name), ".credentials.json"))?.claudeAiOauth;
            if (!present(login?.accessToken) || !Number.isFinite(login.expiresAt)
                || (login.expiresAt <= Date.now() && !present(login.refreshToken))) return;
            // A missing account record is possible before the first interactive run.
            let account;
            try { account = readProfileJson(profileClaudeJsonFile(name), 2 ** 24)?.oauthAccount; }
            catch { /* Group exact copies of the credential instead. */ }
            const stable = present(account?.accountUuid) && present(account.organizationUuid);
            return {stable,expiresAt:login.expiresAt,identity:digest(stable ? account.accountUuid + ":" + account.organizationUuid : login.accessToken)};
        }
        const login = readProfileJson(join(profileCodexDir(name), "auth.json"));
        const tokens = login?.tokens;
        if (login?.auth_mode && login.auth_mode !== "chatgpt") return;
        if (!present(tokens?.access_token) || !present(tokens.account_id) || !present(tokens.id_token)) return;
        const parts = tokens.access_token.split(".");
        if (parts.length !== 3) return;
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        const auth = claims["https://api.openai.com/auth"];
        if (!Number.isFinite(claims.exp) || (claims.exp * 1000 <= Date.now() && !present(tokens.refresh_token))
            || (auth?.chatgpt_account_id && auth.chatgpt_account_id !== tokens.account_id)) return;
        const stable = present(auth?.chatgpt_user_id);
        return {stable,expiresAt:claims.exp * 1000,identity:digest(stable ? tokens.account_id + ":" + auth.chatgpt_user_id : tokens.access_token)};
    } catch {
        // Do not surface credential contents through JSON errors or Keychain diagnostics.
        return undefined;
    }
}

function activeAccounts(directory: string): string[] {
    const active: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const name = entry.name;
        const match = /^([1-9]\d{0,9})-([0-9a-f]{64})-[0-9a-f-]{36}\.lease$/.exec(name);
        if (!match) continue;
        try { process.kill(Number(match[1]), 0); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") {
                unlinkSync(join(directory, name));
                continue;
            }
        }
        active.push(match[2]);
    }
    return active;
}

function routingDirectory(tool: Tool) {
    const directory = join(runDir(), "accounts-" + tool);
    for (const path of [cccHome(), runDir(), directory]) {
        try { mkdirSync(path, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        if (!ownedDirectory(path)) throw new Error("Unsafe CCC account state directory.");
    }
    return directory;
}
export interface AccountLease { identity: string; dispose(): void }
function lease(directory: string, identity: string, pid: number): AccountLease {
    const file = join(directory, pid + "-" + identity + "-" + randomUUID() + ".lease");
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    return { identity, dispose() {
        try { unlinkSync(file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    } };
}
/** Counts a session until its process ends, whoever started it. */
export const leaseAccount = (tool: Tool, identity: string, pid: number) => lease(routingDirectory(tool), identity, pid);
/** Identities of live sessions. One entry per session. */
export const accountsInUse = (tool: Tool) => activeAccounts(routingDirectory(tool));

/** Chooses and counts in one step, so sessions that start together do not pick the same account. */
export function reserveIdentity(tool: Tool, choose: (active: string[]) => string): AccountLease {
    const directory = routingDirectory(tool);
    return withSharedMutationLock(join(directory, "routing.lock"),
        () => lease(directory, choose(activeAccounts(directory)), process.pid), { waitMs: 5000 });
}

export async function reserveAccount(tool: Tool, pool: string, readMac: () => Promise<Mac>): Promise<{
    name: string; macIdentity?: string; dispose(): void;
}> {
    // Keychain reads and host renewal can block. Keep them outside the short selection lock.
    let mac: Mac;
    const names = pool.split(",").map(name => name.trim());
    if (names.includes("mac") && names.every(validateProfileName)) mac = await readMac().catch(() => undefined);
    const candidates = discoverAccounts(pool, validateProfileName, name => name !== "mac" ? profileLogin(tool, name)?.identity
        : mac && mac.expiresAt > Date.now() && /^[a-f0-9]{64}$/.test(mac.identity) ? mac.identity : undefined);
    let selected!: AccountCandidate;
    const { dispose } = reserveIdentity(tool, active => (selected = leastBusyAccount(candidates, active)).identity);
    return { name: selected.name, ...(selected.name === "mac" ? { macIdentity: selected.identity } : {}), dispose };
}
