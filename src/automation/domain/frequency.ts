/** What CCC lets a rule start within an hour without asking whether that is meant. */
export const most = 30;
const hour = 3600000, times = 3;

/** Whether a rule starts far more often than it ever did, as when two services answer each other. `starts`: when its runs began.
 *  `since`: when the user turned it on. What was before that they have seen. */
export function tooOften(starts: number[], now: number, since: number): {count: number; usual: number} | undefined {
    const count = starts.filter(at => at > now - hour && at >= since).length;
    if (count < most) return undefined;
    const before = starts.filter(at => at <= now - hour || at < since).sort((a,b) => a - b);
    let usual = 0;
    for (let first = 0, last = 0; last < before.length; last++) {
        while (before[last] - before[first] >= hour) first++;
        usual = Math.max(usual,last - first + 1);
    }
    return count >= usual * times ? {count,usual} : undefined;
}
