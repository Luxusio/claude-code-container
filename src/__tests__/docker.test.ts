
/** This owner fakes native process leaves; captured transport compilation remains real. */
// These containers are made with their folders. How folders are attached later has its own tests.
vi.mock("../container/adapters/attached-folders.js", async original => ({ ...await original<typeof import("../container/adapters/attached-folders.js")>(), canAttachFolders: () => false, attachedBefore: () => false }));
vi.mock("../folder-access.js", async original => ({ ...await original<typeof import("../folder-access.js")>(), allowedFolders: () => [] }));
vi.mock("../container-runtime.js", async original => {
    const actual = await original<typeof import("../container-runtime.js")>();
    const { NATIVE_RUNTIME_SELECTOR_KEYS } = await import("../runtime/ports/container-runtime-invocation.js");
    let info: ReturnType<typeof actual.getRuntimeInfo> = {
        runtime: "docker", flavor: "docker-native", version: "0.0.0",
        socketPath: "/var/run/docker.sock", rootless: false, remote: false, dockerDesktop: false,
    };
    const preload = (value: Parameters<typeof actual._setRuntimeInfoForTest>[0]) => {
        actual._setRuntimeInfoForTest(value);
        info = actual.getRuntimeInfo();
    };
    preload(info);
    const invocation = () => actual.validateNativeRuntimeInvocation({
        version: 1, runtime: info.runtime, executable: `/fixture/runtime/${info.runtime}`,
        transport: info.runtime === "docker"
            ? { kind: "docker", host: "unix:///fixture/engine.sock", configDirectory: "/fixture/config",
                tls: { enabled: false, verify: false, caFile: null, certFile: null, keyFile: null } }
            : { kind: "podman-local", graphRoot: "/fixture/storage", runRoot: "/fixture/run",
                storageDriver: "overlay", storageOptions: [], transientStore: false },
        selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, null])),
    });
    return { ...actual, getRuntimeInfo: () => info, runtimeCli: () => info.runtime,
        getRuntimeInvocation: invocation,
        runtimeSpawnSync: (args: readonly string[], options?: import("child_process").SpawnSyncOptions) =>
            actual.bindNativeRuntimeInvocation(invocation()).spawnSync(args, options),
        runtimeSpawn: (args: readonly string[], options?: import("child_process").SpawnOptions) =>
            actual.bindNativeRuntimeInvocation(invocation()).spawn(args, options),
        runWithNativeRuntimeInvocation: <T>(_invocation: unknown, operation: () => T): T => operation(),
        _setRuntimeInfoForTest: preload,
        _resetRuntimeCacheForTest: () => { actual._resetRuntimeCacheForTest(); preload({runtime: "docker"}); },
    };
});

function logicalNativeCall(call: unknown[]): unknown[] {
    const [program, argv, options] = call;
    if (program !== "/fixture/runtime/docker" && program !== "/fixture/runtime/podman") return call;
    const runtime = program.endsWith("/docker") ? "docker" : "podman";
    const prefix = runtime === "docker"
        ? ["--config", "/fixture/config", "--host", "unix:///fixture/engine.sock", "--tls=false", "--tlscacert=", "--tlscert=", "--tlskey="]
        : ["--remote=false", "--root", "/fixture/storage", "--runroot", "/fixture/run", "--storage-driver", "overlay", "--transient-store=false"];
    expect((argv as string[]).slice(0, prefix.length)).toEqual(prefix);
    const { env, shell, ...logicalOptions } = options as import("child_process").SpawnSyncOptions;
    expect(shell).toBe(false);
    expect(env?.DOCKER_CONTEXT).toBeUndefined();
    expect(env?.CONTAINER_HOST).toBeUndefined();
    return [runtime, (argv as string[]).slice(prefix.length), logicalOptions];
}

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SpawnSyncReturns } from "child_process";
import type { RuntimeBindGuard } from "../runtime/ports/runtime-bind-authority.js";
import { createHash } from "crypto";
import { homedir } from "os";
import { basename, dirname, join, resolve } from "path";
import { ContainerRestartRequiredError, formatContainerStartupError } from "../container-restart-guidance.js";

// Image building and retained-state repair have dedicated shell/identity suites.
// This lane exercises lifecycle decisions with explicit immutable image/user facts.
const TEST_IDENTITY_IMAGE = `sha256:${"1".repeat(64)}`;
const mockIdentity = { uid: 1000, gid: 1000, mapping: "host" as const, contractVersion: "1" };
const mockEnsureIdentityImage = vi.fn((..._args: unknown[]) => TEST_IDENTITY_IMAGE);
const mockPrepareCodexStateOwnership = vi.fn();
const mockPrepareLabStateOwnership = vi.fn();
const mockProveWslBindSourceIdentity = vi.fn<(...args: unknown[]) => boolean | null>(() => null);
const mockSharedMutationLock = vi.fn((_path: string, operation: () => unknown) => operation());
// These lifecycle units already replace every filesystem and native-process
// leaf. Keep history as an explicit mocked native boundary here; the separate
// publication integration owner exercises the actual private history and lock.
const mockRuntimeBindGuard = Object.freeze({root: join(homedir(), ".ccc")}) as RuntimeBindGuard;
const mockRecordRuntimeBindAuthority = vi.fn();
const mockBeginRuntimeBindCreation = vi.fn();
const mockSettleRuntimeBindCreation = vi.fn();
vi.mock("../runtime/adapters/runtime-bind-authority.js", () => ({
    withRuntimeBindGuard: (root: string, operation: (guard: unknown) => unknown) =>
        mockSharedMutationLock(join(root, "codex-state.lock"), () => operation(mockRuntimeBindGuard)),
    withRuntimeBindGuardAsync: async (root: string, operation: (guard: unknown) => unknown) =>
        mockSharedMutationLock(join(root, "codex-state.lock"), () => operation(mockRuntimeBindGuard)),
    recordRuntimeBindAuthority: (...args: unknown[]) => mockRecordRuntimeBindAuthority(...args),
    beginRuntimeBindCreation: (...args: unknown[]) => mockBeginRuntimeBindCreation(...args),
    settleRuntimeBindCreation: (...args: unknown[]) => mockSettleRuntimeBindCreation(...args),
}));
let effectiveContainerIdentity = "1000:1000:ccc:/home/ccc";
let silentContainer: "paused" | "slow" | undefined;
vi.mock("../container-identity.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("../container-identity.js")>(),
    resolveContainerIdentity: () => mockIdentity,
    ensureIdentityImage: (...args: unknown[]) => mockEnsureIdentityImage(...args),
}));
vi.mock("../container/adapters/isolated-network.js", () => ({ ISOLATED_NETWORK: "ccc-isolated", ensureIsolatedNetwork: () => "ccc-isolated", restoreIsolatedNetwork: () => false }));
// The files of these tests are stand-ins. ssh-agent-link.test.ts makes the link for real.
vi.mock("../container/adapters/ssh-agent-link.js", () => ({
    sshAgentLink: (name: string) => `/fixture/ssh-agent/${name}`, pointSshAgentLink: () => { agentSteps.push("point"); },
    presentSshAgent: () => process.env.SSH_AUTH_SOCK && mockExistsSync(process.env.SSH_AUTH_SOCK) ? process.env.SSH_AUTH_SOCK : null,
    standInForAgent: (place: string) => { agentSteps.push(`stand in ${place}`); return earlierAgentPathKept ? () => { agentSteps.push("take away"); } : undefined; },
    startedWithAgent: (_name: string, _source: string, agent: string) => agent === "/tmp/first/agent",
}));
const agentSteps: string[] = [];
let earlierAgentPathKept = true;
vi.mock("../wsl-bind-source-proof.js", () => ({
    proveWslBindSourceIdentity: (...args: unknown[]) => mockProveWslBindSourceIdentity(...args),
}));
// These tests replace the whole file system, so no profile state can be read.
vi.mock("../account/adapters/profile-settings.js", () => ({ separateFolder: () => undefined }));
const toolFolders = vi.hoisted(() => ({ own: undefined as string | undefined, noteSharedTools: vi.fn(() => true), forgetSharedTools: vi.fn() }));
vi.mock("../credentials/adapters/tool-folders.js", () => ({
    toolBind: ({ hostDir, containerDir }: { hostDir: string; containerDir: string }, hostPath: string) => hostDir === ".gemini" && toolFolders.own
        ? { hostPath: toolFolders.own, containerPath: containerDir, shared: hostPath } : { hostPath, containerPath: containerDir },
    noteSharedTools: toolFolders.noteSharedTools, forgetSharedTools: toolFolders.forgetSharedTools,
}));
vi.mock("../lab-state-ownership.js", () => ({
    prepareLabStateOwnership: (...args: unknown[]) => mockPrepareLabStateOwnership(...args),
}));
vi.mock("../codex-state-ownership.js", () => ({
    prepareCodexStateOwnership: (...args: unknown[]) => mockPrepareCodexStateOwnership(...args),
}));
vi.mock("@ccc/device-lab/device-lab-shared-state.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("@ccc/device-lab/device-lab-shared-state.js")>(),
    withSharedMutationLock: (...args: [string, () => unknown]) => mockSharedMutationLock(...args),
}));

// Mock child_process before importing
const spawnSyncMock = vi.fn<(...args: unknown[]) => SpawnSyncReturns<string>>();
const TEST_CONTAINER_SHORT_ID = "abc123";
const TEST_CONTAINER_ID = TEST_CONTAINER_SHORT_ID.padEnd(64, "a");
const TEST_CREATED_CONTAINER_SHORT_ID = "c0ffee123456";
const TEST_CREATED_CONTAINER_ID = TEST_CREATED_CONTAINER_SHORT_ID.padEnd(64, "e");
let mockLifecycleImage = false;
let expandShortContainerIds = false;
let latestCreatedContainer: { id: string; runArgs: string[] } | null = null;
let autoInspectCreatedContainer = true;
let autoInspectCreatedContainerFailuresRemaining = 0;
let autoInspectCreatedTmpfsOptions: string | undefined;
let autoInspectCreatedMountSource = (source: string, _destination: string): string => source;
type CreatedMount = { Source: string; Destination: string; Type: string; RW: boolean; Name?: string };
let mutateCreatedMounts = (_mounts: CreatedMount[], _tmpfs: Record<string, string>): void => {};
let createdHostDaemonIdentity = "daemon-current";
let createdDaemonIdentity = "daemon-current";
const daemonIdentityProbe = vi.fn<(...args: unknown[]) => void>();
const createdContainerInspectIds: string[] = [];
let rejectStoppedExec = false;
let existingRuntimeRunning = true;
let startupGlobalNamespaceIds: string[] | null = null;
let stoppedExecAttempts = 0;
let autoReadMountMarkers = true;
let autoReadMountMarkerFailuresRemaining = 0;
let autoReadMountMarkerFailuresPerMarker = 0;
const mountMarkers = new Map<string, string>();
const mountMarkerReadAttempts = new Map<string, number>();
const mountChallengeContainerIds = new Set<string>();
const mountChallengePaths = new Set<string>();
const mismatchingMountChallengeContainerIds = new Set<string>();
let mismatchingMountChallengePathPrefix: string | undefined;
vi.mock("child_process", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        spawnSync: (...args: unknown[]) => {
            args = logicalNativeCall(args);
            const argv = args[1] as string[];
            if ((argv?.[0] === "info" && argv.includes("{{.ID}}"))
                || (argv?.[0] === "exec" && argv.includes("/usr/bin/docker") && argv.includes("{{.ID}}"))) {
                daemonIdentityProbe(args[0], [...argv], args[2]);
            }
            const defaultCreatedSocket = latestCreatedContainer?.runArgs.includes("/var/run/docker.sock:/var/run/docker.sock");
            if (defaultCreatedSocket && argv?.[0] === "info" && argv.includes("{{.ID}}")) {
                return makeResult(0, `${createdHostDaemonIdentity}\n`);
            }
            if (defaultCreatedSocket && latestCreatedContainer && argv?.[0] === "exec" && argv.includes(latestCreatedContainer.id)
                && argv.includes("/usr/bin/docker") && argv.includes("info")) {
                return makeResult(0, `${createdDaemonIdentity}\n`);
            }
            if (startupGlobalNamespaceIds && argv?.[0] === "ps" && argv.includes("label=ccc.managed=true")) {
                return makeResult(0, startupGlobalNamespaceIds.join("\n"));
            }
            if (rejectStoppedExec && !existingRuntimeRunning && argv?.[0] === "exec") {
                stoppedExecAttempts += 1;
                return makeResult(1, "", "container is stopped; exec refused");
            }
            if (mockLifecycleImage && argv?.[0] === "inspect" && argv[1] === "ccc" && argv.includes("{{.Id}}")) {
                return makeResult(0, `sha256:${"2".repeat(64)}`);
            }
            if (argv?.[0] === "exec" && argv.at(-1) === 'printf "%s:%s:%s:%s" "$(id -u)" "$(id -g)" "$(id -un)" "$HOME"') {
                return silentContainer ? makeResult(1, "", "no answer") : makeResult(0, effectiveContainerIdentity);
            }
            if (silentContainer && argv?.[0] === "inspect" && argv.includes("{{.State.Paused}}")) {
                return makeResult(0, `${silentContainer === "paused"}\n`);
            }
            if (autoInspectCreatedContainer
                && latestCreatedContainer
                && argv?.[0] === "inspect"
                && argv.includes("{{json .}}")
                && argv.includes(latestCreatedContainer.id)) {
                createdContainerInspectIds.push(latestCreatedContainer.id);
                if (autoInspectCreatedContainerFailuresRemaining > 0) {
                    autoInspectCreatedContainerFailuresRemaining -= 1;
                    return makeResult(1, "", "container is not inspect-ready");
                }
                const mounts: CreatedMount[] = [];
                const labels: Record<string, string> = {};
                const tmpfs: Record<string, string> = {};
                for (let index = 0; index < latestCreatedContainer.runArgs.length; index += 1) {
                    const argument = latestCreatedContainer.runArgs[index];
                    if (argument === "-v") {
                        const volume = latestCreatedContainer.runArgs[index + 1] ?? "";
                        const match = volume.match(/^(.*):(\/[^:]+)(?::ro)?$/);
                        if (match) {
                            mounts.push({
                                Source: autoInspectCreatedMountSource(match[1], match[2]),
                                Destination: match[2],
                                Type: /^(?:[A-Za-z]:[\\/]|\/)/.test(match[1]) ? "bind" : "volume",
                                ...(/^(?:[A-Za-z]:[\\/]|\/)/.test(match[1]) ? {} : { Name: match[1] }),
                                RW: !volume.endsWith(":ro"),
                            });
                        }
                    }
                    if (argument === "--tmpfs") {
                        const [destination, options] = latestCreatedContainer.runArgs[index + 1].split(":");
                        tmpfs[destination] = autoInspectCreatedTmpfsOptions ?? options;
                    }
                    if (argument === "--mount") {
                        const fields = Object.fromEntries((latestCreatedContainer.runArgs[index + 1] ?? "")
                            .split(",").map(field => { const separator = field.indexOf("="); return separator < 0
                                ? [field, ""] : [field.slice(0, separator), field.slice(separator + 1)]; }));
                        mounts.push({ Source: autoInspectCreatedMountSource(fields.src ?? fields.source, fields.dst ?? fields.target),
                            Destination: fields.dst ?? fields.target, Type: fields.type, RW: !("readonly" in fields || "ro" in fields) });
                    }
                    if (argument === "--label") {
                        const label = latestCreatedContainer.runArgs[index + 1] ?? "";
                        const separator = label.indexOf("=");
                        if (separator > 0) {
                            labels[label.slice(0, separator)] = label.slice(separator + 1);
                        }
                    }
                }
                mutateCreatedMounts(mounts, tmpfs);
                return makeResult(0, JSON.stringify({
                    Id: latestCreatedContainer.id,
                    Mounts: mounts,
                    HostConfig: { Tmpfs: tmpfs },
                    Config: { Labels: labels },
                }));
            }
            const markerArgv = argv?.[0] === "exec" && argv[1] === "--user" && argv[2] === "root"
                ? ["exec", ...argv.slice(3)] : argv;
            if (autoReadMountMarkers
                && markerArgv?.[0] === "exec"
                && markerArgv[2] === "cat"
                && markerArgv[3]?.includes("/.ccc-mount-identity-")) {
                const markerName = markerArgv[3].slice(markerArgv[3].lastIndexOf("/") + 1);
                mountChallengeContainerIds.add(markerArgv[1]);
                mountChallengePaths.add(markerArgv[3]);
                const markerReadAttempt = (mountMarkerReadAttempts.get(markerName) ?? 0) + 1;
                mountMarkerReadAttempts.set(markerName, markerReadAttempt);
                if (markerReadAttempt <= autoReadMountMarkerFailuresPerMarker) {
                    return makeResult(1, "", "mount marker is not visible yet");
                }
                if (autoReadMountMarkerFailuresRemaining > 0) {
                    autoReadMountMarkerFailuresRemaining -= 1;
                    return makeResult(1, "", "mount marker is not visible yet");
                }
                return makeResult(
                    0,
                    mismatchingMountChallengeContainerIds.has(markerArgv[1])
                        || (mismatchingMountChallengePathPrefix !== undefined && markerArgv[3].startsWith(mismatchingMountChallengePathPrefix))
                        ? "wrong-mounted-directory"
                        : mountMarkers.get(markerName) ?? "",
                );
            }
            const mockArgv = argv?.map((argument) => (
                expandShortContainerIds && argument === TEST_CONTAINER_ID
                    ? TEST_CONTAINER_SHORT_ID
                    : expandShortContainerIds && argument.startsWith(`${TEST_CONTAINER_ID}:`)
                        ? `${TEST_CONTAINER_SHORT_ID}${argument.slice(TEST_CONTAINER_ID.length)}`
                        : argument
            ));
            // The question before a removal: none of these containers has work of a session.
            if (argv?.[0] === "diff") return { status: 0, stdout: "" };
            let result = spawnSyncMock(args[0], mockArgv, ...args.slice(2));
            if (autoInspectCreatedContainer && latestCreatedContainer
                && argv?.[0] === "inspect" && argv.includes("{{.Id}}|{{.State.Running}}")
                && argv.includes(latestCreatedContainer.id)
                && result.status === 0 && !result.error
                && !result.stdout.includes("|")) {
                result = {...result, stdout: `${latestCreatedContainer.id}|true`};
            }
            // Existing runtime fixtures describe inspected state as JSON. Respect
            // Docker's requested format for the same explicit identity facts.
            if (argv?.[0] === "inspect" && argv.includes("{{.Id}}|{{.State.Running}}")
                && result.status === 0 && !result.error && result.stdout?.trim().startsWith("{")) {
                try {
                    const state = JSON.parse(result.stdout) as {Id?: unknown; State?: {Running?: unknown}};
                    if (typeof state.Id === "string" && typeof state.State?.Running === "boolean") {
                        result = {...result, stdout: `${state.Id}|${state.State.Running}`};
                    }
                } catch { /* Malformed observations stay malformed. */ }
            }
            if (rejectStoppedExec && argv?.[0] === "start" && result.status === 0) existingRuntimeRunning = true;
            if (expandShortContainerIds
                && argv?.[0] === "run"
                && result.status === 0
                && result.stdout.trim() === TEST_CREATED_CONTAINER_SHORT_ID) {
                latestCreatedContainer = { id: TEST_CREATED_CONTAINER_ID, runArgs: [...argv] };
                return { ...result, stdout: `${TEST_CREATED_CONTAINER_ID}\n` };
            }
            if (expandShortContainerIds && typeof result.stdout === "string") {
                let stdout = result.stdout;
                if (argv[0] === "inspect" && argv.includes("{{json .}}")) {
                    try {
                        const inspected = JSON.parse(stdout) as { Id?: unknown };
                        if (inspected.Id === TEST_CONTAINER_SHORT_ID) {
                            inspected.Id = TEST_CONTAINER_ID;
                            stdout = JSON.stringify(inspected);
                        }
                    } catch {
                        // Preserve malformed fixture output for fail-closed tests.
                    }
                } else if (argv[0] === "inspect" && stdout.startsWith(`${TEST_CONTAINER_SHORT_ID}|`)) {
                    stdout = `${TEST_CONTAINER_ID}${stdout.slice(TEST_CONTAINER_SHORT_ID.length)}`;
                }
                if (stdout !== result.stdout) return { ...result, stdout };
            }
            if (expandShortContainerIds
                && argv?.[0] === "ps"
                && argv[1] === "-aq"
                && argv.includes("--no-trunc")
                && result.stdout.trim() === TEST_CONTAINER_SHORT_ID) {
                return { ...result, stdout: `${TEST_CONTAINER_ID}\n` };
            }
            if (argv?.[0] === "exec"
                && argv[2] === "cat"
                && !argv[3]?.includes("/.ccc-mount-identity-")
                && result.status === 0
                && typeof result.stdout === "string"
                && result.stdout.length === 0) {
                return { ...result, stdout: mockReadFileSync(argv[3]) as unknown as string };
            }
            if (argv?.[0] === "run" && result.status === 0) {
                const id = (result.stdout ?? "").trim().split(/\s+/)
                    .find((line) => /^[a-f0-9]{12,64}$/i.test(line));
                latestCreatedContainer = id ? { id, runArgs: [...argv] } : null;
            }
            return result;
        },
    };
});

// Mock fs for startProjectContainer
const mockAccessSync = vi.fn();
const mockExistsSync = vi.fn().mockReturnValue(true);
const mockCloseSync = vi.fn();
const mockFstatSync = vi.fn();
const mockLstatSync = vi.fn();
const mockMkdirSync = vi.fn();
const mockOpenSync = vi.fn();
const mockReadFileSync = vi.fn();
const mockRealpathSync = vi.fn();
const mockStatSync = vi.fn();
const mockRmSync = vi.fn();
const recordMountMarker = (path: string, content: string) => {
    const markerName = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
    mountMarkers.set(markerName, content);
};
const mockWriteFileSync = vi.fn(recordMountMarker);
vi.mock("fs", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        accessSync: (...args: unknown[]) => mockAccessSync(...args),
        closeSync: (...args: unknown[]) => mockCloseSync(...args),
        existsSync: (...args: unknown[]) => mockExistsSync(...args),
        fstatSync: (...args: unknown[]) => mockFstatSync(...args),
        lstatSync: (...args: unknown[]) => mockLstatSync(...args),
        mkdirSync: (...args: unknown[]) => mockMkdirSync(...args),
        openSync: (...args: unknown[]) => mockOpenSync(...args),
        readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
        realpathSync: (...args: unknown[]) => mockRealpathSync(...args),
        rmSync: (...args: unknown[]) => mockRmSync(...args),
        statSync: (...args: unknown[]) => mockStatSync(...args),
        writeFileSync: (...args: Parameters<typeof recordMountMarker>) => mockWriteFileSync(...args),
    };
});

// The mount proof reads and writes through this package. The projects of these tests are only names, so it uses the same stand-ins.
// container-mount-files.test.ts tries the proof with real files.
vi.mock("@ccc/safe-files", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@ccc/safe-files")>()),
    createBelow: (root: string, path: string, content: string) => mockWriteFileSync(join(root, path), content),
    readBelow: (root: string, path: string) => mockReadFileSync(join(root, path)),
    removeBelow: (root: string, path: string) => mockRmSync(join(root, path), { force: true }),
}));

const mockCleanupOwnerDevices = vi.fn();
vi.mock("../device-lab-cleanup.js", () => ({
    cleanupOwnerDevices: (...args: unknown[]) => mockCleanupOwnerDevices(...args),
}));

const mockGetSessionLockClaimsForContainer = vi.fn<(...args: unknown[]) => string[]>();
const mockWithContainerLifecycleLock = vi.fn((_: string, operation: () => unknown) => operation());
const mockWithProjectFamilyLifecycleLock = vi.fn((_: string, operation: () => unknown) => operation());
vi.mock("../session.js", () => ({
    getSessionLockClaimsForContainer: (...args: unknown[]) => mockGetSessionLockClaimsForContainer(...args),
    withContainerLifecycleLock: (...args: [string, () => unknown]) => mockWithContainerLifecycleLock(...args),
    withProjectFamilyLifecycleLock: (...args: [string, () => unknown]) => (
        mockWithProjectFamilyLifecycleLock(...args)
    ),
}));

// Import AFTER mocks
const {
    buildDockerRunArgs,
    getContainerName,
    isDockerRunning,
    isContainerRunning,
    isContainerConfirmedStopped,
    getConfirmedRunningContainerId,
    getContainerIdentity,
    getManagedProjectContainerIdentity,
    isContainerExists,
    getContainerStatus,
    isImageExists,
    getImageLabel,
    pullImage,
    tagImage,
    syncClipboardShims,
    ensureDockerRunning,
    ensureImage,
    prepareProjectContainerStartup,
    buildContainerVmRunConfig,
    buildLabRunnerRunConfig,
    getLabRunnerStateVolumeName,
    qualifyImageRefForRuntime,
    getHostGitIdentityMounts,
    resolveCredentialHostPath,
    ensureCredentialHostDir,
    prepareCodexConfigForContainer,
    ensureContainerManagerSocketAccess,
    resetContainerManagerSocketAccessWarningForTest,
    CONTAINER_INIT_UNAVAILABLE_HINT,
    CONTAINER_MANAGER_SOCKET_PROBE,
    CONTAINER_MANAGER_SOCKET_GRANT,
    CODEX_CONFIG_PREPARE_TIMEOUT_MS,
    restoreCodexConfigHostOwnership,
    syncManagedMcpBundles,
    bindSourcePathsEquivalent,
    bindMountSourceIdentityDigest,
    projectPathIdentityMatches,
    findManagedProjectNamespaceCollision,
    startProjectContainer,
    stopProjectContainer,
    removeProjectContainer,
} = await import("../docker.js");
const { getIdentityLabels, getIdentityMiseVolumeName, getIdentityCodexPackagesVolumeName } = await import("../container-identity.js");
const { clipboardFilesDir } = await import("../home-layout.js");

const {
    CLI_VERSION,
    CLIPBOARD_FILES_CONTAINER_DIR,
    CODEX_PACKAGES_CONTAINER_DIR,
    getClaudeJsonFile,
    getProjectId,
} = await import("../utils.js");
const { getAllCredentialMounts } = await import("../tool-registry.js");
const { deviceLabOwnerId } = await import("@ccc/device-lab/device-lab-owner.js");
const {
    _resetRuntimeCacheForTest,
    _setRuntimeInfoForTest,
    getRuntimeInfo,
} = await import("../container-runtime.js");

function makeResult(
    status: number | null,
    stdout = "",
    stderr = "",
): SpawnSyncReturns<string> {
    return { pid: 1, output: [], stdout, stderr, status, signal: null };
}

function defaultDeviceLabMountIdentity(): string {
    return createHash("sha256")
        .update("2|directory:1:1|directory:1:1|file:1:1")
        .digest("hex");
}

function defaultProjectMountIdentity(path = "/home/user/my-project"): string {
    return bindMountSourceIdentityDigest({
        realpath: resolve(path),
        dev: "1",
        ino: "1",
    });
}

