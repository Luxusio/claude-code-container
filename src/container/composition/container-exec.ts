import { randomUUID } from "node:crypto";
import { fstatSync, type Stats } from "node:fs";
import { observeContainerSetup } from "../adapters/setup-record.js";
import { PROGRESS_STDIO, writeProgress } from "../../progress-output.js";
import { tellProgramEnd } from "../../terminal/adapters/program-end.js";
import { terminalSafe } from "../../typed-command.js";
import { accountEnvironment } from "../../credentials/domain/session-account.js";
import { spawnSync } from "child_process";
import { terminalEnvironment } from "../../tooling/domain/terminal-environment.js";
import { basename, join, resolve } from "path";
import { replacementQuestion } from "../domain/container-replacement.js";
import { tooDeep } from "../domain/folder-depth.js";
import type { ContainerExecPorts, ContainerExecReport, ContainerExecReplacementReason } from "../ports/container-exec.js";
import { finishScript, runContainerCommand, sessionMarker } from "../../container-command.js";
import { CccError } from "../../failure/domain/index.js";
import { deviceBrokerSharing } from "../../device-broker-sharing.js";
import { getProjectId, collectForwardedEnv, writeOwnedEnvFile, CONTAINER_ENV_KEY, CONTAINER_ENV_VALUE, prompt } from "../../utils.js";
import { ensureExecClipboard, validateClipboardSelection } from "../../clipboard-server.js";
import { cccHome, clipboardPortFile } from "../../home-layout.js";
import { tooWideForProject } from "../../folder-access.js";
import { runtimeCli, runtimeSpawnSync, getRuntimeInvocation, currentNativeRuntimeInvocation, bindNativeRuntimeInvocation, runWithNativeRuntimeInvocation, type NativeRuntimeInvocation, type BoundNativeRuntimeRunner } from "../../container-runtime.js";
import { getToolByName, getDefaultTool } from "../../tool-registry.js";
import { isWorktreeWorkspace, assertWorkspaceReady, getWorktreeGitMounts } from "../../worktree.js";
import {
    ensureDockerRunning, inspectSessionContainerOwnership, getManagedProjectContainerIdentity, getContainerName, getContainerStatus,
    prepareProjectContainerStartup, withProjectContainerStateLockAsync, restoreCodexConfigHostOwnership, isContainerRunning, canExecContainer,
    prepareCodexConfigForContainer, syncClipboardShims, assertClipboardClientAssetsCurrent, ensureContainerManagerSocketAccess, installDockerNote, isDockerDesktop,
} from "../../docker.js";
import {
    acquireHostSessionOwnership, withProjectFamilyLifecycleLockAsync, withContainerLifecycleLockAsync,
    withContainerSetupLockAsync, getActiveSessionsForContainer, getSessionsHoldingContainer,
    beginSessionStartupInHeldLifecycleLock, withdrawSessionStartupInHeldLifecycleLock, recordSessionOwnStartInHeldLifecycleLock,
    publishSessionReadyInHeldLifecycleLock,
    setSessionCleanupEnabled, confirmSessionOwnership, cleanupSession, getCurrentSessionOwnershipReceipt,
} from "../../session.js";
import { withCodexConfigLock } from "../../codex-config-lock.js";
import { ensureUvAvailable, ensureTools, ensureClaudeInContainer, CLAUDE_BIN_PATH } from "../../container-setup.js";
import { buildMcpConfig } from "../../mcp-forward.js";
import { setupLocalhostProxy } from "../../localhost-proxy-setup.js";
import { assertCodexStateAccessible } from "../../codex-state-ownership.js";
import { ensureCodexHarness } from "../../codex-harness.js";
import { ContainerRestartRequiredError, formatContainerLifecycleCommandHint } from "../../container-restart-guidance.js";
import { maybeAttachCodexClipboardImage, readClipboardImagePng } from "../../codex-clipboard-image.js";
import { prepareCodexLaunchSemantic, presentCodexLaunchPreparation } from "../../codex-launch.js";
import { DEVICE_BROKER_DEFAULT_HOST, DEVICE_BROKER_DEFAULT_PORT, ensureHostDeviceBroker } from "@ccc/device-lab/device-lab-broker.js";

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (image: Buffer) => image.subarray(0, 8).equals(PNG_START);
/** The computer gives a copied file as it is, and Codex does not read every format. The converter is in the container. */
export function clipboardImageAsPng(target: string, image: Buffer): Buffer {
    if (isPng(image)) return image;
    const converted = runtimeSpawnSync(["exec", "-i", target, "sh", "-c",
        'f=$(mktemp) && cat >"$f" && /usr/local/bin/ccc-clipboard-png "$f"; s=$?; rm -f -- "$f"; exit "$s"'],
    { input: image, stdio: ["pipe", "pipe", "ignore"], timeout: 30_000, maxBuffer: 256 * 1024 * 1024 });
    const png = converted.stdout as unknown;
    return !converted.error && converted.status === 0 && Buffer.isBuffer(png) && isPng(png) ? png : image;
}

