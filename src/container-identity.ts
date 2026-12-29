import { createHash } from "crypto";
import { locksDir } from "./home-layout.js";
import { DOCKER_REGISTRY_IMAGE } from "./utils.js";
import { join } from "path";
import { getRuntimeInfo, getRuntimeInvocation, runWithNativeRuntimeInvocation, runtimeSpawnSync, runtimeExtraRunArgs, type RuntimeInfo } from "./container-runtime.js";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";

import { prepareIdentityImage } from "./container/application/identity-image.js";
import { resolveIdentity, outdatedIdentityImages, type ContainerIdentity, type IdentityImageObservation } from "./container/domain/identity-image.js";
export { IDENTITY_CONTRACT_VERSION, normalizeImageId, getIdentityLabels, getIdentityMiseVolumeName, getIdentityCodexPackagesVolumeName } from "./container/domain/identity-image.js";
export type { ContainerIdentity } from "./container/domain/identity-image.js";

const IDENTITY_BUILD_TIMEOUT_MS = 1_200_000;
// Cold ownership copy-up and layer export can exceed ten minutes. Give
// concurrent callers another minute for the final tag/account validation.
const IDENTITY_LOCK_WAIT_MS = IDENTITY_BUILD_TIMEOUT_MS + 60_000;

export function resolveContainerIdentity(
    runtime: RuntimeInfo = getRuntimeInfo(),
    platform: NodeJS.Platform = process.platform,
    uid: number | undefined = process.geteuid?.(),
    gid: number | undefined = process.getegid?.(),
): ContainerIdentity {
    return resolveIdentity(runtime, platform, uid, gid);
}

function checked(args: string[], input?: string): string {
    const timeout = args[0] === "build" ? IDENTITY_BUILD_TIMEOUT_MS : 600_000;
    // Whoever sits before it sees how far the build is. Elsewhere its last lines belong to the error.
    const shown = args[0] === "build" && process.stderr.isTTY === true;
    const result = runtimeSpawnSync(args, { encoding: "utf-8", input, timeout, maxBuffer: 16 * 1024 * 1024, ...(shown ? { stdio: ["pipe", 2, 2] } : {}) });
    if (result.error || result.status !== 0) {
        const detail = result.error?.message || `exit ${result.status}`;
        const recentStderr = result.stderr?.trim().slice(-4096);
        throw new Error(`Container identity ${args[0]} failed: ${detail}${recentStderr ? `\n${recentStderr}` : ""}`);
    }
    return (result.stdout ?? "").trim();
}

function inspectImage(name: string): IdentityImageObservation | null {
    const result = runtimeSpawnSync(["image", "inspect", name], { encoding: "utf-8", timeout: 30_000 });
    if (result.error || result.status !== 0) return null;
    try {
        const [image] = JSON.parse(result.stdout);
        return image;
    } catch {
        return null;
    }
}

function observeAccount(image: IdentityImageObservation): string {
    const script = 'set -eu; test "$(id -un)" = ccc; test "$(getent passwd ccc | cut -d: -f6)" = /home/ccc; test "$(getent group ccc | cut -d: -f3)" = "$(id -g)"; sudo -n true; printf "%s:%s:%s:ccc\\n" "$(id -u)" "$(id -g)" "$HOME"';
    return checked(["run", "--rm", "--network", "none", ...runtimeExtraRunArgs(), "--user", "ccc", "--entrypoint", "/bin/sh", image.Id, "-c", script]);
}

