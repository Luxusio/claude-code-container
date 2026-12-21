import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, profileClaudeDir, profileClaudeJsonFile, profileCodexDir, runDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { discoverAccounts } from "../application/account-routing.js";
import { leastBusyAccount } from "../domain/account-routing.js";

type Tool = "claude" | "codex" | "agy";
type MacReader = () => { identity: string; expiresAt: number } | undefined;

function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function ownedDirectory(path: string): boolean {
    const info = lstatSync(path);
    return info.isDirectory() && (!process.getuid || info.uid === process.getuid());
}

export function readProfileJson(file: string) {
    if (!ownedDirectory(cccHome())) return undefined;
    for (let parent = dirname(file); parent !== cccHome(); parent = dirname(parent)) {
        if (parent === dirname(parent) || !ownedDirectory(parent)) return undefined;
    }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size > 2 ** 20 || (process.getuid && info.uid !== process.getuid())) return undefined;
        return JSON.parse(readFileSync(fd, "utf8"));
    } finally {
        closeSync(fd);
    }
}

function present(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function identify(tool: Tool, name: string, readMac: MacReader): string | undefined {
    try {
        if (name === "mac") {
            const mac = readMac();
            return mac && mac.expiresAt > Date.now() && /^[a-f0-9]{64}$/.test(mac.identity) ? mac.identity : undefined;
        }
        if (tool === "agy") return;
        if (tool === "claude") {
            const login = readProfileJson(join(profileClaudeDir(name), ".credentials.json"))?.claudeAiOauth;
            if (!present(login?.accessToken) || !Number.isFinite(login.expiresAt)
                || (login.expiresAt <= Date.now() && !present(login.refreshToken))) return;
            // A missing account record is possible before the first interactive run.
            let account;
            try { account = readProfileJson(profileClaudeJsonFile(name))?.oauthAccount; }
            catch { /* Group exact copies of the credential instead. */ }
            return present(account?.accountUuid) && present(account.organizationUuid)
                ? digest(account.accountUuid + ":" + account.organizationUuid) : digest(login.accessToken);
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
        return present(auth?.chatgpt_user_id) ? digest(tokens.account_id + ":" + auth.chatgpt_user_id) : digest(tokens.access_token);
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

export function reserveAccount(tool: Tool, pool: string, readMac: MacReader): {
    name: string; macIdentity?: string; dispose(): void;
} {
    // Keychain reads and host renewal can block. Keep them outside the short selection lock.
    const candidates = discoverAccounts(pool, validateProfileName, name => identify(tool, name, readMac));
    const directory = join(runDir(), "accounts-" + tool);
    for (const path of [cccHome(), runDir(), directory]) {
        try { mkdirSync(path, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        if (!ownedDirectory(path)) throw new Error("Unsafe CCC account state directory.");
    }
    const lock = join(directory, "routing.lock");
    return withSharedMutationLock(lock, () => {
        const selected = leastBusyAccount(candidates, activeAccounts(directory));
        const file = join(directory, process.pid + "-" + selected.identity + "-" + randomUUID() + ".lease");
        writeFileSync(file, "", { flag: "wx", mode: 0o600 });
        return {
            name: selected.name,
            ...(selected.name === "mac" ? { macIdentity: selected.identity } : {}),
            dispose() {
                try { unlinkSync(file); }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            },
        };
    }, { waitMs: 5000 });
}
