import { AutomationError, type JsonObject } from "./json.js";

export type Schedule = {zone: string; missed: "once" | "skip"} & ({every: number} | {time: string; days: number[]});
export interface LocalTime { year: number; month: number; day: number; hour: number; minute: number }
/** Wall clock of a zone at an instant, whole minutes. */
export type Zoned = (instant: number, zone: string) => LocalTime;
const minute = 60000, day = 86400000;

export function schedule(settings: JsonObject): Schedule {
    const {zone,missed = "once",every,time,days} = settings;
    const bad = (text: string) => new AutomationError("invalid",text);
    if (typeof zone !== "string" || !zone) throw bad("시간대를 선택하세요.");
    if (missed !== "once" && missed !== "skip") throw bad("놓친 실행을 처리할 방법을 선택하세요.");
    if (every !== undefined) {
        if (typeof every !== "number" || !Number.isInteger(every) || every < 1 || every > 1440) throw bad("간격은 1분에서 1440분 사이입니다.");
        return {zone,missed,every};
    }
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad("시각을 HH:MM으로 적으세요.");
    if (!Array.isArray(days) || !days.length || !days.every(d => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6)) throw bad("요일을 하나 이상 선택하세요.");
    return {zone,missed,time,days:days as number[]};
}

/** Milliseconds as if the wall clock were UTC. */
function civil({year,month,day:date,hour,minute:min}: LocalTime) {
    const y = month <= 2 ? year - 1 : year, era = Math.floor(y / 400), yoe = y - era * 400;
    const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + date - 1;
    const days = era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
    return days * day + hour * 3600000 + min * minute;
}
/** A time that a clock change skips runs right after the change. A repeated time runs the first time only. */
function instantOf(wall: number, zone: string, zoned: Zoned) {
    const offset = (instant: number) => civil(zoned(instant,zone)) - Math.floor(instant / minute) * minute;
    const before = offset(wall - day), after = offset(wall + day);
    const matching = [wall - before,wall - after].filter(t => civil(zoned(t,zone)) === wall);
    return matching.length ? Math.min(...matching) : wall - before;
}
/** First due time after `after`. */
export function nextDue(s: Schedule, after: number, zoned: Zoned): number {
    if ("every" in s) return (Math.floor(after / (s.every * minute)) + 1) * s.every * minute;
    const today = Math.floor(civil(zoned(after,s.zone)) / day);
    const [hour,min] = s.time.split(":").map(Number);
    for (let n = today - 1;; n++) {
        const weekday = ((n + 4) % 7 + 7) % 7; // 1970-01-01 was a Thursday
        if (!s.days.includes(weekday)) continue;
        const due = instantOf(n * day + hour * 3600000 + min * minute,s.zone,zoned);
        if (due > after) return due;
    }
}
/** The newest due time in (after, now] only: a computer that slept for a week runs once, not seven times. */
export function lastDue(s: Schedule, after: number, now: number, zoned: Zoned): number | undefined {
    if ("every" in s) { const due = Math.floor(now / (s.every * minute)) * s.every * minute; return due > after ? due : undefined; }
    let found: number | undefined;
    for (let due = nextDue(s,Math.max(after,now - 9 * day),zoned); due <= now; due = nextDue(s,due,zoned)) found = due;
    return found;
}
/** What to run now. A time counts as missed when it is more than 90 seconds late. */
export function dueNow(s: Schedule, after: number, now: number, zoned: Zoned): {due: number; late: boolean} | undefined {
    const due = lastDue(s,after,now,zoned);
    if (due === undefined) return undefined;
    const late = now - due > 90000;
    return late && s.missed === "skip" ? undefined : {due,late};
}