function buildImage(baseTag: string, name: string, identity: ContainerIdentity, labels: Record<string, string>): undefined {
    const { uid, gid } = identity;
    const reconcile = [
        "set -eu",
        'old_uid=$(id -u ccc)',
        'old_gid=$(id -g ccc)',
        `collision=$(getent passwd ${uid} | cut -d: -f1 || true)`,
        'if [ -n "$collision" ] && [ "$collision" != ccc ]; then ' +
            `if [ "${uid}" = 1000 ] && [ "$collision" = ubuntu ] && [ "$(getent passwd ubuntu | cut -d: -f6)" = /home/ubuntu ]; then userdel ubuntu; ` +
            'else echo "Target UID belongs to an unrelated image account" >&2; exit 1; fi; fi',
        `groupmod -o -g ${gid} ccc`,
        `usermod -u ${uid} -g ccc ccc`,
        // usermod can update HOME first. Track old IDs before changing
        // either account; only matching owners/groups are reconciled.
        'for dir in /home/ccc /opt/ccc /host-stage; do if [ -d "$dir" ] && [ ! -L "$dir" ]; then ' +
            `if [ "$old_uid" != "${uid}" ]; then find -P "$dir" -xdev -uid "$old_uid" -exec chown -h ${uid} {} +; fi; ` +
            `if [ "$old_gid" != "${gid}" ]; then find -P "$dir" -xdev -gid "$old_gid" -exec chgrp -h ${gid} {} +; fi; fi; done`,
        `test "$(id -u ccc)" = ${uid}`,
        `test "$(id -g ccc)" = ${gid}`,
        'test "$(getent passwd ccc | cut -d: -f6)" = /home/ccc',
    ].join("; ");
    const dockerfile = [
        `FROM ${baseTag}`,
        "USER root",
        `RUN ${reconcile}`,
        "ENV HOME=/home/ccc",
        ...Object.entries(labels).map(([key, value]) => `LABEL ${key}="${value}"`),
        "USER ccc",
        "",
    ].join("\n");
    console.error("Preparing the CCC image for your user (only once for each version, this can take some minutes)...");
    // Nothing is loaded, and a rootless Podman has a network for a build only where the system allows it.
    checked(["build", "--pull=false", "--network", "none", "-t", name, "-"], dockerfile);
    // The first container with the user mapped waits for a copy of every layer, and Podman says nothing meanwhile.
    if (identity.mapping === "podman-keep-id") console.error("Podman copies the image for your user now (also only once, this can take a minute)...");
    return undefined;
}

/** Each version of CCC brings a base image of several GB. The engine itself refuses to remove what a container still uses, so nothing is forced. */
function removeOutdatedImages(currentName: string, labels: Record<string, string>): undefined {
    const run = (args: string[]) => runtimeSpawnSync(args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    const inspected = (names: string[]): (IdentityImageObservation & { Created?: string; RepoTags?: string[] })[] => {
        const result = run(["image", "inspect", ...names]);
        // One that another CCC removed meanwhile makes the answer incomplete. The next version tries again.
        return result.error || result.status !== 0 ? [] : JSON.parse(result.stdout);
    };
    try {
        const listed = run(["images", "--format", "{{.Repository}}:{{.Tag}}", "ccc-identity"]);
        if (listed.error || listed.status !== 0) return undefined;
        // Podman puts "localhost/" in front.
        const names = listed.stdout.split("\n").map(name => name.trim()).filter(name => /(?:^|\/)ccc-identity:[a-f0-9]{64}$/.test(name) && !name.endsWith(currentName));
        if (names.length === 0) return undefined;
        const bases = new Set<string>();
        for (const { id, base } of outdatedIdentityImages(inspected(names), labels, Date.now())) {
            if (run(["image", "rm", id]).status === 0) bases.add(base);
        }
        for (const base of bases) {
            const tags = inspected([base]).flatMap(image => image.RepoTags ?? []);
            const own = (tag: string) => /(?:^|\/)ccc-identity-base:[a-f0-9]{64}$/.test(tag) || tag.replace(/^docker\.io\//, "").startsWith(`${DOCKER_REGISTRY_IMAGE}:`);
            // Somebody else gave it a name, or it is the current one.
            if (tags.every(own)) for (const tag of tags) run(["image", "rm", tag]);
        }
    } catch { /* Only disk space is lost. */ }
    return undefined;
}

/** Build-time account changes have no access to projects or credentials. */
export function ensureIdentityImage(baseImageId: string, identity: ContainerIdentity): string {
    return runWithNativeRuntimeInvocation(getRuntimeInvocation(), () => prepareIdentityImage(baseImageId, identity, {
        labelsDigest: serializedLabels => createHash("sha256").update(serializedLabels).digest("hex"),
        withIdentityLock: (key, operation) => {
            const lock = join(locksDir(), `identity-${key}.lock`);
            // A build may outlive the CCC that started it. It does no harm to the one that follows: the name of the image stands
            // for its whole content, so both make the same image.
            return withSharedMutationLock(lock, operation, { waitMs: IDENTITY_LOCK_WAIT_MS });
        },
        inspectImage,
        observeAccount,
        tagBase: (originalBaseId, baseTag) => {
            checked(["tag", originalBaseId, baseTag]);
            return undefined;
        },
        buildImage,
        removeOutdatedImages,
        removeDerivedImage: name => {
            checked(["image", "rm", name]);
            return undefined;
        },
    }));
}
