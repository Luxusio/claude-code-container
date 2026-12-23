import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, profileClaudeDir, profileClaudeJsonFile, runDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { discoverAccounts } from "../application/account-routing.js";
import { leastBusyAccount, type AccountCandidate } from "../domain/account-routing.js";
import { codexEmail, keptCodexFile, loginIdentity, mountedCodexFile, shownEmail } from "./kept-login.js";
import type { Tool } from "./login.js";
import { ownedDirectory, readProfileJson } from "./private-file.js";
import { processStarts, sameProcess } from "./process-start.js";

type Mac = { identity: string; expiresAt: number } | undefined;

function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function present(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

/** The account that Claude recorded in this profile. The record holds no token. */
function claudeAccount(name: string) {
    try {
        const account = readProfileJson(profileClaudeJsonFile(name), 2 ** 24)?.oauthAccount;
        return { identity: loginIdentity(account?.accountUuid, account?.organizationUuid), ...shownEmail(account?.emailAddress) };
    } catch { return undefined; }
}
/** The login that a plain session of this profile uses. Undefined unless it can start a session. `stable` is false if the account behind it is not recorded yet. */
export function profileLogin(tool: Tool, name: string): {identity: string; stable: boolean; /** Unknown for Claude. */ expiresAt?: number; email?: string} | undefined {
    try {
        if (tool === "agy") return;
        if (tool === "claude") {
            // Only whether Claude keeps a login there. CCC does not open the file with the token.
            if (!lstatSync(join(profileClaudeDir(name), ".credentials.json"), { throwIfNoEntry: false })?.isFile()) return;
            // A missing account record is possible before the first interactive run.
            const account = claudeAccount(name);
            return account ? { stable: true, ...account } : { stable: false, identity: digest("claude profile " + name) };
        }
        const login = mountedCodexFile(name) ?? keptCodexFile(name);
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
        return {stable,...codexEmail(tokens.id_token),expiresAt:claims.exp * 1000,identity:digest(stable ? tokens.account_id + ":" + auth.chatgpt_user_id : tokens.access_token)};
    } catch {
        // Do not surface credential contents through JSON errors or Keychain diagnostics.
        return undefined;
    }
}

const leaseName = /^([1-9]\d{0,9})-([0-9a-f]{64})-([0-9a-f-]{36})\.lease$/;
function activeAccounts(directory: string): string[] {
    const leases = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile()).flatMap(({ name }) => {
        const match = leaseName.exec(name);
        try { return match ? [{ name, pid: Number(match[1]), identity: match[2], at: statSync(join(directory, name)).mtimeMs }] : []; }
        catch { return []; }
    });
    const starts = processStarts([...new Set(leases.map(l => l.pid))]);
    // After a restart of the computer another process can have the number of an ended session.
    return leases.filter(({ name, pid, at }) => sameProcess(pid, at, starts) || remove(join(directory, name))).map(l => l.identity);
}
/** Always false, for use in a filter. */
function remove(file: string): false {
    try { unlinkSync(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return false;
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
function lease(directory: string, identity: string, pid: number, id: string = randomUUID()): AccountLease {
    const file = join(directory, pid + "-" + identity + "-" + id + ".lease");
    try { writeFileSync(file, "", { flag: "wx", mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    return { identity, dispose: () => void remove(file) };
}
/** Counts a session until its process ends, whoever started it. Counting the same session again changes nothing. */
export const leaseAccount = (tool: Tool, identity: string, pid: number, session?: string) => lease(routingDirectory(tool), identity, pid, session);
/** Stops counting a session whose end is known. */
export function releaseSession(tool: Tool, session: string) {
    const directory = routingDirectory(tool);
    for (const name of readdirSync(directory)) if (leaseName.exec(name)?.[3] === session) remove(join(directory, name));
}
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
