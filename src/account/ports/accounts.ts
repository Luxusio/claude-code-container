import type { Quota } from "../../credentials/domain/index.js";
import type { Connections, Runtime } from "../domain/index.js";

/** A login on this computer. `stable` is false until its CLI recorded which account it is. */
export interface FoundLogin { identity: string; stable: boolean;
    /** Address of the account, only to show it. Missing if its CLI told none. */
    email?: string }
/** `waiting`: its CLI has told nothing yet. `unsupported`: this CLI tells CCC nothing. */
export interface Usage { state: Quota["state"]; windows: Quota["windows"]; checkedAt?: number }
/** Which account a session started with. Kept after its end. */
export interface Binding { session: string; account: string; label: string; identity: string; runtime: Runtime; profile: string;
    /** Only an earlier CCC wrote it. `host`: it handed the login over, and Antigravity kept its conversations in the container then. */
    usable?: "host" | "cli" }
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
        /** The login of a profile, or without one that of this computer. Only looks. Undefined: there is none, or CCC cannot tell. */
        find(runtime: Runtime, profile?: string): FoundLogin | undefined;
        /** Whether the CLI of this profile needs no login, for example with an API key or another service. */
        needsNone(runtime: Runtime, profile: string): boolean;
        /** What `find` calls the login of this profile (or of this computer without a profile), also while nobody is signed in there. Undefined for Claude, which names the account itself. */
        placeOf(runtime: Runtime, profile?: string): string | undefined;
        /** An earlier CCC took some logins out of their profiles. Puts them back and returns the profiles where that has to wait. */
        returnEarlier(): string[];
    };
    /** Only what the CLI of a login told itself. Nobody is asked. */
    usage: {
        known(runtime: Runtime, identity: string): Usage;
        /** False: nothing new. */
        report(identity: string, windows: Usage["windows"], email?: string): boolean;
        /** Another account can sign in at the place that has this identity now. */
        forget(identity: string): void;
    };
    digest(value: string): string;
    id(): string;
    now(): number;
    changed(): void;
    refuse(code: string, message: string, details?: unknown): Error;
}
