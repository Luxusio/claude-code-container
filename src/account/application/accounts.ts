import { exhausted } from "../../credentials/domain/index.js";
import { accountsOf, applyChange, canPass, chooseAccount, existing, placesOf, profileOf, resumeRanges, unusedSources, type Account, type Blocked, type Candidate, type Change, type Connections, type Renewal, type Runtime, type UsableCandidate } from "../domain/index.js";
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
    effects: {fact: "same-login" | "chooses-connected" | "renewal-host" | "renewal-cli" | "running-stay" | "login-stays" | "login-moves" | "login-copy" | "login-back" | "login-returns" | "login-newer" | "login-waits" | "login-dropped" | "own-login-again" | "home-servers-leave" | "home-servers-return" | "own-servers-leave" | "own-servers-stay"
        | "own-folders" | "container-replaced" | "folder-created" | "antigravity-separate" | "replaces-login"; values?: string[]}[];
}
export interface AssignRequest { session: string; profile: string; runtime: Runtime; account?: string; resumeOf?: string; signIn?: boolean }
/** Whose login a session uses: that of a profile in Docker, or without one that of this computer. */
export interface LoginPlace { profile?: string; runtime: Runtime }
export interface Assignment {
    account: string;
    label: string;
    /** For the process of this session. Contains no credential. */
    env: Record<string, string>;
    started(pid: number): void;
    failed(): void;
}

/** One account at a provider, however many places on this computer hold a login of it. */
export interface RealAccount {
    /** For the list only. It can change when a login goes. */
    key: string;
    runtime: Runtime;
    email?: string;
    /** Set if a profile is connected with it. */
    account?: string;
    /** "mac" or profile names. */
    places: string[];
    /** False until a CLI has recorded whose login it is. Two such logins are never taken for one account, unless one is a copy. */
    identified: boolean;
    /** Every login of it has expired, and renewing failed. */
    renewalFailedAt?: number;
    usage?: Usage;
}

