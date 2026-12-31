/** What is left of one limit, in percent. `models`: set when the window limits only one model group. */
export interface LimitWindow {
    label: string;
    remaining: number;
    reset?: number;
    models?: string;
}

/** One rate-limit bucket from `agy usage --json` (`command.data.groups[].buckets[]`). */
export interface AgyUsageBucket {
    id?: string;
    name?: string;
    window?: string;
    remaining_fraction: number;
    reset_time?: string;
}

/** One model group from `agy usage --json` (`command.data.groups[]`). */
export interface AgyUsageGroup {
    name: string;
    buckets: readonly AgyUsageBucket[];
}

const maxWindows = 10;

function agyWindowRank(span: string | undefined): number {
    const raw = (span ?? "").trim().toLowerCase();
    const minutes = /^(\d+)m$/.exec(raw);
    if (minutes) return Number(minutes[1]);
    const hours = /^(\d+)h$/.exec(raw);
    if (hours) return Number(hours[1]) * 60;
    if (raw === "daily") return 24 * 60;
    const days = /^(\d+)d$/.exec(raw);
    if (days) return Number(days[1]) * 24 * 60;
    if (raw === "weekly" || raw === "1w") return 7 * 24 * 60;
    const weeks = /^(\d+)w$/.exec(raw);
    if (weeks) return Number(weeks[1]) * 7 * 24 * 60;
    return Number.MAX_SAFE_INTEGER;
}

function agyWindowLabel(span: string | undefined, name: string | undefined): string {
    const raw = (span ?? "").trim(), lower = raw.toLowerCase();
    if (lower === "weekly" || lower === "7d" || lower === "1w") return "주간";
    if (lower === "daily") return "1일";
    const hours = /^(\d+)h$/.exec(lower);
    if (hours) return Number(hours[1]) + "시간";
    const days = /^(\d+)d$/.exec(lower);
    if (days) return Number(days[1]) + "일";
    const minutes = /^(\d+)m$/.exec(lower);
    if (minutes) return Number(minutes[1]) + "분";
    const weeks = /^(\d+)w$/.exec(lower);
    if (weeks) return Number(weeks[1]) + "주";
    if (raw) return raw.slice(0,40);
    const fallback = (name ?? "").trim();
    return fallback ? fallback.slice(0,40) : "한도";
}

function agyRemaining(fraction: number): number {
    const clamped = Math.min(1,Math.max(0,fraction));
    if (clamped <= 0) return 0;
    const rounded = Math.round(clamped * 100);
    return rounded > 0 ? rounded : 0.1;
}

/** Turns `agy usage --json` model groups into CCC limit windows (shorter window first per group, capped at 10). */
export function agyQuotaWindows(groups: readonly AgyUsageGroup[]): LimitWindow[] {
    const out: LimitWindow[] = [];
    for (const group of groups) {
        const models = group.name.trim().slice(0,100);
        if (!models) continue;
        const sorted = [...group.buckets]
            .map((bucket,index) => ({bucket,index,rank:agyWindowRank(bucket.window)}))
            .sort((a,b) => a.rank - b.rank || a.index - b.index);
        for (const {bucket} of sorted) {
            if (!Number.isFinite(bucket.remaining_fraction)) continue;
            const ms = typeof bucket.reset_time === "string" && bucket.reset_time.trim() ? Date.parse(bucket.reset_time) : NaN;
            out.push({
                label:agyWindowLabel(bucket.window,bucket.name),
                remaining:agyRemaining(bucket.remaining_fraction),
                ...(Number.isFinite(ms) && ms > 0 ? {reset:ms} : {}),
                models,
            });
            if (out.length >= maxWindows) return out;
        }
    }
    return out;
}
