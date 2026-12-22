import { kindOf, type Kind } from "./kinds.js";

export interface FailureOptions {
    /** Only where the code alone does not say it. */
    kind?: Kind;
    details?: unknown;
    cause?: unknown;
}
/** A failure that somebody foresaw. Its message is shown to the user, so it says what to do next. Any other exception is a defect. */
export class CccError extends Error {
    readonly kind: Kind;
    readonly details?: unknown;
    constructor(readonly code: string, message: string, {kind,details,cause}: FailureOptions = {}) {
        super(message,cause === undefined ? undefined : {cause});
        this.name = "CccError";
        this.kind = kind ?? kindOf(code) ?? "state";
        if (details !== undefined) this.details = details;
    }
}
