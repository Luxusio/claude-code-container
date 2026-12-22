import type { SessionRecord } from "../domain/session.js";

export interface TerminalSize { cols: number; rows: number }

export interface Cleanup {
    file: string;
    args: string[];
    /** Prints nothing if no process of the session can be left, for example because its container is gone. */
    remains?: string[];
}

export interface Command {
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    mode: "pty" | "pipe";
    /** Ends what the direct child leaves behind, such as a process in a container. */
    cleanup?: Cleanup;
}

export interface Shell {
    pid: number;
    /** Distinguishes this process from a later one that reuses its PID. */
    started?: string;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    /** True once the process, its foreground job and its cleanup are known to be done. */
    kill(): Promise<boolean>;
}

export interface TerminalHost {
    id(): string;
    now(): number;
    open(command: Command, size: TerminalSize, data: (chunk: string) => void, exit: (code?: number) => void): Shell;
    /** End a survivor of an earlier owner. False if its identity or end cannot be confirmed. */
    reclaim(record: SessionRecord): Promise<boolean>;
    /** Look again at a process that no terminal is attached to. */
    survivor(record: SessionRecord): "alive" | "gone" | "unverifiable";
    timeout(wake: () => void, milliseconds: number): () => void;
    /** Session metadata changed and should be journaled. */
    changed(): void;
    /** Start requests whose session was removed. Outlives the owner. */
    requests: {has(id: string): boolean; add(id: string): void};
}
