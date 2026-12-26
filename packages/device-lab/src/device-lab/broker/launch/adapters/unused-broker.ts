import { readFileSync, readdirSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { probeDeviceRuntimeProcessLiveness } from "../../../../device-lab-process-identity.js";

const UNUSED_CHECK_MS = 60_000;
const UNUSED_AFTER_MS = 10 * 60_000;

/** Whether a session lock in the folder is held, or may be, by a process other than `except`. What cannot be read counts as held. */
export function sessionLockHeld(directory: string, except?: number): boolean {
    let names: string[];
    try { names = readdirSync(directory).filter(name => name.endsWith(".lock")); }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    return names.some(name => {
        try {
            const owner = JSON.parse(readFileSync(join(directory, name), "utf8")) as { pid?: unknown } | number;
            const pid = typeof owner === "number" ? owner : owner?.pid;
            return pid !== except && probeDeviceRuntimeProcessLiveness(pid) !== "exited";
        } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    });
}

/** Ends a broker that nobody asked anything for a while and that no session can ask any more. */
export function endUnusedBroker(server: Server, sessionsDirectory: string, end: () => void,
    { checkMs = UNUSED_CHECK_MS, afterMs = UNUSED_AFTER_MS } = {}): void {
    let running = 0, last = performance.now();
    server.on("request", (_request, response) => {
        running++;
        response.once("close", () => { running--; last = performance.now(); });
    });
    const timer = setInterval(() => {
        if (running > 0 || performance.now() - last < afterMs || sessionLockHeld(sessionsDirectory)) return;
        clearInterval(timer);
        server.close(end);
        server.closeIdleConnections();
    }, checkMs);
    timer.unref();
    server.once("close", () => clearInterval(timer));
}