/** Asked before anything is made. Stopping and removing an earlier container of such a folder does not come here. */
export function assertProjectFolder(path: string): void {
    if (tooWideForProject(path)) throw new CccError("folder-too-wide", `${resolve(path)} cannot be a project. Its container could change everything in your home folder or the settings of CCC, also your logins. `
        + "Nothing was started or changed. Make or choose a folder for the project, and run ccc in it. To remove a container that this folder has from before, run here: ccc rm");
}

export interface ContainerExecNativeBindings {
    ensureDirectories(profile?: string): void;
    ensureProjectTools(path: string): Promise<void>;
    assetDirectory: string;
    trustedCliPath: string;
}

/** Input from a pipe or a file, as in `git diff | ccc claude -p "..."`. */
export function inputIsHandedOver(platform = process.platform, terminal = process.stdin.isTTY, look: () => Pick<Stats, "isFIFO" | "isFile" | "isSocket"> = () => fstatSync(0)): boolean {
    // On Windows fstat says of a pipe that it is nothing of these. Without a terminal there is something to read, or its end.
    if (platform === "win32") return !terminal;
    try {
        const input = look();
        return input.isFIFO() || input.isFile() || input.isSocket();
    } catch { return false; }
}

interface PreparedContainerExecCommand {
    runtime: string;
    runner: BoundNativeRuntimeRunner;
    prefix: string[];
    target: string;
    command: string[];
    terminalEnvironment: string[];
    dispose(): void;
}

export function presentContainerExecReplacementReason(evidence: ContainerExecReplacementReason): string {
    switch (evidence.reason) {
        case "ownership-unverified": return "the current session lock ownership could not be verified";
        case "other-claims": return `${evidence.claims.length} live or indeterminate session lock claim(s) remain: ${evidence.claims.join(", ")}`;
        case "identity-absent": return "the container identity could not be verified";
        case "identity-changed": return "the container identity changed before replacement";
    }
}

/** Another session can take minutes to prepare the container. Whoever waits for it is told so. */
export const tellingWait = (lock: ContainerExecPorts<unknown>["setupLock"], tell: () => void, afterMs = 1500): typeof lock =>
    async (prefix, operation) => {
        const timer = setTimeout(tell, afterMs);
        try { return await lock(prefix, () => { clearTimeout(timer); return operation(); }); }
        finally { clearTimeout(timer); }
    };

