import type { Account } from "./connections.js";

export interface Candidate {
    account: Account;
    /** How a session gets this login. Undefined: the user has to sign in again. */
    usable?: "host" | "cli";
    /** Set if a known limit is used up. Unknown usage leaves this empty. */
    exhausted?: {until?: number};
}
export type Choice = {candidate: Candidate} | {wait: "limit" | "login"; until?: number};

/** Explicit account, then the account of the resumed session, then automatic. Never replaces the first two silently. */
export function chooseAccount(candidates: readonly Candidate[], active: readonly string[], wanted: {explicit?: string; previous?: string}): Choice {
    const fixed = wanted.explicit ?? wanted.previous;
    if (fixed !== undefined) {
        const candidate = candidates.find(c => c.account.id === fixed);
        if (!candidate?.usable) return {wait:"login"};
        // The user may know better than the last usage answer. A resumed session waits instead.
        if (candidate.exhausted && wanted.explicit === undefined) return {wait:"limit",until:candidate.exhausted.until};
        return {candidate};
    }
    const signedIn = candidates.filter(c => c.usable), open = signedIn.filter(c => !c.exhausted);
    if (!signedIn.length) return {wait:"login"};
    if (!open.length) {
        const times = signedIn.map(c => c.exhausted!.until).filter(time => time !== undefined);
        return {wait:"limit",until:times.length ? Math.min(...times) : undefined};
    }
    const load = (c: Candidate) => active.filter(identity => identity === c.account.identity).length;
    return {candidate:open.reduce((best,c) => load(c) < load(best) ? c : best)};
}
