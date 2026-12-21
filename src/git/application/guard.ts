/** Names of the facts that are not what the user saw, in both directions. */
export function differences(now: Readonly<Record<string,string>>, seen: Readonly<Record<string,string>>): string[] {
    return [...new Set([...Object.keys(now),...Object.keys(seen)])].filter(key => now[key] !== seen[key]).sort();
}
