import type { ToolDefinition } from "../../tooling/domain/index.js";
import type { CodexLaunchSemanticPreparation } from "../../tooling/domain/index.js";
import type { SessionAcquisitionRequest, SessionAcquisitionInspection, SessionAcquisitionResult, SessionContainerInspection } from "../../session/ports/index.js";
import type { ClipboardSelection } from "../../clipboard/domain/index.js";
import type { RuntimeBindGuard } from "../../runtime/ports/index.js";

import type { ContainerReplacement } from "../domain/container-replacement.js";

export interface ContainerExecOptions {
    /** The user named the profile for this CLI. Keys of the host environment would replace its login. */
    routed?: boolean;
    interactive?: boolean;
    /** What the user types to open a shell in the same container. */
    shell?: string;
    env?: Record<string, string>;
    tool?: ToolDefinition;
    worktreeWorkspace?: boolean;
    expectedWorktreeSourcePath?: string;
}
export interface ContainerExecStatus { exists: boolean; running: boolean; containerId: string | null; imageId: string | null; }
export interface ContainerExecMount {
    readonly?: boolean;
    hostPath: string;
    containerPath: string;
    identity: { realpath: string; dev: string; ino: string };
}
export interface ContainerExecReadinessPorts {
    running(id: string, target: "id"): boolean;
    install(id: string, tool: ToolDefinition): void;
    restarted(): void;
    installFailure(cause: unknown): Error;
}
export interface ContainerExecReplacementPorts {
    claims(prefix: string, currentLockFile: string): string[];
    /** Without sessions that only wait. This is enough while the container is stopped. */
    holdingClaims(prefix: string, currentLockFile: string): string[];
    status(name: string): ContainerExecStatus;
    lockName(path: string): string;
}
export type ContainerExecReplacementReason =
    | { reason: "ownership-unverified" | "identity-absent" | "identity-changed" }
    | { reason: "other-claims"; claims: string[] };
export interface ContainerExecClipboardConnection { url?: string; hostUrl?: string; token?: string; generation?: string; }
export interface ContainerExecEnvironmentFacts {
    forwarded: Array<[string, string]>;
    skippedKeys: string[];
    containerMarker: readonly [string, string];
    hostLangPresent: boolean;
    hostTimezone?: string;
    observedTimezone?: string;
}
export interface ContainerExecCommandIntent {
    routed?: boolean;
    runtime: "docker" | "podman";
    target: string;
    workdir: string;
    environment: Array<[string, string]>;
    command: { kind: "claude" | "command"; arguments: string[] };
}
export type ContainerExecCodexPreparation =
    | Omit<Extract<CodexLaunchSemanticPreparation, { ok: true }>, "command">
    | Omit<Extract<CodexLaunchSemanticPreparation, { ok: false }>, "command">;
export type ContainerExecReport =
    | { kind: "progress"; phase: "checking" | "starting" | "broker" | "setup" | "waiting" | "uv" | "mcp" | "proxy" | "mise" | "tools" | "clipboard" }
    | { kind: "exec-debug"; projectPath: string; fullPath: string; projectId: string; command: string[] }
    | { kind: "mounts-debug"; mounts: ContainerExecMount[] }
    | { kind: "replacement-blocked"; evidence: ContainerExecReplacementReason }
    | { kind: "broker-failed" | "restore-failed"; cause: unknown }
    | { kind: "ownership-unconfirmed" | "restarted" | "container-lost" }
    | { kind: "mcp-forwarded"; names: string[] }
    | { kind: "environment-skipped" | "environment-multiline"; keys: string[] }
    | { kind: "clipboard-unavailable"; cause: unknown }
    | { kind: "program-missing"; name: string; shell: string }
    | { kind: "codex-preparation"; result: ContainerExecCodexPreparation };
