export interface Identity {
    pid: number;
    startToken: string;
    commandHash: string;
}

export interface Generation {
    pid: number;
    identity: Identity | null;
    token: string | null;
}

export interface Observation {
    status: "match" | "mismatch" | "exited" | "unavailable";
    current: Identity | null;
}

export function canTerminate(expected: Generation, observed: Observation, currentToken: string | null): boolean {
    if (!expected.token || observed.status === "exited" || currentToken !== expected.token) return false;
    if (!expected.identity) return observed.current === null || observed.current.pid === expected.pid;
    // A full observation can never be downgraded to token-only authority.
    return observed.status === "match" && observed.current?.pid === expected.pid
        && expected.identity.pid === expected.pid && expected.identity.startToken === expected.token
        && observed.current.commandHash === expected.identity.commandHash;
}
