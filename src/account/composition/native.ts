import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { runtimeFacts } from "../../agent/domain/index.js";
import { earlierLogins, returnEarlierLogin } from "../../credentials/adapters/earlier-login.js";
import { antigravityLogin, claudeLogin, claudeWithoutLogin, codexLogin, codexLoginAt, codexSettings, computerLogin, placeIdentity, shownEmail, type OwnLogin } from "../../credentials/adapters/login.js";
import { hasOtherModelProvider } from "../../mcp/domain/mcp-managed-toml.js";
import { createProfile, listProfiles, validateProfileName } from "../../profile.js";
import { ServerError } from "../../server/adapters/errors.js";
import { dropUsage, forgetProfile } from "../adapters/forget.js";
import { dropHomeMcpServers, homeMcpServers, isSeparate, mcpServersOf, separateFolder } from "../adapters/profile-settings.js";
import { bindingStore, connectionStore, conversationStore, reportedUsageStore } from "../adapters/store.js";
import type { Runtime } from "../domain/index.js";
import type { AccountPorts, Usage } from "../ports/index.js";

/** A CLI repeats itself after every answer. */
const fresh = 60_000, rememberedReports = 100;
/** Its status line would tell, but the user has to set that up in Antigravity itself. */
const tellsNothing: Usage = {state:"unsupported",windows:[]};

export function nativeAccountPorts(changed: () => void): AccountPorts {
    /** Profiles without settings of their own share the ~/.gemini of this computer, and with it the login. */
    const antigravityPlace = (profile: string) => isSeparate(profile) ? profile : "home";
    function loginOf(runtime: Runtime, profile?: string): OwnLogin | undefined {
        if (profile === undefined) return computerLogin(runtimeFacts[runtime].tool);
        if (runtime === "claude") return claudeLogin(profile);
        if (runtime === "codex") {
            const login = codexLogin(profile);
            if (!login) dropUsage(placeIdentity("codex",profile));
            return login;
        }
        return antigravityLogin(separateFolder(".gemini",profile) ?? join(homedir(),".gemini"),antigravityPlace(profile));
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
                return runtime === "codex" ? placeIdentity("codex",profile) : placeIdentity("agy",antigravityPlace(profile));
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
