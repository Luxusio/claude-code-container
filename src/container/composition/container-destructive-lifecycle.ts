import { createContainerDestructiveLifecycle } from "../application/container-destructive-lifecycle.js";
import { runtimeSpawnSync, getRuntimeInvocation, runWithNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import { formatContainerLifecycleCommandHint } from "../../container-restart-guidance.js";
import { rescueWork } from "../../credentials/adapters/kept-work.js";
import { containerInspectExplicitlyNotFound } from "../adapters/container-create-lifecycle.js";
import type {
    ContainerDestructiveCommandObservation,
    ContainerDestructiveLifecycleOutcome,
    ContainerDestructiveLifecyclePorts,
} from "../ports/container-destructive-lifecycle.js";
import { CccError } from "../../failure/domain/index.js";

type NativeDestructivePorts = "stop" | "remove" | "reportNotFound" | "reportStopping"
    | "reportStopped" | "reportRemoving" | "reportRemoved" | "reportDeviceCleanupFailure"
    | "throwSessionClaims";

/** Stopping waits for the programs inside, and removing deletes the files of the container. Both take long on a busy computer. */
const COMMAND_TIMEOUT_MS = 2 * 60_000;

function commandObservation(result: unknown): ContainerDestructiveCommandObservation {
    if (!result || typeof result !== "object" || Array.isArray(result)) return { kind: "unconfirmed" };
    const receipt = result as { status?: unknown; error?: unknown; signal?: unknown };
    return {
        kind: receipt.status === 0
            && (receipt.error === undefined || receipt.error === null)
            && (receipt.signal === undefined || receipt.signal === null)
            ? "completed" : "unconfirmed",
    };
}

export function createNativeContainerDestructiveLifecycle(
    ports: Omit<ContainerDestructiveLifecyclePorts, NativeDestructivePorts>,
) {
    let timedOut = false;

    function createLifecycle(operation: "stop" | "rm", profile?: string, force = false) {
        let invocation: NativeRuntimeInvocation | undefined;
        /** A command that failed or was cut off may have done its work all the same, so the container itself decides. */
        function settle(id: string, args: string[], done: typeof containerInspectExplicitlyNotFound): ContainerDestructiveCommandObservation {
            const result = runtimeSpawnSync(args, { stdio: "inherit", timeout: COMMAND_TIMEOUT_MS, killSignal: "SIGKILL" });
            const observed = commandObservation(result);
            if (observed.kind === "completed") return observed;
            timedOut = (result?.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
            const inspected = runtimeSpawnSync(["inspect", "--format", "{{.State.Running}}", id],
                { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5_000, killSignal: "SIGKILL" });
            return done(inspected) ? { kind: "completed" } : observed;
        }
        function inRuntime<T>(operation: () => T): T {
            invocation ??= getRuntimeInvocation();
            return runWithNativeRuntimeInvocation(invocation, operation);
        }
        return createContainerDestructiveLifecycle({
            ...ports,
            sessionClaims: (prefix, fullPath, profile) => inRuntime(() => ports.sessionClaims(prefix, fullPath, profile)),
            ensureRuntime: () => inRuntime(() => ports.ensureRuntime()),
            managedIdentity: (name, path) => inRuntime(() => ports.managedIdentity(name, path)),
            stop: (id) => inRuntime(() => {
                return settle(id, ["stop", id], inspected => commandObservation(inspected).kind === "completed"
                    && String(inspected.stdout ?? "").trim() === "false");
            }),
            remove: (id) => inRuntime(() => {
                rescueWork(runtimeSpawnSync, id, invocation!.runtime, force);
                return settle(id, ["rm", id], containerInspectExplicitlyNotFound);
            }),
            reportNotFound: () => { console.log("Container not found"); },
            reportStopping: (name, fullPath) => { console.log(`Stopping container ${JSON.stringify(name)} for workspace ${JSON.stringify(fullPath)}...`); },
            reportStopped: () => { console.log("Container stopped"); },
            reportRemoving: (name, fullPath) => { console.log(`Removing container ${JSON.stringify(name)} for workspace ${JSON.stringify(fullPath)}...`); },
            reportRemoved: () => { console.log("Container removed"); },
            reportDeviceCleanupFailure: (cleanup) => {
                console.error(cleanup.kind === "observed"
                    ? `[ccc] device cleanup incomplete before container stop: ${cleanup.failed} failed`
                    : "[ccc] device cleanup unavailable before container stop");
            },
            throwSessionClaims: (count, fullPath) => {
                throw new CccError("sessions", `Container for workspace ${JSON.stringify(fullPath)} has ${count} remaining session ownership claim(s) after reconciliation; active or unobservable sessions and incomplete cleanup records are preserved.\n`
                    + "Remaining records are not necessarily active sessions. --force can interrupt active sessions and clean this project's devices; uncertain predecessor records remain unresolved.\n"
                    + `To explicitly force this operation, run in ${formatContainerLifecycleCommandHint({
                        workspacePath: fullPath, runtime: invocation!.runtime, profile, operation, force: true,
                    })}`);
            },
        });
    }

    function renderOutcome(outcome: ContainerDestructiveLifecycleOutcome): undefined {
        if (outcome.kind === "indeterminate") {
            const verb = outcome.reason === "container-stop-unconfirmed" ? "stop" : "remove";
            throw new CccError("unconfirmed", timedOut
                ? `The container engine did not ${verb} the container within ${COMMAND_TIMEOUT_MS / 60_000} minutes. It may still be working on it. Wait a moment and run the same command again.`
                : `Failed to ${verb} container.`);
        }
    }

    return {
        stop: (...args: Parameters<ReturnType<typeof createLifecycle>["stop"]>): undefined => renderOutcome(createLifecycle("stop", args[1]).stop(...args)),
        remove: (...args: Parameters<ReturnType<typeof createLifecycle>["remove"]>): undefined =>
            renderOutcome(createLifecycle("rm", args[1], args[2]?.force).remove(...args)),
    };
}
