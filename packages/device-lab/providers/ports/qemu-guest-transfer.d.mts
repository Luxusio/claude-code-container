import type { QemuLab, QemuFailure, QemuExecution } from "./qemu-lifecycle.mjs";
export type { QemuLab, QemuFailure } from "./qemu-lifecycle.mjs";
export interface QemuGuestTransferArgs {
    labId?: unknown;
    guestPath?: unknown;
    sourcePath?: unknown;
    destinationPath?: unknown;
    replace?: unknown;
    dryRun?: unknown;
    /** `guestPath` names one file and not a folder. */
    file?: unknown;
    maxFiles?: unknown;
    maxFileBytes?: unknown;
    maxTotalBytes?: unknown;
}
export interface QemuCopyPolicy {
    maxFiles: number;
    maxFileBytes: number;
    maxTotalBytes: number;
}
export interface QemuCopyPlan {
    ok: true;
    sourceRoot: string;
    rootIsFile: boolean;
    files: {
        absPath: string;
        relPath: string;
        size: number;
    }[];
    totalBytes: number;
    skipped?: { path: string; reason: string }[];
}
export interface QemuGuestTransport {
    action: "push" | "pull";
    labId: string;
    guestPath: string;
    allowedGuestRoots: string[];
    replace: boolean;
    /** Name of the only file. `guestPath` is its whole path in the guest. */
    file?: string;
    sourcePath?: string;
    stagedPath?: string;
    destinationPath?: string;
    files?: number;
    bytes?: number;
}
/** A settled native transport observation; deferred results are not admitted. */
export interface QemuGuestTransportResult {
    ok: boolean;
    then?: never;
    action?: string;
    kind?: string;
    step?: string;
    error?: string;
    message?: string;
    missing?: string[];
    result?: QemuExecution | null;
    copied?: boolean;
    pulled?: boolean;
    command?: string;
    args?: string[];
    socketPath?: string;
}
export type QemuGuestTransportOutcome = QemuGuestTransportResult | null | undefined;
export interface QemuFileOperation {
    type: string;
    guestPath?: string;
    sourcePath?: string;
    destinationPath?: string;
    stagedPath?: string;
    files?: number;
    bytes?: number;
    completedAt: unknown;
    error?: string;
}
export interface QemuGuestTransferPorts {
    ownerId(): string;
    readLab(labId: string): {
        ok: true;
        lab: QemuLab;
    } | QemuFailure;
    allowedGuestRoots(): unknown;
    pathWithinRoots(roots: string[], path: string): boolean;
    workspaceRoot(): string;
    sourcePathFacts(path: string): {
        sourcePath: string;
        allowedRoots: string[];
        withinRoots: boolean;
    };
    workspacePathFacts(lab: QemuLab): {
        workspaceDir: string;
        insideLab: boolean;
    };
    defaultPullDestination(lab: QemuLab, name: string): string;
    destinationTimestamp(): string;
    resolvePullDestination(lab: QemuLab, path: unknown): {
        ok: true;
        destinationPath: string;
    } | QemuFailure;
    scanCopySource(path: string, policy: QemuCopyPolicy): QemuCopyPlan | QemuFailure;
    copyPlan(plan: QemuCopyPlan, destination: string, replace: boolean): {
        ok: true;
        destinationPath: string;
        files: number;
        bytes: number;
    } | QemuFailure;
    transportRunner(lab: QemuLab): ((transport: QemuGuestTransport) => QemuGuestTransportOutcome) | null;
    preflightTransport(lab: QemuLab, transport: QemuGuestTransport): {
        ok: true;
    } | QemuFailure;
    exists(path: string): boolean;
    removeDirectory(path: string): undefined;
    ensureDirectory(path: string): undefined;
    /** A folder beside the destination, where nothing is yet. */
    pullStage(destination: string): string;
    /** Takes the place of the destination, which stays when that fails. */
    publishDirectory(stage: string, destination: string): undefined;
    removeSkipped(stage: string, path: string): undefined;
    writeLab(lab: QemuLab): undefined;
    clock(): unknown;
}
