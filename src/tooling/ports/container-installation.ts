import type { NpmToolChange } from "../domain/npm-tool-script.js";

export type ContainerToolFailureReason = "timeout" | "failure";
export type ContainerToolEffect<Evidence> =
    | { kind: "succeeded" }
    | { kind: "failed"; reason: ContainerToolFailureReason; evidence: Evidence };
export type ClaudeProbeObservation<Evidence> =
    | { kind: "valid" }
    | { kind: "restored"; version: string }
    | { kind: "install-needed" }
    | { kind: "invalid" }
    | { kind: "failed"; reason: ContainerToolFailureReason; evidence: Evidence };
export type ClaudeConfirmation<Evidence> =
    | { kind: "usable" }
    | { kind: "unusable"; evidence: Evidence };
export type NpmWrapperObservation<Evidence> =
    | { kind: "present" }
    /** The launcher is there, but nobody recorded that the tool behind it is whole. */
    | { kind: "unchecked" }
    | { kind: "missing" }
    | { kind: "failed"; reason: ContainerToolFailureReason; evidence: Evidence };
export type NpmCacheObservation<Evidence> =
    | { kind: "ready" }
    | { kind: "missing" }
    /** It is there and does not run. */
    | { kind: "broken"; reason: string; evidence: Evidence }
    | { kind: "invalid" }
    | { kind: "failed"; reason: ContainerToolFailureReason; evidence: Evidence };
export type DependencyObservation<Evidence> =
    | { kind: "available" }
    | { kind: "missing" }
    | { kind: "failed"; reason: ContainerToolFailureReason; evidence: Evidence };

export interface NpmInstallationDefinition {
    readonly cmd: string;
    readonly pkg: string;
}
export interface BubblewrapSession<Evidence> {
    probe(): DependencyObservation<Evidence>;
    updatePackageIndex(): ContainerToolEffect<Evidence>;
    install(): ContainerToolEffect<Evidence>;
}
export type ContainerToolMutation =
    | "claude-install" | "npm-cache"
    | "npm-runtime" | "npm-install" | "npm-wrapper"
    | "bubblewrap-probe" | "bubblewrap-update" | "bubblewrap-install"
    | "bubblewrap-confirmation";
export type ContainerToolFailure =
    | { kind: "claude-probe-failed"; reason: ContainerToolFailureReason }
    | { kind: "claude-probe-invalid" }
    | { kind: "claude-confirmation-failed" }
    | { kind: "npm-definition-missing"; toolName: string }
    | { kind: "npm-wrapper-failed"; reason: ContainerToolFailureReason }
    | { kind: "npm-cache-invalid"; command: string }
    | { kind: "npm-still-broken"; command: string; detail: string }
    | { kind: "uv-probe-failed"; reason: ContainerToolFailureReason }
    | { kind: "mutation-failed"; mutation: ContainerToolMutation; reason: ContainerToolFailureReason; command?: string };
export type ContainerToolEvent =
    | { kind: "claude-restored"; version: string }
    | { kind: "claude-installing" }
    | { kind: "npm-installing"; command: string }
    | { kind: "npm-repairing"; command: string; reason: string }
    | { kind: "bubblewrap-installing" }
    | { kind: "uv-installing" }
    | { kind: "uv-missing"; reason: ContainerToolFailureReason };

/** Native handles and evidence are opaque; applications consume finite facts. */
export interface ContainerToolInstallationPorts<ProbeHandle, Evidence = unknown> {
    prepareClaudeProbe(): ProbeHandle;
    probeClaude(target: string, probe: ProbeHandle): ClaudeProbeObservation<Evidence>;
    confirmClaude(target: string, probe: ProbeHandle): ClaudeConfirmation<Evidence>;
    installClaude(target: string): ContainerToolEffect<Evidence>;
    getNpmTools(): NpmInstallationDefinition[];
    probeNpmWrapper(target: string, tool: NpmInstallationDefinition): NpmWrapperObservation<Evidence>;
    probeNpmCache(target: string, tool: NpmInstallationDefinition): NpmCacheObservation<Evidence>;
    /** Installs Node 24 where none is installed yet. */
    installNpmRuntime(target: string): ContainerToolEffect<Evidence>;
    installNpm(target: string, tool: NpmInstallationDefinition, change: NpmToolChange): ContainerToolEffect<Evidence>;
    writeNpmWrapper(target: string, tool: NpmInstallationDefinition): ContainerToolEffect<Evidence>;
    createBubblewrapSession(target: string): BubblewrapSession<Evidence>;
    probeUv(target: string): DependencyObservation<Evidence>;
    installUv(target: string): ContainerToolEffect<Evidence>;
    report(event: ContainerToolEvent): undefined;
    fail(failure: ContainerToolFailure, evidence?: Evidence): never;
}
