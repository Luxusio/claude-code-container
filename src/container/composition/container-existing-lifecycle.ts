import { createContainerExistingLifecycle } from "../application/container-existing-lifecycle.js";
import { containerEngineFailureHint, getRuntimeInvocation, bindNativeRuntimeInvocation, runWithNativeRuntimeInvocation, type BoundNativeRuntimeRunner } from "../../container-runtime.js";
import { ContainerRestartRequiredError } from "../../container-restart-guidance.js";
import { restoreIsolatedNetwork } from "../adapters/isolated-network.js";
import { rescueWork } from "../../credentials/adapters/kept-work.js";
import type { ContainerExistingLifecyclePorts } from "../ports/container-existing-lifecycle.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { CccError } from "../../failure/domain/index.js";

type NativeLifecyclePorts = "start" | "assertNewOneCanStart" | "stop" | "remove" | "report" | "refuseRunning" | "refuseStopped" | "leave";

export interface NativeContainerExistingLifecycleContext {
    beforeStart?(): void;
    /** Answers what went wrong, if the container did not stay. */
    afterStart?(id: string): string | undefined;
    beforeStop?(): void;
    beforeRemove?(): void;
    /** Tries with `run` whether the engine can start what a new container would be, with the arguments of a real one. */
    tryNewOne(run: (args: readonly string[], answered: () => void) => void): void;
    projectPath: string;
    profile?: string;
}

/** The first container of a new image is unpacked during this call, which takes minutes on a slow disk. */
const TRY_TIMEOUT_MS = 10 * 60_000;

/** Runs a container that ends at once. `answered`: the engine is done with it, which nobody knows after a timeout or if Ctrl+C cut it off. `needed`: why the old one cannot go on. Nothing of the old container has changed when this throws. */
export function tryContainer(runner: Pick<BoundNativeRuntimeRunner, "spawnSync" | "invocation">, args: readonly string[], answered: () => void, needed?: string): void {
    const { runtime } = runner.invocation;
    const tried = runner.spawnSync(args, { stdio: ["ignore", "ignore", "pipe"], timeout: TRY_TIMEOUT_MS, killSignal: "SIGKILL" });
    const isStopped = (tried.error as NodeJS.ErrnoException | undefined)?.code === "ECANCELED";
    if (!tried.error && tried.status !== null || isStopped && tried.pid === 0) answered();
    if (isStopped) throw new CccError("container", "Stopped. The container of this project and its files were left as they are. To go on, run the same command again.", { cause: tried.error });
    if (!tried.error && tried.status === 0) return;
    // Docker adds a pointer to its help.
    const said = String(tried.stderr ?? "").replace(/^(?:Run|See) 'docker run --help'.*$/m, "").trim(), engine = containerEngineFailureHint(said);
    if (engine) throw new ContainerEngineUnavailableError(engine);
    const wayOn = /docker-init|tini|catatonit/.test(said) ? `Install ${runtime === "podman" ? "catatonit" : "docker-init (tini)"}`
        : `${said ? "Put right what is named above. If that is nothing you can change, restart" : "Restart"} ${runtime}`;
    throw new CccError("container", (needed ? `The container of this project cannot go on (${needed}), and ${runtime} cannot start a new one either` : `${runtime} cannot start a new container for this project now`)
        + `${said ? `:\n${said}\n` : ". "}`
        + `The old one and its files were left as they are. ${wayOn}, then try again.`, { cause: tried.error });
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
            const refused = () => !started.error && started.status !== null && started.status !== 0;
            if (refused() && invocation.runtime === "docker" && restoreIsolatedNetwork(runner.spawnSync, id)) started = start();
            // The output went to the terminal. Another try tells the reason, too.
            if (refused()) {
                started = runner.spawnSync(["start", id], { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000, killSignal: "SIGKILL" });
            }
            // Without an answer it may be starting still.
            if (started.error || started.status === null) {
                throw new Error("The engine did not say whether the stopped container started. It was left as it is.", { cause: started.error });
            }
            const said = String(started.stderr ?? "").trim();
            const engine = started.status !== 0 ? containerEngineFailureHint(said) : undefined;
            if (engine) throw new ContainerEngineUnavailableError(engine);
            return started.status !== 0 ? said || `it ended with ${started.status}` : context.afterStart?.(id);
        },
        assertNewOneCanStart: (reason) => { context.tryNewOne((args, answered) => { tryContainer(runner, args, answered, reason); }); },
        stop: (id) => {
            context.beforeStop?.();
            const stopped = runner.spawnSync(["stop", id], {
                timeout: 30_000, killSignal: "SIGKILL",
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
            });
            if (stopped.error || stopped.status !== 0) {
                throw new Error("The container could not be stopped. It was left as it is.", { cause: stopped.error ?? new Error(stopped.stderr || `Runtime exited with status ${stopped.status}`) });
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
        report: (event) => {
            console.error("name" in event ? event.kind === "matches" ? `[ccc:debug] Container ${event.name} is used as it is` : `[ccc:debug] Container ${event.name} exists, starting`
                : event.kind === "restarting" ? `Restarting the container, because ${event.reason}. No files are lost.`
                : `Recreating container (${event.reason})...`);
        },
        refuseRunning: (reason, remedy) => {
            throw new ContainerRestartRequiredError(reason, context.projectPath, invocation.runtime, context.profile, remedy);
        },
        refuseStopped: (reason) => {
            throw new CccError("container", `The container of this project cannot be used (${reason}), and another CCC session may still need it. It was left as it is. `
                + "Close the other CCC sessions of this project, then run the same command again.");
        },
        leave: (id, reason) => {
            const short = id.slice(0, 12);
            throw new CccError("container", `The container of this project was left as it is, because ${reason}. Try the same command again. `
                + `If it stays like this, copy what you need out of it (${invocation.runtime} cp ${short}:/path/in/the/container .), then remove it with `
                + `ccc rm, or if that refuses with ${invocation.runtime} rm -f ${short}. The next ccc makes a new one.`);
        },
    });
    return {
        run: (...args: Parameters<typeof lifecycle.run>) => runWithNativeRuntimeInvocation(invocation, () => lifecycle.run(...args)),
    };
}
