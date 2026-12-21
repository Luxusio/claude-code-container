import type { AccountCandidate } from "../domain/account-routing.js";

export function discoverAccounts(pool: string, validate: (name: string) => boolean,
    identify: (name: string) => string | undefined): AccountCandidate[] {
    const names = pool.split(",").map(name => name.trim());
    if (!names.every(validate)) throw new Error("Invalid CCC account pool. Use comma-separated profile names or mac.");
    const candidates: AccountCandidate[] = [];
    for (const [index, name] of names.entries()) {
        if (names.indexOf(name) !== index) continue;
        const identity = identify(name);
        if (identity) candidates.push({ name, identity });
    }
    return candidates;
}
