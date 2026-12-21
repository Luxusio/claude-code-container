/** The message is shown to the user. */
export class ExtensionError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = "ExtensionError";
    }
}
