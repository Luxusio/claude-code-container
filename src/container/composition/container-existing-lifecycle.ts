import { createContainerExistingLifecycle } from "../application/container-existing-lifecycle.js";
import { getRuntimeInvocation, bindNativeRuntimeInvocation, runWithNativeRuntimeInvocation } from "../../container-runtime.js";
import { ContainerRestartRequiredError } from "../../container-restart-guidance.js";
import { restoreIsolatedNetwork } from "../adapters/isolated-network.js";
import { rescueWork } from "../../credentials/adapters/kept-work.js";
import type { ContainerExistingLifecyclePorts } from "../ports/container-existing-lifecycle.js";
import { CccError } from "../../failure/domain/index.js";

type NativeLifecyclePorts = "start" | "stop" | "remove" | "reportContractMismatch"
    | "reportContractMatch" | "reportRestart" | "reportRecreation" | "reportDeferred"
    | "throwUnsafeDefer";

export interface NativeContainerExistingLifecycleContext {
    startCli: string;
    beforeStart?(): void;
    afterStart?(id: string): void;
    beforeStop?(): void;
    beforeRemove?(): void;
    requiredMountDestinations(): readonly string[];
    /** What the user can do when the engine gives this reason for not starting the container. */
    explainStartFailure?(id: string, output: string): string | undefined;
    projectPath: string;
    profile?: string;
}

export function createNativeContainerExistingLifecycle(
    ports: Omit<ContainerExistingLifecyclePorts, NativeLifecyclePorts>,
    context: NativeContainerExistingLifecycleContext,
) {
    const invocation = getRuntimeInvocation();
    const runner = bindNativeRuntimeInvocation(invocation);
    const lifecycle = createContainerExistingLifecycle({
        ...ports,
        start: (id) => {
            context.beforeStart?.();
            // Instead of the ID, which is all that the engine prints.
            console.error("Starting the stopped container...");
            const start = () => runner.spawnSync(["start", id], { stdio: ["ignore", "ignore", 2], timeout: 30_000, killSignal: "SIGKILL" });
            let started = start();
            if (!started.error && started.status !== 0 && invocation.runtime === "docker" && restoreIsolatedNetwork(runner.spawnSync, id)) started = start();
            // The output went to the terminal. Another try tells the reason, too.
            if (!started.error && started.status !== 0 && context.explainStartFailure) {
                started = runner.spawnSync(["start", id], { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000, killSignal: "SIGKILL" });
                const advice = started.error || started.status === 0 ? undefined : context.explainStartFailure(id, String(started.stderr ?? ""));
                if (advice) throw new CccError("container", advice);
            }
            if (started.error || started.status !== 0) {
                throw new Error("Stopped container could not be restarted; automatic replacement was refused.", { cause: started.error ?? new Error((started.stderr ?? "").toString() || `Runtime exited with status ${started.status}`) });
            }
            context.afterStart?.(id);
        },
        stop: (id) => {
            context.beforeStop?.();
            const stopped = runner.spawnSync(["stop", id], {
                timeout: 30_000, killSignal: "SIGKILL",
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
            });
            if (stopped.error || stopped.status !== 0) {
                throw new Error("Container replacement aborted because the idle running container could not be stopped.", { cause: stopped.error ?? new Error(stopped.stderr || `Runtime exited with status ${stopped.status}`) });
            }
        },
        remove: (id) => {
            context.beforeRemove?.();
            rescueWork(runner.spawnSync, id, invocation.runtime);
            // Ordinary rm refuses removal if an external actor starts the container.
            // Layer and bind-mount cleanup can exceed 30 seconds on Docker Desktop.
            const removed = runner.spawnSync(["rm", id], {
                timeout: 120_000, killSignal: "SIGKILL",
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
            });
            if (removed.error || removed.status !== 0) {
                throw new Error("Container replacement aborted because the stopped container could not be removed.", { cause: removed.error ?? new Error(removed.stderr || `Runtime exited with status ${removed.status}`) });
            }
        },
        reportContractMismatch: (name) => {
            console.error(`[ccc:debug] Container ${name} missing required mounts or VM run contract:`);
            for (const destination of context.requiredMountDestinations()) {
                console.error(`[ccc:debug]   required destination: ${destination}`);
            }
        },
        reportContractMatch: (name) => {
            console.error(`[ccc:debug] Container ${name} has all required mounts`);
        },
        reportRestart: (name) => {
            console.error(`[ccc:debug] Container ${name} exists, restarting`);
        },
        reportRecreation: (reason) => {
            console.error(`Recreating container (${reason})...`);
        },
        reportDeferred: (reason) => {
            console.warn(`[ccc] Container update deferred (${reason}) because the existing container is running. It will be applied after the container stops.`);
        },
        throwUnsafeDefer: (reason) => {
            throw new ContainerRestartRequiredError(reason, context.projectPath, invocation.runtime, context.profile);
        },
    });
    return {
        run: (...args: Parameters<typeof lifecycle.run>) => runWithNativeRuntimeInvocation(invocation, () => lifecycle.run(...args)),
        replace: (...args: Parameters<typeof lifecycle.replace>) => runWithNativeRuntimeInvocation(invocation, () => lifecycle.replace(...args)),
    };
}
