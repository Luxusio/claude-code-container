import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
    /** Credential file for one session. Never contains a refresh token. */
    payload: string;
}
interface CodexFile { auth_mode?: string; last_refresh?: unknown; tokens: {account_id: string; id_token: string; access_token: string; refresh_token?: string} }

export function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) throw new Error("Incomplete login");
    return value;
}
export function loginIdentity(account: unknown, tenant: unknown): string {
    return createHash("sha256").update(required(account) + ":" + required(tenant)).digest("hex");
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
        identity: loginIdentity(account_id, auth.chatgpt_user_id), expiresAt: access.exp * 1000,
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

/** The login in the mounted folder: the only one, or a new sign-in that the user has not connected yet. Never CCC's own copy. */
export function mountedCodexFile(profile: string): CodexFile | undefined {
    const own = read(mountedFile(profile)), kept = own && read(keptFile(profile));
    if (!kept?.tokens?.refresh_token) return own;
    if (own?.tokens && !own.tokens.refresh_token) return undefined;
    if (kept.tokens.refresh_token === own?.tokens?.refresh_token) {
        // CCC ended between the two steps of a move.
        rmSync(mountedFile(profile),{force:true});
        return undefined;
    }
    return own;
}
export const mountedLogin = (profile: string) => decoded(mountedCodexFile(profile));

/** Brings the copy in the profile up to date. A new sign-in there stays. An expired copy goes, so Codex asks for a sign-in. */
export function shareAccess(profile: string) {
    const kept = keptLogin(profile);
    if (!kept || mountedCodexFile(profile)) return;
    const file = mountedFile(profile);
    if (kept.expiresAt <= Date.now()) rmSync(file,{force:true});
    else if (JSON.stringify(read(file)) !== kept.payload) writeJsonFileAtomically(file,JSON.parse(kept.payload));
}

/** An access token lives for days. A container can write any date, and one far away would never be renewed. */
const longest = 90 * 24 * 3600_000;

/** Moves the login of a profile out of the reach of its containers. Replaces the one kept before. */
export function keepLogin(profile: string, identity: string) {
    const own = mountedCodexFile(profile), login = own && codexLogin(own);
    if (!own || login?.identity !== identity || login.expiresAt > Date.now() + longest || (own.auth_mode && own.auth_mode !== "chatgpt")) throw new Error("This login cannot be moved.");
    const {account_id,id_token,access_token} = own.tokens, refresh_token = required(own.tokens.refresh_token);
    const refreshed = typeof own.last_refresh === "string" && Number.isFinite(Date.parse(own.last_refresh)) ? new Date(own.last_refresh) : new Date();
    for (const path of ["server","server/account","server/account/logins"].map(name => join(cccHome(),name)).concat(keptDirectory(profile))) {
        mkdirSync(path,{recursive:true,mode:0o700});
        if (!ownedDirectory(path)) throw new Error("Unsafe login folder.");
    }
    writeFileSync(join(keptDirectory(profile),"config.toml"),"cli_auth_credentials_store = \"file\"\n",{mode:0o600});
    writeJsonFileAtomically(keptFile(profile),{auth_mode:"chatgpt",tokens:{account_id,id_token,access_token,refresh_token},last_refresh:refreshed.toISOString()});
    mountedCodexFile(profile);
    shareAccess(profile);
}
/** Puts the complete login back into the profile, as before it was connected. A later sign-in there is newer and stays. */
export function returnLogin(profile: string) {
    const kept = read(keptFile(profile));
    if (kept && !mountedCodexFile(profile)) writeJsonFileAtomically(mountedFile(profile),kept);
    forgetLogin(profile);
}
export function forgetLogin(profile: string) { rmSync(keptDirectory(profile),{recursive:true,force:true}); }
