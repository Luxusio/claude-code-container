import { exhausted } from "../../credentials/domain/index.js";
import { accountOf, applyChange, existing, oneLoginEach, placesOf, profileOf, type Account, type Blocked, type Change, type Connections, type Runtime } from "../domain/index.js";
import type { AccountPorts, FoundLogin, Usage } from "../ports/index.js";

const runtimes: Runtime[] = ["claude","codex","antigravity"];
const names = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const remembered = 1000;

/** Facts for the user before anything changes. The page turns them into sentences. */
export interface Preview {
    stamp: string;
    effects: {fact: "same-login" | "replaces-login" | "running-stay" | "login-stays" | "own-login-again" | "home-servers-leave" | "home-servers-return" | "own-servers-stay"
        | "own-folders" | "container-replaced" | "folder-created" | "antigravity-separate"; values?: string[]}[];
}
export interface AssignRequest { session: string; profile: string; runtime: Runtime; account?: string; resumeOf?: string; signIn?: boolean }
/** Whose login a session uses: that of a profile in Docker, or without one that of this computer. */
export interface LoginPlace { profile?: string; runtime: Runtime }
export interface Assignment {
    account: string;
    label: string;
    /** For the process of this session. Contains no credential. */
    env: Record<string, string>;
    /** The session never began. */
    failed(): void;
}

/** One login, or all of one Claude account, which says itself whose login it is. */
export interface RealAccount {
    /** For the list only. It can change when a login goes. */
    key: string;
    runtime: Runtime;
    email?: string;
    /** Set if a profile is connected with it. */
    account?: string;
    /** "mac" for this computer, or profile names. */
    places: string[];
    /** False until Claude has recorded whose login it is. Two such logins are never taken for one account. */
    identified: boolean;
    usage: Usage;
}

