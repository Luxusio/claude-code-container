import type { ToolDefinition } from "../../tooling/domain/index.js";
import type { RuntimeBindGuard } from "../../runtime/ports/index.js";
import { ContainerReplacementDeclinedError, ContainerReplacementUnapprovedError, replacementDeclined } from "../domain/container-replacement.js";
import type { ContainerExecOptions, ContainerExecPorts, ContainerExecReadinessPorts, ContainerExecReplacementPorts, ContainerExecReplacementReason } from "../ports/container-exec.js";

/** Exit code of a command that was ended with SIGKILL, as everything in a container that ends. */
const KILLED = 137;
/** Exit code of `docker exec` when the engine itself went away. Commands use it too, such as ssh. */
const CUT_OFF = 255;

export async function ensureContainerExecSetupAvailable(containerId: string, restart: () => Promise<string> | string, ports: Pick<ContainerExecReadinessPorts, "running" | "restarted">): Promise<string> {
    if (ports.running(containerId, "id")) return containerId;
    ports.restarted();
    return restart();
}

export async function ensureContainerExecTools(containerId: string, setupTool: ToolDefinition, restart: () => Promise<string> | string, ports: ContainerExecReadinessPorts): Promise<string> {
    let readyContainerId = containerId;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
        readyContainerId = await ensureContainerExecSetupAvailable(readyContainerId, restart, ports);
        try { ports.install(readyContainerId, setupTool); return readyContainerId; }
        catch (error) {
            if (ports.running(readyContainerId, "id")) throw error;
            lastError = error;
        }
    }
    throw ports.installFailure(lastError);
}

export function containerExecReplacementBlockReason(containerName: string, prefix: string, currentLockFile: string, expectedId: string, ports: ContainerExecReplacementPorts): ContainerExecReplacementReason | null {
    const currentLockName = ports.lockName(currentLockFile);
    const status = ports.status(containerName);
    // A session that only waits, or has not yet run its command, still needs the container that it saw running.
    const claims = (status.running ? ports.claims : ports.holdingClaims)(prefix, currentLockFile);
    if (claims.filter(claim => claim === currentLockName).length !== 1) return { reason: "ownership-unverified" };
    const others = claims.filter(claim => claim !== currentLockName);
    if (others.length > 0) return { reason: "other-claims", claims: others };
    if (!status.exists || !status.containerId) return { reason: "identity-absent" };
    if (status.containerId !== expectedId) return { reason: "identity-changed" };
    return null;
}

export function resolveContainerExecTools<Prepared>(command: string[], optionsTool: ToolDefinition | undefined, ports: Pick<ContainerExecPorts<Prepared>, "tool" | "defaultTool">): { setupTool: ToolDefinition; commandTool?: ToolDefinition } {
    const commandTool = optionsTool ?? ports.tool(command[0]);
    return { setupTool: commandTool ?? ports.defaultTool(), commandTool };
}

export async function attachContainerExecClipboardImage<Prepared>(projectPath: string, command: string[], commandTool: ToolDefinition | undefined, clipboard: { url?: string; token?: string } | undefined, target: string, attach: ContainerExecPorts<Prepared>["attachClipboardImage"]): Promise<string[]> {
    if (commandTool?.name !== "codex") return [...command];
    const attached = await attach(projectPath, [...command], { enabled: true, clipboardUrl: clipboard?.url, clipboardToken: clipboard?.token, target });
    return attached.args;
}

const containerPrefix = (projectId: string, profile?: string) => profile ? `${projectId}--p--${profile}` : projectId;

/** The Git folders outside of a worktree that Git needs there. */
function readableWorktreeMounts(fullPath: string, worktreeWorkspace: boolean, projectId: string, ports: Pick<ContainerExecPorts<never>, "worktreeMounts" | "assertReadable">) {
    const mounts = ports.worktreeMounts(fullPath, worktreeWorkspace, `/project/${projectId}`);
    ports.assertReadable(mounts.map(mount => mount.hostPath));
    return mounts;
}

