import { createHash, randomUUID } from "node:crypto";
import { accountsInUse, leaseAccount, profileLogin, reserveIdentity } from "../../credentials/adapters/account-routing.js";
import { nativeLoginHost, readLogin, readLoginSnapshot, renewsOnHost, type LoginHost, type Tool } from "../../credentials/adapters/login.js";
import { quota } from "../../credentials/adapters/quota.js";
import { formatSessionAccount, sessionAccountVariable, sessionPool } from "../../credentials/domain/session-account.js";
import type { Quota } from "../../credentials/domain/index.js";
import { createProfile, listProfiles, validateProfileName } from "../../profile.js";
import { ServerError } from "../../server/adapters/errors.js";
import { dropHomeMcpServers, homeMcpServers } from "../adapters/profile-settings.js";
import { bindingStore, connectionStore } from "../adapters/store.js";
import type { Runtime } from "../domain/index.js";
import type { AccountPorts, Usage } from "../ports/index.js";

const tools: Record<Runtime, Tool> = {claude:"claude",codex:"codex",antigravity:"agy"};
const fresh = 60_000;
type AskQuota = (tool: Tool, source: string, identity: string) => Promise<Quota>;

export function nativeAccountPorts(changed: () => void, host: LoginHost = nativeLoginHost(),
    ask: AskQuota = (tool,source,identity) => quota(tool,source,host,undefined,identity)): AccountPorts {
    const answers = new Map<string,Usage>(), asking = new Map<string,Promise<Usage>>();
    const key = (runtime: Runtime, identity: string) => runtime + ":" + identity;
    /** Aliases of one account share its limits, so they share the answer too. */
    function read(runtime: Runtime, source: string, identity: string): Promise<Usage> {
        const name = key(runtime,identity), known = answers.get(name);
        if (known && Date.now() - known.checkedAt < fresh) return Promise.resolve(known);
        const running = asking.get(name) ?? ask(tools[runtime],source,identity).then(({state,windows}) => {
            const usage = {state,windows,checkedAt:Date.now()};
            answers.set(name,usage);
            return usage;
        }).finally(() => asking.delete(name));
        asking.set(name,running);
        return running;
    }
    async function find(runtime: Runtime, source: string) {
        const tool = tools[runtime];
        const renewal = renewsOnHost(tool,source,host) ? "host" as const : "cli" as const;
        if (source === "mac") {
            const login = await readLoginSnapshot(tool,source,host).catch(() => undefined);
            return login && {identity:login.identity,stable:true,renewal};
        }
        const login = profileLogin(tool,source);
        return login && {identity:login.identity,stable:login.stable,renewal};
    }
    return {
        connections:connectionStore,bindings:bindingStore,
        profiles:{list:listProfiles,valid:validateProfileName,create:name => createProfile(name),homeServers:homeMcpServers,dropHomeServers:dropHomeMcpServers},
        logins:{
            sources:runtime => [...(host.platform === "darwin" ? ["mac"] : []),...(runtime === "antigravity" ? [] : listProfiles().filter(name => name !== "mac"))],
            find,
            async usable(account,profile) {
                const tool = tools[account.runtime];
                const shared = account.sources.filter(source => renewsOnHost(tool,source,host));
                if (shared.length && (await readLogin(tool,account.identity,shared,host)).state === "ready") return "host";
                // Its own container renews this one. Another profile must not mount it.
                return account.sources.includes(profile) && !shared.includes(profile) && profileLogin(tool,profile)?.identity === account.identity ? "cli" : undefined;
            },
            routedElsewhere:(runtime,profile) => profile === "default" && sessionPool(tools[runtime],[],{...process.env,CCC_PROFILE:undefined}) !== undefined,
        },
        usage:{
            known:(runtime,_source,identity) => answers.get(key(runtime,identity)),
            read(runtime,source,identity,within) {
                const answer = read(runtime,source,identity);
                if (within === undefined) return answer;
                return new Promise((done,failed) => {
                    const timer = setTimeout(() => done(undefined),within);
                    answer.then(done,failed).finally(() => clearTimeout(timer));
                });
            },
        },
        sessions:{
            active:runtime => accountsInUse(tools[runtime]),
            reserve(runtime,choose) {
                const tool = tools[runtime];
                let lease = reserveIdentity(tool,choose);
                return {
                    // From now on the session's own process counts, also after this server ended.
                    started(pid) {
                        try { const next = leaseAccount(tool,lease.identity,pid); lease.dispose(); lease = next; }
                        catch { /* This server keeps counting it. The session itself is not affected. */ }
                    },
                    release:() => lease.dispose(),
                };
            },
            variables:(profile,{account,usable}) => ({CCC_PROFILE:profile,...(usable === "host" ? {[sessionAccountVariable]:formatSessionAccount({tool:tools[account.runtime],
                identity:account.identity,sources:account.sources.filter(source => renewsOnHost(tools[account.runtime],source,host))})} : {})}),
        },
        digest:value => createHash("sha256").update(value).digest("hex"),
        id:randomUUID,now:Date.now,changed,
        refuse:(code,message,details) => new ServerError(code,message,details),
    };
}
/** A CLI that renews its own login could also have signed in to another account since. */
export const stillSignedIn = (runtime: Runtime, profile: string, identity: string) => profileLogin(tools[runtime],profile)?.identity === identity;
