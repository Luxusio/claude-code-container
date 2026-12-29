import { appendFileSync } from "node:fs";
import { inspect } from "node:util";
import { turnLog } from "./log-file.js";
import { CccError } from "../domain/index.js";

/** What a program said can be long, and its beginning tells enough. CCC's own words end with what the user can do. */
function text(error: unknown): string {
    const lines = (error instanceof Error ? error.message : String(error)).split("\n").map(line => line.trim()).filter(Boolean);
    return error instanceof CccError ? lines.join(" ") : lines.slice(0, 3).join(" ").slice(0, 400);
}

/** The failure that matters. What went wrong while CCC cleaned up after it follows in the list. */
export function firstFailure(error: unknown): unknown {
    let first = error;
    for (let depth = 0; first instanceof AggregateError && first.errors.length > 0 && depth < 5; depth++) first = first.errors[0];
    return first;
}

/** What failed in one or two sentences: the step, and why, if the step does not say it. */
export function plainReason(error: unknown): string {
    const step = firstFailure(error), said = text(step);
    let why = step;
    for (let depth = 0; depth < 8 && why instanceof Error; depth++) {
        const next = firstFailure(why.cause);
        if (next === undefined || next === null) break;
        why = next;
    }
    const reason = text(why);
    return !reason || said.includes(reason) ? said : `${said.replace(/[.:]$/, "")}: ${reason}`;
}

/** A program may name the whole address of a proxy or a repository. */
const withoutLogins = (said: string) => said.replace(/\b((?:https?|socks\w*):\/\/)[^\s/"'<>]*@/gi, "$1");

/** Everything about a failure, for whoever looks for its cause. False if it could not be written down. */
export function keepFailure(file: string, work: string, error: unknown, now = new Date()): boolean {
    try {
        turnLog(file);
        appendFileSync(file, `${now.toISOString()} ${work}\n${withoutLogins(inspect(error, { depth: 6 }))}\n\n`, { mode: 0o600 });
        return true;
    } catch { return false; }
}
