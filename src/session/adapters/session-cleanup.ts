import { readFileSync, statSync } from "fs";
import { constants } from "os";
import { bindNativeRuntimeInvocation } from "../../runtime/adapters/container-runtime-invocation.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { captureNativeSessionOwnership, removeCapturedNativeSessionOwnership } from "./session-ownership.js";
import { CleanupResponsibilityIncomplete } from "../domain/session-claims.js";
import { sessionLockOwner } from "../domain/session-lock.js";
import type { NativeRuntimeInvocation } from "../../runtime/ports/container-runtime-invocation.js";
import type { LeftDuty } from "../ports/session-claims.js";
import type { SessionOwnershipReceipt } from "../ports/session-ownership.js";
import type { SessionDeviceCleanupCounts, SessionDeviceCleanupFailure } from "../ports/session-cleanup.js";
import { cleanupOwnerDevices } from "../../device-lab-cleanup.js";
import { processStartToken } from "../../session-lock-liveness.js";

/** The shell of a page is a docker client, whose new claim has no ownership kind. The process that can stop the
 *  container for it registers about a second later. Older claims of this kind have no such process. */
export function awaitsCleanupSuccessor(lockFile: string): boolean {
    try {
        const owner = sessionLockOwner(readFileSync(lockFile, "utf8"));
        return !!owner && owner.ownershipKind === undefined && Date.now() - statSync(lockFile).mtimeMs < 10_000;
    } catch { return false; }
}

export function cleanupNativeSessionDevices(projectPath: string, timeoutMs: number, profile?: string): SessionDeviceCleanupCounts {
    const counts = { stopped: 0, skipped: 0, failed: 0 };
    for (const result of cleanupOwnerDevices(projectPath, timeoutMs, profile).results) {
        counts[result.status]++;
    }
    return counts;
}

export function removeNativeOwnedSessionClaim(lockFile: string): undefined {
    let receipt: SessionOwnershipReceipt;
    try { receipt = captureNativeSessionOwnership(lockFile); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return undefined;
    }
    const owner = sessionLockOwner(Buffer.from(receipt.bytes, "base64").toString("utf8"));
    if (owner?.ownershipKind !== "direct" || owner.pid !== process.pid
        || !owner.startToken || owner.startToken !== processStartToken(process.pid)) {
        throw new CleanupResponsibilityIncomplete("Raw claim removal requires this process's direct claim; "
            + "monitored or uncertain responsibility must be settled before retirement.");
    }
    // The public facade or cleanup composition supplies the already-held guard.
    removeCapturedNativeSessionOwnership(receipt);
    return undefined;
}

export function reportNativeSessionDeviceCleanupFailure(failure: SessionDeviceCleanupFailure): undefined {
    if (failure.kind === "reported-failures") {
        console.error("[ccc] device cleanup failed during session cleanup: one or more devices failed to clean up");
        return undefined;
    }
    const { error } = failure;
    console.error(`[ccc] device cleanup failed during session cleanup: ${error instanceof Error ? error.message : String(error)}`);
}

/** For a session that ended before it could do this. */
export function settleNativeLeftDuty({ containerId, runtimeInvocation, projectPath, profile }: LeftDuty): undefined {
    try {
        const { failed } = cleanupNativeSessionDevices(projectPath, 5000, profile);
        if (failed) reportNativeSessionDeviceCleanupFailure({ kind: "reported-failures", failedDevices: failed });
    } catch (error) { reportNativeSessionDeviceCleanupFailure({ kind: "exception", error }); }
    return stopNativeSessionContainer(() => containerId, runtimeInvocation);
}

/** A warning: the session that ends now has done its own part. */
export function reportNativeLeftDutyFailure({ containerId, runtimeInvocation: { runtime, transport } }: LeftDuty, error: unknown, givenUp: boolean): undefined {
    const id = containerId.slice(0, 12), at = transport.kind === "docker" ? ` --host ${transport.host}` : "";
    console.error(`[ccc] Warning: container ${id} of an earlier session could not be stopped: ${error instanceof Error ? error.message : String(error)}\n`
        + `[ccc] ${givenUp ? "CCC does not try it again." : "CCC tries it again after the next session of this project."} `
        + `If it still runs, stop it with: ${runtime}${at} stop ${id}`);
}

