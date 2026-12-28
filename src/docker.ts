// src/docker.ts - Container lifecycle management (runtime-agnostic).
//
// Despite the filename this module drives either Docker or Podman via the
// runtime abstraction in `container-runtime.ts`. The file name is kept to
// avoid a noisy rename; all CLI invocations go through `runtimeCli()` /
// `bindMountArgs()` / `runtimeExtraRunArgs()`.

import { prepareWindowsCredentialAccess } from "./credentials/adapters/windows-credential-access.js";
import { createHash, randomBytes } from "crypto";
import {
    accessSync,
    closeSync,
    constants as fsConstants,
    existsSync,
    fstatSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    statSync,
    realpathSync,
} from "fs";
import { homedir } from "os";
import { basename, dirname, join, posix, resolve } from "path";
import { fileURLToPath } from "url";
import { MANAGED_CONTAINER_NAME_PATTERN, labStateVolumeName } from "./container/domain/managed-names.js";
import { pointSshAgentLink, presentSshAgent, sshAgentLink, standInForAgent, startedWithAgent } from "./container/adapters/ssh-agent-link.js";
import { ContainerSilentError } from "./container/domain/container-silent.js";
import { createContainerSessionHandoff } from "./container/application/container-session-handoff.js";
import { CONTAINER_DEVICES_CONTAINER_DIR, SSH_AGENT_LABEL } from "./container/domain/container-launch-arguments.js";
import { createContainerLaunchArguments } from "./container/application/container-launch-arguments.js";
import { createContainerRuntimeReadiness } from "./runtime/application/container-runtime-readiness.js";
import type { ContainerRuntimeRepairCategory } from "./runtime/ports/container-runtime-readiness.js";
import { userClaims } from "./session/adapters/claim-owner.js";
import type { SessionContainerInspection, SessionContainerInspectionReason } from "./session/ports/session-acquisition.js";
import { createContainerExecReadiness } from "./container/application/container-exec-readiness.js";
import { ContainerEngineUnavailableError } from "./runtime/domain/container-runtime.js";
import { createContainerSocketAccess } from "./container/application/container-socket-access.js";
import { createOrderedCodexConfigPreparation } from "./credentials/application/codex-config-preparation.js";
import type { CodexConfigPreparationObservation, CodexConfigPreparationResult } from "./codex/ports/codex-config-preparation.js";
import { createCodexHostAccessRestoration } from "./credentials/application/codex-host-access.js";
import { createNativeContainerExistingLifecycle } from "./container/composition/container-existing-lifecycle.js";
import { createNativeContainerCreateLifecycle } from "./container/composition/container-create-lifecycle.js";
import { containerInspectExplicitlyNotFound } from "./container/adapters/container-create-lifecycle.js";
import { createNativeContainerDestructiveLifecycle } from "./container/composition/container-destructive-lifecycle.js";
import { createNativeContainerImagePreparation } from "./container/composition/container-image-preparation.js";
import type { ImageTagOutcome } from "./container/ports/container-image-preparation.js";
import type { ContainerDestructiveLifecycleOptions } from "./container/ports/container-destructive-lifecycle.js";
import type { ContainerStartOptions } from "./container/ports/container-exec.js";
import { ensureIsolatedNetwork } from "./container/adapters/isolated-network.js";
import { sameFile } from "./file-identity.js";
import { cccHome, clipboardFilesDir } from "./home-layout.js";
import { ContainerReplacementUnapprovedError } from "./container/domain/container-replacement.js";
import { ContainerRestartRequiredError, ContainerSocketAccessError } from "./container-restart-guidance.js";
import { ATTACHED, attachFolders, attachedBefore, canAttachFolders, FOLDERS_LABEL } from "./container/adapters/attached-folders.js";
import type { AttachedFolder } from "./container/domain/attached-folders.js";
import { recordContainerFolders } from "./container-folders.js";
import { hasEarlierContainers, ownToolsLabel } from "./folders-of-containers.js";
import { allowedFolders, isSameFolder, placeInContainer } from "./folder-access.js";
import { dockerNote, dockerNoteInstall, hostSocketAllowed, hostSocketUsed } from "./docker-access.js";
import {
    getProjectId,
    projectPathsEquivalent,
    getClaudeDir,
    getClaudeJsonFile,
    getCodexDir,
    getCodexConfigFile,
    IMAGE_NAME,
    CONTAINER_ENV_VALUE,
    CONTAINER_PID_LIMIT,
    CODEX_PACKAGES_VOLUME_NAME,
    CODEX_PACKAGES_CONTAINER_DIR,
    CLI_VERSION,
    DOCKER_REGISTRY_IMAGE,
    CLIPBOARD_FILES_CONTAINER_DIR,
    LAB_RUNNER_PROFILE_NAME,
    LAB_RUNNER_STATE_CONTAINER_DIR,
} from "./utils.js";
import {
    runtimeCli,
    runtimeSpawnSync,
    containerEngineAdvice,
    getRuntimeInvocation,
    bindNativeRuntimeInvocation,
    runWithNativeRuntimeInvocation,
    containerManagerSocketPath,
    containerManagerSocketMountArgs,
    bindMountArgs,
    runtimeExtraRunArgs,
    isContainerHostRemote,
    getRuntimeInfo,
} from "./container-runtime.js";
import { ensureIdentityImage, normalizeImageId, getIdentityLabels, getIdentityMiseVolumeName, getIdentityCodexPackagesVolumeName, resolveContainerIdentity, type ContainerIdentity as ContainerUserIdentity } from "./container-identity.js";
import { PROGRESS_STDIO } from "./progress-output.js";
import { beginRuntimeBindCreation, recordRuntimeBindAuthority, settleRuntimeBindCreation, withRuntimeBindGuard, withRuntimeBindGuardAsync } from "./runtime/adapters/runtime-bind-authority.js";
import type { RuntimeBindCreationTicket, RuntimeBindGuard } from "./runtime/ports/runtime-bind-authority.js";
import { codexConfigFileAclScript, codexConfigDirectoryAclScript } from "./codex-config-acl.js";
import { prepareLabStateOwnership } from "./lab-state-ownership.js";
import { prepareCodexStateOwnership } from "./codex-state-ownership.js";
import { createHostCredentialRefresh } from "./credentials/application/host-refresh.js";
import { separateFolder } from "./account/adapters/profile-settings.js";
import { forgetSharedTools, noteSharedTools, toolBind } from "./credentials/adapters/tool-folders.js";
import { createHostCredentialPaths } from "./credentials/application/host-paths.js";
import { createNativeHostCredentialRefreshPorts } from "./credentials/adapters/host-refresh.js";
import { gitSshCommand } from "./credentials/adapters/ssh-material.js";
export { gitSigningKeyRewriteShell, sshCredentialCopyShell } from "./credentials/adapters/ssh-material.js";
import { cleanupOwnerDevices } from "./device-lab-cleanup.js";
import { deviceLabContainerName, deviceLabOwnerId } from "@ccc/device-lab/device-lab-owner.js";
import { getAllCredentialMounts } from "./tool-registry.js";
import type { CredentialMount } from "./tool-registry.js";
import {
    getSessionLockClaimsForContainer,
    withContainerLifecycleLock,
    withProjectFamilyLifecycleLock,
} from "./session.js";
import { createContainerMountVerification } from "./container/application/container-mount-verification.js";
import { createContainerRunContract, mountIdentityLabelIsWellFormed } from "./container/application/container-run-contract.js";
import { createNativeContainerRunContractPorts } from "./container/adapters/container-run-contract-observations.js";
import type { StoppedMountPreflight } from "./container/ports/container-mount-verification.js";
import {
    assertBindMountSourceIdentity,
    assertBindSourcesCanBeProved,
    bindMountSourceIdentityDigest,
    bindSourceIsTrustedFilesystemAlias,
    canonicalHostPath,
    captureBindMountSourceIdentity,
    createNativeContainerMountObservations,
    inspectContainerJsonOnce,
    normalizedHostPath,
    projectPathIdentityMatches,
    proveStoppedContainerProjectBindSource,
    type BindMountSourceIdentity,
    type InspectedContainerMount,
    type RequiredContainerMount,
} from "./container/adapters/container-mount-observations.js";
export {
    captureBindMountSourceIdentity,
    bindMountSourceIdentityDigest,
    bindSourcePathsEquivalent,
    readDirectoryMountMarker,
    projectPathIdentityMatches,
} from "./container/adapters/container-mount-observations.js";
export type { BindMountSourceIdentity } from "./container/adapters/container-mount-observations.js";
import { windowsDriveSource } from "./runtime/domain/windows-source.js";
import type { MountPresencePolicy, MountVerification } from "./bind-mount-verification.js";

const MANAGED_MCP_BUNDLES = ["device-lab-mcp"] as const;
const MANAGED_MCP_BUNDLE_MAX_BYTES = 32 * 1024 * 1024;
const DIST_DIR = resolve(fileURLToPath(new URL(".", import.meta.url)));
const DEVICE_BROKER_AUTH_CONTAINER_FILE = "/run/ccc-device-broker-auth/owner.json";
const DEVICE_LAB_MOUNT_IDENTITY_LABEL = "ccc.device-lab.mount-identity";
const PROJECT_MOUNT_IDENTITY_LABEL = "ccc.project.mount-identity";

const DEVICE_LAB_MOUNT_CONTRACT_VERSION = "3";
const VERIFICATION_RETRY_DELAYS_MS = [100, 200, 400, 800] as const;
export const CODEX_CONFIG_PREPARE_TIMEOUT_MS = 15_000;
const CODEX_CONFIG_MUTATION_INNER_TIMEOUT_SECONDS = 10;

function codexConfigMutation(command: string): string {
    return `timeout -k 2s ${CODEX_CONFIG_MUTATION_INNER_TIMEOUT_SECONDS}s sh -c '${command.replace(/'/g, `'"'"'`)}'`;
}

function withBoundedVerificationRetry<T>(
    operation: (finalAttempt: boolean) => T,
    isRetryable: (result: T) => boolean,
): T {
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    let result = operation(false);
    for (let index = 0; index < VERIFICATION_RETRY_DELAYS_MS.length; index += 1) {
        if (!isRetryable(result)) return result;
        Atomics.wait(sleeper, 0, 0, VERIFICATION_RETRY_DELAYS_MS[index]);
        result = operation(index === VERIFICATION_RETRY_DELAYS_MS.length - 1);
    }
    return result;
}

type MountSourceIdentity = {
    path: string;
    kind: "directory" | "file";
    dev: string;
    ino: string;
};

type PreparedDeviceLabMountSources = {
    stateRoot: MountSourceIdentity;
    ownerRoot: MountSourceIdentity;
    containerRoot: MountSourceIdentity;
    ownerAuthPath: string;
    ownerAuthFile?: MountSourceIdentity;
    contractIdentity: string;
};

function sourceIdentity(
    path: string,
    kind: MountSourceIdentity["kind"],
    stat: { dev?: bigint; ino?: bigint },
): MountSourceIdentity {
    if (stat.dev === undefined || stat.ino === undefined) {
        throw new Error(`filesystem identity is unavailable for mount source: ${path}`);
    }
    return {
        path,
        kind,
        dev: String(stat.dev),
        ino: String(stat.ino),
    };
}

function sameMountSourceIdentity(left: MountSourceIdentity, right: MountSourceIdentity): boolean {
    return left.path === right.path
        && left.kind === right.kind
        && left.dev === right.dev
        && left.ino === right.ino;
}

function assertStableDirectory(path: string, label: string): MountSourceIdentity {
    const before = lstatSync(path, { bigint: true });
    if (before.isSymbolicLink() || !before.isDirectory()) {
        throw new Error(`${label} must be a real directory: ${path}`);
    }
    const canonical = canonicalHostPath(path);
    if (canonical !== normalizedHostPath(path)) {
        throw new Error(`${label} must not traverse symbolic links: ${path}`);
    }
    const after = lstatSync(path, { bigint: true });
    if (after.isSymbolicLink() || !after.isDirectory() || !sameFile(before, after)) {
        throw new Error(`${label} changed while it was being validated: ${path}`);
    }
    return sourceIdentity(canonical, "directory", after);
}

function ensureStableDirectory(path: string, label: string): MountSourceIdentity {
    try {
        return assertStableDirectory(path, label);
    } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    mkdirSync(path, { mode: 0o700 });
    return assertStableDirectory(path, label);
}

function stableRegularFile(path: string, label: string): MountSourceIdentity | undefined {
    let before;
    try {
        before = lstatSync(path, { bigint: true });
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
    }
    if (before.isSymbolicLink() || !before.isFile()) {
        throw new Error(`${label} must be a real regular file: ${path}`);
    }
    const canonical = canonicalHostPath(path);
    if (canonical !== normalizedHostPath(path)) {
        throw new Error(`${label} must not traverse symbolic links: ${path}`);
    }

    const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
    const fd = openSync(path, fsConstants.O_RDONLY | noFollow);
    let identity: MountSourceIdentity;
    try {
        const opened = fstatSync(fd, { bigint: true });
        const after = lstatSync(path, { bigint: true });
        if (!opened.isFile() || after.isSymbolicLink() || !after.isFile()
            || !sameFile(before, opened) || !sameFile(opened, after)) {
            throw new Error(`${label} changed while it was being validated: ${path}`);
        }
        identity = sourceIdentity(canonical, "file", opened);
    } finally {
        closeSync(fd);
    }
    return identity;
}

function deviceLabMountContractIdentity(
    stateRoot: MountSourceIdentity,
    ownerRoot: MountSourceIdentity,
    containerRoot: MountSourceIdentity,
    ownerAuthFile?: MountSourceIdentity,
): string {
    const sourceIdentity = [stateRoot, ownerRoot, containerRoot, ownerAuthFile ?? null]
        .map((identity) => identity
            ? `${identity.kind}:${identity.dev}:${identity.ino}`
            : "absent")
        .join("|");
    const payload = `${DEVICE_LAB_MOUNT_CONTRACT_VERSION}|${sourceIdentity}`;
    return createHash("sha256").update(payload).digest("hex");
}

