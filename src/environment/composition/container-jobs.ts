import { CccError } from "../../failure/domain/index.js";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createContainerExec } from "../../container/application/container-exec.js";
import { createNativeContainerDestructiveLifecycle } from "../../container/composition/container-destructive-lifecycle.js";
import { assertProjectFolder, createNativeContainerExecPorts } from "../../container/composition/container-exec.js";
import { ensureDirs } from "../../container/composition/host-directories.js";
import type { ContainerExecPorts } from "../../container/ports/container-exec.js";
import { bindNativeRuntimeInvocation, getRuntimeInvocation, runWithNativeRuntimeInvocation } from "../../container-runtime.js";
import { cleanupOwnerDevices } from "../../device-lab-cleanup.js";
import { ensureDockerRunning, getContainerName, inspectSessionContainerOwnership, prepareProjectContainerStartup } from "../../docker.js";
import { hostSocketAllowed } from "../../docker-access.js";
import { normalizeProfile } from "../../home-layout.js";
import type { LeftContainer } from "../../repository/domain/index.js";
import { getSessionLockClaimsForContainer, observeActiveSessionsForContainer, withContainerLifecycleLock, withProjectFamilyLifecycleLock } from "../../session.js";
import { getProjectId } from "../../utils.js";
import { runWorktreeLifecycleOperation } from "../../workspace/composition/worktree-lifecycle.js";
import { createNativeWorkspaceCliContainerRuntime } from "../../workspace/adapters/workspace-cli-container-runtime.js";
import { isWorktreeWorkspace } from "../../worktree.js";
import { claimKey, containerPrefix, containerRunning, internal, keeper, leftContainer, leftWithName, observeContainer, readClaim } from "../adapters/container.js";
import { untilEnded } from "../application/keeper.js";
import type { Job, Phase } from "../domain/environment.js";

export class JobError extends CccError {}
type Progress = (phase: Phase) => void;
/** Only its path is used here: the installed command, beside which the assets lie. */
const entry = fileURLToPath(new URL("../../index.js",import.meta.url));

/** The claim of this process keeps the container while no session is open. */
function whileRunning(id: string) {
    const runner = bindNativeRuntimeInvocation(getRuntimeInvocation());
    return untilEnded({running:() => containerRunning(id),pause:delay,async waited() {
        const child = runner.spawn(["wait",id],{stdio:"ignore"});
        const abandon = () => { child.kill(); };
        process.once("exit",abandon);
        await new Promise<void>(done => { child.once("error",() => done()); child.once("close",() => done()); });
        process.removeListener("exit",abandon);
    }});
}

/** The start of every ccc command, with its locks, mount checks and worktree protection. Differences:
 *  nothing of the project runs (no mise trust or install), an existing container is never replaced,
 *  and instead of a command the claim stays until the container ends. */
