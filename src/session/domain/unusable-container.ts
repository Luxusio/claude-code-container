import type { SessionAcquisitionInspection } from "../ports/session-acquisition.js";

/** What the user can do about a container that no session may join, where trying again alone does not help. Undefined: it may. */
export function wayOn({ reason, runtime }: SessionAcquisitionInspection, name: string): string | undefined {
    if (reason === "container-paused") return `The container of this project is paused. Continue it with: ${runtime} unpause ${name}`;
    if (reason === "container-not-managed" || reason === "project-path-mismatch") {
        return `A container that CCC did not make for this project has the name ${name}, which CCC needs here. It was left as it is. `
            + `To keep it, give it another name: ${runtime} rename ${name} another-name. Then run the same command again.`;
    }
    if (reason === "project-bind-unverified" || reason === "project-identity-mismatch") {
        return `CCC could not make sure that the container ${name} has the folder that is at this path now. The folder may have been moved or replaced since. The container was left as it is. `
            + `Exit the CCC sessions of this project that are still open, then run the same command again. If it stays like this, copy what you need out of the container (${runtime} cp ${name}:/path/in/the/container .) `
            + "and remove it with ccc rm. The next ccc makes a new one.";
    }
    return undefined;
}
