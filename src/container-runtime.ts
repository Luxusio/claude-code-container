// src/container-runtime.ts - Container runtime abstraction (Docker | Podman)
//
// Centralises runtime selection, detection, and runtime-specific argv quirks so
// every other module that spawns a container CLI calls `runtimeCli()` instead
// of the literal string "docker". Runtime is resolved once and cached per
// process.
//
// Resolution order (first hit wins):
//   1. Explicit override set via `setRuntimeOverride()` (backs `--runtime` flag)
//   2. `CCC_RUNTIME` environment variable (`docker` | `podman`)
//   3. `podman` on PATH → podman
//   4. `docker` on PATH → docker
//   5. Neither found → error
//
// Runtime-specific behaviours centralised here:
//   - no SELinux label separation on Linux with SELinux enforcing
//   - rootless runtime detection for Docker/Podman
//   - `--userns=keep-id:uid=1000,gid=1000` on rootless Podman
//     (maps host user to container ccc UID, not the host UID)
//   - `host.docker.internal` vs `host.containers.internal` alias
//   - docker.sock host path substitution (Podman ships Docker-compatible socket)
//   - `isContainerHostRemote()` unifies docker-desktop + podman-machine

import { spawnSync, type SpawnSyncOptions } from "child_process";
import { existsSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { CccError } from "./failure/domain/index.js";
import { hostProgram, refreshProgramFolders } from "@ccc/device-lab/program-search.js";
import { parseRuntimeOverride, type RuntimeName } from "./runtime/domain/container-runtime.js";
import { engineAdvice, engineCause, type EngineCause, type EngineConnection } from "./runtime/domain/engine-advice.js";
import { createContainerRuntimeSelector } from "./runtime/application/container-runtime-selection.js";
import type { BindMountArgumentOptions } from "./container/domain/container-launch-arguments.js";
import { tooDeep } from "./container/domain/folder-depth.js";
import { createRuntimeCapabilitiesCollector } from "./runtime/application/runtime-capabilities.js";
import { createNativeRuntimeCapabilitiesObservations } from "./runtime/adapters/runtime-capabilities.js";
import type { RuntimeInfo } from "./runtime/domain/runtime-capabilities.js";
import type { NativeRuntimeInvocation } from "./runtime/ports/container-runtime-invocation.js";
import {
    bindNativeRuntimeInvocation, captureNativeRuntimeInvocation,
    currentNativeRuntimeInvocation, validateNativeRuntimeInvocation,
    type BoundNativeRuntimeRunner, type BoundNativeSpawnSync,
} from "./runtime/adapters/container-runtime-invocation.js";

export {
    bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, compileNativeRuntimeInvocation,
    currentNativeRuntimeInvocation, runWithNativeRuntimeInvocation, validateNativeRuntimeInvocation,
} from "./runtime/adapters/container-runtime-invocation.js";
export type { NativeRuntimeInvocation } from "./runtime/ports/container-runtime-invocation.js";
export type { BoundNativeRuntimeRunner, BoundNativeSpawnSync } from "./runtime/adapters/container-runtime-invocation.js";

export type { RuntimeName } from "./runtime/domain/container-runtime.js";

function engineConnection(invocation: NativeRuntimeInvocation): EngineConnection {
    const {runtime, transport, selectors} = invocation;
    const variables = runtime === "docker" ? ["DOCKER_CONTEXT", "DOCKER_HOST"] as const : ["CONTAINER_CONNECTION", "CONTAINER_HOST"] as const;
    return {
        runtime, platform: process.platform, wsl: !!process.env.WSL_DISTRO_NAME,
        address: transport.kind === "docker" ? transport.host : transport.kind === "podman-remote" ? transport.url : null,
        machine: transport.kind === "podman-remote" && transport.machine,
        chosenBy: variables.find(name => selectors[name]),
    };
}
/** The cause and the remedy, if the engine that this process talks to gives away more than that it does not run. */
export function containerEngineAdvice(said: string): string | undefined {
    const invocation = peekRuntimeInvocation();
    return invocation && engineAdvice(said, engineConnection(invocation));
}
/** The same cause for a surface with words of its own. */
export function containerEngineCause(said: string): EngineCause | undefined {
    const invocation = peekRuntimeInvocation();
    return invocation && engineCause(said, engineConnection(invocation));
}

/** Transport diagnostics describe an unavailable engine, not a stopped container. */
export function containerEngineFailureHint(stderr: unknown): string | undefined {
    if (typeof stderr !== "string" || !/(?:request returned 5\d\d .*for API route and version|cannot connect to the docker daemon|failed to connect to the docker API|error during connect:|connection refused.*(?:docker|podman)|(?:docker|podman).*connection refused)/i.test(stderr)) return undefined;
    return "Container engine is unavailable: Docker or Podman stopped answering. CCC stopped and left your container as it is. "
        + (containerEngineAdvice(stderr) ?? (process.platform === "linux" ? "Check that Docker or Podman runs." : "Open Docker Desktop and wait until it says that the engine is running."))
        + " Then run the same command again. If it keeps happening, restart it. That ends everything that runs in containers.";
}

export type { RuntimeFlavor, RuntimeInfo } from "./runtime/domain/runtime-capabilities.js";

// === Module state (cache for process lifetime) ===

let _runtimeOverride: RuntimeName | null = null;
let _cachedInfo: RuntimeInfo | null = null;
let _cachedInvocation: NativeRuntimeInvocation | null = null;
const _scopedInfo = new WeakMap<NativeRuntimeInvocation, RuntimeInfo>();

/**
 * Reset the runtime cache. Tests only.
 */
export function _resetRuntimeCacheForTest(): void {
    _runtimeOverride = null;
    _cachedInfo = null;
    _cachedInvocation = null;
    _selinuxCached = null;
}

/**
 * Preload the runtime cache. Tests only. Lets test suites pin a specific
 * runtime without triggering `spawnSync` detection calls that would interfere
 * with mocked spawn assertions.
 */
export function _setRuntimeInfoForTest(info: Partial<RuntimeInfo> & { runtime: RuntimeName }): void {
    const defaults: RuntimeInfo = {
        runtime: info.runtime,
        flavor: info.runtime === "docker" ? "docker-native" : "podman-rootful",
        version: "0.0.0",
        socketPath: info.runtime === "docker" ? "/var/run/docker.sock" : "/run/podman/podman.sock",
        rootless: false,
        remote: false,
        dockerDesktop: false,
    };
    _cachedInfo = { ...defaults, ...info };
    _runtimeOverride = info.runtime;
    _cachedInvocation = null;
}

/** An explicit native invocation fixture, independent of capability preloads. */
export function _setRuntimeInvocationForTest(value: NativeRuntimeInvocation): void {
    const invocation = validateNativeRuntimeInvocation(value);
    if (_cachedInfo?.runtime !== invocation.runtime) _cachedInfo = null;
    _cachedInvocation = invocation;
    _runtimeOverride = invocation.runtime;
}

/**
 * Set an explicit runtime override. Called from the `--runtime` CLI flag.
 * Must be called before the first `getRuntime*()` access, otherwise detection
 * has already been cached. Throws on invalid input.
 */
export function setRuntimeOverride(name: string | undefined | null): void {
    const runtime = parseRuntimeOverride(name, "cli");
    if (runtime === null) {
        return;
    }
    _runtimeOverride = runtime;
    _cachedInfo = null;
    _cachedInvocation = null;
}

// === Runtime detection ===

/**
 * What is wrong with a CLI, found by running `<name> --version`. `null` if nothing is, "missing" if there is none.
 * `which`/`where` is avoided to stay OS-agnostic.
 */
function runtimeProblem(name: RuntimeName): "missing" | { said: string } | null {
    const { error, status, stderr } = spawnSync(hostProgram(name), ["--version"], {
        windowsHide: true,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
        killSignal: "SIGKILL",
    });
    if (status === 0) return null;
    const { code } = (error ?? {}) as NodeJS.ErrnoException;
    if (code === "ENOENT") return "missing";
    return { said: code === "ETIMEDOUT" ? "it did not answer within 5 seconds" : (stderr ?? "").trim().split(/\r?\n/)[0].slice(0, 300) || (error?.message ?? `it ended with code ${status}`) };
}

/** Neither Docker nor Podman is on this computer, so there can be no container either. A program that only doesn't answer counts as there. */
export function lacksContainerRuntime(): boolean {
    if (_runtimeOverride || process.env.CCC_RUNTIME) return false;
    refreshProgramFolders();
    return (["docker","podman"] as const).every(name =>
        (spawnSync(hostProgram(name), ["--version"], { windowsHide: true, stdio: "ignore", timeout: 5000, killSignal: "SIGKILL" }).error as NodeJS.ErrnoException | undefined)?.code === "ENOENT");
}

/**
 * Compose selection policy with the current override, environment and native probe.
 * Throws if neither runtime is available and no override is set.
 */
export function resolveRuntime(): RuntimeName {
    refreshProgramFolders();
    let broken: { runtime: RuntimeName; said: string } | undefined;
    return createContainerRuntimeSelector({
        getExplicitOverride: () => _runtimeOverride,
        getEnvironmentOverride: () => process.env.CCC_RUNTIME,
        isRuntimeAvailable(name) {
            const problem = runtimeProblem(name);
            if (problem && problem !== "missing") broken = { runtime: name, ...problem };
            return problem === null;
        },
        describeBroken: () => broken,
    })();
}

function collectRuntimeCapabilities(invocation: NativeRuntimeInvocation): RuntimeInfo {
    const runner = bindNativeRuntimeInvocation(invocation);
    return createRuntimeCapabilitiesCollector({
        ...createNativeRuntimeCapabilitiesObservations(
            () => invocation.transport.kind === "docker" ? invocation.transport.host : null,
            runner,
            said => engineAdvice(said, engineConnection(invocation)),
        ),
        selectRuntime: () => invocation.runtime,
    })();
}

function publishNativeRuntime(): void {
    // Capture and all native observations must succeed before either cache becomes visible.
    const invocation = _cachedInvocation ?? captureNativeRuntimeInvocation(resolveRuntime());
    const info = collectRuntimeCapabilities(invocation);
    _cachedInvocation = invocation;
    _cachedInfo = info;
}

/** Ordinary native composition captures before inspection or session reservation. Which program and engine these are is known also
 *  while the engine is off: commands then fail by themselves. */
export function getRuntimeInvocation(): NativeRuntimeInvocation {
    const scoped = currentNativeRuntimeInvocation();
    if (scoped) return scoped;
    return _cachedInvocation ??= captureNativeRuntimeInvocation(resolveRuntime());
}

/** Read already captured authority without native discovery or capability probes. */
export function peekRuntimeInvocation(): NativeRuntimeInvocation | undefined {
    return currentNativeRuntimeInvocation() ?? _cachedInvocation ?? undefined;
}

/** Native dispatch always uses the current operation's capture, including nested helper calls. */
export const runtimeSpawnSync: BoundNativeSpawnSync = ((args: readonly string[], options: SpawnSyncOptions = {}) =>
    bindNativeRuntimeInvocation(getRuntimeInvocation()).spawnSync(args, options)) as BoundNativeSpawnSync;

export const runtimeSpawn: BoundNativeRuntimeRunner["spawn"] = (args, options) =>
    bindNativeRuntimeInvocation(getRuntimeInvocation()).spawn(args, options);

// === Public info ===

/**
 * Return cached runtime info, running detection on first call.
 */
export function getRuntimeInfo(): RuntimeInfo {
    const scoped = currentNativeRuntimeInvocation();
    if (scoped) {
        let info = _scopedInfo.get(scoped);
        if (!info) {
            info = collectRuntimeCapabilities(scoped);
            _scopedInfo.set(scoped, info);
        }
        return info;
    }
    if (_cachedInfo) return _cachedInfo;
    publishNativeRuntime();
    return _cachedInfo!;
}

/**
 * Runtime-name compatibility accessor. Native execution uses runtimeSpawnSync/runtimeSpawn.
 */
export function runtimeCli(): RuntimeName {
    return currentNativeRuntimeInvocation()?.runtime ?? _cachedInfo?.runtime ?? getRuntimeInvocation().runtime;
}

/**
 * True iff container host is a VM (Docker Desktop or podman machine).
 * Used to decide whether --network host truly shares the host network and
 * whether host.docker.internal rewriting is needed.
 */
export function isContainerHostRemote(): boolean {
    return getRuntimeInfo().remote;
}

/**
 * Alias by which container processes can reach the host.
 * Podman accepts both host.docker.internal and host.containers.internal;
 * Docker only accepts host.docker.internal. Using the Docker alias keeps
 * existing configs portable.
 */
export function getHostInternalAlias(): string {
    return "host.docker.internal";
}

// === Mount helpers ===

/**
 * Whether SELinux is enforcing. Cached statically.
 * The kernel offers /sys/fs/selinux/enforce only with SELinux; `getenforce` reads the same file.
 */
let _selinuxCached: boolean | null = null;
let _currentContainerMounts = new WeakMap<NativeRuntimeInvocation, Array<{ source: string; destination: string }>>();
export function _resetSelinuxCacheForTest(): void {
    _selinuxCached = null;
    _currentContainerMounts = new WeakMap();
}

export function isSelinuxEnforcing(): boolean {
    if (_selinuxCached !== null) return _selinuxCached;
    if (process.platform !== "linux") {
        _selinuxCached = false;
        return false;
    }
    try {
        _selinuxCached = readFileSync("/sys/fs/selinux/enforce", "utf-8").trim() === "1";
    } catch {
        _selinuxCached = false;
    }
    return _selinuxCached;
}

/**
 * Whether SELinux would keep the container from the folders of the host. Labelling them for the
 * container instead would take the logins from the other containers, and ~/.ssh from sshd.
 * Gated by CCC_SELINUX_RELABEL=auto|force|off (default auto = detect).
 */
function selinuxSeparates(): boolean {
    const mode = (process.env.CCC_SELINUX_RELABEL ?? "auto").toLowerCase();
    if (mode === "off") return false;
    if (mode === "force") return true;
    // Docker separates only if its own settings say so, and otherwise ignores the option.
    return isSelinuxEnforcing();
}

/** For every container that gets a folder of the host. */
export function selinuxRunArgs(): string[] {
    return selinuxSeparates() ? ["--security-opt", "label=disable"] : [];
}

/** `--mount` takes comma-separated fields, so a path with a comma or a quote is quoted. */
export function bindMountSpec(source: string, destination: string, readonly = false): string {
    const field = (value: string) => /[",]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    return ["type=bind", field(`src=${source}`), field(`dst=${destination}`), ...(readonly ? ["readonly"] : [])].join(",");
}

/** Build a single bind spec. Every mount of a host path comes through here, so a folder that no container can read is refused here. */
export function bindMountArgs(
    hostPath: string,
    containerPath: string,
    opts: BindMountArgumentOptions = {},
): string[] {
    const deep = tooDeep(hostPath, true);
    if (deep && runtimeCli() === "docker" && statSync(hostPath, { throwIfNoEntry: false })?.isDirectory()) throw deep;
    const translatedHostPath = opts.sourceNamespace === "daemon"
        ? hostPath
        : translateCurrentContainerPath(hostPath);
    // `-v` takes a colon in a folder name for the end of the path.
    if (translatedHostPath.replace(/^[A-Za-z]:(?=[\\/])/, "").includes(":")) {
        return ["--mount", bindMountSpec(translatedHostPath, containerPath, opts.readonly)];
    }
    return ["-v", `${translatedHostPath}:${containerPath}${opts.readonly ? ":ro" : ""}`];
}

function translateCurrentContainerPath(hostPath: string): string {
    if (!hostPath.startsWith("/")) return hostPath;
    if (process.env.container !== "docker") return hostPath;
    if (runtimeCli() !== "docker") return hostPath;

    const mounts = getCurrentContainerMounts();
    let best: { source: string; destination: string } | null = null;
    for (const mount of mounts) {
        if (hostPath === mount.destination || hostPath.startsWith(`${mount.destination}/`)) {
            if (!best || mount.destination.length > best.destination.length) {
                best = mount;
            }
        }
    }
    if (!best) return hostPath;

    const source = normalizeDockerMountSource(best.source);
    const rel = hostPath.slice(best.destination.length).replace(/^\/+/, "");
    return rel ? join(source, rel) : source;
}

/**
 * Extra `run` args that are runtime-specific. On rootless podman we remap the
 * host user to UID/GID 1000 inside the container — the UID of the image's
 * `ccc` user. Plain `--userns=keep-id` preserves the host UID, which breaks
 * when host UID ≠ 1000: the bind-mounted `~/.ccc/claude` and the mise named
 * volume are both owned by UID 1000 inside the image, and a process running
 * as the host UID can't chmod/write those paths ("Operation not permitted"
 * when `claude.ai/install.sh` tries to chmod the downloaded binary).
 *
 * The same mapping is required for podman-machine (macOS/Windows): the VM
 * runs rootless podman internally, so bind mounts coming through the machine
 * VM land with a subuid that doesn't match container UID 1000 unless we
 * explicitly remap. Without this, first-run claude install hits the same
 * "Operation not permitted" chmod failure observed on Linux rootless.
 *
 * Requires Podman 4.3+ for the `:uid=,gid=` syntax (released Nov 2022).
 */
export function runtimeExtraRunArgs(): string[] {
    const info = getRuntimeInfo();
    const extras: string[] = selinuxRunArgs();
    const podmanCgroups = (process.env.CCC_PODMAN_CGROUPS ?? "").toLowerCase();
    if (
        info.runtime === "podman"
        && !info.remote
        && (podmanCgroups === "disabled" || (podmanCgroups !== "enabled" && process.env.container === "docker"))
    ) {
        extras.push("--cgroups=disabled");
    }
    if (info.flavor === "podman-rootless" || info.flavor === "podman-machine") {
        extras.push("--userns=keep-id:uid=1000,gid=1000");
    }
    return extras;
}

function getCurrentContainerMounts(): Array<{ source: string; destination: string }> {
    const invocation = getRuntimeInvocation();
    const cached = _currentContainerMounts.get(invocation);
    if (cached) return cached;
    let mounts: Array<{ source: string; destination: string }> = [];

    // The host name of a container is cut at 63 characters.
    const name = process.env.CCC_CONTAINER_NAME || process.env.HOSTNAME;
    if (!name) return mounts;

    const result = runtimeSpawnSync(
        ["inspect", name, "--format", "{{json .Mounts}}"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" },
    );
    if (result.status !== 0 && !result.error && /no such (?:container|object)/i.test(result.stderr ?? "")) {
        // Another engine, for example one inside this container, which sees the same folders.
        _currentContainerMounts.set(invocation, mounts);
        return mounts;
    }
    if (result.error || result.status !== 0) {
        throw new CccError("container", `The folders of this container could not be looked up (${name}), so none was connected. `
            + `Check that the container engine answers: docker inspect ${name}`, { cause: result.error });
    }

    try {
        const observed = JSON.parse((result.stdout ?? "").trim()) as Array<{
            Source?: string;
            Destination?: string;
        }>;
        mounts = observed
            .filter((mount) => mount.Source && mount.Destination)
            .map((mount) => ({
                source: mount.Source!,
                destination: mount.Destination!,
            }));
    } catch {
        throw new CccError("container", `The container engine gave no usable answer about this container (${name}).`);
    }
    _currentContainerMounts.set(invocation, mounts);
    return mounts;
}

/**
 * Return a one-line human-readable summary of the detected runtime.
 * Used by `ccc runtime` and `ccc doctor`.
 */
export function formatRuntimeSummary(info: RuntimeInfo = getRuntimeInfo()): string {
    const parts = [
        `runtime=${info.runtime}`,
        `version=${info.version ?? "unknown"}`,
        `flavor=${info.flavor}`,
        `socket=${info.socketPath ?? "none"}`,
    ];
    return parts.join(" ");
}

function normalizeDockerMountSource(source: string): string {
    const match = source.match(/^([A-Za-z]):[\\/](.*)$/);
    if (!match) return source;
    const drive = match[1].toLowerCase();
    const rest = match[2].replace(/\\/g, "/");
    return `/run/desktop/mnt/host/${drive}/${rest}`;
}

/** Socket existence and fallback are native runtime facts. */
export function containerManagerSocketPath(): string {
    const info = getRuntimeInfo();
    if (info.runtime === "docker") {
        return info.socketPath ?? "/var/run/docker.sock";
    }
    const socket = info.socketPath ?? "/run/podman/podman.sock";
    return existsSync(socket) ? socket : "/var/run/docker.sock";
}

/** Podman works without its socket, so nothing else would name what is missing: for a new container, and for one that has it and starts again. */
export function assertManagerSocket(source: string): void {
    const info = getRuntimeInfo();
    if (info.runtime !== "podman" || info.remote || existsSync(source)) return;
    throw new CccError("unsupported", "Docker access is on for this project, but Podman offers no socket on this computer. "
        + `Start it with: ${info.rootless ? "systemctl --user" : "sudo systemctl"} enable --now podman.socket. Then run the same command again. `
        + "Or go on without it: ccc docker-access off");
}

/** Socket source and namespace are native runtime facts. */
export function containerManagerSocketMountArgs(): string[] {
    const info = getRuntimeInfo();
    const source = containerManagerSocketPath();
    assertManagerSocket(source);
    return bindMountArgs(source, "/var/run/docker.sock", {
        sourceNamespace: info.runtime === "docker" && source !== "/var/run/docker.sock" ? "daemon" : "client",
    });
}
