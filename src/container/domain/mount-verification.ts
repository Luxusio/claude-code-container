export type MountVerification =
    | { kind: "verified"; via: "shape" | "source" | "identity" | "daemon" }
    | { kind: "deferred"; reason: string; containerPath: string }
    | { kind: "retryable"; reason: string; containerPath?: string }
    | { kind: "mismatch"; reason: string; containerPath?: string };

export type LiveSourceProof =
    | { kind: "verified"; via: "identity" | "daemon" }
    | { kind: "retryable"; reason: string }
    | { kind: "mismatch"; reason: string };

// "optional" is for volume mounts only: absent is fine, present must still match exactly.
export type MountPresence = "core" | "additive" | "optional";
export type MountPresencePolicy = "strict" | "safe-defer";

export interface RequiredMountContract {
    containerPath: string;
    readonly?: boolean;
    type?: "bind" | "tmpfs" | "volume";
    presence: MountPresence;
    sourceKind: "none" | "filesystem" | "path" | "daemon" | "volume";
    /** Another login has another source here. A session joins a running container all the same, without what the source offers. */
    perLogin?: boolean;
    /** Containers of earlier versions could write there. One that runs is used as it is, and is made anew once it has stopped. */
    earlierWritable?: boolean;
}

export interface ObservedMountContract {
    containerPath?: unknown;
    type?: unknown;
    writable?: unknown;
    sourceState: "present" | "empty" | "invalid";
}

export interface MountEvidence {
    authoritativeMismatch?: string;
    sourcePathMatches?: boolean;
    sourcePathUnavailable?: boolean;
    liveProof?: LiveSourceProof;
    volumeSourceMatches?: boolean;
}

const verificationPriority: Record<MountVerification["kind"], number> = {
    verified: 0,
    deferred: 1,
    retryable: 2,
    mismatch: 3,
};

/** Aggregate without allowing an early missing-additive result to hide a later mismatch. */
export function combineMountVerification(
    current: MountVerification,
    candidate: MountVerification,
): MountVerification {
    return verificationPriority[candidate.kind] > verificationPriority[current.kind]
        || (candidate.kind === "verified" && current.kind === "verified")
        ? candidate
        : current;
}

function withPath(
    result: LiveSourceProof,
    containerPath: string,
): MountVerification {
    if (result.kind === "verified") return result;
    return { ...result, containerPath };
}

export function classifyRequiredMount(
    required: RequiredMountContract,
    observed: ObservedMountContract | undefined,
    evidence: MountEvidence,
    policy: MountPresencePolicy,
): MountVerification {
    const path = required.containerPath;
    if (evidence.authoritativeMismatch) {
        return { kind: "mismatch", reason: evidence.authoritativeMismatch, containerPath: path };
    }
    if (!observed) {
        if (required.presence === "optional") return { kind: "verified", via: "shape" };
        return policy === "safe-defer" && required.presence === "additive"
            ? { kind: "deferred", reason: `missing mount ${path}`, containerPath: path }
            : { kind: "mismatch", reason: `missing mount ${path}`, containerPath: path };
    }
    if (required.earlierWritable && required.readonly && observed.writable === true && policy === "safe-defer") {
        const rest = classifyRequiredMount({ ...required, readonly: false }, observed, evidence, policy);
        return rest.kind === "verified" ? { kind: "deferred", reason: `mount access changed for ${path}`, containerPath: path } : rest;
    }
    if (required.readonly !== undefined && observed.writable !== !required.readonly) {
        return { kind: "mismatch", reason: `mount access changed for ${path}`, containerPath: path };
    }
    if (required.type !== undefined && observed.type !== required.type) {
        return { kind: "mismatch", reason: `mount type changed for ${path}`, containerPath: path };
    }
    if (required.sourceKind === "volume") {
        return evidence.volumeSourceMatches
            ? { kind: "verified", via: "source" }
            : { kind: "mismatch", reason: `volume source changed for ${path}`, containerPath: path };
    }
    if (required.sourceKind === "none") return { kind: "verified", via: "shape" };
    if (observed.type !== "bind" || observed.sourceState !== "present") {
        return { kind: "mismatch", reason: `bind source missing for ${path}`, containerPath: path };
    }
    if (evidence.sourcePathUnavailable) {
        return { kind: "retryable", reason: `bind source unreadable for ${path}`, containerPath: path };
    }
    const sourceMatches = evidence.sourcePathMatches === true;
    if (required.sourceKind === "filesystem") {
        if (!sourceMatches) {
            return { kind: "mismatch", reason: `bind source changed for ${path}`, containerPath: path };
        }
        if (!evidence.liveProof) {
            return { kind: "retryable", reason: `bind source proof unavailable for ${path}`, containerPath: path };
        }
        return withPath(evidence.liveProof, path);
    }
    if (required.sourceKind === "daemon" && (!sourceMatches || evidence.liveProof)) {
        if (!evidence.liveProof) {
            return { kind: "retryable", reason: `bind source proof unavailable for ${path}`, containerPath: path };
        }
        return withPath(evidence.liveProof, path);
    }
    if (!sourceMatches && required.perLogin && policy === "safe-defer") {
        return { kind: "deferred", reason: `bind source changed for ${path}`, containerPath: path };
    }
    return sourceMatches
        ? { kind: "verified", via: "source" }
        : { kind: "mismatch", reason: `bind source changed for ${path}`, containerPath: path };
}

