import { posix } from "node:path";
import { getRuntimeInfo } from "../../container-runtime.js";
import type { ContainerFacts, FolderFact } from "../domain/container-fitness.js";
import { getIdentityLabels, type ContainerIdentity } from "../domain/identity-image.js";
import { mountIdentityLabelIsWellFormed } from "../domain/mount-verification.js";
import { ISOLATED_NETWORK } from "./isolated-network.js";
import {
    bindSourceIsTrustedFilesystemAlias, bindSourcePathsEquivalent, captureBindMountSourceIdentity, createNativeContainerMountObservations, hostPathOfBindSource, normalizedHostPath,
    type InspectedContainerMount, type NativeContainerMountObservationContext, type RequiredContainerMount,
} from "./container-mount-observations.js";

/** Counts what a container is, for the day on which CCC can no longer work with an old one. */
export const SHAPE_LABEL = "ccc.shape";
export const ENGINE_SOCKETS: readonly unknown[] = ["/var/run/docker.sock", "/run/docker.sock"];
/** The source is the SSH agent of the login that made the container. It is the user's own, whichever that was. */
const AGENT = "/tmp/ssh-agent.sock";

/** A folder or file that CCC gives a container, or gave it in an earlier version. */
export interface KnownPlace { containerPath: string; hostPath: string; readonly?: boolean }

export interface NativeContainerFactsContext extends Pick<NativeContainerMountObservationContext, "canExecContainer" | "currentImageId" | "bindGuard"> {
    containerId: string;
    inspect(): Record<string, unknown> | null;
    projectPathMatches(labelled: string): boolean;
    identity: ContainerIdentity;
    /** Asked in the running container itself. Throws if it does not answer. */
    runsAs(identity: ContainerIdentity): boolean;
    kvm?: { device: string; group?: number };
    engineSocketAllowed: boolean;
    needsHostNetwork: boolean;
    /** What a container that was made now would get. */
    mounts: readonly RequiredContainerMount[];
    earlier: readonly KnownPlace[];
    /** Folders of CCC that belong to this profile alone. */
    ownRoots: readonly string[];
    retry<T>(operation: (finalAttempt: boolean) => T, isRetryable: (result: T) => boolean): T;
}

type Inspection = {
    Id?: unknown;
    State?: { Running?: unknown };
    Mounts?: InspectedContainerMount[];
    Config?: { Labels?: Record<string, unknown> | null };
    HostConfig?: Record<string, unknown> | null;
};
const list = (value: unknown): unknown[] | undefined => value === null ? [] : Array.isArray(value) ? value : undefined;

function foreignDevices(host: Record<string, unknown> | null | undefined, kvm: NativeContainerFactsContext["kvm"]): string[] | undefined {
    const devices = list(host?.Devices),
        // Podman leaves out requests that it does not have.
        requests = list(host?.DeviceRequests === undefined && getRuntimeInfo().runtime === "podman" ? null : host?.DeviceRequests), groups = list(host?.GroupAdd);
    if (!devices || !requests || !groups) return undefined;
    const paths = devices.map(device => {
        const { PathOnHost, PathInContainer } = (device ?? {}) as { PathOnHost?: unknown; PathInContainer?: unknown };
        return PathOnHost === PathInContainer && typeof PathOnHost === "string" ? PathOnHost : `${String(PathOnHost)} at ${String(PathInContainer)}`;
    });
    return [
        ...paths.filter(path => path !== kvm?.device),
        ...requests.length ? ["requested by name, such as a graphics card"] : [],
        // The one that CCC gave with /dev/kvm. An update of this computer can give the device another number.
        ...(groups.length === 1 && kvm && paths.includes(kvm.device) ? [] : groups).map(String).filter(group => group !== String(kvm?.group)).map(group => `of the group ${group}`),
    ];
}

/** `undefined`: the engine or the disk gave no clear answer. */
function hasSource(mount: InspectedContainerMount, place: KnownPlace, context: NativeContainerFactsContext): boolean | undefined {
    let identity;
    try { identity = captureBindMountSourceIdentity(place.hostPath); }
    catch { return bindSourcePathsEquivalent(hostPathOfBindSource(mount.Source), place.hostPath); }
    const alias = bindSourceIsTrustedFilesystemAlias(mount.Source, place.hostPath, identity, context.currentImageId, context.bindGuard);
    return alias === "retryable" ? undefined : alias === "match";
}

