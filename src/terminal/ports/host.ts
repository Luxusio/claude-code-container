import type { SessionRecord } from "../domain/session.js";

export interface TerminalSize { cols: number; rows: number }

export interface Command {
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    mode: "pty" | "pipe";
    /** Ends what the direct child leaves behind, such as a process in a container. */
    cleanup?: { file: string; args: string[] };
}

export interface Shell {
    pid: number;
    /** Distinguishes this process from a later one that reuses its PID. */
    started?: string;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    /** Resolves once the process and its foreground job are gone. */
    kill(): Promise<void>;
}

export interface TerminalHost {
    id(): string;
    now(): number;
    open(command: Command, size: TerminalSize, data: (chunk: string) => void, exit: (code?: number) => void): Shell;
    /** End a survivor of an earlier owner. Does nothing unless its identity still matches. */
    reclaim(record: SessionRecord): Promise<void>;
    timeout(wake: () => void, milliseconds: number): () => void;
    /** Session metadata changed and should be journaled. */
    changed(): void;
}
