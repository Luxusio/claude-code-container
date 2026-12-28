import { posix, relative, sep } from "node:path";
import { getRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import { getContainerName, getManagedProjectContainerIdentity } from "../../docker.js";
import { hostSocketAllowed } from "../../docker-access.js";
import { controlsDocker, hasProject, dockerProblem, engineProblem } from "../../environment/adapters/container.js";
import type { EngineProblem } from "../../environment/domain/environment.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { getProjectId } from "../../utils.js";
import { ServerError } from "./errors.js";

// Everything here waits synchronously for Docker, often for seconds. The server asks through `containers.ts`, which runs it in a thread.

const reasons: Record<EngineProblem,string> = {"engine-missing":"Docker is not installed.","engine-unavailable":"Docker is not running. Start it, then try again.","engine-unsupported":"Web terminals support Docker containers only."};
const refusal = (code: EngineProblem) => new ServerError(code,reasons[code]);
/** The container engine of this computer, whichever it is. */
export const engine = (): NativeRuntimeInvocation => getRuntimeInvocation();
function dockerEngine() {
    let invocation: NativeRuntimeInvocation;
    try { invocation = engine(); } catch { throw refusal(engineProblem()); }
    if (invocation.runtime !== "docker") throw refusal("engine-unsupported");
    return invocation;
}

const notReady = () => new ServerError("environment-not-ready","This project's container is not running. Prepare it under execution environments first.");
/** The project's own container, only if it already runs. Creates and starts nothing. For sessions that are in it already. */
export function runningContainer(root: string, cwd: string, profile?: string): PreparedDocker {
    const invocation = dockerEngine();
    let identity: ReturnType<typeof getManagedProjectContainerIdentity>;
    try { identity = getManagedProjectContainerIdentity(getContainerName(root,profile),root); }
    catch (error) { throw error instanceof ContainerEngineUnavailableError ? refusal(dockerProblem()) : error; }
    if (!identity?.running) throw notReady();
    const path = relative(root,cwd).split(sep).join("/");
    return {invocation,containerId:identity.containerId,cwd:posix.join("/project",getProjectId(root),path)};
}

/** The same for a new session. Containers of older versions can control the Docker of this computer, so nothing new joins them unasked. */
export function preparedContainer(root: string, cwd: string, profile?: string): PreparedDocker {
    const container = runningContainer(root,cwd,profile);
    if (hasProject(container.containerId,root) === false) throw notReady();
    if (hostSocketAllowed(root)) return container;
    const access = controlsDocker(container.containerId);
    if (access === undefined) throw refusal(dockerProblem());
    if (access === null) throw notReady();
    if (access) throw new ServerError("replace-needed","This project's container can control the Docker of this computer. "
        + "It was left unchanged. Replace it under execution environments first.");
    return container;
}