function prepareDeviceLabMountSources(stateRoot: string, ownerId: string): PreparedDeviceLabMountSources {
    // The way to the home folder may lead through links, for example to another disk. Below it nothing may.
    const home = dirname(dirname(stateRoot));
    const cccRoot = ensureStableDirectory(join(realpathSync(home), basename(dirname(stateRoot))), "CCC state root");
    const stableStateRoot = ensureStableDirectory(join(cccRoot.path, "devices"), "device-lab state root");
    const ownersRoot = ensureStableDirectory(join(stableStateRoot.path, "owners"), "device-lab owners root");
    const ownerRoot = ensureStableDirectory(join(ownersRoot.path, ownerId), "device-lab owner root");
    // What a container writes about devices of its own. Nothing on the host acts on it.
    const containerRoot = ensureStableDirectory(join(ensureStableDirectory(join(cccRoot.path, "container-devices"), "container devices root").path, ownerId), "container devices owner root");
    const brokerRoot = ensureStableDirectory(join(stableStateRoot.path, "broker"), "device broker root");
    const authRoot = ensureStableDirectory(join(brokerRoot.path, "auth"), "device broker auth root");
    const ownerAuthPath = join(authRoot.path, `${ownerId}.json`);
    const ownerAuthFile = stableRegularFile(ownerAuthPath, "device broker owner auth file");
    return {
        stateRoot: stableStateRoot,
        ownerRoot,
        containerRoot,
        ownerAuthPath,
        ownerAuthFile,
        contractIdentity: deviceLabMountContractIdentity(stableStateRoot, ownerRoot, containerRoot, ownerAuthFile),
    };
}

function assertPreparedDeviceLabMountSources(prepared: PreparedDeviceLabMountSources): void {
    const stateRoot = assertStableDirectory(prepared.stateRoot.path, "device-lab state root");
    const ownerRoot = assertStableDirectory(prepared.ownerRoot.path, "device-lab owner root");
    const containerRoot = assertStableDirectory(prepared.containerRoot.path, "container devices owner root");
    const ownerAuthFile = stableRegularFile(prepared.ownerAuthPath, "device broker owner auth file");
    if (!sameMountSourceIdentity(stateRoot, prepared.stateRoot)
        || !sameMountSourceIdentity(ownerRoot, prepared.ownerRoot)
        || !sameMountSourceIdentity(containerRoot, prepared.containerRoot)
        || Boolean(ownerAuthFile) !== Boolean(prepared.ownerAuthFile)
        || (ownerAuthFile && prepared.ownerAuthFile
            && !sameMountSourceIdentity(ownerAuthFile, prepared.ownerAuthFile))) {
        throw new Error("device-lab mount source changed after preflight validation");
    }
}

function preparedDeviceLabMountSourcesMatch(prepared: PreparedDeviceLabMountSources): boolean {
    try {
        assertPreparedDeviceLabMountSources(prepared);
        return true;
    } catch {
        return false;
    }
}

// === Docker Args Builder ===

export interface DockerRunArgsOptions {
    containerName: string;
    fullPath: string;
    projectMountPath: string;
    /** The project and `extraMounts` are attached after the start. */
    foldersLater?: boolean;
    profile?: string;
    credentialMounts: Array<{ hostPath: string; containerPath: string }>;
    gitIdentityMounts?: Array<{ hostPath: string; containerPath: string }>;
    claudeJsonFile: string | null;
    miseVolumeName: string;
    codexPackagesVolumeName?: string;
    identity?: ContainerUserIdentity;
    pidsLimit: string;
    imageName: string;
    hostSshDir: string | null;
    managerSocket?: boolean;
    sshAgentSocket: string | null;
    sshAgentLabel?: boolean;
    extraMounts?: Array<{
        readonly?: boolean;
        hostPath: string;
        containerPath: string;
        identity?: BindMountSourceIdentity;
        presence?: RequiredContainerMount["presence"];
    }>;
    projectMountIdentity?: string;
    /**
     * Optional in-container QEMU/KVM contract. Despite the historical
     * `labRunner` name, this is now used for ordinary containers too so
     * the device-lab Linux VM backend can run from the default CCC container.
     */
    labRunner?: LabRunnerRunConfig | null;
    deviceLabStateHostDir?: string;
    containerDevicesHostDir?: string;
    deviceLabOwnerId?: string;
    deviceLabOwnerAuthFile?: string;
    deviceLabMountIdentity?: string;
    /**
     * Tells the in-container entrypoint to install the iptables NAT REDIRECT
     * and start ccc-proxy. Set on Docker Desktop / WSL2 / podman-machine
     * flavors where --network host doesn't actually share the host loopback;
     * left unset on docker-native and rootful podman where it does.
     */
    proxyEnabled?: boolean;
    /** The runtime keeps containers in a VM (Docker Desktop, podman machine), independent of the proxy opt-out. */
    containerHostRemote?: boolean;
    /** Network that gives the container its own ports and displays; the host network when absent. */
    isolatedNetwork?: string;
}

export interface LabRunnerRunConfig {
    status: "ready" | "unsupported";
    stateVolumeName: string;
    stateContainerDir: string;
    kvmDevicePath?: string;
    kvmGroupId?: number;
    networkMode: "user";
    unsupportedReason?: string;
}

function nativeContainerLaunchArguments() {
    return createContainerLaunchArguments<ContainerUserIdentity>({
        observeHostFacts: (opts) => ({
            ownerDirectory: opts.deviceLabStateHostDir && opts.deviceLabOwnerId
                ? join(opts.deviceLabStateHostDir, "owners", opts.deviceLabOwnerId)
                : undefined,
        }),
        identityLabels: (identity) => Object.entries(getIdentityLabels(identity)),
        readCliVersion: () => CLI_VERSION,
        readProjectMountIdentityLabel: () => PROJECT_MOUNT_IDENTITY_LABEL,
        readFoldersLabel: () => FOLDERS_LABEL,
        readDeviceLabMountIdentityLabel: () => DEVICE_LAB_MOUNT_IDENTITY_LABEL,
        readCodexPackagesVolumeName: () => CODEX_PACKAGES_VOLUME_NAME,
        readCodexPackagesContainerDir: () => CODEX_PACKAGES_CONTAINER_DIR,
        readBrokerAuthContainerFile: () => DEVICE_BROKER_AUTH_CONTAINER_FILE,
    });
}

export const CONTAINER_INIT_UNAVAILABLE_HINT = "[ccc] If the error above mentions docker-init, tini or catatonit, "
    + "the container runtime has no init binary for --init: install docker-init/tini (Docker) or catatonit (Podman).";

export function buildDockerRunArgs(opts: DockerRunArgsOptions): string[] {
    const plan = nativeContainerLaunchArguments().buildPlan(opts);
    const args: string[] = ["run", "-d", "--name", plan.containerName,
        "--hostname", plan.hostname, "--network", plan.network,
        "--security-opt", `seccomp=${plan.seccomp}`];
    for (const capability of plan.capabilities) args.push("--cap-add", capability);
    for (const capability of plan.droppedCapabilities) args.push("--cap-drop", capability);
    if (plan.init) args.push("--init");
    for (const operation of plan.operations) {
        switch (operation.kind) {
            case "bind":
                args.push(...bindMountArgs(operation.source, operation.destination, { readonly: operation.readonly }));
                break;
            case "socket":
                args.push(...containerManagerSocketMountArgs());
                break;
            case "tmpfs": {
                const options = ["rw"];
                if (operation.noexec) options.push("noexec");
                if (operation.nosuid) options.push("nosuid");
                if (operation.nodev) options.push("nodev");
                options.push(`mode=${operation.mode.toString(8).padStart(4, "0")}`);
                args.push("--tmpfs", `${operation.destination}:${options.join(",")}`);
                break;
            }
            case "execution":
                args.push("-w", operation.workdir, "--pids-limit", operation.pidsLimit);
                break;
            case "runtime-extras":
                args.push(...runtimeExtraRunArgs());
                break;
            case "ssh-command":
                args.push("-e", `GIT_SSH_COMMAND=${gitSshCommand}`);
                break;
            case "env":
                args.push("-e", `${operation.key}=${operation.value}`);
                break;
            case "device":
                args.push("--device", `${operation.source}:${operation.destination}`);
                break;
            case "group":
                args.push("--group-add", String(operation.id));
                break;
            case "management-labels":
                // Docker Desktop groups these Compose-compatible implementation labels.
                args.push("--label", "com.docker.compose.project=ccc",
                    "--label", `com.docker.compose.service=${plan.containerName}`,
                    "--label", "com.docker.compose.oneoff=False",
                    "--label", "com.docker.compose.version=2",
                    "--label", "com.docker.compose.container-number=1",
                    "--label", "ccc.managed=true",
                    "--label", ownToolsLabel,
                    "--label", `ccc.project.path=${operation.projectPath}`,
                    "--label", `ccc.profile=${operation.profile}`,
                    "--label", `ccc.cli.version=${operation.cliVersion}`);
                break;
            case "label":
                args.push("--label", `${operation.key}=${operation.value}`);
                break;
        }
    }
    args.push(plan.imageName);
    return args;
}

export function isLabRunnerProfile(profile?: string): boolean {
    return profile === LAB_RUNNER_PROFILE_NAME;
}

export function getLabRunnerStateVolumeName(containerName: string): string {
    return labStateVolumeName(containerName);
}

export function buildContainerVmRunConfig(containerName: string): LabRunnerRunConfig {
    const stateVolumeName = getLabRunnerStateVolumeName(containerName);
    const unsupportedReason = getLabRunnerUnsupportedReason();
    if (unsupportedReason) {
        return {
            status: "unsupported",
            stateVolumeName,
            stateContainerDir: LAB_RUNNER_STATE_CONTAINER_DIR,
            networkMode: "user",
            unsupportedReason,
        };
    }

    const kvmDevicePath = "/dev/kvm";
    let kvmGroupId: number | undefined;
    try {
        kvmGroupId = statSync(kvmDevicePath).gid;
    } catch {
        kvmGroupId = undefined;
    }

    return {
        status: "ready",
        stateVolumeName,
        stateContainerDir: LAB_RUNNER_STATE_CONTAINER_DIR,
        kvmDevicePath,
        kvmGroupId,
        networkMode: "user",
    };
}

export function buildLabRunnerRunConfig(profile: string | undefined, containerName: string): LabRunnerRunConfig | null {
    if (!isLabRunnerProfile(profile)) return null;
    return buildContainerVmRunConfig(containerName);
}

export function getLabRunnerUnsupportedReason(): string | null {
    const info = getRuntimeInfo();
    if (process.platform !== "linux") {
        return "nested virtualization from the CCC container requires a Linux container host";
    }
    if (info.remote) {
        return `${info.flavor} is VM-backed; nested KVM is not exposed to CCC containers by default`;
    }
    if (info.rootless) {
        return `${info.flavor} cannot safely expose /dev/kvm to the CCC container`;
    }
    if (!existsSync("/dev/kvm")) {
        return "/dev/kvm is not available on the container host";
    }
    return null;
}

/**
 * Host-side socket path used for the container-manager bind mount.
 * Docker → configured daemon socket or /var/run/docker.sock.
 * Podman → Podman socket path (rootless or rootful).
 * If the Podman socket doesn't exist on disk, fall back to /var/run/docker.sock
 * (callers that need the socket must themselves enable it via
 * `systemctl --user start podman.socket`).
 */
function resolveHostSocketPath(): string {
    return containerManagerSocketPath();
}

// === Container Name ===

export function getContainerName(projectPath: string, profile?: string): string {
    return deviceLabContainerName(projectPath, profile);
}

export interface ManagedProjectNamespaceCollision {
    containerId: string;
    containerName: string;
    projectPath: string;
    profile?: string;
}

function managedContainerProfile(
    containerName: string,
    labels: Record<string, string>,
): string | undefined | null {
    const nameMatch = MANAGED_CONTAINER_NAME_PATTERN.exec(containerName);
    if (!nameMatch) return null;
    const nameProfile = nameMatch[1] || undefined;
    if (!Object.hasOwn(labels, "ccc.profile")) return nameProfile;
    const labelProfile = labels["ccc.profile"] || undefined;
    if (labelProfile !== undefined
        && !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(labelProfile)) {
        return null;
    }
    return labelProfile === nameProfile ? labelProfile : null;
}

/**
 * A short-lived release derived container names from canonical Windows paths.
 * Preserve an existing same-profile namespace instead of creating a duplicate.
 */
