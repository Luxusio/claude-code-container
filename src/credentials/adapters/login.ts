import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { profileClaudeDir, profileClaudeJsonFile, profileCodexDir } from "../../home-layout.js";
import { readBelow } from "@ccc/safe-files";
import { readProfileJson } from "./private-file.js";

// Every CLI signs in, renews and keeps its login itself, on this computer and in each profile.
// CCC only looks whether the file is there. It never opens, renews, copies or sends a login.

export type Tool = "claude" | "codex" | "agy";
/** `identity`: of Claude the hash of the account that it recorded beside its login. Of the others the hash of the place, because
 *  nothing there says whose login it is. `stable` is false as long as Claude has not recorded the account. */
export interface OwnLogin { identity: string; stable: boolean; /** Only to show it. */ email?: string }

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const present = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export function loginIdentity(account: unknown, tenant: unknown): string {
    if (!present(account) || !present(tenant)) throw new Error("Incomplete account record");
    return digest(account + ":" + tenant);
}
/** An address that a CLI wrote or told. A container can write anything there, so it is only ever shown. */
export const shownEmail = (value: unknown): {email?: string} => typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value) ? {email:value} : {};
const isFile = (path: string) => lstatSync(path,{throwIfNoEntry:false})?.isFile() ?? false;
const hasContent = (path: string) => { const found = lstatSync(path,{throwIfNoEntry:false}); return found?.isFile() === true && found.size > 0; };
type ByPlace = Exclude<Tool, "claude">;
/** Codex and Antigravity do not say whose login it is, so its place stands for it. These are of the CLIs on this computer. */
const computerIdentities: Record<ByPlace, string> = {
    codex:digest("codex login of computer"),
    agy:digest("agy login of computer"),
};
/** The login of this profile. Its name can be the one of the place above, or "home", which stood for a folder that profiles shared. */
export const profileIdentity = (tool: ByPlace, profile: string) => digest(tool + " login of " + (profile === "computer" || profile === "home" ? "profile " : "") + profile);

/** Of the logins that only this profile has. */
export const loginPlaces = (profile: string) => (["codex","agy"] as const).map(tool => profileIdentity(tool,profile));

/** The account that Claude recorded. The record holds no token. */
function claudeAccount(record: {oauthAccount?: {accountUuid?: unknown; organizationUuid?: unknown; emailAddress?: unknown}} | undefined): OwnLogin | undefined {
    try { return {stable:true,identity:loginIdentity(record?.oauthAccount?.accountUuid,record?.oauthAccount?.organizationUuid),...shownEmail(record?.oauthAccount?.emailAddress)}; }
    catch { return undefined; }
}
function recordOf(read: () => unknown) {
    try { return claudeAccount(read() as Parameters<typeof claudeAccount>[0]); }
    catch { return undefined; }
}
export function claudeLogin(profile: string): OwnLogin | undefined {
    if (!isFile(join(profileClaudeDir(profile),".credentials.json"))) return undefined;
    // The record can be missing before the first interactive run.
    return recordOf(() => readProfileJson(profileClaudeJsonFile(profile),2 ** 24)) ?? {stable:false,identity:digest("claude profile " + profile)};
}
const keyed = (env: object = {}) => Object.entries(env).some(([name,value]) => present(value) && name !== "CLAUDE_CONFIG_DIR" && redirected.claude.test(name));
/** The settings of this profile, or what a session gets from CCC, make its Claude work without a login: with a key, a program that gives one, or another service. */
export function claudeWithoutLogin(profile: string, env: NodeJS.ProcessEnv = process.env): boolean {
    if (keyed(env)) return true;
    try {
        const {env:own,apiKeyHelper} = readProfileJson(join(profileClaudeDir(profile),"settings.json"),2 ** 24) as {env?: Record<string,unknown>; apiKeyHelper?: unknown};
        return present(apiKeyHelper) || keyed(own);
    } catch { return false; }
}
export const codexLogin = (profile: string): OwnLogin | undefined =>
    isFile(join(profileCodexDir(profile),"auth.json")) ? {stable:true,identity:profileIdentity("codex",profile)} : undefined;
/** The settings of this profile, which its container can write. Undefined if there are none that CCC can read. */
export function codexSettings(profile: string): string | undefined {
    try { return readBelow(profileCodexDir(profile),"config.toml",2 ** 24).toString("utf8"); }
    catch { return undefined; }
}
/** When the login at this place was last written, by a sign-in or a renewal. Undefined for a place without one. */
export function codexLoginAt(identity: string, profiles: readonly string[]): number | undefined {
    const profile = profiles.find(name => profileIdentity("codex",name) === identity);
    const folder = profile !== undefined ? profileCodexDir(profile) : computerIdentities.codex === identity ? join(homedir(),".codex") : undefined;
    const found = folder === undefined ? undefined : lstatSync(join(folder,"auth.json"),{throwIfNoEntry:false});
    // Whole milliseconds, like the times that it is compared with.
    return found && Math.floor(found.mtimeMs);
}
/** `folder`: what a container of this profile has as ~/.gemini. */
export const antigravityLogin = (folder: string, identity: string): OwnLogin | undefined =>
    hasContent(join(folder,"antigravity-cli/antigravity-oauth-token")) ? {stable:true,identity} : undefined;
/** When the Antigravity token file at this place was last written. Undefined if there is no token file (e.g. Keychain login). */
export function antigravityLoginAt(identity: string, profiles: readonly string[], folderOf: (profile: string) => string | undefined): number | undefined {
    const profile = profiles.find(name => profileIdentity("agy",name) === identity);
    const folder = profile !== undefined ? folderOf(profile) : computerIdentities.agy === identity ? join(homedir(),".gemini") : undefined;
    const found = folder === undefined ? undefined : lstatSync(join(folder,"antigravity-cli/antigravity-oauth-token"),{throwIfNoEntry:false});
    return found?.isFile() && found.size > 0 ? Math.floor(found.mtimeMs) : undefined;
}

/** These make a CLI use something else than the login of this computer. */
const redirected: Record<Tool, RegExp> = {
    claude:/^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(?:OAUTH|USE_)|CLAUDE_CONFIG_DIR$)/,
    codex:/^CODEX_(?:HOME|API_KEY|ACCESS_TOKEN)$/,
    agy:/^ANTIGRAVITY_(?:API_KEY|AUTH_TOKEN|OAUTH_TOKEN|BASE_URL)$/,
};
/** The identity of this computer's login for `tool`, unless redirected by environment variables. */
export function computerPlace(tool: ByPlace, env: NodeJS.ProcessEnv = process.env): string | undefined {
    return Object.keys(env).some(name => present(env[name]) && redirected[tool].test(name)) ? undefined : computerIdentities[tool];
}
/** The login of a CLI that runs directly on this computer. Undefined if there is none or CCC cannot tell: Antigravity can keep its own in the
 *  Keychain, which CCC does not ask. */
export function computerLogin(tool: Tool, home = homedir(), env: NodeJS.ProcessEnv = process.env): OwnLogin | undefined {
    if (Object.keys(env).some(name => present(env[name]) && redirected[tool].test(name))) return undefined;
    if (tool === "claude") return recordOf(() => JSON.parse(readFileSync(join(home,".claude.json"),"utf8")));
    if (tool === "agy") return antigravityLogin(join(home,".gemini"),computerIdentities.agy);
    return isFile(join(home,".codex/auth.json")) ? {stable:true,identity:computerIdentities.codex} : undefined;
}
