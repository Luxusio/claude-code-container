import { createHash, randomUUID } from "node:crypto";
import { runtimeFacts } from "../../agent/domain/index.js";
import { accountsInUse, leaseAccount, profileLogin, releaseSession, reserveIdentity } from "../../credentials/adapters/account-routing.js";
import { keptLogin, keptProfiles, mountedLogin, returnOf } from "../../credentials/adapters/kept-login.js";
import { claudeRecord, computerAccount, failedRenewal, giveLogin, isLoginBusy, LoginUnreadable, nativeLoginHost, plainLogin, readLogin, readLoginSnapshot,
    renewsOnHost, takeLogin, type HeldTool, type LoginHost, type Tool } from "../../credentials/adapters/login.js";
import { quota } from "../../credentials/adapters/quota.js";
import { formatSessionAccount, ownLogin, sessionAccountVariable, sessionPool } from "../../credentials/domain/session-account.js";
import type { Quota } from "../../credentials/domain/index.js";
import { createProfile, listProfiles, validateProfileName } from "../../profile.js";
import { ServerError } from "../../server/adapters/errors.js";
import { forgetProfile } from "../adapters/forget.js";
import { dropHomeMcpServers, homeMcpServers, mcpServersOf } from "../adapters/profile-settings.js";
import { bindingStore, connectionStore, conversationStore, reportedUsageStore } from "../adapters/store.js";
import type { Runtime } from "../domain/index.js";
import type { AccountPorts, FoundLogin, Usage } from "../ports/index.js";

const toolOf = (runtime: Runtime): Tool => runtimeFacts[runtime].tool;
const fresh = 60_000, rememberedReports = 100;
const emailOf = ({email}: {email?: string}) => email === undefined ? {} : {email};
/** Claude signs in and renews by itself. CCC neither reads its login nor asks anybody about it. */
const isHeld = (tool: Tool): tool is HeldTool => tool !== "claude";
type AskQuota = (tool: HeldTool, source: string, identity: string, sources: string[]) => Promise<Quota>;