export function stopNativeSessionContainer(readContainerId: () => string | null, runtimeInvocation: NativeRuntimeInvocation): undefined {
    const runner = bindNativeRuntimeInvocation(runtimeInvocation);
    const containerId = readContainerId();
    if (!containerId || !/^[a-f0-9]{64}$/i.test(containerId)) {
        throw new Error("Container shutdown target is not a full container ID; session cleanup remains incomplete.");
    }
    const listed = runner.spawnSync(["ps", "-aq", "--no-trunc", "-f", `id=${containerId}`], {
        encoding: "utf8", stdio: "pipe", timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4096,
    });
    if (readContainerId() !== containerId) {
        throw new Error("Container shutdown target changed; session cleanup remains incomplete.");
    }
    if (listed.error || listed.signal || listed.status !== 0 || typeof listed.stdout !== "string") {
        const name = runtimeInvocation.runtime === "podman" ? "Podman" : "Docker";
        throw new ContainerEngineUnavailableError(`${name} does not answer any more, so the session has ended. Your project files are safe. `
            + `Start ${name} and run the same command again. CCC then also looks after the container that this session left.`);
    }
    const observedId = listed.stdout.trim();
    if (observedId !== "" && observedId !== containerId) {
        throw new Error("Container shutdown state is ambiguous; session cleanup remains incomplete.");
    }
    if (readContainerId() !== containerId) {
        throw new Error("Container shutdown target changed; session cleanup remains incomplete.");
    }
    if (observedId === "") return undefined;
    const result = runner.spawnSync(["stop", containerId], {
        stdio: "ignore", timeout: 30_000, killSignal: "SIGKILL",
    });
    if (result.error || result.signal || result.status !== 0) {
        const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
        const errorCode = typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "unknown";
        throw new Error(`Container shutdown failed (status=${result.status ?? "unknown"}, signal=${result.signal ?? "none"}, error=${errorCode}); session cleanup remains incomplete.`);
    }
}

/** Ctrl+C also reaches the program that this process waits for, and `docker exec` then ends as if it had succeeded, with nothing said.
 *  The handlers of this process run only once the event loop has looked for signals, which it surely has after two turns. */
export async function waitingSignalsHandled(): Promise<void> {
    for (let turn = 0; turn < 2; turn++) await new Promise<void>(next => { setImmediate(next); });
}

export function setupNativeSessionCleanupSignals(cleanupSession: () => void | Promise<void>): () => void {
    let completion: Promise<void> | null = null;
    let finished = false;
    let disposed = false;
    // A caller must see that a signal ended this command, as every shell reports it.
    let interrupted = 0;
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const handlers = new Map<NodeJS.Signals, () => void>();
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    };
    const exit = () => {
        finished = true;
        dispose();
        process.exit(process.exitCode ?? interrupted);
    };
    const fail = (error: unknown) => {
        process.exitCode = 1;
        try { console.error("[ccc] Session signal cleanup failed:", error); }
        catch { /* Reporting must not interrupt controlled cleanup completion. */ }
        exit();
    };
    const cleanup = (signal: NodeJS.Signals) => {
        if (finished || disposed) return;
        interrupted ||= 128 + constants.signals[signal];
        if (completion) {
            process.once(signal, handlers.get(signal)!);
            return;
        }
        // Pressed once more, it must not cut off what ends the session, such as the stop of the container.
        process.once(signal, handlers.get(signal)!);
        let result: void | Promise<void>;
        try { result = cleanupSession(); }
        catch (error) { return fail(error); }
        if (!result) return exit();
        completion = result.then(exit, fail);
    };

    for (const signal of signals) {
        const handler = () => cleanup(signal);
        handlers.set(signal, handler);
        process.once(signal, handler);
    }
    return dispose;
}
