/** Codes are part of the web API. The message is shown to the user, so it says what to do next. */
export class ServerError extends Error {
    constructor(readonly code: string, message: string, readonly details?: unknown) {
        super(message);
        this.name = "ServerError";
    }
}
