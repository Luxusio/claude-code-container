// "lost": the owner died and the process is gone. "unknown": it may still run,
// but nobody holds its terminal. Neither state is ever restarted implicitly.
export type TerminalState = "running" | "exited" | "lost" | "unknown";

export interface SessionReferences {
    checkouts: string[];
    cwdRef: string;
    /** Folder inside the checkout, if not its root. */
    folder?: string;
    environment: string;
    profile: string;
    runtime: string;
    parent?: string;
}

/** Everything the owner persists. No environment, argv, input or output. */
export interface SessionRecord {
    id: string;
    project: string;
    title: string;
    mode: "pty" | "pipe";
    refs: SessionReferences;
    cwd: string;
    cols: number;
    rows: number;
    pid: number;
    started?: string;
    createdAt: number;
    state: TerminalState;
    /** When CCC saw its end. Missing if an earlier version saw it. */
    endedAt?: number;
    exitCode?: number;
    completed: boolean;
    /** Lets a repeated start find its session, even after the session was lost. */
    requestId?: string;
    cleanup?: { file: string; args: string[]; remains?: string[] };
}

export type TerminalErrorCode = "not-found" | "not-owner" | "stale-lease" | "input-order" | "exited"
    | "limit" | "history-full" | "busy" | "conflict" | "closing" | "owner-absent" | "owner-not-started" | "owner-unresponsive" | "owner-incompatible" | "restart-needed" | "undelivered" | "unconfirmed" | "state-unreadable" | "invalid";

export class TerminalError extends Error {
    constructor(readonly code: TerminalErrorCode, message: string) {
        super(message);
        this.name = "TerminalError";
    }
}

/** Whether a request that failed like this may have taken effect all the same: its answer was lost, or this server closed while it was on its way.
 *  Then nothing that belongs to it may be released or repeated until the list of the owner shows what happened. */
export const mayHaveHappened = (error: unknown) => error instanceof TerminalError && (error.code === "unconfirmed" || error.code === "closing");

/** State of a journaled session once the owner that wrote it is gone. `now` dates an end that nobody saw before. */
export function recovered(record: SessionRecord, survivor: "alive" | "gone" | "unverifiable", now?: number): SessionRecord {
    if (record.state === "exited" || record.state === "lost") return record;
    // Losing a container client says nothing about the process inside.
    if (survivor !== "gone" || record.cleanup) return {...record, state:"unknown"};
    return {...record, state:"lost", ...(now === undefined ? {} : {endedAt:now})};
}