/** Throws whatever would keep `exec` from making a new container for this project. For whoever removes the old one before `exec`. */
export async function assertNewContainerCanStart(projectPath: string, profile: string | undefined, ports: Pick<ContainerExecPorts<never>, "ensureRuntime" | "resolveProject"
    | "assertReadable" | "ensureDirectories" | "projectId" | "isWorktreeWorkspace" | "familyLock" | "assertWorkspace" | "worktreeMounts" | "prepareContainer" | "stateLock" | "lifecycleLock">): Promise<void> {
    ports.ensureRuntime();
    const fullPath = ports.resolveProject(projectPath), projectId = ports.projectId(fullPath), worktreeWorkspace = ports.isWorktreeWorkspace(fullPath);
    ports.assertReadable([fullPath]);
    if (worktreeWorkspace) await ports.familyLock(projectId, async () => { ports.assertWorkspace(fullPath); });
    const mounts = readableWorktreeMounts(fullPath, worktreeWorkspace, projectId, ports);
    const startup = ports.prepareContainer();
    await ports.stateLock(bindGuard => ports.lifecycleLock(containerPrefix(projectId, profile),
        () => { startup.tryNewOne(fullPath, () => { ports.ensureDirectories(profile); }, { ...(mounts.length ? { mounts } : {}), profile, bindGuard }); }));
}

