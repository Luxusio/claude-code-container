import { CccError } from "../../failure/domain/index.js";

export type RuntimeName = "docker" | "podman";

/** Foreseen on the page as well, which starts sessions in containers. */
export class ContainerEngineUnavailableError extends CccError {
    constructor(message: string) {
        super("engine-unavailable", message);
        this.name = "ContainerEngineUnavailableError";
    }
}

export function parseRuntimeOverride(
    value: string | undefined | null,
    source: "cli" | "environment",
): RuntimeName | null {
    if (value == null || value === "") return null;
    if (value === "docker" || value === "podman") return value;

    const label = source === "cli" ? "--runtime" : "CCC_RUNTIME";
    throw new Error(
        `Invalid ${label} value: '${value}'. Allowed: 'docker' or 'podman'.`,
    );
}
