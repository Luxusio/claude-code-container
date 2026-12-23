export type Runtime = "claude" | "codex" | "antigravity";
/** One real login. Several places on this computer can hold the same one. */
export interface Account {
    id: string;
    runtime: Runtime;
    alias: string;
    /** Hash of the provider's account ID. Never shown. */
    identity: string;
    /** "mac" or profile names. */
    sources: string[];
}
export interface Profile {
    name: string;
    /** Account IDs in the order the user prefers. */
    accounts: string[];
    /** Own plugins, skills and MCP servers instead of those of the user's home folder. */
    separate: boolean;
}
export interface Connections { accounts: Account[]; profiles: Profile[] }

export type Change =
    | {kind: "connect"; profile: string; runtime: Runtime; source: string; alias: string}
    | {kind: "disconnect"; profile: string; account: string}
    | {kind: "order"; profile: string; accounts: string[]}
    | {kind: "rename"; account: string; alias: string}
    | {kind: "separate"; profile: string; separate: boolean}
    | {kind: "create"; profile: string};

/** Where a login can be renewed. `cli`: only by the CLI inside the profile's own container. */
export type Renewal = "host" | "cli";

export const profileOf = (state: Connections, name: string): Profile =>
    state.profiles.find(p => p.name === name) ?? {name,accounts:[],separate:false};
export const accountsOf = (state: Connections, profile: string, runtime: Runtime): Account[] =>
    profileOf(state,profile).accounts.map(id => state.accounts.find(a => a.id === id)).filter(a => a !== undefined).filter(a => a.runtime === runtime);

/** Where the login of an account is. Claude keeps its own in each profile, so that is every profile which uses the account. Before, CCC could
 *  take a Claude login from the Mac. Such a connection stays, and its profile needs a sign-in of its own. */
export const placesOf = (state: Connections, account: Account): string[] => account.runtime === "claude"
    ? state.profiles.filter(p => p.accounts.includes(account.id)).map(p => p.name) : account.sources;

/** Leaves out profiles that no longer exist, and accounts that no profile uses. */
export function existing(state: Connections, names: readonly string[]): Connections {
    const profiles = state.profiles.filter(p => names.includes(p.name));
    return {accounts:state.accounts.filter(a => profiles.some(p => p.accounts.includes(a.id)))
        .map(a => ({...a,sources:placesOf(state,a).filter(s => s === "mac" || names.includes(s))})),profiles};
}
export const withoutProfile = (state: Connections, name: string) => existing(state,state.profiles.map(p => p.name).concat(state.accounts.flatMap(a => a.sources)).filter(n => n !== name));

/** Codex logins of profiles that no account uses after a change. CCC has no reason to hold them any longer. */
export function unusedSources(before: Connections, after: Connections): string[] {
    const held = (state: Connections) => state.accounts.filter(a => a.runtime === "codex").flatMap(a => a.sources).filter(s => s !== "mac");
    return held(before).filter(source => !held(after).includes(source));
}

function editable(state: Connections, name: string) {
    let profile = state.profiles.find(p => p.name === name);
    if (!profile) state.profiles.push(profile = {name,accounts:[],separate:false});
    return profile;
}

/** Changes connections only. Logins, settings and running sessions stay as they are. */
export function applyChange(state: Connections, change: Change, login?: {id: string; identity: string}) {
    if (change.kind === "connect") {
        if (!login) throw new Error("A connection needs a login.");
        let account = state.accounts.find(a => a.runtime === change.runtime && a.identity === login.identity);
        if (!account) state.accounts.push(account = {id:login.id,runtime:change.runtime,alias:change.alias,identity:login.identity,sources:[]});
        // A place holds one login at a time. It no longer belongs to the account that was there before.
        for (const other of state.accounts) if (other.runtime === change.runtime) other.sources = other.sources.filter(s => s !== change.source);
        account.sources.push(change.source);
        const profile = editable(state,change.profile);
        // A profile has one Claude login, so another account cannot stay there.
        if (change.runtime === "claude") profile.accounts = profile.accounts.filter(id => id === account.id || !state.accounts.some(a => a.id === id && a.runtime === "claude"));
        if (!profile.accounts.includes(account.id)) profile.accounts.push(account.id);
    } else if (change.kind === "disconnect") {
        const profile = editable(state,change.profile);
        profile.accounts = profile.accounts.filter(id => id !== change.account);
        state.accounts = state.accounts.filter(a => state.profiles.some(p => p.accounts.includes(a.id)));
    } else if (change.kind === "order") editable(state,change.profile).accounts = [...change.accounts];
    else if (change.kind === "rename") { for (const account of state.accounts) if (account.id === change.account) account.alias = change.alias; }
    else if (change.kind === "separate") editable(state,change.profile).separate = change.separate;
    else editable(state,change.profile).separate = true;
}
