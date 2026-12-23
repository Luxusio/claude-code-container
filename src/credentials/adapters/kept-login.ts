import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, profileCodexDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { ownedDirectory, readProfileJson } from "./private-file.js";

// Containers can write to the profile folders they mount. A host program that ran there would obey their files.
// So the Codex login of a connected profile moves to a folder that no container sees, and only the host renews it.
// The profile keeps a copy without the refresh token, for Codex inside Claude sessions, shells and scripts.

export interface Login {
    /** Hash of the provider's account and tenant. The same login has the same value on every source. */
    identity: string;
    expiresAt: number;
    /** When the provider issued it, if it says so. */
    issuedAt?: number;
    /** Credential file for one session. Never contains a refresh token. */
    payload: string;
    /** Address of the account, only to show it. Says nothing about which account it is. */
    email?: string;
}
interface CodexFile { auth_mode?: string; last_refresh?: unknown; tokens: {account_id: string; id_token: string; access_token: string; refresh_token?: string} }

export function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) throw new Error("Incomplete login");
    return value;
}
export function loginIdentity(account: unknown, tenant: unknown): string {
    return createHash("sha256").update(required(account) + ":" + required(tenant)).digest("hex");
}
/** What a login says about its address. A container can write anything there, so it is only ever shown. */
export const shownEmail = (value: unknown): {email?: string} => typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value) ? {email:value} : {};
/** The address in the ID token of a Codex login. */
export function codexEmail(idToken: unknown): {email?: string} {
    try { return shownEmail(claims(idToken).email); }
    catch { return {}; }
}
function claims(token: unknown) {
    return JSON.parse(Buffer.from(required(token).split(".")[1],"base64url").toString());
}
export function codexLogin({tokens}: CodexFile): Login {
    const {account_id,id_token,access_token} = tokens;
    const access = claims(access_token);
    const auth = access["https://api.openai.com/auth"];
    const id = claims(id_token)["https://api.openai.com/auth"];
    if (auth.chatgpt_account_id !== account_id || id.chatgpt_account_id !== account_id
        || auth.chatgpt_user_id !== id.chatgpt_user_id || !Number.isSafeInteger(access.exp)) throw new Error("Inconsistent Codex login");
    return {
        identity: loginIdentity(account_id, auth.chatgpt_user_id), expiresAt: access.exp * 1000, issuedAt: access.iat * 1000,
        ...codexEmail(id_token),
        payload: JSON.stringify({
            auth_mode: "chatgpt", tokens: { account_id, id_token, access_token, refresh_token: "" },
            last_refresh: new Date(access.iat * 1000).toISOString(),
        }),
    };
}

/** Codex home on the host for the login of this profile. Never mounted. */
export function keptDirectory(profile: string) {
    if (!validateProfileName(profile)) throw new Error("Invalid profile name.");
    return join(cccHome(),"server/account/logins",profile);
}
/** Profiles with such a folder. The profile itself can be gone. */
export function keptProfiles(): string[] {
    try { return readdirSync(join(cccHome(),"server/account/logins")).filter(validateProfileName); }
    catch { return []; }
}
const keptFile = (profile: string) => join(keptDirectory(profile),"auth.json");
const mountedFile = (profile: string) => join(profileCodexDir(profile),"auth.json");
function read(file: string): CodexFile | undefined {
    try { return readProfileJson(file) as CodexFile | undefined; }
    catch { return undefined; }
}
function decoded(file: CodexFile | undefined): Login | undefined {
    try { return file && codexLogin(file); }
    catch { return undefined; }
}
export const keptLogin = (profile: string) => decoded(read(keptFile(profile)));
export const keptCodexFile = (profile: string) => read(keptFile(profile));

/** Which of two logins of one account the provider issued later. Undefined: they belong to different accounts, or nobody can tell. */
function later(mounted: Login | undefined, kept: Login | undefined): "mounted" | "kept" | undefined {
    if (!mounted?.issuedAt || !kept?.issuedAt || mounted.identity !== kept.identity || mounted.issuedAt === kept.issuedAt) return undefined;
    return mounted.issuedAt > kept.issuedAt ? "mounted" : "kept";
}
/** The login in the mounted folder: the only one, or a new sign-in that the user has not connected yet. Never CCC's own copy,
 *  and never an older login of the kept account, for example from a backup of the profile: the kept one replaces it.
 *  Changes nothing, because it runs without the lock of the login. */
