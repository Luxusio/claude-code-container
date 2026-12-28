export type Runtime = "claude" | "codex" | "antigravity";
/** One real login, with the name that the user gave it. Every tool keeps its own, and CCC never sees what is in it. */
export interface Account {
    id: string;
    runtime: Runtime;
    alias: string;
    /** Of Claude the hash of the account that it recorded. Of the others the hash of the place, because nobody there says whose login it is. Never shown. */
    identity: string;
}
export interface Profile {
    name: string;
    /** Account IDs, one of each runtime at most. */
    accounts: string[];
    /** Own plugins, skills and MCP servers instead of those of the user's home folder. */
    separate: boolean;
}
export interface Connections { accounts: Account[]; profiles: Profile[] }

export type Change =
    | {kind: "connect"; profile: string; runtime: Runtime; alias: string}
    | {kind: "disconnect"; profile: string; account: string}
    | {kind: "rename"; account: string; alias: string}
    | {kind: "separate"; profile: string; separate: boolean}
    | {kind: "create"; profile: string};

export const profileOf = (state: Connections, name: string): Profile =>
    state.profiles.find(p => p.name === name) ?? {name,accounts:[],separate:false};
/** A profile has one login of each runtime, so also one account at most. */
export const accountOf = (state: Connections, profile: string, runtime: Runtime): Account | undefined =>
    profileOf(state,profile).accounts.map(id => state.accounts.find(a => a.id === id)).find(a => a?.runtime === runtime);
/** Where the login of an account is: in every profile that uses it. */
export const placesOf = (state: Connections, account: Account): string[] => state.profiles.filter(p => p.accounts.includes(account.id)).map(p => p.name);

/** Leaves out profiles that no longer exist, and accounts that no profile uses. */
export function existing(state: Connections, names: readonly string[]): Connections {
    const profiles = state.profiles.filter(p => names.includes(p.name));
    return {accounts:state.accounts.filter(a => profiles.some(p => p.accounts.includes(a.id))),profiles};
}
/** What is left of the connections of an earlier CCC, which could give a profile several accounts and lend one to several profiles.
 *  `identityAt`: whose login a profile has now, if there is one that says so. */
export function oneLoginEach(state: Connections, identityAt: (runtime: Runtime, profile: string) => string | undefined): Connections {
    const accounts = new Map<string,Account>();
    /** Two profiles that shared a place can have places of their own now. The account stays with the one whose place is still the same. */
    const stays = ({id,runtime,identity}: Account) => state.profiles.some(p => p.accounts.includes(id) && identityAt(runtime,p.name) === identity);
    const profiles = state.profiles.map(profile => {
        const kept: string[] = [];
        for (const runtime of ["claude","codex","antigravity"] as const) {
            const all = profile.accounts.flatMap(id => state.accounts.find(a => a.id === id && a.runtime === runtime) ?? []), now = identityAt(runtime,profile.name);
            const account = all.find(a => a.identity === now) ?? all[0];
            if (!account) continue;
            // Only Claude says whose login it is. The account of any other is whatever its profile is signed in with.
            const own = runtime === "claude" || now === undefined || stays(account) ? account : {...account,identity:now};
            if (runtime !== "claude" && now !== undefined && own.identity !== now) continue;
            // The login of one profile cannot serve another one, unless both have the same place for it.
            if ((accounts.get(own.id)?.identity ?? own.identity) !== own.identity) continue;
            accounts.set(own.id,own);
            kept.push(own.id);
        }
        return {...profile,accounts:kept};
    });
    return {accounts:state.accounts.flatMap(a => accounts.get(a.id) ?? []),profiles};
}
export const withoutProfile = (state: Connections, name: string) => existing(state,state.profiles.map(p => p.name).filter(n => n !== name));

function editable(state: Connections, name: string) {
    let profile = state.profiles.find(p => p.name === name);
    if (!profile) state.profiles.push(profile = {name,accounts:[],separate:false});
    return profile;
}

/** Changes connections only. Logins, settings and running sessions stay as they are. */
export function applyChange(state: Connections, change: Change, login?: {id: string; identity: string}) {
    /** Also accounts that an earlier CCC connected besides the one that counts. */
    const release = (profile: Profile, runtime: Runtime | undefined) => {
        profile.accounts = profile.accounts.filter(id => state.accounts.find(a => a.id === id)?.runtime !== runtime);
    };
    if (change.kind === "connect") {
        if (!login) throw new Error("A connection needs a login.");
        const profile = editable(state,change.profile);
        release(profile,change.runtime);
        let account = state.accounts.find(a => a.runtime === change.runtime && a.identity === login.identity);
        if (!account) state.accounts.push(account = {id:login.id,runtime:change.runtime,alias:change.alias,identity:login.identity});
        profile.accounts.push(account.id);
    } else if (change.kind === "disconnect") release(editable(state,change.profile),state.accounts.find(a => a.id === change.account)?.runtime);
    else if (change.kind === "rename") { for (const account of state.accounts) if (account.id === change.account) account.alias = change.alias; }
    else if (change.kind === "separate") editable(state,change.profile).separate = change.separate;
    else editable(state,change.profile).separate = true;
    state.accounts = state.accounts.filter(a => state.profiles.some(p => p.accounts.includes(a.id)));
}
