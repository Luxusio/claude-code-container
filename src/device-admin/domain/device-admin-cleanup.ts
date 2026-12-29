import { endedRecording } from "@ccc/device-lab/providers/domain/lifecycle/machine-state.mjs";

export const MACHINE_STOP_LIMIT_MS = 60_000;
/** The clean-up of a session cannot shut these down. The device broker can. */
export const VIRTUAL_MACHINE_LEFT_RUNNING = "virtual-machine-left-running";
export interface CleanupBackend { stateKey: string; name: string }
export type CleanupRecord = Record<string, unknown> & { id?: string; status?: string };
export type CleanupCommandResult = { command: string; status: number | null; stderr?: string; stdout?: string };
export type CleanupDeviceResult = { id: string; backend: string; previousStatus: string; status: "stopped" | "skipped" | "failed"; commands: CleanupCommandResult[]; reason?: string };
export type OwnedCleanupRuntime = { label: "appium" | "recording" | "runtime"; runtime: Record<string, unknown>; signal: "SIGINT" | "SIGTERM"; signalDirectly: boolean };
export type CleanupStopEffect =
    | { kind: "android-recording-stop"; emulator: true; ownerId: string; device: CleanupRecord }
    | { kind: "android-recording-stop"; emulator: false; ownerId: string; device: CleanupRecord }
    | { kind: "android-emulator-stop"; emulator: true; ownerId: string; device: CleanupRecord }
    | { kind: "ios-simulator-stop"; ownerId: string; device: CleanupRecord }
    | { kind: "windows-sandbox-stop"; ownerId: string; device: CleanupRecord }
    | { kind: "macos-instance-stop"; ownerId: string; device: CleanupRecord };
export type CleanupStopEffectsResult = { ok: boolean; commands: CleanupCommandResult[]; reason?: string };
export type CleanupAllProjectsResult = { ok: boolean; projects: { ownerId: string; results: CleanupDeviceResult[] }[] };

export function windowsSandboxClaimMatchesOwnerDevice(
    ownerId: string,
    device: CleanupRecord,
    current: Readonly<Record<string, unknown>> | null,
): boolean {
    const expectedClaimId = device.singletonClaimId;
    const legacy = expectedClaimId === null || expectedClaimId === undefined;
    if (!legacy && (typeof expectedClaimId !== "string" || !expectedClaimId)) return false;
    if (!current) return legacy;
    const sameGeneration = legacy ? current.claimId === undefined : current.claimId === expectedClaimId;
    const sameOwner = current.ownerId === ownerId;
    const sameDevice = !device.id || !current.deviceId || current.deviceId === device.id;
    const sameSandbox = typeof device.sandboxId !== "string" || !current.sandboxId || current.sandboxId === device.sandboxId;
    return sameGeneration && sameOwner && sameDevice && sameSandbox;
}

export function lifecycleActive(device: CleanupRecord): boolean {
    return ["running", "starting", "booted"].includes(device.status || "");
}

export function appiumServerPid(device: CleanupRecord): unknown {
    const appium = device.appium as { serverPid?: unknown } | null | undefined;
    return appium?.serverPid;
}

/** One that ended keeps its record until its file was fetched. */
export function recordingOpen(device: CleanupRecord): boolean {
    const recording = device.recording as { active?: unknown } | null | undefined;
    return Boolean(recording) && recording?.active !== false;
}

export function hasVolatileProcessMetadata(device: CleanupRecord): boolean {
    return Boolean(device.pid || appiumServerPid(device) || recordingOpen(device) || device.appium);
}

export function ownedCleanupRuntimes(device: CleanupRecord): OwnedCleanupRuntime[] {
    const runtimes: OwnedCleanupRuntime[] = [];
    const recording = device.recording;
    if (recording && typeof recording === "object" && !Array.isArray(recording)) {
        const metadata = recording as Record<string, unknown>;
        if (typeof metadata.runtimeId === "string" && typeof metadata.pid === "number" && metadata.processIdentity) {
            runtimes.push({ label: "recording", runtime: metadata, signal: "SIGINT", signalDirectly: true });
        }
    }
    const appium = device.appium;
    if (appium && typeof appium === "object" && !Array.isArray(appium)) {
        const metadata = appium as Record<string, unknown>;
        if ((metadata.processOwner === "device-lab-mcp" && metadata.startedBy === "direct-provider"
                || metadata.authority === "host-broker" && metadata.processOwner === "host-broker" && metadata.startedBy === "broker.appium.start")
            && typeof metadata.runtimeId === "string"
            && typeof metadata.serverPid === "number"
            && metadata.processIdentity) {
            runtimes.push({
                label: "appium",
                runtime: { ...metadata, pid: metadata.serverPid },
                signal: "SIGTERM",
                signalDirectly: true,
            });
        }
    }
    const runtime = device.runtime;
    if (runtime && typeof runtime === "object" && !Array.isArray(runtime)) {
        const metadata = runtime as Record<string, unknown>;
        if (typeof metadata.runtimeId === "string" && typeof metadata.pid === "number" && metadata.processIdentity) {
            runtimes.push({ label: "runtime", runtime: metadata, signal: "SIGTERM", signalDirectly: false });
        }
    }
    return runtimes;
}

export function lifecycleStopRequired(backend: CleanupBackend, device: CleanupRecord): boolean {
    if (!lifecycleActive(device)) return false;
    if (backend.stateKey === "android-device" || backend.stateKey === "ios-device") return false;
    return true;
}

export function runsOnHyperV(backend: CleanupBackend): boolean {
    return backend.stateKey === "windows-vm" || backend.stateKey === "linux-vm";
}

export function cleanedDevice(backend: CleanupBackend, device: CleanupRecord, endedAt: string): CleanupRecord {
    return {
        ...device,
        status: backend.stateKey === "android-device" || backend.stateKey === "ios-device" ? "detached" : "stopped",
        pid: null,
        appium: null,
        recording: endedRecording(device.recording as { active?: unknown } | null | undefined, endedAt),
        updatedAt: endedAt,
    };
}

export function shouldCleanupDevice(backend: CleanupBackend, device: CleanupRecord): boolean {
    if ((backend.stateKey === "android-device" || backend.stateKey === "ios-device") && device.status === "attached") return true;
    return lifecycleActive(device) || hasVolatileProcessMetadata(device);
}

