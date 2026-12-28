/** What a CLI told about the limits of its account. CCC asks nobody. */
export interface QuotaWindow {
    label: string;
    remaining: number;
    reset?: number;
    /** Set if the window limits only these models. The account still works with others. */
    models?: string;
}
export interface Quota {
    windows: QuotaWindow[];
    /** `waiting`: the CLI has told nothing yet. `unsupported`: this CLI tells CCC nothing. */
    state: "ready" | "unsupported" | "login" | "waiting";
}

/** How long a used up window counts that does not say when it resets. Only a CLI that runs could tell that there is room again. */
const unnamed = 5 * 3600000;
/** Whether a new session would hit a limit now. Missing or outdated usage is not exhaustion. `told`: when the CLI said this. */
export function exhausted(windows: readonly QuotaWindow[], now: number, told = now): {until?: number} | undefined {
    const empty = (group: readonly QuotaWindow[]) => group.filter(w => w.remaining <= 0 && (w.reset === undefined ? now - told < unnamed : w.reset > now));
    // Every empty window has to reset, so the last reset counts. Unknown resets make the time unknown.
    const until = (group: readonly QuotaWindow[]) => group.some(w => w.reset === undefined) ? undefined : Math.max(...group.map(w => w.reset!));
    const account = windows.filter(w => w.models === undefined), used = empty(account);
    if (used.length) return {until:until(used)};
    if (account.length) return;
    const models = [...new Set(windows.map(w => w.models))].map(name => empty(windows.filter(w => w.models === name)));
    if (!models.length || models.some(group => !group.length)) return;
    const times = models.map(until).filter(time => time !== undefined);
    return {until:times.length ? Math.min(...times) : undefined};
}
