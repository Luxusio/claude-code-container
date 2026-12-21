import { exhausted } from "../../credentials/domain/index.js";
import { accountsOf, applyChange, chooseAccount, profileOf, resumeRanges, type Account, type Candidate, type Change, type Connections, type Renewal, type Runtime } from "../domain/index.js";
import type { AccountPorts, Usage } from "../ports/index.js";

const runtimes: Runtime[] = ["claude","codex","antigravity"];
const names = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const remembered = 1000;

/** Facts for the user before anything changes. The page turns them into sentences. */
export interface Preview {
    stamp: string;
    effects: {fact: "same-login" | "chooses-connected" | "renewal-host" | "renewal-cli" | "running-stay" | "login-stays" | "own-login-again" | "home-servers-leave" | "home-servers-return" | "own-servers-leave"
        | "own-folders" | "container-replaced" | "folder-created" | "antigravity-separate" | "replaces-login"; values?: string[]}[];
}
export interface AssignRequest { session: string; profile: string; runtime: Runtime; account?: string; resumeOf?: string }
export interface Assignment {
    account: string;
    label: string;
    /** For the process of this session. Contains no credential. */
    env: Record<string, string>;
    started(pid: number): void;
    failed(): void;
}

export function createAccounts(ports: AccountPorts) {
    const {connections,bindings,profiles,logins,usage,sessions,refuse} = ports;

    function known(profile: string) {
        if (!profiles.valid(profile) || !profiles.list().includes(profile)) throw refuse("unknown-profile","Select an existing profile.");
    }
    async function places(account: Account) {
        const found = await Promise.all(account.sources.map(async source => ({source,login:await logins.find(account.runtime,source)})));
        return {matching:found.filter(f => f.login?.identity === account.identity),other:found.some(f => f.login && f.login.identity !== account.identity)};
    }
    async function usageOf(account: Account, within?: number): Promise<Usage | undefined> {
        const {matching} = await places(account);
        return matching.length ? usage.read(account.runtime,matching[0].source,account.identity,within) : undefined;
    }
    async function candidates(accounts: Account[], profile: string, within?: number): Promise<Candidate[]> {
        return Promise.all(accounts.map(async account => {
            const usable = await logins.usable(account,profile);
            const measured = usable && await usageOf(account,within);
            return {account,usable,exhausted:measured && measured.state === "ready" ? exhausted(measured.windows,ports.now()) : undefined};
        }));
    }

    async function list() {
        const state = connections.read(), listed = profiles.list();
        const accounts = await Promise.all(state.accounts.map(async account => {
            const {matching,other} = await places(account);
            const renewal: Renewal | undefined = matching.some(m => m.login!.renewal === "host") ? "host" : matching.length ? "cli" : undefined;
            const measured = matching.length ? usage.known(account.runtime,matching[0].source,account.identity) : undefined;
            return {id:account.id,runtime:account.runtime,alias:account.alias,sources:account.sources,renewal,
                state:matching.length ? "ready" as const : other ? "changed" as const : "login" as const,
                sessions:sessions.active(account.runtime).filter(identity => identity === account.identity).length,
                usage:measured,limit:measured?.state === "ready" ? exhausted(measured.windows,ports.now()) : undefined};
        }));
        const found = (await Promise.all(runtimes.flatMap(runtime => logins.sources(runtime).map(async source => {
            const login = await logins.find(runtime,source);
            if (!login) return [];
            const account = state.accounts.find(a => a.runtime === runtime && a.identity === login.identity);
            return [{runtime,source,stable:login.stable,renewal:login.renewal,account:account?.id,connected:account?.sources.includes(source) ?? false,
                usage:usage.known(runtime,source,login.identity)}];
        })))).flat();
        return {accounts,logins:found,resume:resumeRanges,
            profiles:listed.map(name => ({...profileOf(state,name),connected:runtimes.filter(r => accountsOf(state,name,r).length)}))};
    }
    /** Asks the providers again. Answers younger than a minute are reused. */
    async function refresh() {
        const state = connections.read();
        await Promise.all([...state.accounts.map(account => usageOf(account)),...runtimes.flatMap(runtime => logins.sources(runtime).map(async source => {
            const login = await logins.find(runtime,source);
            if (login) await usage.read(runtime,source,login.identity);
        }))]);
        return list();
    }

    /** Checks a change against the state now. Changes nothing. */
    async function examine(state: Connections, change: Change) {
        const effects: Preview["effects"] = [];
        if (change.kind !== "rename" && change.kind !== "create") known(change.profile);
        let login;
        if (change.kind === "connect") {
            login = logins.sources(change.runtime).includes(change.source) ? await logins.find(change.runtime,change.source) : undefined;
            if (!login) throw refuse("account-login","There is no login at this place. Sign in there first.");
            if (!login.stable) throw refuse("account-unidentified","CCC cannot tell which account this is. Start its CLI once in that profile, then try again.");
            if (login.renewal === "cli" && change.source !== change.profile)
                throw refuse("unsupported","Only its own container can renew this login. It can be used in its own profile only.");
            const same = state.accounts.find(a => a.runtime === change.runtime && a.identity === login!.identity);
            const replaced = state.accounts.find(a => a !== same && a.runtime === change.runtime && a.sources.includes(change.source));
            if (same) effects.push({fact:"same-login",values:[same.alias]});
            if (replaced) effects.push({fact:"replaces-login",values:[replaced.alias]});
            if (!accountsOf(state,change.profile,change.runtime).length) effects.push({fact:"chooses-connected",values:[names[change.runtime]]});
            effects.push({fact:login.renewal === "host" ? "renewal-host" : "renewal-cli"},{fact:"login-stays"},{fact:"running-stay"});
        } else if (change.kind === "disconnect") {
            const account = state.accounts.find(a => a.id === change.account);
            if (!account || !profileOf(state,change.profile).accounts.includes(account.id)) throw refuse("unknown-account","This account is not connected to the profile.");
            if (accountsOf(state,change.profile,account.runtime).length === 1) effects.push({fact:"own-login-again",values:[names[account.runtime]]});
            effects.push({fact:"login-stays"},{fact:"running-stay"});
        } else if (change.kind === "order") {
            if ([...profileOf(state,change.profile).accounts].sort().join() !== [...change.accounts].sort().join()) throw refuse("changed","The connected accounts changed. Check the list again.");
            effects.push({fact:"running-stay"});
        } else if (change.kind === "rename") {
            if (!state.accounts.some(a => a.id === change.account)) throw refuse("unknown-account","This account is not connected.");
        } else if (change.kind === "separate") {
            const servers = profiles.homeServers();
            if (servers.length) effects.push({fact:change.separate ? "home-servers-leave" : "home-servers-return",values:servers});
            // The next start writes the home's list over the profile's own one.
            if (!change.separate) effects.push({fact:"own-servers-leave"});
            effects.push({fact:"own-folders"},{fact:"antigravity-separate"},{fact:"container-replaced"},{fact:"running-stay"});
        } else {
            if (!profiles.valid(change.profile)) throw refuse("invalid","Use up to 64 lowercase letters, digits, dots, hyphens or underscores.");
            if (change.profile === "mac" || profiles.list().includes(change.profile)) throw refuse("conflict","This profile name is already in use.");
            effects.push({fact:"folder-created"},{fact:"antigravity-separate"});
        }
        return {effects,login,stamp:ports.digest(JSON.stringify([change,state,login?.identity,effects]))};
    }
    async function preview(change: Change): Promise<Preview> {
        const {stamp,effects} = await examine(connections.read(),change);
        return {stamp,effects};
    }
    async function apply(change: Change, stamp: string) {
        const now = await examine(connections.read(),change);
        const stale = () => refuse("changed","Something changed since the preview. Check it again.",{effects:now.effects});
        if (now.stamp !== stamp) throw stale();
        const before = JSON.stringify(connections.read());
        const id = ports.id();
        connections.update(state => {
            if (JSON.stringify(state) !== before) throw stale();
            if (change.kind === "create") profiles.create(change.profile);
            if (change.kind === "separate" && change.separate) profiles.dropHomeServers(change.profile);
            applyChange(state,change,now.login && {id,identity:now.login.identity});
        });
        ports.changed();
    }

    const waiting = (choice: {wait: "limit" | "login"; until?: number}) => choice.wait === "login"
        ? refuse("account-login","No connected account of this profile is signed in. Sign in again or choose another account.")
        : refuse("account-limit","The connected accounts of this profile reached their limit.",choice.until === undefined ? undefined : {retryAt:choice.until});

    /** Undefined: nothing is connected, so the CLI uses the profile's own login as before. */
    async function assign(request: AssignRequest): Promise<Assignment | undefined> {
        const {session,profile,runtime} = request;
        const connected = accountsOf(connections.read(),profile,runtime);
        const earlier = request.resumeOf === undefined ? undefined : bindings.read().find(b => b.session === request.resumeOf);
        if (request.account !== undefined && !connected.some(a => a.id === request.account)) throw refuse("unknown-account","This account is not connected to the profile.");
        if (earlier) {
            if (earlier.profile !== profile || earlier.runtime !== runtime) throw refuse("unsupported","A conversation continues only in its own profile and CLI.");
            if (request.account !== undefined && request.account !== earlier.account && !resumeRanges[runtime].otherAccount)
                throw refuse("unsupported","Continuing this conversation with another account was never verified. Start a new session for that account.");
            if (!connected.some(a => a.id === earlier.account)) throw refuse("unknown-account","The account of this conversation is no longer connected to the profile.");
        } else if (request.resumeOf !== undefined && request.account === undefined && connected.length)
            throw refuse("unknown-account","CCC does not know the account of this conversation. Choose an account.");
        if (!connected.length) return undefined;

        // A start does not wait long for usage. Unknown usage is not a limit.
        const options = await candidates(connected,profile,3000);
        let chosen!: Candidate;
        const lease = sessions.reserve(runtime,active => {
            const choice = chooseAccount(options,active,{explicit:request.account,previous:earlier?.account});
            if ("wait" in choice) throw waiting(choice);
            chosen = choice.candidate;
            return chosen.account.identity;
        });
        const {account} = chosen;
        try {
            bindings.update(all => {
                all.push({session,account:account.id,label:account.alias,identity:account.identity,runtime,profile,usable:chosen.usable!});
                all.splice(0,Math.max(0,all.length - remembered));
            });
        } catch (error) { lease.release(); throw error; }
        return {account:account.id,label:account.alias,env:sessions.variables(profile,chosen),started:lease.started,failed() {
            lease.release();
            bindings.update(all => { const i = all.findIndex(b => b.session === session); if (i >= 0) all.splice(i,1); });
        }};
    }
    function binding(session: string) { return bindings.read().find(b => b.session === session); }

    async function capacity(profile: string, runtime: Runtime): Promise<{available: true} | {available: false; reason: "limit" | "login"; retryAt?: number}> {
        known(profile);
        const accounts = accountsOf(connections.read(),profile,runtime);
        if (!accounts.length) {
            // Not managed here: the pool variables or the CLI's own store decide. Do not claim a problem CCC cannot see.
            if (logins.routedElsewhere(runtime,profile) || !logins.sources(runtime).includes(profile)) return {available:true};
            const own = await logins.find(runtime,profile);
            if (!own) return {available:false,reason:"login"};
            const measured = await usage.read(runtime,profile,own.identity), used = measured?.state === "ready" ? exhausted(measured.windows,ports.now()) : undefined;
            return used ? {available:false,reason:"limit",...(used.until === undefined ? {} : {retryAt:used.until})} : {available:true};
        }
        const choice = chooseAccount(await candidates(accounts,profile),sessions.active(runtime),{});
        if ("candidate" in choice) return {available:true};
        return {available:false,reason:choice.wait,...(choice.until === undefined ? {} : {retryAt:choice.until})};
    }
    async function usageById(id: string) {
        const account = connections.read().accounts.find(a => a.id === id);
        return account && usageOf(account);
    }
    return {profiles:profiles.list,list,refresh,usageById,preview,apply,assign,binding,capacity};
}
export type Accounts = ReturnType<typeof createAccounts>;