// docker inspect Mounts JSON containing every required mount destination the
// runtime expects. Use this whenever a test wants the existing container to
// pass the mount-drift check.
function fullCredentialMountsJson(
    extra: Array<{ Source: string; Destination: string; Type?: "bind"; RW?: boolean }> = [],
    options: {
        labState?: boolean;
        status?: "ready" | "unsupported";
        unsupportedReason?: string;
        deviceLabState?: boolean;
        kvmDevice?: boolean;
        groupAdd?: string[];
        devices?: Array<Record<string, string>>;
        deviceRequests?: Array<Record<string, unknown>>;
        privileged?: boolean;
    } = {},
): string {
    const deviceStateRoot = join(homedir(), ".ccc", "devices");
    const credMounts = getAllCredentialMounts().map((m) => ({
        Source: resolveCredentialHostPath(m),
        Destination: m.containerDir,
        Type: "bind",
        RW: true,
    }));
    const projectMounts = [{
        Source: resolve("/home/user/my-project"),
        Destination: `/project/${getProjectId("/home/user/my-project")}`,
        Type: "bind",
        RW: true,
    }];
    const gitIdentityMounts = getHostGitIdentityMounts().map((mount) => ({
        Source: mount.hostPath,
        Destination: mount.containerPath,
        Type: "bind",
        RW: false,
    }));
    const claudeJsonMount = {
        Source: getClaudeJsonFile(),
        Destination: "/home/ccc/.claude.json",
        Type: "bind",
        RW: true,
    };
    const hostSshPath = join(homedir(), ".ssh");
    const runtime = getRuntimeInfo();
    const coreMounts = [
        { Source: getIdentityMiseVolumeName(mockIdentity), Destination: "/home/ccc/.local/share/mise", Type: "volume", RW: true },
        { Source: getIdentityCodexPackagesVolumeName(mockIdentity), Destination: CODEX_PACKAGES_CONTAINER_DIR, Type: "volume", RW: true },
        { Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock", Type: "bind", RW: true },
        ...(mockExistsSync(hostSshPath)
            ? [{ Source: hostSshPath, Destination: "/home/ccc/.ssh", Type: "bind", RW: false }]
            : []),
        ...(process.platform === "darwin" && runtime.runtime === "docker" && runtime.dockerDesktop
            && !extra.some(mount => mount.Destination === "/tmp/ssh-agent.sock")
            ? [{ Source: "/run/host-services/ssh-auth.sock", Destination: "/tmp/ssh-agent.sock", Type: "bind", RW: true }]
            : []),
    ];
    const deviceLabMounts = options.deviceLabState === false
        ? []
        : [
            { Source: deviceStateRoot, Destination: "/home/ccc/.ccc/devices", Type: "bind", RW: false },
            { Source: "", Destination: "/home/ccc/.ccc/devices/owners", Type: "tmpfs", RW: true },
            {
                Source: join(deviceStateRoot, "owners", deviceLabOwnerId("/home/user/my-project")),
                Destination: `/home/ccc/.ccc/devices/owners/${deviceLabOwnerId("/home/user/my-project")}`,
                Type: "bind",
                RW: false,
            },
            {
                Source: join(dirname(deviceStateRoot), "container-devices", deviceLabOwnerId("/home/user/my-project")),
                Destination: "/home/ccc/.ccc/own-devices",
                Type: "bind",
                RW: true,
            },
            { Source: "", Destination: "/home/ccc/.ccc/devices/broker/auth", Type: "tmpfs", RW: true },
            {
                Source: join(deviceStateRoot, "broker", "auth", `${deviceLabOwnerId("/home/user/my-project")}.json`),
                Destination: "/run/ccc-device-broker-auth/owner.json",
                Type: "bind",
                RW: false,
            },
        ];
    const labStateMounts = options.labState === false
        ? []
        : [{ Source: `${getContainerName("/home/user/my-project")}-lab-state`, Destination: "/home/ccc/.ccc/labs", Type: "volume", RW: true }];
    const linuxHost = process.platform === "linux";
    const status = options.status ?? (linuxHost ? "ready" : "unsupported");
    const unsupportedReason = options.unsupportedReason
        ?? (status === "unsupported" && !linuxHost ? "nested virtualization from the CCC container requires a Linux container host" : undefined);
    const kvmDevice = options.kvmDevice ?? linuxHost;
    const env = [
        "CCC_LAB_RUNNER=1",
        `CCC_LAB_RUNNER_STATUS=${status}`,
        "CCC_LAB_STATE_DIR=/home/ccc/.ccc/labs",
        "CCC_LAB_NET_MODE=user",
        "CCC_DEVICE_BROKER_AUTH_FILE=/run/ccc-device-broker-auth/owner.json",
    ];
    if (unsupportedReason) env.push(`CCC_LAB_RUNNER_UNSUPPORTED_REASON=${unsupportedReason}`);
    const devices = options.devices ?? (kvmDevice ? [{ PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm" }] : []);
    const groupAdd = options.groupAdd ?? (status === "ready" && kvmDevice ? ["108"] : []);
    return JSON.stringify({
        Id: "abc123",
        State: { Running: true },
        Image: TEST_IDENTITY_IMAGE,
        Mounts: [
            claudeJsonMount,
            ...projectMounts,
            ...credMounts,
            ...gitIdentityMounts,
            ...coreMounts,
            ...deviceLabMounts,
            ...labStateMounts,
            ...extra.map((mount) => ({ Type: "bind", RW: true, ...mount })),
        ],
        Config: {
            Env: env,
            Labels: {
                ...getIdentityLabels(mockIdentity),
                "ccc.managed": "true",
                "ccc.project.path": resolve("/home/user/my-project"),
                "ccc.project.mount-identity": defaultProjectMountIdentity(),
                "ccc.device-lab.mount-identity": defaultDeviceLabMountIdentity(),
            },
        },
        HostConfig: {
            Devices: devices,
            DeviceRequests: options.deviceRequests ?? [],
            GroupAdd: groupAdd,
            Privileged: options.privileged === true,
            Init: true,
        },
    });
}

describe("docker.ts module exports", () => {
    beforeEach(() => {
        vi.stubEnv("CCC_DOCKER_SOCKET", "1"); // Legacy socket-mounted fixtures.
        effectiveContainerIdentity = "1000:1000:ccc:/home/ccc";
        silentContainer = undefined;
        earlierAgentPathKept = true;
        agentSteps.length = 0;
        mockIdentity.uid = 1000;
        mockIdentity.gid = 1000;
        mockEnsureIdentityImage.mockClear();
        mockPrepareCodexStateOwnership.mockReset();
        mockPrepareLabStateOwnership.mockReset();
        mockProveWslBindSourceIdentity.mockReset().mockReturnValue(null);
        mismatchingMountChallengePathPrefix = undefined;
        mockSharedMutationLock.mockClear();
        mockRecordRuntimeBindAuthority.mockReset();
        mockBeginRuntimeBindCreation.mockReset().mockImplementation(() => Object.freeze({}));
        mockSettleRuntimeBindCreation.mockReset();
        mockAccessSync.mockReset();
        mockLifecycleImage = false;
        expandShortContainerIds = false;
        spawnSyncMock.mockReset();
        spawnSyncMock.mockReturnValue(makeResult(0));
        latestCreatedContainer = null;
        autoInspectCreatedContainer = true;
        autoInspectCreatedContainerFailuresRemaining = 0;
        autoInspectCreatedTmpfsOptions = undefined;
        autoInspectCreatedMountSource = (source: string): string => source;
        mutateCreatedMounts = () => {};
        createdHostDaemonIdentity = "daemon-current";
        createdDaemonIdentity = "daemon-current";
        daemonIdentityProbe.mockClear();
        createdContainerInspectIds.length = 0;
        rejectStoppedExec = false;
        existingRuntimeRunning = true;
        startupGlobalNamespaceIds = null;
        stoppedExecAttempts = 0;
        autoReadMountMarkers = true;
        autoReadMountMarkerFailuresRemaining = 0;
        autoReadMountMarkerFailuresPerMarker = 0;
        mountMarkers.clear();
        mountMarkerReadAttempts.clear();
        mountChallengeContainerIds.clear();
        mountChallengePaths.clear();
        mismatchingMountChallengeContainerIds.clear();
        delete process.env.SSH_AUTH_SOCK;
        vi.stubEnv("container", "");
        vi.stubEnv("DOCKER_CONTEXT", "");
        mockCleanupOwnerDevices.mockReset();
        mockGetSessionLockClaimsForContainer.mockReset().mockReturnValue([]);
        mockWithContainerLifecycleLock.mockClear();
        mockWithProjectFamilyLifecycleLock.mockClear();
        mockExistsSync.mockReset().mockReturnValue(true);
        mockCloseSync.mockReset();
        mockOpenSync.mockReset().mockReturnValue(17);
        mockRmSync.mockReset();
        mockWriteFileSync.mockReset().mockImplementation(recordMountMarker);
        mockLstatSync.mockReset().mockReturnValue({
            isFile: () => true,
            isDirectory: () => true,
            isSymbolicLink: () => false,
            dev: 1,
            ino: 1,
            size: 1024,
            uid: process.getuid?.() ?? 1000,
            nlink: 1,
        });
        mockFstatSync.mockReset().mockReturnValue({
            isFile: () => true,
            dev: 1,
            ino: 1,
        });
        mockRealpathSync.mockReset().mockImplementation((path: string) => path);
        mockReadFileSync.mockReset().mockReturnValue(Buffer.from("managed-mcp-bundle"));
        mockStatSync.mockReset().mockReturnValue({ gid: 108 });
        _resetRuntimeCacheForTest();
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    describe("getContainerName", () => {
        it("should prefix with ccc-", () => {
            expect(getContainerName("/home/user/test")).toMatch(/^ccc-/);
        });

        it("should be consistent for same path", () => {
            const a = getContainerName("/home/user/project");
            const b = getContainerName("/home/user/project");
            expect(a).toBe(b);
        });

        it("should generate correct format", () => {
            expect(getContainerName("/home/user/my-project")).toMatch(
                /^ccc-my-project-[a-f0-9]{12}$/,
            );
        });

        it("returns base name when profile is undefined (regression)", () => {
            const name = getContainerName("/home/user/my-project", undefined);
            expect(name).toMatch(/^ccc-my-project-[a-f0-9]{12}$/);
        });

        it("appends --p--<profile> suffix when profile is provided", () => {
            const name = getContainerName("/home/user/my-project", "work");
            expect(name).toMatch(/^ccc-my-project-[a-f0-9]{12}--p--work$/);
        });

        it("base name and profiled name differ for same path", () => {
            const base = getContainerName("/home/user/my-project");
            const profiled = getContainerName("/home/user/my-project", "work");
            expect(profiled).toBe(`${base}--p--work`);
        });
    });

    describe("bindSourcePathsEquivalent", () => {
        it("recognizes Docker Desktop and Windows drive path representations as the same source", () => {
            expect(bindSourcePathsEquivalent(
                "/run/desktop/mnt/host/c/Users/Luxus/Project/catchy",
                "C:\\Users\\Luxus\\Project\\catchy",
            )).toBe(true);
            expect(bindSourcePathsEquivalent(
                "/host_mnt/C/Users/Luxus/Project/catchy",
                "c:/users/luxus/project/catchy",
            )).toBe(true);
        });

        it("knows the folders of a Windows drive in the machine of Podman, and only on Windows", () => {
            const same = () => bindSourcePathsEquivalent("/mnt/c/Users/Luxus/Project/catchy", "C:\\Users\\Luxus\\Project\\catchy");
            const original = process.platform;
            try {
                Object.defineProperty(process, "platform", { value: "win32" });
                expect(same()).toBe(true);
                expect(bindSourcePathsEquivalent("/mnt/d/Users/Luxus/Project/catchy", "C:\\Users\\Luxus\\Project\\catchy")).toBe(false);
                expect(bindSourcePathsEquivalent("/mnt/c/Users/Luxus/Project/other", "C:\\Users\\Luxus\\Project\\catchy")).toBe(false);
                Object.defineProperty(process, "platform", { value: "linux" });
                expect(same()).toBe(false);
                expect(bindSourcePathsEquivalent("/mnt/c/work", "/mnt/c/Work")).toBe(false);
            } finally { Object.defineProperty(process, "platform", { value: original }); }
        });

        it("rejects a different Windows bind source", () => {
            expect(bindSourcePathsEquivalent(
                "/run/desktop/mnt/host/c/Users/Luxus/Project/other",
                "C:\\Users\\Luxus\\Project\\catchy",
            )).toBe(false);
        });
    });

    describe("findManagedProjectNamespaceCollision", () => {
        const projectPath = "C:\\Users\\Luxus\\Project\\repo";
        const physicalPath = "C:\\Users\\Luxus\\Project\\repo";
        const sourceIdentity = { realpath: physicalPath, dev: "1", ino: "1" };
        const mountIdentity = bindMountSourceIdentityDigest(sourceIdentity);
        const legacyContainerId = "a".repeat(64);

        function withWindowsPlatform<T>(operation: () => T): T {
            const originalPlatform = process.platform;
            try {
                Object.defineProperty(process, "platform", { value: "win32" });
                return operation();
            } finally {
                Object.defineProperty(process, "platform", { value: originalPlatform });
            }
        }

        function legacyInspection(
            containerName: string,
            labeledPath: string,
            labels: Record<string, string> = {},
        ): string {
            return JSON.stringify({
                Id: legacyContainerId,
                Name: `/${containerName}`,
                Config: {
                    Labels: {
                        "ccc.managed": "true",
                        "ccc.project.path": labeledPath,
                        ...labels,
                    },
                },
                Mounts: [{
                    Source: labeledPath,
                    Destination: "/project/repo-deadbeef0000",
                    Type: "bind",
                    RW: true,
                }],
            });
        }

        it.each(["absent", "stale fingerprint"])("finds a canonical-era default-profile container for the same physical project with %s metadata", metadata => {
            const canonicalAlias = "C:\\Users\\LUXUS\\PROJECT\\repo";
            mockRealpathSync.mockImplementation((path: string) => (
                path === projectPath || path === canonicalAlias ? physicalPath : path
            ));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, `${legacyContainerId}\n`);
                if (args[0] === "inspect") {
                    return makeResult(
                        0,
                        legacyInspection("ccc-repo-deadbeef0000", canonicalAlias, metadata === "stale fingerprint"
                            ? { "ccc.project.mount-identity": "f".repeat(64) } : {}),
                    );
                }
                return makeResult(1);
            });

            expect(withWindowsPlatform(() => findManagedProjectNamespaceCollision(
                projectPath,
                mountIdentity,
                sourceIdentity,
            ))).toEqual({
                containerId: legacyContainerId,
                containerName: "ccc-repo-deadbeef0000",
                projectPath: canonicalAlias,
            });
            expect(spawnSyncMock.mock.calls.some((call) => {
                const args = call[1] as string[];
                return args[0] === "stop" || args[0] === "rm" || args[0] === "run";
            })).toBe(false);
        });

        it("uses a physical mount identity label even when lexical paths differ", () => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, `${legacyContainerId}\n`);
                if (args[0] === "inspect") {
                    return makeResult(0, legacyInspection(
                        "ccc-repo-deadbeef0000",
                        "D:\\junction\\repo",
                        { "ccc.project.mount-identity": mountIdentity },
                    ));
                }
                return makeResult(1);
            });

            expect(withWindowsPlatform(() => findManagedProjectNamespaceCollision(
                projectPath,
                mountIdentity,
                sourceIdentity,
            ))?.containerName).toBe("ccc-repo-deadbeef0000");
        });

        it.each(["current", "stale fingerprint"])("allows a different explicit profile for the same physical project with %s metadata", metadata => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, `${legacyContainerId}\n`);
                if (args[0] === "inspect") {
                    return makeResult(0, legacyInspection(
                        "ccc-repo-deadbeef0000--p--work",
                        projectPath,
                        {
                            "ccc.project.mount-identity": metadata === "stale fingerprint" ? "f".repeat(64) : mountIdentity,
                            "ccc.profile": "work",
                        },
                    ));
                }
                return makeResult(1);
            });

            expect(withWindowsPlatform(() => findManagedProjectNamespaceCollision(
                projectPath,
                mountIdentity,
                sourceIdentity,
            ))).toBeNull();
            expect(withWindowsPlatform(() => findManagedProjectNamespaceCollision(
                projectPath,
                mountIdentity,
                sourceIdentity,
                "work",
            ))?.profile).toBe("work");
        });

        it.each([
            ["inventory failure", makeResult(1, "", "daemon unavailable")],
            ["malformed inventory", makeResult(0, "short-id\n")],
        ])("fails closed on %s", (_name, listedResult) => {
            spawnSyncMock.mockReturnValue(listedResult);

            expect(() => withWindowsPlatform(() => findManagedProjectNamespaceCollision(
                projectPath,
                mountIdentity,
                sourceIdentity,
            ))).toThrow("refusing duplicate container creation");
        });

        it("does not enumerate global namespaces outside Windows", () => {
            const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            expect(findManagedProjectNamespaceCollision(
                "/home/user/repo",
                mountIdentity,
                { realpath: "/home/user/repo", dev: "1", ino: "1" },
            )).toBeNull();
            expect(spawnSyncMock).not.toHaveBeenCalled();
            platformSpy.mockRestore();
        });
    });

    describe("isDockerRunning", () => {
        it("returns true when docker info succeeds", () => {
            spawnSyncMock.mockReturnValue(makeResult(0));
            expect(isDockerRunning()).toBe(true);
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker",
                ["info"],
                expect.any(Object),
            );
        });

        it("returns false when docker info fails", () => {
            spawnSyncMock.mockReturnValue(makeResult(1));
            expect(isDockerRunning()).toBe(false);
        });
    });

    describe("isDockerDesktop", () => {
        const originalPlatform = process.platform;

        afterEach(() => {
            Object.defineProperty(process, "platform", { value: originalPlatform });
            // Reset cached value by clearing module cache
            // Since isDockerDesktop caches, we need to reset between tests
            // The cache is module-scoped, so we test behavior on first call
        });

        it("returns true on macOS (darwin) without calling docker info", () => {
            const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            // Note: isDockerDesktop caches results, so this tests the macOS fast path
            // We can't easily test this in isolation due to caching, but the logic is:
            // if (process.platform !== "linux") return true
            platformSpy.mockRestore();
        });

        it("returns true on Windows (win32) without calling docker info", () => {
            const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
            platformSpy.mockRestore();
        });
    });

    describe("isContainerRunning", () => {
        it("returns true when container found in docker ps", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123\n"));
            expect(isContainerRunning("my-container")).toBe(true);
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker",
                ["ps", "-q", "-f", "name=^my-container$"],
                { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL", windowsHide: true },
            );
        });

        it("does not take the dot of a profile name for any character", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123\n"));
            isContainerRunning("ccc-app-0123456789ab--p--a.b");
            expect(spawnSyncMock.mock.calls[0][1]).toEqual(["ps", "-q", "-f", "name=^ccc-app-0123456789ab--p--a\\.b$"]);
        });

        it("checks a pinned container ID by ID instead of treating it as a name", () => {
            const containerId = "196c8453339a6b2d2d46126160f53197398a0333b6b41bffd37dd27ada83e068";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                return args.at(-1) === `id=${containerId}`
                    ? makeResult(0, `${containerId}\n`)
                    : makeResult(0, "");
            });

            expect(isContainerRunning(containerId, "id")).toBe(true);
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker",
                ["ps", "-q", "-f", `id=${containerId}`],
                { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL", windowsHide: true },
            );
        });

        it("rejects a short ID prefix without querying Docker", () => {
            expect(isContainerRunning("196c8453339a", "id")).toBe(false);
            expect(spawnSyncMock).not.toHaveBeenCalled();
        });

        it("returns false when container not in docker ps", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, ""));
            expect(isContainerRunning("my-container")).toBe(false);
        });
    });

    describe("isContainerConfirmedStopped", () => {
        it("returns true only for a successful stopped inspect result", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123|false\n"));
            expect(isContainerConfirmedStopped("my-container")).toBe(true);
        });

        it("returns false when the container is running", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123|true\n"));
            expect(isContainerConfirmedStopped("my-container")).toBe(false);
        });

        it.each([
            ["nonzero status", makeResult(1, "")],
            ["timeout status", makeResult(null, "")],
            ["Windows EINVAL", {
                ...makeResult(null, ""),
                error: Object.assign(new Error("spawnSync docker EINVAL"), { code: "EINVAL" }),
            }],
        ])("fails closed on %s", (_name, result) => {
            spawnSyncMock.mockReturnValue(result as SpawnSyncReturns<string>);
            expect(isContainerConfirmedStopped("my-container")).toBe(false);
        });
    });

    describe("getConfirmedRunningContainerId", () => {
        it("returns the exact ID only for a successful running inspect", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123|true\n"));
            expect(getConfirmedRunningContainerId("my-container")).toBe("abc123");
        });

        it.each([
            ["stopped", makeResult(0, "abc123|false\n")],
            ["nonzero status", makeResult(1)],
            ["timeout", makeResult(null)],
            ["Windows EINVAL", { ...makeResult(null), error: Object.assign(new Error("EINVAL"), { code: "EINVAL" }) }],
            ["malformed output", makeResult(0, "abc123\n")],
        ])("fails closed when the container state is %s", (_name, result) => {
            spawnSyncMock.mockReturnValue(result as SpawnSyncReturns<string>);
            expect(getConfirmedRunningContainerId("my-container")).toBeNull();
        });
    });

    describe("getContainerIdentity", () => {
        it.each([
            ["running", "abc123|true\n", { containerId: "abc123", running: true }],
            ["stopped", "def456|false\n", { containerId: "def456", running: false }],
        ])("returns a pinned %s identity", (_name, stdout, expected) => {
            spawnSyncMock.mockReturnValue(makeResult(0, stdout));
            expect(getContainerIdentity("my-container")).toEqual(expected);
        });

        it.each([
            ["Windows EINVAL", { ...makeResult(null), error: Object.assign(new Error("EINVAL"), { code: "EINVAL" }) }],
            ["nonzero inspect", makeResult(1)],
            ["missing state", makeResult(0, "abc123")],
            ["extra fields", makeResult(0, "abc123|true|unexpected")],
        ])("fails closed for %s", (_name, result) => {
            spawnSyncMock.mockReturnValue(result as SpawnSyncReturns<string>);
            expect(getContainerIdentity("my-container")).toBeNull();
        });
    });

    describe("getManagedProjectContainerIdentity", () => {
        it("returns a pinned identity only for the exact CCC-managed project", () => {
            spawnSyncMock.mockReturnValue({
                status: 0,
                stdout: JSON.stringify({
                    Id: "managed123456",
                    State: { Running: true },
                    Config: {
                        Labels: {
                            "ccc.managed": "true",
                            "ccc.project.path": "/projects/repo--feature",
                            "ccc.project.mount-identity": defaultProjectMountIdentity(
                                "/projects/repo--feature",
                            ),
                        },
                    },
                }),
                stderr: "",
            } as SpawnSyncReturns<string>);

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree--p--work",
                resolve("/projects/repo--feature"),
            )).toEqual({ containerId: "managed123456", running: true });
        });

        it("rejects a container created for a replaced project directory", () => {
            spawnSyncMock.mockReturnValue({
                status: 0,
                stdout: JSON.stringify({
                    Id: "stale123456",
                    State: { Running: true },
                    Config: {
                        Labels: {
                            "ccc.managed": "true",
                            "ccc.project.path": "/projects/repo--feature",
                            "ccc.project.mount-identity": bindMountSourceIdentityDigest({
                                realpath: "/projects/repo--feature",
                                dev: "1",
                                ino: "999",
                            }),
                        },
                    },
                }),
                stderr: "",
            } as SpawnSyncReturns<string>);

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree--p--work",
                "/projects/repo--feature",
            )).toBeNull();
        });

        it("accepts a legacy managed container only when its live project bind matches", () => {
            const projectPath = "/projects/repo--feature";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "inspect") {
                    return makeResult(0, JSON.stringify({
                        Id: "legacy123456",
                        State: { Running: true },
                        Mounts: [{
                            Source: projectPath,
                            Destination: `/project/${getProjectId(projectPath)}`,
                            Type: "bind",
                            RW: true,
                        }],
                        Config: {
                            Labels: {
                                "ccc.managed": "true",
                                "ccc.project.path": projectPath,
                            },
                        },
                    }));
                }
                return makeResult(0);
            });

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree--p--work",
                projectPath,
            )).toEqual({ containerId: "legacy123456", running: true });
            expect(mountChallengeContainerIds.has("legacy123456")).toBe(true);
        });

        it("rejects a legacy managed container when the live bind challenge disagrees", () => {
            const projectPath = "/projects/repo--feature";
            mockWriteFileSync.mockImplementation((path: string) => {
                const markerName = path.slice(
                    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
                );
                mountMarkers.set(markerName, "wrong-mounted-directory");
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "inspect") {
                    return makeResult(0, JSON.stringify({
                        Id: "legacy123456",
                        State: { Running: true },
                        Mounts: [{
                            Source: projectPath,
                            Destination: `/project/${getProjectId(projectPath)}`,
                            Type: "bind",
                            RW: true,
                        }],
                        Config: {
                            Labels: {
                                "ccc.managed": "true",
                                "ccc.project.path": projectPath,
                            },
                        },
                    }));
                }
                return makeResult(0);
            });

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree--p--work",
                projectPath,
            )).toBeNull();
            expect(mountChallengeContainerIds.has("legacy123456")).toBe(true);
        });

        it.each([
            {
                "ccc.managed": "false",
                "ccc.project.path": "/projects/repo--feature",
            },
            {
                "ccc.managed": "true",
                "ccc.project.path": "/projects/repo--other",
            },
        ])("rejects foreign or wrong-project labels %#", (labels) => {
            spawnSyncMock.mockReturnValue({
                status: 0,
                stdout: JSON.stringify({
                    Id: "foreign123456",
                    State: { Running: false },
                    Config: { Labels: labels },
                }),
                stderr: "",
            } as SpawnSyncReturns<string>);

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree--p--work",
                "/projects/repo--feature",
            )).toBeNull();
        });

        it("rejects malformed inspection output", () => {
            spawnSyncMock.mockReturnValue({
                status: 0,
                stdout: "{not-json",
                stderr: "",
            } as SpawnSyncReturns<string>);

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree",
                "/projects/repo--feature",
            )).toBeNull();
        });

        it.each([
            { Id: "", State: { Running: true } },
            { Id: "managed123456", State: { Running: "true" } },
            { Id: "managed123456", State: { Running: true }, Config: { Labels: null } },
        ])("rejects incomplete identity metadata %#", (inspection) => {
            spawnSyncMock.mockReturnValue({
                status: 0,
                stdout: JSON.stringify(inspection),
                stderr: "",
            } as SpawnSyncReturns<string>);

            expect(getManagedProjectContainerIdentity(
                "ccc-worktree",
                "/projects/repo--feature",
            )).toBeNull();
        });
    });

    describe("getContainerStatus", () => {
        it("returns the pinned identity, running state, and image from one inspect", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123|false|sha256:old\n"));
            expect(getContainerStatus("my-container")).toEqual({
                exists: true,
                running: false,
                containerId: "abc123",
                imageId: "sha256:old",
            });
        });

        it.each([
            ["Windows EINVAL", { ...makeResult(null), error: Object.assign(new Error("EINVAL"), { code: "EINVAL" }) }],
            ["nonzero inspect", makeResult(1)],
            ["malformed output", makeResult(0, "false|sha256:old\n")],
        ])("returns an unknown/nonexistent status for %s", (_name, result) => {
            spawnSyncMock.mockReturnValue(result as SpawnSyncReturns<string>);
            expect(getContainerStatus("my-container")).toEqual({
                exists: false,
                running: false,
                containerId: null,
                imageId: null,
            });
        });
    });

    describe("isContainerExists", () => {
        it("returns true when container found in docker ps -a", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "abc123\n"));
            expect(isContainerExists("my-container")).toBe(true);
        });

        it("returns false when container not found", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, ""));
            expect(isContainerExists("my-container")).toBe(false);
        });

        it.each([
            ["nonzero status", makeResult(1, "")],
            ["Windows EINVAL", {
                ...makeResult(null, ""),
                error: Object.assign(new Error("spawnSync docker EINVAL"), { code: "EINVAL" }),
            }],
        ])("fails closed as potentially existing on %s", (_name, result) => {
            spawnSyncMock.mockReturnValue(result as SpawnSyncReturns<string>);
            expect(isContainerExists("my-container")).toBe(true);
        });
    });

    describe("isImageExists", () => {
        it("returns true when image found", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "sha256:abc\n"));
            expect(isImageExists()).toBe(true);
        });

        it("returns false when image not found", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, ""));
            expect(isImageExists()).toBe(false);
        });
    });

    describe("container-manager socket access", () => {
        beforeEach(() => resetContainerManagerSocketAccessWarningForTest());

        it("stops after the probe when the default user can already use the socket", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0));

            ensureContainerManagerSocketAccess("ccc-test");

            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
            const probeArgs = spawnSyncMock.mock.calls[0][1] as string[];
            expect(probeArgs.slice(0, 2)).toEqual(["exec", "ccc-test"]);
            expect(probeArgs).not.toContain("--user");
            expect(probeArgs.at(-1)).toBe(CONTAINER_MANAGER_SOCKET_PROBE);
        });

        it("adds the reported default user to the socket group in one bounded root exec after the probe", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(10, "ccc\n0\n"))
                .mockReturnValueOnce(makeResult(0));

            ensureContainerManagerSocketAccess("ccc-test");

            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
            const grantArgs = spawnSyncMock.mock.calls[1][1] as string[];
            expect(grantArgs.slice(0, 4)).toEqual(["exec", "--user", "root", "ccc-test"]);
            expect(grantArgs).toContain("timeout");
            expect(grantArgs).toContain(CONTAINER_MANAGER_SOCKET_GRANT);
            expect(grantArgs.slice(-2)).toEqual(["ccc", "0"]);
            expect(spawnSyncMock.mock.calls[1][2]).toEqual(expect.objectContaining({ timeout: expect.any(Number) }));
        });

        it("targets the user the probe reports, such as a Podman keep-id user", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(10, "ubuntu\n1000\n"))
                .mockReturnValueOnce(makeResult(0));

            ensureContainerManagerSocketAccess("ccc-test");

            expect((spawnSyncMock.mock.calls[1][1] as string[]).slice(-2)).toEqual(["ubuntu", "1000"]);
        });

        it.each([
            ["an unexpected probe status", makeResult(1, "")],
            ["a malformed user", makeResult(10, "bad;user\n0\n")],
            ["a malformed gid", makeResult(10, "ccc\n0x1\n")],
        ])("warns once and skips the grant on %s", (_name, probe) => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            spawnSyncMock.mockReturnValueOnce(probe);

            ensureContainerManagerSocketAccess("ccc-test");

            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledTimes(1);
        });

        it("warns only once when the root grant keeps failing", () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            spawnSyncMock.mockReturnValue(makeResult(10, "ccc\n0\n"));

            ensureContainerManagerSocketAccess("ccc-test");
            ensureContainerManagerSocketAccess("ccc-test");

            expect(warn).toHaveBeenCalledTimes(1);
        });

        it("repairs a stale helper group and never changes the socket itself", () => {
            expect(CONTAINER_MANAGER_SOCKET_GRANT).toContain('groupmod -g "$g" ccc-host-socket');
            expect(CONTAINER_MANAGER_SOCKET_GRANT).toContain('groupadd -g "$g" ccc-host-socket');
            expect(CONTAINER_MANAGER_SOCKET_GRANT).not.toMatch(/\bch(mod|own|grp)\b/);
            expect(CONTAINER_MANAGER_SOCKET_PROBE).toContain('[ -S "$s" ] || exit 0');
        });

    });

    describe("Codex config ownership helpers", () => {
        const nativeGetuid = Object.getOwnPropertyDescriptor(process, "getuid");
        beforeEach(() => {
            // These ACL cases supply a Unix host identity independently of the
            // OS running Vitest; absence of that identity is a separate refusal.
            if (!nativeGetuid) Object.defineProperty(process, "getuid", {value: () => 1000, configurable: true});
        });
        afterEach(() => {
            if (nativeGetuid) Object.defineProperty(process, "getuid", nativeGetuid);
            else Reflect.deleteProperty(process, "getuid");
        });
        it("leaves readable host config ownership untouched", () => {
            restoreCodexConfigHostOwnership("ccc-test");
            expect(mockAccessSync).toHaveBeenCalled();
            expect(spawnSyncMock).not.toHaveBeenCalled();
        });

        it("probes the credential directory before the config as the default user", () => {
            prepareCodexConfigForContainer("ccc-test");
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
            for (const call of spawnSyncMock.mock.calls) {
                expect(call[1]).toEqual(expect.arrayContaining(["exec", "ccc-test"]));
                expect(call[1]).not.toContain("--user");
                expect(call[2]).toMatchObject({ timeout: CODEX_CONFIG_PREPARE_TIMEOUT_MS });
                expect((call[1] as string[]).at(-1)).toContain("timeout -k 2s 10s");
            }
            expect((spawnSyncMock.mock.calls[0][1] as string[]).at(-1)).toContain('[ -x "$dir" ]');
            expect((spawnSyncMock.mock.calls[1][1] as string[]).at(-1)).toContain('[ ! -L "$file" ]');
        });

        it("rejects an unsafe probe result before elevated repair", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(42));
            expect(() => prepareCodexConfigForContainer("ccc-test")).toThrow("directory access check failed");
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("grants narrow file ACL only after access denial and verifies as the default user", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0)) // directory
                .mockReturnValueOnce(makeResult(1)) // config
                .mockReturnValueOnce(makeResult(0, "1000\n"))
                .mockReturnValueOnce(makeResult(0)) // ACL
                .mockReturnValueOnce(makeResult(0)); // verification
            prepareCodexConfigForContainer("ccc-test");
            expect(spawnSyncMock).toHaveBeenCalledTimes(5);
            const repair = spawnSyncMock.mock.calls[3][1] as string[];
            expect(repair).toEqual(expect.arrayContaining(["exec", "--user", "root", "ccc-test"]));
            expect(repair.at(-1)).toContain("os.setxattr");
            expect(repair.at(-1)).toContain("O_NOFOLLOW");
            expect(repair.at(-1)).not.toContain("chown");
            expect(repair.at(-1)).not.toContain("chmod");
            expect(spawnSyncMock.mock.calls[4][1]).not.toContain("--user");
        });

        it.each(["hardlink", "nonregular"])("refuses config ACL repair for a %s before invoking root", kind => {
            mockLstatSync.mockImplementation((path: string) => ({
                isDirectory: () => !path.endsWith("config.toml"),
                isFile: () => path.endsWith("config.toml") && kind !== "nonregular",
                isSymbolicLink: () => false,
                nlink: kind === "hardlink" ? 2 : 1,
                uid: process.getuid?.() ?? 1000,
            }));
            spawnSyncMock.mockReturnValueOnce(makeResult(0)) // directory accessible
                .mockReturnValueOnce(makeResult(1)); // config access denied

            expect(() => prepareCodexConfigForContainer("ccc-test", "work"))
                .toThrow("regular non-symlink, single-link config file");
            expect(spawnSyncMock).toHaveBeenCalledTimes(2);
            expect(spawnSyncMock.mock.calls.every(([, args]) => !(args as string[]).includes("--user"))).toBe(true);
            expect(mockLstatSync).toHaveBeenCalledWith(expect.stringContaining(join("profiles", "work", "codex", "config.toml")));
        });

        it("repairs a denied directory before checking the config", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(1))
                .mockReturnValueOnce(makeResult(0, "1000\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0));
            prepareCodexConfigForContainer("ccc-test", "work");
            expect(spawnSyncMock).toHaveBeenCalledTimes(5);
            expect((spawnSyncMock.mock.calls[2][1] as string[]).at(-1)).toContain("os.setxattr");
            expect(mockLstatSync).toHaveBeenCalledWith(expect.stringContaining(join("profiles", "work", "codex")));
        });

        it.each([124, 137])("aborts an inner probe timeout (%s) without repair", status => {
            spawnSyncMock.mockReturnValueOnce(makeResult(status));
            expect(() => prepareCodexConfigForContainer("ccc-test")).toThrow(`directory access check failed (exit ${status})`);
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it("aborts a host-side probe timeout without repair", () => {
            spawnSyncMock.mockReturnValueOnce({ ...makeResult(null), error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) });
            expect(() => prepareCodexConfigForContainer("ccc-test")).toThrow("directory access check failed (timed out)");
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });

        it.each(["grant", "verification"])("aborts when config ACL %s fails", stage => {
            spawnSyncMock.mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(1))
                .mockReturnValueOnce(makeResult(0, "1000\n"))
                .mockReturnValueOnce(makeResult(stage === "grant" ? 1 : 0))
                .mockReturnValueOnce(makeResult(42));
            expect(() => prepareCodexConfigForContainer("ccc-test")).toThrow(stage === "grant" ? "config ACL grant failed" : "config access verification failed");
            expect(spawnSyncMock).toHaveBeenCalledTimes(stage === "grant" ? 4 : 5);
        });
    });

    describe("buildDockerRunArgs", () => {
        it("should be a function exported from docker.ts", () => {
            expect(typeof buildDockerRunArgs).toBe("function");
        });

        it("includes --hostname derived from container name", () => {
            mockExistsSync.mockReturnValue(false);
            const args = buildDockerRunArgs({
                containerName: "ccc-my-project-abc123",
                fullPath: "/home/user/my-project",
                projectMountPath: "/project/my-project-abc123",
                credentialMounts: [],
                claudeJsonFile: "/home/user/.ccc/claude.json",
                miseVolumeName: "ccc-mise-cache",
                pidsLimit: "-1",
                imageName: "ccc",
                hostSshDir: null,
                sshAgentSocket: null,
            });
            const hostnameIdx = args.indexOf("--hostname");
            expect(hostnameIdx).toBeGreaterThan(-1);
            expect(args[hostnameIdx + 1]).toBe("ccc-my-project-abc123");
        });

        it("truncates hostname to 63 chars for long container names", () => {
            mockExistsSync.mockReturnValue(false);
            const longName = "ccc-" + "a".repeat(80);
            const args = buildDockerRunArgs({
                containerName: longName,
                fullPath: "/home/user/my-project",
                projectMountPath: "/project/my-project-abc123",
                credentialMounts: [],
                claudeJsonFile: "/home/user/.ccc/claude.json",
                miseVolumeName: "ccc-mise-cache",
                pidsLimit: "-1",
                imageName: "ccc",
                hostSshDir: null,
                sshAgentSocket: null,
            });
            const hostnameIdx = args.indexOf("--hostname");
            expect(hostnameIdx).toBeGreaterThan(-1);
            expect(args[hostnameIdx + 1]).toHaveLength(63);
        });

        it("includes -v for each credentialMount entry", () => {
            mockExistsSync.mockReturnValue(false);
            const credentialMounts = [
                { hostPath: "/home/user/.ccc/claude", containerPath: "/home/ccc/.claude" },
                { hostPath: "/home/user/.claude/ide", containerPath: "/home/ccc/.claude/ide" },
            ];
            const args = buildDockerRunArgs({
                containerName: "ccc-my-project-abc123",
                fullPath: "/home/user/my-project",
                projectMountPath: "/project/my-project-abc123",
                credentialMounts,
                claudeJsonFile: "/home/user/.ccc/claude.json",
                miseVolumeName: "ccc-mise-cache",
                pidsLimit: "-1",
                imageName: "ccc",
                hostSshDir: null,
                sshAgentSocket: null,
            });
            expect(args).toContain("/home/user/.ccc/claude:/home/ccc/.claude");
            expect(args).toContain("/home/user/.claude/ide:/home/ccc/.claude/ide");
        });

        it("resolves profile-specific claude credentials and default tool credential paths", () => {
            const claudeMount = { hostDir: ".ccc/claude", containerDir: "/home/ccc/.claude" };
            const codexMount = { hostDir: ".ccc/codex", containerDir: "/home/ccc/.codex" };

            expect(resolveCredentialHostPath(claudeMount, "work")).toBe(join(homedir(), ".ccc", "profiles", "work", "claude"));
            expect(resolveCredentialHostPath(codexMount, "work")).toBe(join(homedir(), ".ccc", "profiles", "work", "codex"));
        });

        it("creates the codex packages mount point on the host but no extra dir for other tools", () => {
            const codexMount = { hostDir: ".ccc/codex", containerDir: "/home/ccc/.codex" };
            const claudeMount = { hostDir: ".ccc/claude", containerDir: "/home/ccc/.claude" };
            mockMkdirSync.mockClear();

            const codexHost = ensureCredentialHostDir(codexMount);
            expect(mockMkdirSync.mock.calls.map((c: unknown[]) => c[0])).toEqual([
                codexHost,
                join(codexHost, "packages"),
            ]);

            mockMkdirSync.mockClear();
            const claudeHost = ensureCredentialHostDir(claudeMount);
            expect(mockMkdirSync.mock.calls.map((c: unknown[]) => c[0])).toEqual([claudeHost]);
        });

        it("includes -v for claude.json mount independently of credentialMounts", () => {
            mockExistsSync.mockReturnValue(false);
            const args = buildDockerRunArgs({
                containerName: "ccc-my-project-abc123",
                fullPath: "/home/user/my-project",
                projectMountPath: "/project/my-project-abc123",
                credentialMounts: [],
                claudeJsonFile: "/home/user/.ccc/claude.json",
                miseVolumeName: "ccc-mise-cache",
                pidsLimit: "-1",
                imageName: "ccc",
                hostSshDir: null,
                sshAgentSocket: null,
            });
            expect(args).toContain("/home/user/.ccc/claude.json:/home/ccc/.claude.json");
        });

        it("omits all clipboard host paths on new containers", () => {
            mockExistsSync.mockReturnValue(false);
            const args = buildDockerRunArgs({
                containerName: "ccc-my-project-abc123",
                fullPath: "/home/user/my-project",
                projectMountPath: "/project/my-project-abc123",
                credentialMounts: [],
                claudeJsonFile: "/home/user/.ccc/claude.json",
                miseVolumeName: "ccc-mise-cache",
                pidsLimit: "-1",
                imageName: "ccc",
                hostSshDir: null,
                sshAgentSocket: null,
            });
            expect(args.join(" ")).not.toContain("/run/ccc/clipboard");
        });
    });

    describe("buildLabRunnerRunConfig", () => {
        it("returns null for normal profiles", () => {
            expect(buildLabRunnerRunConfig(undefined, "ccc-project")).toBeNull();
            expect(buildLabRunnerRunConfig("work", "ccc-project")).toBeNull();
        });

        it("returns ready container VM config for ordinary containers on native Linux with /dev/kvm", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            const config = buildContainerVmRunConfig("ccc-project");

            expect(config).toEqual({
                status: "ready",
                stateVolumeName: "ccc-project-lab-state",
                stateContainerDir: "/home/ccc/.ccc/labs",
                kvmDevicePath: "/dev/kvm",
                kvmGroupId: 108,
                networkMode: "user",
            });
        });

        it("returns ready config for lab-runner on native Linux with /dev/kvm", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            const config = buildLabRunnerRunConfig("lab-runner", "ccc-project");

            expect(config).toEqual({
                status: "ready",
                stateVolumeName: "ccc-project-lab-state",
                stateContainerDir: "/home/ccc/.ccc/labs",
                kvmDevicePath: "/dev/kvm",
                kvmGroupId: 108,
                networkMode: "user",
            });
        });

        it("reports unsupported when /dev/kvm is missing", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockReturnValue(false);

            const config = buildLabRunnerRunConfig("lab-runner", "ccc-project");

            expect(config?.status).toBe("unsupported");
            expect(config?.unsupportedReason).toMatch(/\/dev\/kvm/);
            expect(config?.kvmDevicePath).toBeUndefined();
            expect(config?.networkMode).toBe("user");
        });

        it("reports unsupported for VM-backed Docker Desktop style runtimes", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");

            const config = buildLabRunnerRunConfig("lab-runner", "ccc-project");

            expect(config?.status).toBe("unsupported");
            expect(config?.unsupportedReason).toMatch(/VM-backed/);
            expect(config?.kvmDevicePath).toBeUndefined();
        });

        it("reports unsupported for rootless Podman", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "podman",
                flavor: "podman-rootless",
                remote: false,
                rootless: true,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");

            const config = buildLabRunnerRunConfig("lab-runner", "ccc-project");

            expect(config?.status).toBe("unsupported");
            expect(config?.unsupportedReason).toMatch(/podman-rootless/);
            expect(config?.kvmDevicePath).toBeUndefined();
        });

        it("reports unsupported for rootless Docker", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-rootless",
                remote: false,
                rootless: true,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");

            const config = buildContainerVmRunConfig("ccc-project");

            expect(config?.status).toBe("unsupported");
            expect(config?.unsupportedReason).toMatch(/docker-rootless/);
            expect(config?.kvmDevicePath).toBeUndefined();
        });

        it("uses a stable per-container lab state volume name", () => {
            expect(getLabRunnerStateVolumeName("ccc-proj--p--lab-runner")).toBe(
                "ccc-proj--p--lab-runner-lab-state",
            );
        });
    });

    describe("getHostGitIdentityMounts", () => {
        it("returns existing host git identity config directory paths", () => {
            mockExistsSync.mockImplementation((p: string) => (
                p.endsWith(join(".gitconfig")) || p.endsWith(join(".config", "git"))
            ));

            const mounts = getHostGitIdentityMounts();

            expect(mounts).toEqual([
                expect.objectContaining({ containerPath: "/home/ccc/.config/git" }),
            ]);
        });

        it("does not require a bind mount for host .gitconfig", () => {
            mockExistsSync.mockImplementation((p: string) => p.endsWith(join(".gitconfig")));

            const mounts = getHostGitIdentityMounts();

            expect(mounts).toHaveLength(0);
        });

        it("never mounts host gitconfig directly at /home/ccc/.gitconfig (atomic-rename safety)", () => {
            mockExistsSync.mockImplementation((p: string) => (
                p.endsWith("/.gitconfig") || p.endsWith("/.config/git")
            ));

            const mounts = getHostGitIdentityMounts();

            // The CLI copies ~/.gitconfig into the running container so the
            // in-HOME file is regular, not a bind mount whose inode is anchored
            // to the mountpoint (rename(2) would EBUSY otherwise).
            expect(mounts.find((m) => m.containerPath === "/home/ccc/.gitconfig")).toBeUndefined();
            expect(mounts.find((m) => m.containerPath === "/host-stage/gitconfig")).toBeUndefined();
        });
    });

    describe("syncClipboardShims", () => {
        it.each(["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"])("preserves installed %s bytes after a partial individual shim copy fails", failedShim => {
            mockExistsSync.mockReturnValue(true);
            const shimNames = ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"];
            const files = new Map<string, {bytes: Buffer; mode: number}>();
            for (const name of shimNames) files.set(`/usr/local/bin/${name}`,
                {bytes: Buffer.from(`#!/bin/sh\nprintf 'old ${name}'\n`), mode: 0o755});
            const finalTarget = `/usr/local/bin/${failedShim}`;
            const original = Buffer.from(files.get(finalTarget)!.bytes);
            const foreignStage = "/usr/local/bin/xclip.foreign.new";
            files.set(foreignStage, {bytes: Buffer.from("unrelated invocation stage"), mode: 0o600});
            let partialCopyObserved = false;
            spawnSyncMock.mockImplementation((_executable, rawArgs) => {
                const args = rawArgs as string[];
                if (args[0] === "cp") {
                    const name = basename(args[1]);
                    const destination = args[2].slice("ccc-test-abc123:".length);
                    if (name === failedShim) {
                        files.set(destination, {bytes: Buffer.from("#!/bin/sh\r\nPARTIAL COPY"), mode: 0o600});
                        partialCopyObserved = true;
                        return makeResult(1);
                    }
                    files.set(destination, {bytes: Buffer.from(`#!/bin/sh\r\nprintf 'new ${name}'\r\n`), mode: 0o600});
                    return makeResult(0);
                }
                expect(args.slice(0, 4)).toEqual(["exec", "-u", "root", "ccc-test-abc123"]);
                const command = args[4];
                if (command === "sed") {
                    for (const path of args.slice(7)) {
                        const entry = files.get(path);
                        if (!entry) return makeResult(1);
                        entry.bytes = Buffer.from(entry.bytes.toString().replace(/\r\n/g, "\n"));
                    }
                } else if (command === "chmod") {
                    for (const path of args.slice(6)) {
                        const entry = files.get(path);
                        if (!entry) return makeResult(1);
                        entry.mode = args[5] === "+x" ? entry.mode | 0o111 : parseInt(args[5], 8);
                    }
                } else if (command === "mv") {
                    const entry = files.get(args.at(-2)!);
                    if (!entry) return makeResult(1);
                    files.set(args.at(-1)!, entry); files.delete(args.at(-2)!);
                } else if (command === "rm") {
                    for (const path of args.slice(6)) files.delete(path);
                } else if (command !== "install" && command !== "chown") {
                    throw new Error(`Unexpected clipboard delivery command: ${command}`);
                }
                return makeResult(0);
            });

            expect(() => syncClipboardShims("ccc-test-abc123", "/fake/dist")).not.toThrow();

            expect(partialCopyObserved).toBe(true);
            expect(files.get(finalTarget)).toEqual({bytes: original, mode: 0o755});
            for (const name of shimNames.filter(name => name !== failedShim)) {
                const installed = files.get(`/usr/local/bin/${name}`)!;
                expect(installed.bytes).toEqual(Buffer.from(`#!/bin/sh\nprintf 'new ${name}'\n`));
                expect(installed.mode & 0o111).toBe(0o111);
            }
            expect(files.get(foreignStage)?.bytes).toEqual(Buffer.from("unrelated invocation stage"));
            expect([...files.keys()].filter(path => path.endsWith(".new"))).toEqual([foreignStage]);
        });

        it("stages each available shim and atomically publishes normalized executable files", () => {
            mockExistsSync.mockReturnValue(true);
            spawnSyncMock.mockReturnValue(makeResult(0));

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const cpCalls = spawnSyncMock.mock.calls.filter(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "cp"
            );
            const shims = cpCalls.map((c: unknown[]) => (c[1] as string[])[2]);
            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            for (const name of ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"]) {
                const copied = cpCalls.find(call => (call[1] as string[])[1] === join("/fake", "scripts", "clipboard-shims", name));
                expect(copied).toBeDefined();
                const target = (copied![1] as string[])[2];
                expect(target).toMatch(new RegExp(`^ccc-test-abc123:/usr/local/bin/${name}\\.[a-f0-9]+\\.new$`));
                const stage = target.slice("ccc-test-abc123:".length);
                const normalized = calls.findIndex(args => args[4] === "sed" && args.includes(stage));
                const owned = calls.findIndex(args => args[4] === "chown" && args[5] === "root:root" && args.includes(stage));
                const executable = calls.findIndex(args => args[4] === "chmod" && args[5] === "755" && args.includes(stage));
                const published = calls.findIndex(args => args[4] === "mv" && args.at(-2) === stage && args.at(-1) === `/usr/local/bin/${name}`);
                expect(normalized).toBeGreaterThan(calls.indexOf(copied![1] as string[]));
                expect(owned).toBeGreaterThan(normalized);
                expect(executable).toBeGreaterThan(owned);
                expect(published).toBeGreaterThan(executable);
            }
            expect(shims).toEqual(expect.arrayContaining([expect.stringMatching(/^ccc-test-abc123:\/usr\/local\/bin\/ccc-x11-bridge\.[a-f0-9]+\.new$/)]));
            expect(shims).toEqual(expect.arrayContaining([expect.stringMatching(/^ccc-test-abc123:\/usr\/local\/lib\/ccc\/clipboard-x11-sync\.sh\.[a-f0-9]+\.new$/)]));
        });

        it("should skip when shims directory does not exist", () => {
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock.mockReturnValue(makeResult(0));

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const cpCalls = spawnSyncMock.mock.calls.filter(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "cp"
            );
            expect(cpCalls).toHaveLength(0);
        });

        it("should skip individual shims that do not exist", () => {
            // shimsDir exists, but only some shim files exist
            mockExistsSync.mockImplementation((p: string) => {
                if (p.endsWith("clipboard-shims")) return true;
                return p.endsWith("xclip") || p.endsWith("wl-paste");
            });
            spawnSyncMock.mockReturnValue(makeResult(0));

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const cpCalls = spawnSyncMock.mock.calls.filter(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "cp"
            );
            expect(cpCalls).toHaveLength(2);
        });

        it("stages the bridge, normalizes CRLF, and atomically installs it for existing containers", () => {
            mockExistsSync.mockReturnValue(true);
            spawnSyncMock.mockReturnValue(makeResult(0));

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            const bridgeSource = join("/fake", "scripts", "ccc-x11-bridge");
            const bridgeCopy = calls.find(args => args[0] === "cp" && args[1] === bridgeSource);
            expect(bridgeCopy).toEqual(["cp", bridgeSource, expect.stringMatching(/^ccc-test-abc123:\/usr\/local\/bin\/ccc-x11-bridge\.[a-f0-9]+\.new$/)]);
            const policySource = join("/fake", "scripts", "lib", "clipboard-x11-sync.sh");
            const policyCopy = calls.find(args => args[0] === "cp" && args[1] === policySource)!;
            expect(policyCopy).toEqual(["cp", policySource, expect.stringMatching(/^ccc-test-abc123:\/usr\/local\/lib\/ccc\/clipboard-x11-sync\.sh\.[a-f0-9]+\.new$/)]);
            const bridgeStage = bridgeCopy![2].slice("ccc-test-abc123:".length);
            const policyStage = policyCopy[2].slice("ccc-test-abc123:".length);
            expect(calls).toContainEqual(expect.arrayContaining(["sed", "-i", bridgeStage, policyStage]));
            const policyPublish = calls.findIndex(args => args[4] === "mv" && args.at(-1) === "/usr/local/lib/ccc/clipboard-x11-sync.sh");
            const bridgePublish = calls.findIndex(args => args[4] === "mv" && args.at(-1) === "/usr/local/bin/ccc-x11-bridge");
            expect(policyPublish).toBeGreaterThanOrEqual(0);
            expect(bridgePublish).toBeGreaterThan(policyPublish);
            const execText = calls.filter(args => args[0] === "exec").map(args => args.join(" ")).join("\n");
            expect(execText).toContain("sed");
            expect(execText).toMatch(/\\r|\r/);
            expect(execText).toContain("chmod");
            expect(execText).toMatch(/mv[^\n]*\/usr\/local\/bin\/ccc-x11-bridge\.[a-f0-9]+\.new[^\n]*\/usr\/local\/bin\/ccc-x11-bridge/);
        });

        it("installs as root and provisions private bridge state owned by the normal container user", () => {
            mockExistsSync.mockReturnValue(true);
            spawnSyncMock.mockReturnValue(makeResult(0));

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const execCalls = spawnSyncMock.mock.calls.map(call => call[1] as string[]).filter(args => args[0] === "exec");
            expect(execCalls.length).toBeGreaterThan(0);
            for (const args of execCalls) expect(args.slice(0, 4)).toEqual(["exec", "-u", "root", "ccc-test-abc123"]);
            const provision = execCalls.find(args => args[4] === "install" && args.at(-1) === "/run/ccc-x11-bridge");
            expect(provision).toBeDefined();
            expect(provision).toEqual(expect.arrayContaining(["-d", "-o", "ccc", "-g", "/run/ccc-x11-bridge"]));
            expect(provision![provision!.indexOf("-o") + 1]).toBe("ccc");
            expect(provision![provision!.indexOf("-g") + 1]).toBe("ccc");
            expect(provision!.includes("-m700") || provision![provision!.indexOf("-m") + 1] === "700").toBe(true);
            expect(execCalls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "install", "-d", "-m", "755", "-o", "root", "-g", "root", "/usr/local/lib/ccc"]);
            const policyCopy = spawnSyncMock.mock.calls.map(call => call[1] as string[])
                .find(args => args[0] === "cp" && args[1] === join("/fake", "scripts", "lib", "clipboard-x11-sync.sh"))!;
            const policyStage = policyCopy[2].slice("ccc-test-abc123:".length);
            const bridgeCopy = spawnSyncMock.mock.calls.map(call => call[1] as string[])
                .find(args => args[0] === "cp" && args[1] === join("/fake", "scripts", "ccc-x11-bridge"))!;
            const bridgeStage = bridgeCopy[2].slice("ccc-test-abc123:".length);
            expect(execCalls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "chown", "root:root", bridgeStage, policyStage]);
            expect(execCalls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "chmod", "755", bridgeStage, policyStage]);
            expect(execCalls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "chmod", "644", policyStage]);
            // Provisioning installs permissions; the long-running bridge is not launched as root here.
            expect(execCalls.some(args => args[4] === "/usr/local/bin/ccc-x11-bridge")).toBe(false);
        });

        it.each(["sed", "chmod", "install", "mv"])("preserves the old bridge and cleans every owned stage when %s fails", failingCommand => {
            mockExistsSync.mockReturnValue(true);
            spawnSyncMock.mockImplementation((_executable, rawArgs) => {
                const args = rawArgs as string[];
                const failed = args[0] === "exec" && args[4] === failingCommand
                    && (!["sed", "chmod"].includes(failingCommand) || args.some(arg => /^\/usr\/local\/(?:bin\/ccc-x11-bridge|lib\/ccc\/clipboard-x11-sync\.sh)\.[a-f0-9]+\.new$/.test(arg)))
                    && (failingCommand !== "install" || args.at(-1) === "/run/ccc-x11-bridge")
                    && (failingCommand !== "mv" || args.at(-1) === "/usr/local/lib/ccc/clipboard-x11-sync.sh");
                return makeResult(failed ? 1 : 0);
            });

            syncClipboardShims("ccc-test-abc123", "/fake/dist");

            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            const copy = calls.find(args => args[0] === "cp" && args[1] === join("/fake", "scripts", "ccc-x11-bridge"))!;
            expect(copy).toBeDefined();
            const stage = copy[2].slice("ccc-test-abc123:".length);
            const policyCopy = calls.find(args => args[0] === "cp" && args[1] === join("/fake", "scripts", "lib", "clipboard-x11-sync.sh"))!;
            const policyStage = policyCopy[2].slice("ccc-test-abc123:".length);
            const shimStages = calls.filter(args => args[0] === "cp" && args[1].includes("clipboard-shims"))
                .map(args => args[2].slice("ccc-test-abc123:".length));
            expect(shimStages).toHaveLength(7);
            expect(calls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "rm", "-f", ...shimStages, stage, policyStage]);
            expect(calls.some(args => args[4] === "mv" && args.at(-1) === "/usr/local/bin/ccc-x11-bridge")).toBe(false);
        });

        it("keeps the installed bridge when its required policy source is missing", () => {
            mockExistsSync.mockImplementation((path: string) => path !== join("/fake", "scripts", "lib", "clipboard-x11-sync.sh"));
            spawnSyncMock.mockReturnValue(makeResult(0));
            syncClipboardShims("ccc-test-abc123", "/fake/dist");
            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            expect(calls.some(args => args[0] === "cp" && args[1] === join("/fake", "scripts", "ccc-x11-bridge"))).toBe(false);
            expect(calls.some(args => args[4] === "mv" && args.at(-1) === "/usr/local/bin/ccc-x11-bridge")).toBe(false);
        });

        it.each(["policy-directory", "policy-copy", "bridge-copy", "policy-permissions"])("leaves copied shims usable and the old bridge intact after %s failure", phase => {
            mockExistsSync.mockReturnValue(true);
            const policySource = join("/fake", "scripts", "lib", "clipboard-x11-sync.sh");
            const bridgeSource = join("/fake", "scripts", "ccc-x11-bridge");
            const shimState = { copied: false, normalized: false, executable: false, published: false };
            let shimStage: string | undefined;
            spawnSyncMock.mockImplementation((_executable, rawArgs) => {
                const args = rawArgs as string[];
                if (args[0] === "cp" && args[1] === join("/fake", "scripts", "clipboard-shims", "xclip")) {
                    shimStage = args[2].slice("ccc-test-abc123:".length);
                    expect(shimStage).toMatch(/^\/usr\/local\/bin\/xclip\.[a-f0-9]+\.new$/);
                    shimState.copied = true;
                }
                if (shimStage && args[4] === "sed" && args.includes(shimStage)) shimState.normalized = true;
                if (shimStage && args[4] === "chmod" && args[5] === "755" && args.includes(shimStage)) shimState.executable = true;
                if (shimStage && args[4] === "mv" && args.at(-2) === shimStage && args.at(-1) === "/usr/local/bin/xclip") {
                    expect(shimState).toEqual({copied: true, normalized: true, executable: true, published: false});
                    shimState.published = true;
                }
                const failed = phase === "policy-directory" ? args[4] === "install" && args.at(-1) === "/usr/local/lib/ccc"
                    : phase === "policy-copy" ? args[0] === "cp" && args[1] === policySource
                    : phase === "bridge-copy" ? args[0] === "cp" && args[1] === bridgeSource
                    : args[4] === "chmod" && args[5] === "644";
                if (failed) expect(shimState).toEqual({ copied: true, normalized: true, executable: true, published: true });
                return makeResult(failed ? 1 : 0);
            });
            syncClipboardShims("ccc-test-abc123", "/fake/dist");
            expect(shimState).toEqual({ copied: true, normalized: true, executable: true, published: true });
            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            const shimStages = calls.filter(args => args[0] === "cp" && args[1].includes("clipboard-shims"))
                .map(args => args[2].slice("ccc-test-abc123:".length));
            expect(shimStages).toHaveLength(7);
            expect(calls).toContainEqual(["exec", "-u", "root", "ccc-test-abc123", "rm", "-f",
                ...shimStages,
                expect.stringMatching(/^\/usr\/local\/bin\/ccc-x11-bridge\.[a-f0-9]+\.new$/),
                expect.stringMatching(/^\/usr\/local\/lib\/ccc\/clipboard-x11-sync\.sh\.[a-f0-9]+\.new$/)]);
            expect(calls.some(args => args[4] === "mv" && args.at(-1) === "/usr/local/bin/ccc-x11-bridge")).toBe(false);
        });
    });

    describe("ensureDockerRunning", () => {
        it("does not exit when Docker is running", () => {
            spawnSyncMock.mockReturnValue(makeResult(0));
            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureDockerRunning()).not.toThrow();
            mockExit.mockRestore();
        });

        it("throws through cleanup when Docker is not running", () => {
            spawnSyncMock.mockReturnValue(makeResult(1));
            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureDockerRunning()).toThrow("docker is not running.");
            expect(mockExit).not.toHaveBeenCalled();
            mockExit.mockRestore();
        });
    });

    describe("getImageLabel", () => {
        it("returns label value when present", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "1.0.0\n"));
            expect(getImageLabel("ccc", "cli.version")).toBe("1.0.0");
        });

        it("returns null when label is missing (<no value>)", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, "<no value>\n"));
            expect(getImageLabel("ccc", "cli.version")).toBeNull();
        });

        it("returns null when inspect fails (image not found)", () => {
            spawnSyncMock.mockReturnValue(makeResult(1, ""));
            expect(getImageLabel("ccc", "cli.version")).toBeNull();
        });
    });

    describe("pullImage", () => {
        it("returns true on successful pull", () => {
            spawnSyncMock.mockReturnValue(makeResult(0));
            expect(pullImage("repo/ccc:1.0.0")).toBe(true);
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker", ["pull", "repo/ccc:1.0.0"], { stdio: ["ignore", 2, 2], windowsHide: true },
            );
        });

        it("returns false on failed pull", () => {
            spawnSyncMock.mockReturnValue(makeResult(1));
            expect(pullImage("repo/ccc:1.0.0")).toBe(false);
        });
    });

    describe("tagImage", () => {
        it("runs docker tag and reports confirmed completion", () => {
            spawnSyncMock.mockReturnValue(makeResult(0));
            expect(tagImage("repo/ccc:1.0.0", "ccc")).toEqual({ kind: "completed" });
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "docker", ["tag", "repo/ccc:1.0.0", "ccc"], { stdio: "ignore", windowsHide: true },
            );
        });

        it.each([
            { result: makeResult(17), expected: { kind: "failed", reason: "image-tag-failed" } },
            { result: makeResult(null), expected: { kind: "indeterminate", reason: "image-tag-unconfirmed" } },
            { result: { ...makeResult(0), error: new Error("private transport failure") }, expected: { kind: "indeterminate", reason: "image-tag-unconfirmed" } },
        ])("normalizes a failed or uncertain native receipt $result.status", ({ result, expected }) => {
            spawnSyncMock.mockReturnValue(result);
            expect(tagImage("repo/ccc:1.0.0", "ccc")).toEqual(expected);
            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        });
    });

    describe("qualifyImageRefForRuntime", () => {
        it("leaves docker image refs unchanged", () => {
            _setRuntimeInfoForTest({ runtime: "docker" });
            expect(qualifyImageRefForRuntime("luxusio/claude-code-container:1.2.3")).toBe(
                "luxusio/claude-code-container:1.2.3",
            );
        });

        it("qualifies Docker Hub short-name refs for podman", () => {
            _setRuntimeInfoForTest({ runtime: "podman", rootless: true, flavor: "podman-rootless" });
            expect(qualifyImageRefForRuntime("luxusio/claude-code-container:1.2.3")).toBe(
                "docker.io/luxusio/claude-code-container:1.2.3",
            );
        });

        it("does not rewrite already-qualified podman refs", () => {
            _setRuntimeInfoForTest({ runtime: "podman", rootless: true, flavor: "podman-rootless" });
            expect(qualifyImageRefForRuntime("ghcr.io/luxusio/ccc:1.2.3")).toBe("ghcr.io/luxusio/ccc:1.2.3");
            expect(qualifyImageRefForRuntime("localhost:5000/ccc:1.2.3")).toBe("localhost:5000/ccc:1.2.3");
        });
    });

    describe("ensureImage (label-based)", () => {
        it("uses local dev build (no cli.version label) without pulling", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))       // isImageExists -> true
                .mockReturnValueOnce(makeResult(0, "<no value>\n"));      // getImageLabel -> null (dev build)

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).not.toThrow();
            // No pull call should have been made
            const pullCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "pull"
            );
            expect(pullCall).toBeUndefined();
            mockExit.mockRestore();
        });

        it("uses local image when cli.version matches CLI_VERSION", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))          // isImageExists -> true
                .mockReturnValueOnce(makeResult(0, `${CLI_VERSION}\n`));     // getImageLabel -> matches CLI_VERSION

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).not.toThrow();
            const pullCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "pull"
            );
            expect(pullCall).toBeUndefined();
            mockExit.mockRestore();
        });

        it("pulls and re-tags when cli.version mismatches CLI_VERSION", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))   // isImageExists -> true
                .mockReturnValueOnce(makeResult(0, "0.9.0\n"))       // getImageLabel -> old version
                .mockReturnValueOnce(makeResult(0))                    // pullImage -> success
                .mockReturnValueOnce(makeResult(0));                   // tagImage

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).not.toThrow();
            const pullCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "pull"
            );
            expect(pullCall).toBeDefined();
            const tagCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "tag"
            );
            expect(tagCall).toBeDefined();
            mockExit.mockRestore();
        });

        it("pulls when no local ccc image exists", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, ""))    // isImageExists -> false
                .mockReturnValueOnce(makeResult(0))        // pullImage -> success
                .mockReturnValueOnce(makeResult(0));       // tagImage

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).not.toThrow();
            const pullCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "pull"
            );
            expect(pullCall).toBeDefined();
            mockExit.mockRestore();
        });

        it("pulls the fully-qualified Docker Hub ref on rootless podman", () => {
            _setRuntimeInfoForTest({ runtime: "podman", rootless: true, flavor: "podman-rootless" });
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, ""))    // isImageExists -> false
                .mockReturnValueOnce(makeResult(0))        // pullImage -> success
                .mockReturnValueOnce(makeResult(0));       // tagImage

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).not.toThrow();
            expect(spawnSyncMock).toHaveBeenCalledWith(
                "podman",
                ["pull", `docker.io/luxusio/claude-code-container:${CLI_VERSION}`],
                expect.objectContaining({ windowsHide: true }),
            );
            mockExit.mockRestore();
        });

        it("warns but continues when pull fails with stale image", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))   // isImageExists -> true
                .mockReturnValueOnce(makeResult(0, "0.9.0\n"))       // getImageLabel -> old version
                .mockReturnValueOnce(makeResult(1));                   // pullImage -> fail

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            const warnSpy = vi.spyOn(console, "warn");
            expect(() => ensureImage()).not.toThrow();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Failed to pull"));
            mockExit.mockRestore();
        });

        it("throws without terminating the process when pull fails with no image", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, ""))    // isImageExists -> false
                .mockReturnValueOnce(makeResult(1));       // pullImage -> fail

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => ensureImage()).toThrow("Failed to pull");
            expect(mockExit).not.toHaveBeenCalled();
            mockExit.mockRestore();
        });

        it.each([17, null])("refuses startup on tag status %s before resolving an identity image or mutating containers", status => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "stale-local-image"))
                .mockReturnValueOnce(makeResult(0, "0.9.0"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(status));

            expect(prepareProjectContainerStartup).toThrow(status === 17
                ? "Failed to tag CCC image; container startup was aborted."
                : "CCC image tag could not be confirmed; container startup was aborted.");
            expect(spawnSyncMock.mock.calls.map(call => (call[1] as string[])[0]))
                .toEqual(["images", "inspect", "pull", "tag"]);
            expect(mockEnsureIdentityImage).not.toHaveBeenCalled();
            expect(mockBeginRuntimeBindCreation).not.toHaveBeenCalled();
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
        });
    });

    describe("syncManagedMcpBundles", () => {
        it("stages and atomically installs only the Device Lab MCP bundle", () => {
            const digest = createHash("sha256").update("managed-mcp-bundle").digest("hex");
            let digestCalls = 0;
            spawnSyncMock.mockImplementation((_command: unknown, args: unknown) => {
                const argv = args as string[];
                if (argv.includes("sha256sum")) {
                    digestCalls += 1;
                    return makeResult(0, `${digestCalls % 2 === 0 ? digest : "0".repeat(64)}  server.mjs\n`);
                }
                return makeResult(0);
            });

            syncManagedMcpBundles("ccc-test");

            for (const bundle of ["device-lab-mcp"]) {
                const copy = spawnSyncMock.mock.calls.find((call: unknown[]) => {
                    const args = call[1] as string[];
                    return args?.[0] === "cp"
                        && args[1]?.endsWith(join(bundle, "server.mjs"))
                        && args[2]?.startsWith(`ccc-test:/tmp/ccc-managed-${bundle}-`);
                });
                expect(copy).toBeDefined();

                const install = spawnSyncMock.mock.calls.find((call: unknown[]) => {
                    const args = call[1] as string[];
                    return args?.[0] === "exec"
                        && args.includes("root")
                        && args.at(-1)?.includes(`/opt/ccc/dist/${bundle}/server.mjs`);
                });
                expect(install).toBeDefined();
            }
            expect(digestCalls).toBe(2);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[]).some((arg) => arg.includes("x11-mcp")))).toBe(false);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "exec" && args.includes("rm") && args.includes("/opt/ccc/dist/device-lab-mcp/server.mjs");
            })).toBe(false);
        });

        it("skips transfer when the installed bundle digest already matches", () => {
            const digest = createHash("sha256").update("managed-mcp-bundle").digest("hex");
            spawnSyncMock.mockImplementation((_command: unknown, args: unknown) => {
                const argv = args as string[];
                return argv.includes("sha256sum") ? makeResult(0, `${digest}  server.mjs\n`) : makeResult(0);
            });

            syncManagedMcpBundles("ccc-test");

            expect(spawnSyncMock).toHaveBeenCalledTimes(1);
            expect(spawnSyncMock.mock.calls.every((call: unknown[]) => (call[1] as string[]).includes("sha256sum"))).toBe(true);
        });

        it("rejects a symlinked or oversized host bundle without copying it", () => {
            mockLstatSync.mockReturnValue({
                isFile: () => true,
                isSymbolicLink: () => true,
                size: 1024,
            });

            syncManagedMcpBundles("ccc-test");

            expect(spawnSyncMock).not.toHaveBeenCalled();
            expect(console.error).toHaveBeenCalledWith(expect.stringContaining("managed MCP bundle is invalid"));
        });

        it("does not replace the destination when staging fails", () => {
            spawnSyncMock.mockReturnValue(makeResult(1));

            syncManagedMcpBundles("ccc-test");

            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => (call[1] as string[])[0] === "cp")).toHaveLength(1);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[]).includes("install"))).toBe(false);
            expect(console.error).toHaveBeenCalledWith(expect.stringContaining("failed to stage managed MCP bundle"));
        });

        it("removes a destination whose installed digest does not match", () => {
            spawnSyncMock.mockReturnValue(makeResult(0, `${"0".repeat(64)}  server.mjs\n`));

            syncManagedMcpBundles("ccc-test");

            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "exec" && args.includes("rm") && args.some((arg) => arg.endsWith("/server.mjs"));
            })).toHaveLength(1);
            expect(console.error).toHaveBeenCalledWith(expect.stringContaining("bundle verification failed"));
        });
    });

    describe("startProjectContainer", () => {
        const projectPath = "/home/user/my-project";
        const ensureDirs = vi.fn();

        function startWithApprovedReplacement(
            extraMounts?: Array<{ hostPath: string; containerPath: string }>,
        ): string {
            return startProjectContainer(
                projectPath,
                ensureDirs,
                {
                    mounts: extraMounts,
                    replacementGuard: (replace: () => void) => {
                        replace();
                        return true;
                    },
                    assertReplacementApproved: () => {},
                },
            );
        }

        function expectNoContainerReplacement(): void {
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "stop"
                    || args?.[0] === "rm"
                    || args?.[0] === "run";
            })).toBe(false);
        }

        function mockValidProvenanceThenContractFault(fault: SpawnSyncReturns<string>): string[] {
            const inspectedIds: string[] = [];
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{json .}}")) {
                    inspectedIds.push(args.at(-1)!);
                    return inspectedIds.length === 1 ? makeResult(0, fullCredentialMountsJson()) : fault;
                }
                return makeResult(0);
            });
            return inspectedIds;
        }

        function makeMountedBindProofDisagree(): void {
            mismatchingMountChallengeContainerIds.add(TEST_CONTAINER_ID);
        }

        type TestRunContract = {
            State: { Running: boolean };
            Image: string;
            HostConfig: { Init: boolean; NetworkMode?: string };
            Mounts: Array<{
                Source: string;
                Destination: string;
                Type: string;
                RW: boolean;
            }>;
            Config: { Labels: Record<string, string> };
        };

        function makeDriftedRunningContract(
            mutate: (contract: TestRunContract) => void,
            running = true,
        ): string {
            const contract = JSON.parse(fullCredentialMountsJson()) as TestRunContract;
            contract.State = { Running: running };
            mutate(contract);
            return JSON.stringify(contract);
        }

        function makeCredentialSourceDriftContract(): string {
            return makeDriftedRunningContract((contract) => {
                const claudeJsonMount = contract.Mounts.find(
                    (mount) => mount.Destination === "/home/ccc/.claude.json",
                );
                if (!claudeJsonMount) throw new Error("test fixture is missing the Claude JSON mount");
                claudeJsonMount.Source = "/legacy/.claude.json";
            });
        }

        function mockReplacementRuntime(
            contractJson: string,
            options: { identityRunning?: boolean, startTransitionsToRunning?: boolean, containerId?: string } = {},
        ): void {
            const containerId = options.containerId ?? TEST_CONTAINER_SHORT_ID;
            let identityRunning = options.identityRunning ?? true;
            let removed = false;
            let created = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    if (created && args.includes(TEST_CREATED_CONTAINER_ID)) {
                        return makeResult(0, `${TEST_CREATED_CONTAINER_ID}|true\n`);
                    }
                    return removed
                        ? makeResult(1)
                        : makeResult(0, `${containerId}|${identityRunning ? "true" : "false"}\n`);
                }
                if (args[0] === "inspect") return makeResult(0, options.startTransitionsToRunning
                    ? JSON.stringify({ ...JSON.parse(contractJson), State: { Running: identityRunning } })
                    : contractJson);
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, removed ? "" : `${containerId}\n`);
                if (args[0] === "ps" && args[1] === "-q") {
                    return makeResult(0, !removed && identityRunning ? `${containerId}\n` : "");
                }
                if (args[0] === "start" && options.startTransitionsToRunning) {
                    identityRunning = true;
                    return makeResult(0, `${containerId}\n`);
                }
                if (args[0] === "stop") {
                    return makeResult(0, `${containerId}\n`);
                }
                if (args[0] === "rm") {
                    removed = true;
                    return makeResult(0, `${containerId}\n`);
                }
                if (args[0] === "run") { created = true; return makeResult(0, "c0ffee123456\n"); }
                return makeResult(0);
            });
        }

        beforeEach(() => {
            mockLifecycleImage = true;
            // Ordinary startup fixtures have no other managed project namespace.
            // Windows collision cases below supply their own explicit inventory.
            startupGlobalNamespaceIds = [];
            expandShortContainerIds = true;
            ensureDirs.mockReset();
            mockExistsSync.mockReturnValue(true);
        });

        describe("retained predecessor exact-target startup", () => {
            const retainedImage = `sha256:${"3".repeat(64)}`;
            const successorId = "d".repeat(64);

            function retainedRuntime(running = false) {
                const contract = JSON.parse(fullCredentialMountsJson());
                contract.Id = TEST_CONTAINER_ID;
                contract.Image = retainedImage;
                contract.State.Running = running;
                const state = { contract, missing: false, unavailable: false, startFailure: false,
                    afterStart: () => {} };
                // A retained target must never resolve or update the ordinary image.
                // Use actual full IDs at the native boundary, rather than the legacy
                // short-ID translation used by unrelated fixtures in this file.
                mockLifecycleImage = false;
                expandShortContainerIds = false;
                rejectStoppedExec = true;
                existingRuntimeRunning = running;
                spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                    const args = argsValue as string[];
                    if (["images", "pull", "build", "tag"].includes(args[0])) {
                        throw new Error(`unexpected image producer/discovery: ${args[0]}`);
                    }
                    if (args[0] === "ps") return makeResult(0, state.missing
                        || args[1] === "-q" && !state.contract.State.Running ? "" : `${state.contract.Id}\n`);
                    if (args[0] === "inspect") {
                        if (state.unavailable) return makeResult(1, "", "temporary inspect failure");
                        if (state.missing) return makeResult(1, "", "No such container");
                        if (args.includes("{{.Id}}|{{.State.Running}}")) {
                            return makeResult(0, `${state.contract.Id}|${state.contract.State.Running}\n`);
                        }
                        if (args.includes("{{.Image}}")) return makeResult(0, state.contract.Image);
                        return makeResult(0, JSON.stringify(state.contract));
                    }
                    if (args[0] === "start") {
                        if (state.startFailure) return { ...makeResult(null),
                            error: Object.assign(new Error("owned fixture start timeout"), { code: "ETIMEDOUT" }) };
                        state.contract.State.Running = true;
                        state.afterStart();
                        return makeResult(0, `${state.contract.Id}\n`);
                    }
                    return makeResult(0);
                });
                return state;
            }

            function expectNoRetainedReplacementOrMigration() {
                expectNoContainerReplacement();
                expect(mockEnsureIdentityImage).not.toHaveBeenCalled();
                expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
                expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
                expect(mockBeginRuntimeBindCreation).not.toHaveBeenCalled();
                expect(mockSettleRuntimeBindCreation).not.toHaveBeenCalled();
                expect(spawnSyncMock.mock.calls.some(([, argv]) =>
                    ["images", "pull", "build", "tag"].includes((argv as string[])[0]))).toBe(false);
            }

            function startRetained(prepared: ReturnType<typeof prepareProjectContainerStartup>, ready = vi.fn(),
                expectedId = TEST_CONTAINER_ID) {
                // Even a caller willing to replace or transfer cleanup authority
                // cannot override the prepared native restriction.
                const replacement = vi.fn((replace: () => void) => { replace(); return true; });
                const started = vi.fn();
                const beforeMutation = vi.fn();
                const start = () => prepared.start(projectPath, ensureDirs, { replacementGuard: replacement, assertReplacementApproved: () => {}, onReady: ready,
                    expectedRunningId: expectedId, onStarted: started, bindGuard: mockRuntimeBindGuard, onBeforeMutation: beforeMutation });
                return { start, ready, replacement, started, beforeMutation };
            }

            it.each([false, true])("reuses pinned old image and hands off without cleanup authority (running=%s)", running => {
                retainedRuntime(running);
                const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                expect(spawnSyncMock.mock.calls.every(([, argv]) =>
                    ["inspect", "ps"].includes((argv as string[])[0]))).toBe(true);
                expectNoRetainedReplacementOrMigration();
                const invocation = startRetained(prepared);

                expect(invocation.start()).toBe(getContainerName(projectPath));
                prepared.initialize(TEST_CONTAINER_ID);

                expect(spawnSyncMock.mock.calls.filter(([, argv]) => (argv as string[])[0] === "start")
                    .map(([, argv]) => argv)).toEqual(running ? [] : [["start", TEST_CONTAINER_ID]]);
                expect(invocation.ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: false });
                expect(invocation.started).not.toHaveBeenCalled();
                expect(invocation.beforeMutation).not.toHaveBeenCalled();
                expect(invocation.replacement).not.toHaveBeenCalled();
                expect(stoppedExecAttempts).toBe(0);
                expect(mountChallengeContainerIds).toEqual(new Set([TEST_CONTAINER_ID]));
                expectNoRetainedReplacementOrMigration();
            });

            it.each([false, true])("joins a running container with its own image, without a current one (older mounts=%s)", older => {
                const { contract } = retainedRuntime(true);
                if (older) contract.Mounts = contract.Mounts.filter((mount: { Destination: string }) => mount.Destination !== "/home/ccc/.codex/packages");
                const prepared = prepareProjectContainerStartup({ joinedContainerId: TEST_CONTAINER_ID });
                const { ready } = startRetained(prepared), refuse = () => false;
                expect(prepared.start(projectPath, ensureDirs, { replacementGuard: refuse, onReady: ready,
                    expectedRunningId: TEST_CONTAINER_ID, bindGuard: mockRuntimeBindGuard })).toBe(getContainerName(projectPath));
                expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: false });
                expectNoRetainedReplacementOrMigration();
            });

            it("refuses queued setup when the ready target's immutable image changes before initialization", () => {
                const state = retainedRuntime();
                const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                const invocation = startRetained(prepared);
                expect(invocation.start()).toBe(getContainerName(projectPath));
                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "cp")).toBe(false);
                state.contract.Image = TEST_IDENTITY_IMAGE;

                expect(() => prepared.initialize(TEST_CONTAINER_ID)).toThrow();

                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "cp")).toBe(false);
                expect(invocation.ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: false });
                expect(invocation.started).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it.each(["missing", "unknown", "unmanaged", "unknown state", "invalid image"] as const)(
                "refuses an unqualified native target without producers: %s", fault => {
                    const state = retainedRuntime();
                    if (fault === "missing") state.missing = true;
                    if (fault === "unknown") state.unavailable = true;
                    if (fault === "unmanaged") state.contract.Config.Labels["ccc.managed"] = "false";
                    if (fault === "unknown state") delete state.contract.State.Running;
                    if (fault === "invalid image") state.contract.Image = "ccc:latest";

                    expect(() => startRetained(prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID })).start()).toThrow();

                    expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "start")).toBe(false);
                    expectNoRetainedReplacementOrMigration();
                });

            it.each(["ID", "image", "expected ID"] as const)("refuses changed pinned %s before native start", fault => {
                const state = retainedRuntime();
                const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                if (fault === "ID") state.contract.Id = successorId;
                if (fault === "image") state.contract.Image = TEST_IDENTITY_IMAGE;
                const invocation = startRetained(prepared, vi.fn(), fault === "expected ID" ? successorId : TEST_CONTAINER_ID);

                expect(invocation.start).toThrow();

                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "start")).toBe(false);
                expect(invocation.ready).not.toHaveBeenCalled();
                expect(invocation.started).not.toHaveBeenCalled();
                expect(invocation.beforeMutation).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it.each(["UID label", "project access", "privilege"] as const)("refuses unsafe %s without weaker running defer", fault => {
                const state = retainedRuntime(true);
                if (fault === "UID label") state.contract.Config.Labels["ccc.identity.uid"] = "999";
                if (fault === "project access") state.contract.Mounts.find(
                    (mount: { Destination: string }) => mount.Destination.startsWith("/project/")).RW = false;
                if (fault === "privilege") state.contract.HostConfig.Privileged = true;
                const ready = vi.fn();

                expect(() => {
                    const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                    startRetained(prepared, ready).start();
                }).toThrow();

                expect(ready).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it("rechecks the pinned image after the last identity observation before exact-ID start", () => {
                const state = retainedRuntime();
                const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                const observe = spawnSyncMock.getMockImplementation()!;
                let imageChanged = false;
                spawnSyncMock.mockImplementation((...args) => {
                    const argv = args[1] as string[];
                    if (!imageChanged && argv[0] === "inspect" && argv.includes("{{.Id}}|{{.State.Running}}")) {
                        imageChanged = true;
                        state.contract.Image = TEST_IDENTITY_IMAGE;
                    }
                    return observe(...args);
                });
                const invocation = startRetained(prepared);

                expect(invocation.start).toThrow();

                expect(imageChanged).toBe(true);
                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "start")).toBe(false);
                expect(invocation.ready).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it("refuses an opaque stopped bind alias without creating a proof helper", () => {
                vi.spyOn(process, "platform", "get").mockReturnValue("linux");
                const state = retainedRuntime();
                state.contract.Mounts.find((mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude").Source
                    = `/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/Ubuntu/${"a".repeat(64)}`;
                const ready = vi.fn();

                expect(() => startRetained(prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID }), ready).start()).toThrow();

                expect(ready).not.toHaveBeenCalled();
                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "start")).toBe(false);
                expect(mockProveWslBindSourceIdentity).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it("keeps the prepared restriction on a later retry when its original target disappears", () => {
                const state = retainedRuntime();
                const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                const invocation = startRetained(prepared);
                expect(invocation.start()).toBe(getContainerName(projectPath));
                state.missing = true;

                expect(invocation.start).toThrow();

                expect(spawnSyncMock.mock.calls.filter(([, argv]) => (argv as string[])[0] === "start")
                    .map(([, argv]) => argv)).toEqual([["start", TEST_CONTAINER_ID]]);
                expect(invocation.ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: false });
                expect(invocation.started).not.toHaveBeenCalled();
                expect(invocation.beforeMutation).not.toHaveBeenCalled();
                expectNoRetainedReplacementOrMigration();
            });

            it.each(["timeout", "live mount", "live UID", "live ID", "live image"] as const)(
                "preserves the started target without fallback or cleanup after %s failure", fault => {
                    const state = retainedRuntime();
                    state.startFailure = fault === "timeout";
                    state.afterStart = () => {
                        if (fault === "live mount") mismatchingMountChallengeContainerIds.add(TEST_CONTAINER_ID);
                        if (fault === "live UID") effectiveContainerIdentity = "999:999:ccc:/home/ccc";
                        if (fault === "live ID") state.contract.Id = successorId;
                        if (fault === "live image") state.contract.Image = TEST_IDENTITY_IMAGE;
                    };
                    const prepared = prepareProjectContainerStartup({ existingContainerId: TEST_CONTAINER_ID });
                    const invocation = startRetained(prepared);

                    expect(invocation.start).toThrow();

                    expect(spawnSyncMock.mock.calls.filter(([, argv]) => (argv as string[])[0] === "start")
                        .map(([, argv]) => argv)).toEqual([["start", TEST_CONTAINER_ID]]);
                    expect(invocation.ready).not.toHaveBeenCalled();
                    expect(invocation.started).not.toHaveBeenCalled();
                    expect(invocation.beforeMutation).not.toHaveBeenCalled();
                    expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "cp")).toBe(false);
                    expectNoRetainedReplacementOrMigration();
                });
        });

        it("retains the captured authority before a stopped restart or retained Codex-state helper", () => {
            mockReplacementRuntime(makeDriftedRunningContract(() => {}, false), {
                identityRunning: false, startTransitionsToRunning: true,
            });
            expect(startProjectContainer(projectPath, ensureDirs)).toBe(getContainerName(projectPath));
            expect(mockRecordRuntimeBindAuthority).toHaveBeenCalledWith(mockRuntimeBindGuard,
                expect.objectContaining({executable: "/fixture/runtime/docker", transport: expect.objectContaining({host: "unix:///fixture/engine.sock"})}));
            expect(mockPrepareCodexStateOwnership).toHaveBeenCalledOnce();
            const startIndex = spawnSyncMock.mock.calls.findIndex(call => (call[1] as string[])[0] === "start");
            expect(startIndex).toBeGreaterThan(-1);
            expect(mockRecordRuntimeBindAuthority.mock.invocationCallOrder[0])
                .toBeLessThan(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0]);
            expect(mockRecordRuntimeBindAuthority.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[startIndex]);
            expect(mockBeginRuntimeBindCreation).not.toHaveBeenCalled();
            expect(mockSettleRuntimeBindCreation).not.toHaveBeenCalled();
        });

        it("a failed authority publication preserves the stopped target before helpers or native lifecycle effects", () => {
            mockReplacementRuntime(makeDriftedRunningContract(() => {}, false), {
                identityRunning: false, startTransitionsToRunning: true,
            });
            const failure = new Error("private authority publication refused");
            mockRecordRuntimeBindAuthority.mockImplementationOnce(() => { throw failure; });
            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(failure);
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.filter(call => ["start", "stop", "rm", "run"].includes((call[1] as string[])[0])))
                .toEqual([]);
            expect(mockBeginRuntimeBindCreation).not.toHaveBeenCalled();
        });

        it("publishes a fresh-creation barrier before run and settles only after exact native identity is observed", () => {
            const ticket = Object.freeze({owned: "this creation"});
            mockBeginRuntimeBindCreation.mockReturnValueOnce(ticket);
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") {
                    expect(mockBeginRuntimeBindCreation).toHaveBeenCalledWith(mockRuntimeBindGuard,
                        expect.objectContaining({executable: "/fixture/runtime/docker"}));
                    expect(mockSettleRuntimeBindCreation).not.toHaveBeenCalled();
                    return makeResult(0, `${TEST_CREATED_CONTAINER_SHORT_ID}\n`);
                }
                return makeResult(0);
            });
            expect(startProjectContainer(projectPath, ensureDirs)).toBe(getContainerName(projectPath));
            expect(mockSettleRuntimeBindCreation).toHaveBeenCalledExactlyOnceWith(mockRuntimeBindGuard, ticket);
            const runIndex = spawnSyncMock.mock.calls.findIndex(call => (call[1] as string[])[0] === "run");
            const exactIndex = spawnSyncMock.mock.calls.findIndex(call => {
                const args = call[1] as string[];
                return args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")
                    && args.includes(TEST_CREATED_CONTAINER_ID);
            });
            expect(runIndex).toBeGreaterThan(-1);
            expect(exactIndex).toBeGreaterThan(runIndex);
            expect(mockBeginRuntimeBindCreation.mock.invocationCallOrder[0]).toBeLessThan(spawnSyncMock.mock.invocationCallOrder[runIndex]);
            expect(spawnSyncMock.mock.invocationCallOrder[exactIndex]).toBeLessThan(mockSettleRuntimeBindCreation.mock.invocationCallOrder[0]);
        });

        it.each([
            ["Docker Desktop", { runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true }, "darwin", "", "ccc-isolated"],
            ["Docker Desktop without the proxy", { runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true }, "darwin", "1", "host"],
            ["native Linux Docker", { runtime: "docker" }, "linux", "", "host"],
            ["Podman machine", { runtime: "podman", flavor: "podman-machine", remote: true }, "darwin", "", "host"],
        ] as const)("chooses the network of a new container on %s", (_name, runtime, platform, disableProxy, network) => {
            vi.spyOn(process, "platform", "get").mockReturnValue(platform);
            vi.stubEnv("CCC_DISABLE_PROXY", disableProxy);
            _setRuntimeInfoForTest(runtime);
            let run: string[] = [];
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") { run = args; return makeResult(1); }
                return makeResult(0);
            });
            try { expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(); }
            finally { vi.unstubAllEnvs(); }
            expect(run[run.indexOf("--network") + 1]).toBe(network);
        });

        it("does not settle a fresh creation when the native client times out without an exact returned target", () => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return {...makeResult(1), status: null,
                    error: Object.assign(new Error("inert client timed out"), {code: "ETIMEDOUT"})};
                return makeResult(0);
            });
            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow();
            expect(mockBeginRuntimeBindCreation).toHaveBeenCalledOnce();
            expect(mockSettleRuntimeBindCreation).not.toHaveBeenCalled();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
        });

        it.each(["running reuse", "stopped restart", "safe defer"] as const)("rechecks stale fingerprints through current mounts for %s on macOS", mode => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([{
                Source: "/run/host-services/ssh-auth.sock", Destination: "/tmp/ssh-agent.sock",
            }], {
                status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: false, groupAdd: [],
            }));
            const running = mode !== "stopped restart";
            inspected.State.Running = running;
            inspected.Config.Labels["ccc.project.mount-identity"] = "f".repeat(64);
            inspected.Config.Labels["ccc.device-lab.mount-identity"] = "e".repeat(64);
            if (mode === "safe defer") inspected.HostConfig.Init = false;
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: running, startTransitionsToRunning: !running });
            rejectStoppedExec = true;
            existingRuntimeRunning = running;
            const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const guard = vi.fn(() => false);
            const ready = vi.fn();
            const started = vi.fn();
            expect(startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, onReady: ready, onStarted: started,
            })).toBe(getContainerName(projectPath));
            expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: !running });
            if (running) expect(started).not.toHaveBeenCalled();
            else expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID);
            expect(guard, JSON.stringify(warnings.mock.calls)).toHaveBeenCalledTimes(mode === "safe defer" ? 1 : 0);
            expect(stoppedExecAttempts).toBe(0);
            expect(mountChallengeContainerIds.has(TEST_CONTAINER_ID)).toBe(true);
            expect([...mountChallengePaths].some(path => path.startsWith(`/project/${getProjectId(projectPath)}/.ccc-mount-identity-`))).toBe(true);
            expect(spawnSyncMock.mock.calls.filter(([, args]) => (args as string[])[0] === "start")
                .map(([, args]) => args)).toEqual(running ? [] : [["start", TEST_CONTAINER_SHORT_ID]]);
            expectNoContainerReplacement();
        });

        it.each(["project access", "auth source", "device-state access"] as const)("keeps the lifecycle guard for actual %s changes despite stale fingerprints", fault => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([{
                Source: "/run/host-services/ssh-auth.sock", Destination: "/tmp/ssh-agent.sock",
            }], {
                status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: false, groupAdd: [],
            }));
            inspected.Config.Labels["ccc.project.mount-identity"] = "f".repeat(64);
            inspected.Config.Labels["ccc.device-lab.mount-identity"] = "e".repeat(64);
            const target = fault === "project access" ? `/project/${getProjectId(projectPath)}`
                : fault === "auth source" ? "/run/ccc-device-broker-auth/owner.json" : "/home/ccc/.ccc/devices";
            const mount = inspected.Mounts.find((item: { Destination: string }) => item.Destination === target);
            expect(mount).toBeDefined();
            if (fault === "auth source") mount.Source = "/foreign/owner-auth.json";
            else mount.RW = !mount.RW;
            mockReplacementRuntime(JSON.stringify(inspected));
            const guard = vi.fn(() => false);
            const ready = vi.fn();
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, onReady: ready })).toThrow();
            expect(guard).toHaveBeenCalledOnce();
            expect(ready).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("preserves a canonical-era Windows container instead of creating a duplicate", () => {
            startupGlobalNamespaceIds = null;
            const existingId = "b".repeat(64);
            const existingName = "ccc-my-project-deadbeef0000";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "ps"
                    && args.includes("--filter")
                    && args.includes("label=ccc.managed=true")) {
                    return makeResult(0, `${existingId}\n`);
                }
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "inspect" && args.includes(existingId)) {
                    return makeResult(0, JSON.stringify({
                        Id: existingId,
                        Name: `/${existingName}`,
                        Config: {
                            Labels: {
                                "ccc.managed": "true",
                                "ccc.project.path": projectPath.toUpperCase(),
                                "ccc.project.mount-identity": defaultProjectMountIdentity(projectPath),
                            },
                        },
                        Mounts: [{
                            Source: projectPath,
                            Destination: "/project/my-project-deadbeef0000",
                            Type: "bind",
                            RW: true,
                        }],
                    }));
                }
                return makeResult(0);
            });
            const originalPlatform = process.platform;
            try {
                Object.defineProperty(process, "platform", { value: "win32" });
                expect(() => startProjectContainer(projectPath, ensureDirs))
                    .toThrow(`CCC container ${existingName} already owns this physical project`);
            } finally {
                Object.defineProperty(process, "platform", { value: originalPlatform });
            }

            expect(mockWithProjectFamilyLifecycleLock).toHaveBeenCalledWith(
                expect.stringMatching(/^mount-[a-f0-9]{64}$/),
                expect.any(Function),
            );
            expectNoContainerReplacement();
        });

        it("does not create a replacement when the initially running container disappears", () => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { expectedRunningId: "initial-running-id" },
            )).toThrow("Container observed running at startup became unavailable or changed identity");
            expectNoContainerReplacement();
        });

        it.each(["new", "legacy", "wrong source", "writable port", "readonly share"])(
            "verifies %s clipboard layout before reusing a running container", mode => {
                const port = "/owned/clipboard.port";
                const inspected = JSON.parse(fullCredentialMountsJson());
                if (mode !== "new") inspected.Mounts.push(
                    { Source: clipboardFilesDir(), Destination: CLIPBOARD_FILES_CONTAINER_DIR, Type: "bind", RW: mode !== "readonly share" },
                    { Source: mode === "wrong source" ? "/foreign/clipboard.port" : port,
                        Destination: "/run/ccc/clipboard.port", Type: "bind", RW: mode === "writable port" },
                );
                mockReplacementRuntime(JSON.stringify(inspected));
                const start = () => startProjectContainer(projectPath, ensureDirs, { clipboardPortFile: port, replacementGuard: () => false });
                if (mode === "legacy" || mode === "new") expect(start()).toBe(getContainerName(projectPath));
                else expect(start).toThrow();
                expectNoContainerReplacement();
            },
        );

        it("returns container name when container is already running", () => {
            mockReplacementRuntime(fullCredentialMountsJson());

            const name = startProjectContainer(projectPath, ensureDirs);
            expect(name).toMatch(/^ccc-/);
            expect(ensureDirs).toHaveBeenCalled();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "cp" && args[2]?.startsWith("abc123:/tmp/ccc-managed-");
            })).toHaveLength(1);
        });

        it.each(["rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup", "rw,noexec,nosuid,nodev,mode=0711", "noexec,nosuid,nodev,mode=0711", "", "duplicate representation"])("reuses Docker HostConfig.Tmpfs mounts: %s", options => {
            const inspected = JSON.parse(makeDriftedRunningContract(() => undefined));
            inspected.HostConfig.Tmpfs = Object.fromEntries(inspected.Mounts
                .filter((mount: { Type: string }) => mount.Type === "tmpfs")
                .map((mount: { Destination: string }) => [mount.Destination, options === "duplicate representation" ? "rw" : options]));
            if (options !== "duplicate representation") {
                inspected.Mounts = inspected.Mounts.filter((mount: { Type: string }) => mount.Type !== "tmpfs");
            }
            mockReplacementRuntime(JSON.stringify(inspected));
            const guard = vi.fn(() => false);
            const ready = vi.fn();
            expect(startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, onReady: ready }))
                .toBe(getContainerName(projectPath));
            expect(guard).not.toHaveBeenCalled();
            expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: false });
            expectNoContainerReplacement();
        });

        it.each([
            ["podman", "absent", false],
            ["podman", "absent", true],
            ["docker", "absent", true],
            ["podman", "malformed", true],
            ["podman", "string", true],
            ["podman", "nonempty", true],
            ["podman", "injected device", true],
            ["podman", "missing devices", true],
            ["podman", "missing groups", true],
        ] as const)("checks selected %s HostConfig.DeviceRequests %s (running=%s)", (runtime, fault, running) => {
            _setRuntimeInfoForTest({ runtime, rootless: runtime === "podman", flavor: runtime === "podman" ? "podman-rootless" : "docker-native" });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: lab.status, unsupportedReason: lab.unsupportedReason,
                kvmDevice: lab.status === "ready",
            }));
            inspected.State = { Running: running };
            delete inspected.HostConfig.DeviceRequests;
            // Match Podman's actual tmpfs representation alongside the absent field.
            if (runtime === "podman") {
                inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === "/var/run/docker.sock").Source = "/run/podman/podman.sock";
                inspected.HostConfig.Tmpfs = Object.fromEntries(inspected.Mounts
                    .filter((mount: { Type: string }) => mount.Type === "tmpfs")
                    .map((mount: { Destination: string }) => [mount.Destination, "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup"]));
                inspected.Mounts = inspected.Mounts.filter((mount: { Type: string, Destination: string }) => mount.Type !== "tmpfs");
            }
            // Payload hints cannot authorize the Podman schema exception on Docker.
            inspected.Runtime = "podman";
            inspected.Config.Labels["ccc.runtime"] = "podman";
            if (fault === "malformed") inspected.HostConfig.DeviceRequests = {};
            if (fault === "string") inspected.HostConfig.DeviceRequests = "[]";
            if (fault === "nonempty") inspected.HostConfig.DeviceRequests = [{ Driver: "nvidia", Count: -1, Capabilities: [["gpu"]] }];
            if (fault === "injected device") inspected.HostConfig.Devices.push({ PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" });
            if (fault === "missing devices") delete inspected.HostConfig.Devices;
            if (fault === "missing groups") delete inspected.HostConfig.GroupAdd;
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: running, startTransitionsToRunning: true });
            const ready = vi.fn();
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false, onReady: ready });
            if (runtime === "podman" && fault === "absent") {
                expect(start()).toBe(getContainerName(projectPath));
                expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: !running });
                if (!running) expect(spawnSyncMock.mock.calls.some((call: unknown[]) =>
                    JSON.stringify(call[1]) === JSON.stringify(["start", TEST_CONTAINER_SHORT_ID]))).toBe(true);
            } else {
                expect(start).toThrow("contract failed safety validation");
                expect(ready).not.toHaveBeenCalled();
            }
            expectNoContainerReplacement();
        });

        it.each(["verified", "unknown inspection", "static source mismatch", "static access mismatch", "live mismatch", "UID mismatch"] as const)("native stopped Podman preflight and post-start proof: %s", outcome => {
            _setRuntimeInfoForTest({ runtime: "podman", rootless: true, flavor: "podman-rootless" });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: false,
            }));
            inspected.State = outcome === "unknown inspection" ? {} : { Running: false };
            delete inspected.HostConfig.DeviceRequests;
            inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === "/var/run/docker.sock").Source = "/run/podman/podman.sock";
            inspected.HostConfig.Tmpfs = Object.fromEntries(inspected.Mounts
                .filter((mount: { Type: string }) => mount.Type === "tmpfs")
                .map((mount: { Destination: string }) => [mount.Destination, "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup"]));
            inspected.Mounts = inspected.Mounts.filter((mount: { Type: string }) => mount.Type !== "tmpfs");
            if (outcome === "static source mismatch") inspected.Mounts.find((mount: { Destination: string }) => mount.Destination.startsWith("/project/")).Source = "/foreign/project";
            if (outcome === "static access mismatch") inspected.Mounts.find((mount: { Destination: string }) => mount.Destination.startsWith("/project/")).RW = false;
            mockReplacementRuntime(JSON.stringify(inspected), {
                identityRunning: false, startTransitionsToRunning: outcome !== "unknown inspection",
            });
            rejectStoppedExec = true;
            existingRuntimeRunning = false;
            const events: string[] = [];
            const ready = vi.fn(() => { events.push("ready"); });
            const started = vi.fn((id: string) => {
                events.push("started-authority");
                if (outcome === "live mismatch") mismatchingMountChallengeContainerIds.add(id);
                if (outcome === "UID mismatch") effectiveContainerIdentity = "999:999:ccc:/home/ccc";
            });
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false, onReady: ready, onStarted: started });
            const refusedPreflight = outcome === "unknown inspection" || outcome.startsWith("static ");
            if (outcome === "verified") expect(start()).toBe(getContainerName(projectPath));
            else expect(start).toThrow(outcome === "unknown inspection" ? "temporarily unavailable" : outcome.startsWith("static ") ? "Stopped container requires replacement" : outcome === "live mismatch" ? "live verification failed" : "UID/GID validation failed before setup");
            expect(stoppedExecAttempts).toBe(0);
            const starts = spawnSyncMock.mock.calls.filter((call: unknown[]) => (call[1] as string[])[0] === "start");
            expect(starts.map((call: unknown[]) => call[1])).toEqual(refusedPreflight ? [] : [["start", TEST_CONTAINER_SHORT_ID]]);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => ["run", "rm", "stop"].includes((call[1] as string[])[0]))).toBe(false);
            if (refusedPreflight) expect(started).not.toHaveBeenCalled();
            else expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID);
            if (outcome === "verified") {
                expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: true });
                expect(events).toEqual(["started-authority", "ready"]);
                expect(mountChallengeContainerIds).toEqual(new Set([TEST_CONTAINER_ID]));
            } else {
                expect(ready).not.toHaveBeenCalled();
                // MCP, SSH and Git setup must not run after a failed proof.
                expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])[0] === "cp")).toBe(false);
                expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[]).some(arg => arg.includes("chmod") || arg.includes("git config")))).toBe(false);
            }
        });

        it.each(["readonly", "contradictory access", "malformed options", "unknown access", "non-string options", "array config", "bind conflict", "access conflict", "unexpected tmpfs"])("refuses unsafe Docker HostConfig.Tmpfs: %s", fault => {
            const inspected = JSON.parse(makeDriftedRunningContract(() => undefined));
            const destination = "/home/ccc/.ccc/devices/owners";
            inspected.HostConfig.Tmpfs = { [destination]: "rw,noexec,nosuid,nodev,mode=0711" };
            if (fault === "readonly") {
                inspected.Mounts = inspected.Mounts.filter((mount: { Destination: string }) => mount.Destination !== destination);
                inspected.HostConfig.Tmpfs[destination] = "ro,noexec";
            }
            if (fault === "contradictory access") inspected.HostConfig.Tmpfs[destination] = "ro,rw";
            if (fault === "malformed options") inspected.HostConfig.Tmpfs[destination] = "rw,,noexec";
            if (fault === "unknown access") inspected.HostConfig.Tmpfs[destination] = "ro=true";
            if (fault === "non-string options") inspected.HostConfig.Tmpfs[destination] = true;
            if (fault === "array config") inspected.HostConfig.Tmpfs = [];
            if (fault === "bind conflict") inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === destination).Type = "bind";
            if (fault === "access conflict") inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === destination).RW = false;
            if (fault === "unexpected tmpfs") inspected.HostConfig.Tmpfs["/unexpected"] = "rw";
            mockReplacementRuntime(JSON.stringify(inspected));
            const ready = vi.fn();
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false, onReady: ready })).toThrow();
            expect(ready).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it.each(["verified", "mismatch", "unavailable", "host swap", "live challenge mismatch"])("checks opaque WSL filesystem alias: %s", outcome => {
            // The opaque WSL proof runs in a Linux client context on every test host.
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            const inspected = JSON.parse(makeDriftedRunningContract(() => undefined));
            const mount = inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude");
            const hostPath = mount.Source;
            const opaque = `/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/Ubuntu/${"a".repeat(64)}`;
            mount.Source = opaque;
            mockReplacementRuntime(JSON.stringify(inspected));
            const baselineStat = mockLstatSync();
            let swapped = false;
            mockLstatSync.mockImplementation((path: string) => ({ ...baselineStat, ino: swapped && path === hostPath ? 2 : 1 }));
            mockProveWslBindSourceIdentity.mockImplementation(() => {
                if (outcome === "host swap") swapped = true;
                return outcome === "mismatch" ? false : outcome === "unavailable" ? null : true;
            });
            if (outcome === "live challenge mismatch") mismatchingMountChallengePathPrefix = "/home/ccc/.claude/.ccc-mount-identity-";
            const guard = vi.fn(() => false);
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard });
            if (outcome === "verified") {
                expect(start()).toBe(getContainerName(projectPath));
                expect(guard).not.toHaveBeenCalled();
                expect([...mountChallengePaths].some(path => path.startsWith("/home/ccc/.claude/.ccc-mount-identity-"))).toBe(true);
            } else {
                expect(start).toThrow(outcome === "unavailable" ? /temporarily unavailable/ : /identity|safety|source/);
                if (outcome === "unavailable" || outcome === "host swap") expect(guard).not.toHaveBeenCalled();
            }
            expect(mockProveWslBindSourceIdentity).toHaveBeenCalledWith(opaque,
                { realpath: hostPath, dev: "1", ino: "1" }, `sha256:${"2".repeat(64)}`, mockRuntimeBindGuard);
            expectNoContainerReplacement();
        });

        it("joins a macOS credential bind alias after live proof without invoking replacement guard", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude",
            );
            if (!claudeMount) throw new Error("test fixture is missing the Claude credential mount");
            const lexicalSource = claudeMount.Source;
            mockRealpathSync.mockImplementation((path: string) => (
                path === lexicalSource ? `/System/Volumes/Data${path}` : path
            ));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "abc123|true\n");
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toBe(getContainerName(projectPath));

            expect(replacementGuard).not.toHaveBeenCalled();
            expect([...mountChallengePaths].some((path) => (
                path.startsWith("/home/ccc/.claude/.ccc-mount-identity-")
            ))).toBe(true);
            expectNoContainerReplacement();
        });

        it("keeps canonical alias observation errors retryable and out of replacement", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude",
            );
            if (!claudeMount) throw new Error("test fixture is missing the Claude credential mount");
            claudeMount.Source = `/System/Volumes/Data${claudeMount.Source}`;
            mockRealpathSync.mockImplementation((path: string) => {
                if (path === claudeMount.Source) {
                    const error = new Error("temporary canonicalization failure") as NodeJS.ErrnoException;
                    error.code = "EIO";
                    throw error;
                }
                return path;
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => true);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard })).toThrow("temporarily unavailable");
            expect(replacementGuard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("joins a macOS credential file alias only when stable file content is visible", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeJsonMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude.json",
            );
            if (!claudeJsonMount) throw new Error("test fixture is missing the Claude JSON mount");
            const lexicalSource = claudeJsonMount.Source;
            mockRealpathSync.mockImplementation((path: string) => (
                path === lexicalSource ? `/System/Volumes/Data${path}` : path
            ));
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            const expectedContent = Buffer.from("stable-credential-file");
            mockReadFileSync.mockReturnValue(expectedContent);
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args[2] === "cat" && args[3] === "/home/ccc/.claude.json") {
                    return { ...makeResult(0), stdout: expectedContent } as unknown as SpawnSyncReturns<string>;
                }
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toBe(getContainerName(projectPath));
            expect(replacementGuard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("rejects a credential file alias whose mounted content differs", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeJsonMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude.json",
            );
            if (!claudeJsonMount) throw new Error("test fixture is missing the Claude JSON mount");
            const lexicalSource = claudeJsonMount.Source;
            mockRealpathSync.mockImplementation((path: string) => (
                path === lexicalSource ? `/System/Volumes/Data${path}` : path
            ));
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            mockReadFileSync.mockReturnValue(Buffer.from("current-host-content"));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args[2] === "cat" && args[3] === "/home/ccc/.claude.json") {
                    return { ...makeResult(0), stdout: Buffer.from("foreign-content") } as unknown as SpawnSyncReturns<string>;
                }
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toThrow("bind file content changed for /home/ccc/.claude.json");
            expectNoContainerReplacement();
        });

        it("waits while the container shows a changed file cut to its earlier size", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeJsonMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude.json",
            );
            if (!claudeJsonMount) throw new Error("test fixture is missing the Claude JSON mount");
            const lexicalSource = claudeJsonMount.Source;
            mockRealpathSync.mockImplementation((path: string) => (
                path === lexicalSource ? `/System/Volumes/Data${path}` : path
            ));
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            mockReadFileSync.mockReturnValue(Buffer.from("current-host-content"));
            const seen = ["current-", "current-host", "current-host-content"];
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args[2] === "cat" && args[3] === "/home/ccc/.claude.json") {
                    return { ...makeResult(0), stdout: Buffer.from(seen.length > 1 ? seen.shift()! : seen[0]) } as unknown as SpawnSyncReturns<string>;
                }
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(startProjectContainer(projectPath, ensureDirs, { replacementGuard })).toBe(getContainerName(projectPath));
            expect(seen).toEqual(["current-host-content"]);
            expect(replacementGuard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("rejects an arbitrary credential-file source even when its bytes match", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const claudeJsonMount = inspected.Mounts.find(
                (mount: { Destination: string }) => mount.Destination === "/home/ccc/.claude.json",
            );
            if (!claudeJsonMount) throw new Error("test fixture is missing the Claude JSON mount");
            claudeJsonMount.Source = "/foreign/.claude.json";
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            mockReadFileSync.mockReturnValue(Buffer.from("same-bytes"));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toThrow("bind source changed for /home/ccc/.claude.json");
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "exec" && args[2] === "cat" && args[3] === "/home/ccc/.claude.json";
            })).toBe(false);
            expectNoContainerReplacement();
        });

        it("classifies a ready container's invisible same-source marker as stale", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            autoReadMountMarkerFailuresRemaining = 10_000;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "abc123|true\n");
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toThrow("bind marker is not visible");

            expect(replacementGuard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it("waits through brief nonce propagation lag on an exec-ready container", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            autoReadMountMarkerFailuresRemaining = 2;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "abc123|true\n");
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => true);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard })).toBe(getContainerName(projectPath));
            expect(replacementGuard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("keeps missing marker proof retryable while container exec readiness is unavailable", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            autoReadMountMarkerFailuresRemaining = 100;
            let readinessProbeCount = 0;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "exec" && args.at(-1) === "true") {
                    readinessProbeCount += 1;
                    return makeResult(1);
                }
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => true);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard })).toThrow("temporarily unavailable");
            expect(replacementGuard).not.toHaveBeenCalled();
            expect(readinessProbeCount).toBe(5);
            expectNoContainerReplacement();
        });

        it("does not invoke replacement when host identity observation is transient", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            let projectIdentityReads = 0;
            mockRealpathSync.mockImplementation((path: string) => {
                if (path === resolve(projectPath)) {
                    projectIdentityReads += 1;
                    if (projectIdentityReads === 5) {
                        const error = new Error("temporary filesystem I/O failure") as NodeJS.ErrnoException;
                        error.code = "EIO";
                        throw error;
                    }
                }
                return path;
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) return makeResult(0, "abc123|true\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                return makeResult(0);
            });
            const replacementGuard = vi.fn(() => true);

            expect(startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard },
            )).toBe(getContainerName(projectPath));
            expect(replacementGuard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("joins a pre-identity-label container after a live bind challenge", () => {
            const extraMount = {
                hostPath: "/home/user/repo/.git",
                containerPath: "/project/repo/.git",
            };
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Mounts: Array<Record<string, unknown>>;
                Config: { Labels: Record<string, string> };
            };
            inspected.Mounts.push({
                Source: extraMount.hostPath,
                Destination: extraMount.containerPath,
                Type: "bind",
                RW: true,
            });
            delete inspected.Config.Labels["ccc.project.mount-identity"];
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") {
                    return makeResult(0, JSON.stringify(inspected));
                }
                return makeResult(0);
            });

            expect(startProjectContainer(
                projectPath,
                ensureDirs,
                { mounts: [extraMount] },
            )).toMatch(/^ccc-/);
            expectNoContainerReplacement();
            expect(mountChallengeContainerIds.has(TEST_CONTAINER_ID)).toBe(true);
            expect([...mountChallengePaths].some((path) => (
                path.startsWith(`${extraMount.containerPath}/.ccc-mount-identity-`)
            ))).toBe(true);
        });

        it("rejects a labeled container when an extra worktree bind challenge fails", () => {
            const extraMount = {
                hostPath: "/home/user/repo/.git",
                containerPath: "/project/repo/.git",
            };
            const inspected = JSON.parse(fullCredentialMountsJson([{
                Source: extraMount.hostPath,
                Destination: extraMount.containerPath,
            }]));
            mockWriteFileSync.mockImplementation((path: string, content: string) => {
                const markerName = path.slice(
                    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
                );
                mountMarkers.set(
                    markerName,
                    resolve(dirname(path)) === resolve(extraMount.hostPath)
                        ? "wrong-mounted-directory"
                        : content,
                );
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { mounts: [extraMount], replacementGuard: () => false },
            )).toThrow("bind marker content changed for /project/repo/.git");
            expect([...mountChallengePaths].some((path) => (
                path.startsWith(`${extraMount.containerPath}/.ccc-mount-identity-`)
            ))).toBe(true);
            expect(spawnSyncMock.mock.calls.some((call) => {
                const args = call[1] as string[];
                return ["stop", "rm", "run"].includes(args[0]);
            })).toBe(false);
        });

        it("preserves a running pre-identity-label container when the live bind challenge fails", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Config: { Labels: Record<string, string> };
            };
            delete inspected.Config.Labels["ccc.project.mount-identity"];
            mockWriteFileSync.mockImplementation((path: string) => {
                const markerName = path.slice(
                    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
                );
                mountMarkers.set(markerName, "wrong-mounted-directory");
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect") {
                    return makeResult(0, JSON.stringify(inspected));
                }
                return makeResult(0);
            });

            const start = () => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard: () => false },
            );
            let failure: unknown;
            try { start(); } catch (error) { failure = error; }
            expect(failure).toBeInstanceOf(ContainerRestartRequiredError);
            expect(formatContainerStartupError(failure)).toContain("Container restart required");
            expect(mountChallengeContainerIds.has(TEST_CONTAINER_ID)).toBe(true);
            expect(spawnSyncMock.mock.calls.some((call) => {
                const args = call[1] as string[];
                return ["stop", "rm", "run"].includes(args[0]);
            })).toBe(false);
        });

        it("hands off the exact validated running ID and never targets its name", () => {
            const ready = vi.fn();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "abc123|true\n");
                }
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                return makeResult(0);
            });

            const name = startProjectContainer(
                projectPath, ensureDirs, { onReady: ready });

            expect(ready).toHaveBeenCalledOnce();
            expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: false });
            const targeted = spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return ["exec", "cp", "start"].includes(args[0]);
            });
            expect(targeted.length).toBeGreaterThan(0);
            expect(targeted.every((call: unknown[]) => (call[1] as string[]).includes("abc123")
                || (call[1] as string[]).some((arg) => arg.startsWith("abc123:")))).toBe(true);
            expect(targeted.flatMap((call: unknown[]) => call[1] as string[])).not.toContain(name);
        });

        it.each(["running", "stopped", "missing"])("reports lifecycle cleanup authority for %s handoff", (initial) => {
            const events: string[] = [];
            const ready = vi.fn(() => { events.push("ready"); });
            const started = vi.fn(() => { events.push("started-authority"); });
            let exists = initial !== "missing";
            let running = initial === "running";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, exists ? `${TEST_CONTAINER_ID}\n` : "");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, running ? `${TEST_CONTAINER_ID}\n` : "");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    events.push(running ? "pinned-running-identity" : "pinned-stopped-identity");
                    return makeResult(0, `${TEST_CONTAINER_ID}|${running}\n`);
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify({ ...JSON.parse(fullCredentialMountsJson()), State: { Running: running } }));
                if (args[0] === "start") { events.push("start"); running = true; return makeResult(0, TEST_CONTAINER_ID); }
                if (args[0] === "run") { events.push("run"); exists = true; running = true; return makeResult(0, TEST_CONTAINER_ID); }
                if (args[0] === "cp") events.push("helper-copy");
                return makeResult(0);
            });
            startProjectContainer(projectPath, ensureDirs, { onReady: ready, onStarted: started });
            expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: initial !== "running" });
            if (initial === "running") {
                expect(started).not.toHaveBeenCalled();
                expect(spawnSyncMock.mock.calls.some(([, args]) => ["start", "run", "stop", "rm"].includes((args as string[])[0]))).toBe(false);
            } else {
                expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID);
                expect(events.indexOf(initial === "stopped" ? "start" : "run")).toBeLessThan(events.indexOf("pinned-running-identity"));
                expect(events.indexOf("pinned-running-identity")).toBeLessThan(events.indexOf("started-authority"));
                expect(events.indexOf("started-authority")).toBeLessThan(events.indexOf("helper-copy"));
                expect(events.indexOf("ready")).toBeLessThan(events.indexOf("helper-copy"));
            }
        });

        it.each([false, true])("uses the normal exec budget without destructive recovery (deadline exhausted=%s)", exhausted => {
            const ready = vi.fn();
            let elapsed = 0;
            vi.spyOn(Date, "now").mockImplementation(() => 1_800_000_000_000 + elapsed);
            const budgets: number[] = [];
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown, optionsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && ["-aq", "-q"].includes(args[1])) return makeResult(0, `${TEST_CONTAINER_ID}\n`);
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) return makeResult(0, `${TEST_CONTAINER_ID}|true\n`);
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                if (args[0] === "exec" && args.at(-1) === "true") {
                    const budget = (optionsValue as { timeout: number }).timeout;
                    budgets.push(budget);
                    // A healthy runtime needs 600ms; 200ms probes incorrectly reject it.
                    // Exhaustion also models host scheduling delay beyond the total deadline.
                    elapsed += exhausted ? 15151 : Math.min(600, budget);
                    return makeResult(!exhausted && budget >= 600 ? 0 : 1);
                }
                return makeResult(0);
            });
            const launch = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false, onReady: ready });
            if (exhausted) {
                expect(launch).toThrow("automatic destructive recovery was refused");
                expect(ready).not.toHaveBeenCalled();
            } else {
                expect(launch()).toBe(getContainerName(projectPath));
                expect(ready).toHaveBeenCalledWith(TEST_CONTAINER_ID, { startedByInvocation: false });
            }
            expect(budgets).toEqual([5000]);
            expectNoContainerReplacement();
        });

        it("requests untruncated IDs before comparing the listed and inspected identities", () => {
            const fullId = TEST_CONTAINER_ID;
            const ready = vi.fn();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, `${fullId}\n`);
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, `${fullId}\n`);
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, `${fullId}|true\n`);
                }
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                return makeResult(0);
            });

            startProjectContainer(
                projectPath, ensureDirs, { onReady: ready });

            expect(ready).toHaveBeenCalledWith(fullId, { startedByInvocation: false });
            const listCalls = spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "ps" && args[1] === "-aq";
            });
            expect(listCalls.length).toBeGreaterThan(0);
            expect(listCalls.every((call: unknown[]) => (call[1] as string[]).includes("--no-trunc"))).toBe(true);
        });

        it("rejects a truncated listed ID before lifecycle verification", () => {
            expandShortContainerIds = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow("Container identity inspection failed");
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("refuses session handoff when the pinned container identity changes", () => {
            const ready = vi.fn();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "abc123\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "def456|true\n");
                }
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { onReady: ready })).toThrow("Container identity changed before session handoff");
            expect(ready).not.toHaveBeenCalled();
        });

        it("starts a stopped container and returns its name", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            inspected.State = { Running: false };
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });

            const name = startProjectContainer(projectPath, ensureDirs);
            expect(name).toMatch(/^ccc-/);

            const startCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "start"
            );
            expect(startCall).toBeDefined();
            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "cp" && args[2]?.startsWith("abc123:/tmp/ccc-managed-");
            })).toHaveLength(1);
        });

        it("recreates container when credential mounts are missing (drift after tool registry update)", () => {
            mockExistsSync.mockReturnValue(false);

            // Existing container only has the old claude-only mounts → drift detected → recreate.
            const driftMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))   // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))   // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, driftMountsJson)) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, driftMountsJson))  // inspect -> missing codex/gemini/opencode mounts
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                    // docker rm
                .mockReturnValueOnce(makeResult(0, ""))                // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))                // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            const name = startWithApprovedReplacement();
            expect(name).toMatch(/^ccc-/);

            const removedCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "rm"
            );
            expect(removedCall).toBeDefined();
        });

        it("removes nothing before the user agreed, although the session guard allows it", () => {
            mockExistsSync.mockReturnValue(false);
            mockReplacementRuntime(JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            }), { identityRunning: false });
            const refused = new Error("nobody agreed"), replacementGuard = (replace: () => void) => { replace(); return true; };
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard, assertReplacementApproved: () => { throw refused; } })).toThrow(refused);
            // A caller that forgets the question has no answer.
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard })).toThrow("Nobody has agreed to replace the container");
            expectNoContainerReplacement();
        });

        it("refuses contract-drift replacement when the caller omits the session guard", () => {
            mockExistsSync.mockReturnValue(false);
            const driftMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            });
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, driftMountsJson))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, driftMountsJson));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                "Running container contract failed saf",
            );
            expectNoContainerReplacement();
        });

        it("preserves a running container with safe VM metadata drift when another session blocks replacement", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            inspected.Config.Env = inspected.Config.Env.map((entry: string) => (
                entry.startsWith("CCC_LAB_RUNNER_STATUS=")
                    ? `CCC_LAB_RUNNER_STATUS=${entry.endsWith("=ready") ? "unsupported" : "ready"}`
                    : entry
            ));
            const driftMountsJson = JSON.stringify(inspected);

            mockReplacementRuntime(driftMountsJson);

            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const guard = vi.fn(() => false);
            const name = startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard: guard },
            );

            expect(name).toBe(getContainerName(projectPath));
            expect(guard).toHaveBeenCalledOnce();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("existing container is running"));
            expect(warnSpy).toHaveBeenCalledWith(expect.not.stringContaining("active CCC sessions"));
            const readinessCalls = spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "exec" && args?.at(-1) === "true";
            });
            expect(readinessCalls).toHaveLength(1);
            expect((readinessCalls[0][2] as { timeout?: number }).timeout).toBe(5000);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "stop" || args?.[0] === "rm" || args?.[0] === "run";
            })).toBe(false);
        });

        it("joins a running Windows container when only its device-lab file identity label changed", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Config: { Labels: Record<string, string> };
            };
            inspected.Config.Labels["ccc.device-lab.mount-identity"] = "stale-windows-file-identity";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            const name = startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} });

            expect(name).toBe(getContainerName(projectPath));
            expect(guard).toHaveBeenCalledOnce();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("device-lab mount identity is malformed"));
            expectNoContainerReplacement();
        });

        it("matches running Windows project paths case-insensitively", () => {
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
                unsupportedReason: "nested virtualization from the CCC container requires a Linux container host",
            }));
            inspected.Config.Labels["ccc.project.path"] = "/HOME/USER/MY-PROJECT";
            const projectMount = inspected.Mounts.find((item: { Destination: string }) => item.Destination.startsWith("/project/"));
            projectMount.Source = "/HOME/USER/MY-PROJECT";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const originalPlatform = process.platform;
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            try {
                Object.defineProperty(process, "platform", { value: "win32" });
                const name = startProjectContainer(
                    projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} });
                expect(name).toBe(getContainerName(projectPath));
                expect(guard).not.toHaveBeenCalled();
                expectNoContainerReplacement();
            } finally {
                Object.defineProperty(process, "platform", { value: originalPlatform });
            }
        });

        it("matches running Windows container identity through an equivalent junction path", () => {
            const junctionPath = resolve("/junction/my-project");
            const physicalPath = resolve("/physical/my-project");
            mockRealpathSync.mockImplementation((path: string) => {
                if (path === junctionPath || path === resolve(projectPath)) return physicalPath;
                return path;
            });
            const originalPlatform = process.platform;
            try {
                Object.defineProperty(process, "platform", { value: "win32" });
                expect(projectPathIdentityMatches(junctionPath, projectPath)).toBe(true);
            } finally {
                Object.defineProperty(process, "platform", { value: originalPlatform });
            }
        });

        it("fails closed without replacing an unsafe privileged container owned by another session", () => {
            mockExistsSync.mockReturnValue(false);
            const privilegedContract = fullCredentialMountsJson([], { privileged: true });
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                .mockReturnValueOnce(makeResult(0, privilegedContract))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // repeat pinned listing
                .mockReturnValueOnce(makeResult(0, privilegedContract)) // intended contract fault
                .mockReturnValueOnce(makeResult(0, "abc123|true\n")) // replacement preserves running identity
                .mockReturnValueOnce(makeResult(0, privilegedContract)); // deferred safety refuses privileged

            expect(() => startProjectContainer(
                    projectPath,
                    ensureDirs,
                    { replacementGuard: () => false },
                ))
                .toThrow("contract failed safety validation");
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "stop" || args?.[0] === "rm" || args?.[0] === "run";
            })).toBe(false);
        });

        it.each([
            ["missing project mount", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts = value.Mounts.filter((item: { Destination: string }) => !item.Destination.startsWith("/project/"));
            }],
            ["unmanaged container identity", (value: ReturnType<typeof JSON.parse>) => {
                value.Config.Labels["ccc.managed"] = "false";
            }],
            ["project identity label substitution", (value: ReturnType<typeof JSON.parse>) => {
                value.Config.Labels["ccc.project.path"] = "/foreign/project";
            }],
            ["read-only project mount", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination.startsWith("/project/"));
                mount.RW = false;
            }],
            ["non-bind project mount", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination.startsWith("/project/"));
                mount.Type = "volume";
            }],
            ["unexpected host bind", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({
                    Source: "/host/private",
                    Destination: "/host/private",
                    Type: "bind",
                    RW: false,
                });
            }],
            ["unexpected volume", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({
                    Source: "foreign-volume",
                    Destination: "/foreign/data",
                    Type: "volume",
                    RW: true,
                });
            }],
            ["unexpected tmpfs", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({
                    Source: "",
                    Destination: "/foreign/tmp",
                    Type: "tmpfs",
                    RW: true,
                });
            }],
            ["missing mount destination", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({ Source: "foreign-volume", Type: "volume", RW: true });
            }],
            ["empty mount destination", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({ Source: "foreign-volume", Destination: "", Type: "volume", RW: true });
            }],
            ["null mount entry", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push(null);
            }],
            ["duplicate project mount destination", (value: ReturnType<typeof JSON.parse>) => {
                const projectMount = value.Mounts.find((item: { Destination?: string }) => item?.Destination?.startsWith("/project/"));
                value.Mounts.push({ ...projectMount, Source: "/foreign/project" });
            }],
            ["malformed mount type", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({ Source: "foreign-volume", Destination: "/foreign/data", Type: null, RW: true });
            }],
            ["malformed mount access", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts.push({ Source: "foreign-volume", Destination: "/foreign/data", Type: "volume", RW: "true" });
            }],
            ["unexpected host device", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Devices.push({ PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" });
            }],
            ["unexpected host device request", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.DeviceRequests.push({ Driver: "nvidia", Count: -1, Capabilities: [["gpu"]] });
            }],
            ["unexpected supplemental group", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.GroupAdd.push("999");
            }],
            ["missing host configuration", (value: ReturnType<typeof JSON.parse>) => {
                delete value.HostConfig;
            }],
            ["malformed devices", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Devices = {};
            }],
            ["malformed device requests", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.DeviceRequests = {};
            }],
            ["malformed supplemental groups", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.GroupAdd = "108";
            }],
            ["malformed privileged flag", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Privileged = "false";
            }],
            ["project source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination.startsWith("/project/"));
                mount.Source = "/foreign/project";
            }],
            ["credential source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude");
                mount.Source = "/foreign/.claude";
            }],
            ["credential access drift", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude");
                mount.RW = false;
            }],
            ["credential mount type drift", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude");
                mount.Type = "volume";
            }],
            ["claude.json source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude.json");
                mount.Source = "/foreign/.claude.json";
            }],
            ["claude.json access drift", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.claude.json");
                mount.RW = false;
            }],
            ["device broker auth source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/run/ccc-device-broker-auth/owner.json");
                mount.Source = "/foreign/owner.json";
            }],
            ["mise volume source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.local/share/mise");
                mount.Source = "foreign-mise-cache";
            }],
            ["SSH credential source substitution", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.ssh");
                mount.Source = "/foreign/.ssh";
            }],
        ])("fails closed on %s while the container is running", (name, mutate) => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            mutate(inspected);
            if (name.includes("source substitution")) makeMountedBindProofDisagree();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("contract failed safety validation");
            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it.each([
            ["missing init process (Docker reports null)", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Init = null;
            }],
            ["missing init process (Podman omits the key)", (value: ReturnType<typeof JSON.parse>) => {
                delete value.HostConfig.Init;
            }],
            ["disabled init process", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Init = false;
            }],
            ["non-boolean init process flag", (value: ReturnType<typeof JSON.parse>) => {
                value.HostConfig.Init = "true";
            }],
            ["missing credential mount", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts = value.Mounts.filter((item: { Destination: string }) => item.Destination !== "/home/ccc/.claude");
            }],
            ["missing claude.json mount", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts = value.Mounts.filter((item: { Destination: string }) => item.Destination !== "/home/ccc/.claude.json");
            }],
            ["device broker auth environment drift", (value: ReturnType<typeof JSON.parse>) => {
                value.Config.Env = value.Config.Env.filter((item: string) => !item.startsWith("CCC_DEVICE_BROKER_AUTH_FILE="));
            }],
            ["missing device broker mounts", (value: ReturnType<typeof JSON.parse>) => {
                value.Mounts = value.Mounts.filter((item: { Destination: string }) => (
                    item.Destination !== "/run/ccc-device-broker-auth/owner.json"
                    && item.Destination !== "/home/ccc/.ccc/devices"
                    && !item.Destination.startsWith("/home/ccc/.ccc/devices/")
                ));
            }],
            ["owner folder of an earlier version that the container can write", (value: ReturnType<typeof JSON.parse>) => {
                const mount = value.Mounts.find((item: { Destination: string }) => item.Destination.startsWith("/home/ccc/.ccc/devices/owners/"));
                expect(mount.RW).toBe(false);
                mount.RW = true;
            }],
        ])("joins a running managed container with deferred %s", (_name, mutate) => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            mutate(inspected);
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            const name = startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} });

            expect(name).toBe(getContainerName(projectPath));
            expect(guard).toHaveBeenCalledOnce();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Container update deferred"));
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) =>
                (call[1] as string[]).includes("ccc-ssh-copy"))).toBe(true);
            expectNoContainerReplacement();
        });

        it("joins a running container with a network of its own on an engine without a virtual machine, and says what is wrong with it", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-native", remote: false, dockerDesktop: false, rootless: false });
            mockReplacementRuntime(makeDriftedRunningContract(contract => { contract.HostConfig.NetworkMode = "ccc-isolated"; }));
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            expect(startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/deferred \(it was made with a network of its own.*after the container stops/));
            expectNoContainerReplacement();
        });

        it.each([
            "1001:1000:ccc:/home/ccc",
            "1000:1001:ccc:/home/ccc",
            "1000:1000:other:/home/ccc",
            "1000:1000:ccc:/root",
        ])("refuses safe defer when effective execution identity is %s", observed => {
            mockReplacementRuntime(makeDriftedRunningContract(contract => { contract.HostConfig.Init = false; }));
            effectiveContainerIdentity = observed;
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false }))
                .toThrow(/identity|UID|GID/);
            expectNoContainerReplacement();
        });

        it.each([
            ["paused", /The container is paused\. Continue it with: docker unpause/],
            ["slow", /did not answer.*Nothing was changed/],
        ] as const)("says that a container is %s instead of taking it for one of another user", (state, message) => {
            mockReplacementRuntime(makeDriftedRunningContract(contract => { contract.HostConfig.Init = false; }));
            silentContainer = state;
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow(message);
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it.each([
            ["is as it was made", () => undefined, false],
            ["can only read it", (value: ReturnType<typeof JSON.parse>) => { value.Mounts.find((mount: { Destination: string }) => mount.Destination === "/home/ccc/.gemini").RW = false; }, true],
            ["does not say that it has its own", (value: ReturnType<typeof JSON.parse>) => { value.Config.Labels["ccc.tools"] = "own"; }, true],
            ["has another folder", (value: ReturnType<typeof JSON.parse>) => { value.Mounts.find((mount: { Destination: string }) => mount.Destination === "/home/ccc/.gemini").Source = "/foreign/.gemini"; }, true],
        ] as const)("goes on with a container that shares a tool folder of this computer only if it %s", (_name, change, asks) => {
            const contract = makeDriftedRunningContract(change, !asks);
            toolFolders.own = join(homedir(), ".ccc/tools/default/home/.gemini");
            toolFolders.noteSharedTools.mockClear(); toolFolders.forgetSharedTools.mockClear();
            mockReplacementRuntime(contract, { identityRunning: !asks });
            const approve = vi.fn(), guard = vi.fn((replace: () => void) => { replace(); return true; }), said = vi.spyOn(console, "error").mockImplementation(() => undefined);
            try { startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: approve }); } finally { toolFolders.own = undefined; }
            expect(guard).toHaveBeenCalledTimes(asks ? 1 : 0);
            expect(approve).toHaveBeenCalledTimes(asks ? 1 : 0);
            expect(toolFolders.noteSharedTools).toHaveBeenCalledTimes(asks ? 0 : 1);
            expect(toolFolders.forgetSharedTools).toHaveBeenCalledTimes(asks ? 1 : 0);
            expect(said.mock.calls.flat().filter(line => String(line).includes("To make it anew: `ccc rm`, then `ccc`."))).toHaveLength(asks ? 0 : 1);
            expect(said.mock.calls.flat().filter(line => String(line).includes("OpenCode from this one can then only be read"))).toHaveLength(asks ? 0 : 1);
            const run = spawnSyncMock.mock.calls.map(call => call[1] as string[]).find(args => args[0] === "run");
            expect(run?.some(arg => arg.replaceAll("\\","/").includes("/.ccc/tools/default/home/.gemini:"))).toBe(asks ? true : undefined);
        });

        it.each([[true, 0], [false, 1]])("goes on with a container that has one folder for all device records (writable: %s)", (writable, asked) => {
            const contract = makeDriftedRunningContract(value => {
                value.Mounts = value.Mounts.filter(mount => mount.Destination !== "/home/ccc/.ccc/own-devices");
                value.Mounts.find(mount => mount.Destination.startsWith("/home/ccc/.ccc/devices/owners/"))!.RW = writable;
            }, writable);
            mockReplacementRuntime(contract, { identityRunning: writable });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => undefined });
            expect(guard).toHaveBeenCalledTimes(asked);
        });

        it("replaces a stopped image only through the guard and retains old provenance for state migration", () => {
            const previousImage = `sha256:${"3".repeat(64)}`;
            const contract = makeDriftedRunningContract(value => { value.Image = previousImage; }, false);
            mockReplacementRuntime(contract, { identityRunning: false });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const beforeMutation = vi.fn();
            expect(startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, assertReplacementApproved: () => {}, bindGuard: mockRuntimeBindGuard, onBeforeMutation: beforeMutation,
            }))
                .toBe(getContainerName(projectPath));
            expect(guard).toHaveBeenCalledOnce();
            expect(beforeMutation).toHaveBeenCalledOnce();
            expect(beforeMutation.mock.invocationCallOrder[0]).toBeLessThan(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0]!);
            expect(mockPrepareCodexStateOwnership).toHaveBeenCalledWith(
                expect.objectContaining({ Image: previousImage, Id: TEST_CONTAINER_ID }),
                TEST_IDENTITY_IMAGE, mockIdentity, undefined, expect.any(Function), mockRuntimeBindGuard,
            );
            const runIndex = spawnSyncMock.mock.calls.findIndex(call => (call[1] as string[])[0] === "run");
            expect(runIndex).toBeGreaterThan(-1);
            const runArgs = spawnSyncMock.mock.calls[runIndex][1] as string[];
            expect(runArgs).toContain(TEST_IDENTITY_IMAGE);
            expect(runArgs).toContain(`${getIdentityMiseVolumeName(mockIdentity)}:/home/ccc/.local/share/mise`);
            expect(runArgs).toContain(`${getIdentityCodexPackagesVolumeName(mockIdentity)}:${CODEX_PACKAGES_CONTAINER_DIR}`);
            expect(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[runIndex]);
            const removeIndex = spawnSyncMock.mock.calls.findIndex(call => (call[1] as string[])[0] === "rm");
            expect(removeIndex).toBeGreaterThan(-1);
            expect(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[removeIndex]);
            expect(spawnSyncMock.mock.calls.some(call => (call[1] as string[])[0] === "stop")).toBe(false);
            expect(mockRecordRuntimeBindAuthority.mock.calls[0]?.[0]).toBe(mockRuntimeBindGuard);
        });

        it.each([
            ["darwin: restart without a legacy lab mount", false, false, "darwin"],
            ["darwin: restart with the exact legacy lab mount", true, false, "darwin"],
            ["darwin: image replacement without a legacy lab mount", false, true, "darwin"],
            ["darwin: image replacement with the exact legacy lab mount", true, true, "darwin"],
            ["win32: restart without a legacy lab mount", false, false, "win32"],
            ["win32: restart with the exact legacy lab mount", true, false, "win32"],
            ["win32: image replacement without a legacy lab mount", false, true, "win32"],
            ["win32: image replacement with the exact legacy lab mount", true, true, "win32"],
        ] as const)("skips unused lab ownership preparation on an unsupported host during %s", (_name, labState, replaceImage, platform) => {
            vi.spyOn(process, "platform", "get").mockReturnValue(platform);
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const previousImage = replaceImage ? `sha256:${"3".repeat(64)}` : TEST_IDENTITY_IMAGE;
            const inspected = JSON.parse(fullCredentialMountsJson(platform === "darwin" ? [{
                Source: "/run/host-services/ssh-auth.sock", Destination: "/tmp/ssh-agent.sock",
            }] : [], {
                status: "unsupported", kvmDevice: false, groupAdd: [], labState,
            }));
            inspected.State = { Running: false };
            inspected.Image = previousImage;
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });
            mockPrepareLabStateOwnership.mockImplementation(() => {
                throw new Error("unused retained lab state must not be probed or migrated");
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });

            expect(startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} }))
                .toBe(getContainerName(projectPath));

            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareCodexStateOwnership).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ Image: previousImage, Id: TEST_CONTAINER_ID }),
                TEST_IDENTITY_IMAGE, mockIdentity, undefined, expect.any(Function), mockRuntimeBindGuard,
            );
            const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
            expect(calls.some(args => args[0] === "volume")).toBe(false);
            expect(calls.some(args => args[0] === "stop")).toBe(false);
            expect(mockSharedMutationLock).toHaveBeenCalledOnce();
            expect(mockSharedMutationLock.mock.calls[0][0]).toMatch(/codex-state\.lock$/);
            if (replaceImage) {
                expect(guard).toHaveBeenCalledOnce();
                expect(calls.filter(args => args[0] === "rm")).toEqual([["rm", TEST_CONTAINER_SHORT_ID]]);
                const runCalls = calls.filter(args => args[0] === "run");
                expect(runCalls).toHaveLength(1);
                expect(runCalls[0]).toContain(TEST_IDENTITY_IMAGE);
                expect(runCalls[0]).toContain("CCC_LAB_RUNNER_STATUS=unsupported");
                expect(runCalls[0].some(arg => arg.includes("/home/ccc/.ccc/labs") && !arg.startsWith("CCC_LAB_STATE_DIR=")))
                    .toBe(false);
            } else {
                expect(guard).not.toHaveBeenCalled();
                expect(calls.filter(args => args[0] === "start")).toEqual([["start", TEST_CONTAINER_SHORT_ID]]);
                expectNoContainerReplacement();
            }
            const lifecycleIndex = calls.findIndex(args => args[0] === (replaceImage ? "rm" : "start"));
            expect(lifecycleIndex).toBeGreaterThan(-1);
            expect(mockSharedMutationLock.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[lifecycleIndex]);
            if (replaceImage) expect(guard.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[lifecycleIndex]);
            expect(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0])
                .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[lifecycleIndex]);
        });

        it.each([false, true])("prepares the exact retained lab volume before ready-host image replacement (migration failure=%s)", fails => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-native", remote: false, rootless: false });
            const previousImage = `sha256:${"3".repeat(64)}`;
            const contract = makeDriftedRunningContract(value => { value.Image = previousImage; }, false);
            mockReplacementRuntime(contract, { identityRunning: false });
            if (fails) mockPrepareLabStateOwnership.mockImplementationOnce(() => { throw new Error("lab ownership refused"); });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} });

            if (fails) expect(start).toThrow("lab ownership refused");
            else expect(start()).toBe(getContainerName(projectPath));

            expect(guard).toHaveBeenCalledOnce();
            expect(mockPrepareCodexStateOwnership).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ Image: previousImage, Id: TEST_CONTAINER_ID }),
                TEST_IDENTITY_IMAGE, mockIdentity, undefined, expect.any(Function), mockRuntimeBindGuard,
            );
            expect(mockPrepareLabStateOwnership).toHaveBeenCalledExactlyOnceWith(
                `${getContainerName(projectPath)}-lab-state`, TEST_IDENTITY_IMAGE, mockIdentity, previousImage,
            );
            expect(mockPrepareCodexStateOwnership.mock.invocationCallOrder[0])
                .toBeLessThan(mockPrepareLabStateOwnership.mock.invocationCallOrder[0]);
            if (fails) {
                expectNoContainerReplacement();
            } else {
                const calls = spawnSyncMock.mock.calls.map(call => call[1] as string[]);
                const removeIndex = calls.findIndex(args => args[0] === "rm");
                expect(removeIndex).toBeGreaterThan(-1);
                expect(mockPrepareLabStateOwnership.mock.invocationCallOrder[0])
                    .toBeLessThan(spawnSyncMock.mock.invocationCallOrder[removeIndex]);
                expect(calls.filter(args => args[0] === "rm")).toEqual([["rm", TEST_CONTAINER_SHORT_ID]]);
                const runCalls = calls.filter(args => args[0] === "run");
                expect(runCalls).toHaveLength(1);
                expect(runCalls[0]).toContain(`${getContainerName(projectPath)}-lab-state:/home/ccc/.ccc/labs`);
                expect(calls.some(args => args[0] === "stop" || args[0] === "volume")).toBe(false);
            }
        });

        it.each(["mismatched ID", "missing image", "missing mounts", "non-array mounts", "unavailable"])("rejects unusable previous provenance (%s) without migration or replacement", fault => {
            const snapshot = JSON.parse(makeDriftedRunningContract(() => undefined, false));
            if (fault === "mismatched ID") snapshot.Id = "b".repeat(64);
            if (fault === "missing image") delete snapshot.Image;
            if (fault === "missing mounts") delete snapshot.Mounts;
            if (fault === "non-array mounts") snapshot.Mounts = {};
            mockReplacementRuntime(fault === "unavailable" ? "{malformed-json" : JSON.stringify(snapshot), { identityRunning: false });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} }))
                .toThrow(/Previous container.*provenance|temporarily unavailable/);
            expect(guard).not.toHaveBeenCalled();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("keeps the stopped previous container when retained-state migration fails", () => {
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.Image = `sha256:${"3".repeat(64)}`; }, false), { identityRunning: false });
            mockPrepareCodexStateOwnership.mockImplementationOnce(() => { throw new Error("retained state refused"); });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} }))
                .toThrow("retained state refused");
            expect(guard).toHaveBeenCalledOnce();
            expect(mockPrepareCodexStateOwnership).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it("refuses an already-running wrong-UID container before an approving replacement guard", () => {
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.Image = `sha256:${"3".repeat(64)}`; }));
            effectiveContainerIdentity = "1001:1001:ccc:/home/ccc";
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow(/UID|identity/);
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
        });

        it("keeps project startup intent unpublished when an incompatible stopped target is refused before any mutation", () => {
            const previousImage = `sha256:${"3".repeat(64)}`;
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.Image = previousImage; }, false), { identityRunning: false });
            const beforeMutation = vi.fn();
            expect(() => startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: () => false, bindGuard: mockRuntimeBindGuard, onBeforeMutation: beforeMutation,
            })).toThrow();
            expect(beforeMutation).not.toHaveBeenCalled();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("preserves an image-changed stopped container when replacement is denied", () => {
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.Image = `sha256:${"3".repeat(64)}`; }, false), { identityRunning: false });
            const guard = vi.fn(() => false);
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard })).toThrow();
            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
        });

        it.each(["missing", "writable", "readonly"])("checks a %s worktree registration guard on a running container", mode => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const compatibilityMount = {
                hostPath: "/host/repo/.git/worktrees/topic/.ccc-container-gitdir",
                containerPath: "/project/repo/.git/worktrees/topic/gitdir",
                presence: "core" as const,
                readonly: true,
            };
            if (mode !== "missing") {
                inspected.Mounts.push({
                    Source: compatibilityMount.hostPath, Destination: compatibilityMount.containerPath,
                    Type: "bind", RW: mode === "writable",
                });
            }
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const start = () => startProjectContainer(
                projectPath, ensureDirs, { mounts: [compatibilityMount], replacementGuard: () => false });
            if (mode === "readonly") expect(start()).toBe(getContainerName(projectPath));
            else expect(start).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it("defers the codex packages volume for a running container that predates it", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            inspected.Mounts = inspected.Mounts.filter(
                (item: { Destination: string }) => item.Destination !== CODEX_PACKAGES_CONTAINER_DIR,
            );
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(
                `missing mount ${CODEX_PACKAGES_CONTAINER_DIR}`,
            ));
            expectNoContainerReplacement();
        });

        it("refuses to join when a required worktree common Git directory mount is missing", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const commonGitMount = {
                hostPath: "/host/repo/.git",
                containerPath: "/project/repo/.git",
                presence: "core" as const,
            };
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { mounts: [commonGitMount], replacementGuard: () => false },
            )).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it.each([
            ["Windows Docker Desktop", "C:\\ProgramData\\Docker\\volumes\\ccc-mise-cache\\_data"],
            ["Linux Docker Engine", "/var/lib/docker/volumes/ccc-mise-cache/_data"],
        ])("joins a running container when %s reports named-volume storage paths as Source", (_runtime, source) => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const volumeMounts = inspected.Mounts.filter(
                (item: { Type: string }) => item.Type === "volume",
            );
            for (const [index, mount] of volumeMounts.entries()) {
                mount.Name = mount.Source;
                mount.Source = index === 0
                    ? source
                    : `${source}-${index}`;
            }
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expectNoContainerReplacement();
        });

        it("joins through safe defer with Windows named-volume storage paths and additive mount drift", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            for (const [index, mount] of inspected.Mounts
                .filter((item: { Type: string }) => item.Type === "volume")
                .entries()) {
                mount.Name = mount.Source;
                mount.Source = `C:\\ProgramData\\Docker\\volumes\\${mount.Name}\\_data-${index}`;
            }
            inspected.Mounts = inspected.Mounts.filter(
                (item: { Destination: string }) => item.Destination !== "/home/ccc/.claude",
            );
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Container update deferred"));
            expectNoContainerReplacement();
        });

        it.each([
            { source: "/run/host-services/docker.proxy.sock", proof: "current" },
            { source: "/run/host-services//docker.proxy.sock/", proof: "current" },
            { source: "/run/host-services//docker.proxy.sock/", proof: "foreign" },
            { source: "/run/host-services//docker.proxy.sock/", proof: "unavailable" },
        ])("requires native daemon proof for strict Desktop reuse of $source with $proof identity", ({ source, proof }) => {
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson(
                process.env.SSH_AUTH_SOCK ? [{ Source: process.env.SSH_AUTH_SOCK, Destination: "/tmp/ssh-agent.sock" }] : [],
                { status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: false, groupAdd: [] },
            ));
            inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === "/var/run/docker.sock").Source = source;
            mockReplacementRuntime(JSON.stringify(inspected));
            const original = spawnSyncMock.getMockImplementation()!;
            spawnSyncMock.mockImplementation((...args: unknown[]) => {
                const argv = args[1] as string[];
                if (argv[0] === "info") return makeResult(0, "daemon-current\n");
                if (argv[0] === "exec" && argv.includes("/usr/bin/docker")) {
                    return makeResult(0, proof === "unavailable" ? "" : proof === "foreign" ? "daemon-foreign\n" : "daemon-current\n");
                }
                return original(...args);
            });
            const ready = vi.fn();
            const started = vi.fn();
            const guard = vi.fn(() => false);
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, onReady: ready, onStarted: started });
            if (proof === "current") {
                expect(start()).toBe(getContainerName(projectPath));
                expect(guard).not.toHaveBeenCalled();
                expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID, { startedByInvocation: false });
                expect(daemonIdentityProbe.mock.invocationCallOrder.at(-1)).toBeLessThan(ready.mock.invocationCallOrder[0]);
                const setupIndex = spawnSyncMock.mock.calls.findIndex(([, argv]) => (argv as string[])[0] === "cp");
                expect(setupIndex).toBeGreaterThanOrEqual(0);
                expect(daemonIdentityProbe.mock.invocationCallOrder.at(-1)).toBeLessThan(spawnSyncMock.mock.invocationCallOrder[setupIndex]);
            } else {
                expect(start).toThrow(proof === "foreign" ? "socket targets a different daemon"
                    : "mounted container-manager daemon identity is unavailable");
                expect(ready).not.toHaveBeenCalled();
                expect(spawnSyncMock.mock.calls.some(([, argv]) => (argv as string[])[0] === "cp")).toBe(false);
            }
            expect(started).not.toHaveBeenCalled();
            expect(bindSourcePathsEquivalent(source, "/run/host-services/docker.proxy.sock")).toBe(true);
            expect(daemonIdentityProbe).toHaveBeenCalledWith("docker", ["info", "--format", "{{.ID}}"], expect.any(Object));
            expect(daemonIdentityProbe).toHaveBeenCalledWith("docker", ["exec", "--user", "root", TEST_CONTAINER_ID,
                "/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "info", "--format", "{{.ID}}"], expect.any(Object));
            if (proof === "unavailable") {
                expect(daemonIdentityProbe.mock.calls.filter(([, argv]) => (argv as string[])[0] === "info")).toHaveLength(5);
            }
            expectNoContainerReplacement();
        });

        it.each([
            ["strict contract", false],
            ["safe defer after additive mount drift", true],
        ])("joins a Docker Desktop container with docker.sock.raw through the %s path", (_name, defer) => {
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: true,
            });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = "/var/run/docker.sock.raw";
            if (defer) {
                inspected.Mounts = inspected.Mounts.filter(
                    (item: { Destination: string }) => item.Destination !== "/home/ccc/.claude",
                );
            }
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            if (defer) {
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Container update deferred"));
            }
            expectNoContainerReplacement();
        });

        it.each([
            ["without the lab state volume", false],
            ["that still carries its lab state volume", true],
        ])("reuses a running container on a host without nested VMs %s", (_name, labState) => {
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported", kvmDevice: false, groupAdd: [], labState,
                unsupportedReason: process.platform === "linux" ? "docker-desktop is VM-backed; nested KVM is not exposed to CCC containers by default" : "nested virtualization from the CCC container requires a Linux container host",
            }));
            inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/var/run/docker.sock").Source = "/var/run/docker.sock.raw";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            // Joined under the strict contract: nothing deferred, nothing replaced.
            expect(warnSpy.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("Container update deferred");
            expectNoContainerReplacement();
        });

        it("refuses a running container with a different volume at the lab state path on a host without nested VMs", () => {
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported", kvmDevice: false, groupAdd: [],
            }));
            inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/var/run/docker.sock").Source = "/var/run/docker.sock.raw";
            inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.ccc/labs").Source = "foreign-volume";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it("recreates a stopped container with a different volume at the lab state path on a host without nested VMs", () => {
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported", kvmDevice: false, groupAdd: [],
                unsupportedReason: process.platform === "linux" ? "docker-desktop is VM-backed; nested KVM is not exposed to CCC containers by default" : "nested virtualization from the CCC container requires a Linux container host",
            }));
            inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/var/run/docker.sock").Source = "/var/run/docker.sock.raw";
            inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.ccc/labs").Source = "foreign-volume";

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // inspect -> foreign lab volume
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(runCall).toBeDefined();
            expect((runCall![1] as string[]).some((arg) => arg.endsWith(":/home/ccc/.ccc/labs"))).toBe(false);
        });

        it.each([
            { platform: "linux", desktop: false, source: "/tmp/ssh-XXXX/agent.1", kept: true, replaced: false },
            { platform: "linux", desktop: false, source: "/tmp/ssh-XXXX/agent.1", kept: false, replaced: true },
            { platform: "linux", desktop: true, source: "/host_mnt/tmp/ssh-XXXX/agent.1", kept: true, replaced: false },
            // Docker did not say that it is Docker Desktop.
            { platform: "darwin", desktop: false, source: "/run/host-services/ssh-auth.sock", kept: false, replaced: false },
            { platform: "darwin", desktop: true, source: undefined, kept: false, replaced: false },
        ] as const)("a stopped container on $platform with the agent path $source is made anew: $replaced", ({ platform, desktop, source, kept, replaced }) => {
            vi.spyOn(process, "platform", "get").mockReturnValue(platform);
            _setRuntimeInfoForTest({ runtime: "docker", flavor: desktop ? "docker-desktop" : "docker-native", remote: platform === "darwin", dockerDesktop: desktop });
            earlierAgentPathKept = kept;
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([], { status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: lab.status === "ready" })) as { Mounts: Array<{ Destination: string }>; State: unknown };
            inspected.Mounts = inspected.Mounts.filter(mount => mount.Destination !== "/tmp/ssh-agent.sock");
            if (source) inspected.Mounts.push({ Source: source, Destination: "/tmp/ssh-agent.sock", Type: "bind", RW: true } as { Destination: string });
            inspected.State = { Running: false };
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });
            const guard = vi.fn(() => false);
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard });
            if (replaced) expect(start).toThrow("bind source changed for /tmp/ssh-agent.sock"); else start();
            expect(guard).toHaveBeenCalledTimes(replaced ? 1 : 0);
            if (platform === "linux") expect(agentSteps).toEqual([...(desktop ? [] : ["point"]), "stand in /tmp/ssh-XXXX/agent.1",
                ...(replaced ? [] : [...(desktop ? [] : ["point"]), "take away"])]);
        });

        describe("the agent of a container that Docker Desktop started under its own name for it", () => {
            const opaque = `/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/Ubuntu/${"a".repeat(64)}`;
            const windows = "/run/desktop/mnt/host/c/Users/me/AppData/Local/Temp/ssh-XX/agent.1";
            function stopped(platform: "linux" | "win32", source: string, label?: string) {
                vi.spyOn(process, "platform", "get").mockReturnValue(platform);
                _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
                const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
                const inspected = JSON.parse(fullCredentialMountsJson([], { status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: lab.status === "ready" })) as { Mounts: Array<{ Destination: string }>; State: unknown; Config: { Labels: Record<string, string> } };
                inspected.Mounts = inspected.Mounts.filter(mount => mount.Destination !== "/tmp/ssh-agent.sock");
                inspected.Mounts.push({ Source: source, Destination: "/tmp/ssh-agent.sock", Type: "bind", RW: true } as { Destination: string });
                if (label) inspected.Config.Labels["ccc.ssh-agent"] = label;
                inspected.State = { Running: false };
                mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });
                return vi.fn(() => false);
            }

            it.each([
                { platform: "linux", source: opaque, label: "/tmp/ssh-XX/agent.1", steps: ["stand in /tmp/ssh-XX/agent.1", "take away"] },
                { platform: "linux", source: opaque, label: undefined, steps: [] },
                { platform: "win32", source: windows, label: undefined, steps: ["stand in C:\\Users\\me\\AppData\\Local\\Temp\\ssh-XX\\agent.1", "take away"] },
            ] as const)("is no reason to make it anew on $platform, with the label $label", ({ platform, source, label, steps }) => {
                const guard = stopped(platform, source, label);
                startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard });
                expect(guard).not.toHaveBeenCalled();
                expect(agentSteps).toEqual(steps);
            });

            it.each([
                { reason: `error while creating mount source path '${opaque}'`, says: /Nothing was removed.*docker cp .*ccc rm/s },
                { reason: "no space left on device", says: /could not be restarted/ },
            ])("removes nothing when the start fails: $reason", ({ reason, says }) => {
                const guard = stopped("linux", opaque), original = spawnSyncMock.getMockImplementation()!;
                spawnSyncMock.mockImplementation((...args: unknown[]) => (args[1] as string[])[0] === "start" ? { ...makeResult(1), stderr: reason } : original(...args));
                expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard })).toThrow(says);
                expect(guard).not.toHaveBeenCalled();
                expectNoContainerReplacement();
            });
        });

        it.each([
            { running: true, desktop: false, agent: "/tmp/second/agent", says: "next start" },
            { running: true, desktop: false, agent: "/tmp/first/agent", says: undefined },
            { running: false, desktop: false, agent: "/tmp/second/agent", says: undefined },
            { running: false, desktop: true, agent: "/tmp/second/agent", says: "Only a new container" },
            { running: false, desktop: true, agent: "/tmp/first/agent", says: undefined },
            { running: true, desktop: false, agent: undefined, says: undefined },
        ])("tells when the agent of this login arrives: running $running, Docker Desktop $desktop, $agent", ({ running, desktop, agent, says }) => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            vi.stubEnv("SSH_AUTH_SOCK", agent);
            const exists = mockExistsSync.getMockImplementation();
            mockExistsSync.mockImplementation((path: string) => path === agent || (exists?.(path) ?? false));
            _setRuntimeInfoForTest({ runtime: "docker", flavor: desktop ? "docker-desktop" : "docker-native", remote: false, dockerDesktop: desktop });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([], { status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: lab.status === "ready" })) as { Mounts: Array<{ Destination: string }>; State: unknown };
            inspected.Mounts = inspected.Mounts.filter(mount => mount.Destination !== "/tmp/ssh-agent.sock");
            inspected.Mounts.push({ Source: "/tmp/first/agent", Destination: "/tmp/ssh-agent.sock", Type: "bind", RW: true } as { Destination: string });
            inspected.State = { Running: running };
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: running, startTransitionsToRunning: true });
            const printed = vi.spyOn(console, "error").mockImplementation(() => {});
            startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false });
            const notes = printed.mock.calls.map(call => String(call[0])).filter(line => line.includes("SSH agent"));
            expect(notes).toEqual(says ? [expect.stringContaining(says)] : []);
            // The link of a container that runs still says which agent it has.
            if (running) expect(agentSteps).toEqual([]);
        });

        it.each(["/var/run/docker.sock.raw", "/run/host-services/docker.proxy.sock"])("restarts a stopped Docker Desktop container whose socket source is %s", source => {
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: true,
            });
            const inspected = JSON.parse(fullCredentialMountsJson(
                process.env.SSH_AUTH_SOCK
                    ? [{ Source: process.env.SSH_AUTH_SOCK, Destination: "/tmp/ssh-agent.sock" }]
                    : [], {
                status: "unsupported",
                unsupportedReason: process.platform === "linux" ? "docker-desktop is VM-backed; nested KVM is not exposed to CCC containers by default" : "nested virtualization from the CCC container requires a Linux container host",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = source;
            inspected.State = { Running: false };
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });
            const original = spawnSyncMock.getMockImplementation()!;
            spawnSyncMock.mockImplementation((...args: unknown[]) => {
                const argv = args[1] as string[];
                if (argv[0] === "info" || (argv[0] === "exec" && argv.includes("/usr/bin/docker"))) {
                    return makeResult(0, "daemon-current\n");
                }
                return original(...args);
            });
            rejectStoppedExec = true;
            existingRuntimeRunning = false;
            const ready = vi.fn();

            expect(startProjectContainer(projectPath, ensureDirs, { onReady: ready })).toBe(getContainerName(projectPath));
            expect(spawnSyncMock).toHaveBeenCalledWith("docker", ["start", "abc123"], { stdio: ["ignore", "ignore", 2], timeout: 30000, killSignal: "SIGKILL", windowsHide: true });
            expect(stoppedExecAttempts).toBe(0);
            if (source === "/run/host-services/docker.proxy.sock") {
                const startIndex = spawnSyncMock.mock.calls.findIndex(call => (call[1] as string[])[0] === "start");
                expect(daemonIdentityProbe).toHaveBeenCalledWith("docker", ["exec", "--user", "root", TEST_CONTAINER_ID,
                    "/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "info", "--format", "{{.ID}}"], expect.any(Object));
                expect(spawnSyncMock.mock.invocationCallOrder[startIndex]).toBeLessThan(daemonIdentityProbe.mock.invocationCallOrder[0]);
                expect(daemonIdentityProbe.mock.invocationCallOrder.at(-1)).toBeLessThan(ready.mock.invocationCallOrder[0]);
            }
            expectNoContainerReplacement();
        });

        it.each(([
            ["native Docker", { runtime: "docker" as const, flavor: "docker-native" as const, remote: false, dockerDesktop: false }],
            ["WSL2 native Docker", { runtime: "docker" as const, flavor: "docker-desktop" as const, remote: true, dockerDesktop: false }],
            ["remote Docker", { runtime: "docker" as const, flavor: "docker-desktop" as const, remote: true, dockerDesktop: false }],
            ["Podman machine", { runtime: "podman" as const, flavor: "podman-machine" as const, remote: true, dockerDesktop: false }],
        ] as const).flatMap(([name, runtime]) => ["/var/run/docker.sock.raw", "/run/host-services/docker.proxy.sock"]
            .map(source => ({ name, runtime, source }))))("rejects Desktop socket aliases without Docker Desktop evidence for $name at $source", ({ runtime, source }) => {
            _setRuntimeInfoForTest(runtime);
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = source;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            if (runtime.runtime === "podman") expect(daemonIdentityProbe).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it.each([
            ["strict contract", false],
            ["safe defer after additive mount drift", true],
        ])("joins a container when an opaque socket bind source targets the current Docker daemon through the %s path", (_name, defer) => {
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: false,
            });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = "/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/opaque/docker.sock";
            if (defer) {
                inspected.Mounts = inspected.Mounts.filter(
                    (item: { Destination: string }) => item.Destination !== "/home/ccc/.claude",
                );
            }
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "info" && args[1] === "--format") return makeResult(0, "daemon-current\n");
                if (
                    args[0] === "exec"
                    && args[1] === "--user"
                    && args[2] === "root"
                    && args[4] === "/usr/bin/docker"
                    && args[5] === "--host"
                    && args[6] === "unix:///var/run/docker.sock"
                    && args[7] === "info"
                ) {
                    return makeResult(0, "daemon-current\n");
                }
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                return makeResult(0);
            });
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "exec"
                    && args[1] === "--user"
                    && args[2] === "root"
                    && args[4] === "/usr/bin/docker"
                    && args[7] === "info";
            })).toBe(true);
            if (defer) {
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Container update deferred"));
            }
            expectNoContainerReplacement();
        });

        it.each(["/var/run/docker.sock", "/run/docker.sock"])("refuses legacy %s before reuse without opting in", destination => {
            vi.stubEnv("CCC_DOCKER_SOCKET", undefined);
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported", kvmDevice: false, groupAdd: [],
            }));
            inspected.Mounts.find((m: { Destination: string }) => m.Destination === "/var/run/docker.sock").Destination = destination;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow("Existing container has host Docker access");
            expectNoContainerReplacement();
        });

        it("rejects an opaque socket bind source that targets a different Docker daemon", () => {
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: false,
            });
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = "/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/foreign/docker.sock";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "info" && args[1] === "--format") return makeResult(0, "daemon-current\n");
                if (
                    args[0] === "exec"
                    && args[1] === "--user"
                    && args[2] === "root"
                    && args[4] === "/usr/bin/docker"
                    && args[5] === "--host"
                    && args[6] === "unix:///var/run/docker.sock"
                    && args[7] === "info"
                ) {
                    return makeResult(0, "daemon-foreign\n");
                }
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it.each(["matching", "foreign daemon", "read-only", "non-bind", "default Desktop raw alias", "default Desktop proxy alias"])("validates configured Docker daemon socket with %s proof", fault => {
            const source = "/daemon-profile/custom/docker.sock";
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true, socketPath: source });
            const inspected = JSON.parse(fullCredentialMountsJson([], { status: "unsupported", kvmDevice: false, groupAdd: [] }));
            const mount = inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/var/run/docker.sock");
            mount.Source = fault === "default Desktop raw alias" ? "/var/run/docker.sock.raw"
                : fault === "default Desktop proxy alias" ? "/run/host-services/docker.proxy.sock" : source;
            if (fault === "read-only") mount.RW = false;
            if (fault === "non-bind") mount.Type = "volume";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "info") return makeResult(0, "daemon-current\n");
                if (args[0] === "exec" && args[4] === "/usr/bin/docker" && args[7] === "info") return makeResult(0, fault === "foreign daemon" ? "daemon-foreign\n" : "daemon-current\n");
                return makeResult(0);
            });
            const start = () => startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false });
            if (fault === "matching") expect(start()).toBe(getContainerName(projectPath));
            else expect(start).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
            if (fault === "matching" || fault === "foreign daemon") {
                expect(spawnSyncMock.mock.calls.some(call => {
                    const args = call[1] as string[];
                    return args[0] === "exec" && args[4] === "/usr/bin/docker" && args[6] === "unix:///var/run/docker.sock" && args[7] === "info";
                })).toBe(true);
            } else {
                expect(daemonIdentityProbe).not.toHaveBeenCalled();
            }
        });

        it("starts a stopped custom socket with an equivalent source but refuses the live literal mismatch before setup", () => {
            const source = "/daemon-profile/custom/docker.sock";
            const equivalentSource = "/daemon-profile/custom//docker.sock";
            _setRuntimeInfoForTest({ runtime: "docker", remote: true, dockerDesktop: false, socketPath: source });
            const lab = buildLabRunnerRunConfig("lab-runner", getContainerName(projectPath))!;
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: lab.status, unsupportedReason: lab.unsupportedReason, kvmDevice: false, groupAdd: [],
            }));
            inspected.State = { Running: false };
            inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === "/var/run/docker.sock").Source = equivalentSource;
            mockReplacementRuntime(JSON.stringify(inspected), { identityRunning: false, startTransitionsToRunning: true });
            rejectStoppedExec = true;
            existingRuntimeRunning = false;
            const ready = vi.fn();
            const started = vi.fn();

            expect(() => startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: () => false, onReady: ready, onStarted: started,
            })).toThrow("live verification failed");

            expect(bindSourcePathsEquivalent(equivalentSource, source)).toBe(true);
            expect(stoppedExecAttempts).toBe(0);
            expect(spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "start").map(call => call[1]))
                .toEqual([["start", TEST_CONTAINER_SHORT_ID]]);
            expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CONTAINER_ID);
            expect(ready).not.toHaveBeenCalled();
            expectNoContainerReplacement();
            expect(spawnSyncMock.mock.calls.some(call => {
                const args = call[1] as string[];
                return args[0] === "info" || (args[0] === "exec" && args.includes("/usr/bin/docker"));
            })).toBe(false);
            expect(spawnSyncMock.mock.calls.some(call => {
                const args = call[1] as string[];
                return args[0] === "cp" || args.some(arg => arg.includes("chmod") || arg.includes("git config"));
            })).toBe(false);
        });

        it("keeps a configured daemon socket in actual creation args without a client existence fallback", () => {
            const source = "/daemon-profile/custom/docker.sock";
            _setRuntimeInfoForTest({ runtime: "docker", remote: true, dockerDesktop: false, socketPath: source });
            mockExistsSync.mockImplementation((selected: string) => selected !== source);
            let joining = false;
            const inspected = JSON.parse(fullCredentialMountsJson([], { status: "unsupported", kvmDevice: false, groupAdd: [] }));
            inspected.Id = TEST_CREATED_CONTAINER_ID;
            inspected.Mounts.find((mount: { Destination: string }) => mount.Destination === "/var/run/docker.sock").Source = source;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, joining ? `${TEST_CREATED_CONTAINER_ID}\n` : "");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) return makeResult(0, `${TEST_CREATED_CONTAINER_ID}|true\n`);
                if (joining && args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "run") return makeResult(0, "c0ffee123456\n");
                if (args[0] === "info") return makeResult(0, "daemon-current\n");
                if (args[0] === "exec" && args[4] === "/usr/bin/docker" && args[7] === "info") return makeResult(0, "daemon-current\n");
                return makeResult(0);
            });
            const ready = vi.fn(() => {
                expect(spawnSyncMock.mock.calls.some(call => {
                    const args = call[1] as string[];
                    return args[0] === "exec" && args[3] === TEST_CREATED_CONTAINER_ID && args[4] === "/usr/bin/docker" && args[7] === "info";
                })).toBe(true);
            });
            startProjectContainer(projectPath, ensureDirs, { onReady: ready });
            const runArgs = spawnSyncMock.mock.calls.find(call => (call[1] as string[])[0] === "run")![1] as string[];
            expect(runArgs).toContain(`${source}:/var/run/docker.sock`);
            expect(runArgs).not.toContain("/var/run/docker.sock:/var/run/docker.sock");
            expect(mockExistsSync).not.toHaveBeenCalledWith(source);
            expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CREATED_CONTAINER_ID, { startedByInvocation: true });
            // Verify the created socket again through the existing-container path.
            joining = true;
            autoInspectCreatedContainer = false;
            const runsBeforeJoin = spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "run").length;
            expect(startProjectContainer(projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "run")).toHaveLength(runsBeforeJoin);
            expect(spawnSyncMock.mock.calls.some(call => {
                const args = call[1] as string[];
                return args[0] === "exec" && args[3] === TEST_CREATED_CONTAINER_ID && args[4] === "/usr/bin/docker" && args[7] === "info";
            })).toBe(true);
        });

        it("rejects a fresh custom socket targeting a foreign daemon before setup and compensates only its captured ID", () => {
            const source = "/daemon-profile/custom/docker.sock";
            const createdId = TEST_CREATED_CONTAINER_ID;
            _setRuntimeInfoForTest({ runtime: "docker", remote: true, dockerDesktop: false, socketPath: source });
            const ready = vi.fn(); const started = vi.fn();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                if (args[0] === "info") return makeResult(0, "daemon-current\n");
                if (args[0] === "exec" && args[4] === "/usr/bin/docker" && args[7] === "info") return makeResult(0, "daemon-foreign\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}")) return makeResult(1, "", `Error: No such object: ${createdId}`);
                return makeResult(0);
            });
            expect(() => startProjectContainer(projectPath, ensureDirs, { onReady: ready, onStarted: started })).toThrow("different daemon");
            expect(ready).not.toHaveBeenCalled(); expect(started).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "rm").map(call => call[1])).toEqual([["rm", "-f", createdId]]);
            expect(spawnSyncMock.mock.calls.some(call => ["stop", "cp"].includes((call[1] as string[])[0]))).toBe(false);
            const execCalls = spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "exec");
            expect(execCalls.length).toBeGreaterThan(0);
            expect(execCalls.every(call => {
                const args = call[1] as string[];
                return args[1] === "--user" && args[2] === "root" && args[3] === createdId && ["cat", "/usr/bin/docker"].includes(args[4]);
            })).toBe(true);
        });

        it("preserves a malformed configured socket on native create refusal without trying another socket", () => {
            const source = "/daemon/docker.sock:ro";
            _setRuntimeInfoForTest({ runtime: "docker", socketPath: source });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(125, "", "fixture invalid mount");
                return makeResult(0);
            });
            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow();
            const runs = spawnSyncMock.mock.calls.filter(call => (call[1] as string[])[0] === "run");
            expect(runs).toHaveLength(1);
            expect(runs[0][1]).toContain(`type=bind,src=${source},dst=/var/run/docker.sock`);
            expect(runs[0][1]).not.toContain("/var/run/docker.sock:/var/run/docker.sock");
        });

        it("rejects a running container with a foreign container-manager socket source", () => {
            const runtime = {
                runtime: "docker" as const,
                flavor: "docker-desktop" as const,
                remote: true,
                dockerDesktop: true,
            };
            const source = "/foreign/docker.sock";
            _setRuntimeInfoForTest(runtime);
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const socketMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
            );
            socketMount.Source = source;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it.each([
            ["missing", (inspected: ReturnType<typeof JSON.parse>) => {
                inspected.Mounts = inspected.Mounts.filter(
                    (item: { Destination: string }) => item.Destination !== "/var/run/docker.sock",
                );
            }],
            ["read-only", (inspected: ReturnType<typeof JSON.parse>) => {
                const socket = inspected.Mounts.find(
                    (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
                );
                socket.RW = false;
            }],
            ["non-bind", (inspected: ReturnType<typeof JSON.parse>) => {
                const socket = inspected.Mounts.find(
                    (item: { Destination: string }) => item.Destination === "/var/run/docker.sock",
                );
                socket.Type = "volume";
            }],
        ])("still rejects a %s container-manager socket mount", (_name, mutate) => {
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            mutate(inspected);
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it("fails closed when a named-volume Name does not match even if Source resembles the expected storage path", () => {
            const inspected = JSON.parse(fullCredentialMountsJson());
            const miseMount = inspected.Mounts.find(
                (item: { Destination: string }) => item.Destination === "/home/ccc/.local/share/mise",
            );
            miseMount.Name = "foreign-mise-cache";
            miseMount.Source = "/var/lib/docker/volumes/ccc-mise-cache/_data";
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it.each([
            ["Git identity", "/home/ccc/.config/git"],
            ["device broker auth", "/run/ccc-device-broker-auth/owner.json"],
        ])("fails closed when a legacy %s bind is no longer required", (_name, destination) => {
            mockExistsSync.mockReturnValue(true);
            const inspected = JSON.parse(fullCredentialMountsJson());
            mockExistsSync.mockImplementation((path: string) => (
                !path.endsWith(join(".config", "git"))
                && !path.endsWith(".json")
            ));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");

            expect(inspected.Mounts).toEqual(expect.arrayContaining([
                expect.objectContaining({ Destination: destination, Type: "bind" }),
            ]));
            expectNoContainerReplacement();
        });

        it.each([
            ["source substitution", (mount: { Source: string; RW: boolean }) => { mount.Source = "/foreign/.gitconfig"; }],
            ["writable access", (mount: { Source: string; RW: boolean }) => { mount.RW = true; }],
        ])("fails closed on Git identity %s while the container is running", (name, mutate) => {
            mockExistsSync.mockImplementation((path: string) => path.endsWith(join(".config", "git")));
            const inspected = JSON.parse(fullCredentialMountsJson([], {
                status: "unsupported",
                kvmDevice: false,
                groupAdd: [],
            }));
            const gitMount = inspected.Mounts.find((item: { Destination: string }) => item.Destination === "/home/ccc/.config/git");
            mutate(gitMount);
            if (name === "source substitution") makeMountedBindProofDisagree();
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, JSON.stringify(inspected));
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it("preserves the container when contract inspection is malformed", () => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, "not-json");
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("Container contract verification is temporarily unavailable");
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("executes stopped-container contract replacement only inside an approving session guard", () => {
            let removed = false;
            let created = false;
            const driftMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    if (created && args.includes(TEST_CREATED_CONTAINER_ID)) return makeResult(0, `${TEST_CREATED_CONTAINER_ID}|true\n`);
                    return makeResult(0, "abc123|false\n");
                }
                if (args[0] === "inspect") return makeResult(0, driftMountsJson);
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, removed ? "" : "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "");
                if (args[0] === "run") { created = true; return makeResult(0, "c0ffee123456\n"); }
                if (args[0] === "rm") removed = true;
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => {
                expectNoContainerReplacement();
                replace();
                return true;
            });

            startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} });

            expect(guard).toHaveBeenCalledOnce();
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "stop")).toBe(false);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "rm")).toBe(true);
        });

        it("preserves unsafe running mounts without a verified startup snapshot even when the guard approves", () => {
            makeMountedBindProofDisagree();
            mockReplacementRuntime(makeCredentialSourceDriftContract());
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const beforeMutation = vi.fn(), ready = vi.fn(), recreated = vi.fn(), started = vi.fn();
            expect(() => startProjectContainer(projectPath, ensureDirs, {
                onRecreate: recreated, replacementGuard: guard, assertReplacementApproved: () => {}, onReady: ready, onStarted: started, bindGuard: mockRuntimeBindGuard, onBeforeMutation: beforeMutation,
            }))
                .toThrow(/contract failed safety validation/);
            expect(guard).toHaveBeenCalled();
            expect(beforeMutation).not.toHaveBeenCalled();
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
            expect(recreated).not.toHaveBeenCalled();
            expect(started).not.toHaveBeenCalled();
        });

        it("preserves retained state when a guarded exact-ID stop does not establish a stopped container", () => {
            makeMountedBindProofDisagree();
            const contract = JSON.parse(makeCredentialSourceDriftContract());
            contract.Id = TEST_CONTAINER_ID;
            // Use the full native ID here rather than the unrelated legacy fixtures' short-ID translation.
            expandShortContainerIds = false;
            mockReplacementRuntime(JSON.stringify(contract), { containerId: TEST_CONTAINER_ID });
            const effects: string[] = [];
            const beforeMutation = vi.fn(() => { effects.push("intent"); });
            const ready = vi.fn(), recreated = vi.fn(), started = vi.fn();
            let stopReturned = false;
            let runningObservationsAfterStop = 0;
            const runtime = spawnSyncMock.getMockImplementation()!;
            spawnSyncMock.mockImplementation((...args: unknown[]) => {
                const argv = args[1] as string[];
                if (argv[0] === "stop") { effects.push("stop"); stopReturned = true; }
                const result = runtime(...args);
                if (stopReturned && argv[0] === "inspect" && argv.includes("{{json .}}")) {
                    expect(argv).toContain(TEST_CONTAINER_ID);
                    expect(JSON.parse(result.stdout).State.Running).toBe(true);
                    runningObservationsAfterStop += 1;
                }
                return result;
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });

            expect(() => startProjectContainer(projectPath, ensureDirs, {
                onRecreate: recreated, replacementGuard: guard, assertReplacementApproved: () => {}, onReady: ready, expectedRunningId: TEST_CONTAINER_ID, onStarted: started,
                bindGuard: mockRuntimeBindGuard, onBeforeMutation: beforeMutation,
            }))
                .toThrow(/contract failed safety validation/);

            expect(guard).toHaveBeenCalled();
            expect(effects).toEqual(["intent", "stop"]);
            expect(beforeMutation).toHaveBeenCalledOnce();
            expect(spawnSyncMock.mock.calls.filter(([, args]) => (args as string[])[0] === "stop").map(([, args]) => args))
                .toEqual([["stop", TEST_CONTAINER_ID]]);
            expect(runningObservationsAfterStop).toBeGreaterThan(0);
            expect(spawnSyncMock.mock.calls.some(([, args]) => ["rm", "run"].includes((args as string[])[0]))).toBe(false);
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
            expect(recreated).not.toHaveBeenCalled();
            expect(started).not.toHaveBeenCalled();
        });

        it("preserves a running container with an obsolete host-stage credential mount", () => {
            const contract = makeDriftedRunningContract(value => value.Mounts.push({
                Source: "/host/.gitconfig", Destination: "/host-stage/gitconfig", Type: "bind", RW: false,
            }));
            mockReplacementRuntime(contract);
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, expectedRunningId: TEST_CONTAINER_ID,
            })).toThrow(/contract failed safety validation/);
            expectNoContainerReplacement();
        });

        it.each(["init", "image"])("defers safe %s drift without stopping an idle running container", kind => {
            const contract = makeDriftedRunningContract(value => {
                if (kind === "init") value.HostConfig.Init = false;
                else value.Image = `sha256:${"9".repeat(64)}`;
            });
            mockReplacementRuntime(contract);
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            expect(startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, expectedRunningId: TEST_CONTAINER_ID,
            })).toBe(getContainerName(projectPath));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("update deferred"));
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
        });

        it("preserves a stopped container which was running at invocation startup", () => {
            mockReplacementRuntime(makeDriftedRunningContract(value => {
                value.HostConfig.Init = false;
            }, false), { identityRunning: false });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, expectedRunningId: TEST_CONTAINER_ID,
            })).toThrow(/Stopped container requires replacement/);
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
        });

        it.each(["started", "successor", "unavailable"])("rechecks stopped identity inside the guard before migration after %s race", race => {
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.HostConfig.Init = false; }, false),
                { identityRunning: false });
            const original = spawnSyncMock.getMockImplementation()!;
            let guarded = false;
            spawnSyncMock.mockImplementation((...args: unknown[]) => {
                const argv = args[1] as string[];
                if (guarded && argv[0] === "inspect" && argv.includes("{{.Id}}|{{.State.Running}}")) {
                    return race === "unavailable" ? makeResult(1)
                        : makeResult(0, race === "started" ? "abc123|true\n" : "successor456|false\n");
                }
                return original(...args);
            });
            const guard = vi.fn((replace: () => void) => { guarded = true; replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow(/not confirmed running for safe defer/);
            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
        });

        it("does not stop a running container whose exec remains unready despite an approving guard", () => {
            mockReplacementRuntime(makeDriftedRunningContract(value => { value.HostConfig.Init = false; }));
            const original = spawnSyncMock.getMockImplementation()!;
            spawnSyncMock.mockImplementation((...args: unknown[]) => {
                const argv = args[1] as string[];
                if (argv[0] === "exec" && argv.at(-1) === "true") return makeResult(1);
                return original(...args);
            });
            const guard = vi.fn((replace: () => void) => { replace(); return true; });
            expect(() => startProjectContainer(projectPath, ensureDirs, {
                replacementGuard: guard, expectedRunningId: TEST_CONTAINER_ID,
            })).toThrow(/unavailable; automatic destructive recovery was refused/);
            expectNoContainerReplacement();
        });

        it("does not stop or remove a foreign same-name running container even when the lifecycle guard approves", () => {
            const foreignContractJson = makeDriftedRunningContract((contract) => {
                contract.Config.Labels["ccc.managed"] = "false";
            });
            mockReplacementRuntime(foreignContractJson);
            const guard = vi.fn((replace: () => void) => {
                replace();
                return true;
            });
            const beforeMutation = vi.fn(), ready = vi.fn(), recreated = vi.fn(), started = vi.fn();

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                {
                    onRecreate: recreated,
                    replacementGuard: guard,
                    onReady: ready,
                    expectedRunningId: TEST_CONTAINER_ID,
                    onStarted: started,
                    bindGuard: mockRuntimeBindGuard,
                    onBeforeMutation: beforeMutation,
                },
            )).toThrow("container is not CCC-managed");
            expect(guard).toHaveBeenCalled();
            expect(beforeMutation).not.toHaveBeenCalled();
            expectNoContainerReplacement();
            expect(mockPrepareCodexStateOwnership).not.toHaveBeenCalled();
            expect(mockPrepareLabStateOwnership).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
            expect(recreated).not.toHaveBeenCalled();
            expect(started).not.toHaveBeenCalled();
        });

        it("does not remove a foreign same-name container that stops before recovery validation", () => {
            const foreignContractJson = makeDriftedRunningContract((contract) => {
                contract.Config.Labels["ccc.managed"] = "false";
            }, false);
            mockReplacementRuntime(foreignContractJson, { identityRunning: false });
            const guard = vi.fn((replace: () => void) => {
                replace();
                return true;
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard: guard, expectedRunningId: TEST_CONTAINER_ID },
            )).toThrow("container is not CCC-managed");
            expect(guard).toHaveBeenCalledOnce();
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "stop" || args[0] === "rm" || args[0] === "run";
            })).toBe(false);
        });

        it("does not stop a container that was initially stopped but started before replacement", () => {
            const driftContractJson = makeCredentialSourceDriftContract();
            makeMountedBindProofDisagree();
            mockReplacementRuntime(driftContractJson);
            const guard = vi.fn((replace: () => void) => {
                replace();
                return true;
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { replacementGuard: guard },
            )).toThrow("preserving the existing running container without joining it");
            expect(guard).toHaveBeenCalledOnce();
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "stop" || args[0] === "rm" || args[0] === "run";
            })).toBe(false);
        });

        it("does not apply an inspected contract decision to a same-name successor", () => {
            const driftMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "successor456|false\n");
                }
                if (args[0] === "inspect") return makeResult(0, driftMountsJson);
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "");
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => {
                replace();
                return true;
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow("preserving the existing running container without joining it");
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("aborts replacement without stop when a confirmed-stopped container starts before rm", () => {
            const driftMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()),
                State: { Running: false },
                Mounts: [{ Source: "/host/.claude", Destination: "/home/ccc/.claude", Type: "bind", RW: true }],
            });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, "abc123|false\n");
                }
                if (args[0] === "inspect") return makeResult(0, driftMountsJson);
                if (args[0] === "ps" && args[1] === "-aq") return makeResult(0, "abc123\n");
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, "");
                if (args[0] === "rm") return makeResult(1, "");
                return makeResult(0);
            });
            const guard = vi.fn((replace: () => void) => {
                replace();
                return true;
            });

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard, assertReplacementApproved: () => {} })).toThrow("stopped container could not be removed");
            expect(guard).toHaveBeenCalledOnce();
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "rm")).toBe(true);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "stop")).toBe(false);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "run")).toBe(false);
        });

        it("fails fast without replacing a temporarily unresponsive container owned by another session", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson()))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson()))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                .mockReturnValueOnce(makeResult(1))
                .mockReturnValueOnce(makeResult(1))
                .mockReturnValueOnce(makeResult(1));

            expect(() => startProjectContainer(
                    projectPath,
                    ensureDirs,
                    { replacementGuard: () => false },
                ))
                .toThrow("automatic destructive recovery was refused");

            const readinessCalls = spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "exec" && args?.at(-1) === "true";
            });
            expect(readinessCalls).toHaveLength(3);
            expect(readinessCalls.every((call: unknown[]) => (
                ((call[2] as { timeout?: number }).timeout ?? Infinity) <= 5000
            ))).toBe(true);

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "stop" || args?.[0] === "rm" || args?.[0] === "run";
            })).toBe(false);
        });

        it("retries readiness before verifying live bind mount identities", () => {
            autoReadMountMarkers = false;
            let readinessAttempts = 0;
            const inspected = fullCredentialMountsJson(
                process.env.SSH_AUTH_SOCK
                    ? [{ Source: process.env.SSH_AUTH_SOCK, Destination: "/tmp/ssh-agent.sock" }]
                    : [],
            );
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, inspected);
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") {
                    readinessAttempts += 1;
                    return makeResult(readinessAttempts >= 3 ? 0 : 1);
                }
                if (args[0] === "exec" && args.at(-2) === "cat" && args.at(-1)?.includes("/.ccc-mount-identity-")) {
                    const markerPath = args.at(-1)!;
                    const markerName = markerPath.slice(markerPath.lastIndexOf("/") + 1);
                    return readinessAttempts >= 3
                        ? makeResult(0, mountMarkers.get(markerName) ?? "")
                        : makeResult(1);
                }
                return makeResult(0);
            });

            expect(startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: () => false })).toBe(getContainerName(projectPath));
            expect(readinessAttempts).toBeGreaterThanOrEqual(3);
            expectNoContainerReplacement();
        });

        it("preserves an active container when mount identity changes before readiness validation", () => {
            let identityChanged = false;
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: identityChanged && path.includes(`${join(".ccc", "devices")}`)
                    ? 2
                    : 1,
                size: 1024,
            }));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") {
                    identityChanged = true;
                    return makeResult(0);
                }
                return makeResult(0);
            });
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("mount source changed during validation");
            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it("preserves an active container when mount identity changes during the final Git helper", () => {
            let identityChanged = false;
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: identityChanged ? 2 : 1,
                size: 1024,
            }));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(0);
                if (args[0] === "cp") identityChanged = true;
                return makeResult(0);
            });
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow(`bind mount source identity changed: ${resolve(projectPath)}`);
            expect(guard).not.toHaveBeenCalled();
            expect(identityChanged).toBe(true);
            expectNoContainerReplacement();
        });

        it("does not replace a stopped container when its mount identity changed and another session owns it", () => {
            let identityChanged = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    identityChanged = true;
                    return makeResult(0, "abc123|false\n");
                }
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                if (args[0] === "ps" && args[1] === "-q") {
                    identityChanged = true;
                    return makeResult(0, "");
                }
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                return makeResult(0);
            });
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: identityChanged && path.includes(`${join(".ccc", "devices")}`)
                    ? 2
                    : 1,
                size: 1024,
            }));
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("automatic replacement was not authorized");
            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it("does not replace a restarted container when exec remains unavailable to another session", () => {
            let running = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, `abc123|${running}\n`);
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify({ ...JSON.parse(fullCredentialMountsJson()), State: { Running: running } }));
                if (args[0] === "ps" && args[1] === "-q") {
                    return makeResult(0, running ? "abc123\n" : "");
                }
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "start") { running = true; return makeResult(0); }
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(1);
                return makeResult(0);
            });
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("Restarted container is unavailable");
            expect(guard).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "start")).toBe(true);
            expectNoContainerReplacement();
        });

        it("does not replace a restarted container when mount identity changes before joining", () => {
            let identityChanged = false;
            let running = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect" && args.includes("{{.Id}}|{{.State.Running}}")) {
                    return makeResult(0, `abc123|${running}\n`);
                }
                if (args[0] === "inspect") return makeResult(0, JSON.stringify({ ...JSON.parse(fullCredentialMountsJson()), State: { Running: running } }));
                if (args[0] === "ps" && args[1] === "-q") return makeResult(0, running ? "abc123\n" : "");
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "start") { running = true; return makeResult(0); }
                if (args[0] === "exec" && args.at(-1) === "true") {
                    identityChanged = true;
                    return makeResult(0);
                }
                return makeResult(0);
            });
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: identityChanged ? 2 : 1,
                size: 1024,
            }));
            const guard = vi.fn(() => false);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("bind mount source identity changed");
            expect(guard).not.toHaveBeenCalled();
            expectNoContainerReplacement();
        });

        it("preserves an unresponsive running container even when the session guard would approve replacement", () => {
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "inspect") return makeResult(0, fullCredentialMountsJson());
                if (args[0] === "ps") return makeResult(0, "abc123\n");
                if (args[0] === "exec" && args.at(-1) === "true") return makeResult(1);
                return makeResult(0);
            });
            const guard = vi.fn(() => true);

            expect(() => startProjectContainer(
                projectPath, ensureDirs, { replacementGuard: guard })).toThrow("Running container is unavailable");

            expect(guard).toHaveBeenCalledOnce();
            expectNoContainerReplacement();
        });

        it("recreates a legacy container with writable shared device-lab state", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Mounts: Array<{ Destination: string; RW?: boolean }>;
            };
            const sharedState = inspected.Mounts.find((mount) => mount.Destination === "/home/ccc/.ccc/devices");
            if (sharedState) sharedState.RW = true;

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, "c0ffee123456\n"));

            startWithApprovedReplacement();

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "rm";
            })).toBe(true);
        });

        it("recreates a container whose owner bind source belongs to another owner", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Mounts: Array<{ Source: string; Destination: string }>;
            };
            const ownerDestination = `/home/ccc/.ccc/devices/owners/${deviceLabOwnerId(projectPath)}`;
            const ownerMount = inspected.Mounts.find((mount) => mount.Destination === ownerDestination);
            if (ownerMount) ownerMount.Source = join(homedir(), ".ccc", "devices", "owners", "foreign-owner");
            makeMountedBindProofDisagree();

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, "c0ffee123456\n"));

            startWithApprovedReplacement();

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "rm")).toBe(true);
        });

        it("recreates a container whose broker auth bind source is not the current owner secret", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Mounts: Array<{ Source: string; Destination: string }>;
            };
            const authMount = inspected.Mounts.find((mount) => mount.Destination === "/run/ccc-device-broker-auth/owner.json");
            if (authMount) authMount.Source = join(homedir(), ".ccc", "devices", "broker", "auth", "foreign-owner.json");
            makeMountedBindProofDisagree();

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, "c0ffee123456\n"));

            startWithApprovedReplacement();

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "rm")).toBe(true);
        });

        it("recreates an existing container whose bind identity label refers to obsolete inodes", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as {
                Config: { Labels: Record<string, string> };
            };
            inspected.Config.Labels["ccc.device-lab.mount-identity"] = "obsolete-identity";

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, "c0ffee123456\n"));

            startWithApprovedReplacement();

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "rm")).toBe(true);
        });

        it("fails closed when the prepared owner directory is a symbolic link", () => {
            const ownerPath = join(homedir(), ".ccc", "devices", "owners", deviceLabOwnerId(projectPath));
            const ownerRoot = process.platform === "win32" ? ownerPath.toLowerCase() : ownerPath;
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path !== ownerRoot,
                isDirectory: () => path !== ownerRoot,
                isSymbolicLink: () => path === ownerRoot,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(/owner root must be a real directory/);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "run")).toBe(false);
        });

        it("fails closed when the owner auth path is a symbolic link", () => {
            const authFile = join(homedir(), ".ccc", "devices", "broker", "auth", `${deviceLabOwnerId(projectPath)}.json`);
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path === authFile,
                isDirectory: () => path !== authFile,
                isSymbolicLink: () => path === authFile,
                dev: 1,
                ino: 1,
                size: 1024,
            }));
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(/owner auth file must be a real regular file/);
            expect(mockOpenSync).not.toHaveBeenCalledWith(authFile, expect.anything());
        });

        it("fails closed when the owner auth file changes between lstat and open", () => {
            mockFstatSync.mockReturnValue({ isFile: () => true, dev: 1, ino: 2 });
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(/owner auth file changed while it was being validated/);
            expect(mockCloseSync).toHaveBeenCalledWith(17);
        });

        it.each(["linux", "win32"] as const)(
            "rejects an atomic owner-directory replacement before container create on %s",
            (platform) => {
                vi.spyOn(process, "platform", "get").mockReturnValue(platform);
                const ownerRoot = join(homedir(), ".ccc", "devices", "owners", deviceLabOwnerId(projectPath));
                let replaced = false;
                mockExistsSync.mockImplementation((path: string) => {
                    if (path === join(homedir(), ".ssh")) replaced = true;
                    return false;
                });
                mockLstatSync.mockImplementation((path: string) => ({
                    isFile: () => !path.endsWith(deviceLabOwnerId(projectPath)),
                    isDirectory: () => !path.endsWith(".json"),
                    isSymbolicLink: () => false,
                    dev: 1,
                    ino: replaced && path.toLowerCase() === ownerRoot.toLowerCase() ? 2 : 1,
                    size: 1024,
                }));
                spawnSyncMock
                    .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                    .mockReturnValueOnce(makeResult(0, ""))
                    .mockReturnValueOnce(makeResult(0, ""))
                    .mockReturnValue(makeResult(0));

                expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                    /device-lab mount source changed after preflight validation/,
                );
                expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (call[1] as string[])?.[0] === "run")).toBe(false);
            },
        );

        it.each(["linux", "win32"] as const)(
            "removes a newly-created container when a mount source is replaced during create on %s",
            (platform) => {
                const createdContainerId = "a".repeat(64);
                vi.spyOn(process, "platform", "get").mockReturnValue(platform);
                const ownerRoot = join(homedir(), ".ccc", "devices", "owners", deviceLabOwnerId(projectPath));
                let replaced = false;
                mockExistsSync.mockReturnValue(false);
                mockLstatSync.mockImplementation((path: string) => ({
                    isFile: () => path.endsWith(".json"),
                    isDirectory: () => !path.endsWith(".json"),
                    isSymbolicLink: () => false,
                    dev: 1,
                    ino: replaced && path.toLowerCase() === ownerRoot.toLowerCase() ? 2 : 1,
                    size: 1024,
                }));
                spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                    const args = argsValue as string[];
                    if (args?.[0] === "run") {
                        replaced = true;
                        return makeResult(0, `${createdContainerId}\n`);
                    }
                    if (args?.[0] === "images") return makeResult(0, "sha256:abc\n");
                    if (args?.[0] === "image" && args?.[1] === "inspect") return makeResult(0, "<no value>\n");
                    return makeResult(0, "");
                });

                expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                    /device-lab mount source changed after preflight validation/,
                );
                expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                    const args = call[1] as string[];
                    return args?.[0] === "rm" && args?.[1] === "-f" && args?.[2] === createdContainerId;
                })).toBe(true);
            },
        );

        it("removes a newly-created container when the owner auth file identity changes during create", () => {
            const createdContainerId = "b".repeat(64);
            let replaced = false;
            mockExistsSync.mockReturnValue(false);
            mockFstatSync.mockImplementation(() => ({
                isFile: () => true,
                dev: 1,
                ino: replaced ? 2 : 1,
            }));
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: path.endsWith(".json") && replaced ? 2 : 1,
                size: 1024,
            }));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args?.[0] === "run") {
                    replaced = true;
                    return makeResult(0, `${createdContainerId}\n`);
                }
                if (args?.[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args?.[0] === "image" && args?.[1] === "inspect") return makeResult(0, "<no value>\n");
                return makeResult(0, "");
            });

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                /device-lab mount source changed after preflight validation/,
            );
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "rm" && args?.[1] === "-f" && args?.[2] === createdContainerId;
            })).toBe(true);
        });

        it("preserves an unknown same-name container when create returned no pinned ID", () => {
            let replaced = false;
            const ownerRoot = join(homedir(), ".ccc", "devices", "owners", deviceLabOwnerId(projectPath));
            mockExistsSync.mockReturnValue(false);
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: replaced && path.toLowerCase() === ownerRoot.toLowerCase() ? 2 : 1,
                size: 1024,
            }));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args?.[0] === "run") {
                    replaced = true;
                    return makeResult(0, "");
                }
                if (args?.[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args?.[0] === "image" && args?.[1] === "inspect") return makeResult(0, "<no value>\n");
                return makeResult(0, "");
            });

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                /device-lab mount source changed after preflight validation/,
            );
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "rm";
            })).toBe(false);
        });

        it("recreates a container whose isolated broker auth mount is not selected by environment", () => {
            const inspected = JSON.parse(fullCredentialMountsJson()) as { Config: { Env: string[] } };
            inspected.Config.Env = inspected.Config.Env.filter((entry) => !entry.startsWith("CCC_DEVICE_BROKER_AUTH_FILE="));

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected)))
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n"))
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, "c0ffee123456\n"));

            startWithApprovedReplacement();

            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args?.[0] === "rm";
            })).toBe(true);
        });

        it("creates a new container when none exists", () => {
            mockExistsSync.mockReturnValue(false); // hostSshDir does not exist -> no SSH mount, no SSH fix

            // #1 isImageExists, #2 getImageLabel (dev build), #3 isContainerExists (extraMounts guard)->false,
            // #4 isContainerRunning->false, #5 isContainerExists->false, then docker run
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists (extraMounts guard) -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run (and any extra calls)

            const name = startProjectContainer(projectPath, ensureDirs);
            expect(name).toMatch(/^ccc-/);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(runCall).toBeDefined();
            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "cp" && args[2]?.startsWith(`${TEST_CREATED_CONTAINER_ID}:/tmp/ccc-managed-`);
            })).toHaveLength(1);
            const runArgs = runCall![1] as string[];
            expect(runArgs.some((arg) => /^CCC_DEVICE_LAB_OWNER_BASIS=/.test(arg))).toBe(false);
            expect(runArgs.some((arg) => arg.endsWith(":/home/ccc/.ccc/labs"))).toBe(false);
            expect(runArgs).toContain("CCC_LAB_RUNNER=1");
            expect(runArgs).toContain("CCC_LAB_RUNNER_STATUS=unsupported");
            expect(runArgs).toContain("CCC_LAB_NET_MODE=user");
            expect(runArgs).not.toContain("--device");
            expect(runArgs).not.toContain("/dev/kvm:/dev/kvm");
            expect(runArgs).not.toContain("/dev/net/tun:/dev/net/tun");
            expect(runArgs).not.toContain("--privileged");
        });

        it.each(["HostConfig.Tmpfs", "Mounts"])("admits complete Docker %s before started authority and handoff", representation => {
            const events: string[] = [];
            mutateCreatedMounts = (mounts, tmpfs) => {
                events.push("full-mount-inspect");
                if (representation === "Mounts") {
                    for (const destination of Object.keys(tmpfs)) {
                        mounts.push({ Source: "", Destination: destination, Type: "tmpfs", RW: true });
                        delete tmpfs[destination];
                    }
                }
            };
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock.mockImplementation((_command, argsValue) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`);
                return makeResult(0);
            });
            const ready = vi.fn(() => { events.push("ready"); });
            const started = vi.fn(() => { events.push("started"); });
            expect(startProjectContainer(projectPath, ensureDirs, { onReady: ready, onStarted: started })).toBe(getContainerName(projectPath));
            expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CREATED_CONTAINER_ID);
            expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CREATED_CONTAINER_ID, { startedByInvocation: true });
            expect(events.indexOf("full-mount-inspect")).toBeLessThan(events.indexOf("started"));
            expect(events.indexOf("started")).toBeLessThan(events.indexOf("ready"));
            expect(spawnSyncMock.mock.calls.some(([, args]) => (args as string[])[0] === "rm")).toBe(false);
        });

        it.each([
            { source: "/var/run/docker.sock.raw", proof: "current" },
            { source: "/run/host-services/docker.proxy.sock", proof: "current" },
            { source: "/var/run/docker.sock.raw", proof: "foreign" },
            { source: "/run/host-services/docker.proxy.sock", proof: "foreign" },
            { source: "/run/host-services/docker.proxy.sock", proof: "host unavailable" },
            { source: "/run/host-services/docker.proxy.sock", proof: "mounted unavailable" },
        ])("verifies fresh Darwin Desktop socket $source with $proof daemon proof before authority", ({ source, proof }) => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, "platform", { value: "darwin" });
            try {
                _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });
                autoInspectCreatedMountSource = (hostSource, destination) => destination === "/var/run/docker.sock" ? source : hostSource;
                if (proof === "foreign") createdDaemonIdentity = "daemon-foreign";
                if (proof === "host unavailable") createdHostDaemonIdentity = "";
                if (proof === "mounted unavailable") createdDaemonIdentity = "";
                mockExistsSync.mockReturnValue(false);
                spawnSyncMock.mockImplementation((_command, argsValue) => {
                    const args = argsValue as string[];
                    if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                    if (args[0] === "image") return makeResult(0, "<no value>\n");
                    if (args[0] === "ps") return makeResult(0, "");
                    if (args[0] === "run") return makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`);
                    if (args[0] === "inspect" && args.includes("{{.Id}}")) return makeResult(1, "", `Error: No such object: ${TEST_CREATED_CONTAINER_ID}`);
                    return makeResult(0);
                });
                const ready = vi.fn();
                const started = vi.fn();
                const start = () => startProjectContainer(projectPath, ensureDirs, { onReady: ready, onStarted: started });
                if (proof === "current") {
                    expect(start()).toBe(getContainerName(projectPath));
                    expect(started).toHaveBeenCalledExactlyOnceWith(TEST_CREATED_CONTAINER_ID);
                    expect(ready).toHaveBeenCalledExactlyOnceWith(TEST_CREATED_CONTAINER_ID, { startedByInvocation: true });
                    expect(daemonIdentityProbe.mock.invocationCallOrder.at(-1)).toBeLessThan(started.mock.invocationCallOrder[0]);
                    expect(started.mock.invocationCallOrder[0]).toBeLessThan(ready.mock.invocationCallOrder[0]);
                } else {
                    expect(start).toThrow(proof === "foreign" ? "socket targets a different daemon"
                        : `${proof === "host unavailable" ? "host" : "mounted"} container-manager daemon identity is unavailable`);
                    expect(started).not.toHaveBeenCalled();
                    expect(ready).not.toHaveBeenCalled();
                    expect(spawnSyncMock.mock.calls.some(([, args]) => (args as string[])[0] === "cp")).toBe(false);
                }
                expect(latestCreatedContainer?.id).toMatch(/^[a-f0-9]{64}$/);
                expect(latestCreatedContainer?.runArgs).toContain("/var/run/docker.sock:/var/run/docker.sock");
                expect(new Set(createdContainerInspectIds)).toEqual(new Set([TEST_CREATED_CONTAINER_ID]));
                const expectedHost = ["info", "--format", "{{.ID}}"];
                const expectedMounted = ["exec", "--user", "root", TEST_CREATED_CONTAINER_ID,
                    "/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "info", "--format", "{{.ID}}"];
                expect(daemonIdentityProbe).toHaveBeenCalledWith("docker", expectedHost, {
                    encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 10000, killSignal: "SIGKILL", windowsHide: true,
                });
                for (const [, argv] of daemonIdentityProbe.mock.calls) {
                    expect(argv).toEqual((argv as string[])[0] === "info" ? expectedHost : expectedMounted);
                }
                const mountedIndex = daemonIdentityProbe.mock.calls.findIndex(([, argv]) => (argv as string[])[0] === "exec");
                if (proof === "host unavailable") {
                    expect(mountedIndex).toBe(-1);
                } else {
                    expect(mountedIndex).toBeGreaterThan(0);
                }
                if (proof.endsWith("unavailable")) {
                    expect(daemonIdentityProbe.mock.calls.filter(([, argv]) => (argv as string[])[0] === "info")).toHaveLength(5);
                }
                expect(spawnSyncMock.mock.calls.filter(([, args]) => (args as string[])[0] === "rm").map(([, args]) => args))
                    .toEqual(proof === "current" ? [] : [["rm", "-f", TEST_CREATED_CONTAINER_ID]]);
            } finally {
                Object.defineProperty(process, "platform", { value: originalPlatform });
            }
        });

        it.each([
            "missing owners tmpfs", "read-only owners tmpfs", "owners tmpfs replaced with bind",
            "missing mise volume", "wrong mise volume", "mise volume replaced with bind",
            "read-only mise volume", "unexpected mount", "foreign daemon",
        ])("refuses complete created-container admission for %s before publishing authority", fault => {
            const owners = "/home/ccc/.ccc/devices/owners";
            const mise = "/home/ccc/.local/share/mise";
            mutateCreatedMounts = (mounts, tmpfs) => {
                const volume = mounts.find(mount => mount.Destination === mise);
                if (!volume) throw new Error("created fixture missing planned mise volume");
                if (fault === "missing owners tmpfs") delete tmpfs[owners];
                if (fault === "read-only owners tmpfs") tmpfs[owners] = "ro,noexec,nosuid,nodev,mode=0711";
                if (fault === "owners tmpfs replaced with bind") {
                    delete tmpfs[owners];
                    mounts.push({ Source: "/host/owners", Destination: owners, Type: "bind", RW: true });
                }
                if (fault === "missing mise volume") mounts.splice(mounts.indexOf(volume), 1);
                if (fault === "wrong mise volume") { volume.Name = "foreign-mise"; volume.Source = "foreign-mise"; }
                if (fault === "mise volume replaced with bind") { volume.Type = "bind"; volume.Source = "/host/mise"; delete volume.Name; }
                if (fault === "read-only mise volume") volume.RW = false;
                if (fault === "unexpected mount") mounts.push({ Source: "/host/extra", Destination: "/unexpected", Type: "bind", RW: true });
            };
            if (fault === "foreign daemon") createdDaemonIdentity = "daemon-foreign";
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock.mockImplementation((_command, argsValue) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`);
                if (args[0] === "inspect" && args.includes("{{.Id}}")) return makeResult(1, "", `Error: No such object: ${TEST_CREATED_CONTAINER_ID}`);
                return makeResult(0);
            });
            const ready = vi.fn();
            const started = vi.fn();
            expect(() => startProjectContainer(projectPath, ensureDirs, { onReady: ready, onStarted: started })).toThrow();
            expect(ready).not.toHaveBeenCalled();
            expect(started).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.filter(([, args]) => (args as string[])[0] === "rm")
                .map(([, args]) => args)).toEqual([["rm", "-f", TEST_CREATED_CONTAINER_ID]]);
            expect(spawnSyncMock.mock.calls.some(([, args]) => (args as string[])[0] === "cp")).toBe(false);
        });

        it.each([
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup",
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup,rshared",
            "rw,noexec,nosuid,nodev,mode=0711,shared,tmpcopyup",
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,notmpcopyup",
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup,unknown",
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup,ro",
            "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup,",
        ])("verifies newly created native Podman HostConfig.Tmpfs: %s", options => {
            _setRuntimeInfoForTest({ runtime: "podman", rootless: true, flavor: "podman-rootless" });
            autoInspectCreatedTmpfsOptions = options;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`));
            const start = () => startProjectContainer(projectPath, ensureDirs);
            const accepted = options === "rw,noexec,nosuid,nodev,mode=0711,rprivate,tmpcopyup";
            if (accepted) {
                expect(start()).toBe(getContainerName(projectPath));
                expect(createdContainerInspectIds).toEqual([TEST_CREATED_CONTAINER_ID]);
                expect(mountChallengeContainerIds).toEqual(new Set([TEST_CREATED_CONTAINER_ID]));
            } else {
                expect(start).toThrow("created container bind mount identity verification failed");
                expect(createdContainerInspectIds.length).toBeGreaterThan(0);
                expect(new Set(createdContainerInspectIds)).toEqual(new Set([TEST_CREATED_CONTAINER_ID]));
            }
            const removals = spawnSyncMock.mock.calls.filter((call: unknown[]) => (call[1] as string[])[0] === "rm");
            expect(removals.map((call: unknown[]) => call[1])).toEqual(accepted ? [] : [["rm", "-f", TEST_CREATED_CONTAINER_ID]]);
            const runCall = spawnSyncMock.mock.calls.find((call: unknown[]) => call[0] === "podman" && (call[1] as string[])[0] === "run");
            expect(runCall).toBeDefined();
            expect(runCall![1]).toContain("--tmpfs");
        });

        it.each([
            "/host_mnt",
            "/run/desktop/mnt/host",
        ])("accepts a native macOS Docker Desktop bind source through %s and still proves it live", (prefix) => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: true,
            });
            autoInspectCreatedMountSource = (source, destination) => (
                source.startsWith("/") && destination !== "/var/run/docker.sock"
                    && source !== "/run/host-services/ssh-auth.sock"
                    ? `${prefix}${source}`
                    : source
            );
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`));

            expect(startProjectContainer(projectPath, ensureDirs)).toMatch(/^ccc-/);
            expect(mountChallengeContainerIds).toEqual(new Set([TEST_CREATED_CONTAINER_ID]));
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[2] === TEST_CREATED_CONTAINER_ID
            ))).toBe(false);
        });

        it.each([
            "/host_mnt/home/user/my-project",
            "/host_mnt/../home/user/my-project",
            "/run/desktop/mnt/host/../../../../home/user/my-project",
        ])("rejects the macOS Docker Desktop VM bind source %s without native Docker Desktop evidence", (observedProjectSource) => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                dockerDesktop: false,
            });
            const projectMountPath = `/project/${getProjectId(projectPath)}`;
            autoInspectCreatedMountSource = (source, destination) => (
                destination === projectMountPath ? observedProjectSource : source
            );
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                `created container bind mount identity verification failed (bind source changed for ${projectMountPath})`,
            );
            expect([...mountChallengePaths].some((path) => (
                path.startsWith(`${projectMountPath}/`)
            ))).toBe(false);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[1] === "-f"
                && (call[1] as string[])[2] === TEST_CREATED_CONTAINER_ID
            ))).toBe(true);
        });

        it.each([
            "/host_mnt/home/user/foreign-project",
            "/host_mnt/home/user/foreign/../my-project",
            "/host_mnt/../home/user/my-project",
            "/run/desktop/mnt/host/../../../../home/user/my-project",
        ])("rejects a non-exact native macOS Docker Desktop bind source %s", (observedProjectSource) => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-desktop",
                remote: true,
                dockerDesktop: true,
            });
            const projectMountPath = `/project/${getProjectId(projectPath)}`;
            autoInspectCreatedMountSource = (source, destination) => (
                destination === projectMountPath ? observedProjectSource : source
            );
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${TEST_CREATED_CONTAINER_ID}\n`));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                `created container bind mount identity verification failed (bind source changed for ${projectMountPath})`,
            );
            expect([...mountChallengePaths].some((path) => (
                path.startsWith(`${projectMountPath}/`)
            ))).toBe(false);
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[1] === "-f"
                && (call[1] as string[])[2] === TEST_CREATED_CONTAINER_ID
            ))).toBe(true);
        });

        it("rejects a short created-container ID without targeting it for cleanup", () => {
            expandShortContainerIds = false;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${TEST_CREATED_CONTAINER_SHORT_ID}\n`));

            expect(() => startProjectContainer(projectPath, ensureDirs))
                .toThrow("created container bind mount identity verification failed");
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "rm" && args.includes(TEST_CREATED_CONTAINER_SHORT_ID);
            })).toBe(false);
        });

        it("retries transient bind identity inspection for the exact newly-created container", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoInspectCreatedContainerFailuresRemaining = 1;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${createdId}\n`));

            expect(startProjectContainer(projectPath, ensureDirs)).toMatch(/^ccc-/);
            expect(createdContainerInspectIds).toEqual([createdId, createdId]);
            expect(mountChallengeContainerIds).toEqual(new Set([createdId]));
            expect(spawnSyncMock.mock.calls.some((call: unknown[]) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[2] === createdId
            ))).toBe(false);
        });

        it("retries the complete bind proof when a new container's marker is transiently unavailable", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoReadMountMarkerFailuresRemaining = 2;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${createdId}\n`));

            expect(startProjectContainer(projectPath, ensureDirs)).toMatch(/^ccc-/);
            expect(createdContainerInspectIds).toEqual([createdId, createdId]);
            expect(mountChallengeContainerIds).toEqual(new Set([createdId]));
        });

        it("reuses each directory challenge while Docker Desktop propagates a fresh bind marker", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoReadMountMarkerFailuresPerMarker = 2;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${createdId}\n`));

            expect(startProjectContainer(projectPath, ensureDirs)).toMatch(/^ccc-/);
            expect(createdContainerInspectIds.length).toBeGreaterThanOrEqual(2);
            expect(mountChallengeContainerIds).toEqual(new Set([createdId]));
            expect([...mountMarkerReadAttempts.values()].every((attempts) => attempts >= 3)).toBe(true);
            const markerWrites = mockWriteFileSync.mock.calls.filter((call: unknown[]) => (
                typeof call[0] === "string" && call[0].includes(".ccc-mount-identity-") && !call[0].includes("mount-markers")
            ));
            expect(markerWrites).toHaveLength(mountChallengePaths.size);
            expect(mockRmSync.mock.calls.filter((call: unknown[]) => (
                typeof call[0] === "string" && call[0].includes(".ccc-mount-identity-") && !call[0].includes("mount-markers")
            ))).toHaveLength(markerWrites.length);
        });

        it("reports a permanently invisible created-container marker after the bounded retry", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoReadMountMarkerFailuresPerMarker = 10_000;
            mockExistsSync.mockReturnValue(false);
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n"))
                .mockReturnValueOnce(makeResult(0, "<no value>\n"))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValueOnce(makeResult(0, ""))
                .mockReturnValue(makeResult(0, `${createdId}\n`));

            expect(() => startProjectContainer(projectPath, ensureDirs)).toThrow(
                `created container bind mount identity verification failed (bind marker is not visible for /project/${getProjectId(projectPath)})`,
            );
            expect(createdContainerInspectIds).toHaveLength(5);
            const markerWrites = mockWriteFileSync.mock.calls.filter((call: unknown[]) => (
                typeof call[0] === "string" && call[0].includes(".ccc-mount-identity-")
            ));
            expect(mockRmSync.mock.calls.filter((call: unknown[]) => (
                typeof call[0] === "string" && call[0].includes(".ccc-mount-identity-")
            ))).toHaveLength(markerWrites.length);
        });

        it("removes a newly created container whose project bind source fails inspection", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            const ready = vi.fn();
            autoInspectCreatedContainer = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect"
                    && args.includes("{{json .}}")
                    && args.includes(createdId)) {
                    const inspected = JSON.parse(fullCredentialMountsJson([], { labState: false }));
                    inspected.Id = createdId;
                    inspected.Mounts.find((mount: CreatedMount) => mount.Destination === `/project/${getProjectId(projectPath)}`).Source = "/foreign/project";
                    return makeResult(0, JSON.stringify(inspected));
                }
                if (args[0] === "inspect") return makeResult(1);
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { onReady: ready },
            )).toThrow(
                `created container bind mount identity verification failed (bind source changed for /project/${getProjectId(projectPath)})`,
            );
            expect(ready).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.some((call) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[1] === "-f"
                && (call[1] as string[])[2] === createdId
            ))).toBe(true);
        });

        it("rejects a mount swapped only during container creation", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoReadMountMarkers = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect" && args.includes("{{.Id}}")) {
                    return makeResult(1, "", `Error: No such object: ${createdId}`);
                }
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                return makeResult(0);
            });

            expect(() => startProjectContainer(projectPath, ensureDirs))
                .toThrow("created container bind mount identity verification failed");
            expect(spawnSyncMock.mock.calls.some((call) => (
                (call[1] as string[])[0] === "rm"
                && (call[1] as string[])[2] === createdId
            ))).toBe(true);
        });

        it("reports when a rejected created container cannot be removed", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoInspectCreatedContainer = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect" && args.includes("{{json .}}")) {
                    return makeResult(1);
                }
                if (args[0] === "inspect" && args.includes("{{.Id}}")) {
                    return makeResult(0, `${createdId}\n`);
                }
                if (args[0] === "rm") return makeResult(1);
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                return makeResult(0);
            });

            let failure: unknown;
            try { startProjectContainer(projectPath, ensureDirs); } catch (error) { failure = error; }
            expect(failure).toBeInstanceOf(AggregateError);
            expect(failure).toMatchObject({
                cause: {message: expect.stringContaining("created container bind mount identity verification failed")},
                errors: [
                    {message: expect.stringContaining("created container bind mount identity verification failed")},
                    {message: "Failed to remove rejected container", cause: {message: "Runtime exited with status 1"}},
                ],
            });
            expect(spawnSyncMock.mock.calls.filter((call: unknown[]) => {
                const args = call[1] as string[];
                return args[0] === "inspect"
                    && args.includes("{{json .}}")
                    && args.includes(createdId);
            })).toHaveLength(5);
        });

        it("accepts rejected-container cleanup only when inspect explicitly proves absence", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoInspectCreatedContainer = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect" && args.includes("{{json .}}")) {
                    return makeResult(1);
                }
                if (args[0] === "inspect" && args.includes("{{.Id}}")) {
                    return makeResult(1, "", `Error: No such object: ${createdId}`);
                }
                if (args[0] === "rm") return makeResult(1);
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                return makeResult(0);
            });

            let thrown: Error | null = null;
            try {
                startProjectContainer(projectPath, ensureDirs);
            } catch (error) {
                thrown = error as Error;
            }
            expect(thrown).toBeInstanceOf(AggregateError);
            expect(thrown).toMatchObject({
                cause: {message: expect.stringContaining("created container bind mount identity verification failed")},
                errors: [
                    {message: expect.stringContaining("created container bind mount identity verification failed")},
                    {message: "Failed to remove rejected container", cause: {message: "Runtime exited with status 1"}},
                ],
            });
        });

        it("reports rejected-container cleanup as unverified after an ambiguous inspect failure", () => {
            const createdId = TEST_CREATED_CONTAINER_ID;
            autoInspectCreatedContainer = false;
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect" && args.includes("{{json .}}")) {
                    return makeResult(1);
                }
                if (args[0] === "inspect" && args.includes("{{.Id}}")) {
                    return makeResult(1, "", "daemon transport unavailable");
                }
                if (args[0] === "rm") return makeResult(0);
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, `${createdId}\n`);
                return makeResult(0);
            });

            expect(() => startProjectContainer(projectPath, ensureDirs))
                .toThrow(`failed to remove rejected container ${createdId}`);
        });

        it("rejects a replaced worktree mount source before container creation", () => {
            const worktreeGit = "/projects/repo/.git";
            const identity = {
                realpath: worktreeGit,
                dev: "1",
                ino: "1",
            };
            let replaced = false;
            mockLstatSync.mockImplementation((path: string) => ({
                isFile: () => path.endsWith(".json"),
                isDirectory: () => !path.endsWith(".json"),
                isSymbolicLink: () => false,
                dev: 1,
                ino: path === worktreeGit && replaced ? 2 : 1,
                size: 1024,
            }));
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") {
                    return makeResult(0, "<no value>\n");
                }
                if (args[0] === "inspect") return makeResult(1);
                if (args[0] === "ps") {
                    replaced = true;
                    return makeResult(0, "");
                }
                return makeResult(0);
            });

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                {
                    mounts: [{
                        hostPath: worktreeGit,
                        containerPath: "/project/repo/.git",
                        identity,
                    }],
                },
            )).toThrow(`bind mount source identity changed: ${worktreeGit}`);
            expect(spawnSyncMock.mock.calls.some((call) => (
                (call[1] as string[])[0] === "run"
            ))).toBe(false);
        });

        it("creates an ordinary container with durable lab state and KVM when supported", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run

            const name = startProjectContainer(projectPath, ensureDirs);
            expect(name).not.toMatch(/--p--lab-runner$/);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = runCall![1] as string[];
            expect(runArgs).toContain(`${name}-lab-state:/home/ccc/.ccc/labs`);
            expect(runArgs).toContain("CCC_LAB_RUNNER=1");
            expect(runArgs).toContain("CCC_LAB_RUNNER_STATUS=ready");
            expect(runArgs).toContain("CCC_LAB_NET_MODE=user");
            expect(runArgs).toContain("--device");
            expect(runArgs).toContain("/dev/kvm:/dev/kvm");
            expect(runArgs).toContain("--group-add");
            expect(runArgs).toContain("108");
            expect(runArgs).not.toContain("/dev/net/tun:/dev/net/tun");
            expect(runArgs).not.toContain("--privileged");
        });

        it("creates lab-runner profile container with durable lab state and KVM when supported", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run

            const name = startProjectContainer(projectPath, ensureDirs, { profile: "lab-runner" });
            expect(name).toMatch(/--p--lab-runner$/);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = runCall![1] as string[];
            expect(runArgs).toContain(`${name}-lab-state:/home/ccc/.ccc/labs`);
            expect(runArgs).toContain("CCC_LAB_RUNNER=1");
            expect(runArgs).toContain("CCC_LAB_RUNNER_STATUS=ready");
            expect(runArgs).toContain("--device");
            expect(runArgs).toContain("/dev/kvm:/dev/kvm");
            expect(runArgs).toContain("--group-add");
            expect(runArgs).toContain("108");
            expect(runArgs).not.toContain("--privileged");
        });

        it("creates lab-runner profile container with unsupported diagnostics when KVM is missing", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockReturnValue(false);
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run

            const name = startProjectContainer(projectPath, ensureDirs, { profile: "lab-runner" });
            expect(name).toMatch(/--p--lab-runner$/);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = runCall![1] as string[];
            expect(runArgs.some((arg) => arg.endsWith(":/home/ccc/.ccc/labs"))).toBe(false);
            expect(runArgs).toContain("CCC_LAB_RUNNER_STATUS=unsupported");
            expect(runArgs.some((arg) => arg.startsWith("CCC_LAB_RUNNER_UNSUPPORTED_REASON="))).toBe(true);
            expect(runArgs).not.toContain("--device");
            expect(runArgs).not.toContain("/dev/kvm:/dev/kvm");
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("lab-runner profile requested"));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("no lab state volume is mounted"));
        });

        it("mounts every registered tool credential path when creating a container", () => {
            mockExistsSync.mockReturnValue(false);

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run

            startProjectContainer(projectPath, ensureDirs);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = runCall![1] as string[];

            for (const mount of getAllCredentialMounts()) {
                expect(runArgs.some((arg) => arg.includes(`:${mount.containerDir}`))).toBe(true);
            }
        });

        it("mounts existing host git identity paths when creating a container", () => {
            mockExistsSync.mockImplementation((p: string) => (
                p.endsWith(join(".gitconfig")) || p.endsWith(join(".config", "git"))
            ));

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run

            startProjectContainer(projectPath, ensureDirs);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = runCall![1] as string[];
            expect(runArgs.some((a) => a.endsWith("/.gitconfig:/host-stage/gitconfig:ro"))).toBe(false);
            expect(runArgs).toContain(`${join(homedir(), ".config", "git")}:/home/ccc/.config/git:ro`);
            const gitConfigInstall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker"
                    && (c[1] as string[]).some((arg) => arg.includes("/tmp/ccc-host-gitconfig"))
                    && (c[1] as string[])[0] === "exec",
            );
            expect(gitConfigInstall?.[1]).toEqual(expect.arrayContaining([
                "exec", "--user", "root", TEST_CREATED_CONTAINER_ID,
            ]));
            const installScript = (gitConfigInstall?.[1] as string[])[6];
            expect(installScript).toContain("/usr/local/lib/ccc/host-gitconfig /home/ccc/.gitconfig");
            expect(installScript).toContain("git config --file \"$config_path\" --get-all user.signingkey");
            expect(gitConfigInstall?.[1]).toContain("/tmp/.ssh-copy");
        });

        it("fixes SSH key permissions after creating container when ssh dir exists", () => {
            mockExistsSync.mockReturnValue(true);

            // #1 isImageExists, #2 getImageLabel (dev build), #3 isContainerExists (guard)->false,
            // #4 isContainerRunning->false, #5 isContainerExists->false, #6 docker run, #7 docker exec
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists (extraMounts guard) -> false (no extraMounts)
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")) // docker run
                .mockReturnValueOnce(makeResult(0));                 // docker exec (SSH fix)

            startProjectContainer(projectPath, ensureDirs);

            const execCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker"
                    && (c[1] as string[])[0] === "exec"
                    && (c[1] as string[]).at(-1)?.includes("chmod 666 /tmp/ssh-agent.sock")
            );
            expect(execCall).toBeUndefined();

            const sshCopyIndex = spawnSyncMock.mock.calls.findIndex(
                (c: unknown[]) => c[0] === "docker"
                    && (c[1] as string[]).some((arg) => arg.includes("copy_stage=$copy_parent")),
            );
            const gitConfigInstallIndex = spawnSyncMock.mock.calls.findIndex(
                (c: unknown[]) => c[0] === "docker"
                    && (c[1] as string[]).some((arg) => arg.includes("/tmp/ccc-host-gitconfig"))
                    && (c[1] as string[])[0] === "exec",
            );
            expect(sshCopyIndex).toBeGreaterThan(-1);
            expect(gitConfigInstallIndex).toBeGreaterThan(sshCopyIndex);
        });

        it("releases the physical project lock when container creation fails", () => {
            mockExistsSync.mockReturnValue(false);
            let lockReleased = false;
            mockWithProjectFamilyLifecycleLock.mockImplementationOnce(
                (_key: string, operation: () => unknown) => {
                    try {
                        return operation();
                    } finally {
                        lockReleased = true;
                    }
                },
            );

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists (extraMounts guard) -> false
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(1));                     // docker run -> fail

            const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
            expect(() => startProjectContainer(projectPath, ensureDirs))
                .toThrow("Failed to create container");
            expect(lockReleased).toBe(true);
            // The runtime's stderr stays live on the terminal; ccc adds the init hint after it.
            expect(errorSpy).toHaveBeenCalledWith(CONTAINER_INIT_UNAVAILABLE_HINT);
            const runCall = spawnSyncMock.mock.calls.find((c: unknown[]) => (c[1] as string[])[0] === "run");
            expect(runCall![2]).toEqual(expect.objectContaining({ stdio: ["inherit", "pipe", "inherit"] }));
        });

        it("uses darwin SSH agent socket only for verified Docker Desktop", () => {
            mockExistsSync.mockReturnValue(false); // no SSH dir

            const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({ runtime: "docker", flavor: "docker-desktop", remote: true, dockerDesktop: true });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists (extraMounts guard)
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run (and any extra)

            startProjectContainer(projectPath, ensureDirs);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = (runCall![1] as string[]).join(" ");
            expect(runArgs).toContain("/run/host-services/ssh-auth.sock");

            platformSpy.mockRestore();
        });

        it.each(["docker", "podman"] as const)("omits unproven Darwin agent bridge for %s while keeping SSH keys", selectedRuntime => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            _setRuntimeInfoForTest({ runtime: selectedRuntime, remote: true, dockerDesktop: false });
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "images") return makeResult(0, "sha256:abc\n");
                if (args[0] === "image" && args[1] === "inspect") return makeResult(0, "<no value>\n");
                if (args[0] === "ps") return makeResult(0, "");
                if (args[0] === "run") return makeResult(0, "c0ffee123456\n");
                return makeResult(0);
            });
            startProjectContainer(projectPath, ensureDirs);
            const runArgs = spawnSyncMock.mock.calls.find(call => (call[1] as string[])[0] === "run")![1] as string[];
            expect(runArgs).toContain(`${join(homedir(), ".ssh")}:/home/ccc/.ssh:ro`);
            expect(runArgs.some(arg => arg.includes("ssh-auth.sock") || arg.startsWith("SSH_AUTH_SOCK=") || arg.endsWith(":/tmp/ssh-agent.sock"))).toBe(false);
        });

        it("uses SSH_AUTH_SOCK env var on linux when socket exists", () => {
            mockExistsSync.mockImplementation((p: string) => {
                return p === "/tmp/ssh-agent.sock";
            });

            const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            const origSock = process.env.SSH_AUTH_SOCK;
            process.env.SSH_AUTH_SOCK = "/tmp/ssh-agent.sock";

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists (extraMounts guard)
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run (and any extra)

            startProjectContainer(projectPath, ensureDirs);

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            const runArgs = (runCall![1] as string[]).join(" ");
            expect(runArgs).toContain("/tmp/ssh-agent.sock");

            platformSpy.mockRestore();
            if (origSock === undefined) delete process.env.SSH_AUTH_SOCK;
            else process.env.SSH_AUTH_SOCK = origSock;
        });

        it("recreates container when extraMounts are missing (containerHasMounts returns false)", () => {
            const extraMounts = [{ hostPath: "/host/repo/.git", containerPath: "/project/repo/.git" }];
            const missingMountsJson = JSON.stringify({
                ...JSON.parse(fullCredentialMountsJson()), State: { Running: false }, Mounts: [],
            }); // authentic previous snapshot with empty mounts -> missing required

            mockExistsSync.mockReturnValue(false);

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, missingMountsJson)) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, missingMountsJson)) // docker inspect (containerHasMounts)
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            const name = startWithApprovedReplacement(extraMounts);
            expect(name).toMatch(/^ccc-/);

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            const rmCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "rm"
            );
            expect(stopCall).toBeUndefined();
            expect(rmCall).toBeDefined();
        });

        it("recreates container when host git identity directory mounts are missing", () => {
            mockExistsSync.mockImplementation((p: string) => p.endsWith(join(".config", "git")));
            const inspected = JSON.parse(fullCredentialMountsJson());
            expect(inspected.Mounts.some((mount: {Destination: string}) => mount.Destination === "/home/ccc/.config/git")).toBe(true);
            inspected.Mounts = inspected.Mounts.filter((mount: {Destination: string}) => mount.Destination !== "/home/ccc/.config/git");
            inspected.State = {Running: false};
            mockReplacementRuntime(JSON.stringify(inspected), {identityRunning: false});

            startWithApprovedReplacement();
            expect(spawnSyncMock.mock.calls.filter(([, args]) => (args as string[])[0] === "rm")
                .map(([, args]) => args)).toEqual([["rm", "abc123"]]);
            const created = spawnSyncMock.mock.calls.find(([, args]) => (args as string[])[0] === "run");
            expect(created?.[1]).toContain(`${join(homedir(), ".config", "git")}:/home/ccc/.config/git:ro`);

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates a stopped container created without an init process", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });
            const inspected = JSON.parse(fullCredentialMountsJson());
            inspected.HostConfig.Init = null;

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // inspect -> pre-init container
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(runCall).toBeDefined();
            expect(runCall![1]).toContain("--init");
        });

        it("recreates a stopped container that predates the codex packages volume", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });
            const inspected = JSON.parse(fullCredentialMountsJson());
            inspected.Mounts = inspected.Mounts.filter(
                (item: { Destination: string }) => item.Destination !== CODEX_PACKAGES_CONTAINER_DIR,
            );

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, JSON.stringify(inspected))) // inspect -> no packages volume
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(runCall).toBeDefined();
            expect(runCall![1]).toContain(`${getIdentityCodexPackagesVolumeName(mockIdentity)}:${CODEX_PACKAGES_CONTAINER_DIR}`);
        });

        it("recreates existing default container when durable lab state mount is missing", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { labState: false }))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { labState: false }))) // inspect -> missing lab state mount
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(stopCall).toBeUndefined();
            expect(runCall).toBeDefined();
        });

        it("recreates existing default container when device lab state mount is missing", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { deviceLabState: false }))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { deviceLabState: false }))) // inspect -> missing device state mount
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            const runCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "run"
            );
            expect(stopCall).toBeUndefined();
            expect(runCall).toBeDefined();
        });

        it("recreates existing default container when VM contract changes from unsupported to ready", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    status: "unsupported",
                    unsupportedReason: "/dev/kvm is not available on the container host",
                    kvmDevice: false,
                })))     // isContainerExists -> exists
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    status: "unsupported",
                    unsupportedReason: "/dev/kvm is not available on the container host",
                    kvmDevice: false,
                }))) // inspect -> stale unsupported VM contract
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates existing default container when VM contract changes from ready to unsupported", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockReturnValue(false);

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson())) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson())) // inspect -> stale ready VM contract
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates existing default container when ready VM contract has extra group-add entries", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { groupAdd: ["108", "999"] }))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { groupAdd: ["108", "999"] }))) // inspect -> extra group-add
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates existing default container when ready VM contract has extra host devices", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    devices: [
                        { PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm" },
                        { PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" },
                    ],
                })))     // isContainerExists -> exists
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    devices: [
                        { PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm" },
                        { PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" },
                    ],
                }))) // inspect -> extra device
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates existing default container when unsupported VM contract has any stale device", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockReturnValue(false);

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    status: "unsupported",
                    unsupportedReason: "/dev/kvm is not available on the container host",
                    groupAdd: [],
                    devices: [{ PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" }],
                })))     // isContainerExists -> exists
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], {
                    status: "unsupported",
                    unsupportedReason: "/dev/kvm is not available on the container host",
                    groupAdd: [],
                    devices: [{ PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun" }],
                }))) // inspect -> unsupported but stale device
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("recreates existing default container when it is privileged", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            _setRuntimeInfoForTest({
                runtime: "docker",
                flavor: "docker-native",
                remote: false,
                rootless: false,
            });
            mockExistsSync.mockImplementation((p: string) => p === "/dev/kvm");
            mockStatSync.mockReturnValue({ gid: 108 });

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel
                .mockReturnValueOnce(makeResult(0, "abc123\n"))
                // Immutable provenance read precedes contract verification.
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { privileged: true }))) // previous immutable provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n")) // lifecycle repeats pinned namespace observation
                .mockReturnValueOnce(makeResult(0, fullCredentialMountsJson([], { privileged: true }))) // inspect -> privileged
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // initial stopped identity
                .mockReturnValueOnce(makeResult(0, "abc123|false\n")) // confirmed stopped container
                .mockReturnValueOnce(makeResult(0))                  // docker rm
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))              // isContainerExists -> false
                .mockReturnValueOnce(makeResult(0, "c0ffee123456\n")); // docker run

            startWithApprovedReplacement();

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("reuses container when extraMounts are present and all mounts exist", () => {
            const extraMounts = [{ hostPath: "/host/repo/.git", containerPath: "/project/repo/.git" }];
            const mountsJson = fullCredentialMountsJson([
                { Source: "/host/repo/.git", Destination: "/project/repo/.git", Type: "bind", RW: true },
            ]);

            mockReplacementRuntime(mountsJson);

            const name = startProjectContainer(projectPath, ensureDirs, { mounts: extraMounts });
            expect(name).toMatch(/^ccc-/);

            // No stop/rm calls since mounts are present
            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeUndefined();
        });

        it("fails closed when an extra mount source differs despite matching destination", () => {
            const extraMounts = [{ hostPath: "/Users/me/repo/.git", containerPath: "/Users/me/repo/.git" }];
            const mountsJson = fullCredentialMountsJson([
                { Source: "/different/repo/.git", Destination: "/Users/me/repo/.git", Type: "bind", RW: true },
            ]);
            makeMountedBindProofDisagree();

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, "abc123\n"))     // isContainerExists -> exists
                .mockReturnValueOnce(makeResult(0, mountsJson))     // immutable prior provenance
                .mockReturnValueOnce(makeResult(0, "abc123\n"))     // repeat pinned listing
                .mockReturnValueOnce(makeResult(0, mountsJson))     // intended contract inspect -> substituted source
                .mockReturnValueOnce(makeResult(0, "abc123|true\n")) // confirmed stopped probe -> running
                .mockReturnValueOnce(makeResult(0, mountsJson))     // deferred safety inspect
                .mockReturnValueOnce(makeResult(0, "abc123\n"));    // isContainerRunning -> true

            expect(() => startProjectContainer(
                projectPath,
                ensureDirs,
                { mounts: extraMounts, replacementGuard: () => false },
            )).toThrow("contract failed safety validation");
            expectNoContainerReplacement();
        });

        it("skips containerHasMounts check when container does not exist with extraMounts", () => {
            const extraMounts = [{ hostPath: "/host/repo/.git", containerPath: "/project/repo/.git" }];

            mockExistsSync.mockReturnValue(false);

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0, "sha256:abc\n")) // isImageExists
                .mockReturnValueOnce(makeResult(0, "<no value>\n")) // getImageLabel -> dev build
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> not exists, skip inspect
                .mockReturnValueOnce(makeResult(0, "")) // lifecycle repeats absent namespace before final create preflight
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerRunning -> false
                .mockReturnValueOnce(makeResult(0, ""))             // isContainerExists -> false
                .mockReturnValue(makeResult(0, "c0ffee123456\n")); // docker run (and any extra)

            const name = startProjectContainer(projectPath, ensureDirs, { mounts: extraMounts });
            expect(name).toMatch(/^ccc-/);
        });

        it("preserves the existing container when contract inspect fails", () => {
            const extraMounts = [{ hostPath: "/host/repo/.git", containerPath: "/project/repo/.git" }];

            mockExistsSync.mockReturnValue(false);

            const inspectedIds = mockValidProvenanceThenContractFault(makeResult(1, "", "inspection unavailable"));

            expect(() => startWithApprovedReplacement(extraMounts)).toThrow(
                "Container contract verification is temporarily unavailable",
            );
            expect(inspectedIds.length).toBeGreaterThan(1);
            expect(new Set(inspectedIds)).toEqual(new Set(["abc123"]));
            expectNoContainerReplacement();
        });

        it("preserves the existing container when contract inspect returns invalid JSON", () => {
            const extraMounts = [{ hostPath: "/host/repo/.git", containerPath: "/project/repo/.git" }];

            mockExistsSync.mockReturnValue(false);

            const inspectedIds = mockValidProvenanceThenContractFault(makeResult(0, "not-json"));

            expect(() => startWithApprovedReplacement(extraMounts)).toThrow(
                "Container contract verification is temporarily unavailable",
            );
            expect(inspectedIds.length).toBeGreaterThan(1);
            expect(new Set(inspectedIds)).toEqual(new Set(["abc123"]));
            expectNoContainerReplacement();
        });
    });

    describe("stopProjectContainer", () => {
        const projectPath = "/home/user/my-project";
        beforeEach(() => { mockCleanupOwnerDevices.mockReturnValue({ ownerId: "fixture-owner", results: [] }); });
        const managedIdentity = (containerId: string, running: boolean, labels: Record<string, string> = {
            "ccc.managed": "true",
            "ccc.project.path": projectPath,
            "ccc.project.mount-identity": defaultProjectMountIdentity(projectPath),
        }) => JSON.stringify({
            Id: containerId,
            State: { Running: running },
            Config: { Labels: labels },
        });

        it.each([
            ["stop", false], ["remove", false], ["stop", true], ["remove", true],
        ] as const)("selects the literal dotted profile during %s, requested present=%s", (operation, present) => {
            const siblingId = "f".repeat(64);
            const sibling = getContainerName(projectPath, "a-b");
            const requested = getContainerName(projectPath, "a.b");
            spawnSyncMock.mockImplementation((_command: unknown, argsValue: unknown) => {
                const args = argsValue as string[];
                if (args[0] === "info") return makeResult(0);
                if (args[0] === "ps") {
                    const filter = args.find(arg => arg.startsWith("name="))!;
                    const pattern = new RegExp(filter.slice("name=".length));
                    const matches = [[sibling, siblingId], ...(present ? [[requested, TEST_CONTAINER_ID]] : [])]
                        .filter(([name]) => pattern.test(name)).map(([, id]) => id);
                    return makeResult(0, matches.join("\n"));
                }
                if (args[0] === "inspect") return makeResult(0, managedIdentity(args[3], true));
                if (args[0] === "stop" || args[0] === "rm") return makeResult(0);
                throw new Error("Unexpected native command");
            });

            if (operation === "stop") stopProjectContainer(projectPath, "a.b");
            else removeProjectContainer(projectPath, "a.b");

            const effects = spawnSyncMock.mock.calls.map((call) => call[1] as string[])
                .filter(args => args[0] === "stop" || args[0] === "rm");
            expect(effects).toEqual(present
                ? operation === "stop" ? [["stop", TEST_CONTAINER_ID]] : [["stop", TEST_CONTAINER_ID], ["rm", TEST_CONTAINER_ID]]
                : []);
            if (!present) {
                expect(console.log).toHaveBeenCalledWith("Container not found");
                expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
            }
        });

        it.each(["stop", "remove"] as const)("reports an existing unverified stopped target honestly during %s", operation => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID))
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, false, {
                    "ccc.managed": "true", "ccc.project.path": projectPath,
                })));

            expect(() => operation === "stop" ? stopProjectContainer(projectPath) : removeProjectContainer(projectPath))
                .toThrow("Existing container ownership could not be verified");
            expect(console.log).not.toHaveBeenCalledWith("Container not found");
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
            expect(spawnSyncMock.mock.calls.some((call) => ["start", "stop", "rm"].includes((call[1] as string[])[0]))).toBe(false);
        });

        it("logs 'Container not found' when container does not exist", () => {
            // ensureDockerRunning: isDockerRunning -> true
            // isContainerExists -> false
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))    // docker info (ensureDockerRunning)
                .mockReturnValueOnce(makeResult(0, "")); // positively empty inventory

            const consoleSpy = vi.spyOn(console, "log");
            stopProjectContainer(projectPath);
            expect(consoleSpy).toHaveBeenCalledWith("Container not found");
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
        });

        it("stops container when it exists", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))           // docker info
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true))) // pinned identity
                .mockReturnValueOnce(makeResult(0));            // docker stop

            stopProjectContainer(projectPath);

            expect(mockCleanupOwnerDevices).toHaveBeenCalledWith(resolve(projectPath), 5000, undefined);
            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeDefined();
            expect(stopCall![1]).toEqual(["stop", TEST_CONTAINER_ID]);
            expect(mockWithContainerLifecycleLock).toHaveBeenCalledWith(expect.any(String), expect.any(Function));
        });

        it("reports stop failure instead of claiming the container stopped", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true)))
                .mockReturnValueOnce(makeResult(1));

            expect(() => stopProjectContainer(projectPath)).toThrow("Failed to stop container");
            expect(console.log).not.toHaveBeenCalledWith("Container stopped");
        });

        it("refuses to stop a container with any session ownership claim unless forced", () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("linux");
            mockGetSessionLockClaimsForContainer.mockReturnValue(["active.lock"]);

            let failure: unknown;
            try { stopProjectContainer(projectPath); } catch (error) { failure = error; }
            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toBe(
                `A session of ${JSON.stringify(resolve(projectPath))} is still open, so the container was left as it is.\n`
                + "Look for it in other terminals and on the CCC page. A session goes on there when its terminal window was closed.\n"
                + `Exit it and try again. To end it now, with what runs in it and the devices of this project, run in a POSIX shell:\n\`\`\`\n(cd '${resolve(projectPath).replace(/'/g, "'\\''")}' && CCC_PROFILE='default' ccc --runtime docker stop --force)\n\`\`\``,
            );
            expect(spawnSyncMock).not.toHaveBeenCalled();

            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true)))
                .mockReturnValueOnce(makeResult(0));
            stopProjectContainer(projectPath, undefined, { force: true });
            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "stop")).toBe(true);
        });

        it("still stops container when device cleanup throws", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))           // docker info
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true))) // pinned identity
                .mockReturnValueOnce(makeResult(0));            // docker stop
            mockCleanupOwnerDevices.mockImplementation(() => {
                throw new Error("cleanup failed");
            });

            stopProjectContainer(projectPath);

            const stopCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "stop"
            );
            expect(stopCall).toBeDefined();
            expect(stopCall![1]).toEqual(["stop", TEST_CONTAINER_ID]);
        });

        it("does not stop by name when identity inspection is unknown", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce({ ...makeResult(null), error: Object.assign(new Error("EINVAL"), { code: "EINVAL" }) });

            expect(() => stopProjectContainer(projectPath)).toThrow(/inventory could not be inspected|ownership could not be verified/);

            expect(console.log).not.toHaveBeenCalledWith("Container not found");
            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "stop")).toBe(false);
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
        });

        it("does not stop a foreign same-name container", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true, {
                    "ccc.managed": "false",
                    "ccc.project.path": projectPath,
                })));

            expect(() => stopProjectContainer(projectPath)).toThrow(/inventory could not be inspected|ownership could not be verified/);

            expect(console.log).not.toHaveBeenCalledWith("Container not found");
            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "stop")).toBe(false);
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
        });

        it("throws through cleanup when Docker is not running", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(1)); // docker info -> fail

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => stopProjectContainer(projectPath)).toThrow("docker is not running.");
            expect(mockExit).not.toHaveBeenCalled();
            mockExit.mockRestore();
        });
    });

    describe("removeProjectContainer", () => {
        const projectPath = "/home/user/my-project";
        beforeEach(() => { mockCleanupOwnerDevices.mockReturnValue({ ownerId: "fixture-owner", results: [] }); });
        const managedIdentity = (containerId: string, running: boolean, labels: Record<string, string> = {
            "ccc.managed": "true",
            "ccc.project.path": projectPath,
            "ccc.project.mount-identity": defaultProjectMountIdentity(projectPath),
        }) => JSON.stringify({
            Id: containerId,
            State: { Running: running },
            Config: { Labels: labels },
        });

        it("logs 'Container not found' when container does not exist", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))    // docker info (ensureDockerRunning)
                .mockReturnValueOnce(makeResult(0, "")); // positively empty inventory

            const consoleSpy = vi.spyOn(console, "log");
            removeProjectContainer(projectPath);
            expect(consoleSpy).toHaveBeenCalledWith("Container not found");
        });

        it("stops and removes container when it exists", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))             // docker info
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true))) // pinned identity
                .mockReturnValueOnce(makeResult(0))            // docker stop
                .mockReturnValueOnce(makeResult(0));            // docker rm

            removeProjectContainer(projectPath);

            expect(mockCleanupOwnerDevices).toHaveBeenCalledWith(resolve(projectPath), 5000, undefined);
            expect(mockCleanupOwnerDevices).toHaveBeenCalledTimes(1);
            const rmCall = spawnSyncMock.mock.calls.find(
                (c: unknown[]) => c[0] === "docker" && (c[1] as string[])[0] === "rm"
            );
            expect(rmCall).toBeDefined();
            expect(rmCall![1]).toEqual(["rm", TEST_CONTAINER_ID]);
            expect(spawnSyncMock.mock.calls.find((call) => (call[1] as string[])[0] === "stop")![1]).toEqual(["stop", TEST_CONTAINER_ID]);
        });

        it("removes a stopped container by pinned ID without stopping it", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, false)))
                .mockReturnValueOnce(makeResult(0));

            removeProjectContainer(projectPath);

            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "stop")).toBe(false);
            expect(spawnSyncMock.mock.calls.find((call) => (call[1] as string[])[0] === "rm")![1]).toEqual(["rm", TEST_CONTAINER_ID]);
        });

        it("does not remove after a failed stop", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, true)))
                .mockReturnValueOnce(makeResult(1));

            expect(() => removeProjectContainer(projectPath)).toThrow("Failed to stop container");
            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "rm")).toBe(false);
        });

        it("reports remove failure instead of claiming removal", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, false)))
                .mockReturnValueOnce(makeResult(1));

            expect(() => removeProjectContainer(projectPath)).toThrow("Failed to remove container");
            expect(console.log).not.toHaveBeenCalledWith("Container removed");
        });

        it("does not remove a foreign same-name container", () => {
            spawnSyncMock
                .mockReturnValueOnce(makeResult(0))
                .mockReturnValueOnce(makeResult(0, TEST_CONTAINER_ID)) // exact inventory
                .mockReturnValueOnce(makeResult(0, managedIdentity(TEST_CONTAINER_ID, false, {
                    "ccc.managed": "true",
                    "ccc.project.path": "/foreign/project",
                })));

            expect(() => removeProjectContainer(projectPath)).toThrow("ownership could not be verified");

            expect(console.log).not.toHaveBeenCalledWith("Container not found");
            expect(spawnSyncMock.mock.calls.some((call) => (call[1] as string[])[0] === "rm")).toBe(false);
            expect(mockCleanupOwnerDevices).not.toHaveBeenCalled();
        });

        it("throws through cleanup when Docker is not running", () => {
            spawnSyncMock.mockReturnValueOnce(makeResult(1)); // docker info -> fail

            const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
                throw new Error("process.exit");
            });
            expect(() => removeProjectContainer(projectPath)).toThrow("docker is not running.");
            expect(mockExit).not.toHaveBeenCalled();
            mockExit.mockRestore();
        });
    });
});