export function presentContainerExecReport(report: ContainerExecReport): void {
    switch (report.kind) {
        case "progress": {
            const messages = { checking: "Checking container...", starting: "Starting container...", broker: "Preparing device broker...",
                setup: "Synchronizing container setup...", waiting: "Waiting for another session that prepares this container...", uv: "Ensuring uv...", mcp: "Building MCP config...", proxy: "Setting up localhost proxy...",
                mise: "Installing project tools (mise)...", tools: "Checking tools...", clipboard: "Syncing clipboard shims..." };
            writeProgress(messages[report.phase]);
            return;
        }
        case "exec-debug":
            console.error(`[ccc:debug] exec: projectPath=${report.projectPath}`);
            console.error(`[ccc:debug] exec: fullPath=${report.fullPath}`);
            console.error(`[ccc:debug] exec: projectId=${report.projectId}`);
            console.error(`[ccc:debug] exec: mountPath=/project/${report.projectId}`);
            console.error(`[ccc:debug] exec: cmd=${report.command.join(" ")}`);
            return;
        case "mounts-debug":
            console.error(`[ccc:debug] worktreeGitMounts (${report.mounts.length}):`);
            for (const mount of report.mounts) console.error(`[ccc:debug]   ${mount.hostPath} -> ${mount.containerPath}`);
            return;
        case "replacement-blocked": console.error(`[ccc] Automatic container replacement blocked: ${presentContainerExecReplacementReason(report.evidence)}.`); return;
        case "broker-failed": console.warn(`[ccc] WARNING: device broker auto-start failed (${report.cause instanceof Error ? report.cause.message : String(report.cause)}). Host-backed device MCP tools may be unavailable.`); return;
        case "restore-failed": console.warn(`[ccc] Unable to restore Codex config access after command exit: ${report.cause instanceof Error ? report.cause.message : String(report.cause)}`); return;
        case "ownership-unconfirmed": console.warn("[ccc] Unable to confirm session ownership after setup failure."); return;
        case "restarted": console.error("Container became unavailable during setup, restarting..."); return;
        // The cut off program left the cursor anywhere.
        case "container-lost": console.error("\n[ccc] The container of this project was stopped or removed from outside, so this session has ended. Your project files are safe. To go on, run the same command again."); return;
        case "mcp-forwarded": console.error(`MCP forwarded: ${report.names.join(", ")}`); return;
        case "environment-skipped": console.error(`Skipped ${report.keys.length} host env var(s) to keep exec size bounded; use --env KEY=VALUE for required overrides.`); return;
        case "environment-multiline": console.warn(`[ccc] Not passed on, because the value has several lines: ${report.keys.join(", ")}. Put such a value into a file of the project and pass the path of the file instead.`); return;
        case "clipboard-unavailable": console.warn(`[ccc] Copy and paste between this computer and the container does not work in this session (${report.cause instanceof Error ? report.cause.message : String(report.cause)}). Everything else does. To try it again, start another session.`); return;
        case "program-missing": console.error(`[ccc] ${terminalSafe(report.name)} is neither a command of ccc nor a program in the container. To see the commands: ccc --help. To look around in the container: ${report.shell}`); return;
        case "codex-preparation": {
            const preparation = presentCodexLaunchPreparation({ ...report.result, command: [] });
            if (!preparation.ok) console.error(`[ccc] ${preparation.error}`);
            else if (preparation.notice) console.error(`[ccc] ${preparation.notice}`);
            return;
        }
    }
}