export function createAccounts(ports: AccountPorts) {
    const {connections,bindings,conversations,profiles,logins,usage,sessions,refuse} = ports;

    function known(profile: string) {
        if (!profiles.valid(profile) || !profiles.list().includes(profile)) throw refuse("unknown-profile","Select an existing profile.");
    }
    /** Removed profiles count no more, whoever removed them. */
    const connected = () => existing(connections.read(),profiles.list());
    const expired = (login: FoundLogin) => login.expiresAt !== undefined && login.expiresAt <= ports.now();
    /** A login used up at the last successful lookup stays used up until its reset, also if later lookups fail. */
    function limitOf(measured: Usage | undefined): Blocked | undefined {
        if (!measured) return undefined;
        const used = exhausted(measured.state === "ready" ? measured.windows
            : measured.windows.map(w => w.reset === undefined ? {...w,remaining:100} : w),ports.now());
        return used && {reason:"limit",...(used.until === undefined ? {} : {retryAt:used.until})};
    }
    /** Profiles that this account takes its login from, but whose folder is missing now. It can come back, so nobody knows about the login there. */
    function missingSources(account: Account) {
        const names = profiles.list(), state = connections.read(), saved = state.accounts.find(a => a.id === account.id);
        return (saved ? placesOf(state,saved) : []).filter(source => source !== "mac" && !names.includes(source));
    }
    async function places(account: Account) {
        const missing = missingSources(account);
        const found = await Promise.all(account.sources.map(async source => ({source,login:await logins.find(account.runtime,source)})));
        const read = found.flatMap(({source,login}) => login && login !== "unread" ? [{source,login}] : []);
        const matching = read.filter(f => f.login.identity === account.identity);
        const elsewhere = found.some(f => f.login === "unread") ? "unread" as const : read.length ? "changed" as const : "login" as const;
        // Only a place that answered can say that nobody is signed in there.
        return {matching,absent:matching.length ? undefined : absent(elsewhere,missing)};
    }
    /** A missing folder can hold the login that no other place has. */
    const absent = (reason: "login" | "changed" | "unread", missing: string[]): Blocked => missing.length ? {reason:"missing",profiles:missing} : {reason};
    /** What is known about a login that is there, without trying anything. */
    function heldUp(matching: FoundLogin[], measured: Usage | undefined): Blocked | undefined {
        if (matching.every(expired) && matching.some(login => login.failedAt !== undefined)) return {reason:"renewal"};
        return limitOf(measured);
    }
    async function usageOf(account: Account, within?: number): Promise<Usage | undefined> {
        const {matching} = await places(account);
        return matching.length ? usage.read(account.runtime,matching.map(m => m.source),account.identity,within) : undefined;
    }
    async function candidate(account: Account, profile: string, within?: number, early?: (found: Candidate) => void): Promise<Candidate> {
        const found = await logins.usable(account,profile);
        if (!found.usable) return {account,blocked:found.reason === "renewal" ? {reason:"renewal"}
            // Another profile cannot lend its Claude login, whether its folder is there or not.
            : account.runtime === "claude" ? {reason:found.reason} : absent(found.reason,missingSources(account))};
        const {usable} = found, facts = (blocked: Blocked | undefined): Candidate => ({account,usable,...(blocked ? {blocked} : {})});
        early?.(facts(limitOf(usage.known(account.runtime,account.identity))));
        return facts(limitOf(await usageOf(account,within)));
    }
    /** For the automatic choice. A slow renewal or lookup of one account does not hold up a start with another. */
    async function candidates(accounts: Account[], profile: string, within?: number): Promise<Candidate[]> {
        const settled = new Map<string,Candidate>();
        let enough!: () => void;
        const open = new Promise<void>(done => { enough = done; });
        const all = Promise.all(accounts.map(async account => {
            const found = await candidate(account,profile,within,early => { settled.set(account.id,early); });
            settled.set(account.id,found);
            if (!found.blocked) enough();
        }));
        await Promise.race([all,open.then(() => ports.pause(patience))]);
        return accounts.map(account => settled.get(account.id) ?? {account,blocked:{reason:"renewal"}});
    }

    async function list() {
        const state = connected(), listed = profiles.list();
        const active = new Map(runtimes.map(runtime => [runtime,sessions.active(runtime)]));
        const accounts = await Promise.all(state.accounts.map(async account => {
            const {matching,absent} = await places(account);
            const renewal: Renewal | undefined = matching.some(m => m.login.renewal === "host") ? "host" : matching.length ? "cli" : undefined;
            const measured = usage.known(account.runtime,account.identity);
            const failedAt = Math.max(...matching.map(m => m.login.failedAt ?? 0));
            const blocked = absent ?? heldUp(matching.map(m => m.login),measured);
            return {id:account.id,runtime:account.runtime,alias:account.alias,sources:account.sources,renewal,
                ...(blocked ? {blocked} : {}),
                // The next start renews it, or says why it cannot.
                ...(matching.length && matching.every(m => expired(m.login)) ? {expired:true} : {}),
                ...(failedAt > 0 ? {renewalFailedAt:failedAt} : {}),
                sessions:active.get(account.runtime)!.filter(identity => identity === account.identity).length,
                usage:measured};
        }));
        const real = new Map<string,{of: RealAccount; logins: FoundLogin[]}>();
        for (const {id,runtime,identity} of state.accounts) real.set(runtime + ":" + identity,{logins:[],
            of:{key:id,runtime,account:id,places:[],identified:true,usage:usage.known(runtime,identity)}});
        const found = (await Promise.all(runtimes.flatMap(runtime => logins.sources(runtime).map(async source => {
            const place = await logins.find(runtime,source);
            if (!place || place === "unread") return [];
            const login = place.mounted ?? place;
            const account = state.accounts.find(a => a.runtime === runtime && a.identity === login.identity);
            return [{runtime,source,login,shown:{runtime,source,stable:login.stable,renewal:login.renewal,...(expired(login) ? {expired:true} : {}),
                ...(login.failedAt ? {renewalFailedAt:login.failedAt} : {}),account:account?.id,
                connected:!place.mounted && (account?.sources.includes(source) ?? false),
                ...(login.email === undefined ? {} : {email:login.email}),usage:usage.known(runtime,login.identity)}}];
        })))).flat();
        for (const {runtime,source,login} of found) {
            const name = runtime + ":" + login.identity;
            if (!real.has(name)) real.set(name,{logins:[],
                of:{key:runtime + ":" + source,runtime,places:[],identified:login.stable,usage:usage.known(runtime,login.identity)}});
            const {of,logins:same} = real.get(name)!;
            of.places.push(source);
            of.email ??= login.email;
            same.push(login);
        }
        for (const {of,logins:same} of real.values()) if (same.length && same.every(l => expired(l) && l.failedAt !== undefined))
            of.renewalFailedAt = Math.max(...same.map(l => l.failedAt!));
        return {accounts,logins:found.map(f => f.shown),real:[...real.values()].map(r => r.of),resume:resumeRanges,
            profiles:listed.map(name => ({...profileOf(state,name),connected:runtimes.filter(r => accountsOf(state,name,r).length),
                // The pool variables of the terminal command decide here.
                routed:runtimes.filter(r => !accountsOf(state,name,r).length && logins.routedElsewhere(r,name))}))};
    }
    /** Asks the providers again. Answers younger than a minute are reused. */
    async function refresh() {
        await Promise.all(runtimes.map(async runtime => {
            // One question per real login, with every copy of it. A dead copy alone would answer for the working ones.
            const copies = new Map<string,string[]>();
            const places = await Promise.all(logins.sources(runtime).map(async source => ({source,place:await logins.find(runtime,source)})));
            for (const {source,place} of places) {
                if (!place || place === "unread") continue;
                for (const identity of new Set([place.identity,place.mounted?.identity]))
                    if (identity) copies.set(identity,[...copies.get(identity) ?? [],source]);
            }
            await Promise.all(Array.from(copies,([identity,sources]) => usage.read(runtime,sources,identity)));
        }));
        return list();
    }
    /** One row per connected account and per login that is not connected. Reads the same answers as the page. */
    async function usageRows() {
        const {accounts,logins:places} = await refresh();
        // What the places say now comes before the last answer of the provider: a login can be gone since then.
        // What was measured before stays valid until its reset.
        const stateOf = (blocked: Blocked | undefined, measured: Usage | undefined) => {
            if (blocked?.reason === "login" || blocked?.reason === "changed") return "login" as const;
            if (blocked?.reason === "unread" || blocked?.reason === "missing") return "failed" as const;
            return measured?.state ?? "failed" as const;
        };
        const rows = accounts.map(({runtime,usage: measured,blocked,alias,id}) => ({runtime,state:stateOf(blocked,measured),
            windows:measured?.windows ?? [],profile:alias,account:id,...(blocked ? {blocked} : {})}));
        const others = places.filter(l => !l.account).map(({runtime,usage: measured,source}) =>
            ({runtime,state:measured?.state ?? "failed" as const,windows:measured?.windows ?? [],profile:source}));
        return [...rows,...others];
    }
    async function usageById(id: string) {
        const account = connected().accounts.find(a => a.id === id);
        return account && await usageOf(account);
    }
    /** Checks a change against the state now. Changes nothing. */
    async function examine(state: Connections, change: Change) {
        const effects: Preview["effects"] = [];
        if (change.kind !== "rename" && change.kind !== "create") known(change.profile);
        let login;
        if (change.kind === "connect") {
            const place = logins.sources(change.runtime).includes(change.source) ? await logins.find(change.runtime,change.source) : undefined;
            if (place === "unread") throw refuse("not-readable",
                "이 컴퓨터의 키체인이 응답하지 않아 로그인이 있는지 확인하지 못했습니다. 키체인 잠금을 푼 뒤 다시 시도하세요.");
            login = place?.mounted ?? place;
            if (!login) throw refuse("account-login","There is no login at this place. Sign in there first.");
            if (!login.stable) throw refuse("account-unidentified","CCC cannot tell which account this is. Start its CLI once in that profile, then try again.");
            if (login.renewal === "cli" && change.source !== change.profile)
                throw refuse("unsupported","Only its own container can renew this login. It can be used in its own profile only.");
            if (place!.mounted?.identity === place!.identity && place!.held === "stays")
                throw refuse("account-login","CCC cannot tell which of two logins of this account is later. Sign in there again, then try once more.");
            // Also accounts of profiles whose folder is missing now. The change finds and keeps them too.
            const saved = connections.read(), {accounts} = saved;
            const same = accounts.find(a => a.runtime === change.runtime && a.identity === login!.identity);
            const replaced = accounts.find(a => a !== same && a.runtime === change.runtime && placesOf(saved,a).includes(change.source));
            if (same) effects.push({fact:"same-login",values:[same.alias]});
            if (replaced) effects.push({fact:"replaces-login",values:[replaced.alias]});
            // Left there by an earlier disconnect, and another sign-in takes its place. Next to an API key the held login itself is connected.
            else if (place!.mounted && place!.held === "stays" && login.renewal === "host") effects.push({fact:"login-dropped",values:[change.source]});
            if (change.runtime !== "claude" && !accountsOf(state,change.profile,change.runtime).length) effects.push({fact:"chooses-connected",values:[names[change.runtime]]});
            effects.push({fact:login.renewal === "host" ? "renewal-host" : "renewal-cli"});
            effects.push(...(change.source !== "mac" && login.renewal === "host" && !login.held ? [{fact:"login-moves" as const,values:[change.source]},{fact:"login-copy" as const},{fact:"login-back" as const}] : [{fact:"login-stays" as const}]),{fact:"running-stay"});
        } else if (change.kind === "disconnect") {
            const account = state.accounts.find(a => a.id === change.account);
            if (!account || !profileOf(state,change.profile).accounts.includes(account.id)) throw refuse("unknown-account","This account is not connected to the profile.");
            if (accountsOf(state,change.profile,account.runtime).length === 1) effects.push({fact:"own-login-again",values:[names[account.runtime]]});
            const after = structuredClone(state);
            applyChange(after,change);
            const places = await Promise.all(unusedSources(state,after).map(async source => {
                const found = await logins.find(account.runtime,source);
                return {source,held:found && found !== "unread" ? found.held : undefined};
            }));
            const moved = (["returns","newer","stays"] as const).flatMap(held => {
                const values = places.filter(p => p.held === held).map(p => p.source);
                return values.length ? [{fact:({returns:"login-returns",newer:"login-newer",stays:"login-waits"} as const)[held],values}] : [];
            });
            effects.push(...(moved.length ? moved : [{fact:"login-stays" as const}]),{fact:"running-stay"});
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
            if (change.profile === "mac" || profiles.list().includes(change.profile)) throw refuse("name-taken","This profile name is already in use.");
            effects.push({fact:"folder-created"},{fact:"antigravity-separate"});
        }
        return {effects,login,stamp:ports.digest(JSON.stringify([change,state,login?.identity,effects]))};
    }
    async function preview(change: Change): Promise<Preview> {
        const {stamp,effects} = await examine(connected(),change);
        return {stamp,effects};
    }
    /** A renewal ends soon, so the user tries again. Anything else that is wrong with the folder of the profile must not keep the
     *  account connected: CCC goes on holding the login, and `settle` puts it back once that is possible. */
    function returnLogin(source: string) {
        try { logins.giveBack("codex",source); }
        catch (error) {
            if ((error as {code?: string}).code === "account-renewal") throw error;
        }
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
            const names = profiles.list(), earlier = structuredClone(existing(saved,names));
            if (JSON.stringify(earlier) !== before) throw stale();
            if (change.kind === "connect") logins.hold(change.runtime,change.source,now.login!.identity);
            if (change.kind === "separate" && change.separate) profiles.dropHomeServers(change.profile);
            // A profile without a folder keeps its connections here. The folder can be on a disk that is not connected, and only
            // removing the profile says that it is gone.
            applyChange(saved,change,now.login && {id,identity:now.login.identity});
            // Without a connection the profile uses its own login again, so its CLI has to find and renew it.
            for (const source of unusedSources(earlier,existing(saved,names))) if (names.includes(source)) returnLogin(source);
        });
        ports.changed();
    }

    /** With the time of the next look, if it can pass by itself. */
    const timed = (blocked: Blocked): Blocked => canPass(blocked) ? {...blocked,retryAt:ports.now() + renewalPause} : blocked;
    function refusalOf(blocked: Blocked) {
        const {reason,...details} = timed(blocked);
        switch (reason) {
            case "login": return refuse("account-login","No connected account of this profile is signed in. Sign in again or choose another account.");
            case "changed": return refuse("account-changed","Another account is signed in where the login of the connected account was."
                + " Sign in with the connected account again.");
            case "unread": return refuse("account-unread","The Keychain gave no answer, so CCC could not read the login of the connected account."
                + " Unlock it, then try again.",details);
            case "missing": return refuse("account-missing","The login of the connected account is in a profile whose folder is missing: "
                + (blocked.profiles ?? []).join(", ") + ". Bring the folder back, or remove the profile with `ccc profile rm`.",details);
            case "renewal": return refuse("account-renewal","CCC could not renew the login of the connected account now."
                + " Check the network and try again. If it keeps failing, sign in again.",details);
            case "limit": return refuse("account-limit","The connected accounts of this profile reached their limit.",details);
        }
    }

    /** Undefined: nothing is connected, so the CLI uses the profile's own login as before. */
    async function assign(request: AssignRequest): Promise<Assignment | undefined> {
        const {session,profile,runtime} = request;
        // Which account this will be is not known before the user signed in.
        if (request.signIn) return {account:"",label:"",env:sessions.ownVariables(profile),started() {},failed() {}};
        const usable = accountsOf(connected(),profile,runtime);
        // The conversation decides, not the session. Without a report only the account of the session is known.
        const talk = request.resumeOf === undefined ? undefined : lastTalk(request.resumeOf);
        const owner = talk?.identity === undefined ? undefined : usable.find(a => a.identity === talk.identity);
        const earlier = talk ? owner && {profile,runtime,account:owner.id} : bindings.read().find(b => b.session === request.resumeOf);
        const unidentified = () => refuse("conversation-account","CCC does not know which account began this conversation.");
        if (talk?.identity !== undefined && usable.length && !owner) throw refuse("unknown-account","The account of this conversation is no longer connected to the profile.");
        if (request.account !== undefined && !usable.some(a => a.id === request.account)) throw refuse("unknown-account","This account is not connected to the profile.");
        if (earlier) {
            if (earlier.profile !== profile || earlier.runtime !== runtime) throw refuse("unsupported","A conversation continues only in its own profile and CLI.");
            if (request.account !== undefined && request.account !== earlier.account && !resumeRanges[runtime].otherAccount)
                throw refuse("unsupported","Continuing this conversation with another account was never verified. Start a new session for that account.");
            if (!usable.some(a => a.id === earlier.account)) throw refuse("unknown-account","The account of this conversation is no longer connected to the profile.");
        } else if (request.resumeOf !== undefined && usable.length) {
            // Also if the request names an account. Nobody knows whether the conversation belongs to that one.
            throw unidentified();
        }
        if (!usable.length) {
            if (talk && talk.identity === undefined) throw unidentified();
            if (talk && (logins.own(runtime,profile) !== talk.identity || logins.routedElsewhere(runtime,profile)))
                throw refuse("other-account","This profile now uses another login than this conversation, or CCC cannot tell.");
            return undefined;
        }

        // A start does not wait long for usage. Unknown usage is not a limit.
        // A profile has one Claude login, so there is nothing to choose, and Claude itself says when a limit is reached.
        const signedIn = runtime === "claude" ? logins.own(runtime,profile) : undefined;
        const explicit = request.account ?? (earlier || !signedIn ? undefined : usable.find(a => a.identity === signedIn)?.id);
        const fixed = usable.find(a => a.id === (explicit ?? earlier?.account));
        const options = fixed ? [await candidate(fixed,profile,3000)] : await candidates(usable,profile,3000);
        let chosen!: UsableCandidate;
        const lease = sessions.reserve(runtime,session,active => {
            const choice = chooseAccount(options,active,{explicit,previous:earlier?.account});
            if ("blocked" in choice) throw refusalOf(choice.blocked);
            chosen = choice.candidate;
            return chosen.account.identity;
        });
        const {account} = chosen;
        try {
            bindings.update(all => {
                all.push({session,account:account.id,label:account.alias,identity:account.identity,runtime,profile,usable:chosen.usable});
                all.splice(0,Math.max(0,all.length - remembered));
            });
        } catch (error) { lease.release(); throw error; }
        return {account:account.id,label:account.alias,env:sessions.variables(profile,chosen),started:lease.started,failed() {
            lease.release();
            bindings.update(all => { const i = all.findIndex(b => b.session === session); if (i >= 0) all.splice(i,1); });
        }};
    }
    /** For a session directly on this computer, where the CLI uses the computer's login. Refuses if that is not the account of the conversation any more.
     *  Without a known account, for example with an API key, there is nothing to compare. */
    function checkComputer(resumeOf: string, runtime: Runtime) {
        const identity = lastTalk(resumeOf)?.identity;
        if (identity !== undefined && logins.own(runtime) !== identity) throw refuse("other-account","This computer now uses another login than this conversation, or CCC cannot tell.");
    }
    /** With the alias the account has now. */
    function binding(session: string) {
        const found = bindings.read().find(b => b.session === session);
        return found && {...found,label:connected().accounts.find(a => a.id === found.account)?.alias ?? found.label};
    }
    const lastTalk = (session: string) => conversations.read().filter(c => c.session === session).at(-1);
    /** A CLI reported its conversation. It belongs to the account that had it first, also if another one opened it inside its CLI. */
    function conversation(session: string, id: string, place?: {profile?: string; runtime: Runtime}) {
        const last = lastTalk(session), same = last?.conversation === id;
        if (same && last.identity !== undefined) return;
        const bound = bindings.read().find(b => b.session === session), own = bound ?? place;
        // A CLI that renews its own login can also have signed in to another account.
        const identity = bound?.usable === "host" ? bound.identity : own && (bound || place?.profile === undefined || !logins.routedElsewhere(own.runtime,place.profile)) ? logins.own(own.runtime,own.profile) : undefined;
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
    /** Claude told in a session what is left of its account. */
    function reported({profile,runtime}: LoginPlace, windows: Usage["windows"]) {
        const identity = runtime === "claude" ? logins.own(runtime,profile) : undefined;
        if (identity !== undefined && usage.report(identity,windows)) ports.changed();
    }
    /** For a session without a connected account. Undefined if CCC cannot tell whose login it uses. */
    async function usageAt({profile,runtime}: LoginPlace) {
        const identity = logins.own(runtime,profile), found = identity === undefined ? undefined : await logins.find(runtime,profile ?? "mac");
        if (!found || found === "unread" || found.identity !== identity) return undefined;
        return {label:found.email ?? names[runtime],...usage.known(runtime,found.identity) ?? {state:"failed" as const,windows:[]}};
    }
    const conversationsOf = (sessions: string[]) => new Map(conversations.read().filter(c => sessions.includes(c.session)).map(c => [c.session,c.conversation]));
    /** Puts back logins that CCC still holds although no account uses them, for example after a crash. One of a profile whose folder is
     *  missing stays, because the folder can come back and this can be the only complete login.
     *  One that is busy does not hold up the others. Returns the profiles that are left, so the caller can try again. */
    function settle(): string[] {
        const {accounts} = connected(), names = profiles.list(), left: string[] = [];
        for (const source of logins.held()) {
            const used = accounts.some(a => a.runtime === "codex" && a.sources.includes(source));
            if (used || !names.includes(source)) continue;
            try { logins.giveBack("codex",source); }
            catch { left.push(source); }
        }
        return left;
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

    async function capacity(profile: string, runtime: Runtime): Promise<{available: true} | ({available: false} & Blocked)> {
        known(profile);
        const accounts = accountsOf(connected(),profile,runtime);
        if (!accounts.length) {
            // Not managed here: the pool variables or the CLI's own store decide. Do not claim a problem CCC cannot see.
            if (logins.routedElsewhere(runtime,profile) || !logins.sources(runtime).includes(profile)) return {available:true};
            const own = await logins.find(runtime,profile);
            if (!own) return {available:false,reason:"login"};
            if (own === "unread") return {available:false,...timed({reason:"unread"})};
            // A login that CCC holds is not used while the profile has a newer one of its own.
            const login = own.mounted ?? own;
            // CCC tried to renew exactly this login and failed. Only a session where the user signs in helps.
            if (expired(login) && login.failedAt) return {available:false,reason:"login"};
            const used = limitOf(await usage.read(runtime,[profile],login.identity));
            return used ? {available:false,...used} : {available:true};
        }
        const choice = chooseAccount(await candidates(accounts,profile),sessions.active(runtime),{});
        return "candidate" in choice ? {available:true} : {available:false,...timed(choice.blocked)};
    }
    return {profiles:profiles.list,list,refresh,usageRows,usageById,preview,apply,assign,checkComputer,freshen:logins.freshen,binding,conversation,conversationsOf,reported,usageAt,settle,recount,ended,capacity};
}
export type Accounts = ReturnType<typeof createAccounts>;
