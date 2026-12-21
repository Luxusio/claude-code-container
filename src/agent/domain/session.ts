export type Provider = "claude" | "codex" | "antigravity";
export type Phase = "open" | "running" | "completed" | "failed" | "cancelling" | "cancelled" | "unknown";
export interface Envelope { id: string; from: string; text: string; }
export interface Notice {
    id: string;
    session: string;
    provider: Provider;
    kind: "input" | "conflict" | "limit" | "failed" | "completed" | "cancelled";
    at: number;
    text: string;
    status: "new" | "read" | "queued" | "closed";
}
/** A helper that the CLI started inside its own process and announced itself. Never derived from output. */
export interface Subagent { id: string; type: string; state: "running" | "ended" }
export interface Session {
    id: string;
    parent?: string;
    provider: Provider;
    phase: Phase;
    inbox: Envelope[];
    retrieved: number;
    peers: string[];
    result?: string;
    /** In memory only. */
    subagents?: Subagent[];
    /** Started by delegation. Its process belongs to the terminal owner. */
    job?: boolean;
    /** Messages that were still queued when a server ended. They are not stored. */
    lost?: number;
}
/** What survives a server. Message, task and result texts are left out on purpose. */
export type SavedSession = Pick<Session, "id" | "parent" | "provider" | "phase" | "retrieved" | "peers" | "job" | "lost">;

export function visible(caller: string | undefined, target: Session, sessions: Session[]) {
    if (!caller || caller === target.id || caller === target.parent || target.peers.includes(caller)) return true;
    return sessions.some(s => s.id === caller && s.parent === target.id);
}

export function isProvider(value: unknown): value is Provider {
    return value === "claude" || value === "codex" || value === "antigravity";
}
