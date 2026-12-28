import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { runtimeFacts } from "../../agent/domain/index.js";
import { earlierLogins, returnEarlierLogin } from "../../credentials/adapters/earlier-login.js";
import { antigravityLogin, claudeLogin, claudeWithoutLogin, codexLogin, codexLoginAt, codexSettings, computerLogin, profileIdentity, sharedIdentity, shownEmail, type OwnLogin } from "../../credentials/adapters/login.js";
import { hasOtherModelProvider } from "../../mcp/domain/mcp-managed-toml.js";
import { createProfile, listProfiles, validateProfileName } from "../../profile.js";
import { ServerError } from "../../server/adapters/errors.js";
import { dropUsage, forgetProfile } from "../adapters/forget.js";
import { ownToolFolder } from "../../credentials/adapters/tool-folders.js";
import { dropHomeMcpServers, homeMcpServers, mcpServersOf, separateFolder } from "../adapters/profile-settings.js";
import { bindingStore, connectionStore, conversationStore, reportedUsageStore } from "../adapters/store.js";
import type { Runtime } from "../domain/index.js";
import type { AccountPorts, Usage } from "../ports/index.js";

/** A CLI repeats itself after every answer. */
const fresh = 60_000, rememberedReports = 100;
/** Its status line would tell, but the user has to set that up in Antigravity itself. */
const tellsNothing: Usage = {state:"unsupported",windows:[]};

export function nativeAccountPorts(changed: () => void): AccountPorts {
    /** Profiles without settings of their own share the login in ~/.gemini of this computer. Where that has none, as with one in the
     *  Keychain, a sign-in in a container stays with the containers of its profile. */
    function antigravityFolder(profile: string): {identity: string; folder: string} {
        const separate = separateFolder(".gemini",profile), home = join(homedir(),".gemini"), own = ownToolFolder(".gemini",profile);
        const identity = profileIdentity("agy",profile), shared = sharedIdentity("agy","home");
        if (separate !== undefined) return {identity,folder:separate};
        return !antigravityLogin(home,shared) && antigravityLogin(own,identity) ? {identity,folder:own} : {identity:shared,folder:home};
    }
    function loginOf(runtime: Runtime, profile?: string): OwnLogin | undefined {
        if (profile === undefined) return computerLogin(runtimeFacts[runtime].tool);
        if (runtime === "claude") return claudeLogin(profile);
        if (runtime === "codex") {
            const login = codexLogin(profile);
            if (!login) dropUsage(profileIdentity("codex",profile));
            return login;
        }
        const {identity,folder} = antigravityFolder(profile);
        return antigravityLogin(folder,identity);
    }
    /** What was told about this login. The one that Codex has now can be of another account than the one before at the same place. */
    function reported(identity: string) {
        const last = reportedUsageStore.read()[identity];
        return last && (codexLoginAt(identity,listProfiles()) ?? 0) <= last.at ? last : undefined;
    }
    return {
        connections:connectionStore,bindings:bindingStore,conversations:conversationStore,
        profiles:{list:listProfiles,valid:validateProfileName,create(name) { forgetProfile(name); createProfile(name); },
            homeServers:homeMcpServers,servers:mcpServersOf,dropHomeServers:dropHomeMcpServers},
        logins:{
            find(runtime,profile) {
                const login = loginOf(runtime,profile), email = login && (login.email ?? shownEmail(reported(login.identity)?.email).email);
                return login && {...login,...(email === undefined ? {} : {email})};
            },
            needsNone:(runtime,profile) => runtime === "claude" ? claudeWithoutLogin(profile) : runtime === "codex" && hasOtherModelProvider(codexSettings(profile) ?? ""),
            placeOf(runtime,profile) {
                if (runtime === "claude") return undefined;
                return runtime === "codex" ? profileIdentity("codex",profile) : antigravityFolder(profile).identity;
            },
            returnEarlier:() => earlierLogins().filter(profile => {
                try { return !returnEarlierLogin(profile); }
                catch { return true; }
            }),
        },
        usage:{
            /** A window that was reset since says nothing any more. */
            known(runtime,identity) {
                if (runtime === "antigravity") return tellsNothing;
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