export function findManagedProjectNamespaceCollision(
    projectPath: string,
    projectMountIdentity: string,
    projectMountSourceIdentity: BindMountSourceIdentity,
    profile?: string,
    bindGuard?: RuntimeBindGuard,
): ManagedProjectNamespaceCollision | null {
    if (process.platform !== "win32") return null;
    const listed = runtimeSpawnSync(["ps", "-aq", "--no-trunc", "--filter", "label=ccc.managed=true"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" },
    );
    if (listed.error || listed.status !== 0) {
        throw new Error(
            "Unable to inspect existing CCC container namespaces; refusing duplicate container creation.",
        );
    }
    const ids = (listed.stdout ?? "").trim().split(/\s+/).filter(Boolean);
    if (ids.some((id) => !/^[a-f0-9]{64}$/i.test(id)) || new Set(ids).size !== ids.length) {
        throw new Error(
            "Existing CCC container namespace inventory was malformed; refusing duplicate container creation.",
        );
    }
    for (const containerId of ids) {
        const inspected = inspectContainerJsonWithRetry(containerId) as {
            Id?: unknown;
            Name?: unknown;
            Config?: { Labels?: Record<string, string> };
            Mounts?: InspectedContainerMount[];
        } | null;
        if (!inspected
            || inspected.Id !== containerId
            || typeof inspected.Name !== "string"
            || !inspected.Name.startsWith("/")) {
            throw new Error(
                "Existing CCC container namespace could not be verified; refusing duplicate container creation.",
            );
        }
        const containerName = inspected.Name.slice(1);
        const labels = inspected.Config?.Labels;
        if (!labels || labels["ccc.managed"] !== "true") {
            throw new Error(
                "Existing CCC container ownership labels could not be verified; refusing duplicate container creation.",
            );
        }
        const labeledPath = labels["ccc.project.path"];
        if (typeof labeledPath !== "string" || labeledPath.length === 0) {
            throw new Error(
                "Existing CCC container project identity could not be verified; refusing duplicate container creation.",
            );
        }
        const labeledMountIdentity = labels[PROJECT_MOUNT_IDENTITY_LABEL];
        if (!mountIdentityLabelIsWellFormed(labeledMountIdentity)) {
            throw new Error(
                "Existing CCC container project fingerprint was malformed; refusing duplicate container creation.",
            );
        }
        let samePhysicalProject = labeledMountIdentity === projectMountIdentity;
        if (!samePhysicalProject) {
            samePhysicalProject = projectPathIdentityMatches(labeledPath, projectPath);
            if (!samePhysicalProject) {
                const projectMounts = (inspected.Mounts ?? []).filter((mount) => (
                    mount.Type === "bind"
                    && typeof mount.Source === "string"
                    && typeof mount.Destination === "string"
                    && mount.Destination.startsWith("/project/")
                ));
                if (projectMounts.length === 1) {
                    const sourceMatch = bindSourceIsTrustedFilesystemAlias(
                        projectMounts[0].Source!,
                        projectPath,
                        projectMountSourceIdentity,
                        getCurrentImageId,
                        bindGuard,
                    );
                    if (sourceMatch === "retryable") {
                        throw new Error(
                            "Existing CCC container project source could not be verified; refusing duplicate container creation.",
                        );
                    }
                    samePhysicalProject = sourceMatch === "match";
                }
            }
        }
        if (!samePhysicalProject) continue;

        const candidateProfile = managedContainerProfile(containerName, labels);
        if (candidateProfile === null) {
            throw new Error(
                "Existing CCC container profile identity could not be verified; refusing duplicate container creation.",
            );
        }
        if (candidateProfile !== profile) continue;
        return {
            containerId,
            containerName,
            projectPath: labeledPath,
            ...(candidateProfile ? { profile: candidateProfile } : {}),
        };
    }
    return null;
}

// === Runtime Status Checks ===

/**
 * Back-compat alias preserved for call sites / tests. Prefer
 * `isContainerHostRemote()` from container-runtime.ts in new code.
 */
export function isDockerDesktop(): boolean {
    return isContainerHostRemote();
}

const hostCredentialPaths = createHostCredentialPaths({
    executionContext: () => process.env.container === CONTAINER_ENV_VALUE ? "container" : "host",
    claudeProfilePath: (profile) => getClaudeDir(profile),
    codexProfilePath: (profile) => getCodexDir(profile),
    separateProfilePath: (hostDir, profile) => separateFolder(hostDir, profile),
    homeDirectory: () => homedir(),
    joinHostPath: (base, relative) => join(base, relative),
    createDirectory: (path, options) => {
        mkdirSync(path, options);
        return undefined;
    },
    packageParentPath: (path) => posix.dirname(path),
    packageBasename: (path) => posix.basename(path),
}, CODEX_PACKAGES_CONTAINER_DIR);

export function resolveCredentialHostPath(mount: CredentialMount, profile?: string): string {
    return hostCredentialPaths.resolveCredentialHostPath(mount, profile);
}

/**
 * Create a credential mount's host directory. For the codex mount, also create
 * the mount point of the nested packages volume, so Docker does not create it
 * on the host as root.
 */
export function ensureCredentialHostDir(mount: CredentialMount, profile?: string): string {
    return hostCredentialPaths.ensureCredentialHostDir(mount, profile);
}

function getCodexContainerUid(containerName: string): string {
    const result = runtimeSpawnSync(["exec", containerName, "sh", "-c", "id -u"], { encoding: "utf-8", timeout: CODEX_CONFIG_PREPARE_TIMEOUT_MS });
    if (result.error || result.status !== 0) {
        throw new Error(`Unable to prepare Codex credentials: container user lookup failed (${result.error?.message ?? (result.stderr?.trim() || `exit ${result.status ?? "unknown"}`)})`);
    }
    const uid = result.stdout.trim();
    if (!/^\d+$/.test(uid) || Number(uid) >= 0xffffffff) {
        throw new Error("Unable to prepare Codex credentials: invalid container user identity");
    }
    return uid;
}

// Retain the historical API name; access is now shared without changing owners.
export function restoreCodexConfigHostOwnership(containerName: string, profile?: string): void {
    let accessMode: number;
    const hostAccess = createCodexHostAccessRestoration({
        resolveConfig: (selectedProfile) => {
            const configFile = getCodexConfigFile(selectedProfile);
            accessMode = fsConstants.R_OK | fsConstants.W_OK;
            return configFile;
        },
        accessConfig: (configFile) => {
            accessSync(configFile, accessMode);
            return undefined;
        },
        hasHostIdentity: () => typeof process.getuid === "function",
        inspectParent: (configFile) => lstatSync(dirname(configFile)),
        inspectConfig: (configFile) => lstatSync(configFile),
        currentHostUid: () => process.getuid!(),
        repairConfig: (target) => {
            const repaired = runtimeSpawnSync([
                "exec", "--user", "root", target, "sh", "-c",
                codexConfigMutation(codexConfigFileAclScript(getCodexContainerUid(target))),
            ], { encoding: "utf-8", timeout: CODEX_CONFIG_PREPARE_TIMEOUT_MS });
            if (repaired.error || repaired.status !== 0) {
                throw new Error(`container ACL repair failed (${repaired.error?.message ?? (repaired.stderr?.trim() || `exit ${repaired.status ?? "unknown"}`)})`);
            }
            return undefined;
        },
        warn: (configFile, reason) => {
            console.warn(`[ccc] Unable to restore host access to ${configFile}: ${reason instanceof Error ? reason.message : String(reason)}`);
            return undefined;
        },
    });
    hostAccess.restore(containerName, profile);
}

const SOCKET_ACCESS_TIMEOUT_MS = 10_000;
const SOCKET_ACCESS_NEEDS_GROUP_EXIT = 10;
const CONTAINER_MANAGER_SOCKET = "/var/run/docker.sock";

/** Probe as the container's default exec user: exit 0 when usable or absent, else report user and gid. */
export const CONTAINER_MANAGER_SOCKET_PROBE =
    `s=${CONTAINER_MANAGER_SOCKET}; [ -S "$s" ] || exit 0; [ -r "$s" ] && [ -w "$s" ] && exit 0; `
    + `id -un; stat -c %g "$s"; exit ${SOCKET_ACCESS_NEEDS_GROUP_EXIT}`;

/**
 * Root fix: add the user to the group owning the socket, creating or re-numbering
 * ccc-host-socket when no group has that gid. The socket's mode and owner are left alone.
 */
export const CONTAINER_MANAGER_SOCKET_GRANT =
    'u="$1"; g="$2"; n=$(getent group "$g" | cut -d: -f1); '
    + 'if [ -z "$n" ]; then '
    + 'if getent group ccc-host-socket >/dev/null; then groupmod -g "$g" ccc-host-socket; else groupadd -g "$g" ccc-host-socket; fi; '
    + 'n=ccc-host-socket; fi; usermod -aG "$n" "$u"';

const containerSocketAccess = createContainerSocketAccess({
    probe: target => {
        const probe = runtimeSpawnSync(["exec", target, "sh", "-c", CONTAINER_MANAGER_SOCKET_PROBE], {
            encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: SOCKET_ACCESS_TIMEOUT_MS,
        });
        if (probe.status === 0) return { kind: "usable" };
        const [user, gid] = String(probe.stdout ?? "").trim().split(/\s+/);
        if (probe.status !== SOCKET_ACCESS_NEEDS_GROUP_EXIT
            || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user ?? "")
            || !/^\d{1,10}$/.test(gid ?? "")) {
            return { kind: "unavailable" };
        }
        return { kind: "requires-group", user, gid };
    },
    grant: (target, user, gid) => {
        const grant = runtimeSpawnSync([
            "exec", "--user", "root", target,
            "timeout", "-k", "2s", "8s", "sh", "-c", CONTAINER_MANAGER_SOCKET_GRANT, "ccc-socket-grant", user, gid,
        ], { stdio: "ignore", timeout: SOCKET_ACCESS_TIMEOUT_MS });
        return { ok: grant.status === 0 };
    },
    warn: () => {
        console.warn("[ccc] Could not grant the container user access to the container-manager socket; "
            + "docker commands inside the container may need sudo.");
        return undefined;
    },
});

/**
 * Let the container's default exec user use the mounted container-manager socket. New execs pick
 * up the group; processes already running keep theirs. Returned failures warn; thrown failures propagate.
 */
export function ensureContainerManagerSocketAccess(containerName: string): void {
    if (hostSocketUsed()) containerSocketAccess.run(containerName);
}

/** Without the access `docker` in the container says how to get it. A container works without this note too. */
export function installDockerNote(containerName: string): void {
    runtimeSpawnSync(["exec", "--user", "root", containerName, "sh", "-c", dockerNoteInstall, "ccc-docker-note", dockerNote],
        { stdio: "ignore", timeout: SOCKET_ACCESS_TIMEOUT_MS });
}

/** Test hook: forget that the one-time warning was printed. */
export function resetContainerManagerSocketAccessWarningForTest(): void {
    containerSocketAccess.resetWarning();
}

export function prepareCodexConfigForContainer(containerName: string, profile?: string): void {
    if (getRuntimeInfo().dockerDesktop) prepareWindowsCredentialAccess(runtimeCli(), containerName, "/home/ccc/.codex", runtimeSpawnSync);
    const directoryGuard = 'dir=/home/ccc/.codex; [ ! -L "$dir" ] && [ -d "$dir" ]';
    const directoryProbe = `${directoryGuard} && [ -r "$dir" ] && [ -w "$dir" ] && [ -x "$dir" ]`;
    const configGuard = `${directoryGuard} && file="$dir/config.toml" && [ ! -L "$file" ]`;
    const configProbe = `${configGuard} && { [ ! -e "$file" ] || { [ -f "$file" ] && [ -r "$file" ] && [ -w "$file" ]; }; }`;
    function run(target: string, configFile: string, operation: string, script: string, root?: boolean, probe?: false): CodexConfigPreparationResult;
    function run(target: string, configFile: string, operation: string, script: string, root: boolean, probe: true): CodexConfigPreparationObservation;
    function run(target: string, configFile: string, operation: string, script: string, root = false, probe = false): CodexConfigPreparationObservation {
        const result = runtimeSpawnSync([
            "exec", ...(root ? ["--user", "root"] : []), target, "sh", "-c", codexConfigMutation(script),
        ], { encoding: "utf-8", timeout: CODEX_CONFIG_PREPARE_TIMEOUT_MS });
        if (result.error || (result.status !== 0 && !(probe && result.status === 1))) {
            const failure = new Error(`Unable to prepare Codex credentials at ${dirname(configFile)}: ${operation} failed (${result.error?.message ?? (result.stderr?.trim() || `exit ${result.status ?? "unknown"}`)})`);
            return { kind: "failed", failure };
        }
        return { kind: probe && result.status === 1 ? "repair-required" : "ready" };
    }
    /** Whoever forwards the settings leaves such a file out and tells the user. Codex starts all the same. */
    const isLink = (configFile: string) => {
        try { return lstatSync(configFile).isSymbolicLink() === true; } catch { return false; }
    };
    createOrderedCodexConfigPreparation({
        resolveConfig: getCodexConfigFile,
        hasHostIdentity: () => typeof process.getuid === "function",
        inspectParent: configFile => lstatSync(dirname(configFile)),
        inspectConfig: (configFile, inspection) => {
            try {
                const metadata = lstatSync(configFile);
                // To open the folder nothing has to be known about the file behind a link.
                if (inspection === "allow-missing" && metadata.isSymbolicLink()) return { kind: "missing", failure: new Error("Codex config is a link") };
                return { kind: "present", metadata };
            } catch (error) {
                if (inspection === "allow-missing" && (error as { code?: unknown } | null | undefined)?.code === "ENOENT") {
                    return { kind: "missing", failure: error };
                }
                throw error;
            }
        },
        currentHostUid: () => process.getuid!(),
        mappedContainerUid: getCodexContainerUid,
        probeDirectory: (target, configFile) => run(target, configFile, "directory access check", directoryProbe, false, true),
        repairDirectory: (target, configFile, mappedUid) => run(target, configFile, "directory ACL grant", codexConfigDirectoryAclScript(mappedUid), true),
        verifyDirectory: (target, configFile) => run(target, configFile, "directory access verification", directoryProbe),
        probeConfig: (target, configFile) => {
            const observed = run(target, configFile, "config access check", configProbe, false, true);
            return observed.kind === "repair-required" && isLink(configFile) ? { kind: "ready" } : observed;
        },
        repairConfig: (target, configFile, mappedUid) => run(target, configFile, "config ACL grant", codexConfigFileAclScript(mappedUid), true),
        verifyConfig: (target, configFile) => run(target, configFile, "config access verification", configProbe),
    }).prepare(containerName, profile);
}

/** `said`: the words of an engine that does not run, for `containerEngineCause`. */
export function askEngine(): { runs: boolean; said: string } {
    const result = runtimeSpawnSync(["info"], {
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 10_000,
        killSignal: "SIGKILL",
    });
    if (result.status !== 0 && process.env.DEBUG) {
        const stderr = (result.stderr ?? "").toString().trim();
        if (stderr) console.error(`[ccc:debug] ${runtimeCli()} info failed: ${stderr}`);
    }
    return { runs: result.status === 0, said: String(result.stderr ?? "") };
}

export function isDockerRunning(): boolean {
    return askEngine().runs;
}

