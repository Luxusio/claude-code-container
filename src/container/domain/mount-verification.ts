export type MountVerification =
    | { kind: "verified"; via: "shape" | "source" | "identity" | "daemon" }
    | { kind: "retryable"; reason: string; containerPath?: string }
    | { kind: "mismatch"; reason: string; containerPath?: string };

export type LiveSourceProof =
    | { kind: "verified"; via: "identity" | "daemon" }
    | { kind: "retryable"; reason: string }
    | { kind: "mismatch"; reason: string };

/** The fingerprint of the project folder that a container was made with. It may be missing or outdated, but is nothing else. */
export function mountIdentityLabelIsWellFormed(value: unknown): boolean {
    return value === undefined || value === ""
        || (typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
}

export interface RequiredMountContract {
    containerPath: string;
    readonly?: boolean;
    type?: "bind" | "tmpfs" | "volume";
    /** It may be missing. If it is there, it has to match all the same. */
    optional?: true;
    sourceKind: "none" | "filesystem" | "path" | "daemon" | "volume";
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
    retryable: 1,
    mismatch: 2,
};

/** Aggregate without allowing an early missing answer to hide a later mismatch. */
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
): MountVerification {
    const path = required.containerPath;
    if (evidence.authoritativeMismatch) {
        return { kind: "mismatch", reason: evidence.authoritativeMismatch, containerPath: path };
    }
    if (!observed) {
        if (required.optional) return { kind: "verified", via: "shape" };
        return { kind: "mismatch", reason: `missing mount ${path}`, containerPath: path };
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
    return sourceMatches
        ? { kind: "verified", via: "source" }
        : { kind: "mismatch", reason: `bind source changed for ${path}`, containerPath: path };
}

export function verifyMountSet(
    requiredMounts: RequiredMountContract[],
    observedMounts: ObservedMountContract[],
    evidence: ReadonlyMap<string, MountEvidence>,
    options: { allowUnexpected?: boolean } = {},
): MountVerification {
    const shape = validateObservedMountSet(requiredMounts, observedMounts, options.allowUnexpected);
    if (shape.kind === "mismatch") return shape;
    const observedByPath = new Map<string, ObservedMountContract>();
    for (const mount of observedMounts) {
        observedByPath.set(mount.containerPath as string, mount);
    }

    let result: MountVerification = { kind: "verified", via: "shape" };
    for (const required of requiredMounts) {
        result = combineMountVerification(result, classifyRequiredMount(
            required, observedByPath.get(required.containerPath), evidence.get(required.containerPath) ?? {},
        ));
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
