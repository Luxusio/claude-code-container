export type ServerErrorCode = "environment-not-ready" | "runtime-missing" | "unsupported" | "older-server" | "invalid" | "not-responding";
export class ServerError extends Error {
    constructor(readonly code: ServerErrorCode, message: string) {
        super(message);
        this.name = "ServerError";
    }
}
