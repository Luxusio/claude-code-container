import type { Described } from "../domain/index.js";

export interface Invocation {
    kind: string;
    id: string;
    method: string;
    args: unknown[];
    signal?: AbortSignal;
    /** Milliseconds. */
    timeout?: number;
    /** A lost answer is reported as `unconfirmed`. */
    write?: boolean;
}
/** Everything the user saved, also by the definitions of other versions. The process uses what fits its own definitions. */
export interface Stored { values: Record<string,unknown>; secrets: Record<string,string> }
/** One version of a plugin in its own process. The process starts with the first use. */
export interface Host {
    start(): Promise<Described[]>;
    invoke(invocation: Invocation): Promise<unknown>;
    /** In order, one at a time, with a bounded queue. */
    deliver(listener: string, event: unknown): void;
    watch(trigger: string, settings: unknown, emit: (event: {id: string; data: unknown; at?: number}) => void): () => void;
    configure(settings: Stored): void;
    /** Restart after a crash without being asked. Only the active version does. */
    resident(value: boolean): void;
    idle(): boolean;
    /** Resolves once the process is gone. */
    stop(): Promise<void>;
    pid(): number | undefined;
    /** Last lines the plugin printed, without known secrets. Kept in memory only. */
    output(): string;
}
/** Called from process events, so none of these may throw. */
export interface HostEvents {
    /** The plugin added or removed something while running. */
    contributions(items: Described[]): void;
    problem(code: string, message: string): void;
    /** It failed too often and stays off. */
    gaveUp(code: string, message: string): void;
    idle(): void;
}
