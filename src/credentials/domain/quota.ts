export type Provider = "claude" | "codex" | "agy";
export interface QuotaWindow { label: string; remaining: number; reset?: number }
export interface Quota {
    provider: Provider;
    profile: string;
    windows: QuotaWindow[];
    state: "ready" | "unsupported" | "failed" | "login" | "limited";
}