export function createNativeContainerExecPorts(bindings: ContainerExecNativeBindings): ContainerExecPorts<PreparedContainerExecCommand> {
    let invocation: NativeRuntimeInvocation | undefined;
    function inRuntime<T>(operation: () => T): T {
        const current = currentNativeRuntimeInvocation();
        invocation ??= current ?? getRuntimeInvocation();
        return runWithNativeRuntimeInvocation(current ?? invocation, operation);
    }
    const ports: ContainerExecPorts<PreparedContainerExecCommand> = {
        ensureRuntime: ensureDockerRunning,
        resolveProject: path => { assertProjectFolder(path); return resolve(path); },
        ensureDirectories: profile => bindings.ensureDirectories(profile),
        ensureProjectTools: path => bindings.ensureProjectTools(path),
        projectId: getProjectId,
        debugEnabled: () => Boolean(process.env.DEBUG),
        terminalReady: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
        runtime: runtimeCli,
        tool: getToolByName,
        defaultTool: getDefaultTool,
        isWorktreeWorkspace,
        assertWorkspace: (path, source) => assertWorkspaceReady(path, spawnSync, source, { allowTrackedGitlinks: true }),
        familyLock: withProjectFamilyLifecycleLockAsync,
        acquireOwnership: acquireHostSessionOwnership,
        inspectSessionContainer: inspectSessionContainerOwnership,
        verifySessionContainerForReplacement(path, exactOldId, guard, startedHere) {
            if (!/^[a-f0-9]{64}$/i.test(exactOldId)) return false;
            const observed = getManagedProjectContainerIdentity(exactOldId, path, guard);
            return observed?.containerId === exactOldId && (startedHere || !observed.running);
        },
        ensureClipboard: () => ensureExecClipboard(getCurrentSessionOwnershipReceipt()),
        validateClipboard: validateClipboardSelection,
        clipboardPortFile,
        clipboardConnection(selection) {
            if (!selection) return {};
            const host = process.platform === "linux" && !isDockerDesktop() ? "127.0.0.1" : "host.docker.internal";
            return { url: `http://${host}:${selection.port}`, hostUrl: `http://127.0.0.1:${selection.port}`,
                token: selection.token, ...(selection.generation ? { generation: selection.generation } : {}) };
        },
        assertReadable(folders) {
            if (runtimeCli() !== "docker") return;
            // Every container also gets folders of CCC, up to three levels below its own.
            const deep = folders.map(folder => tooDeep(folder)).find(Boolean) ?? tooDeep(join(cccHome(), "profiles", "default", "claude"), true);
            if (deep) throw deep;
        },
        worktreeMounts: getWorktreeGitMounts,
        containerName: getContainerName,
        containerStatus: getContainerStatus,
        sessionClaims: getActiveSessionsForContainer,
        holdingClaims: getSessionsHoldingContainer,
        lockName: basename,
        async askReplacement(replacement) {
            if (!process.stdin.isTTY || !(process.stdout.isTTY || process.stderr.isTTY)) return undefined;
            const answer = await prompt(replacementQuestion(replacement), true);
            return answer === "y" || answer === "yes";
        },
        startCommand: (workspacePath, profile) => formatContainerLifecycleCommandHint({ workspacePath, runtime: runtimeCli(), profile }),
        async prepareDeviceBroker(path, profile) {
            const result = await ensureHostDeviceBroker({ ...deviceBrokerSharing(), cwd: path, profile, trustedCliPaths: [bindings.trustedCliPath],
                bindHost: DEVICE_BROKER_DEFAULT_HOST, probeHost: DEVICE_BROKER_DEFAULT_HOST, startupTimeoutMs: 2500, keepStarting: true });
            if (!("ok" in result) || result.ok !== true) {
                const detail = "error" in result && result.error ? `${result.error}${"detail" in result && result.detail ? `: ${result.detail}` : ""}` : "unknown error";
                const diagnostic = "diagnostics" in result && Array.isArray(result.diagnostics) && result.diagnostics.length > 0 ? ` ${result.diagnostics.join("; ")}.` : "";
                console.warn(`[ccc] WARNING: device broker auto-start failed (${detail}).${diagnostic} Host-backed device MCP tools may be unavailable.`);
                return undefined;
            }
            return "port" in result && result.port !== DEVICE_BROKER_DEFAULT_PORT ? result.port : undefined;
        },
        lifecycleLock: withContainerLifecycleLockAsync,
        setupLock: tellingWait(withContainerSetupLockAsync, () => presentContainerExecReport({ kind: "progress", phase: "waiting" })),
        prepareContainer: prepareProjectContainerStartup,
        stateLock: withProjectContainerStateLockAsync,
        beginSessionStartupInHeldLifecycleLock,
        withdrawSessionStartupInHeldLifecycleLock,
        recordSessionOwnStartInHeldLifecycleLock,
        publishSessionReadyInHeldLifecycleLock,
        setCleanupEnabled: setSessionCleanupEnabled,
        confirmOwnership: confirmSessionOwnership,
        configLock: withCodexConfigLock,
        restoreConfig: restoreCodexConfigHostOwnership,
        containerSetup: observeContainerSetup,
        ensureUv: ensureUvAvailable,
        buildMcpConfig,
        setupProxy: setupLocalhostProxy,
        containerRunning: isContainerRunning,
        containerAnswers: id => canExecContainer(id),
        installTools: ensureTools,
        ensureClaude: ensureClaudeInContainer,
        prepareCodexConfig: prepareCodexConfigForContainer,
        assertCodexState: assertCodexStateAccessible,
        ensureCodexHarness,
        syncClipboard: id => syncClipboardShims(id, bindings.assetDirectory),
        ensureSocketAccess(id) { installDockerNote(id); ensureContainerManagerSocketAccess(id); },
        isRestartRequired: error => error instanceof ContainerRestartRequiredError,
        attachClipboardImage: (path, command, { target, ...options }) => maybeAttachCodexClipboardImage(path, command, { ...options,
            readImage: async (url, token) => {
                const image = await readClipboardImagePng(url, token);
                return image && clipboardImageAsPng(target, image);
            } }),
        installProjectTools(target, workdir) {
            // Keep download progress visible. A failure does not stop the session; the setup stays open, so the next one tries again.
            const result = runtimeSpawnSync(["exec", "-w", workdir, target, "sh", "-c",
                "mise trust -a >/dev/null 2>&1 || true; mise install -y"], { stdio: PROGRESS_STDIO });
            if (!result.error && !result.signal && result.status !== 0)
                console.error("Some project tools could not be installed. The next ccc start with no other session in this project tries again; or run mise install in a shell of this project.");
            return !result.error && !result.signal && result.status === 0;
        },
        startClipboardBridge(target, connection, readiness = { required: true }) {
            if (!connection.url) {
                // Programs with a window still need the display. Nothing else depends on it, so a session starts without it, too.
                runtimeSpawnSync(["exec", "-d", target, "/usr/local/bin/ccc-x11-bridge", "--display"], { stdio: "ignore", timeout: 15000 });
                return;
            }
            if (connection.generation) assertClipboardClientAssetsCurrent(target, bindings.assetDirectory);
            // The bridge starts for every session and reuses an existing X11 daemon.
            const environment: Array<[string, string]> = [["CCC_CLIPBOARD_URL", connection.url]];
            if (connection.token) environment.push(["CCC_CLIPBOARD_TOKEN", connection.token]);
            if (connection.generation) environment.push(["CCC_CLIPBOARD_GENERATION", connection.generation]);
            // Other users of this computer can read arguments, so the token travels in a private file.
            const file = writeOwnedEnvFile(environment);
            try {
                const started = runtimeSpawnSync(["exec", "-d", "--env-file", file.path, target, "/usr/local/bin/ccc-x11-bridge"],
                    { stdio: "ignore", timeout: 15000 });
                if (started.error || started.status !== 0) throw new Error("Clipboard synchronization could not start; existing sessions were preserved.");
                if (!readiness.required) return;
                const ready = runtimeSpawnSync(["exec", "--env-file", file.path, target, "/usr/local/bin/ccc-x11-bridge", "--wait-ready"],
                    { stdio: "ignore", timeout: 15000 });
                if (ready.error || ready.status !== 0) throw new Error("Clipboard synchronization did not become ready; retry after the host clipboard is available.");
            } finally {
                file.dispose();
            }
        },
        observeCommandEnvironment() {
            const forwarded = collectForwardedEnv(process.env);
            const hostTimezone = process.env.TZ;
            return {
                forwarded: forwarded.forwarded,
                skippedKeys: forwarded.skippedDueToLimit,
                containerMarker: [CONTAINER_ENV_KEY, CONTAINER_ENV_VALUE],
                hostLangPresent: Boolean(process.env.LANG),
                hostTimezone,
                observedTimezone: hostTimezone ? undefined : Intl.DateTimeFormat().resolvedOptions().timeZone,
            };
        },
        async prepareCommand(intent) {
            // The use case owns this artifact's lifetime, including nested cleanup.
            const runner = bindNativeRuntimeInvocation(getRuntimeInvocation());
            const environment = intent.routed ? accountEnvironment(intent.environment) : intent.environment;
            const terminal = terminalEnvironment(process.env, process.platform, environment);
            const file = writeOwnedEnvFile(environment);
            if (file.skipped.length > 0) presentContainerExecReport({ kind: "environment-multiline", keys: [...new Set(file.skipped)] });
            return {
                runtime: intent.runtime, runner, prefix: ["exec", "-w", intent.workdir, "--env-file", file.path], target: intent.target,
                command: intent.command.kind === "claude" ? [CLAUDE_BIN_PATH, ...intent.command.arguments] : [...intent.command.arguments],
                terminalEnvironment: terminal.flatMap(([key, value]) => ["-e", `${key}=${value}`]),
                dispose: () => file.dispose(),
            };
        },
        prepareCodexCommand(prepared) {
            const result = prepareCodexLaunchSemantic(prepared.runtime, [...prepared.prefix, prepared.target], prepared.command,
                (_runtime, args, options) => prepared.runner.spawnSync(args, options));
            if (result.ok) prepared.command = presentCodexLaunchPreparation(result).command;
            if (result.ok) return { ok: true, ...(result.reason ? { reason: result.reason } : {}) };
            return { ok: false, status: result.status, reason: result.reason, ...(result.cause === undefined ? {} : { cause: result.cause }) };
        },
        hasProgram: (target, workdir, name) => runtimeSpawnSync(["exec", "-w", workdir, target, "which", "--", name], { stdio: "ignore", timeout: 15000 }).status !== 1,
        launchCommand(prepared, interaction) {
            const session = randomUUID();
            return runContainerCommand(prepared.runtime,
                [...prepared.prefix, ...(interaction.terminal ? ["-it", ...prepared.terminalEnvironment] : interaction.interactive && inputIsHandedOver() ? ["-i"] : []), "-e", `${sessionMarker}=${session}`, prepared.target, ...prepared.command],
                interaction.interactive, prepared.runner, ["exec", prepared.target, "/bin/sh", "-c", finishScript, "ccc", session]).finally(tellProgramEnd);
        },
        disposeCommand: prepared => prepared.dispose(),
        reportConversationFiles(target, projectId) {
            const directory = `/home/ccc/.claude/projects/-project-${projectId}`;
            const result = runtimeSpawnSync(["exec", target, "sh", "-c",
                `ls -1 "${directory}"/*.jsonl 2>/dev/null | wc -l; echo "dir:${directory}"`],
                { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
            console.error(`[ccc:debug] post-exit conversation check: ${(result.stdout ?? "").trim()}`);
        },
        setupFailure(cause) {
            const detail = cause instanceof Error ? `: ${cause.message}` : "";
            return new Error(`Container setup failed${detail}`, { cause });
        },
        setupToolFailure: cause => new Error("Failed to install tools in container", { cause }),
        handoffFailure: () => new Error("Container became unavailable before the session handoff."),
        invalidRuntimeFailure: () => new Error("Invalid session container runtime."),
        cleanupSession() {
            // It may never have come to a program.
            tellProgramEnd();
            return cleanupSession();
        },
        report: presentContainerExecReport,
    };
    // These ports keep their operation binding across awaited prompts and returned work.
    return {
        ...ports,
        ensureRuntime: () => {
            invocation = getRuntimeInvocation();
            return inRuntime(ports.ensureRuntime);
        },
        runtime: () => inRuntime(ports.runtime),
        ensureDirectories: profile => inRuntime(() => ports.ensureDirectories(profile)),
        ensureProjectTools: path => inRuntime(() => ports.ensureProjectTools(path)),
        familyLock: (path, operation) => inRuntime(() => ports.familyLock(path, operation)),
        acquireOwnership: (request, inspect) => inRuntime(() => ports.acquireOwnership(request, inspect)),
        inspectSessionContainer: (path, profile) => inRuntime(() => ports.inspectSessionContainer(path, profile)),
        verifySessionContainerForReplacement: (...args) => inRuntime(() => ports.verifySessionContainerForReplacement(...args)),
        ensureClipboard: () => inRuntime(ports.ensureClipboard),
        clipboardConnection: selection => inRuntime(() => ports.clipboardConnection(selection)),
        validateClipboard: (selection, guard) => inRuntime(() => ports.validateClipboard(selection, guard)),
        assertReadable: (...args) => inRuntime(() => { ports.assertReadable(...args); }),
        worktreeMounts: (...args) => inRuntime(() => ports.worktreeMounts(...args)),
        containerStatus: name => inRuntime(() => ports.containerStatus(name)),
        startCommand: (path, profile) => inRuntime(() => ports.startCommand(path, profile)),
        lifecycleLock: (path, operation) => inRuntime(() => ports.lifecycleLock(path, operation)),
        setupLock: (path, operation) => inRuntime(() => ports.setupLock(path, operation)),
        prepareContainer: restriction => inRuntime(() => ports.prepareContainer(restriction)),
        stateLock: operation => inRuntime(() => ports.stateLock(operation)),
        beginSessionStartupInHeldLifecycleLock: () => inRuntime(ports.beginSessionStartupInHeldLifecycleLock),
        withdrawSessionStartupInHeldLifecycleLock: () => inRuntime(ports.withdrawSessionStartupInHeldLifecycleLock),
        recordSessionOwnStartInHeldLifecycleLock: id => inRuntime(() => ports.recordSessionOwnStartInHeldLifecycleLock(id)),
        publishSessionReadyInHeldLifecycleLock: (id, handoff) => inRuntime(() => ports.publishSessionReadyInHeldLifecycleLock(id, handoff)),
        setCleanupEnabled: enabled => inRuntime(() => ports.setCleanupEnabled(enabled)),
        confirmOwnership: () => inRuntime(ports.confirmOwnership),
        configLock: (operation, profile) => inRuntime(() => ports.configLock(operation, profile)),
        restoreConfig: (id, profile) => inRuntime(() => ports.restoreConfig(id, profile)),
        ensureUv: id => inRuntime(() => ports.ensureUv(id)),
        buildMcpConfig: (...args) => inRuntime(() => ports.buildMcpConfig(...args)),
        setupProxy: id => inRuntime(() => ports.setupProxy(id)),
        containerRunning: (...args) => inRuntime(() => ports.containerRunning(...args)),
        containerAnswers: id => inRuntime(() => ports.containerAnswers(id)),
        installTools: (...args) => inRuntime(() => ports.installTools(...args)),
        ensureClaude: id => inRuntime(() => ports.ensureClaude(id)),
        prepareCodexConfig: (...args) => inRuntime(() => ports.prepareCodexConfig(...args)),
        assertCodexState: (...args) => inRuntime(() => ports.assertCodexState(...args)),
        ensureCodexHarness: (...args) => inRuntime(() => ports.ensureCodexHarness(...args)),
        syncClipboard: id => inRuntime(() => ports.syncClipboard(id)),
        ensureSocketAccess: id => inRuntime(() => ports.ensureSocketAccess(id)),
        installProjectTools: (...args) => inRuntime(() => ports.installProjectTools(...args)),
        startClipboardBridge: (...args) => inRuntime(() => ports.startClipboardBridge(...args)),
        prepareCommand: intent => inRuntime(() => ports.prepareCommand(intent)),
        prepareCodexCommand: prepared => inRuntime(() => ports.prepareCodexCommand(prepared)),
        launchCommand: (...args) => inRuntime(() => ports.launchCommand(...args)),
        reportConversationFiles: (...args) => inRuntime(() => ports.reportConversationFiles(...args)),
        cleanupSession: () => inRuntime(ports.cleanupSession),
    };
}
