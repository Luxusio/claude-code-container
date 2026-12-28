import { readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { join } from "node:path";
import { recordedDeviceRuntimeStartEnded } from "../../../../device-lab-process-identity.js";

const UNUSED_CHECK_MS = 60_000;
const UNUSED_AFTER_MS = 10 * 60_000;

/** Whether a session lock in the folder is held, or may be, by a process other than `except`. What cannot be read counts as held. */
export function sessionLockHeld(directory: string, except?: number): boolean {
    let names: string[];
    try { names = readdirSync(directory).filter(name => name.endsWith(".lock")); }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    return names.some(name => {
        try {
            const owner = JSON.parse(readFileSync(join(directory, name), "utf8")) as { pid?: unknown; startToken?: unknown } | number;
            const pid = typeof owner === "number" ? owner : owner?.pid;
            return pid !== except && !recordedDeviceRuntimeStartEnded(pid, typeof owner === "number" ? null : owner?.startToken);
        } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    });
}

interface Work { running: number; last: number }
const workOf = new WeakMap<Server, Work>();
function work(server: Server): Work {
    let entry = workOf.get(server);
    if (!entry) workOf.set(server, entry = { running: 0, last: performance.now() });
    return entry;
}

/** Counts a request as running until its work is done, which can be long after the one who asked hung up. */
export function countedRequests(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
    return async function (this: Server, request: IncomingMessage, response: ServerResponse): Promise<void> {
        const entry = work(this);
        entry.running++;
        try { await handle(request, response); }
        finally { entry.running--; entry.last = performance.now(); }
    };
}

/** Ends a broker that nobody asked anything for a while and that no session can ask any more. Its requests go through `countedRequests`. */
export function endUnusedBroker(server: Server, sessionsDirectory: string, end: () => void,
    { checkMs = UNUSED_CHECK_MS, afterMs = UNUSED_AFTER_MS } = {}): void {
    const entry = work(server);
    const timer = setInterval(() => {
        if (entry.running > 0 || performance.now() - entry.last < afterMs || sessionLockHeld(sessionsDirectory)) return;
        clearInterval(timer);
        server.close(end);
        server.closeIdleConnections();
    }, checkMs);
    timer.unref();
    server.once("close", () => clearInterval(timer));
}