const CONTAINER_RUNTIME_REPAIR_HINTS: Record<ContainerRuntimeRepairCategory, string> = {
    "docker-desktop": "Please start Docker Desktop and try again.",
    "docker-service": "Please start the docker service (e.g. `sudo systemctl start docker`) and try again.",
    "podman-machine": "Please start the Podman machine (`podman machine start`) and try again.",
    "podman-rootless": "Please start the rootless Podman service (`systemctl --user start podman.socket`) and try again.",
    "podman-service": "Please start the Podman service (`sudo systemctl start podman.socket`) and try again.",
};

/** What is wrong with the engine and what to do about it. Undefined if it answers. */
export function engineTrouble(): { problem: string; help: string } | undefined {
    let said = "";
    const result = createContainerRuntimeReadiness({
        isRunning: () => { const answer = askEngine(); said = answer.said; return answer.runs; },
        runtimeInfo: () => getRuntimeInfo(),
    }).run();
    if (result.kind === "ready") return undefined;

    const advice = containerEngineAdvice(said);
    return { problem: `${result.runtime} ${advice ? "cannot be reached" : "is not running"}.`,
        help: advice ?? CONTAINER_RUNTIME_REPAIR_HINTS[result.repairCategory] };
}

export function ensureDockerRunning(): void {
    const trouble = engineTrouble();
    if (!trouble) return;
    console.error(`Error: ${trouble.problem}`);
    console.error(trouble.help);
    throw new ContainerEngineUnavailableError(trouble.problem);
}