export function mountedCodexFile(profile: string): CodexFile | undefined {
    const own = read(mountedFile(profile)), kept = own && read(keptFile(profile));
    if (!kept?.tokens?.refresh_token) return own;
    if (own?.tokens && !own.tokens.refresh_token) return undefined;
    // Another process is between the two steps of a move, or ended there.
    if (kept.tokens.refresh_token === own?.tokens?.refresh_token) return undefined;
    return later(decoded(own),decoded(kept)) === "kept" ? undefined : own;
}
export const mountedLogin = (profile: string) => decoded(mountedCodexFile(profile));

/** The copy in the profile is not what it should be. */
export function outdatedAccess(profile: string): boolean {
    const kept = keptLogin(profile);
    if (!kept || mountedCodexFile(profile)) return false;
    return kept.expiresAt <= Date.now() ? existsSync(mountedFile(profile)) : JSON.stringify(read(mountedFile(profile))) !== kept.payload;
}
/** Brings that copy up to date. A new sign-in there stays. An expired copy goes, so Codex asks for a sign-in.
 *  Call this only while holding the lock of the login. Otherwise it can replace a complete file that was just put back. */
export function shareAccess(profile: string) {
    const kept = keptLogin(profile);
    if (!kept || !outdatedAccess(profile)) return;
    if (kept.expiresAt <= Date.now()) rmSync(mountedFile(profile),{force:true});
    else writeJsonFileAtomically(mountedFile(profile),JSON.parse(kept.payload));
}

/** An access token lives for days. A container can write any date, and one far away would never be renewed. */
const longest = 90 * 24 * 3600_000;

/** Moves the login of a profile out of the reach of its containers. Replaces the one kept before, but one of the same account only if
 *  that was issued earlier. */
export function keepLogin(profile: string, identity: string) {
    const own = mountedCodexFile(profile), login = own && codexLogin(own);
    if (!own || login?.identity !== identity || login.expiresAt > Date.now() + longest || (own.auth_mode && own.auth_mode !== "chatgpt")) throw new Error("This login cannot be moved.");
    const before = keptLogin(profile);
    if (before?.identity === identity && later(login,before) !== "mounted") throw new Error("Nobody can tell which login is later.");
    const {account_id,id_token,access_token} = own.tokens, refresh_token = required(own.tokens.refresh_token);
    const refreshed = typeof own.last_refresh === "string" && Number.isFinite(Date.parse(own.last_refresh)) ? new Date(own.last_refresh) : new Date();
    for (const path of ["server","server/account","server/account/logins"].map(name => join(cccHome(),name)).concat(keptDirectory(profile))) {
        mkdirSync(path,{recursive:true,mode:0o700});
        if (!ownedDirectory(path)) throw new Error("Unsafe login folder.");
    }
    writeFileSync(join(keptDirectory(profile),"config.toml"),"cli_auth_credentials_store = \"file\"\n",{mode:0o600});
    writeJsonFileAtomically(keptFile(profile),{auth_mode:"chatgpt",tokens:{account_id,id_token,access_token,refresh_token},last_refresh:refreshed.toISOString()});
    shareAccess(profile);
}
/** What putting the login back does now. `newer`: the profile has a sign-in to the same account that the provider issued later, so the kept one goes.
 *  `stays`: the profile has a sign-in to another account, or nobody can tell which one is later. Nothing changes, because the kept file cannot be replaced. */
export type Return = "returns" | "newer" | "stays";
export function returnOf(profile: string): Return {
    const own = mountedCodexFile(profile);
    if (!own) return "returns";
    return later(decoded(own),keptLogin(profile)) === "mounted" ? "newer" : "stays";
}
/** Puts the complete login back into the profile, as before it was connected. */
export function returnLogin(profile: string) {
    const kept = read(keptFile(profile)), result = returnOf(profile);
    if (kept && result === "stays") return;
    if (kept && result === "returns") writeJsonFileAtomically(mountedFile(profile),kept);
    forgetLogin(profile);
}
export function forgetLogin(profile: string) { rmSync(keptDirectory(profile),{recursive:true,force:true}); }