export interface ContainerWorkspacePorts {
    ensureRuntime(): void;
    resolveProject(path: string): string;
    ensureDirectories(profile?: string): void;
    ensureProjectTools(path: string): Promise<void>;
    projectId(path: string): string;
    debugEnabled(): boolean;
    terminalReady(): boolean;
    runtime(): "docker" | "podman";
    tool(name: string): ToolDefinition | undefined;
    defaultTool(): ToolDefinition;
    isWorktreeWorkspace(path: string): boolean;
    assertWorkspace(path: string, sourcePath?: string): void;
}
export interface ContainerOwnershipPorts {
    familyLock<T>(projectId: string, operation: () => Promise<T> | T): Promise<T>;
    acquireOwnership(request: SessionAcquisitionRequest, inspect: (request: SessionAcquisitionRequest) => SessionAcquisitionInspection): Promise<SessionAcquisitionResult>;
    inspectSessionContainer(path: string, profile?: string): SessionContainerInspection;
    /** `startedHere`: this invocation started it, so nobody else needs it for running. */
    verifySessionContainerForReplacement(projectPath: string, exactOldId: string, bindGuard: RuntimeBindGuard, startedHere: boolean): boolean;
}
export interface ContainerClipboardPorts {
    ensureClipboard(): Promise<ClipboardSelection | null>;
    validateClipboard(selection: ClipboardSelection | null, guard: RuntimeBindGuard): Promise<ClipboardSelection | null>;
    clipboardPortFile(): string;
    clipboardConnection(selection: ClipboardSelection | null): ContainerExecClipboardConnection;
}
/** What one start of a project container needs. Every value has a name, so nobody can replace the wrong one. */
export interface ContainerStartOptions {
    mounts?: ContainerExecMount[];
    clipboardPortFile?: string;
    profile?: string;
    /** The container was recreated because of missing mounts. It is as new, so every setup step must run again. */
    onRecreate?(): void;
    /** Asked immediately before an existing container is replaced, which loses the files in it. Answers whether that happened.
     *  The caller holds the lifecycle lock and refuses while another live or indeterminate CCC session owns the container. */
    replacementGuard: (recreate: () => void) => boolean;
    /** Called right before the first change of a replacement. Throws unless the user agreed to it. */
    assertReplacementApproved: (replacement: ContainerReplacement) => void;
    /** Receives the pinned ID and whether this start began it, under its lock. */
    onReady(id: string, handoff: { startedByInvocation: boolean }): void;
    /** ID of a container that was observed running before this start. */
    expectedRunningId?: string;
    /** Publishes the exact started ID before helper setup can fail. */
    onStarted(id: string): void;
    /** Qualified global bind-publication guard, explicitly handed across the application ports. */
    bindGuard?: RuntimeBindGuard;
    /** Publishes intent immediately before this start first changes retained state or containers. */
    onBeforeMutation?(): void;
    /** After such an intent: the engine answered that no container runs, so nobody has to look after one. */
    onNothingStarted?(): void;
}
export interface ContainerLifecyclePorts {
    /** Throws for a folder that a container could not read. */
    assertReadable(folders: readonly string[]): void;
    worktreeMounts(path: string, required: boolean, mountPath: string): ContainerExecMount[];
    containerName(path: string, profile?: string): string;
    containerStatus(name: string): ContainerExecStatus;
    sessionClaims(prefix: string, currentLockFile: string): string[];
    holdingClaims(prefix: string, currentLockFile: string): string[];
    lockName(path: string): string;
    /** Asks whether the files of a container may be lost. `undefined`: nobody can answer here. */
    askReplacement(replacement: ContainerReplacement): Promise<boolean | undefined>;
    /** The command that starts CCC for this container in a terminal, with the shell it is for. */
    startCommand(path: string, profile?: string): string;
    /** Answers the port of the device broker for this session, unless it is the one that every container knows. */
    prepareDeviceBroker(path: string, profile?: string): Promise<number | undefined>;
    /** `existing`: a container that is there. It keeps its own image, so none is pulled or built for it. */
    prepareContainer(existing?: string): { start: (path: string, ensureDirectories: () => void, options: ContainerStartOptions) => string; initialize(id: string): void;
        /** Throws unless a new container of this project could start now. Changes no container. */
        tryNewOne(path: string, ensureDirectories: () => void, options: Pick<ContainerStartOptions, "mounts" | "profile" | "bindGuard">): void };
    stateLock<T>(operation: (guard: RuntimeBindGuard) => Promise<T> | T): Promise<T>;
    lifecycleLock<T>(prefix: string, operation: () => Promise<T> | T): Promise<T>;
    setupLock<T>(prefix: string, operation: () => Promise<T> | T): Promise<T>;
}
export interface ContainerPublicationPorts {
    beginSessionStartupInHeldLifecycleLock(): void;
    withdrawSessionStartupInHeldLifecycleLock(): void;
    recordSessionOwnStartInHeldLifecycleLock(id: string): void;
    publishSessionReadyInHeldLifecycleLock(id: string, handoff: { startedByInvocation: boolean }): void;
    setCleanupEnabled(enabled: boolean): void;
    confirmOwnership(): Promise<void>;
}
/** The setup of one run of a container, see container/adapters/setup-record.ts. */
export interface ContainerSetupRecord {
    /** "unknown": begun by a CCC of an earlier version, which wrote nothing down, or by nobody. */
    state: "complete" | "begun" | "unknown";
    begin(): void;
    /** Writes down that it is finished, unless the container was started again or replaced meanwhile. */
    finish(id: string): void;
    /** It ran to its end and something of it failed: due again, but not beside other sessions, which work in the container already. */
    postpone(id: string): void;
}
export interface ContainerProvisioningPorts {
    containerSetup(id: string): ContainerSetupRecord;
    configLock<T>(operation: () => T, profile?: string): T;
    restoreConfig(id: string, profile?: string): void;
    ensureUv(id: string): void;
    buildMcpConfig(profile: string | undefined, restoreAccess: () => void): string[] | Promise<string[]>;
    setupProxy(id: string): void;
    containerRunning(id: string, target: "id"): boolean;
    /** Whether a command can run in it at this moment. */
    containerAnswers(id: string): boolean;
    installTools(id: string, tool: ToolDefinition): void;
    ensureClaude(id: string): void;
    prepareCodexConfig(id: string, profile?: string): void;
    assertCodexState(id: string, profile?: string): void;
    ensureCodexHarness(id: string, profile?: string): void;
    syncClipboard(id: string): void;
    ensureSocketAccess(id: string): void;
    isRestartRequired(error: unknown): boolean;
    attachClipboardImage(path: string, command: string[], options: { enabled: boolean; clipboardUrl?: string; clipboardToken?: string; target: string }): Promise<{ args: string[] }>;
    /** `false`: it was interrupted. A tool that could not be installed is only reported. */
    installProjectTools(target: string, workdir: string): boolean | void;
    startClipboardBridge(target: string, connection: ContainerExecClipboardConnection, readiness?: { required: boolean }): void;
}
export interface ContainerCommandPorts<Prepared> {
    observeCommandEnvironment(): ContainerExecEnvironmentFacts;
    prepareCommand(intent: ContainerExecCommandIntent): Prepared | Promise<Prepared>;
    prepareCodexCommand(prepared: Prepared): ContainerExecCodexPreparation;
    /** `false` only if the container says that it has none of this name. */
    hasProgram(target: string, workdir: string, name: string): boolean;
    launchCommand(prepared: Prepared, interaction: { interactive: boolean; terminal: boolean }): Promise<number>;
    disposeCommand(prepared: Prepared): void;
}
export interface ContainerReportingPorts {
    reportConversationFiles(target: string, projectId: string): void;
    setupFailure(cause: unknown): Error;
    setupToolFailure(cause: unknown): Error;
    handoffFailure(): Error;
    invalidRuntimeFailure(): Error;
    cleanupSession(): void;
    report(report: ContainerExecReport): void;
}

export interface ContainerExecPorts<Prepared> extends ContainerWorkspacePorts, ContainerOwnershipPorts,
    ContainerClipboardPorts, ContainerLifecyclePorts, ContainerPublicationPorts, ContainerProvisioningPorts,
    ContainerCommandPorts<Prepared>, ContainerReportingPorts {}
