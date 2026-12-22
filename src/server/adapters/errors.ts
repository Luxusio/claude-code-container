import { CccError, type FailureOptions } from "../../failure/domain/index.js";

/** Codes are part of the web API. The message is shown to the user, so it says what to do next. */
export class ServerError extends CccError {
    constructor(code: string, message: string, details?: unknown, options: Omit<FailureOptions,"details"> = {}) {
        super(code,message,{...options,details});
        this.name = "ServerError";
    }
}
