import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ensureDirs, runWorktreeLifecycleOperation } from "../../index.js";
import { createContainerExec } from "../../container/application/container-exec.js";
import { createNativeContainerDestructiveLifecycle } from "../../container/composition/container-destructive-lifecycle.js";
import { createNativeContainerExecPorts } from "../../container/composition/container-exec.js";
import type { ContainerExecPorts } from "../../container/ports/container-exec.js";
import { bindNativeRuntimeInvocation, getRuntimeInvocation, runWithNativeRuntimeInvocation } from "../../container-runtime.js";
import { cleanupOwnerDevices } from "../../device-lab-cleanup.js";
import { ensureDockerRunning, getContainerIdentity, getContainerName, inspectSessionContainerOwnership, prepareProjectContainerStartup } from "../../docker.js";
import { normalizeProfile } from "../../home-layout.js";
import { getSessionLockClaimsForContainer, observeActiveSessionsForContainer, withContainerLifecycleLock } from "../../session.js";
import { getProjectId } from "../../utils.js";
import { isWorktreeWorkspace } from "../../worktree.js";
import { claimKey, containerPrefix, keeper, observeContainer, readClaim } from "../adapters/container.js";
import type { Job, Phase } from "../domain/environment.js";

export class JobError extends Error {
    constructor(readonly code: string, message: string) { super(message); }
}
type Progress = (phase: Phase) => void;
const entry = fileURLToPath(new URL("../../index.js",import.meta.url));

/** Ends when the container does. Its claim keeps the container while no session is open. */
async function whileRunning(id: string) {
    const runner = bindNativeRuntimeInvocation(getRuntimeInvocation());
    for (;;) {
        const child = runner.spawn(["wait",id],{stdio:"ignore"});
        const abandon = () => { child.kill(); };
        process.once("exit",abandon);
        await new Promise<void>(done => { child.once("error",() => done()); child.once("close",() => done()); });
        process.removeListener("exit",abandon);
        // Only the lost connection of a waiting client must not end the environment.
        if (!getContainerIdentity(id)?.running) return;
        await delay(1000);
    }
}

/** The start of every ccc command, with its locks, mount checks and worktree protection. Differences:
 *  nothing of the project runs (no mise trust or install), an existing container is never replaced,
 *  and instead of a command the claim stays until the container ends. */
export async function prepare(job: Job, progress: Progress, ready: () => void) {
    const {root} = job, profile = normalizeProfile(job.profile);
    progress("checking");
    const before = observeContainer(root,job.profile);
    if (before.state === "unavailable") throw new JobError("engine-unavailable","Docker is not available. Start it, then try again.");
    if (before.state === "unverified") throw new JobError("container-unverified","The container with this name could not be verified as this project's own. It was left unchanged.");
    if (before.state === "running" && before.kept) return ready();
    if (before.socket && process.env.CCC_DOCKER_SOCKET !== "1")
        throw new JobError("replace-needed","The existing container can control the Docker of this computer. It was left unchanged. Replace it to continue without that access.");
    let refused = false;
    const native = createNativeContainerExecPorts({ensureDirectories:ensureDirs,ensureProjectTools:async () => undefined,assetDirectory:dirname(entry),trustedCliPath:entry});
    const ports: ContainerExecPorts<string> = {...native,
        acquireOwnership:(request,inspect) => native.acquireOwnership({...request,toolName:keeper},inspect),
        prepareContainer(restriction) {
            progress("image");
            const startup = native.prepareContainer(restriction);
            return {...startup,start(...args) {
                progress("starting");
                // Replacing loses files. That is a request of its own.
                args[6] = () => { refused = true; return false; };
                const name = startup.start(...args);
                refused = false; // A running container that is still compatible is used as it is.
                return name;
            }};
        },
        report(event) { if (event.kind === "progress" && (event.phase === "uv" || event.phase === "clipboard")) progress("setup"); },
        installProjectTools() { /* The user trusts and installs mise tools. */ },
        // Sessions connect the clipboard and pass their environment themselves.
        ensureClipboard:async () => null,
        observeCommandEnvironment:() => ({forwarded:[],skippedKeys:[],containerMarker:["container","docker"],hostLangPresent:true}),
        prepareCommand:intent => intent.target,
        prepareCodexCommand:() => ({ok:true}),
        disposeCommand() { /* Nothing was written. */ },
        async launchCommand(id) { ready(); await whileRunning(id); return 0; },
    };
    try { await runWithNativeRuntimeInvocation(getRuntimeInvocation(),() => createContainerExec(ports).exec(root,[keeper],{interactive:false},profile)); }
    catch (failure) {
        const error: unknown = failure instanceof AggregateError ? failure.errors[0] : failure;
        if (refused || native.isRestartRequired((error as Error).cause ?? error) || native.isRestartRequired(error))
            throw new JobError("replace-needed","The existing container no longer matches this CCC version or its settings. It was left unchanged. Replace it to continue.");
        throw error;
    }
}

