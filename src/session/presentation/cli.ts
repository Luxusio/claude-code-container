import type { SessionEvents } from "../ports/events.js";
import { setupNativeSessionCleanupSignals } from "../adapters/session-cleanup.js";

export const cliSessionEvents: SessionEvents = {
    registerCleanup: setupNativeSessionCleanupSignals,
    ownershipLost() {
        console.error("[ccc] Host session ownership monitor failed; ending this session.");
        process.exitCode = 1;
        process.emit("SIGTERM");
    },
};