export function verifyMountSet(
    requiredMounts: RequiredMountContract[],
    observedMounts: ObservedMountContract[],
    evidence: ReadonlyMap<string, MountEvidence>,
    options: { policy: MountPresencePolicy; allowUnexpected?: boolean },
): MountVerification {
    const shape = validateObservedMountSet(requiredMounts, observedMounts, options.allowUnexpected);
    if (shape.kind === "mismatch") {
        return options.policy === "safe-defer" ? { ...shape, kind: "retryable" } : shape;
    }
    const observedByPath = new Map<string, ObservedMountContract>();
    for (const mount of observedMounts) {
        observedByPath.set(mount.containerPath as string, mount);
    }

    let result: MountVerification = { kind: "verified", via: "shape" };
    for (const required of requiredMounts) {
        const observed = observedByPath.get(required.containerPath);
        const facts = evidence.get(required.containerPath) ?? {};
        if (options.policy === "safe-defer" && observed) {
            // Unavailable proof cannot become repair authority through a
            // different mount's mismatch or an earlier shape/access refusal.
            if (facts.sourcePathUnavailable) {
                return { kind: "retryable", reason: `bind source unreadable for ${required.containerPath}`,
                    containerPath: required.containerPath };
            }
            if (facts.liveProof?.kind === "retryable") {
                return withPath(facts.liveProof, required.containerPath);
            }
        }
        const candidate = classifyRequiredMount(
            required, observed, facts, options.policy,
        );
        if (options.policy === "safe-defer" && candidate.kind === "retryable") return candidate;
        result = combineMountVerification(result, candidate);
    }
    return result;
}

export function validateObservedMountSet(
    requiredMounts: RequiredMountContract[],
    observedMounts: ObservedMountContract[],
    allowUnexpected = false,
): MountVerification {
    const requiredByPath = new Map(requiredMounts.map((mount) => [mount.containerPath, mount]));
    const destinations = new Set<string>();
    for (const mount of observedMounts) {
        if (!mount || typeof mount !== "object"
            || typeof mount.containerPath !== "string" || mount.containerPath.length === 0) {
            return { kind: "mismatch", reason: "unexpected mount <malformed-destination>" };
        }
        if ((mount.sourceState !== "present" && mount.sourceState !== "empty")
            || typeof mount.type !== "string" || mount.type.length === 0
            || typeof mount.writable !== "boolean") {
            return { kind: "mismatch", reason: `unexpected mount <malformed:${mount.containerPath}>`, containerPath: mount.containerPath };
        }
        if (destinations.has(mount.containerPath)) {
            return { kind: "mismatch", reason: `unexpected mount <duplicate:${mount.containerPath}>`, containerPath: mount.containerPath };
        }
        if (!allowUnexpected && !requiredByPath.has(mount.containerPath)) {
            return { kind: "mismatch", reason: `unexpected mount ${mount.containerPath}`, containerPath: mount.containerPath };
        }
        destinations.add(mount.containerPath);
    }
    return { kind: "verified", via: "shape" };
}