function lifecycle(job: Job) {
    const accepts = (prefix: string, name: string) => job.accepted.includes(claimKey(name)) || readClaim(prefix,name).tool === keeper;
    return createNativeContainerDestructiveLifecycle({
        resolvePath:path => path,projectId:getProjectId,containerName:getContainerName,
        withLifecycleLock:withContainerLifecycleLock,
        // Compared under the lock that every new session needs, so nobody slips in between.
        sessionClaims(prefix,projectPath,profile) {
            const names = getSessionLockClaimsForContainer(prefix,{projectPath,profile,inspectContainer:() => inspectSessionContainerOwnership(projectPath,profile)});
            if (names.some(name => !accepts(prefix,name))) throw new JobError("changed","Another session started meanwhile. Nothing was ended. Check again what is affected.");
            return [];
        },
        ensureRuntime:() => { ensureDockerRunning(); },
        managedIdentity(_name,path) {
            const found = inspectSessionContainerOwnership(path,normalizeProfile(job.profile));
            if (!found.known || found.requiresLiveVerification) throw new JobError("container-unverified","The container could not be verified as this project's own. It was left unchanged.");
            if (found.containerId && found.containerId !== job.expected) throw new JobError("changed","The container was replaced meanwhile. Nothing was ended. Check again what is affected.");
            return found.containerId ? {containerId:found.containerId,running:found.running === true} : null;
        },
        cleanupDevices(path,timeout,profile) {
            const cleanup = {kind:"observed" as const,stopped:0,skipped:0,failed:0};
            for (const {status} of cleanupOwnerDevices(path,timeout,profile).results) cleanup[status]++;
            return cleanup;
        },
    });
}
function guarded(job: Job, operation: "stop" | "remove") {
    const change = () => lifecycle(job)[operation](job.root,normalizeProfile(job.profile));
    if (isWorktreeWorkspace(job.root)) runWorktreeLifecycleOperation(job.root,change); else change();
}
/** A command may time out although Docker finishes it. The container decides. */
async function confirmed(change: () => void, done: () => boolean, milliseconds: number) {
    let failure: unknown;
    try { change(); } catch (error) { if (error instanceof JobError) throw error; failure = error; }
    for (const end = Date.now() + milliseconds; !done(); await delay(1000)) {
        if (Date.now() > end) throw new JobError("unconfirmed","CCC cannot tell whether Docker finished this. " + ((failure as Error | undefined)?.message ?? ""));
    }
}

export async function stop(job: Job, progress: Progress) {
    progress("stopping");
    await confirmed(() => guarded(job,"stop"),() => {
        const now = observeContainer(job.root,job.profile);
        return now.state === "stopped" || now.state === "none";
    },20000);
    // Sessions and the keeper notice the end themselves. Give them time to leave their claims.
    const prefix = containerPrefix(job.root,job.profile);
    for (const end = Date.now() + 15000; Date.now() < end && observeActiveSessionsForContainer(prefix).length;) await delay(300);
}

export async function replace(job: Job, progress: Progress, ready: () => void) {
    // A missing image must be found before the old container is gone.
    progress("image");
    prepareProjectContainerStartup();
    await stop(job,progress);
    progress("removing");
    await confirmed(() => guarded(job,"remove"),() => observeContainer(job.root,job.profile).state === "none",90000);
    try { await prepare(job,progress,ready); }
    catch (error) { throw new JobError("not-recreated","The old container was removed, but the new one could not be prepared. " + (error as Error).message); }
}
