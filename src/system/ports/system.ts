import type { Held, Installation, LiveSession, Readiness } from "../domain/update.js";

export interface OwnerFacts { release?: string; protocol: number }
export interface UpdatePorts {
    installed(): Installation | undefined;
    /** Runs the installed version just far enough to ask it. Undefined if it does not start. */
    ready(): Promise<Readiness | undefined>;
    owner(): Promise<OwnerFacts | "absent" | "silent">;
    live(): Promise<LiveSession[]>;
    /** Ends the terminal owner. False if a session started meanwhile or this owner cannot do it. */
    retireOwner(): Promise<boolean>;
    /** Ends this server and starts the installed one. */
    replace(): void;
    held(reason: Held, sessions: LiveSession[]): Error;
    /** Called once for each version that appears while this server runs. */
    found(update: Installation): void;
}

/** Start at login, one implementation for each operating system. */
export interface LoginItem {
    /** `other`: it starts a different installation of CCC. `blocked`: the user turned it off in the system settings. */
    state(): Promise<"off" | "on" | "other" | "blocked">;
    set(on: boolean): Promise<void>;
}
