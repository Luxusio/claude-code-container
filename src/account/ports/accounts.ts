import type { Quota } from "../../credentials/domain/index.js";
import type { Account, Candidate, Connections, Renewal, Runtime } from "../domain/index.js";

/** A login found on this computer. `stable` is false until its CLI recorded which account it is. */
export interface FoundLogin { identity: string; stable: boolean; renewal: Renewal }
export interface Usage { state: Quota["state"]; windows: Quota["windows"]; checkedAt: number }
/** Which account a session started with. Kept after its end, so it can be resumed with the same one. */
export interface Binding { session: string; account: string; label: string; identity: string; runtime: Runtime; profile: string; usable: "host" | "cli" }

export interface AccountPorts {
    connections: {read(): Connections; update<T>(change: (state: Connections) => T): T};
    bindings: {read(): Binding[]; update<T>(change: (bindings: Binding[]) => T): T};
    profiles: {list(): string[]; create(name: string): void; valid(name: string): boolean;
        /** Names of MCP servers that CCC copies from the user's home folder. */
        homeServers(): string[];
        /** Removes those copies from a profile that gets its own settings. */
        dropHomeServers(name: string): void};
    logins: {
        /** Places that can hold a login of this runtime. */
        sources(runtime: Runtime): string[];
        /** Reads only. Causes no renewal and no request. */
        find(runtime: Runtime, source: string): Promise<FoundLogin | undefined>;
        /** Checks that a session can start now, and renews the login if it is about to expire. */
        usable(account: Account, profile: string): Promise<Candidate["usable"]>;
        /** Sessions of the pool variables decide for themselves. */
        routedElsewhere(runtime: Runtime, profile: string): boolean;
    };
    /** Never starts a model. `within` limits the wait; undefined means not known yet. */
    usage: {
        known(runtime: Runtime, source: string, identity: string): Usage | undefined;
        read(runtime: Runtime, source: string, identity: string, within?: number): Promise<Usage | undefined>;
    };
    sessions: {
        active(runtime: Runtime): string[];
        /** Chooses under a lock shared with every other CCC process and counts the choice at once. */
        reserve(runtime: Runtime, choose: (active: string[]) => string): {started(pid: number): void; release(): void};
        variables(profile: string, candidate: Candidate): Record<string, string>;
    };
    digest(value: string): string;
    id(): string;
    now(): number;
    changed(): void;
    refuse(code: string, message: string, details?: unknown): Error;
}
