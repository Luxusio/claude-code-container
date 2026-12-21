import { canTerminate, type Generation } from "../domain/generation.js";
import type { StartupPorts } from "../ports/startup.js";

export function createBrokerStartup(ports: StartupPorts) {
    async function capture(pid: number | null): Promise<Generation | null> {
        if (!pid || !Number.isSafeInteger(pid) || pid <= 0) return null;
        // Bound the number of native probes independently of time spent sleeping:
        // a single slow process observation must not consume every retry.
        const deadline = ports.now() + 500;
        let token: string | null = null;
        for (let attempt = 0; attempt <= 6; attempt++) {
            if (attempt) {
                const delay = Math.min(25 * 2 ** (attempt - 1), 200, deadline - ports.now());
                if (delay > 0) await ports.sleep(delay);
            }
            const identity = ports.identity(pid);
            token ||= identity?.startToken ?? ports.token(pid);
            if (identity) return { pid, identity, token };
        }
        return { pid, identity: null, token };
    }

    function cleanup(expected: Generation | null) {
        if (!expected) return { attempted: false, reason: "spawned-process-identity-unavailable" };
        const observation = ports.observe(expected);
        const token = observation.current?.startToken ?? (!expected.identity && expected.token && observation.status !== "exited"
            ? ports.token(expected.pid) : null);
        if (!canTerminate(expected, observation, token)) {
            return { attempted: false, reason: "spawned-process-identity-" + observation.status, observation };
        }
        try {
            const result = ports.terminate(expected);
            return { attempted: true, ok: result.ok, pid: expected.pid, signal: "SIGTERM",
                ...("error" in result && result.error ? { error: result.error } : {}) };
        } catch (error) {
            return { attempted: true, ok: false, pid: expected.pid, signal: "SIGTERM",
                error: error instanceof Error ? error.message : String(error) };
        }
    }
    return { capture, cleanup };
}
