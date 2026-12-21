import { exhausted } from "../../credentials/domain/index.js";
import { accountsOf, applyChange, chooseAccount, existing, profileOf, resumeRanges, type Account, type Candidate, type Change, type Connections, type Renewal, type Runtime } from "../domain/index.js";
import type { AccountPorts, FoundLogin, Usage } from "../ports/index.js";

const runtimes: Runtime[] = ["claude","codex","antigravity"];
const names = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const remembered = 1000;
/** Once one account can start, the others get this long to answer. */
const patience = 1500;
/** The host does not try a failed renewal again before this. */
const renewalPause = 30_000;

/** Facts for the user before anything changes. The page turns them into sentences. */
export interface Preview {
    stamp: string;
    effects: {fact: "same-login" | "chooses-connected" | "renewal-host" | "renewal-cli" | "running-stay" | "login-stays" | "login-moves" | "own-login-again" | "home-servers-leave" | "home-servers-return" | "own-servers-leave" | "own-servers-stay"
        | "own-folders" | "container-replaced" | "folder-created" | "antigravity-separate" | "replaces-login"; values?: string[]}[];
}
export interface AssignRequest { session: string; profile: string; runtime: Runtime; account?: string; resumeOf?: string; signIn?: boolean }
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
    /** Removed profiles count no more, whoever removed them. */
    const connected = () => existing(connections.read(),profiles.list());
    const expired = (login: FoundLogin) => login.expiresAt <= ports.now();
    /** A login used up at the last successful lookup stays used up until its reset, also if later lookups fail. */
    function limitOf(measured: Usage | undefined) {
        if (!measured) return undefined;
        return exhausted(measured.state === "ready" ? measured.windows : measured.windows.map(w => w.reset === undefined ? {...w,remaining:100} : w),ports.now());
    }
    async function places(account: Account) {
        const found = await Promise.all(account.sources.map(async source => ({source,login:await logins.find(account.runtime,source)})));
        return {matching:found.flatMap(({source,login}) => login?.identity === account.identity ? [{source,login}] : []),other:found.some(f => f.login && f.login.identity !== account.identity)};
    }
    async function usageOf(account: Account, within?: number): Promise<Usage | undefined> {
        const {matching} = await places(account);
        return matching.length ? usage.read(account.runtime,matching[0].source,account.identity,within) : undefined;
    }
    async function candidate(account: Account, profile: string, within?: number, early?: (found: Candidate) => void): Promise<Candidate> {
        const found: Candidate = {account,...await logins.usable(account,profile)};
        if (!found.usable) return found;
        early?.({...found,exhausted:limitOf(usage.known(account.runtime,account.identity))});
        return {...found,exhausted:limitOf(await usageOf(account,within))};
    }
    /** For the automatic choice. A slow renewal or lookup of one account does not hold up a start with another. */
    async function candidates(accounts: Account[], profile: string, within?: number): Promise<Candidate[]> {
        const settled = new Map<string,Candidate>();
        let enough!: () => void;
        const open = new Promise<void>(done => { enough = done; });
        const all = Promise.all(accounts.map(async account => {
            const found = await candidate(account,profile,within,early => { settled.set(account.id,early); });
            settled.set(account.id,found);
            if (found.usable && !found.exhausted) enough();
        }));
        await Promise.race([all,open.then(() => ports.pause(patience))]);
        return accounts.map(account => settled.get(account.id) ?? {account,notRenewed:true});
    }

    async function list() {
        const state = connected(), listed = profiles.list();
        const active = new Map(runtimes.map(runtime => [runtime,sessions.active(runtime)]));
        const accounts = await Promise.all(state.accounts.map(async account => {
            const {matching,other} = await places(account);
            const renewal: Renewal | undefined = matching.some(m => m.login.renewal === "host") ? "host" : matching.length ? "cli" : undefined;
            const measured = usage.known(account.runtime,account.identity);
            const failedAt = Math.max(...matching.map(m => m.login.failedAt ?? 0));
            return {id:account.id,runtime:account.runtime,alias:account.alias,sources:account.sources,renewal,
                state:matching.some(m => !expired(m.login)) ? "ready" as const : matching.length ? "expired" as const : other ? "changed" as const : "login" as const,
                ...(failedAt > 0 ? {renewalFailedAt:failedAt} : {}),
                sessions:active.get(account.runtime)!.filter(identity => identity === account.identity).length,
                usage:measured,limit:limitOf(measured)};
        }));
        const found = (await Promise.all(runtimes.flatMap(runtime => logins.sources(runtime).map(async source => {
            const place = await logins.find(runtime,source), login = place?.mounted ?? place;
            if (!login) return [];
            const account = state.accounts.find(a => a.runtime === runtime && a.identity === login.identity);
            return [{runtime,source,stable:login.stable,renewal:login.renewal,account:account?.id,connected:!place!.mounted && (account?.sources.includes(source) ?? false),
                usage:usage.known(runtime,login.identity)}];
        })))).flat();
        return {accounts,logins:found,resume:resumeRanges,
            profiles:listed.map(name => ({...profileOf(state,name),connected:runtimes.filter(r => accountsOf(state,name,r).length),
                // The pool variables of the terminal command decide here.
                routed:runtimes.filter(r => !accountsOf(state,name,r).length && logins.routedElsewhere(r,name))}))};
    }
    /** Asks the providers again. Answers younger than a minute are reused. */
    async function refresh() {
        const state = connected();
        await Promise.all([...state.accounts.map(account => usageOf(account)),...runtimes.flatMap(runtime => logins.sources(runtime).map(async source => {
            const place = await logins.find(runtime,source), login = place?.mounted ?? place;
            if (login) await usage.read(runtime,source,login.identity);
        }))]);
        return list();
    }
    /** One row per connected account and per login that is not connected. Reads the same answers as the page. */
    async function usageRows() {
        const {accounts,logins:places} = await refresh();
        const row = (runtime: Runtime, measured: Usage | undefined) => ({runtime,state:measured?.state ?? "login" as const,windows:measured?.windows ?? []});
        return [...accounts.map(a => ({...row(a.runtime,a.usage),profile:a.alias,account:a.id})),...places.filter(l => !l.account).map(l => ({...row(l.runtime,l.usage),profile:l.source}))];
    }
    async function usageById(id: string) {
        const account = connected().accounts.find(a => a.id === id);
        return account && await usageOf(account);
    }
    /** For the dialog of a new session. Asks nobody. */
    async function choices(profile: string, runtime: Runtime) {
        known(profile);
        const {accounts,profiles:all} = await list(), wanted = all.find(p => p.name === profile)!.accounts;
        return wanted.flatMap(id => accounts.filter(a => a.id === id && a.runtime === runtime)).map(({id,alias,state,limit}) => ({id,alias,state,...(limit ? {limit} : {})}));
    }

    /** Checks a change against the state now. Changes nothing. */
    async function examine(state: Connections, change: Change) {
        const effects: Preview["effects"] = [];
        if (change.kind !== "rename" && change.kind !== "create") known(change.profile);
        let login;
        if (change.kind === "connect") {
            const place = logins.sources(change.runtime).includes(change.source) ? await logins.find(change.runtime,change.source) : undefined;
            login = place?.mounted ?? place;
            if (!login) throw refuse("account-login","There is no login at this place. Sign in there first.");
            if (!login.stable) throw refuse("account-unidentified","CCC cannot tell which account this is. Start its CLI once in that profile, then try again.");
            if (login.renewal === "cli" && change.source !== change.profile)
                throw refuse("unsupported","Only its own container can renew this login. It can be used in its own profile only.");
            const same = state.accounts.find(a => a.runtime === change.runtime && a.identity === login!.identity);
            const replaced = state.accounts.find(a => a !== same && a.runtime === change.runtime && a.sources.includes(change.source));
            if (same) effects.push({fact:"same-login",values:[same.alias]});
            if (replaced) effects.push({fact:"replaces-login",values:[replaced.alias]});
            if (!accountsOf(state,change.profile,change.runtime).length) effects.push({fact:"chooses-connected",values:[names[change.runtime]]});
            effects.push({fact:login.renewal === "host" ? "renewal-host" : "renewal-cli"});
            effects.push(change.source !== "mac" && login.renewal === "host" && !login.held ? {fact:"login-moves",values:[change.source]} : {fact:"login-stays"},{fact:"running-stay"});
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
            const home = profiles.homeServers(), {copied,own} = profiles.servers(change.profile);
            const servers = change.separate ? [...new Set([...home,...copied])].sort() : home;
            if (servers.length) effects.push({fact:change.separate ? "home-servers-leave" : "home-servers-return",values:servers});
            if (change.separate && own.length) effects.push({fact:"own-servers-stay",values:own});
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
        const {stamp,effects} = await examine(connected(),change);
        return {stamp,effects};
    }
    async function apply(change: Change, stamp: string) {
        const state = connected(), now = await examine(state,change);
        const stale = () => refuse("changed","Something changed since the preview. Check it again.",{effects:now.effects});
        if (now.stamp !== stamp) throw stale();
        const before = JSON.stringify(state);
        const id = ports.id();
        // Before the state is locked, because this also drops what is left of an earlier profile of that name.
        if (change.kind === "create") profiles.create(change.profile);
        connections.update(saved => {
            const state = Object.assign(saved,existing(saved,profiles.list()));
            if (JSON.stringify(state) !== before) throw stale();
            if (change.kind === "connect") logins.hold(change.runtime,change.source,now.login!.identity);
            if (change.kind === "separate" && change.separate) profiles.dropHomeServers(change.profile);
            applyChange(state,change,now.login && {id,identity:now.login.identity});
        });
        ports.changed();
    }

    function waiting(choice: {wait: "limit" | "login" | "renewal"; until?: number}) {
        if (choice.wait === "login") return refuse("account-login","No connected account of this profile is signed in. Sign in again or choose another account.");
        if (choice.wait === "renewal") return refuse("account-renewal","CCC could not renew the login of the connected account now. Check the network and try again. If it keeps failing, sign in again.",{retryAt:ports.now() + renewalPause});
        return refuse("account-limit","The connected accounts of this profile reached their limit.",choice.until === undefined ? undefined : {retryAt:choice.until});
    }

    /** Undefined: nothing is connected, so the CLI uses the profile's own login as before. */
    async function assign(request: AssignRequest): Promise<Assignment | undefined> {
        const {session,profile,runtime} = request;
        // Which account this will be is not known before the user signed in.
        if (request.signIn) return {account:"",label:"",env:sessions.ownVariables(profile),started() {},failed() {}};
        const usable = accountsOf(connected(),profile,runtime);
        const earlier = request.resumeOf === undefined ? undefined : bindings.read().find(b => b.session === request.resumeOf);
        if (request.account !== undefined && !usable.some(a => a.id === request.account)) throw refuse("unknown-account","This account is not connected to the profile.");
        if (earlier) {
            if (earlier.profile !== profile || earlier.runtime !== runtime) throw refuse("unsupported","A conversation continues only in its own profile and CLI.");
            if (request.account !== undefined && request.account !== earlier.account && !resumeRanges[runtime].otherAccount)
                throw refuse("unsupported","Continuing this conversation with another account was never verified. Start a new session for that account.");
            if (!usable.some(a => a.id === earlier.account)) throw refuse("unknown-account","The account of this conversation is no longer connected to the profile.");
        } else if (request.resumeOf !== undefined && request.account === undefined && usable.length)
            throw refuse("unknown-account","CCC does not know the account of this conversation. Choose an account.");
        if (!usable.length) return undefined;

        // A start does not wait long for usage. Unknown usage is not a limit.
        const fixed = usable.find(a => a.id === (request.account ?? earlier?.account));
        const options = fixed ? [await candidate(fixed,profile,3000)] : await candidates(usable,profile,3000);
        let chosen!: Candidate;
        const lease = sessions.reserve(runtime,session,active => {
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
    /** With the alias the account has now. */
    function binding(session: string) {
        const found = bindings.read().find(b => b.session === session);
        return found && {...found,label:connected().accounts.find(a => a.id === found.account)?.alias ?? found.label};
    }
    /** Counts sessions that a server which ended meanwhile could not count any more. */
    function recount(running: {id: string; pid: number}[]) {
        const known = new Map(bindings.read().map(b => [b.session,b]));
        for (const {id,pid} of running) { const b = known.get(id); if (b) sessions.count(b.runtime,b.identity,pid,id); }
    }
    function ended(session: string) {
        const found = bindings.read().find(b => b.session === session);
        if (found) sessions.ended(found.runtime,session);
    }

    async function capacity(profile: string, runtime: Runtime): Promise<{available: true} | {available: false; reason: "limit" | "login"; retryAt?: number}> {
        known(profile);
        const accounts = accountsOf(connected(),profile,runtime);
        if (!accounts.length) {
            // Not managed here: the pool variables or the CLI's own store decide. Do not claim a problem CCC cannot see.
            if (logins.routedElsewhere(runtime,profile) || !logins.sources(runtime).includes(profile)) return {available:true};
            const own = await logins.find(runtime,profile);
            if (!own) return {available:false,reason:"login"};
            // A login that CCC holds is not used while the profile has a newer one of its own.
            const used = limitOf(await usage.read(runtime,profile,(own.mounted ?? own).identity));
            return used ? {available:false,reason:"limit",...(used.until === undefined ? {} : {retryAt:used.until})} : {available:true};
        }
        const choice = chooseAccount(await candidates(accounts,profile),sessions.active(runtime),{});
        if ("candidate" in choice) return {available:true};
        if (choice.wait === "renewal") return {available:false,reason:"login",retryAt:ports.now() + renewalPause};
        return {available:false,reason:choice.wait,...(choice.until === undefined ? {} : {retryAt:choice.until})};
    }
    return {profiles:profiles.list,list,refresh,choices,usageRows,usageById,preview,apply,assign,binding,recount,ended,capacity};
}
export type Accounts = ReturnType<typeof createAccounts>;
