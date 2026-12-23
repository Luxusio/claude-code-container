import type { Quota } from "../../credentials/domain/index.js";
import type { Account, BlockedReason, Candidate, Connections, Renewal, Runtime } from "../domain/index.js";

/** A login found on this computer. `stable` is false until its CLI recorded which account it is. */
export interface FoundLogin { identity: string; stable: boolean; renewal: Renewal;
    /** Unknown for Claude, which keeps its login to itself. */
    expiresAt?: number;
    /** Address of the account, only to show it. */
    email?: string;
    /** When the last renewal of this login failed. */
    failedAt?: number;
    /** Set if CCC took this login out of the profile folder. Says what putting it back does now: `newer` drops it for a later sign-in to
     *  the same account, `stays` leaves it because the profile has a sign-in to another one. `mounted` is that later sign-in. */
    held?: "returns" | "newer" | "stays";
    mounted?: FoundLogin }
/** `state` belongs to the latest lookup, `waiting` to a Claude account that has reported nothing yet. If that failed, `windows` are the last known ones, measured at `measuredAt`. */
export interface Usage { state: Quota["state"]; windows: Quota["windows"]; checkedAt?: number; measuredAt?: number }
/** Which account a session started with. Kept after its end, so it can be resumed with the same one. */
export interface Binding { session: string; account: string; label: string; identity: string; runtime: Runtime; profile: string; usable: "host" | "cli" }
/** The conversation that a CLI reported last. `identity`: the account that had it first, if CCC knew it. */
export interface Conversation { session: string; conversation: string; identity?: string }

export interface AccountPorts {
    conversations: {read(): Conversation[]; update<T>(change: (conversations: Conversation[]) => T): T};
    connections: {read(): Connections; update<T>(change: (state: Connections) => T): T};
    bindings: {read(): Binding[]; update<T>(change: (bindings: Binding[]) => T): T};
    profiles: {list(): string[]; create(name: string): void; valid(name: string): boolean;
        /** Names of MCP servers that CCC copies from the user's home folder. */
        homeServers(): string[];
        /** The servers in this profile now: copies from the home folder, and others. */
        servers(name: string): {copied: string[]; own: string[]};
        /** Removes those copies from a profile that gets its own settings. */
        dropHomeServers(name: string): void};
    logins: {
        /** Places that can hold a login of this runtime. */
        sources(runtime: Runtime): string[];
        /** Reads only. Causes no renewal and no request. Undefined: there is none. `unread`: the place gave no answer, so nobody knows. */
        find(runtime: Runtime, source: string): Promise<FoundLogin | undefined | "unread">;
        /** Checks that a session can start now, and renews the login if it is about to expire. */
        usable(account: Account, profile: string): Promise<{usable: "host" | "cli"}
            | {usable?: undefined; reason: Exclude<BlockedReason, "limit" | "missing">}>;
        /** Moves the login of a profile to a folder that no container mounts. From then on only the host renews it. */
        hold(runtime: Runtime, source: string, identity: string): void;
        /** Puts such a login back into the profile, unless that has a sign-in to another account now. */
        giveBack(runtime: Runtime, source: string): void;
        /** Profiles whose Codex login CCC holds outside their folder, also ones whose folder is missing. */
        held(): string[];
        /** Account of the login in the profile folder itself, or without a profile that of this computer. Undefined if CCC cannot tell. */
        own(runtime: Runtime, profile?: string): string | undefined;
        /** Codex can be called in a shell of this profile. Renews its copy of the login, but does not wait long and never fails. */
        freshen(profile: string): Promise<void>;
        /** Sessions of the pool variables decide for themselves. */
        routedElsewhere(runtime: Runtime, profile: string): boolean;
    };
    /** Never starts a model. `within` limits the wait; undefined means not known yet. */
    usage: {
        known(runtime: Runtime, identity: string): Usage | undefined;
        /** What Claude said itself about an account. False: nothing new. */
        report(identity: string, windows: Usage["windows"]): boolean;
        /** `sources`: every place with this login. Any that works will do. For Claude the last report, without a question to anybody. */
        read(runtime: Runtime, sources: string[], identity: string, within?: number): Promise<Usage | undefined>;
    };
    sessions: {
        active(runtime: Runtime): string[];
        /** Counts a session that runs already. Repeating this changes nothing. */
        count(runtime: Runtime, identity: string, pid: number, session: string): void;
        ended(runtime: Runtime, session: string): void;
        /** Chooses under a lock shared with every other CCC process and counts the choice at once. */
        reserve(runtime: Runtime, session: string, choose: (active: string[]) => string): {started(pid: number): void; release(): void};
        variables(profile: string, candidate: Pick<Candidate, "account" | "usable">): Record<string, string>;
        /** For a session that signs in to the profile itself. */
        ownVariables(profile: string): Record<string, string>;
    };
    digest(value: string): string;
    id(): string;
    now(): number;
    pause(milliseconds: number): Promise<void>;
    changed(): void;
    refuse(code: string, message: string, details?: unknown): Error;
}