export async function prepare(job: Job, progress: Progress, ready: () => void) {
    const {root} = job, profile = normalizeProfile(job.profile);
    progress("checking");
    const before = observeContainer(root,job.profile);
    if (before.state === "unavailable") throw new JobError(before.reason ?? "engine-unavailable","Docker is not available. Start it, then try again.");
    if (before.state === "unverified") throw new JobError("container-unverified","The container with this name could not be verified as this project's own. It was left unchanged.");
    if (before.socket && !hostSocketAllowed(root))
        throw new JobError("replace-needed","The existing container can control the Docker of this computer. It was left unchanged. Replace it to continue without that access.");
    if (before.state === "running" && before.kept && !before.empty) return ready();
    let refused = false;
    const native = createNativeContainerExecPorts({ensureDirectories:ensureDirs,ensureProjectTools:async () => undefined,assetDirectory:dirname(entry),trustedCliPath:entry});
    const ports: ContainerExecPorts<string> = {...native,
        acquireOwnership:(request,inspect) => native.acquireOwnership({...request,toolName:keeper},inspect),
        prepareContainer(restriction) {
            progress("image");
            const startup = native.prepareContainer(restriction);
            return {...startup,start(path,ensureDirectories,options) {
                progress("starting");
                // Replacing loses files. That is a request of its own.
                const replacementGuard = () => {
                    refused = true;
                    return false;
                };
                const name = startup.start(path,ensureDirectories,{...options,replacementGuard});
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

/** Claims that may end with this job: sessions the user agreed to end, and those of CCC itself. */
const accepts = (job: Job, prefix: string, name: string) => job.accepted.includes(claimKey(name)) || internal(readClaim(prefix,name).tool);
/** `asked` is called right before the first command that changes the container. */
function lifecycle(job: Job, asked: () => void) {
    return createNativeContainerDestructiveLifecycle({
        resolvePath:path => path,projectId:getProjectId,containerName:getContainerName,
        withLifecycleLock:withContainerLifecycleLock,
        // Compared under the lock that every new session needs, so nobody slips in between.
        sessionClaims(prefix,projectPath,profile) {
            const names = getSessionLockClaimsForContainer(prefix,{projectPath,profile});
            if (names.some(name => !accepts(job,prefix,name))) throw new JobError("changed","Another session started meanwhile. Nothing was ended. Check again what is affected.");
            return [];
        },
        ensureRuntime:() => { ensureDockerRunning(); },
        managedIdentity(_name,path) {
            const changed = (id: string) => { if (id !== job.expected) throw new JobError("changed","The container was replaced meanwhile. Nothing was ended. Check again what is affected."); };
            const unverified = () => new JobError("container-unverified","The container could not be verified as this project's own. It was left unchanged.");
            if (job.left) {
                const left = leftContainer(path,job.profile);
                if (left === undefined) throw unverified();
                if (left) changed(left.containerId);
                return left;
            }
            const found = inspectSessionContainerOwnership(path,normalizeProfile(job.profile));
            if (!found.known || found.requiresLiveVerification) throw unverified();
            if (found.containerId) changed(found.containerId);
            return found.containerId ? {containerId:found.containerId,running:found.running === true} : null;
        },
        cleanupDevices(path,timeout,profile) {
            asked();
            const cleanup = {kind:"observed" as const,stopped:0,skipped:0,failed:0};
            for (const {status} of cleanupOwnerDevices(path,timeout,profile).results) cleanup[status]++;
            return cleanup;
        },
    });
}
function guarded(job: Job, operation: "stop" | "remove", asked: () => void) {
    // The page named what a replacement loses, and the user agreed. Work of sessions still moves to the profile if it can.
    const change = () => lifecycle(job,asked)[operation](job.root,normalizeProfile(job.profile),{force:operation === "remove"});
    if (!job.left && isWorktreeWorkspace(job.root)) runWorktreeLifecycleOperation(job.root,change); else change();
}
/** A command may time out although Docker finishes it. The container decides. An error from before Docker was asked
 *  is the answer: waiting would only hide its reason. */
async function confirmed(change: (asked: () => void) => void, done: () => boolean, milliseconds: number) {
    let failure: unknown, asked = false;
    try { change(() => { asked = true; }); } catch (error) { if (!asked || error instanceof JobError) throw error; failure = error; }
    for (const end = Date.now() + milliseconds; !done(); await delay(1000)) {
        if (Date.now() > end) throw new JobError("unconfirmed","CCC cannot tell whether Docker finished this. " + ((failure as Error | undefined)?.message ?? ""));
    }
}

/** They notice the end themselves. Give them time to leave their claims. */
async function released(job: Job) {
    const prefix = containerPrefix(job.root,job.profile);
    for (const end = Date.now() + 15000; Date.now() < end && observeActiveSessionsForContainer(prefix).some(name => accepts(job,prefix,name));) await delay(300);
}

export async function stop(job: Job, progress: Progress) {
    progress("stopping");
    await confirmed(asked => guarded(job,"stop",asked),() => {
        const now = observeContainer(job.root,job.profile,job.left);
        return now.state === "stopped" || now.state === "none";
    },20000);
    await released(job);
}

export async function replace(job: Job, progress: Progress, ready: () => void) {
    // A missing image must be found before the old container is gone.
    assertProjectFolder(job.root);
    progress("image");
    prepareProjectContainerStartup();
    progress("removing");
    // Stops and removes under one lock. A refusal therefore always means that nothing was ended.
    await confirmed(asked => guarded(job,"remove",asked),() => observeContainer(job.root,job.profile).state === "none",90000);
    await released(job);
    try { await prepare(job,progress,ready); }
    catch (error) { throw new JobError("not-recreated","The old container was removed, but the new one could not be prepared. " + (error as Error).message); }
}

/** Deletes these containers of a folder that is gone, as `ccc @branch rm` does. Answers those that stay. */
export function discard(root: string, names: string[]): LeftContainer[] {
    const runtime = createNativeWorkspaceCliContainerRuntime(), own = getContainerName(root);
    /** Why it stays, if it does. */
    function why(name: string): LeftContainer["why"] | undefined {
        // Somebody made a new folder there, and may have agreed to nothing.
        if (existsSync(root)) return "used";
        const found = name === own || name.startsWith(own + "--p--") ? leftWithName(root,name) : undefined;
        if (found === null) return undefined;
        if (!found) return "unverified";
        if (found.running) return "runs";
        try { runtime.remove(found.containerId); }
        catch (error) { return error instanceof CccError && error.code === "confirm" ? "work" : "failed"; }
        return undefined;
    }
    return withProjectFamilyLifecycleLock(getProjectId(root),() => names.flatMap(name => {
        const reason = why(name);
        return reason ? [{name,why:reason}] : [];
    }));
}