/** The engine takes the filter for a pattern, and a profile name may contain a dot. */
function exactNameFilter(name: string): string {
    return `name=^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}

export function isContainerRunning(
    containerIdentifier: string,
    identifierKind: "name" | "id" = "name",
): boolean {
    if (identifierKind === "id" && !/^[a-f0-9]{64}$/i.test(containerIdentifier)) return false;
    const containerFilter = identifierKind === "id"
        ? `id=${containerIdentifier}`
        : exactNameFilter(containerIdentifier);
    const result = runtimeSpawnSync(["ps", "-q", "-f", containerFilter],
        { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL" },
    );
    return (result.stdout ?? "").trim().length > 0;
}

export interface ContainerIdentity {
    containerId: string;
    running: boolean;
}

/** Destructive lifecycle operations require a successful, explicit identity result. */
export function getContainerIdentity(containerName: string): ContainerIdentity | null {
    const result = runtimeSpawnSync(["inspect", containerName, "--format", "{{.Id}}|{{.State.Running}}"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" },
    );
    if (result.error || result.status !== 0) return null;
    const [containerId, running, ...extra] = (result.stdout ?? "").trim().split("|");
    if (!containerId || (running !== "true" && running !== "false") || extra.length > 0) return null;
    return { containerId, running: running === "true" };
}

type ManagedProjectContainerInspection =
    | { identity: ContainerIdentity; requiresLiveVerification?: true }
    | { reason: SessionContainerInspectionReason };

/** Session admission may defer live proof; destructive callers never receive that authority. */
function inspectManagedProjectContainerIdentity(
    containerName: string,
    projectPath: string,
    expectedSessionId?: string,
    bindGuard?: RuntimeBindGuard,
): ManagedProjectContainerInspection {
    const inspectedResult = inspectContainerJsonWithRetry(containerName);
    if (!inspectedResult) return { reason: "container-inspection-unavailable" };
    try {
        const inspected = inspectedResult as {
            Id?: unknown;
            State?: { Running?: unknown };
            Config?: { Labels?: Record<string, string> };
            Mounts?: InspectedContainerMount[];
        };
        if (typeof inspected.Id !== "string" || inspected.Id.length === 0
            || (expectedSessionId !== undefined && !/^[a-f0-9]{64}$/i.test(inspected.Id))) {
            return { reason: "container-id-invalid" };
        }
        if (expectedSessionId !== undefined && inspected.Id !== expectedSessionId) {
            return { reason: "container-id-changed" };
        }
        if (typeof inspected.State?.Running !== "boolean") return { reason: "container-state-unavailable" };
        const labels = inspected.Config?.Labels;
        if (labels?.["ccc.managed"] !== "true") return { reason: "container-not-managed" };
        const labeledPath = labels["ccc.project.path"];
        if (typeof labeledPath !== "string" || !labeledPath
            || !projectPathsEquivalent(labeledPath, projectPath)) return { reason: "project-path-mismatch" };
        let currentIdentity: BindMountSourceIdentity;
        try {
            currentIdentity = captureBindMountSourceIdentity(projectPath);
        } catch {
            return { reason: "project-identity-unavailable" };
        }
        const expectedMountIdentity = bindMountSourceIdentityDigest(currentIdentity);
        const labeledIdentity = labels[PROJECT_MOUNT_IDENTITY_LABEL];
        if (!mountIdentityLabelIsWellFormed(labeledIdentity)) {
            return { reason: "project-identity-mismatch" };
        }
        // One that gets its folders after the start holds nothing of an earlier folder.
        if (labeledIdentity !== expectedMountIdentity && labels[FOLDERS_LABEL] !== ATTACHED) {
            const projectMountPath = `/project/${getProjectId(projectPath)}`;
            const projectMount: RequiredContainerMount = {
                hostPath: projectPath,
                containerPath: projectMountPath,
                type: "bind",
                readonly: false,
                presence: "core",
                sourceProof: { kind: "filesystem", identity: currentIdentity },
            };
            if (inspected.State.Running === false) {
                // Keep every matching destination so the normal shape gate rejects
                // duplicates. Static evidence alone authorizes startup, never cleanup.
                // A null image also prevents opaque WSL aliases from launching a proof helper.
                if (!/^[a-f0-9]{64}$/i.test(inspected.Id)) return { reason: "container-id-invalid" };
                const projectMounts = Array.isArray(inspected.Mounts)
                    ? inspected.Mounts.filter(mount => mount?.Destination === projectMountPath)
                    : [];
                const preflight = preflightStoppedContainerMounts(inspected.Id, projectMounts, [
                    projectMount,
                ], () => null);
                if (preflight.kind !== "preflight-verified") return { reason: "project-bind-unverified" };
                const proof = proveStoppedContainerProjectBindSource(
                    inspected.Id, projectPath, projectMountPath, currentIdentity,
                    bindGuard && Array.isArray(inspected.Mounts) ? {
                        imageId: getCurrentImageId() ?? "", bindGuard,
                        mountDestinations: inspected.Mounts.map(mount => mount?.Destination),
                    } : undefined,
                );
                if (proof.kind === "verified") {
                    const current = inspectContainerJsonWithRetry(inspected.Id) as {
                        Id?: unknown;
                        State?: { Running?: unknown };
                    } | null;
                    assertBindMountSourceIdentity(projectPath, currentIdentity);
                    if (!current || current.Id !== inspected.Id || current.State?.Running !== false) {
                        return { reason: "project-bind-unverified" };
                    }
                    return { identity: { containerId: inspected.Id, running: false } };
                }
                return expectedSessionId !== undefined && proof.kind === "retryable"
                    ? { identity: { containerId: inspected.Id, running: false }, requiresLiveVerification: true }
                    : { reason: "project-bind-unverified" };
            }
            const verification = verifyRequiredContainerMounts(
                inspected.Id, inspected.Mounts ?? [], [projectMount], "strict", true,
                bindGuard,
            );
            if (verification.kind !== "verified") return { reason: "project-bind-unverified" };
        }
        return { identity: { containerId: inspected.Id, running: inspected.State.Running } };
    } catch (error) {
        if (error instanceof ContainerEngineUnavailableError) throw error;
        return { reason: "container-inspection-unavailable" };
    }
}

export function getManagedProjectContainerIdentity(
    containerName: string,
    projectPath: string,
    bindGuard?: RuntimeBindGuard,
): ContainerIdentity | null {
    const inspected = inspectManagedProjectContainerIdentity(containerName, projectPath, undefined, bindGuard);
    return "identity" in inspected ? inspected.identity : null;
}

/** Destructive lifecycle operations require a successful, explicit stopped result. */
export function getConfirmedStoppedContainerId(containerName: string): string | null {
    const identity = getContainerIdentity(containerName);
    return identity && !identity.running ? identity.containerId : null;
}

export function isContainerConfirmedStopped(containerName: string): boolean {
    return getConfirmedStoppedContainerId(containerName) !== null;
}

/** Return the exact running container ID, or null for stopped/unknown/error states. */
export function getConfirmedRunningContainerId(containerName: string): string | null {
    const identity = getContainerIdentity(containerName);
    return identity?.running ? identity.containerId : null;
}

const CONTAINER_EXEC_TIMEOUT_MS = 5000;

export function canExecContainer(containerName: string, timeoutMs = CONTAINER_EXEC_TIMEOUT_MS): boolean {
    const result = runtimeSpawnSync(["exec", containerName, "true"],
        { stdio: ["ignore", "ignore", "ignore"], timeout: Math.max(1, timeoutMs), killSignal: "SIGKILL" },
    );
    return result.status === 0;
}

function canExecContainerAfterBriefRetry(containerName: string): boolean {
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    return createContainerExecReadiness({
        now: () => Date.now(),
        canExec: (target, timeoutMs) => canExecContainer(target, timeoutMs),
        sleep: ms => {
            Atomics.wait(sleeper, 0, 0, ms);
            return undefined;
        },
    }).run(containerName);
}

export function isContainerExists(containerName: string): boolean {
    const result = runtimeSpawnSync(["ps", "-aq", "--no-trunc", "-f", exactNameFilter(containerName)],
        { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL" },
    );
    // Unknown must not bypass contract validation or authorize creation of a
    // same-name container. Callers treat it as potentially existing and use
    // inspect/confirmed-stopped probes to establish the exact state.
    if (result.error || result.status !== 0) return true;
    return (result.stdout ?? "").trim().length > 0;
}

// Docker Desktop answers `docker info` while Resource Saver has its VM stopped, so
// this listing can be the call that wakes the engine and must outlast that startup.
const SESSION_CONTAINER_LIST_TIMEOUT_MS = 30_000;

function getListedContainerId(containerName: string): SessionContainerInspection {
    const result = runtimeSpawnSync(["ps", "-aq", "--no-trunc", "-f", exactNameFilter(containerName)],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: SESSION_CONTAINER_LIST_TIMEOUT_MS, killSignal: "SIGKILL" },
    );
    if (result.error || result.signal || result.status !== 0) {
        return {
            known: false,
            containerId: null,
            reason: (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
                ? "container-list-timeout" : "container-list-failed",
        };
    }
    const ids = (result.stdout ?? "").trim().split(/\s+/).filter(Boolean);
    if (ids.length === 0) return { known: true, containerId: null };
    if (ids.length !== 1 || !/^[a-f0-9]{64}$/i.test(ids[0])) {
        return { known: false, containerId: null, reason: "container-list-ambiguous" };
    }
    return { known: true, containerId: ids[0] };
}

export function inspectSessionContainerOwnership(projectPath: string, profile?: string): SessionContainerInspection {
    const listed = getListedContainerId(getContainerName(projectPath, profile));
    if (!listed.known || listed.containerId === null) return listed;
    try {
        const managed = inspectManagedProjectContainerIdentity(listed.containerId, projectPath, listed.containerId);
        if ("reason" in managed) return { known: false, containerId: null, reason: managed.reason };
        return managed.requiresLiveVerification
            ? { ...listed, running: managed.identity.running, requiresLiveVerification: true }
            : { ...listed, running: managed.identity.running };
    } catch {
        return { known: false, containerId: null, reason: "container-inspection-unavailable" };
    }
}

export function isImageExists(): boolean {
    const result = runtimeSpawnSync(["images", "-q", IMAGE_NAME], {
        encoding: "utf-8",
    });
    return (result.stdout ?? "").trim().length > 0;
}

// === Combined Status (single inspect) ===

export interface ContainerStatus {
    exists: boolean;
    running: boolean;
    containerId: string | null;
    imageId: string | null;
}

export function getContainerStatus(containerName: string): ContainerStatus {
    const result = runtimeSpawnSync(["inspect", containerName, "--format", "{{.Id}}|{{.State.Running}}|{{.Image}}"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    if (result.error || result.status !== 0) {
        return { exists: false, running: false, containerId: null, imageId: null };
    }
    const [containerId, running, imageId, ...extra] = (result.stdout ?? "").trim().split("|");
    if (!containerId || (running !== "true" && running !== "false") || !imageId || extra.length > 0) {
        return { exists: false, running: false, containerId: null, imageId: null };
    }
    return {
        exists: true,
        running: running === "true",
        containerId,
        imageId,
    };
}

export function getCurrentImageId(): string | null {
    const result = runtimeSpawnSync(["inspect", IMAGE_NAME, "--format", "{{.Id}}"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" },
    );
    if (result.status !== 0) return null;
    return (result.stdout ?? "").trim() || null;
}

export function getImageLabel(imageName: string, label: string): string | null {
    try {
        const result = runtimeSpawnSync(["inspect", imageName, "--format", `{{index .Config.Labels "${label}"}}`],
            { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        if (result.status !== 0) return null;
        const value = (result.stdout ?? "").trim();
        if (!value || value === "<no value>") return null;
        return value;
    } catch {
        return null;
    }
}

/** `heard` gets why it failed, if no terminal shows it. */
export function pullImage(imageRef: string, heard?: (said: string) => void): boolean {
    const shown = !heard || process.stderr.isTTY;
    const result = runtimeSpawnSync(["pull", imageRef], shown ? { stdio: PROGRESS_STDIO } : { stdio: ["ignore", 2, "pipe"], encoding: "utf-8" });
    if (!shown && result.stderr) {
        console.error(String(result.stderr).trim());
        if (result.status !== 0) heard(String(result.stderr).trim());
    }
    return result.status === 0;
}

export function tagImage(source: string, target: string): ImageTagOutcome {
    const result = runtimeSpawnSync(["tag", source, target], { stdio: "ignore" });
    if (!result || result.error || result.signal) {
        return { kind: "indeterminate", reason: "image-tag-unconfirmed" };
    }
    const status = result.status;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 0) {
        return { kind: "indeterminate", reason: "image-tag-unconfirmed" };
    }
    return status === 0
        ? { kind: "completed" }
        : { kind: "failed", reason: "image-tag-failed" };
}

function hasExplicitRegistry(imageRef: string): boolean {
    const firstSegment = imageRef.split("/")[0] ?? "";
    return firstSegment === "localhost" || firstSegment.includes(".") || firstSegment.includes(":");
}

export function qualifyImageRefForRuntime(imageRef: string): string {
    if (runtimeCli() !== "podman") return imageRef;
    if (hasExplicitRegistry(imageRef)) return imageRef;
    return `docker.io/${imageRef}`;
}

export function ensureImage(): void {
    createNativeContainerImagePreparation({
        get registryImage() { return DOCKER_REGISTRY_IMAGE; },
        isImageExists, getImageLabel, qualifyImageRefForRuntime, pullImage, tagImage,
    }).run();
}

// === Clipboard Shim Sync ===

const CLIPBOARD_SHIMS = ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"];

export function syncClipboardShims(containerName: string, distDir: string): void {
    const invoke = (args: string[]) => runtimeSpawnSync(args, { stdio: "ignore", timeout: 15000 });
    const shimsDir = join(distDir, "..", "scripts", "clipboard-shims");
    const bridgeSource = join(distDir, "..", "scripts", "ccc-x11-bridge");
    const policySource = join(distDir, "..", "scripts", "lib", "clipboard-x11-sync.sh");
    const suffix = randomBytes(8).toString("hex");
    const shimStages = CLIPBOARD_SHIMS.map(name => ({ name,
        stage: `/usr/local/bin/${name}.${suffix}.new`, destination: `/usr/local/bin/${name}` }));
    const bridgeStage = `/usr/local/bin/ccc-x11-bridge.${suffix}.new`;
    const policyStage = `/usr/local/lib/ccc/clipboard-x11-sync.sh.${suffix}.new`;
    let bridgeCopied = false;
    let policyCopied = false;
    try {
        const copied: typeof shimStages = [];
        for (const shim of shimStages) {
            const source = join(shimsDir, shim.name);
            if (!existsSync(source)) continue;
            const result = invoke(["cp", source, `${containerName}:${shim.stage}`]);
            if (!result.error && result.status === 0) copied.push(shim);
        }
        // A failed copy or normalization never truncates an installed client.
        if (copied.length > 0) {
            const paths = copied.map(shim => shim.stage);
            const normalized = invoke(["exec", "-u", "root", containerName, "sed", "-i", "s/\r$//", ...paths]);
            if (normalized.error || normalized.status !== 0) return;
            const owner = invoke(["exec", "-u", "root", containerName, "chown", "root:root", ...paths]);
            if (owner.error || owner.status !== 0) return;
            const executable = invoke(["exec", "-u", "root", containerName, "chmod", "755", ...paths]);
            if (executable.error || executable.status !== 0) return;
            for (const shim of copied) {
                const published = invoke(["exec", "-u", "root", containerName, "mv", "-f", shim.stage, shim.destination]);
                if (published.error || published.status !== 0) return;
            }
        }
        // A bridge replacement requires its complete policy asset. Publish the
        // normalized policy first; failures leave the old bridge runnable.
        if (existsSync(bridgeSource) && existsSync(policySource)) {
            const policyDirectory = invoke([
                "exec", "-u", "root", containerName,
                "install", "-d", "-m", "755", "-o", "root", "-g", "root", "/usr/local/lib/ccc",
            ]);
            if (policyDirectory.error || policyDirectory.status !== 0) return;
            const policy = invoke(["cp", policySource, `${containerName}:${policyStage}`]);
            policyCopied = !policy.error && policy.status === 0;
            if (!policyCopied) return;
            const bridge = invoke(["cp", bridgeSource, `${containerName}:${bridgeStage}`]);
            bridgeCopied = !bridge.error && bridge.status === 0;
            if (!bridgeCopied) return;
        }
        if (!bridgeCopied || !policyCopied) return;
        const stages = [bridgeStage, policyStage];
        const normalized = invoke(["exec", "-u", "root", containerName, "sed", "-i", "s/\r$//", ...stages]);
        if (normalized.error || normalized.status !== 0) return;
        const executable = invoke(["exec", "-u", "root", containerName, "chmod", "755", ...stages]);
        if (executable.error || executable.status !== 0) return;
        if (bridgeCopied && policyCopied) {
            const policyOwner = invoke(["exec", "-u", "root", containerName, "chown", "root:root", ...stages]);
            if (policyOwner.error || policyOwner.status !== 0) return;
            const policyMode = invoke(["exec", "-u", "root", containerName, "chmod", "644", policyStage]);
            if (policyMode.error || policyMode.status !== 0) return;
            // Root installs files; the daemon remains the ordinary ccc process.
            const stateDirectory = invoke([
                "exec", "-u", "root", containerName,
                "install", "-d", "-m", "700", "-o", "ccc", "-g", "ccc", "/run/ccc-x11-bridge",
            ]);
            if (stateDirectory.error || stateDirectory.status !== 0) return;
            const publishedPolicy = invoke(["exec", "-u", "root", containerName, "mv", "-f", policyStage, "/usr/local/lib/ccc/clipboard-x11-sync.sh"]);
            if (publishedPolicy.error || publishedPolicy.status !== 0) return;
            invoke(["exec", "-u", "root", containerName, "mv", "-f", bridgeStage, "/usr/local/bin/ccc-x11-bridge"]);
        }
    } finally {
        // cp may fail after creating a partial stage; both names are ours.
        invoke(["exec", "-u", "root", containerName, "rm", "-f", ...shimStages.map(shim => shim.stage), bridgeStage, policyStage]);
    }
}

/** Current-generation sessions require the exact installed client assets. */
export function assertClipboardClientAssetsCurrent(containerName: string, distDir: string): void {
    const scripts = join(distDir, "..", "scripts");
    const assets = [
        ...CLIPBOARD_SHIMS.map(name => [`clipboard-shims/${name}`, `/usr/local/bin/${name}`]),
        ["ccc-x11-bridge", "/usr/local/bin/ccc-x11-bridge"],
        ["lib/clipboard-x11-sync.sh", "/usr/local/lib/ccc/clipboard-x11-sync.sh"],
    ];
    let manifest: string;
    try {
        manifest = assets.map(([source, destination]) => {
            const bytes = readFileSync(join(scripts, source), "utf8").replace(/\r$/gm, "");
            if (!bytes.length) throw new Error("Empty clipboard client asset");
            return `${createHash("sha256").update(bytes).digest("hex")}  ${destination}\n`;
        }).join("");
    } catch { throw new Error("Clipboard client assets are unavailable; reinstall the current CCC build."); }
    const executablePaths = assets.map(([, destination]) => destination).filter(path => path.startsWith("/usr/local/bin/"));
    // Only fixed program text is evaluated. Paths are positional data, and
    // the manifest contains hashes of shipped assets, never clipboard data.
    const check = 'for asset in "$@"; do [ -f "$asset" ] && [ -x "$asset" ] || exit 1; done; exec /usr/bin/sha256sum --check --status';
    const verified = runtimeSpawnSync(["exec", "-i", containerName, "/bin/sh", "-c", check, "ccc-clipboard-assets", ...executablePaths],
        { input: manifest, encoding: "utf8", stdio: ["pipe", "ignore", "ignore"], timeout: 15000 });
    if (verified.error || verified.status !== 0) {
        throw new Error("Clipboard client assets are not current; synchronization was refused before launching this session.");
    }
}

function inspectContainerJsonWithRetry(containerId: string): Record<string, unknown> | null {
    return withBoundedVerificationRetry(
        () => inspectContainerJsonOnce(containerId),
        (result) => result === null,
    );
}

function mountVerification(
    containerId: string,
    requiredMounts: RequiredContainerMount[],
    currentImageId: () => string | null = getCurrentImageId,
    bindGuard?: RuntimeBindGuard,
) {
    const native = createNativeContainerMountObservations({
        containerId,
        requiredMounts,
        canExecContainer,
        currentImageId,
        bindGuard,
        withRetry: withBoundedVerificationRetry,
    });
    return {
        native,
        application: createContainerMountVerification(native.requiredMounts, native.ports),
    };
}

/** Static evidence permits starting a stopped container, never executing or joining it. */
function preflightStoppedContainerMounts(
    containerId: string,
    observedMounts: InspectedContainerMount[],
    requiredMounts: RequiredContainerMount[],
    currentImageId: () => string | null = getCurrentImageId,
    bindGuard?: RuntimeBindGuard,
): StoppedMountPreflight {
    const { native, application } = mountVerification(containerId, requiredMounts, currentImageId, bindGuard);
    return application.preflightStopped(native.decodeObservedMounts(observedMounts));
}

function verifyRequiredContainerMounts(
    containerId: string,
    observedMounts: InspectedContainerMount[],
    requiredMounts: RequiredContainerMount[],
    policy: MountPresencePolicy,
    allowUnexpected = false,
    bindGuard?: RuntimeBindGuard,
    currentImageId: () => string | null = getCurrentImageId,
): MountVerification {
    const { native, application } = mountVerification(containerId, requiredMounts, currentImageId, bindGuard);
    return application.verifyExisting(native.decodeObservedMounts(observedMounts), policy, allowUnexpected);
}

function verifyCreatedContainerMounts(
    containerId: string,
    requiredMounts: RequiredContainerMount[],
    projectMountIdentity: string,
    bindGuard?: RuntimeBindGuard,
): MountVerification {
    return mountVerification(containerId, requiredMounts, getCurrentImageId, bindGuard)
        .application.verifyCreated(containerId, projectMountIdentity);
}

function containerRunContract(
    containerId: string,
    requiredMounts: RequiredContainerMount[],
    labRunner: LabRunnerRunConfig,
    projectPath: string,
    identity: ContainerUserIdentity,
    reportReason: (reason: string) => void,
    bindGuard?: RuntimeBindGuard,
    currentImageId: () => string | null = getCurrentImageId,
) {
    return createContainerRunContract({
        containerId,
        identity,
        labRunner,
        brokerAuthContainerPath: DEVICE_BROKER_AUTH_CONTAINER_FILE,
        needsHostNetwork: process.platform === "linux" && !isContainerHostRemote(),
    }, createNativeContainerRunContractPorts({
        containerId,
        projectPath,
        brokerAuthContainerPath: DEVICE_BROKER_AUTH_CONTAINER_FILE,
        requiredMounts,
        inspect: () => inspectContainerJsonWithRetry(containerId),
        selectedRuntime: () => getRuntimeInfo().runtime,
        projectPathMatches: projectPathIdentityMatches,
        effectiveUserMatches: currentIdentity => containerExecIdentityMatches(containerId, currentIdentity),
        verifyMounts: (observed, mode) => mode === "stopped-preflight"
            ? preflightStoppedContainerMounts(containerId, observed, requiredMounts, currentImageId, bindGuard)
            : verifyRequiredContainerMounts(containerId, observed, requiredMounts, mode, false, bindGuard, currentImageId),
        report: reportReason,
        debugStrictFailure: reason => {
            if (process.env.DEBUG) console.error(`[ccc:debug] containerMatchesRunContract: ${reason}`);
        },
        isRuntimeUnavailable: error => error instanceof ContainerEngineUnavailableError,
    }));
}

/** Strict existing-container admission preserves preflight and live proof differences. */
function containerMatchesRunContract(
    containerName: string,
    requiredMounts: RequiredContainerMount[],
    labRunner: LabRunnerRunConfig,
    projectPath: string,
    desiredImageId: string,
    identity: ContainerUserIdentity,
    reportMismatch: (reason: string) => void = () => undefined,
    phase: "preflight" | "live" = "live",
    bindGuard?: RuntimeBindGuard,
    currentImageId: () => string | null = getCurrentImageId,
): boolean | null {
    return containerRunContract(containerName, requiredMounts, labRunner, projectPath, identity,
        reportMismatch, bindGuard, currentImageId).matches(desiredImageId, phase);
}

/** A running container may defer additive updates after current identity and mount proof. */
function containerRunContractIsSafeToDefer(
    containerName: string,
    requiredMounts: RequiredContainerMount[],
    labRunner: LabRunnerRunConfig,
    projectPath: string,
    identity: ContainerUserIdentity,
    reportUnsafe: (reason: string) => void = () => undefined,
    bindGuard?: RuntimeBindGuard,
): boolean | null {
    return containerRunContract(containerName, requiredMounts, labRunner, projectPath, identity,
        reportUnsafe, bindGuard).safeToDefer();
}

// Host ~/.gitconfig is copied after the container starts instead of bind-mounted.
// Single-file bind mounts are not portable when CCC itself runs in a container
// with a host Docker socket: the Docker daemon may not see the caller's path, or
// may create a directory at the file destination. Copying through `docker cp`
// produces a regular in-container file that git can atomically rewrite.
// Directory mounts (~/.config/git/) don't have this problem and stay as-is.
export function getHostGitIdentityMounts(): Array<{ hostPath: string; containerPath: string }> {
    const home = homedir();
    const candidates = [
        { hostPath: join(home, ".config", "git"), containerPath: "/home/ccc/.config/git" },
    ];
    return candidates.filter((mount) => existsSync(mount.hostPath));
}

function syncHostGitConfig(containerName: string): void {
    createHostCredentialRefresh(createNativeHostCredentialRefreshPorts(runtimeCli, bindNativeRuntimeInvocation(getRuntimeInvocation()).spawnSync)).syncGit(containerName);
}

function fixSshPermissions(containerName: string): void {
    createHostCredentialRefresh(createNativeHostCredentialRefreshPorts(runtimeCli, bindNativeRuntimeInvocation(getRuntimeInvocation()).spawnSync)).refreshSsh(containerName);
}

/**
 * Keep CCC-managed MCP entrypoints aligned with the host CLI package. The
 * image remains a self-contained fallback, but a same-version development or
 * hotfix build must not silently keep an older bundled MCP implementation.
 */
export function syncManagedMcpBundles(containerName: string): void {
    for (const bundle of MANAGED_MCP_BUNDLES) {
        const source = join(DIST_DIR, bundle, "server.mjs");
        let sourceStat: ReturnType<typeof lstatSync>;
        try {
            sourceStat = lstatSync(source);
        } catch (error) {
            console.error(`[ccc] WARNING: managed MCP bundle is unavailable (${bundle}): ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size < 1 || sourceStat.size > MANAGED_MCP_BUNDLE_MAX_BYTES) {
            console.error(`[ccc] WARNING: managed MCP bundle is invalid (${bundle}): expected a regular file between 1 and ${MANAGED_MCP_BUNDLE_MAX_BYTES} bytes`);
            continue;
        }

        const staging = `/tmp/ccc-managed-${bundle}-${process.pid}.mjs`;
        const destinationDir = `/opt/ccc/dist/${bundle}`;
        const destination = `${destinationDir}/server.mjs`;
        let sourceDigest: string;
        try {
            sourceDigest = createHash("sha256").update(readFileSync(source)).digest("hex");
        } catch (error) {
            console.error(`[ccc] WARNING: failed to hash managed MCP bundle (${bundle}): ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }

        const currentDigest = runtimeSpawnSync(["exec", containerName, "sha256sum", destination], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5000,
            windowsHide: true,
        });
        if (currentDigest.status === 0 && currentDigest.stdout.trim().split(/\s+/, 1)[0] === sourceDigest) {
            continue;
        }

        const copied = runtimeSpawnSync(["cp", source, `${containerName}:${staging}`], { stdio: "ignore" });
        if (copied.status !== 0) {
            console.error(`[ccc] WARNING: failed to stage managed MCP bundle inside container (${bundle})`);
            continue;
        }

        const installed = runtimeSpawnSync([
                "exec",
                "--user",
                "root",
                containerName,
                "sh",
                "-c",
                `mkdir -p ${destinationDir} && chown ccc:ccc ${destinationDir} && install -m 0644 -o ccc -g ccc ${staging} ${destination} && rm -f ${staging}`,
            ],
            { stdio: "ignore" },
        );
        if (installed.status !== 0) {
            runtimeSpawnSync(["exec", "--user", "root", containerName, "rm", "-f", staging], { stdio: "ignore" });
            console.error(`[ccc] WARNING: failed to install managed MCP bundle inside container (${bundle})`);
            continue;
        }

        const installedDigest = runtimeSpawnSync(["exec", containerName, "sha256sum", destination], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5000,
            windowsHide: true,
        });
        if (installedDigest.status !== 0 || installedDigest.stdout.trim().split(/\s+/, 1)[0] !== sourceDigest) {
            runtimeSpawnSync(["exec", "--user", "root", containerName, "rm", "-f", destination], { stdio: "ignore" });
            console.error(`[ccc] WARNING: managed MCP bundle verification failed; removed invalid destination (${bundle})`);
        }
    }
}

/** Validate the effective exec user, never infer it from mutable labels alone. Throws if the container gives no answer. */
function containerExecIdentityMatches(containerId: string, identity: ContainerUserIdentity): boolean {
    const result = runtimeSpawnSync(["exec", containerId, "sh", "-c",
        'printf "%s:%s:%s:%s" "$(id -u)" "$(id -g)" "$(id -un)" "$HOME"'],
        { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
    if (result.error || result.status !== 0) {
        const paused = runtimeSpawnSync(["inspect", "--format", "{{.State.Paused}}", containerId],
            { encoding: "utf-8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] });
        throw new ContainerSilentError(paused.status === 0 && String(paused.stdout).trim() === "true"
            ? `The container is paused. Continue it with: ${runtimeCli()} unpause ${containerId.slice(0, 12)}`
            : "The container did not answer, so its user could not be checked. Nothing was changed. Wait a moment and run the same command again.");
    }
    return result.stdout.trim() === `${identity.uid}:${identity.gid}:ccc:/home/ccc`;
}

/** Preparation pins the image before any shared mutation guard is acquired. */
export function prepareProjectContainerStartup(restriction?: { existingContainerId: string }
    /** `joinedContainerId`: the running container keeps its own image, so none is pulled or built. */
    | { joinedContainerId?: string }) {
    const invocation = getRuntimeInvocation();
    const existingContainerId = restriction && "existingContainerId" in restriction ? restriction.existingContainerId : undefined;
    const knownContainerId = existingContainerId ?? (restriction && "joinedContainerId" in restriction ? restriction.joinedContainerId : undefined);
    return runWithNativeRuntimeInvocation(invocation, () => {
        let imageId: string;
        let identity: ContainerUserIdentity;
        if (knownContainerId !== undefined) {
            if (!/^[a-f0-9]{64}$/i.test(knownContainerId)) {
                throw new Error("Retained recovery requires a full existing container ID.");
            }
            const inspected = inspectContainerJsonWithRetry(knownContainerId);
            const labels = (inspected?.Config as { Labels?: Record<string, unknown> } | undefined)?.Labels;
            if (inspected?.Id !== knownContainerId || typeof inspected.Image !== "string"
                || typeof (inspected.State as { Running?: unknown } | undefined)?.Running !== "boolean"
                || labels?.["ccc.managed"] !== "true") {
                throw new Error("Retained recovery could not verify the existing managed container; it was preserved.");
            }
            imageId = normalizeImageId(inspected.Image);
            identity = Object.freeze({ ...resolveContainerIdentity() });
        } else {
            // Refuses a user or an engine that CCC cannot work with before an image of several GB is loaded.
            identity = resolveContainerIdentity();
            ensureImage();
            const baseImageId = getCurrentImageId();
            if (!baseImageId) throw new Error("Cannot resolve the current CCC base image.");
            imageId = ensureIdentityImage(baseImageId, identity);
        }
        const helpers = new Map<string, Array<() => void>>();
        return {
            start: (...args: Parameters<typeof startProjectContainer>) => runWithNativeRuntimeInvocation(invocation, () => {
                const startHeld = (guard: RuntimeBindGuard) => {
                    helpers.clear();
                    return startProjectContainerLocked({ identity, imageId, helpers, existingContainerId }, guard, ...args);
                };
                const bindGuard = args[2]?.bindGuard;
                return bindGuard ? startHeld(bindGuard)
                    : withRuntimeBindGuard(cccHome(), startHeld, { waitMs: 0 });
            }),
            initialize: (id: string) => runWithNativeRuntimeInvocation(invocation, () => {
                const pending = helpers.get(id);
                if (!pending) throw new Error("Container initialization has no exact startup identity.");
                for (const helper of pending) helper();
                helpers.delete(id);
            }),
        };
    });
}

export function withProjectContainerStateLockAsync<T>(operation: (guard: RuntimeBindGuard) => Promise<T> | T): Promise<T> {
    return withRuntimeBindGuardAsync(cccHome(), operation, { waitMs: 600_000 });
}

/** Legacy synchronous callers retain guarded startup and helper initialization. */
export function startProjectContainer(...[projectPath, ensureDirs, options = {}]: Parameters<ProjectContainerStartup>): string {
    const prepared = prepareProjectContainerStartup();
    let readyId: string | undefined;
    const startHeld = (bindGuard: RuntimeBindGuard) => prepared.start(projectPath, ensureDirs, {
        ...options,
        bindGuard,
        onReady: (id, handoff) => { readyId = id; options.onReady?.(id, handoff); },
    });
    const result = options.bindGuard ? startHeld(options.bindGuard) : withRuntimeBindGuard(cccHome(), startHeld, { waitMs: 600_000 });
    if (readyId) prepared.initialize(readyId);
    return result;
}

// === Container Lifecycle ===

/** Without a guard, a start that would have to replace a container fails. */
interface ProjectContainerStartOptions extends Partial<Omit<ContainerStartOptions, "mounts">> {
    mounts?: Array<{
        readonly?: boolean;
        hostPath: string;
        containerPath: string;
        identity?: BindMountSourceIdentity;
        presence?: RequiredContainerMount["presence"];
    }>;
}
/** The agent of the person, as Docker Desktop offers it to containers on a Mac. */
const DESKTOP_AGENT = "/run/host-services/ssh-auth.sock";
/** Where on this computer the agent was that a container was made with. Docker Desktop has names of its own for the folders of the computer. */
function earlierAgentPlace(source: string, container: Record<string, unknown>, dockerDesktop: boolean, linux: boolean): string | undefined {
    if (process.platform === "win32") {
        const place = (windowsDriveSource(source) ?? source).replace(/^[a-z]:/, drive => drive.toUpperCase());
        return /^[A-Za-z]:[\\/]/.test(place) ? place.replace(/\//g, "\\") : undefined;
    }
    if (!linux) return undefined;
    if (!dockerDesktop) return source;
    const label = (container.Config as { Labels?: Record<string, unknown> } | undefined)?.Labels?.[SSH_AGENT_LABEL];
    if (typeof label === "string") return label;
    return source.startsWith("/run/desktop/") ? undefined : source.replace(/^\/host_mnt(?=\/)/, "");
}
type ProjectContainerStartup = (projectPath: string, ensureDirs: () => void, options?: ProjectContainerStartOptions) => string;

function startProjectContainerLocked(
    prepared: { identity: ContainerUserIdentity; imageId: string; helpers: Map<string, Array<() => void>>; existingContainerId?: string },
    bindGuard: RuntimeBindGuard,
    projectPath: string,
    ensureDirs: () => void,
    options: ProjectContainerStartOptions = {},
): string {
    const { mounts: extraMounts, clipboardPortFile, profile, onRecreate, replacementGuard = () => false, onReady, onStarted, onBeforeMutation } = options;
    const assertReplacementApproved = options.assertReplacementApproved ?? (replacement => { throw new ContainerReplacementUnapprovedError(replacement); });
    const initiallyRunningContainerId = options.expectedRunningId;
    if (bindGuard.root !== resolve(cccHome())) throw new Error("Container startup requires the current CCC home's bind-publication guard.");
    const { identity, imageId, existingContainerId } = prepared;
    const fullPath = resolve(projectPath);
    const containerName = getContainerName(fullPath, profile);
    const assertRetainedTarget = (running?: boolean): void => {
        if (existingContainerId === undefined) return;
        const currentIdentity = resolveContainerIdentity();
        const listed = getListedContainerId(containerName);
        const inspected = listed.known && listed.containerId === existingContainerId
            ? inspectContainerJsonWithRetry(existingContainerId) : null;
        const labels = (inspected?.Config as { Labels?: Record<string, unknown> } | undefined)?.Labels;
        const currentRunning = (inspected?.State as { Running?: unknown } | undefined)?.Running;
        if (currentIdentity.uid !== identity.uid || currentIdentity.gid !== identity.gid
            || currentIdentity.mapping !== identity.mapping || currentIdentity.contractVersion !== identity.contractVersion
            || inspected?.Id !== existingContainerId || typeof inspected.Image !== "string"
            || normalizeImageId(inspected.Image) !== imageId || typeof currentRunning !== "boolean"
            || running !== undefined && currentRunning !== running
            || labels?.["ccc.managed"] !== "true" || typeof labels["ccc.project.path"] !== "string"
            || !projectPathsEquivalent(labels["ccc.project.path"], fullPath)) {
            throw new Error("Retained recovery target identity, image or state changed; preserving it without replacement or cleanup.");
        }
    };
    if (existingContainerId !== undefined && initiallyRunningContainerId !== existingContainerId) {
        throw new Error("Retained recovery startup must remain pinned to its admitted container ID.");
    }
    assertRetainedTarget();
    recordRuntimeBindAuthority(bindGuard, getRuntimeInvocation());
    ensureDirs();
    const currentProofImage = existingContainerId === undefined ? getCurrentImageId : () => null;
    const miseVolumeName = getIdentityMiseVolumeName(identity);
    const codexPackagesVolumeName = getIdentityCodexPackagesVolumeName(identity);

    const projectMountSourceIdentity = captureBindMountSourceIdentity(fullPath);
    const projectMountIdentity = bindMountSourceIdentityDigest(projectMountSourceIdentity);
    const preparedExtraMounts = (extraMounts ?? []).map((mount) => {
        const identity = mount.identity ?? captureBindMountSourceIdentity(mount.hostPath);
        assertBindMountSourceIdentity(mount.hostPath, identity);
        return { ...mount, identity };
    });
    const assertPreparedProjectMountSources = () => {
        assertBindMountSourceIdentity(fullPath, projectMountSourceIdentity);
        for (const mount of preparedExtraMounts) {
            assertBindMountSourceIdentity(mount.hostPath, mount.identity);
        }
    };
    const cli = runtimeCli();
    const requestedDeviceLabStateHostDir = join(homedir(), ".ccc", "devices");
    const currentDeviceLabOwnerId = deviceLabOwnerId(fullPath, profile);
    const preparedDeviceLabSources = prepareDeviceLabMountSources(requestedDeviceLabStateHostDir, currentDeviceLabOwnerId);
    const deviceLabStateHostDir = preparedDeviceLabSources.stateRoot.path;
    const currentDeviceLabOwnerRoot = preparedDeviceLabSources.ownerRoot.path;
    const currentDeviceLabOwnerAuthFile = preparedDeviceLabSources.ownerAuthFile?.path;
    const projectId = getProjectId(fullPath);
    const projectMountPath = `/project/${projectId}`;
    const runtimeInfo = getRuntimeInfo();
    const hostSshPath = join(homedir(), ".ssh");
    const hostSshDir = existsSync(hostSshPath) ? hostSshPath : null;
    let sshAgentSocket: string | null = null;
    if (process.platform === "darwin") {
        if (runtimeInfo.runtime === "docker" && runtimeInfo.dockerDesktop) {
            sshAgentSocket = DESKTOP_AGENT;
        }
    } else if (process.platform !== "win32") {
        // The agent of Windows listens at a named pipe, which no container can open.
        sshAgentSocket = presentSshAgent();
    }
    const presentAgent = sshAgentSocket;
    // Only an engine that sees the files of this computer follows a link on it.
    const ownPaths = process.platform === "linux" && process.env.container !== CONTAINER_ENV_VALUE;
    const agentLink = ownPaths && !runtimeInfo.dockerDesktop && !isContainerHostRemote();
    if (agentLink) sshAgentSocket = sshAgentLink(containerName);
    const pointAgent = () => { if (agentLink) pointSshAgentLink(containerName, presentAgent); };

    const debug = !!process.env.DEBUG;
    const managerSocket = hostSocketAllowed(fullPath);
    const credentialMounts = getAllCredentialMounts().map((mount) => toolBind(mount, ensureCredentialHostDir(mount, profile), profile, hasEarlierContainers));
    const gitIdentityMounts = getHostGitIdentityMounts();
    const labRunner = buildContainerVmRunConfig(containerName);
    const filesystemBind = (
        hostPath: string,
        containerPath: string,
        readonly: boolean,
        presence: RequiredContainerMount["presence"] = "additive",
        identity = captureBindMountSourceIdentity(hostPath),
    ): RequiredContainerMount => ({
        hostPath,
        containerPath,
        readonly,
        type: "bind",
        presence,
        sourceProof: { kind: "filesystem", identity },
    });
    const projectBinds = [
        filesystemBind(fullPath, projectMountPath, false, "core", projectMountSourceIdentity),
        ...preparedExtraMounts.map((mount) => filesystemBind(
            mount.hostPath, mount.containerPath, mount.readonly ?? false, mount.presence ?? "additive", mount.identity,
        )),
    ];
    const requiredMounts: RequiredContainerMount[] = [
        ...projectBinds,
        filesystemBind(getClaudeJsonFile(profile), "/home/ccc/.claude.json", false),
        ...credentialMounts.map((mount) => filesystemBind(mount.hostPath, mount.containerPath, false)),
        ...gitIdentityMounts.map((mount) => filesystemBind(mount.hostPath, mount.containerPath, true)),
        filesystemBind(deviceLabStateHostDir, "/home/ccc/.ccc/devices", true),
        {
            hostPath: "tmpfs",
            containerPath: "/home/ccc/.ccc/devices/owners",
            readonly: false,
            type: "tmpfs",
            presence: "additive",
        },
        { ...filesystemBind(currentDeviceLabOwnerRoot, `/home/ccc/.ccc/devices/owners/${currentDeviceLabOwnerId}`, true), earlierWritable: true },
        filesystemBind(preparedDeviceLabSources.containerRoot.path, CONTAINER_DEVICES_CONTAINER_DIR, false),
        {
            hostPath: "tmpfs",
            containerPath: "/home/ccc/.ccc/devices/broker/auth",
            readonly: false,
            type: "tmpfs",
            presence: "additive",
        },
        {
            hostPath: miseVolumeName,
            containerPath: "/home/ccc/.local/share/mise",
            readonly: false,
            type: "volume",
            presence: "additive",
        },
        {
            hostPath: codexPackagesVolumeName,
            containerPath: CODEX_PACKAGES_CONTAINER_DIR,
            readonly: false,
            type: "volume",
            presence: "additive",
        },
        ...(managerSocket ? [{
            hostPath: resolveHostSocketPath(),
            containerPath: "/var/run/docker.sock",
            readonly: false,
            type: "bind",
            presence: "core",
            sourceProof: {
                kind: "daemon",
                equivalentSources: runtimeInfo.runtime === "docker" && runtimeInfo.dockerDesktop
                    && (runtimeInfo.socketPath ?? "/var/run/docker.sock") === "/var/run/docker.sock"
                    ? ["/var/run/docker.sock.raw", "/run/host-services/docker.proxy.sock"]
                    : [],
            },
        } as RequiredContainerMount] : []),
        ...(hostSshDir ? [filesystemBind(hostSshDir, "/home/ccc/.ssh", true)] : []),
        ...(sshAgentSocket
            ? [{
                hostPath: sshAgentSocket,
                containerPath: "/tmp/ssh-agent.sock",
                readonly: false,
                type: "bind" as const,
                // An agent is no reason to make a container anew.
                presence: "optional" as const,
                perLogin: process.platform !== "darwin",
                sourceProof: { kind: "path" as const, canonical: false },
            }]
            // This login has no agent. A container of one that had one can be used all the same.
            : [{ hostPath: "/tmp/ssh-agent.sock", containerPath: "/tmp/ssh-agent.sock", type: "bind" as const, presence: "optional" as const, perLogin: true }]),
    ];
    if (currentDeviceLabOwnerAuthFile) {
        requiredMounts.push(filesystemBind(
            currentDeviceLabOwnerAuthFile,
            DEVICE_BROKER_AUTH_CONTAINER_FILE,
            true,
        ));
    }
    requiredMounts.push({
        hostPath: labRunner.stateVolumeName,
        containerPath: labRunner.stateContainerDir,
        readonly: false,
        type: "volume",
        // New containers on hosts without nested VMs no longer get this volume; older ones
        // may still carry it, which is fine as long as it is exactly this volume.
        presence: labRunner.status === "ready" ? "additive" : "optional",
    });
    /** A container gets the project and its Git folders after each start. One of an earlier version was made with them and keeps them. */
    const requiredOf = (later: boolean): RequiredContainerMount[] => !later ? requiredMounts : [
        { hostPath: "tmpfs", containerPath: "/project", readonly: false, type: "tmpfs", presence: "core" },
        ...requiredMounts.filter(mount => !projectBinds.includes(mount)),
    ];
    // Before any container has them, also one that runs already.
    recordContainerFolders([...requiredMounts.flatMap(mount => mount.sourceProof?.kind === "filesystem" && !mount.readonly ? [mount.hostPath] : []),
        ...allowedFolders(fullPath).flatMap(folder => folder.readonly || !isSameFolder(folder, fullPath) ? [] : [folder.path])]);
    let foldersLater = false;
    const attachAll = (id: string) => {
        const opened = allowedFolders(fullPath).flatMap((folder): AttachedFolder[] => {
            if (isSameFolder(folder, fullPath)) return [{ host: folder.path, target: placeInContainer(folder.path), ...(folder.readonly ? { readonly: true } : {}) }];
            console.error(`[ccc] The folder ${folder.path} is not there now or leads to another one, so it is not connected to the container.`);
            return [];
        });
        const own = foldersLater ? projectBinds.map((mount): AttachedFolder => ({ host: mount.hostPath, target: mount.containerPath, ...(mount.readonly ? { readonly: true } : {}) })) : [];
        if (own.length || opened.length || attachedBefore(id)) attachFolders(id, [...own, ...opened]);
    };
    let verificationMounts = requiredMounts;
    const assertRequiredFilesystemMountSources = () => {
        for (const mount of verificationMounts) {
            if (mount.sourceProof?.kind === "filesystem") {
                assertBindMountSourceIdentity(mount.hostPath, mount.sourceProof.identity);
            }
        }
    };
    assertRequiredFilesystemMountSources();

    const queueHelper = (id: string, helper: (id: string) => void) => {
        const pending = prepared.helpers.get(id) ?? [];
        pending.push(() => {
            const assertInitializationSources = () => {
                assertPreparedProjectMountSources();
                assertPreparedDeviceLabMountSources(preparedDeviceLabSources);
                assertRequiredFilesystemMountSources();
                assertRetainedTarget(true);
                const current = getContainerIdentity(id);
                if (!current?.running || current.containerId !== id) throw new Error("Container identity changed during initialization.");
            };
            assertInitializationSources();
            helper(id);
            assertInitializationSources();
        });
        prepared.helpers.set(id, pending);
    };

    const listedContainer = getListedContainerId(containerName);
    // Retain immutable provenance before a guarded replacement removes the old container.
    const previousContainer = listedContainer.containerId
        ? inspectContainerJsonWithRetry(listedContainer.containerId) : null;
    if (previousContainer && (previousContainer.Id !== listedContainer.containerId
        || typeof previousContainer.Image !== "string" || !Array.isArray(previousContainer.Mounts))) {
        throw new Error("Previous container identity or state provenance could not be verified; the container was preserved.");
    }
    // Only a previously inspected container can retain the old clipboard mounts.
    // Match sources against CCC's own paths (never a path supplied by inspect).
    // A replacement must satisfy the new contract without either bind.
    foldersLater = (previousContainer?.Config as { Labels?: Record<string, unknown> } | undefined)?.Labels?.[FOLDERS_LABEL] === ATTACHED;
    verificationMounts = [...requiredOf(foldersLater)];
    const previousDestinations = new Set(Array.isArray(previousContainer?.Mounts)
        ? previousContainer.Mounts.map(mount => mount?.Destination) : []);
    // An earlier version made it with one folder for all device records, and it goes on with that one.
    const deviceRecordsInside = !!previousContainer && !previousDestinations.has(CONTAINER_DEVICES_CONTAINER_DIR);
    if (deviceRecordsInside) {
        const ownerPlace = `/home/ccc/.ccc/devices/owners/${currentDeviceLabOwnerId}`;
        verificationMounts = verificationMounts.flatMap(mount => mount.containerPath === CONTAINER_DEVICES_CONTAINER_DIR ? []
            : [mount.containerPath === ownerPlace ? { ...mount, readonly: false, earlierWritable: false } : mount]);
    }
    if (!managerSocket && (previousDestinations.has(CONTAINER_MANAGER_SOCKET) || previousDestinations.has("/run/docker.sock"))) {
        throw new ContainerSocketAccessError(fullPath, cli, profile, listedContainer.containerId ?? undefined);
    }
    const sourceAt = (containerPath: string) => (previousContainer?.Mounts as Array<{ Destination?: unknown; Source?: unknown } | null> | undefined)
        ?.find(mount => mount?.Destination === containerPath)?.Source;
    // Nor is the other agent path that a container was made with, as long as it can start with it.
    const agentIndex = verificationMounts.findIndex(mount => mount.containerPath === "/tmp/ssh-agent.sock");
    const agentPath = sourceAt("/tmp/ssh-agent.sock");
    const agentPlace = typeof agentPath !== "string" ? undefined
        : earlierAgentPlace(agentPath, previousContainer!, runtimeInfo.dockerDesktop, ownPaths);
    // Docker Desktop keeps its own copy of such a mount, so only a start can tell whether it is still there.
    const unknownAgent = !agentPlace && runtimeInfo.dockerDesktop && typeof agentPath === "string" && agentPath.startsWith("/run/desktop/");
    const alreadyRunning = (previousContainer?.State as { Running?: boolean } | undefined)?.Running === true;
    // While it runs, the link says which agent it was started with.
    if (!alreadyRunning) pointAgent();
    // One that an earlier version made goes on with the folders of the tools that it shares with this computer, and gets nothing else.
    const hasOwnTools = (previousContainer?.Config as { Labels?: Record<string, unknown> } | undefined)?.Labels?.[ownToolsLabel.split("=")[0]] === "own";
    const sharedTools = previousContainer && !hasOwnTools ? credentialMounts.flatMap(({ containerPath, shared }) => shared ? [{ hostPath: shared, containerPath }] : []) : [];
    for (const { hostPath, containerPath } of sharedTools) {
        verificationMounts[verificationMounts.findIndex(mount => mount.containerPath === containerPath)] = filesystemBind(hostPath, containerPath, false);
    }
    if (sharedTools.length) recordContainerFolders(sharedTools.map(mount => mount.hostPath));
    let takeStandInAway: (() => void) | undefined;
    let agentNote: string | undefined;
    if (agentPlace && presentAgent) {
        if (!agentLink && agentPlace !== presentAgent) {
            agentNote = "This container was made with the SSH agent of an earlier login and cannot use the one of this login. Only a new container gets it. "
                + "To replace this one, run `ccc rm` and then `ccc`; what was installed or saved in it outside of the project is lost then.";
        } else if (agentLink && alreadyRunning && !startedWithAgent(containerName, agentPlace, presentAgent)) {
            agentNote = "This container still has the SSH agent of an earlier login. It gets the one of this login at its next start, after the last session in it has ended.";
        }
    }
    if (typeof agentPath === "string" && agentPath !== verificationMounts[agentIndex].hostPath
        && (process.platform === "darwin" ? agentPath === DESKTOP_AGENT
            : alreadyRunning ? agentPlace || unknownAgent
                : unknownAgent || agentPlace && (takeStandInAway = standInForAgent(agentPlace, agentLink ? sshAgentSocket : null)))) {
        verificationMounts[agentIndex] = { hostPath: agentPath, containerPath: "/tmp/ssh-agent.sock", readonly: false, type: "bind",
            presence: "optional", perLogin: true, sourceProof: { kind: "path", canonical: false } };
    }
    if (previousDestinations.has(CLIPBOARD_FILES_CONTAINER_DIR)) {
        verificationMounts.push(filesystemBind(clipboardFilesDir(), CLIPBOARD_FILES_CONTAINER_DIR, false, "core"));
    }
    if (previousDestinations.has("/run/ccc/clipboard.port") && clipboardPortFile) {
        verificationMounts.push(filesystemBind(clipboardPortFile, "/run/ccc/clipboard.port", true, "core"));
    }
    const assertNewContainerCanBeChecked = () => assertBindSourcesCanBeProved(requiredOf(!managerSocket && canAttachFolders(imageId)));
    let mutationIntentPublished = false;
    const beforeMutation = () => {
        if (existingContainerId !== undefined) {
            throw new Error("Retained recovery forbids container replacement, creation and retained-state migration.");
        }
        if (mutationIntentPublished) return;
        onBeforeMutation?.();
        mutationIntentPublished = true;
    };
    let retainedStatePrepared = false;
    const prepareRetainedState = () => {
        if (retainedStatePrepared) return;
        if (listedContainer.containerId && !previousContainer) {
            throw new Error("Previous container state provenance is unavailable; refusing unproven Codex state migration.");
        }
        beforeMutation();
        if (previousContainer) {
            const codexRoot = getCodexDir(profile);
            const codexSource = captureBindMountSourceIdentity(codexRoot);
            prepareCodexStateOwnership(previousContainer, imageId, identity, profile,
                (source) => bindSourceIsTrustedFilesystemAlias(source, codexRoot, codexSource, getCurrentImageId, bindGuard) === "match",
                bindGuard);
        }
        if (labRunner.status === "ready") {
            prepareLabStateOwnership(labRunner.stateVolumeName, imageId, identity,
                typeof previousContainer?.Image === "string" ? previousContainer.Image : undefined);
        }
        retainedStatePrepared = true;
    };
    if ((previousContainer?.State as { Running?: boolean } | undefined)?.Running
        && !containerExecIdentityMatches(listedContainer.containerId!, identity)) {
        throw new ContainerRestartRequiredError("container UID/GID does not match the host identity", fullPath, cli, profile);
    }
    let restartedByInvocation = false;
    const publishStarted = (containerId: string): void => {
        if (!onStarted) return;
        const startedIdentity = getContainerIdentity(containerId);
        if (!startedIdentity?.running || startedIdentity.containerId !== containerId) {
            throw new Error("Container identity changed before start authorization handoff; refusing cleanup authority.");
        }
        onStarted(containerId);
    };
    const finish = (containerId: string, startedByInvocation: boolean): string => {
        assertRetainedTarget(true);
        if (!containerExecIdentityMatches(containerId, identity)) {
            throw new Error("Container UID/GID validation failed; refusing a session that could change host project ownership.");
        }
        attachAll(containerId);
        return createContainerSessionHandoff({
            assertProjectSources: () => { assertPreparedProjectMountSources(); },
            assertFilesystemSources: () => { assertRequiredFilesystemMountSources(); },
            identity: getContainerIdentity,
        }).run(containerId, containerName, onReady
            ? (id) => { assertRetainedTarget(true); onReady(id, { startedByInvocation }); }
            : undefined);
    };
    const existingContainer = createNativeContainerExistingLifecycle({
        listContainer: getListedContainerId,
        identity: getContainerIdentity,
        managedIdentity: (name, path) => getManagedProjectContainerIdentity(name, path, bindGuard),
        assertProjectSources: () => { assertPreparedProjectMountSources(); },
        assertDeviceSources: () => { assertPreparedDeviceLabMountSources(preparedDeviceLabSources); },
        assertFilesystemSources: () => { assertRequiredFilesystemMountSources(); },
        inspectContract: (id, reportReason) => {
            assertRetainedTarget();
            if (!managerSocket && previousContainer?.Id !== id) {
                throw new Error("Container changed before socket verification. Retry without modifying the existing container.");
            }
            let reason = "container contract changed";
            const verified = containerMatchesRunContract(
                id, verificationMounts, labRunner, fullPath, imageId, identity,
                value => { reason = value; reportReason(value); }, "preflight", bindGuard, currentProofImage,
            );
            if (existingContainerId !== undefined && verified !== true) {
                throw new Error(`Retained recovery container preflight failed (${reason}); preserving it without start or replacement.`);
            }
            return verified;
        },
        verifyBeforeSetup: (id) => {
            assertRetainedTarget(true);
            assertPreparedProjectMountSources();
            assertPreparedDeviceLabMountSources(preparedDeviceLabSources);
            assertRequiredFilesystemMountSources();
            let reason = "container contract changed";
            const verified = containerMatchesRunContract(id, verificationMounts, labRunner,
                fullPath, imageId, identity, value => { reason = value; }, "live", bindGuard, currentProofImage);
            if (verified !== true) {
                throw new Error(`Existing container live verification failed (${reason}); preserving it without replacement or join.`);
            }
            if (!containerExecIdentityMatches(id, identity)) {
                throw new Error("Container UID/GID validation failed before setup; refusing a session that could change host project ownership.");
            }
            assertPreparedProjectMountSources();
            assertPreparedDeviceLabMountSources(preparedDeviceLabSources);
            assertRequiredFilesystemMountSources();
        },
        safeToDefer: (id, reportReason) => existingContainerId === undefined
            && containerRunContractIsSafeToDefer(
                id, verificationMounts, labRunner, fullPath, identity, reportReason, bindGuard,
            ),
        isRunning: isContainerRunning,
        canExec: canExecContainerAfterBriefRetry,
        deviceSourcesMatch: () => preparedDeviceLabMountSourcesMatch(preparedDeviceLabSources),
        syncMcp: (id) => { queueHelper(id, syncManagedMcpBundles); },
        fixSsh: (id) => { queueHelper(id, fixSshPermissions); },
        syncGit: (id) => { queueHelper(id, syncHostGitConfig); },
        finish: (id) => { finish(id, restartedByInvocation); },
    }, {
        startCli: cli,
        beforeStop: () => { assertNewContainerCanBeChecked(); beforeMutation(); },
        beforeStart: () => {
            if (existingContainerId === undefined) prepareRetainedState(); else assertRetainedTarget(false);
            pointAgent();
        },
        afterStart: (id) => {
            if (existingContainerId !== undefined) {
                assertRetainedTarget(true);
                return;
            }
            restartedByInvocation = true;
            publishStarted(id);
        },
        beforeRemove: () => { assertNewContainerCanBeChecked(); prepareRetainedState(); },
        requiredMountDestinations: () => verificationMounts.map(mount => mount.containerPath),
        projectPath: fullPath,
        profile,
        explainStartFailure: typeof agentPath !== "string" || process.platform === "darwin" ? undefined : (id, output) =>
            output.includes(agentPath) || output.includes("/tmp/ssh-agent.sock")
            ? "The container was made with the SSH agent of an earlier login, and the engine cannot start it without that one. Nothing was removed. "
                + `Save what you need from it, for example: ${cli} cp ${id.slice(0, 12)}:/path/in/the/container . `
                + "Then run `ccc rm` and `ccc`. The new container has the project, your logins and your conversations, but not what was installed in this one."
            : undefined,
    });
    let existingLifecycle: ReturnType<typeof existingContainer.run>;
    try {
        existingLifecycle = existingContainer.run({
            containerName,
            debug,
            managedProjectPath: fullPath,
            initiallyRunningContainerId,
            replacementGuard: existingContainerId === undefined ? replacementGuard : () => false,
            assertReplacementApproved,
            onRecreate,
        });
    } finally { takeStandInAway?.(); }
    if (existingLifecycle.kind === "joined") {
        if (agentNote) console.error(`[ccc] ${agentNote}`);
        // Its device tools keep their own records in it. The folder around this place belongs to root there.
        if (deviceRecordsInside) queueHelper(listedContainer.containerId!, (id) => {
            const made = runtimeSpawnSync(["exec", "--user", "root", id, "install", "-d", "-m", "0700", "-o", "ccc", "-g", "ccc", CONTAINER_DEVICES_CONTAINER_DIR],
                { stdio: "ignore", timeout: 15_000 });
            if (made.status !== 0) console.error("[ccc] WARNING: device tools in this container cannot keep records of devices they start themselves.");
        });
        if (sharedTools.length && noteSharedTools(projectId, profile)) {
            console.error("[ccc] This container goes on using this computer's sign-ins and conversations of Gemini, Antigravity and OpenCode. A new container has its own, "
                + "so you sign in there once, and the conversations of OpenCode from this one can then only be read (opencode export <id>), not continued. To make it anew: `ccc rm`, then `ccc`. What was installed or saved in it outside of the project is lost then.");
        }
        return containerName;
    }
    if (existingContainerId !== undefined) {
        throw new Error("Retained recovery target became unavailable; creation and replacement were refused.");
    }

    // With Docker access, commands in the container name its folders to the engine, which only knows those it was made with.
    foldersLater = !managerSocket && canAttachFolders(imageId);
    verificationMounts = requiredOf(foldersLater);
    let creation: RuntimeBindCreationTicket | undefined;
    return createNativeContainerCreateLifecycle({
        withFamilyLock: withProjectFamilyLifecycleLock,
        namespaceExists: isContainerExists,
        findCollision: () => findManagedProjectNamespaceCollision(
            fullPath,
            projectMountIdentity,
            projectMountSourceIdentity,
            profile,
            bindGuard,
        ),
        assertProjectSources: () => { assertPreparedProjectMountSources(); },
        assertDeviceSources: () => { assertPreparedDeviceLabMountSources(preparedDeviceLabSources); },
        assertFilesystemSources: () => { assertRequiredFilesystemMountSources(); },
        verifyCreated: (id) => {
            // A completed run plus its exact materialized ID settles creation
            // before mount verification can publish a separate WSL helper.
            if (creation && /^[a-f0-9]{64}$/i.test(id) && getContainerIdentity(id)?.containerId === id) {
                settleRuntimeBindCreation(bindGuard, creation);
                creation = undefined;
            }
            const verification = verifyCreatedContainerMounts(
                id,
                verificationMounts,
                projectMountIdentity,
                bindGuard,
            );
            if (verification.kind === "verified") {
                forgetSharedTools(projectId, profile);
                publishStarted(id);
            }
            return verification;
        },
        syncMcp: (id) => { queueHelper(id, syncManagedMcpBundles); },
        fixSsh: (id) => { queueHelper(id, fixSshPermissions); },
        syncGit: (id) => { queueHelper(id, syncHostGitConfig); },
        finish: (id) => finish(id, true),
    }, {
        createCli: cli,
        prepareRunArgs: () => {
            beforeMutation();
            pointAgent();
            // CCC_DISABLE_PROXY is the escape hatch when the runtime-detect
            // heuristics get it wrong (exotic VPN/networking setups, mirrored
            // mode we failed to recognize, etc). Without the proxy only the host
            // network can reach host services on localhost, so it also keeps that.
            const proxyEnabled = (process.platform !== "linux" || isContainerHostRemote()) && process.env.CCC_DISABLE_PROXY !== "1";
            const runArgs = buildDockerRunArgs({
                containerName,
                fullPath,
                projectMountPath,
                foldersLater,
                profile,
                credentialMounts,
                gitIdentityMounts,
                claudeJsonFile: getClaudeJsonFile(profile),
                miseVolumeName,
                codexPackagesVolumeName,
                identity,
                pidsLimit: CONTAINER_PID_LIMIT,
                imageName: imageId,
                hostSshDir,
                managerSocket, sshAgentSocket, sshAgentLabel: ownPaths && runtimeInfo.dockerDesktop,
                extraMounts: preparedExtraMounts,
                projectMountIdentity,
                labRunner,
                deviceLabStateHostDir,
                containerDevicesHostDir: preparedDeviceLabSources.containerRoot.path,
                deviceLabOwnerId: currentDeviceLabOwnerId,
                deviceLabOwnerAuthFile: currentDeviceLabOwnerAuthFile,
                deviceLabMountIdentity: preparedDeviceLabSources.contractIdentity,
                proxyEnabled,
                isolatedNetwork: proxyEnabled && getRuntimeInfo().runtime === "docker" ? ensureIsolatedNetwork(runtimeSpawnSync) : undefined,
                containerHostRemote: process.platform !== "linux" || isContainerHostRemote(),
            });
            creation = beginRuntimeBindCreation(bindGuard, getRuntimeInvocation());
            return runArgs;
        },
        beforeCreating: prepareRetainedState,
        // The engine answered, so nothing is being created any more. After a timeout it may still be.
        afterRefusedCreate: () => {
            if (!creation || !getListedContainerId(containerName).known) return;
            settleRuntimeBindCreation(bindGuard, creation);
            creation = undefined;
        },
        createFailureHint: CONTAINER_INIT_UNAVAILABLE_HINT,
        labWarning: () => isLabRunnerProfile(profile) && labRunner.status === "unsupported"
            ? { unsupportedReason: labRunner.unsupportedReason }
            : null,
        explicitlyNotFound: containerInspectExplicitlyNotFound,
    }).run({
        containerName,
        projectMountIdentity,
        profile,
        debug,
    });
}

type DestructiveContainerOptions = ContainerDestructiveLifecycleOptions;

function projectContainerDestructiveLifecycle() {
    return createNativeContainerDestructiveLifecycle({
        resolvePath: resolve,
        projectId: getProjectId,
        containerName: getContainerName,
        withLifecycleLock: (prefix, operation) => withContainerLifecycleLock(prefix, operation),
        // What only keeps the container ready for the page ends with it, and is nothing that the user could find and exit.
        sessionClaims: (prefix, fullPath, profile) => userClaims(prefix, getSessionLockClaimsForContainer(prefix, {
            projectPath: fullPath, profile,
        })),
        ensureRuntime: () => { ensureDockerRunning(); },
        managedIdentity: (name, path) => {
            const listed = getListedContainerId(name);
            if (!listed.known) {
                throw new Error("Container inventory could not be inspected; the existing container was preserved.");
            }
            if (listed.containerId === null) return null;
            const inspected = inspectManagedProjectContainerIdentity(listed.containerId, path);
            if (!("identity" in inspected)) {
                throw new Error(`Existing container ownership could not be verified (${inspected.reason}); the existing container was preserved.`);
            }
            if (inspected.identity.containerId !== listed.containerId) {
                throw new Error("Existing container ownership could not be verified (container-id-changed); the existing container was preserved.");
            }
            return inspected.identity;
        },
        cleanupDevices: (fullPath, timeoutMs, profile) => {
            const report = cleanupOwnerDevices(fullPath, timeoutMs, profile);
            const cleanup = { kind: "observed" as const, stopped: 0, skipped: 0, failed: 0 };
            for (const result of report.results) cleanup[result.status] += 1;
            return cleanup;
        },
    });
}

export function stopProjectContainer(projectPath: string, profile?: string, options: DestructiveContainerOptions = {}): void {
    projectContainerDestructiveLifecycle().stop(projectPath, profile, options);
}

export function removeProjectContainer(projectPath: string, profile?: string, options: DestructiveContainerOptions = {}): void {
    projectContainerDestructiveLifecycle().remove(projectPath, profile, options);
    forgetSharedTools(getProjectId(resolve(projectPath)), profile);
}
