import type { Provider, QuotaWindow } from "../domain/quota.js";

// Project only known numeric fields. Never render upstream error text, identifiers or email.
export function windowsFrom(provider: Provider, data: unknown): QuotaWindow[] {
    const result: QuotaWindow[] = [];
    const add = (label: string, percent: unknown, reset: unknown, used = true, models?: string) => {
        if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return;
        const ms = typeof reset === "string" ? Date.parse(reset) : typeof reset === "number" ? reset * 1000 : NaN;
        result.push({ label, remaining: Math.floor((used ? 100 - percent : percent) * 10) / 10,
            reset: Number.isFinite(new Date(ms).valueOf()) ? ms : undefined, ...(models ? { models } : {}) });
    };
    if (!data || typeof data !== "object") return [];
    const raw = data as Record<string, unknown>;
    if (provider === "claude") {
        for (const [field, label, models] of [["five_hour","5시간"],["seven_day","주간"],["seven_day_opus","Opus 주간","Opus"],["seven_day_sonnet","Sonnet 주간","Sonnet"]]) {
            const value = raw[field] as Record<string, unknown> | undefined;
            add(label, value?.utilization, value?.resets_at, true, models);
        }
    } else if (provider === "codex") {
        const limits = raw.rate_limit as Record<string, Record<string, unknown>> | undefined;
        for (const [key, fallback] of [["primary_window","기본"],["secondary_window","추가"]]) {
            const w = limits?.[key];
            const seconds = w?.limit_window_seconds;
            const label = seconds === 604800 ? "주간" : typeof seconds === "number" && seconds > 0 && seconds % 3600 === 0 ? seconds / 3600 + "시간" : fallback;
            add(label, w?.used_percent, w?.reset_at);
        }
    } else if (typeof raw.response === "string") {
        for (const line of raw.response.split(/\r?\n/)) {
            const [models, window, percent, reset] = line.split("\t");
            if (!["Gemini Models","Claude and GPT models"].includes(models) || !/^\d+(\.\d+)?%$/.test(percent)) continue;
            const period = window === "Weekly Limit Remaining" ? "주간" : window === "Five Hour Limit Remaining" ? "5시간" : undefined;
            if (period) {
                const group = models === "Gemini Models" ? "Gemini" : "Claude · GPT";
                add(group + " " + period, Number(percent.slice(0,-1)), reset, false, group);
            }
        }
    }
    return result;
}
