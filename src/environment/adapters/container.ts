import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { getRuntimeInvocation, runtimeSpawnSync } from "../../container-runtime.js";
import { getCurrentImageId, inspectSessionContainerOwnership, isDockerRunning } from "../../docker.js";
import { locksDir, normalizeProfile } from "../../home-layout.js";
import { observeActiveSessionsForContainer } from "../../session.js";
import { createNativeSessionClaimObservationStore } from "../../session/adapters/session-claim-observation.js";
import { captureNativeSessionOwnership } from "../../session/adapters/session-ownership.js";
import { sessionClaimPrefix } from "../../session/domain/session-claims.js";
import { getProjectId } from "../../utils.js";
import { changedFiles, type Claim, type Files, type Observation } from "../domain/environment.js";

/** Tool name of the claim that keeps a prepared container running. */
export const keeper = "environment";
/** Claim names contain nothing secret, but the page only needs to repeat what it was shown. */
export const claimKey = (name: string) => createHash("sha256").update(name).digest("hex").slice(0,20);
export const containerPrefix = (root: string, profile: string) => sessionClaimPrefix(getProjectId(root),normalizeProfile(profile));

const inspected = z.object({Id:z.string(),Config:z.object({Labels:z.record(z.string(),z.string()).nullish()}),
    Mounts:z.array(z.object({Destination:z.string()})).nullish()});
function inspect(id: string) {
    const result = runtimeSpawnSync(["container","inspect",id],{encoding:"utf8",timeout:10000,killSignal:"SIGKILL",maxBuffer:16 * 1024 * 1024});
    if (result.error || result.status !== 0) return undefined;
    try { return z.array(inspected).length(1).parse(JSON.parse(result.stdout))[0]; } catch { return undefined; }
}

/** Who holds this container, from the claims every ccc command writes. Changes none of them. */
export function readClaim(prefix: string, name: string): Claim {
    const session = name.slice(prefix.length + 2,-".lock".length);
    const claim: Claim = {key:claimKey(name),...(z.uuid().safeParse(session).success ? {session} : {})};
    try {
        const receipt = captureNativeSessionOwnership(join(locksDir(),name));
        claim.pid = receipt.ownerPid;
        const tool = createNativeSessionClaimObservationStore().read(receipt,{prefix})?.observation.binding.toolName;
        if (tool) claim.tool = tool;
    } catch { /* Still a claim, only its owner is unknown. */ }
    return claim;
}

/** Waits synchronously. Only for the separate process. */
export function observeContainer(root: string, profile: string): Observation {
    const prefix = containerPrefix(root,profile);
    const all = observeActiveSessionsForContainer(prefix).map(name => readClaim(prefix,name));
    const claims = all.filter(c => c.tool !== keeper);
    try {
        if (getRuntimeInvocation().runtime !== "docker") return {state:"unavailable",reason:"not-docker",claims};
        if (!isDockerRunning()) return {state:"unavailable",reason:"engine",claims};
    } catch { return {state:"unavailable",reason:"engine",claims}; }
    const found = inspectSessionContainerOwnership(root,normalizeProfile(profile));
    if (!found.known) return {state:"unverified",reason:found.reason,claims};
    if (!found.containerId) return {state:"none",claims};
    const details = inspect(found.containerId);
    if (!details) return {state:"unverified",reason:"container-inspection-unavailable",claims};
    const base = details.Config.Labels?.["ccc.identity.base"], current = getCurrentImageId();
    return {state:found.running ? "running" : "stopped",id:found.containerId,claims,
        // Without the current image nobody can tell. The next preparation fetches it.
        ...(current ? {outdated:base !== current} : {}),
        socket:(details.Mounts ?? []).some(m => m.Destination === "/var/run/docker.sock" || m.Destination === "/run/docker.sock"),
        kept:all.length > claims.length};
}

export function containerFiles(id: string): Files | null {
    const details = inspect(id);
    const result = runtimeSpawnSync(["diff",id],{encoding:"utf8",timeout:60000,killSignal:"SIGKILL",maxBuffer:64 * 1024 * 1024});
    if (!details || result.error || result.status !== 0) return null;
    return changedFiles(result.stdout,(details.Mounts ?? []).map(m => m.Destination));
}