export function nativeAccountPorts(changed: () => void, host: LoginHost = nativeLoginHost(),
    ask: AskQuota = (tool,source,identity,sources) => quota(tool,source,host,undefined,identity,sources)): AccountPorts {
    const answers = new Map<string,Usage>(), asking = new Map<string,Promise<Usage>>();
    const key = (runtime: Runtime, identity: string) => runtime + ":" + identity;
    /** Aliases of one account share its limits, so they share the answer too. */
    function read(runtime: Runtime, sources: string[], identity: string): Promise<Usage> {
        const tool = toolOf(runtime), name = key(runtime,identity), known = answers.get(name);
        if (!isHeld(tool)) return Promise.resolve(reported(identity));
        if (known?.checkedAt !== undefined && Date.now() - known.checkedAt < fresh) return Promise.resolve(known);
        const running = asking.get(name) ?? ask(tool,sources[0],identity,sources).then(({state,windows}) => {
            const at = Date.now(), last = answers.get(name);
            // A failed lookup says nothing about the limit. What was measured before stays valid until its reset.
            const usage: Usage = state === "ready" || !last?.measuredAt ? {state,windows,checkedAt:at,...(state === "ready" ? {measuredAt:at} : {})}
                : {state,windows:last.windows,checkedAt:at,measuredAt:last.measuredAt};
            answers.set(name,usage);
            return usage;
        }).finally(() => asking.delete(name));
        asking.set(name,running);
        return running;
    }
    /** What Claude said last about this account. A window that was reset since says nothing any more. */
    function reported(identity: string): Usage {
        const last = reportedUsageStore.read()[identity], windows = last?.windows.filter(w => w.reset === undefined || w.reset > Date.now()) ?? [];
        return windows.length ? {state:"ready",windows,checkedAt:last.at,measuredAt:last.at} : {state:"waiting",windows:[]};
    }
    const known = (runtime: Runtime, identity: string) => isHeld(toolOf(runtime)) ? answers.get(key(runtime,identity)) : reported(identity);
    async function find(runtime: Runtime, source: string): Promise<FoundLogin | undefined | "unread"> {
        const tool = toolOf(runtime);
        const renewal = renewsOnHost(tool,source,host) ? "host" as const : "cli" as const;
        const described = (login: {identity: string; expiresAt?: number; email?: string}): FoundLogin => {
            const {expiresAt} = login, failedAt = expiresAt === undefined ? undefined : failedRenewal(tool,source,{...login,expiresAt});
            return {identity:login.identity,...(expiresAt === undefined ? {} : {expiresAt}),stable:true,renewal,...emailOf(login),...(failedAt === undefined ? {} : {failedAt})};
        };
        if (source === "mac" && !isHeld(tool)) {
            const record = claudeRecord(host);
            return record && described(record);
        }
        if (source === "mac" && isHeld(tool)) {
            try { return described(await readLoginSnapshot(tool,source,host)); }
            catch (error) { return error instanceof LoginUnreadable ? "unread" : undefined; }
        }
        const kept = tool === "codex" ? keptLogin(source) : undefined;
        if (kept) {
            const mounted = mountedLogin(source);
            return {...described(kept),held:returnOf(source),...(mounted ? {mounted:{identity:mounted.identity,expiresAt:mounted.expiresAt,stable:true,renewal,...emailOf(mounted)}} : {})};
        }
        const login = profileLogin(tool,source);
        return login && {...described(login),stable:login.stable};
    }
    function create(name: string) {
        try { forgetProfile(name); }
        catch (error) {
            if (!isLoginBusy(error)) throw error;
            throw new ServerError("account-renewal","CCC is renewing the login of an earlier profile of this name now. Try again in a moment.");
        }
        createProfile(name);
    }
    /** Containers never see these. */
    const onHost = (tool: Tool, source: string, identity: string) => renewsOnHost(tool,source,host) || (tool === "codex" && source !== "mac" && keptLogin(source)?.identity === identity);
    return {
        connections:connectionStore,bindings:bindingStore,conversations:conversationStore,
        profiles:{list:listProfiles,valid:validateProfileName,create,homeServers:homeMcpServers,servers:mcpServersOf,dropHomeServers:dropHomeMcpServers},
        logins:{
            sources:runtime => [...(host.platform === "darwin" ? ["mac"] : []),...(runtime === "antigravity" ? [] : listProfiles().filter(name => name !== "mac"))],
            find,
            async usable(account,profile) {
                const tool = toolOf(account.runtime);
                if (!isHeld(tool)) {
                    // Claude in the container uses the login of the profile itself, whoever that is.
                    const own = profileLogin(tool,profile);
                    if (own?.stable && own.identity === account.identity) return {usable:"cli"};
                    return {reason:own?.stable ? "changed" : "login"};
                }
                const shared = account.sources.filter(source => onHost(tool,source,account.identity));
                // Connected before Codex was installed here, or after `codex logout` and a new sign-in.
                for (const source of shared) if (source !== "mac" && !keptLogin(source) && mountedLogin(source)?.identity === account.identity)
                    try { takeLogin(source,account.identity); } catch { /* It is used as it is. */ }
                const login = shared.length ? await readLogin(tool,account.identity,shared,host) : undefined;
                if (login?.state === "ready") return {usable:"host"};
                // Its own container renews this one. Another profile must not mount it.
                if (account.sources.includes(profile) && !shared.includes(profile) && profileLogin(tool,profile)?.identity === account.identity) return {usable:"cli"};
                if (login?.state === "unreadable") return {reason:"unread"};
                if (login?.state === "expired" && login.renewal) return {reason:"renewal"};
                const other = (source: string) => {
                    const found = shared.includes(source) ? undefined : profileLogin(tool,source);
                    return found !== undefined && found.identity !== account.identity;
                };
                return {reason:login?.state === "changed" || account.sources.some(other) ? "changed" : "login"};
            },
            hold(runtime,source,identity) {
                if (runtime !== "codex" || source === "mac" || !renewsOnHost("codex",source,host)) return;
                if (keptLogin(source)?.identity === identity && !mountedLogin(source)) return;
                try { takeLogin(source,identity); }
                catch (error) {
                    if (isLoginBusy(error)) throw new ServerError("account-renewal","CCC is renewing the login it holds for this profile now. Try again in a moment.");
                    throw new ServerError("account-login","CCC could not take over this login. Sign in again in that profile, then try once more.");
                }
            },
            giveBack(runtime,source) {
                if (runtime !== "codex" || source === "mac") return;
                try { giveLogin(source); }
                catch (error) {
                    if (isLoginBusy(error)) throw new ServerError("account-renewal","CCC is renewing this login now. Try again in a moment.");
                    throw error;
                }
            },
            held:keptProfiles,
            async freshen(profile) { await plainLogin(profile,undefined,[],host).catch(() => undefined); },
            own(runtime,profile) {
                if (profile === undefined) return computerAccount(toolOf(runtime),host);
                const login = profileLogin(toolOf(runtime),profile);
                return login?.stable ? login.identity : undefined;
            },
            routedElsewhere:(runtime,profile) => profile === "default" && sessionPool(toolOf(runtime),[],{...process.env,CCC_PROFILE:undefined}) !== undefined,
        },
        usage:{
            known,
            report(identity,windows) {
                const at = Date.now(), last = reportedUsageStore.read()[identity];
                // Claude repeats itself after every answer.
                if (last && at - last.at < fresh && JSON.stringify(last.windows) === JSON.stringify(windows)) return false;
                reportedUsageStore.update(all => {
                    all[identity] = {windows,at};
                    const oldest = Object.entries(all).sort(([,a],[,b]) => b.at - a.at).slice(rememberedReports);
                    for (const [id] of oldest) delete all[id];
                });
                return true;
            },
            read(runtime,sources,identity,within) {
                const answer = read(runtime,sources,identity);
                if (within === undefined) return answer;
                return new Promise((done,failed) => {
                    const timer = setTimeout(() => done(known(runtime,identity)),within);
                    answer.then(done,failed).finally(() => clearTimeout(timer));
                });
            },
        },
        sessions:{
            active:runtime => accountsInUse(toolOf(runtime)),
            count(runtime,identity,pid,session) { leaseAccount(toolOf(runtime),identity,pid,session); },
            ended(runtime,session) { releaseSession(toolOf(runtime),session); },
            reserve(runtime,session,choose) {
                const tool = toolOf(runtime);
                let lease = reserveIdentity(tool,choose);
                return {
                    // From now on the session's own process counts, also after this server ended.
                    started(pid) {
                        try { const next = leaseAccount(tool,lease.identity,pid,session); lease.dispose(); lease = next; }
                        catch { /* This server keeps counting it. The session itself is not affected. */ }
                    },
                    release:() => lease.dispose(),
                };
            },
            variables(profile,{account,usable}) {
                const tool = toolOf(account.runtime);
                return {CCC_PROFILE:profile,...(usable === "host" && isHeld(tool) ? {[sessionAccountVariable]:formatSessionAccount({
                    tool,identity:account.identity,sources:account.sources.filter(source => onHost(tool,source,account.identity))})} : {})};
            },
            ownVariables:profile => ({CCC_PROFILE:profile,[sessionAccountVariable]:ownLogin}),
        },
        digest:value => createHash("sha256").update(value).digest("hex"),
        id:randomUUID,now:() => Date.now(),changed,
        pause:milliseconds => new Promise(done => { setTimeout(done,milliseconds).unref(); }),
        refuse:(code,message,details) => new ServerError(code,message,details),
    };
}
/** A CLI that renews its own login could also have signed in to another account since. */
export const stillSignedIn = (runtime: Runtime, profile: string, identity: string) => profileLogin(toolOf(runtime),profile)?.identity === identity;
