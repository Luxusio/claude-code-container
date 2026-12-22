import { canPass, type Blocked } from "./blocked.js";
import type { Account } from "./connections.js";

/** `usable`: how a session gets this login. Without it `blocked` says why not. With both, only a known limit is used up. */
export type Candidate = {account: Account} & ({usable: "host" | "cli"; blocked?: Blocked} | {usable?: undefined; blocked: Blocked});
export type UsableCandidate = Extract<Candidate,{usable: string}>;
export type Choice = {candidate: UsableCandidate} | {blocked: Blocked};

/** Explicit account, then the account of the resumed session, then automatic. Never replaces the first two silently. */
export function chooseAccount(candidates: readonly Candidate[], active: readonly string[], wanted: {explicit?: string; previous?: string}): Choice {
    const fixed = wanted.explicit ?? wanted.previous;
    if (fixed !== undefined) {
        const candidate = candidates.find(c => c.account.id === fixed);
        if (!candidate?.usable) return {blocked:candidate?.blocked ?? {reason:"login"}};
        // The user may know better than the last usage answer. A resumed session waits instead.
        return candidate.blocked && wanted.explicit === undefined ? {blocked:candidate.blocked} : {candidate};
    }
    const signedIn = candidates.filter((c): c is UsableCandidate => c.usable !== undefined), open = signedIn.filter(c => !c.blocked);
    if (open.length) {
        const load = (c: Candidate) => active.filter(identity => identity === c.account.identity).length;
        return {candidate:open.reduce((best,c) => load(c) < load(best) ? c : best)};
    }
    if (signedIn.length) {
        const times = signedIn.map(c => c.blocked?.retryAt).filter(time => time !== undefined);
        return {blocked:{reason:"limit",...(times.length ? {retryAt:Math.min(...times)} : {})}};
    }
    // One that comes back without the user is the reason to wait.
    const causes = candidates.flatMap(c => c.blocked ?? []);
    return {blocked:causes.find(canPass) ?? causes[0] ?? {reason:"login"}};
}
