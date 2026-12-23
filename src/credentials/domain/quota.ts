export type Provider = "claude" | "codex" | "agy";
/** CCC asks these for the usage. Claude reports its own while it runs. */
export type AskedProvider = Exclude<Provider, "claude">;
export interface QuotaWindow {
    label: string;
    remaining: number;
    reset?: number;
    /** Set if the window limits only these models. The account still works with others. */
    models?: string;
}
export interface Quota {
    provider: Provider;
    profile: string;
    windows: QuotaWindow[];
    /** `limited`: the usage service refused this lookup. That says nothing about the account. `waiting`: Claude has not reported it yet. */
    state: "ready" | "unsupported" | "failed" | "login" | "limited" | "waiting";
}

/** Whether a new session would hit a limit now. Missing or outdated usage is not exhaustion. */
export function exhausted(windows: readonly QuotaWindow[], now: number): {until?: number} | undefined {
    const empty = (group: readonly QuotaWindow[]) => group.filter(w => w.remaining <= 0 && (w.reset === undefined || w.reset > now));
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