function folderFacts(mounts: readonly InspectedContainerMount[], running: boolean, context: NativeContainerFactsContext): FolderFact[] | undefined {
    const seen = new Set<string>();
    const facts: FolderFact[] = [];
    const compared: string[] = [];
    for (const mount of mounts) {
        if (!mount || typeof mount.Destination !== "string" || !mount.Destination || typeof mount.Type !== "string" || typeof mount.RW !== "boolean"
            || typeof mount.Source !== "string" || seen.has(mount.Destination)) return undefined;
        seen.add(mount.Destination);
        const place = mount.Destination;
        // A volume of CCC holds only tools and state of containers, and one without a name only what this one wrote.
        if (mount.Type === "tmpfs" || ENGINE_SOCKETS.includes(place) || place === AGENT
            || mount.Type === "volume" && /^(ccc-|[a-f0-9]{64}$)/.test(String(mount.Name ?? mount.Source))) continue;
        const fact: FolderFact = { place, source: "foreign", writable: mount.RW, readOnlyExpected: false, current: "yes" };
        facts.push(fact);
        if (mount.Type !== "bind" || !mount.Source) continue;
        const required = context.mounts.find(known => known.containerPath === place && (known.type ?? "bind") === "bind");
        const known = required ?? context.earlier.find(one => one.containerPath === place);
        const same = known && hasSource(mount, known, context);
        const own = context.ownRoots.some(root => normalizedHostPath(hostPathOfBindSource(mount.Source)).startsWith(normalizedHostPath(root) + (process.platform === "win32" ? "\\" : "/")));
        fact.source = same === true || same === false && own || !known && own ? "ours" : same === undefined && known ? "unknown" : "foreign";
        fact.readOnlyExpected = known?.readonly === true;
        // Work that is written into a folder which nobody sees any more would be lost.
        if (running && same === true && mount.RW && required?.sourceProof?.kind === "filesystem") compared.push(place);
    }
    // Without these empty places a container sees what the devices of other projects are controlled with.
    for (const { type, containerPath } of context.mounts) {
        if (type === "tmpfs" && !seen.has(containerPath) && [...seen].some(place => containerPath.startsWith(posix.join(place, "/"))
            && mounts.some(mount => mount.Destination === place && mount.Type === "bind"))) {
            facts.push({ place: containerPath, source: "foreign", writable: false, readOnlyExpected: true, current: "yes" });
        }
    }
    if (compared.length) compareWithNow(facts, compared, context);
    return facts;
}

/** Whether a running container still has the folder that stands at this path of the computer now. */
function compareWithNow(facts: FolderFact[], places: string[], context: NativeContainerFactsContext) {
    const { ports } = createNativeContainerMountObservations({
        containerId: context.containerId, requiredMounts: [...context.mounts], canExecContainer: context.canExecContainer,
        currentImageId: context.currentImageId, bindGuard: context.bindGuard, withRetry: context.retry,
    });
    try {
        let open = places;
        context.retry(finalAttempt => {
            ports.resetAttempt();
            ports.prepareFilesystems(open);
            open = open.filter(place => {
                const { kind } = ports.proveFilesystem(place, finalAttempt);
                facts.find(fact => fact.place === place)!.current = kind === "verified" ? "yes" : kind === "mismatch" ? "replaced" : "unknown";
                return kind === "retryable";
            });
            return open.length;
        }, left => left > 0);
    } finally { ports.cleanup(); }
}

/** One look at a container. */
export function observeContainerFacts(context: NativeContainerFactsContext): ContainerFacts {
    const inspected = context.inspect() as Inspection | null;
    const labels = inspected?.Config?.Labels ?? {}, path = labels["ccc.project.path"];
    const ours = !inspected ? undefined : inspected.Id === context.containerId && labels["ccc.managed"] === "true"
        && typeof path === "string" && context.projectPathMatches(path) && mountIdentityLabelIsWellFormed(labels["ccc.project.mount-identity"]);
    const host = inspected?.HostConfig;
    const running = typeof inspected?.State?.Running === "boolean" ? inspected.State.Running : undefined;
    const mounts = Array.isArray(inspected?.Mounts) ? inspected.Mounts : undefined;
    const shape = Number(labels[SHAPE_LABEL]);
    const facts: ContainerFacts = {
        ours, running,
        shape: Number.isSafeInteger(shape) ? shape : undefined,
        sameUser: undefined,
        privileged: typeof host?.Privileged === "boolean" ? host.Privileged : undefined,
        foreignDevices: foreignDevices(host, context.kvm),
        engineSocket: mounts?.some(mount => ENGINE_SOCKETS.includes(mount?.Destination)) === true,
        engineSocketAllowed: context.engineSocketAllowed,
        cutOff: context.needsHostNetwork && host?.NetworkMode === ISOLATED_NETWORK,
        folders: undefined,
    };
    if (!ours || running === undefined || !mounts) return facts;
    const expected = getIdentityLabels(context.identity);
    // One without labels is asked itself, as soon as it runs.
    const labelled = ["ccc.identity.uid", "ccc.identity.gid", "ccc.identity.mapping"].every(key => labels[key] === undefined || labels[key] === expected[key]);
    return { ...facts, sameUser: (!running || context.runsAs(context.identity)) && labelled, folders: folderFacts(mounts, running, context) };
}
