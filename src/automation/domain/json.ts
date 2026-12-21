export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};
export type JsonObject = {[key: string]: Json};

/** The code is part of the web API. The message is shown to the user. */
export class AutomationError extends Error {
    constructor(readonly code: string, message: string, readonly details?: unknown) {
        super(message);
        this.name = "AutomationError";
    }
}
export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
/** Key order does not matter: equal content gives equal text. */
export function canonical(value: Json | undefined): string {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (isObject(value)) return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
    return JSON.stringify(value) ?? "null";
}
