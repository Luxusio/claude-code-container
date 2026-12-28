import { askedVariable, ending } from "../domain/asked.js";

/** Ends this process as SIGTERM would, once the process that started it asks. The variable is not for anything that is started here. */
export function endWhenAsked() {
    const asked = process.env[askedVariable] !== undefined;
    delete process.env[askedVariable];
    if (!asked || !process.channel) return;
    process.on("message",message => {
        // Without a handler there is nothing to clean up yet, and nobody would react.
        if (message === ending && !process.emit("SIGTERM")) process.exit(143);
    });
    // To listen must not keep it alive.
    process.channel.unref();
}
