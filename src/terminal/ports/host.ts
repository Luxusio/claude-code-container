import type { Screen, TerminalSize } from "../domain/screen.js";
import type { SessionRecord } from "../domain/session.js";

export type { TerminalSize };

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
    /** Distinguishes this process from a later one that reuses its PID. Some systems tell it only after a while. */
    started?: string | Promise<string | undefined>;
    /** `bytes`: every character stands for one byte, and not for a letter. */
    write(data: string, bytes?: boolean): void;
    resize(cols: number, rows: number): void;
    /** Between the two the program waits as soon as it prints more. */
    pause(): void;
    resume(): void;
    /** True once the process, its foreground job and its cleanup are known to be done. */
    kill(): Promise<boolean>;
}

export interface TerminalHost {
    /** Build of Windows if its console stands between the programs and CCC. It repaints the screen itself when the size changes. */
    console?: number;
    id(): string;
    now(): number;
    open(command: Command, size: TerminalSize, data: (chunk: string) => void, exit: (code?: number) => void): Shell;
    /** Follows the output of a session that prints more than is kept. `plainLines`: a line ends without a return. */
    screen(size: TerminalSize, plainLines: boolean): Screen;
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