export function createContainerExec<Prepared>(ports: ContainerExecPorts<Prepared>) {
    async function exec(
        projectPath: string,
        cmd: string[],
        options: ContainerExecOptions = {},
        profile?: string,
    ): Promise<number> {
        // Check Docker is running first
        ports.ensureRuntime();

        const fullPath = ports.resolveProject(projectPath);
        ports.assertReadable([fullPath]);

        // Ensure directories exist before syncing credentials
        const prepareDirectories = () => ports.ensureDirectories(profile);
        prepareDirectories();


        // Check for mise.toml and offer to create if not exists
        await ports.ensureProjectTools(fullPath);

        // Create session lock BEFORE starting container so other sessions
        // see us during their cleanup and don't stop the container prematurely.
        // This prevents a race condition where:
        //   Terminal A cleanup checks for other sessions → finds none → stops container
        //   Terminal B is still setting up but hasn't created its lock yet → container dies
        const projectId = ports.projectId(fullPath);
        if (ports.debugEnabled()) ports.report({ kind: "exec-debug", projectPath, fullPath, projectId, command: cmd });
        const { setupTool, commandTool } = resolveContainerExecTools(cmd, options.tool, ports);
        const shouldEnsureTool = commandTool !== undefined || options.tool !== undefined;
        const worktreeWorkspace = options.worktreeWorkspace === true || ports.isWorktreeWorkspace(fullPath);
        let ownershipAcquired = false;
        const failures: unknown[] = [];
        let resultStatus = 0;
        let conversationContainerName: string | undefined;
        let lostContainer = false;
        const acquire = async () => {
            const ownership = await ports.acquireOwnership({
                projectId, projectPath: fullPath, profile,
                toolName: (commandTool ?? options.tool)?.name ?? "command",
            }, (request) => {
                const runtime = ports.runtime();
                if (runtime !== "docker" && runtime !== "podman") throw ports.invalidRuntimeFailure();
                return { ...ports.inspectSessionContainer(request.projectPath, request.profile), runtime };
            });
            ownershipAcquired = true;
            return ownership;
        };
        try {
            const acquired = worktreeWorkspace
                ? await ports.familyLock(projectId, () => {
                    ports.assertWorkspace(fullPath, options.expectedWorktreeSourcePath);
                    return acquire();
                })
                : await acquire();
            const sessionLockFile = acquired.lockFile;
            let requiresLiveVerification = acquired.requiresLiveVerification === true;

            // Session credentials travel with exec. Keep the trusted port path
            // solely to verify a pre-existing legacy container.
            let clipboardSelection = await ports.ensureClipboard().catch(() => null);
            // The session's service endpoint may advance while an existing
            // container retains its exact legacy file bind. Native startup
            // still validates that mount; new clients use the selected pair.
            const clipboardMountPath = clipboardSelection?.generation
                ? ports.clipboardPortFile() : clipboardSelection?.portFile;

            const worktreeMounts = readableWorktreeMounts(fullPath, worktreeWorkspace, projectId, ports);
            if (ports.debugEnabled() && worktreeMounts.length > 0) ports.report({ kind: "mounts-debug", mounts: worktreeMounts });

            // Single docker inspect to get container status (replaces 3-4 separate docker commands)
            const targetContainer = ports.containerName(fullPath, profile);
            ports.report({ kind: "progress", phase: "checking" });
            const containerStatus = ports.containerStatus(targetContainer);
            const sessionContainerPrefix = containerPrefix(projectId, profile);
            // Start or get container (with extra mounts for worktree workspaces)
            if (!containerStatus.running) ports.report({ kind: "progress", phase: "starting" });
            ports.report({ kind: "progress", phase: "broker" });
            const brokerPort = await ports.prepareDeviceBroker(fullPath, profile).catch((error) => {
                ports.report({ kind: "broker-failed", cause: error });
                return undefined;
            });
            const recreateInsideLifecycleLock = (recreate: () => void, bindGuard: RuntimeBindGuard) => {
                if (requiresLiveVerification) {
                    const oldId = containerStatus.containerId;
                    if (!oldId || !ports.verifySessionContainerForReplacement(fullPath, oldId, bindGuard, invocationStartedContainers.has(oldId))) return false;
                    requiresLiveVerification = false;
                }
                const blockedReason = containerExecReplacementBlockReason(
                    targetContainer,
                    sessionContainerPrefix,
                    sessionLockFile,
                    containerStatus.containerId ?? "",
                    { claims: ports.sessionClaims, holdingClaims: ports.holdingClaims, status: ports.containerStatus, lockName: ports.lockName },
                );
                if (blockedReason) {
                    if (ports.debugEnabled()) ports.report({ kind: "replacement-blocked", evidence: blockedReason });
                    return false;
                }
                recreate();
                return true;
            };
            let approvedReplacement: string | undefined;
            const invocationStartedContainers = new Set<string>();
            // Once this invocation has observed a ready or positively started
            // target, later readiness retries must retain that exact identity.
            let expectedStartupContainerId = (containerStatus.running ? containerStatus.containerId : null) ?? undefined;
            let startupIntentPublished = false;
            let startup: ReturnType<ContainerExecPorts<Prepared>["prepareContainer"]>;
            const startContainer = async (
                mounts = worktreeMounts.length > 0 ? worktreeMounts : undefined,
                portFile: string | undefined = clipboardMountPath,
            ): Promise<string> => {
                const readyId = await ports.stateLock(async bindGuard => {
                    clipboardSelection = await ports.validateClipboard(clipboardSelection, bindGuard);
                    // Selection and legacy verification share this held global capability.
                    const selectedPortFile = clipboardSelection && (clipboardSelection.generation
                        ? portFile === clipboardMountPath : clipboardSelection.portFile === portFile)
                        ? portFile : undefined;
                    return ports.lifecycleLock(sessionContainerPrefix, () => {
                        let readyContainerId: string | null = null;
                        startup.start(fullPath, prepareDirectories, {
                            mounts,
                            clipboardPortFile: selectedPortFile,
                            profile,
                            replacementGuard: recreate => recreateInsideLifecycleLock(recreate, bindGuard),
                            assertReplacementApproved: replacement => {
                                if (replacement.containerId !== approvedReplacement) throw new ContainerReplacementUnapprovedError(replacement);
                            },
                            onReady: (containerId, handoff) => {
                                requiresLiveVerification = false;
                                readyContainerId = containerId;
                                expectedStartupContainerId = containerId;
                                if (handoff.startedByInvocation) invocationStartedContainers.add(containerId);
                                ports.publishSessionReadyInHeldLifecycleLock(containerId, {
                                    startedByInvocation: invocationStartedContainers.has(containerId),
                                });
                            },
                            expectedRunningId: expectedStartupContainerId,
                            onStarted: (containerId) => {
                                expectedStartupContainerId = containerId;
                                invocationStartedContainers.add(containerId);
                                ports.recordSessionOwnStartInHeldLifecycleLock(containerId);
                                // From here on another session knows that the setup is due, also if this one is stopped.
                                ports.containerSetup(containerId).begin();
                            },
                            bindGuard,
                            onBeforeMutation: () => {
                                if (startupIntentPublished || invocationStartedContainers.size > 0) return;
                                ports.beginSessionStartupInHeldLifecycleLock();
                                startupIntentPublished = true;
                            },
                            onNothingStarted: () => {
                                if (!startupIntentPublished || invocationStartedContainers.size > 0) return;
                                ports.withdrawSessionStartupInHeldLifecycleLock();
                                startupIntentPublished = false;
                            },
                        });
                        if (!readyContainerId) {
                            throw ports.handoffFailure();
                        }
                        return readyContainerId;
                    });
                });
                await ports.confirmOwnership();
                startup.initialize(readyId);
                return readyId;
            };
            const projectMountPath = `/project/${projectId}`;
            // A running container is not necessarily setup-ready. Hold the distinct
            // setup lock from start/handoff through the complete preparation phase, so
            // a simultaneous joiner cannot exec while the creator is still installing
            // commands or configuring the container.
            ports.report({ kind: "progress", phase: "setup" });
            const prepare = () => ports.setupLock(sessionContainerPrefix, async () => {
                // An update keeps the containers. Only one that has to be made needs the newest image.
                startup = ports.prepareContainer(approvedReplacement ? undefined : containerStatus.containerId ?? undefined);
                let readyContainerName = await startContainer();
                await ports.confirmOwnership();
                ports.configLock(() => ports.restoreConfig(readyContainerName, profile), profile);

                // Skip heavy setup if an earlier session finished it for this run of the
                // container. A session that was stopped in between leaves no record.
                const setup = ports.containerSetup(readyContainerName);
                // A session of an earlier version set the container up without a record, or some project tools failed. While others work in it, nothing is installed
                // under their hands: the setup waits for a start without them.
                const leave = setup.state === "unknown" && !invocationStartedContainers.has(readyContainerName)
                    && ports.sessionClaims(sessionContainerPrefix, sessionLockFile).some(claim => claim !== ports.lockName(sessionLockFile));
                const needsSetup = setup.state !== "complete" && !leave;
                if (needsSetup) {
                    setup.begin();
                    // Setup steps. spawnSync blocks the event loop so wrapping in Promise.all
                    // doesn't actually parallelize — run each step with its own progress line
                    // so the user can see exactly where time is being spent.
                    ports.report({ kind: "progress", phase: "uv" });
                    ports.ensureUv(readyContainerName);

                    ports.report({ kind: "progress", phase: "mcp" });
                    const forwardedMcp = await ports.buildMcpConfig(profile, () => ports.restoreConfig(readyContainerName, profile));

                    ports.report({ kind: "progress", phase: "proxy" });
                    ports.setupProxy(readyContainerName);

                    if (forwardedMcp.length > 0) {
                        ports.report({ kind: "mcp-forwarded", names: forwardedMcp });
                    }

                    // Verify container is still running before exec.
                    readyContainerName = await ensureContainerExecSetupAvailable(
                        readyContainerName, () => startContainer(undefined, undefined),
                        { running: ports.containerRunning, restarted: () => ports.report({ kind: "restarted" }) },
                    );
                    await ports.confirmOwnership();
                } else {
                    // Only rebuild MCP config (lightweight, may have changed)
                    const forwardedMcp = await ports.buildMcpConfig(profile, () => ports.restoreConfig(readyContainerName, profile));
                    if (forwardedMcp.length > 0) {
                        ports.report({ kind: "mcp-forwarded", names: forwardedMcp });
                    }
                }

                if (needsSetup) {
                    ports.report({ kind: "progress", phase: "mise" });
                    const installed = ports.installProjectTools(readyContainerName, projectMountPath);
                    // Others go by this record. An installation that Ctrl+C ended can look like one that succeeded.
                    await ports.confirmOwnership();
                    if (installed !== false) setup.finish(readyContainerName);
                    else setup.postpone(readyContainerName);
                }

                // This is deliberately the final restart-capable readiness step. A
                // late setup checkpoint may have returned a replacement container, so
                // prove/install the requested command against that final pinned ID.
                if (shouldEnsureTool) {
                    ports.report({ kind: "progress", phase: "tools" });
                    readyContainerName = await ensureContainerExecTools(
                        readyContainerName, setupTool, () => startContainer(undefined, undefined),
                        { running: ports.containerRunning, install: ports.installTools, restarted: () => ports.report({ kind: "restarted" }), installFailure: cause => ports.setupToolFailure(cause) },
                    );
                    await ports.confirmOwnership();
                }
                if (commandTool?.name === "claude") {
                    // Re-verify after mise because a project shim can replace the fixed
                    // command path while setup owns the readiness lock.
                    ports.ensureClaude(readyContainerName);
                } else if (commandTool?.name === "codex") {
                    ports.configLock(() => ports.prepareCodexConfig(readyContainerName, profile), profile);
                    ports.assertCodexState(readyContainerName, profile);
                    ports.ensureCodexHarness(readyContainerName, profile);
                }
                ports.report({ kind: "progress", phase: "clipboard" });
                ports.syncClipboard(readyContainerName);
                // Runs for new, restarted, reused and deferred containers alike, on the final ID.
                ports.ensureSocketAccess(readyContainerName);
                return readyContainerName;
            }).catch(async (error) => {
                // A native start may succeed before its subsequent setup helper fails.
                // Settle that captured start's guardian authorization before cleanup.
                try {
                    await ports.confirmOwnership();
                } catch {
                    try {
                        ports.report({ kind: "ownership-unconfirmed" });
                    } catch { /* A diagnostic must not replace the setup failure. */ }
                }
                if (ports.isRestartRequired(error) || error instanceof ContainerReplacementUnapprovedError) throw error;
                throw ports.setupFailure(error);
            });
            let containerName: string | undefined;
            while (containerName === undefined) {
                try { containerName = await prepare(); } catch (error) {
                    if (!(error instanceof ContainerReplacementUnapprovedError)) throw error;
                    // No lock is held here: other terminals go on while the user thinks.
                    const answer = options.interactive === false ? undefined : await ports.askReplacement(error.replacement);
                    if (!answer) throw new ContainerReplacementDeclinedError(replacementDeclined(error.replacement, answer === false, ports.runtime(), ports.startCommand(fullPath, profile)), error.replacement.reason);
                    approvedReplacement = error.replacement.containerId;
                }
            }

            const clipboard = ports.clipboardConnection(clipboardSelection);
            const resolvedCmd = await attachContainerExecClipboardImage(
                fullPath, cmd, commandTool, { ...clipboard, url: clipboard.hostUrl ?? clipboard.url }, containerName, ports.attachClipboardImage,
            );
            // Ordinary commands do not depend on paste; keep synchronization in
            // the background while coding tools retain the first-sync gate.
            try { ports.startClipboardBridge(containerName, clipboard, { required: commandTool !== undefined }); }
            catch (cause) { ports.report({ kind: "clipboard-unavailable", cause }); }
            const environment = ports.observeCommandEnvironment();
            if (environment.skippedKeys.length > 0) ports.report({ kind: "environment-skipped", keys: environment.skippedKeys });
            const envEntries: Array<[string, string]> = [
                [...environment.containerMarker],
                ...environment.forwarded,
                ["MISE_TRUSTED_CONFIG_PATHS", projectMountPath],
            ];
            if (!environment.hostLangPresent) envEntries.push(["LANG", "en_US.UTF-8"]);
            envEntries.push(["TZ", environment.hostTimezone || environment.observedTimezone || "UTC"]);
            if (brokerPort !== undefined) envEntries.push(["CCC_DEVICE_BROKER_PORT", String(brokerPort)]);
            if (clipboard.url) {
                envEntries.push(["CCC_CLIPBOARD_URL", clipboard.url]);
                if (clipboard.token) envEntries.push(["CCC_CLIPBOARD_TOKEN", clipboard.token]);
                if (clipboard.generation) envEntries.push(["CCC_CLIPBOARD_GENERATION", clipboard.generation]);
            }
            // Tool compatibility overrides follow host forwarding; explicit session overrides win last.
            if (commandTool?.needsNodeRuntime) {
                envEntries.push(["MISE_NODE_VERSION", "24"], ["BASH_ENV", "/home/ccc/.bashrc_hooks"]);
            }
            if (commandTool?.name === "claude") {
                envEntries.push(["CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS", "1"]);
            }
            if (clipboard.url && clipboard.token && clipboard.generation
                && (commandTool?.name === "claude" || commandTool?.name === "codex")) {
                envEntries.push(["BROWSER", "/usr/local/bin/ccc-open-url"]);
            }
            if (options.env) envEntries.push(...Object.entries(options.env));

            let preparationStatus: number | null = null;
            let prepared: Prepared | undefined;
            try {
                prepared = await ports.prepareCommand({
                    runtime: ports.runtime(), target: containerName, workdir: projectMountPath,
                    environment: envEntries,
                    ...(options.routed ? { routed: true } : {}),
                    command: commandTool?.name === "claude"
                        ? { kind: "claude", arguments: cmd.slice(1) }
                        : { kind: "command", arguments: resolvedCmd },
                });
                if (commandTool?.name === "codex" && options.interactive !== false) {
                    const preparation = ports.prepareCodexCommand(prepared);
                    if (!preparation.ok) preparationStatus = preparation.status;
                    if (!preparation.ok || preparation.reason) ports.report({ kind: "codex-preparation", result: preparation });
                }
                // Terminal observation follows preparation even for a refused Codex launch.
                const terminal = options.interactive !== false && ports.terminalReady();

                await ports.confirmOwnership();
                if (preparationStatus === null) {
                    ports.setCleanupEnabled(true);
                    await ports.confirmOwnership();
                    resultStatus = await ports.launchCommand(prepared, { interactive: options.interactive !== false, terminal });
                    // Asked before the end of this session stops the container itself. One that is just ending is still listed as running.
                    lostContainer = (resultStatus === KILLED || resultStatus === CUT_OFF) && !ports.containerAnswers(containerName);
                    // 127 can also come from inside the command, as from a script that misses something.
                    if (resultStatus === 127 && !commandTool && !ports.hasProgram(containerName, projectMountPath, cmd[0])) ports.report({ kind: "program-missing", name: cmd[0], shell: options.shell ?? "ccc shell" });
                } else {
                    resultStatus = preparationStatus;
                }
            } catch (error) {
                failures.push(error);
            } finally {
                try {
                    ports.configLock(() => ports.restoreConfig(containerName, profile), profile);
                } catch (error) {
                    try {
                        ports.report({ kind: "restore-failed", cause: error });
                    } catch { /* A diagnostic must not replace the command outcome. */ }
                }
                try { if (prepared !== undefined) ports.disposeCommand(prepared); }
                catch (error) { failures.push(error); }
            }
            conversationContainerName = containerName;
        } catch (error) {
            failures.push(error);
        } finally {
            if (ownershipAcquired) {
                try { ports.cleanupSession(); }
                catch (first) {
                    // Whoever took the container away may have done so while this session was about to stop it. Then the next look finds it gone.
                    if (!lostContainer) failures.push(first);
                    else try { ports.cleanupSession(); } catch (error) { failures.push(error); }
                }
            }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw new AggregateError(failures, "Container command and finalization failed", { cause: failures[0] });

        // An engine that is gone has failed the end of the session above, with words of its own.
        if (lostContainer) ports.report({ kind: "container-lost" });
        if (ports.debugEnabled() && conversationContainerName !== undefined) ports.reportConversationFiles(conversationContainerName, projectId);

        return resultStatus;
    }

    return { exec };
}
