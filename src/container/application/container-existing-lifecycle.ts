import { CccError } from "../../failure/domain/index.js";
import { containerFitness, type ContainerFitness } from "../domain/container-fitness.js";
import type {
    ContainerExistingLifecyclePorts,
    ContainerExistingLifecycleRequest,
    ContainerExistingLifecycleResult,
} from "../ports/container-existing-lifecycle.js";

/** Carries out what `containerFitness` decided about the container of this project. */
export function createContainerExistingLifecycle(ports: ContainerExistingLifecyclePorts) {
    function run(request: ContainerExistingLifecycleRequest): ContainerExistingLifecycleResult {
        const { containerName, debug, initiallyRunningContainerId, replacementGuard } = request;
        const listed = ports.listContainer(containerName);
        if (!listed.known) throw new Error("Container identity inspection failed; the existing container was preserved.");
        if (initiallyRunningContainerId && listed.containerId !== initiallyRunningContainerId) {
            throw new CccError("container", "Container observed running at startup became unavailable or changed identity; "
                + "refusing to create a replacement in the same invocation.");
        }
        const id = listed.containerId;
        if (!id) return { kind: "continue-to-create" };

        const look = (): ContainerFitness => {
            ports.assertSources();
            const fitness = ports.fitness(id);
            ports.assertSources();
            return fitness;
        };
        const now = () => ports.identity(id);
        /** It ran when this start began, or this start started it. Whoever else started it needs it. */
        let ours = initiallyRunningContainerId === id;
        /** Stops it, if it runs and nothing but this start depends on it. Answers whether it stands still. */
        const stopped = (): boolean => {
            const current = now();
            if (!current?.running) return current !== null;
            if (!ours) return false;
            ports.stop(id);
            return now()?.running === false;
        };
        const refuse = (reason: string, remedy: "anew" | "restart"): never =>
            now()?.running === false ? ports.refuseStopped(reason) : ports.refuseRunning(reason, remedy);
        const anew = (reason: string): ContainerExistingLifecycleResult => {
            let removed = false;
            replacementGuard(() => {
                if (removed) return;
                const current = ports.managedIdentity(id) ?? ports.leave(id, "nobody can prove that CCC made it for this folder");
                if (current.running && !ours) return;
                // Before the question, too: nobody should agree to lose something for a container that cannot come.
                ports.assertNewOneCanStart(reason);
                request.assertReplacementApproved({ containerId: id, running: current.running, reason });
                ports.assertSources();
                ports.report({ kind: "recreating", reason });
                if (!stopped()) return;
                ports.assertSources();
                // The engine refuses this if somebody started the container meanwhile.
                ports.remove(id);
                removed = true;
                request.onRecreate?.();
            });
            return removed ? { kind: "continue-to-create" } : refuse(reason, "anew");
        };

        let fitness = look();
        if (fitness.kind === "restart") {
            const { reason } = fitness;
            let done = false;
            replacementGuard(() => {
                ports.report({ kind: "restarting", reason });
                done = stopped();
            });
            if (!done) return refuse(reason, "restart");
            fitness = look();
        }
        if (fitness.kind === "use" && debug) ports.report({ kind: "matches", name: containerName });
        if (fitness.kind === "use" && !fitness.running) {
            if (debug) ports.report({ kind: "starting", name: containerName });
            ports.assertSources();
            const startFailure = ports.start(id);
            ours = true;
            fitness = startFailure === undefined ? look() : containerFitness({ kind: "refused-start", startFailure });
            if (fitness.kind === "use" && !fitness.running) fitness = containerFitness({ kind: "refused-start", startFailure: "it ended again at once" });
        }
        if (fitness.kind === "anew") return anew(fitness.reason);
        if (fitness.kind !== "use") return ports.leave(id, fitness.reason);
        ports.synchronize(id);
        ports.assertSources();
        ports.finish(id);
        return { kind: "joined", containerId: id };
    }

    return { run };
}
