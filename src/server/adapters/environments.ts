import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, posix, relative, sep } from "node:path";
import { nativeArguments } from "../../agent/adapters/native.js";
import type { Provider } from "../../agent/domain/session.js";
import { getRuntimeInvocation } from "../../container-runtime.js";
import { getContainerName, getManagedProjectContainerIdentity } from "../../docker.js";
import { hostSocketAllowed } from "../../container-restart-guidance.js";
import { controlsDocker, dockerProblem, engineProblem } from "../../environment/adapters/container.js";
import { worker } from "../../environment/adapters/worker.js";
import type { EngineProblem } from "../../environment/domain/environment.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { locksDir } from "../../home-layout.js";
import { noted } from "../../failure/adapters/incidents.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { withContainerLifecycleLockAsync } from "../../session.js";
import { encodeSessionClaim, sessionClaimName, sessionClaimPrefix } from "../../session/domain/session-claims.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import { getProjectId } from "../../utils.js";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { ServerError } from "./errors.js";

const reasons: Record<EngineProblem,string> = {"engine-missing":"Docker is not installed.","engine-unavailable":"Docker is not running. Start it, then try again.","engine-unsupported":"Web terminals support Docker containers only."};
const refusal = (code: EngineProblem) => new ServerError(code,reasons[code]);
function dockerEngine() {
    let invocation: PreparedDocker["invocation"];
    try { invocation = getRuntimeInvocation(); } catch { throw refusal(engineProblem()); }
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
    if (hostSocketAllowed()) return container;
    const access = controlsDocker(container.containerId);
    if (access === undefined) throw refusal(dockerProblem());
    if (access === null) throw notReady();
    if (access) throw new ServerError("replace-needed","This project's container can control the Docker of this computer. "
        + "It was left unchanged. Replace it under execution environments first.");
    return container;
}

/** Another ccc command stops the container once no session claims it. The claim
 *  names the docker client, so it goes stale by itself when that process ends.
 *  Returns the start of that process with a new claim, and undefined if the session already has one. */
export async function claimContainer(root: string, profile: string | undefined, pid: number, session: string) {
    const prefix = sessionClaimPrefix(getProjectId(root),profile);
    return withContainerLifecycleLockAsync(prefix,() => {
        mkdirSync(locksDir(),{recursive:true,mode:0o700});
        const claim = join(locksDir(),sessionClaimName(prefix,session));
        if (existsSync(claim)) return;
        // Read back by src/session-lock-liveness.ts in any locale and time zone.
        const started = readStableProcessStart(pid);
        writeFileSync(claim,encodeSessionClaim(pid,started),{mode:0o600,flag:"wx"});
        return {started};
    },5000);
}
/** Protects the container while a shell of the page runs, and stops it afterwards like any last CCC session. */
export async function protectShell(root: string, profile: string | undefined, pid: number, session: string) {
    const claim = await claimContainer(root,profile,pid,session);
    if (claim) worker().shell(root,profile ?? "default",pid,claim.started,error => noted("A container may keep running after its shell",error));
}

/** Finds a program the way a shell would, so a missing CLI is reported before a session exists. */
export function executable(name: string, env: Record<string,string>) {
    for (const directory of (env.PATH ?? "").split(delimiter)) {
        if (!isAbsolute(directory)) continue;
        const path = join(directory,name);
        try {
            accessSync(path,constants.X_OK);
            if (statSync(path).isFile()) return path;
        } catch { /* next */ }
    }
    throw new ServerError("runtime-missing",name + " is not installed on this computer.");
}
const agents: Provider[] = ["claude","codex","antigravity"];
/** Agents whose program a start on this computer would not find now. */
export function missingAgents() {
    const env = terminalEnvironment(homedir());
    return agents.filter(provider => {
        const [program] = nativeArguments(provider,"");
        try { executable(program,env); return false; } catch { return true; }
    });
}
