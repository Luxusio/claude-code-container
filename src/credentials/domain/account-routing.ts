export interface AccountCandidate {
    name: string;
    identity: string;
}

export function leastBusyAccount(candidates: readonly AccountCandidate[], active: readonly string[]): AccountCandidate {
    let best: AccountCandidate | undefined;
    let minimum = Infinity;
    for (const candidate of candidates) {
        // Compare identities, not aliases. Pool order breaks ties.
        const load = active.filter(identity => identity === candidate.identity).length;
        if (load < minimum) {
            best = candidate;
            minimum = load;
        }
    }
    if (!best) throw new Error("No eligible account in the CCC pool. Check the selected CLI login or choose another profile.");
    return best;
}
