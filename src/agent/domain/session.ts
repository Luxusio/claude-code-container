import { CccError } from "../../failure/domain/index.js";
import type { Origin } from "../../terminal/domain/index.js";
import type { Activity } from "./activity.js";
import type { Assignment } from "./assignment.js";
import type { CreatePermission } from "./permission.js";

/** Where work runs. IDs and names only. Without a checkout it uses the defaults of the project. A terminal of the user has no `checkouts`. */
export interface Place { checkout?: string; checkouts?: string[]; folder?: string; profile?: string }

export const providers = ["claude","codex","antigravity","opencode"] as const;
/** The CLIs that CCC runs as agents. In all of them it can say something, knows whether they work, wait or are done, and reads what they answered. */
export type Provider = typeof providers[number];
export type Phase = "open" | "running" | "completed" | "failed" | "cancelling" | "cancelled" | "unknown";
export interface Notice {
    id: string;
    session: string;
    provider: Provider;
    kind: "input" | "conflict" | "limit" | "failed" | "completed" | "cancelled";
    at: number;
    text: string;
    /** Ready answers. The user may write another one as well. */
    choices?: {id: string; label: string}[];
    /** CCC asks because a task says nothing. Only its terminal can settle that. */
    own?: boolean;
    status: "new" | "read" | "queued" | "closed";
}
/** A helper that the CLI started inside its own process and announced itself. Never derived from output. */
export interface Subagent { id: string; type: string; state: "running" | "ended" }
/** How a session came about. `origin` is missing for those of an earlier version. */
export interface Beginning { origin?: Origin; /** Its first prompt comes with it and is not from the user. */ given?: boolean; /** It got its first prompt with the start and has not told that it works on it. */ starting?: boolean; /** The session whose conversation was copied. */ forkOf?: string }
export interface Session extends Beginning {
    id: string;
    /** Who created it. Kept after the parent ended. May be a shell, which this registry does not know. */
    parent?: string;
    provider: Provider;
    phase: Phase;
    /** Messages that this session's runtime has taken. */
    retrieved: number;
    /** Links the user made. The link between parent and child exists by itself, see `unlinked`. */
    peers: string[];
    /** The user cut the messages between this child and its parent. */
    unlinked?: boolean;
    create?: CreatePermission;
    environment?: string;
    /** Kept after the end, because children still start where their parent worked. Missing: nobody knows it. */
    place?: Place;
    result?: string;
    /** `result` is the confirmed final answer and not the reason why there is none. In memory only. */
    answered?: boolean;
    /** In memory only. */
    subagents?: Subagent[];
    /** Nobody confirmed yet that its terminal opened. In memory only: the next server asks the terminal owner itself. */
    unconfirmed?: true;
    /** Runs one task and ends, in a process of the terminal owner. Otherwise it is a terminal the user can open. */
    job?: boolean;
    /** A question to another AI: the job only answers. */
    reads?: boolean;
    /** Those that were asked the same have the same one. */
    question?: string;
    /** Whoever asked has read its answer, or why there is none. */
    heard?: boolean;
    /** The middle of `result` is left out. In memory only. */
    cut?: boolean;
    /** Work of CCC itself that runs in its terminal. */
    assigned?: Assignment;
    /** Lets a repeated request find its child instead of starting another. */
    request?: {id: string; meaning: string};
    /** Messages whose text was missing after a server change. */
    lost?: number;
    /** The user removed its session from the list for good. Relations and results stay for the sessions that belong to it. */
    removed?: boolean;
    /** Its process is gone, or never existed. Known from the terminal owner, also when nobody knows what it did (`phase` unknown). */
    over?: boolean;
    /** What the hooks of the CLI said last. Missing: they said nothing yet. */
    activity?: Activity;
    /** When this session last got a prompt, whoever wrote it. */
    prompted?: number;
    /** When the user last wrote in it themselves. Questions from before that no longer wait. */
    wrote?: number;
    /** Who began its present turn. `given`: its first prompt, not yet sent, comes from CCC or another session. */
    turn?: "given" | "user" | "other";
}
/** What survives a server. Task and result texts are left out on purpose. */
export type SavedSession = Omit<Session, "result" | "answered" | "cut" | "subagents" | "unconfirmed">;

/** Reasons a request of an agent or the page was refused. The message tells an agent what to do.
 *  `not-saved` is the exception: what the request takes back applies already. */
export type AgentErrorCode = "unknown-session" | "no-channel" | "not-linked" | "ended" | "conflict" | "inbox-full" | "invalid"
    | "not-permitted" | "limit" | "not-owner" | "unsupported" | "unavailable" | "not-saved" | "uncertain" | "place-unknown" | "answered" | "is-command";
export class AgentError extends CccError {
    declare readonly code: AgentErrorCode;
    constructor(code: AgentErrorCode, message: string) {
        super(code,message);
        this.name = "AgentError";
    }
}

export function isProvider(value: unknown): value is Provider {
    return (providers as readonly unknown[]).includes(value);
}
/** Whether messages can reach it. A job of Antigravity takes nothing but its task. */
export const receives = (s: Pick<Session, "provider" | "job">) => !s.job || s.provider !== "antigravity";
export const working = (s: Pick<Session, "phase">) => s.phase === "open" || s.phase === "running";
export const active = (s: Pick<Session, "phase">) => working(s) || s.phase === "cancelling";

/** Whether two sessions may exchange messages. Says nothing about results or cancelling. */
export function linked(a: Session, b: Session) {
    if (a.parent === b.id) return !a.unlinked;
    if (b.parent === a.id) return !b.unlinked;
    return a.peers.includes(b.id);
}
export function visible(caller: string | undefined, target: Session, sessions: Session[]) {
    if (!caller || caller === target.id || caller === target.parent || target.peers.includes(caller)) return true;
    return sessions.some(s => s.id === caller && s.parent === target.id);
}
