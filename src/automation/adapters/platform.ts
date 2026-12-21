import { createHash } from "node:crypto";
import { z } from "zod";
import type { LocalTime } from "../domain/schedule.js";

export const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** Version 8: made from the text, so asking twice gives the same ID. */
export function stableUuid(text: string) {
    const h = hash("ccc-automation|" + text);
    return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}

const formats = new Map<string,Intl.DateTimeFormat>();
export function zoned(instant: number, zone: string): LocalTime {
    let format = formats.get(zone);
    if (!format) {
        format = new Intl.DateTimeFormat("en-US",{timeZone:zone,hourCycle:"h23",year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric"});
        formats.set(zone,format);
    }
    const part = Object.fromEntries(format.formatToParts(instant).map(p => [p.type,Number(p.value)]));
    return {year:part.year,month:part.month,day:part.day,hour:part.hour,minute:part.minute};
}
export const knownZone = (zone: string) => { try { zoned(0,zone); return true; } catch { return false; } };

const schemas = new WeakMap<object,z.ZodType>();
const korean = z.locales.ko().localeError;
/** Message if a value does not match a JSON Schema. */
export function invalid(schema: object, value: unknown): string | undefined {
    let known = schemas.get(schema);
    if (!known) {
        try { known = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]); }
        catch { return "이 단계의 입력 형식을 읽을 수 없습니다."; }
        schemas.set(schema,known);
    }
    const result = known.safeParse(value,{error:korean});
    if (result.success) return undefined;
    return result.error.issues.slice(0,3).map(i => (i.path.length ? i.path.join(".") + ": " : "") + i.message).join(" / ");
}