export function createAccounts(ports: AccountPorts) {
    const {connections,bindings,conversations,profiles,logins,usage,refuse} = ports;

    const profileNames = () => profiles.list().filter(name => name !== "mac");
    function known(profile: string) {
        if (!profiles.valid(profile) || !profileNames().includes(profile)) throw refuse("unknown-profile","Select an existing profile.");
    }
    /** Whose Claude login this is. The others tell nobody, so there is nothing to compare. */
    function claudeAccount(runtime: Runtime, profile?: string): string | undefined {
        const login = runtime === "claude" ? logins.find(runtime,profile) : undefined;
        return login?.stable ? login.identity : undefined;
    }
    const oneEach = (state: Connections) => oneLoginEach(state,(runtime,profile) => runtime === "claude" ? claudeAccount(runtime,profile) : logins.placeOf(runtime,profile));
    /** Removed profiles count no more, whoever removed them. */
    const connected = () => existing(oneEach(connections.read()),profileNames());
    /** A login that was used up stays so until its reset. */
    function limitOf(measured: Usage): Blocked | undefined {
        const used = exhausted(measured.windows,ports.now(),measured.checkedAt);
        return used && {reason:"limit",...(used.until === undefined ? {} : {retryAt:used.until})};
    }
    /** Why this profile cannot start a session now. `account`: the one that is connected to it. */
    function blockedAt(runtime: Runtime, profile: string, account?: Account): Blocked | undefined {
        const login = logins.find(runtime,profile);
        // Nobody confirmed that Antigravity always keeps its login where CCC looks, so its CLI says itself what is missing.
        if (!login && !account && (runtime === "antigravity" || logins.needsNone(runtime,profile))) return undefined;
        if (!login || (account && !login.stable)) return {reason:"login"};
        if (account && login.identity !== account.identity) return {reason:"changed"};
        return limitOf(usage.known(runtime,login.identity));
    }
    function blockedAnywhere(state: Connections, account: Account): Blocked | undefined {
        const all = placesOf(state,account).map(profile => blockedAt(account.runtime,profile,account));
        if (all.includes(undefined)) return undefined;
        return all.find(b => b?.reason === "limit") ?? all.find(b => b?.reason === "changed") ?? all[0];
    }

    /** Every login on this computer. */
    function places() {
        const all = ["mac",...profileNames()];
        return runtimes.flatMap(runtime => all.flatMap(source => {
            const login = logins.find(runtime,source === "mac" ? undefined : source);
            return login ? [{runtime,source,login}] : [];
        }));
    }
    function list() {
        const state = connected();
        const usageFor = (runtime: Runtime, identity: string, blocked?: Blocked) => {
            const measured = usage.known(runtime,identity);
            return blocked?.reason === "login" || blocked?.reason === "changed" ? {...measured,state:"login" as const} : measured;
        };
        const blockedBy = new Map<string,Blocked | undefined>();
        const accounts = state.accounts.map(account => {
            const blocked = blockedAnywhere(state,account);
            blockedBy.set(account.id,blocked);
            return {id:account.id,runtime:account.runtime,alias:account.alias,places:placesOf(state,account),...(blocked ? {blocked} : {}),usage:usageFor(account.runtime,account.identity,blocked)};
        });
        const real = new Map<string,RealAccount>();
        const nameOf = (runtime: Runtime, identity: string) => runtime + ":" + identity;
        for (const {id,runtime,identity} of state.accounts) real.set(nameOf(runtime,identity),
            {key:id,runtime,account:id,places:[],identified:true,usage:usageFor(runtime,identity,blockedBy.get(id))});
        const found = places().map(({runtime,source,login}: {runtime: Runtime; source: string; login: FoundLogin}) => {
            const name = nameOf(runtime,login.identity), measured = usage.known(runtime,login.identity);
            if (!real.has(name)) real.set(name,{key:runtime + ":" + source,runtime,places:[],identified:login.stable,usage:measured});
            const of = real.get(name)!, account = state.accounts.find(a => a.runtime === runtime && a.identity === login.identity);
            of.places.push(source);
            of.email ??= login.email;
            return {runtime,source,stable:login.stable,account:account?.id,connected:source !== "mac" && account !== undefined && profileOf(state,source).accounts.includes(account.id),
                ...(login.email === undefined ? {} : {email:login.email}),usage:measured};
        });
        return {accounts,logins:found,real:[...real.values()],
            profiles:profileNames().map(name => {
                const connected = runtimes.filter(r => accountOf(state,name,r));
                // An account that another profile can use may still be refused in this one.
                const blocked = connected.flatMap(r => { const why = blockedAt(r,name,accountOf(state,name,r)); return why ? [[r,why] as const] : []; });
                return {...profileOf(state,name),connected,...(blocked.length ? {blocked:Object.fromEntries(blocked) as Partial<Record<Runtime,Blocked>>} : {})};
            })};
    }
    /** One row per account, connected or not. Reads the same answers as the page. */
    function usageRows() {
        const {accounts,real} = list();
        // What the places say now comes before the last report: a login can be gone since then.
        const rows = accounts.map(({runtime,usage: measured,blocked,alias,id}) => ({runtime,state:blocked?.reason === "login" || blocked?.reason === "changed" ? "login" as const : measured.state,
            windows:measured.windows,profile:alias,account:id,...(blocked ? {blocked} : {})}));
        const others = real.filter(r => !r.account).map(({runtime,usage: measured,places: [profile]}) => ({runtime,state:measured.state,windows:measured.windows,profile}));
        return [...rows,...others];
    }
    function usageById(id: string) {
        const account = connected().accounts.find(a => a.id === id);
        return account && usage.known(account.runtime,account.identity);
    }
    /** Checks a change against the state now. Changes nothing. */
    function examine(state: Connections, change: Change) {
        const effects: Preview["effects"] = [];
        if (change.kind !== "rename" && change.kind !== "create") known(change.profile);
        let login: FoundLogin | undefined;
        if (change.kind === "connect") {
            login = logins.find(change.runtime,change.profile);
            if (!login) throw refuse("account-login","Nobody is signed in in this profile. Sign in there first.");
            if (!login.stable) throw refuse("account-unidentified","CCC cannot tell which account this is. Start its CLI once in that profile, then try again.");
            const same = state.accounts.find(a => a.runtime === change.runtime && a.identity === login!.identity), before = accountOf(state,change.profile,change.runtime);
            if (same) effects.push({fact:"same-login",values:[same.alias]});
            if (before && before !== same) effects.push({fact:"replaces-login",values:[before.alias]});
            effects.push({fact:"login-stays"},{fact:"running-stay"});
        } else if (change.kind === "disconnect") {
            const account = state.accounts.find(a => a.id === change.account);
            if (!account || !profileOf(state,change.profile).accounts.includes(account.id)) throw refuse("unknown-account","This account is not connected to the profile.");
            effects.push({fact:"own-login-again",values:[names[account.runtime]]},{fact:"login-stays"},{fact:"running-stay"});
        } else if (change.kind === "rename") {
            if (!state.accounts.some(a => a.id === change.account)) throw refuse("unknown-account","This account is not connected.");
        } else if (change.kind === "separate") {
            const home = profiles.homeServers(), {copied,own} = profiles.servers(change.profile);
            const servers = change.separate ? [...new Set([...home,...copied])].sort() : home;
            if (servers.length) effects.push({fact:change.separate ? "home-servers-leave" : "home-servers-return",values:servers});
            if (own.length) effects.push({fact:"own-servers-stay",values:own});
            effects.push({fact:"own-folders"},...(change.separate ? [{fact:"antigravity-separate" as const}] : []),{fact:"container-replaced"},{fact:"running-stay"});
        } else {
            if (!profiles.valid(change.profile)) throw refuse("invalid-name","Use up to 64 lowercase letters, digits, dots, hyphens or underscores, not ending with a dot and not a Windows reserved name.");
            if (change.profile === "mac" || profiles.list().includes(change.profile)) throw refuse("name-taken","This profile name is already in use.");
            effects.push({fact:"folder-created"},{fact:"antigravity-separate"});
        }
        return {effects,login,stamp:ports.digest(JSON.stringify([change,state,login?.identity,effects]))};
    }
    function preview(change: Change): Preview {
        const {stamp,effects} = examine(connected(),change);
        return {stamp,effects};
    }
    function apply(change: Change, stamp: string) {
        const state = connected(), now = examine(state,change);
        const stale = () => refuse("changed","Something changed since the preview. Check it again.",{effects:now.effects});
        if (now.stamp !== stamp) throw stale();
        const before = JSON.stringify(state), id = ports.id();
        // Before the state is locked, because this also drops what is left of an earlier profile of that name. From here on nothing refuses:
        // a new profile without its record would share the settings of the home folder. Nothing else in the state matters to it.
        if (change.kind === "create") {
            try { profiles.create(change.profile); }
            catch (error) {
                if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw refuse("name-taken","This profile name is already in use.");
                throw error;
            }
        }
        connections.update(saved => {
            if (change.kind !== "create" && JSON.stringify(existing(oneEach(saved),profileNames())) !== before) throw stale();
            if (change.kind === "separate" && change.separate) profiles.dropHomeServers(change.profile);
            // A profile without a folder keeps its connections here. The folder can be on a disk that is not connected, and only
            // removing the profile says that it is gone.
            Object.assign(saved,oneEach(saved));
            applyChange(saved,change,now.login && {id,identity:now.login.identity});
        });
        ports.changed();
    }

    function refusalOf({reason,...details}: Blocked) {
        switch (reason) {
            case "login": return refuse("account-login","Nobody is signed in with the connected account of this profile. Sign in again.");
            case "changed": return refuse("account-changed","Another account is signed in in this profile than the connected one."
                + " Sign in with the connected account again.");
            case "limit": return refuse("account-limit","The account of this profile reached its limit.",details);
        }
    }
    /** Refuses a conversation that the login of this profile cannot continue. */
    function checkConversation({runtime,profile,resumeOf}: AssignRequest, account: Account | undefined) {
        if (resumeOf === undefined) return;
        const earlier = bindings.read().find(b => b.session === resumeOf);
        if (earlier && (earlier.profile !== profile || earlier.runtime !== runtime)) throw refuse("unsupported","A conversation continues only in its own profile and CLI.");
        if (runtime === "antigravity" && earlier?.usable === "host")
            throw refuse("conversation-gone","An earlier version of CCC kept this conversation in the container. It cannot be continued.");
        if (runtime !== "claude") return;
        // The conversation decides, not the session. Without a report only the account of the session is known.
        const talk = lastTalk(resumeOf), identity = talk ? talk.identity : earlier?.identity;
        // Nobody signed in, then or now, so there is no account to mix up. An API key, for example.
        if (!account && identity === undefined && !logins.find(runtime,profile)) return;
        if (identity === undefined && (account || talk)) throw refuse("conversation-account","CCC does not know which account began this conversation.");
        if (account && account.identity !== identity) throw refuse("unknown-account","The account of this conversation is no longer connected to the profile.");
        if (!account && talk && claudeAccount(runtime,profile) !== identity) throw refuse("other-account","This profile now uses another login than this conversation, or CCC cannot tell.");
    }

    /** Undefined: nothing is connected, so CCC checks nothing and the CLI says itself what is wrong with its login. */
    function assign(request: AssignRequest): Assignment | undefined {
        const {session,profile,runtime} = request, env = {CCC_PROFILE:profile};
        // Which account this will be is not known before the user signed in.
        if (request.signIn) {
            const place = logins.placeOf(runtime,profile);
            if (place) usage.forget(place);
            return {account:"",label:"",env,failed() {}};
        }
        const account = accountOf(connected(),profile,runtime);
        checkConversation(request,account);
        if (request.account !== undefined && request.account !== account?.id) throw refuse("unknown-account","This account is not connected to the profile.");
        if (!account) return undefined;
        const blocked = blockedAt(runtime,profile,account);
        // A user who names the account may know better than its last report.
        if (blocked && !(blocked.reason === "limit" && request.account)) throw refusalOf(blocked);
        bindings.update(all => {
            all.push({session,account:account.id,label:account.alias,identity:account.identity,runtime,profile});
            all.splice(0,Math.max(0,all.length - remembered));
        });
        return {account:account.id,label:account.alias,env,failed() {
            bindings.update(all => { const i = all.findIndex(b => b.session === session); if (i >= 0) all.splice(i,1); });
        }};
    }
    /** For a session directly on this computer, where the CLI uses the computer's login. Refuses if that is not the account of the conversation any more.
     *  Without a known account, for example with an API key, there is nothing to compare. */
    function checkComputer(resumeOf: string, runtime: Runtime) {
        const identity = runtime === "claude" ? lastTalk(resumeOf)?.identity : undefined;
        if (identity !== undefined && claudeAccount(runtime) !== identity) throw refuse("other-account","This computer now uses another login than this conversation, or CCC cannot tell.");
    }
    /** With the alias the account has now. Undefined unless the session really uses it: its user can have signed in to another account since. */
    function binding(session: string) {
        const found = bindings.read().find(b => b.session === session);
        if (!found || (found.runtime === "claude" && logins.find("claude",found.profile)?.identity !== found.identity)) return undefined;
        const account = connected().accounts.find(a => a.id === found.account);
        return {...found,label:account?.alias ?? found.label};
    }
    const lastTalk = (session: string) => conversations.read().filter(c => c.session === session).at(-1);
    /** A CLI reported its conversation. It belongs to the account that had it first, also if another one opened it inside its CLI. */
    function conversation(session: string, id: string, place?: LoginPlace) {
        const last = lastTalk(session), same = last?.conversation === id;
        if (same && last.identity !== undefined) return;
        const own = bindings.read().find(b => b.session === session) ?? place, identity = own && claudeAccount(own.runtime,own.profile);
        if (same && identity === undefined) return;
        conversations.update(all => {
            // A CLI can record its account after the first prompt. Once another session has shown the conversation, it could be the account of that one.
            const shown = all.filter(c => c.conversation === id), owner = shown[0]?.identity ?? (shown.every(c => c.session === session) ? identity : undefined);
            if (owner !== undefined) for (const c of shown) c.identity = owner;
            if (same) return;
            const mine = all.filter(c => c.session === session);
            // One session cannot push the others out of the list.
            if (mine.length >= 20) all.splice(all.indexOf(mine[0]),1);
            all.push({session,conversation:id,...(owner === undefined ? {} : {identity:owner})});
            all.splice(0,Math.max(0,all.length - remembered));
        });
    }
    /** A CLI told in a session what is left of its account. */
    function reported({profile,runtime}: LoginPlace, windows: Usage["windows"], email?: string) {
        const login = logins.find(runtime,profile);
        const identity = login?.stable ? login.identity
            : runtime === "antigravity" && profile === undefined ? logins.placeOf(runtime) : undefined;
        if (identity && usage.report(identity,windows,email)) ports.changed();
    }
    /** For a session without a connected account. Undefined if CCC cannot tell whose login it uses. */
    function usageAt({profile,runtime}: LoginPlace) {
        const login = logins.find(runtime,profile);
        return login?.stable ? {label:login.email ?? names[runtime],...usage.known(runtime,login.identity)} : undefined;
    }
    const conversationsOf = (sessions: string[]) => new Map(conversations.read().filter(c => sessions.includes(c.session)).map(c => [c.session,c.conversation]));

    function capacity(profile: string, runtime: Runtime): {available: true} | ({available: false} & Blocked) {
        known(profile);
        const blocked = blockedAt(runtime,profile,accountOf(connected(),profile,runtime));
        return blocked ? {available:false,...blocked} : {available:true};
    }
    return {profiles:profileNames,list,usageRows,usageById,preview,apply,assign,checkComputer,binding,conversation,conversationsOf,reported,usageAt,capacity,returnEarlier:logins.returnEarlier};
}
export type Accounts = ReturnType<typeof createAccounts>;
