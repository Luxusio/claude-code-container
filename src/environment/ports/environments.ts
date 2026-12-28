import type { Files, Job, Observation, Operation, PageSession, Place, Settings } from "../domain/environment.js";
import type { KnownFolder } from "../../project/domain/index.js";

export interface Store<T> { read(): T; update<R>(change: (content: T) => R): R }

export interface EnvironmentPorts {
    /** The user agreed that these page sessions end now, together with their container. */
    ending(project: string, sessions: string[]): void;
    settings: Store<Settings>;
    operations: Store<Operation[]>;
    projects(): string[];
    /** Connected folders that exist, or whose drive does not answer. On demand also those of archived projects. */
    roots(archived?: boolean): string[];
    /** Whether `path` is this folder or lies below it. */
    inside(folder: string, path: string): boolean;
    /** Path of this folder now: where it was, or at or below `place`. Undefined if it is at neither. */
    whereIs(folder: KnownFolder, place: string): string | undefined;
    /** Whether a project has this connection. */
    connected(project: string, checkout: string): boolean;
    profiles(): string[];
    /** Whether a plugin that is switched on provides this environment. */
    extended(environment: string): boolean;
    /** Checks the folder again on every use. Refuses new work in an archived project when `fresh` is set. */
    place(project: string, checkout: string | undefined, profile: string, fresh?: boolean): Place;
    /** Reads only. Runs outside this process, because the container code waits synchronously. */
    observe(place: Place): Promise<Observation>;
    /** Whether new work may start in a container that can control the Docker of this computer. */
    socketAllowed(place: Place): boolean;
    files(place: Place, container: string): Promise<Files | undefined>;
    /** Starts a process that outlives this server and reports through the operation store. */
    launch(job: Job): void;
    ended(owner: NonNullable<Operation["process"]>): Promise<boolean>;
    sessions(place: Place): Promise<PageSession[]>;
    once<T>(requestId: string, meaning: string, write: () => Promise<T>, reconcile: () => Promise<{result: T} | "not-done">): Promise<T>;
    refuse(code: string, message: string, details?: unknown): Error;
    changed(operation: Operation): void;
    report(error: unknown): void;
    now(): number;
    /** Returns the way to cancel. */
    later(milliseconds: number, run: () => void): () => void;
}
