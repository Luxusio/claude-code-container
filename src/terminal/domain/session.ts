import { CccError } from "../../failure/domain/index.js";
import type { KnownFolder } from "../../project/domain/index.js";
import type { Origin } from "./origin.js";

/** Terminals of one project, and apart from them its sessions without a terminal. */
export const maxRunning = 8;

/** In place of a window: nobody types into this session yet, so the first window that shows it may. Owners of earlier versions take it for a window. */
export const nobody = "00000000-0000-0000-0000-000000000000";

// "lost": the owner died and the process is gone. "unknown": it may still run,
// but nobody holds its terminal. Neither state is ever restarted implicitly.
export type TerminalState = "running" | "exited" | "lost" | "unknown";

export interface SessionReferences {
    checkouts: string[];
    cwdRef: string;
    /** Folder inside the checkout, if not its root. */
    folder?: string;
    /** The directory it was started in, itself. Connections and paths can change later. Missing in sessions of an earlier version. */
    startFolder?: KnownFolder;
    /** The same for its further folders, one for each. Missing if it has none, and in sessions of an earlier version. */
    otherFolders?: KnownFolder[];
    environment: string;
    profile: string;
    runtime: string;
    parent?: string;
    /** Missing in sessions of an earlier version. Nobody knows who asked for those. */
    origin?: Origin;
    /** The session whose conversation the user copied into this one. */
    forkOf?: string;
}
/** What owners of earlier versions refuse. */
export type LaterReferences = Pick<SessionReferences,"origin" | "forkOf" | "startFolder" | "otherFolders">;
/** The references without that. */
export function earlierReferences(refs: SessionReferences): SessionReferences {
    const {origin: _origin,forkOf: _forkOf,startFolder: _startFolder,otherFolders: _otherFolders,...known} = refs;
    return known;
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
    | "limit" | "history-full" | "busy" | "conflict" | "closing" | "owner-absent"
    | "owner-not-started" | "owner-library-missing" | "owner-unresponsive" | "owner-incompatible" | "restart-needed" | "terminals-exhausted" | "undelivered" | "unconfirmed" | "state-unreadable" | "invalid"
    | "bad-request" | "internal";

export class TerminalError extends CccError {
    declare readonly code: TerminalErrorCode;
    /** `incident`: number of a defect in the log of the terminal owner. */
    constructor(code: TerminalErrorCode, message: string, readonly incident?: string, details?: object) {
        super(code,message,{details});
        this.name = "TerminalError";
    }
}

/** The connection ended without an answer. `owner`: who may have carried the request out. */
export class UnansweredRequest extends TerminalError {
    constructor(readonly owner: string) {
        super("unconfirmed","The terminal did not confirm this request.");
    }
}

/** Whether a request that failed like this may have taken effect all the same: its answer was lost, or this server closed while it was on its way.
 *  Then nothing that belongs to it may be released or repeated until the list of the owner shows what happened. */
export const mayHaveHappened = (error: unknown) => error instanceof CccError && error.kind === "unsure";

/** State of a journaled session once the owner that wrote it is gone. `now` dates an end that nobody saw before. */
export function recovered(record: SessionRecord, survivor: "alive" | "gone" | "unverifiable", now?: number): SessionRecord {
    // It was noted while the clock was ahead. Left so, it would pass for the latest end until the clock is there again.
    if (record.state === "exited" || record.state === "lost") return now !== undefined && record.endedAt !== undefined && record.endedAt > now ? {...record,endedAt:now} : record;
    // Losing a container client says nothing about the process inside.
    if (survivor !== "gone" || record.cleanup) return {...record, state:"unknown"};
    return {...record, state:"lost", ...(now === undefined ? {} : {endedAt:now})};
}
