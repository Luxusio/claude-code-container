import { lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { hostProgram, refreshProgramFolders } from "@ccc/device-lab/program-search.js";
import { containerEngineCause, getRuntimeInvocation, resolveRuntime, runtimeSpawnSync } from "../../container-runtime.js";
import { ATTACHED, FOLDERS_LABEL, hasFolders } from "../../container/adapters/attached-folders.js";
import { containerChanges } from "../../container/adapters/container-changes.js";
import { containerGitConfig, writtenGitConfig } from "../../container/domain/git-config.js";
import { askEngine, getContainerName, getCurrentImageId, inspectSessionContainerOwnership } from "../../docker.js";
import { placeInContainer } from "../../folder-access.js";
import { locksDir, normalizeProfile } from "../../home-layout.js";
import { observeActiveSessionsForContainer } from "../../session.js";
import { createNativeSessionClaimObservationStore } from "../../session/adapters/session-claim-observation.js";
import { captureNativeSessionOwnership } from "../../session/adapters/session-ownership.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { sessionClaimPrefix } from "../../session/domain/session-claims.js";
import { sessionLockOwner } from "../../session/domain/session-lock.js";
import { getProjectId } from "../../utils.js";
import { changedFiles, type Claim, type EngineProblem, type Files, type Observation } from "../domain/environment.js";

/** Tool name of the claim that keeps a prepared container running. */
export const keeper = "environment";
/** Tool name of the claim that stops the container after a shell of the page. The shell has a claim of its own. */
export const pageShell = "page-shell";
/** Claims of CCC itself. They are no sessions of the user. */
export const internal = (tool?: string) => tool === keeper || tool === pageShell;
/** Claim names contain nothing secret, but the page only needs to repeat what it was shown. */
export const claimKey = (name: string) => createHash("sha256").update(name).digest("hex").slice(0,20);
export const containerPrefix = (root: string, profile: string) => sessionClaimPrefix(getProjectId(root),normalizeProfile(profile));

const inspected = z.object({Id:z.string(),State:z.object({Running:z.boolean()}),Config:z.object({Labels:z.record(z.string(),z.string()).nullish()}),
    Mounts:z.array(z.object({Destination:z.string()})).nullish()});
type Inspected = z.infer<typeof inspected>;
const holdsSocket = ({Mounts}: Inspected) => (Mounts ?? []).some(m => m.Destination === "/var/run/docker.sock" || m.Destination === "/run/docker.sock");
/** Whether the engine knows a container with this full ID or name. Undefined: it did not answer. */
function listed(id: string): boolean | undefined {
    const result = runtimeSpawnSync(["container","ls","--all","--no-trunc","--format","{{.ID}} {{.Names}}"],
        {encoding:"utf8",timeout:10000,killSignal:"SIGKILL",maxBuffer:16 * 1024 * 1024});
    if (result.error || result.status !== 0) return undefined;
    return result.stdout.split(/[\s,]+/).includes(id);
}
/** Null: there is no such container. Undefined: Docker did not answer. */
function inspect(id: string) {
    const result = runtimeSpawnSync(["container","inspect",id],{encoding:"utf8",timeout:10000,killSignal:"SIGKILL",maxBuffer:16 * 1024 * 1024});
    if (result.error || result.status === null) return undefined;
    // The exit code is the same for a missing container and for an engine without an answer. The complete list tells them apart.
    if (result.status !== 0) return listed(id) === false ? null : undefined;
    try { return z.array(inspected).length(1).parse(JSON.parse(result.stdout))[0]; } catch { return undefined; }
}
export function containerRunning(id: string): boolean | undefined {
    const details = inspect(id);
    return details === null ? false : details?.State.Running;
}

/** Whether processes in this container can control the Docker of this computer. Null and undefined: see `inspect`. */
export function controlsDocker(id: string): boolean | null | undefined {
    const details = inspect(id);
    return details && holdsSocket(details);
}

/** Whether the project stands in this running container. One that was started without CCC is empty until CCC attaches the folders. */
export function hasProject(id: string, root: string): boolean | undefined {
    const details = inspect(id);
    return details ? projectIsIn(details,root) : undefined;
}
const projectIsIn = (details: Inspected, root: string) => details.Config.Labels?.[FOLDERS_LABEL] !== ATTACHED || hasFolders(details.Id,[placeInContainer(root)]);

/** `unread`: its owner should have a name, but that cannot be read. */
interface ReadClaim extends Claim { unread?: true }
/** Who holds this container, from the claims every ccc command writes. Changes none of them. */
export function readClaim(prefix: string, name: string): ReadClaim {
    const session = name.slice(prefix.length + 2,-".lock".length);
    const claim: ReadClaim = {key:claimKey(name),...(z.uuid().safeParse(session).success ? {session} : {})};
    try {
        const receipt = captureNativeSessionOwnership(join(locksDir(),name));
        claim.pid = receipt.ownerPid;
        const found = createNativeSessionClaimObservationStore().read(receipt,{prefix});
        const tool = found?.observation.binding.toolName;
        if (tool) claim.tool = tool;
        // Only a monitored claim has a file beside it that names the tool. That of a shell of the page has none.
        const {ownershipKind} = sessionLockOwner(Buffer.from(receipt.bytes,"base64").toString("utf8")) ?? {};
        if (!found && ownershipKind === "monitored") claim.unread = true;
    } catch { claim.unread = true; }
    return claim;
}
/** Whether the page keeps the container. Undefined: a claim that cannot be read may be the one that does. */
function isKept(claims: ReadClaim[]) {
    if (claims.some(c => c.tool === keeper)) return true;
    return claims.some(c => c.unread) ? undefined : false;
}

/** Also yes for a folder that nobody may look at now. Only a clear no says that it is gone. */
export function isThere(folder: string): boolean {
    try { return lstatSync(folder,{throwIfNoEntry:false}) !== undefined; } catch { return true; }
}
/** The container of a folder that is gone or no longer connected. Only the labels CCC gave it can still prove whose it is. */
export const leftContainer = (root: string, profile: string) => leftWithName(root,getContainerName(root,normalizeProfile(profile)));
export function leftWithName(root: string, name: string): {containerId: string; running: boolean} | null | undefined {
    const details = inspect(name);
    if (!details) return details;
    const labels = details.Config.Labels;
    return labels?.["ccc.managed"] === "true" && labels["ccc.project.path"] === root ? {containerId:details.Id,running:details.State.Running} : undefined;
}

/** After Docker failed. CCC_RUNTIME names it without a look whether it is there. `said`: its answer to `askEngine`. */
export function dockerProblem(said: string): EngineProblem {
    refreshProgramFolders();
    const {error} = spawnSync(hostProgram("docker"),["--version"],{windowsHide:true,stdio:"ignore",timeout:5000,killSignal:"SIGKILL"});
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return "engine-missing";
    const cause = containerEngineCause(said);
    return cause ? `engine-${cause}` : "engine-unavailable";
}
/** After no engine was found with `failure`: which one was asked, if there is any. */
export function engineProblem(failure: unknown): EngineProblem {
    if (failure instanceof ContainerEngineUnavailableError && failure.lostContext) return "engine-context-missing";
    let runtime: string;
    try { runtime = resolveRuntime(); } catch { return "engine-missing"; }
    return runtime === "docker" ? dockerProblem("") : "engine-unsupported";
}

/** Waits synchronously. Only for the separate process. `left`: see `leftContainer`. */
export function observeContainer(root: string, profile: string, left = false): Observation {
    const prefix = containerPrefix(root,profile);
    const all = observeActiveSessionsForContainer(prefix).map(name => readClaim(prefix,name));
    const claims = all.filter(c => !internal(c.tool));
    const kept = isKept(all);
    try {
        if (getRuntimeInvocation().runtime !== "docker") return {state:"unavailable",reason:"engine-unsupported",claims,kept};
        const {runs,said} = askEngine();
        if (!runs) return {state:"unavailable",reason:dockerProblem(said),claims,kept};
    } catch (error) { return {state:"unavailable",reason:engineProblem(error),claims,kept}; }
    if (left) {
        const found = leftContainer(root,profile);
        if (found === undefined) return {state:"unverified",reason:"container-inspection-unavailable",claims,kept};
        return found ? {state:found.running ? "running" : "stopped",id:found.containerId,claims,kept} : {state:"none",claims};
    }
    const found = inspectSessionContainerOwnership(root,normalizeProfile(profile));
    if (!found.known) return {state:"unverified",reason:found.reason,claims,kept};
    if (!found.containerId) return {state:"none",claims};
    const details = inspect(found.containerId);
    if (!details) return {state:"unverified",reason:"container-inspection-unavailable",claims,kept};
    const present = projectIsIn(details,root);
    if (found.running && present === undefined) return {state:"unverified",reason:"container-inspection-unavailable",claims,kept};
    const base = details.Config.Labels?.["ccc.identity.base"], current = getCurrentImageId();
    return {state:found.running ? "running" : "stopped",id:found.containerId,claims,
        ...(found.running && !present ? {empty:true as const} : {}),
        // Without the current image nobody can tell. The next preparation fetches it.
        ...(current ? {outdated:base !== current} : {}),
        socket:holdsSocket(details),
        kept};
}

/** Undefined if there is no such ordinary file. Also works while the container is stopped. */
function fileInside(id: string, path: string): Buffer | undefined {
    const {error,status,stdout:archive} = runtimeSpawnSync(["cp",id + ":" + path,"-"],{timeout:10000,killSignal:"SIGKILL",maxBuffer:4 * 1024 * 1024}) as {error?: Error; status: number | null; stdout: Buffer};
    if (error || status !== 0) return undefined;
    // A tar archive: a header of 512 bytes with the size and the kind, then the content. Other entries can only describe the file.
    for (let at = 0; at + 512 <= archive.length;) {
        const size = Number.parseInt(archive.toString("latin1",at + 124,at + 136),8), kind = archive[at + 156];
        if (!Number.isSafeInteger(size)) return undefined;
        if (kind === 0 || kind === 48 /* "0" */) return archive.subarray(at + 512,at + 512 + size);
        if (kind !== 120 && kind !== 103 /* "x" and "g" */) return undefined;
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return undefined;
}
/** Nothing in this file was set in the container. Starting one touches it even without a change. */
function ownGitConfig(id: string) {
    const now = fileInside(id,containerGitConfig);
    if (!now) return false;
    return /^\[safe\](\s+directory = \*)+\s*$/.test(now.toString("utf8")) || fileInside(id,writtenGitConfig)?.equals(now) === true;
}
export function containerFiles(id: string): Files | null {
    const details = inspect(id);
    const changes = containerChanges(runtimeSpawnSync,id);
    if (!details || changes === undefined) return null;
    const copied = ownGitConfig(id) ? [containerGitConfig] : [];
    return changedFiles(changes,(details.Mounts ?? []).map(m => m.Destination),copied);
}
