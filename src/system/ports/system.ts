import type { Held, Installation, LiveSession, Readiness } from "../domain/update.js";

export interface OwnerFacts { release?: string; protocol: number }
/** `ended`: finished sessions whose output the owner still keeps. */
export interface HeldSessions { live: LiveSession[]; ended: number }
export interface UpdatePorts {
    installed(): Installation | undefined;
    /** Runs the installed version just far enough to ask it. Undefined if it does not start. */
    ready(): Promise<Readiness | undefined>;
    owner(): Promise<OwnerFacts | "absent" | "silent" | "incompatible">;
    /** Undefined: the owner did not answer for every project. */
    sessions(): Promise<HeldSessions | undefined>;
    /** Ends the terminal owner. False if a session started meanwhile or this owner cannot do it. */
    retireOwner(): Promise<boolean>;
    /** Ends this server and starts the installed one. */
    replace(): void;
    held(reason: Held, sessions: LiveSession[]): Error;
    /** Called once for each version that appears while this server runs. */
    found(update: Installation): void;
    /** The files of the running version were put back. */
    withdrawn(): void;
}

/** Start at login, one implementation for each operating system. */
export interface LoginItem {
    /** `other`: it starts a different installation of CCC. `blocked`: the user turned it off in the system settings.
     *  `stale`: the Node.js it would start no longer exists.
     *  `outdated`: it starts, but does not know a place that this server knows, such as that of Docker. */
    state(): Promise<"off" | "on" | "other" | "blocked" | "stale" | "outdated">;
    set(on: boolean): Promise<void>;
    /** Where an update takes the files of the earlier version away: what is saved for that one becomes what starts this one. */
    renew?(): Promise<void>;
}
