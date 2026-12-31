import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { runtimeFacts } from "../../agent/domain/index.js";
import { earlierLogins, returnEarlierLogin } from "../../credentials/adapters/earlier-login.js";
import { antigravityLogin, antigravityLoginAt, claudeLogin, claudeWithoutLogin, codexLogin, codexLoginAt, codexSettings, computerLogin, computerPlace, profileIdentity, shownEmail, type OwnLogin } from "../../credentials/adapters/login.js";
import { sharedTools } from "../../credentials/adapters/tool-folders.js";
import { hasOtherModelProvider } from "../../mcp/domain/mcp-managed-toml.js";
import { createProfileExclusive, listProfiles, removeProfile, validateProfileName } from "../../profile.js";
import { ServerError } from "../../server/adapters/errors.js";
import { checkForgettable, dropUsage, forgetProfile } from "../adapters/forget.js";
import { ownToolFolder } from "../../home-layout.js";
import { dropHomeMcpServers, homeMcpServers, mcpServersOf, separateFolder } from "../adapters/profile-settings.js";
import { bindingStore, connectionStore, conversationStore, reportedUsageStore } from "../adapters/store.js";
import type { Runtime } from "../domain/index.js";
import type { AccountPorts } from "../ports/index.js";

/** A CLI repeats itself after every answer. */
const fresh = 60_000, rememberedReports = 100;
/** How long a Keychain-backed host Antigravity login without a token file stays shown after its last report. */
const keychainUsageTtl = 7 * 24 * 3600_000;

export function nativeAccountPorts(changed: () => void): AccountPorts {
    function antigravityFolderOf(profile: string) {
        const separate = separateFolder(".gemini",profile), own = separate ?? ownToolFolder(".gemini",profile);
        if (antigravityLogin(own,profileIdentity("agy",profile))) return own;
        if (separate === undefined && [...sharedTools(profile).values()].includes(true)) return join(homedir(),".gemini");
        return own;
    }
    function loginOf(runtime: Runtime, profile?: string): OwnLogin | undefined {
        if (profile === undefined) {
            const direct = computerLogin(runtimeFacts[runtime].tool);
            if (direct || runtime !== "antigravity") return direct;
            const id = computerPlace("agy");
            const last = id ? reported(id) : undefined;
            const now = Date.now();
            if (last && now - last.at <= keychainUsageTtl && last.windows.some(w => w.reset === undefined || w.reset > now))
                return {stable:true,identity:id!};
            return undefined;
        }
        if (runtime === "claude") return claudeLogin(profile);
        if (runtime === "codex") {
            const login = codexLogin(profile);
            if (!login) dropUsage(profileIdentity("codex",profile));
            return login;
        }
        const identity = profileIdentity("agy",profile), separate = separateFolder(".gemini",profile);
        // A container of an earlier version goes on with the login of this computer.
        const login = antigravityLogin(separate ?? ownToolFolder(".gemini",profile),identity)
            ?? (separate === undefined && [...sharedTools(profile).values()].includes(true) ? antigravityLogin(join(homedir(),".gemini"),identity) : undefined);
        if (!login) dropUsage(identity);
        return login;
    }
    /** What was told about this login. Codex and Antigravity can sign in to another account at the same place. */
    function reported(identity: string) {
        const last = reportedUsageStore.read()[identity];
        if (!last) return undefined;
        const profiles = listProfiles();
        const loginAt = codexLoginAt(identity,profiles) ?? antigravityLoginAt(identity,profiles,antigravityFolderOf);
        return (loginAt ?? 0) <= last.at ? last : undefined;
    }
    return {
        connections:connectionStore,bindings:bindingStore,conversations:conversationStore,
        profiles:{list:listProfiles,valid:validateProfileName,create(name) {
            checkForgettable();
            try { createProfileExclusive(name); }
            catch (error) {
                if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
                    throw new ServerError("name-taken","This profile name is already in use.");
                }
                throw error;
            }
            try { forgetProfile(name); }
            catch (error) { removeProfile(name); throw error; }
        },
            homeServers:homeMcpServers,servers:mcpServersOf,dropHomeServers:dropHomeMcpServers},
        logins:{
            find(runtime,profile) {
                const login = loginOf(runtime,profile), email = login && (login.email ?? shownEmail(reported(login.identity)?.email).email);
                return login && {...login,...(email === undefined ? {} : {email})};
            },
            needsNone:(runtime,profile) => runtime === "claude" ? claudeWithoutLogin(profile) : runtime === "codex" && hasOtherModelProvider(codexSettings(profile) ?? ""),
            placeOf(runtime,profile) {
                if (runtime === "claude") return undefined;
                if (profile === undefined) return computerPlace(runtime === "codex" ? "codex" : "agy");
                return profileIdentity(runtime === "codex" ? "codex" : "agy",profile);
            },
            returnEarlier:() => earlierLogins().filter(profile => {
                try { return !returnEarlierLogin(profile); }
                catch { return true; }
            }),
        },
        usage:{
            /** A window that was reset since says nothing any more. */
            known(_runtime,identity) {
                const last = reported(identity), windows = last?.windows.filter(w => w.reset === undefined || w.reset > Date.now()) ?? [];
                return last && windows.length ? {state:"ready",windows,checkedAt:last.at} : {state:"waiting",windows:[]};
            },
            report(identity,windows,email) {
                const at = Date.now(), last = reported(identity);
                if (last && at - last.at < fresh && last.email === email && JSON.stringify(last.windows) === JSON.stringify(windows)) return false;
                reportedUsageStore.update(all => {
                    all[identity] = {windows,at,...(email === undefined ? {} : {email})};
                    const oldest = Object.entries(all).sort(([,a],[,b]) => b.at - a.at).slice(rememberedReports);
                    for (const [id] of oldest) delete all[id];
                });
                return true;
            },
            forget:dropUsage,
        },
        digest:value => createHash("sha256").update(value).digest("hex"),
        id:randomUUID,now:() => Date.now(),changed,
        refuse:(code,message,details) => new ServerError(code,message,details),
    };
}
