import { ContainerEngineUnavailableError, parseRuntimeOverride, type RuntimeName } from "../domain/container-runtime.js";
import type { ContainerRuntimeSelectionPorts } from "../ports/container-runtime-selection.js";

export function createContainerRuntimeSelector(
    ports: ContainerRuntimeSelectionPorts,
): () => RuntimeName {
    for (const name of [
        "getExplicitOverride",
        "getEnvironmentOverride",
        "isRuntimeAvailable",
    ] as const) {
        if (typeof ports?.[name] !== "function") {
            throw new TypeError(`Container runtime selection requires a callable ${name} port.`);
        }
    }

    return () => {
        const explicitOverride = ports.getExplicitOverride();
        if (explicitOverride) return explicitOverride;

        const environmentOverride = parseRuntimeOverride(
            ports.getEnvironmentOverride(),
            "environment",
        );
        if (environmentOverride) return environmentOverride;

        if (ports.isRuntimeAvailable("podman")) return "podman";
        if (ports.isRuntimeAvailable("docker")) return "docker";

        const broken = ports.describeBroken?.();
        throw new ContainerEngineUnavailableError("No container runtime found" + (broken
            ? ` that runs. ${broken.runtime} is installed but failed (${broken.said}). Check it with: ${broken.runtime} --version. If that fails as well, install it again.`
            : ". Install podman or docker and ensure the CLI is on PATH."));
    };
}
