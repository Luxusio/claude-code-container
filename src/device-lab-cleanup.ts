import { releaseLocksOfEndedContainers } from "./device-lab-container-locks.js";
import { createDeviceAdminPhysicalTransition } from "./device-admin/application/device-admin-delete.js";
import type { DeviceAdminPhysicalTransitionPorts } from "./device-admin/ports/device-admin-delete.js";
import { physicalLeaseMatchesOwnerDevice } from "./device-admin/domain/device-admin-delete.js";
export { physicalLeaseMatchesOwnerDevice };
import { createDeviceAdminCleanup } from "./device-admin/application/device-admin-cleanup.js";
import type { DeviceAdminCleanupPorts } from "./device-admin/ports/device-admin-cleanup.js";
import { MACHINE_STOP_LIMIT_MS, VIRTUAL_MACHINE_LEFT_RUNNING, windowsSandboxClaimMatchesOwnerDevice } from "./device-admin/domain/device-admin-cleanup.js";
import type { OwnedCleanupRuntime, CleanupDeviceResult, CleanupStopEffect, CleanupStopEffectsResult } from "./device-admin/domain/device-admin-cleanup.js";
export { shouldCleanupDevice } from "./device-admin/domain/device-admin-cleanup.js";
// Cohesive native cleanup authority. Legacy admin imports and reexports shared bindings.
import { existsSync, readdirSync, unlinkSync } from "fs";
import { createHash } from "crypto";
import { homedir } from "os";
import { dirname, join } from "path";
import { spawnSync } from "child_process";
import { isDeepStrictEqual } from "util";
import { deviceLabOwnerBasis, deviceLabOwnerId as canonicalDeviceLabOwnerId } from "@ccc/device-lab/device-lab-owner.js";
import { inspectDeviceRuntimeProcessIdentity, recordedDeviceRuntimeProcessEnded, signalDeviceRuntimeProcess } from "@ccc/device-lab/device-lab-process-identity.js";
import { assertOwnerDeviceStateWritable, readOwnerDeviceStateFile } from "@ccc/device-lab/device-lab-owner-state.js";
import { readPhysicalLeaseStateFile, readWindowsSandboxLockStateFile, validatePhysicalLease } from "@ccc/device-lab/device-lab-ownership-state.js";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { reached, sandboxMachineState, simulatorMachineState, tartListArguments, tartMachineState, type MachineState } from "@ccc/device-lab/providers/domain/lifecycle/machine-state.mjs";
import { instanceOwned } from "@ccc/device-lab/providers/domain/owned-instance.mjs";
import { resolveOwnedIosSimulator } from "@ccc/device-lab/device-lab/domain/ios-simulator-target.js";
import { windowsSandboxStopGuidValid } from "@ccc/device-lab/providers/domain/lifecycle/windows-sandbox-stop.mjs";
import { readAndroidAvdIdentity } from "@ccc/device-lab/providers/state/android-avd-identity.mjs";
import { readDeviceLabStateFile } from "@ccc/device-lab/device-lab-state-file.js";

export const DEVICE_BACKENDS = [
    { stateKey: "android", name: "android-emulator", tools: ["adb", "emulator", "avdmanager"] },
    { stateKey: "android-device", name: "android-device", tools: ["adb"] },
    { stateKey: "ios", name: "ios-simulator", tools: ["xcrun"] },
    { stateKey: "ios-device", name: "ios-device", tools: ["xcrun"] },
    { stateKey: "windows", name: "windows-sandbox", tools: ["wsb"] },
    { stateKey: "windows-vm", name: "windows-vm", tools: ["powershell.exe"] },
    { stateKey: "macos", name: "macos-vm", tools: ["tart", "vz", "utmctl"] },
    { stateKey: "linux-vm", name: "linux-vm", tools: ["powershell.exe", "ssh", "scp"] },
] as const;

export type Backend = typeof DEVICE_BACKENDS[number];

export type DeviceRecord = Record<string, unknown> & { id?: string; status?: string };

export type CommandResult = { command: string; status: number | null; stderr?: string; stdout?: string };

export type OwnerDeviceMatch = { backend: Backend; devices: DeviceRecord[]; index: number; device: DeviceRecord };


export type PhysicalLeaseRecord = Record<string, unknown> & { ownerId?: string; deviceId?: string; hardwareId?: string; expiresAt?: string };

const cleanupWaiter = new Int32Array(new SharedArrayBuffer(4));

export function deviceLabOwnerIdentity(cwd = process.cwd(), profile?: string): { ownerId: string; basis: string } {
    const projectPath = cwd || "/project";
    return {
        ownerId: canonicalDeviceLabOwnerId(projectPath, profile),
        basis: deviceLabOwnerBasis(projectPath, profile),
    };
}

export function deviceLabOwnerId(cwd = process.cwd(), profile?: string): string {
    return deviceLabOwnerIdentity(cwd, profile).ownerId;
}

function ownerDevicesFile(ownerId: string, stateKey: string): string {
    return join(homedir(), ".ccc/devices/owners", ownerId, stateKey, "devices.json");
}

export function physicalLeaseLockFile(stateKey: string, hardwareId: string): string {
    return join(homedir(), ".ccc/devices/physical-leases", stateKey, "locks", `${encodeURIComponent(hardwareId)}.json`);
}

export function physicalLeaseMutationLockFile(stateKey: string, hardwareId: string): string {
    return join(homedir(), ".ccc/devices/physical-leases", stateKey, "locks", `${encodeURIComponent(hardwareId)}.mutation.lock`);
}

export function physicalLeaseAggregateFile(stateKey: string): string {
    return join(homedir(), ".ccc/devices/physical-leases", `${stateKey}.json`);
}

export function physicalLeaseAggregateMutationLockFile(stateKey: string): string {
    return join(homedir(), ".ccc/devices/physical-leases", `${stateKey}.mutation.lock`);
}

export function readPhysicalLeaseAggregate(file: string, stateKey: string): PhysicalLeaseRecord[] {
    return readDeviceLabStateFile(file, (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("invalid physical lease aggregate");
        const leases = (value as { leases?: unknown }).leases;
        if (!Array.isArray(leases)) throw new TypeError("invalid physical lease aggregate");
        return leases.map((lease) => validatePhysicalLease(lease, stateKey));
    }, "physical-lease-aggregate") ?? [];
}

export function readDevices(ownerId: string, stateKey: string): DeviceRecord[] {
    return readOwnerDeviceStateFile(ownerDevicesFile(ownerId, stateKey)) as DeviceRecord[];
}

function mutateDevices(ownerId: string, stateKey: string, updater: (devices: DeviceRecord[]) => DeviceRecord[]): DeviceRecord[] {
    return withSharedMutationLock(join(dirname(ownerDevicesFile(ownerId, stateKey)), "devices.mutation.lock"), () => {
        const devices = updater(readDevices(ownerId, stateKey));
        assertOwnerDeviceStateWritable(devices);
        writeJsonFileAtomically(ownerDevicesFile(ownerId, stateKey), { devices });
        return devices;
    });
}

function ownerDeviceOperationLockFile(ownerId: string, stateKey: string, deviceId: string): string {
    const key = createHash("sha256").update(deviceId).digest("hex").slice(0, 32);
    return join(dirname(ownerDevicesFile(ownerId, stateKey)), "operations", `${key}.lock`);
}

export function withAdminOwnerDeviceOperation<T>(ownerId: string, stateKey: string, deviceId: string, operation: () => T): T {
    return withSharedMutationLock(ownerDeviceOperationLockFile(ownerId, stateKey, deviceId), operation, {
        waitMs: 30000,
        staleMs: 15 * 60 * 1000,
    });
}

export function transitionOwnerDeviceRecord(
    ownerId: string,
    backend: Backend,
    expected: DeviceRecord,
    replacement: DeviceRecord | null,
) {
    let found = false;
    let matched = false;
    let currentDevice: DeviceRecord | null = null;
    mutateDevices(ownerId, backend.stateKey, (devices) => {
        const next: DeviceRecord[] = [];
        for (const candidate of devices) {
            if (!expected.id || candidate.id !== expected.id) {
                next.push(candidate);
                continue;
            }
            found = true;
            currentDevice = candidate;
            if (!isDeepStrictEqual(candidate, expected)) {
                next.push(candidate);
                continue;
            }
            matched = true;
            if (replacement) next.push(replacement);
        }
        return next;
    });
    return { found, matched, currentDevice };
}

export function commandPath(command: string): string | null {
    const result = process.platform === "win32"
        ? spawnSync("where", [command], { encoding: "utf-8", env: process.env, windowsHide: true })
        : spawnSync("/bin/sh", ["-c", `command -v ${command}`], {
            encoding: "utf-8",
            env: process.env,
            windowsHide: true,
        });
    if (result.status !== 0) return androidSdkToolPath(command);
    const firstPath = (result.stdout || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
    return firstPath || androidSdkToolPath(command);
}

function androidSdkToolPath(command: string): string | null {
    const executableNames = process.platform === "win32" && !/\.(exe|bat|cmd)$/i.test(command)
        ? [command, `${command}.exe`, `${command}.bat`, `${command}.cmd`]
        : [command];
    for (const sdk of androidSdkCandidates()) {
        const subdirs = androidToolSubdirs(sdk, command);
        for (const subdir of subdirs) {
            for (const executable of executableNames) {
                const candidate = join(sdk, subdir, executable);
                if (existsSync(candidate)) return candidate;
            }
        }
    }
    return null;
}

function androidSdkCandidates(): string[] {
    return [
        process.env.ANDROID_HOME,
        process.env.ANDROID_SDK_ROOT,
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : null,
        process.env.APPDATA ? join(process.env.APPDATA, "Android", "Sdk") : null,
        join(homedir(), "AppData", "Local", "Android", "Sdk"),
        join(homedir(), "Android", "Sdk"),
        join(homedir(), "Library", "Android", "sdk"),
        "/opt/android-sdk",
        "/usr/local/android-sdk",
    ].filter((candidate): candidate is string => Boolean(candidate));
}

function androidToolSubdirs(sdk: string, command: string): string[] {
    if (command === "adb") return ["platform-tools"];
    if (command === "emulator") return ["emulator"];
    if (command === "avdmanager") {
        const versioned: string[] = [];
        try {
            for (const entry of readdirSync(join(sdk, "cmdline-tools"), { withFileTypes: true })) {
                if (entry.isDirectory()) versioned.push(`cmdline-tools/${entry.name}/bin`);
            }
        } catch {
            // Android command-line tools are optional.
        }
        return ["cmdline-tools/latest/bin", ...versioned, "cmdline-tools/bin", "tools/bin"];
    }
    return [];
}

export function runCommand(command: string | null, args: string[], timeoutMs?: number, input?: string): CommandResult | null {
    if (!command) return null;
    const result = spawnSync(command, args, { encoding: "utf-8", env: process.env, timeout: timeoutMs, windowsHide: true, input });
    return {
        command: [command, ...args].join(" "),
        status: result.status,
        stdout: result.stdout || "",
        stderr: result.stderr || result.error?.message || "",
    };
}

export function now(): string {
    return new Date().toISOString();
}

function serialForAndroid(device: DeviceRecord): string | null {
    if (typeof device.serial === "string" && device.serial) return device.serial;
    if (typeof device.port === "number") return `emulator-${device.port}`;
    return null;
}

function answer(result: CommandResult | null): string | null {
    return result?.status === 0 ? result.stdout ?? "" : null;
}

/** An emulator has a port, not a name of its own. Another one may be at the port by now. */
function emulatorAtSerial(adb: string, serial: string, avdName: unknown, timeoutMs: number): MachineState {
    const identity = readAndroidAvdIdentity(serial, args => runCommand(adb, args, timeoutMs) ?? { status: null });
    if (identity.ok) return typeof avdName !== "string" || !avdName ? "unknown" : identity.name === avdName ? "running" : "absent";
    const listed = answer(runCommand(adb, ["devices"], timeoutMs));
    if (listed === null || !listed.startsWith("List of devices attached") || !listed.endsWith("\n")) return "unknown";
    // A line that broke off may be this one.
    return listed.split(/\r?\n/).some(line => { const [name, state] = line.trim().split(/\s+/); return name === serial || !!name && !state && serial.startsWith(name); })
        ? "unknown" : "absent";
}

/** The simulator of this computer that a record stands for. simctl also takes words such as "all", so only an id it listed is used. */
function ownedSimulator(xcrun: string, ownerId: string, device: DeviceRecord, timeoutMs: number) {
    const listed = answer(runCommand(xcrun, ["simctl", "list", "devices", "-j"], timeoutMs));
    return resolveOwnedIosSimulator(ownerId, device, { stdout: listed ?? "" }, listed !== null);
}

function simulatorState(simulator: ReturnType<typeof ownedSimulator>): MachineState {
    return simulator.ok ? simulatorMachineState(simulator.state) : "absent" in simulator && simulator.absent ? "absent" : "unknown";
}

function sandboxState(wsb: string, sandboxId: string, timeoutMs: number): MachineState {
    const listed = answer(runCommand(wsb, ["list", "--raw"], timeoutMs));
    return sandboxMachineState(listed === null ? null : listed.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? [], sandboxId);
}

/** Observes, then acts. A machine that is off already needs no stop, and one that is not ours gets none. */
function executeStopEffects(effects: readonly CleanupStopEffect[], timeoutMs: number): CleanupStopEffectsResult {
    const commands: CommandResult[] = [];
    let ok = true, reason: string | undefined;
    // These wait until the machine is off, longer than the answer to a question takes.
    const machineStopLimit = Math.max(timeoutMs, MACHINE_STOP_LIMIT_MS);
    const failed = (why: string) => { ok = false; reason ??= why; };
    /** Runs the stop. The tool also fails when the machine is off already, so then the machine is looked at. */
    const stop = (tool: string | null, args: string[], look: (tool: string) => MachineState, limitMs = timeoutMs, endsWithinMs = 0) => {
        const result = runCommand(tool, args, limitMs);
        if (!tool || !result) return failed("provider-tool-missing");
        commands.push(result);
        const until = Date.now() + (result.status === 0 ? endsWithinMs : 0);
        let off = reached("stop", result.status === 0 && endsWithinMs === 0, () => look(tool));
        while (!off && Date.now() < until) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
            off = reached("stop", false, () => look(tool));
        }
        if (!off) failed("provider-stop-failed");
    };
    let adb: string | null | undefined, emulator: MachineState | undefined;
    for (const effect of effects) {
        const device = effect.device;
        switch (effect.kind) {
        case "android-recording-stop":
        case "android-emulator-stop": {
            adb ??= commandPath("adb");
            const serial = serialForAndroid(device);
            if (!adb || !serial) { failed(adb ? "device-target-missing" : "provider-tool-missing"); break; }
            if (effect.emulator) {
                emulator ??= emulatorAtSerial(adb, serial, device.avdName, timeoutMs);
                if (emulator === "absent") break;
                if (emulator === "unknown") { failed("android-emulator-identity-unavailable"); break; }
            }
            if (effect.kind === "android-emulator-stop") {
                // It answers before the emulator has saved its state and ended.
                stop(adb, ["-s", serial, "emu", "kill"], tool => emulatorAtSerial(tool, serial, device.avdName, timeoutMs), timeoutMs, machineStopLimit);
                break;
            }
            const tool = adb;
            const stopRecorder = () => {
                // It fails when nothing records. Whether the recording ended shows on its own process.
                const result = runCommand(tool, ["-s", serial, "shell", "pkill", "-2", "screenrecord"], timeoutMs);
                if (result) commands.push(result);
            };
            if (effect.emulator) { stopRecorder(); break; }
            // Another project may have the phone by now. The one that records is then its recorder.
            withSharedMutationLock(physicalLeaseMutationLockFile("android-device", serial), () => {
                const lease = readPhysicalLeaseStateFile(physicalLeaseLockFile("android-device", serial), "android-device", serial);
                if (!lease || physicalLeaseMatchesOwnerDevice(effect.ownerId, device, lease)) stopRecorder();
            });
            break;
        }
        case "ios-simulator-stop": {
            const xcrun = commandPath("xcrun");
            if (!xcrun) { failed("provider-tool-missing"); break; }
            const simulator = ownedSimulator(xcrun, effect.ownerId, device, timeoutMs);
            if (reached("stop", false, () => simulatorState(simulator))) break;
            if (!simulator.ok) { failed(simulator.error); break; }
            stop(xcrun, ["simctl", "shutdown", simulator.target], tool => simulatorState(ownedSimulator(tool, effect.ownerId, device, timeoutMs)), machineStopLimit);
            break;
        }
        case "windows-sandbox-stop": {
            const sandboxId = typeof device.sandboxId === "string" && windowsSandboxStopGuidValid(device.sandboxId) ? device.sandboxId : null;
            if (!sandboxId) { failed("device-target-missing"); break; }
            withSharedMutationLock(windowsSandboxMutationLockFile(), () => {
                const current = readWindowsSandboxLockStateFile(windowsSandboxLockFile());
                if (!windowsSandboxClaimMatchesOwnerDevice(effect.ownerId, device, current)) return failed("windows-sandbox-claim-mismatch");
                stop(commandPath("wsb"), ["stop", "--id", sandboxId], tool => sandboxState(tool, sandboxId, timeoutMs));
            });
            break;
        }
        case "macos-instance-stop": {
            const provider = typeof device.provider === "string" ? device.provider : null;
            const instance = typeof device.providerInstance === "string" ? device.providerInstance : null;
            if (!provider || !instance || !["tart", "vz", "utmctl"].includes(provider)) { failed("device-target-missing"); break; }
            if (!instanceOwned(effect.ownerId, instance)) { failed("macos-vm-not-owner-scoped"); break; }
            stop(commandPath(provider), ["stop", instance],
                tool => provider === "tart" ? tartMachineState(answer(runCommand(tool, tartListArguments(), timeoutMs)), instance) : "unknown", machineStopLimit);
            break;
        }
        }
    }
    return { ok, commands, ...(reason ? { reason } : {}) };
}

export function hardwareIdForPhysicalDevice(backend: Backend, device: DeviceRecord): string | null {
    if (backend.stateKey === "android-device") return serialForAndroid(device);
    if (backend.stateKey === "ios-device") {
        const udid = device.udid;
        return typeof udid === "string" && udid ? udid : null;
    }
    return null;
}

export const deviceAdminPhysicalTransitionNativePorts: DeviceAdminPhysicalTransitionPorts<Backend> = {
    hardwareId: hardwareIdForPhysicalDevice,
    withLeaseLock: (_ownerId, backend, _device, hardwareId, operation) => {
        const leaseFile = physicalLeaseLockFile(backend.stateKey, hardwareId);
        const aggregateFile = physicalLeaseAggregateFile(backend.stateKey);
        return withSharedMutationLock(physicalLeaseMutationLockFile(backend.stateKey, hardwareId), () =>
            withSharedMutationLock(physicalLeaseAggregateMutationLockFile(backend.stateKey), () => operation({
                readLease: () => readPhysicalLeaseStateFile(leaseFile, backend.stateKey, hardwareId),
                readAggregate: () => readPhysicalLeaseAggregate(aggregateFile, backend.stateKey),
                writeAggregate: leases => { writeJsonFileAtomically(aggregateFile, { leases }); return undefined; },
                writeLease: lease => { writeJsonFileAtomically(leaseFile, lease); return undefined; },
                removeLease: () => { unlinkSync(leaseFile); return undefined; },
            })));
    },
    sameAggregate: isDeepStrictEqual,
    missingLease: error => error !== null && (typeof error === "object" || typeof error === "function") && "code" in error && error.code === "ENOENT",
    transitionRecord: transitionOwnerDeviceRecord,
};
const physicalRecordTransition = createDeviceAdminPhysicalTransition(deviceAdminPhysicalTransitionNativePorts);

export function transitionOwnerDeviceRecordWithPhysicalLease(
    ownerId: string,
    backend: Backend,
    expected: DeviceRecord,
    replacement: DeviceRecord | null,
): boolean {
    return physicalRecordTransition.transitionPhysicalRecord(ownerId, backend, expected, replacement);
}

function windowsSandboxLockFile(): string {
    return join(homedir(), ".ccc/devices/host-locks/windows-sandbox.json");
}

function windowsSandboxMutationLockFile(): string {
    return join(homedir(), ".ccc/devices/host-locks/windows-sandbox.mutation.lock");
}

export function releaseWindowsSandboxLockForOwner(ownerId: string, backend: Backend, device: DeviceRecord): void {
    if (backend.stateKey !== "windows") return;
    withSharedMutationLock(windowsSandboxMutationLockFile(), () => {
        const lock = readWindowsSandboxLockStateFile(windowsSandboxLockFile());
        if (!lock) return;
        if (windowsSandboxClaimMatchesOwnerDevice(ownerId, device, lock)) unlinkSync(windowsSandboxLockFile());
    });
}

function brokerOwnedAppiumCleanupBlock(device: DeviceRecord): string | null {
    const appium = device.appium;
    if (!appium || typeof appium !== "object" || Array.isArray(appium)) return null;
    const metadata = appium as Record<string, unknown>;
    if (metadata.authority !== "host-broker"
        || metadata.processOwner !== "host-broker"
        || metadata.startedBy !== "broker.appium.start"
        || typeof metadata.runtimeId !== "string") return null;
    const observation = inspectDeviceRuntimeProcessIdentity(metadata.processIdentity, metadata.serverPid);
    if (recordedDeviceRuntimeProcessEnded(metadata.processIdentity, observation)) return null;
    return observation.status === "match" ? "appium-runtime-active" : "appium-runtime-identity-unavailable";
}


function runtimeCleanupBlock(device: DeviceRecord): string | null {
    const recording = device.recording;
    if (!recording || typeof recording !== "object" || Array.isArray(recording)) return null;
    const metadata = recording as Record<string, unknown>;
    if (metadata.processOwner !== "host-broker" || metadata.startedBy !== "broker.device.recording.start") return null;
    const observation = inspectDeviceRuntimeProcessIdentity(metadata.processIdentity, metadata.pid);
    if (recordedDeviceRuntimeProcessEnded(metadata.processIdentity, observation)) return null;
    return observation.status === "match" ? "recording-runtime-active" : "recording-runtime-identity-unavailable";
}

function runtimeExited(runtime: OwnedCleanupRuntime): boolean {
    const observation = inspectDeviceRuntimeProcessIdentity(runtime.runtime.processIdentity, runtime.runtime.pid);
    return recordedDeviceRuntimeProcessEnded(runtime.runtime.processIdentity, observation);
}

function waitForRuntimeExit(runtime: OwnedCleanupRuntime, timeoutMs: number): boolean {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    do {
        if (runtimeExited(runtime)) return true;
        if (Date.now() >= deadline) return false;
        Atomics.wait(cleanupWaiter, 0, 0, Math.min(25, deadline - Date.now()));
    } while (true);
}


export function deviceAdminCleanupNativePorts(): DeviceAdminCleanupPorts<Backend> {
 return {
  get backends() { return DEVICE_BACKENDS; },
  resolveOwnerId: (cwd, profile) => deviceLabOwnerId(cwd, profile),
  readDevices: (ownerId, stateKey) => readDevices(ownerId, stateKey),
  sameRecord: (current, expected) => isDeepStrictEqual(current, expected),
  withRecordLock: (ownerId, stateKey, deviceId, decide) => withAdminOwnerDeviceOperation(ownerId, stateKey, deviceId, decide),
  appiumCleanupBlock: device => brokerOwnedAppiumCleanupBlock(device),
  runtimeCleanupBlock: device => runtimeCleanupBlock(device),
  runtimeExited: runtime => runtimeExited(runtime),
  signalRuntime: (runtime, signal) => signalDeviceRuntimeProcess(runtime, signal),
  waitForRuntimeExit: (runtime, timeoutMs) => waitForRuntimeExit(runtime, timeoutMs),
  executeStopEffects,
  timestamp: () => now(),
  hardwareId: (backend, device) => hardwareIdForPhysicalDevice(backend, device),
  transitionRecord: (ownerId, backend, expected, replacement) => transitionOwnerDeviceRecord(ownerId, backend, expected, replacement),
  transitionPhysicalRecord: (ownerId, backend, expected, replacement) => transitionOwnerDeviceRecordWithPhysicalLease(ownerId, backend, expected, replacement),
  releaseWindowsClaim: (ownerId, backend, device) => { releaseWindowsSandboxLockForOwner(ownerId, backend, device); return undefined; },
 };
}
/** What is still on after a clean-up, and what to do about it. */
function cleanupNotice(result: CleanupDeviceResult): string | null {
    const device = `${result.id} (${result.backend})`, stop = `Stop it with "ccc devices stop ${result.id}".`;
    if (result.reason === VIRTUAL_MACHINE_LEFT_RUNNING) return `[ccc] ${device} is still running. ${stop}`;
    return result.status === "failed" ? `[ccc] ${device} could not be stopped: ${result.reason ?? "device-stop-failed"}. ${stop}` : null;
}
export function cleanupOwnerDevices(cwd = process.cwd(), timeoutMs = 5000, profile?: string): { ownerId: string; results: CleanupDeviceResult[] } {
 // A container that was made before it had a folder of its own left its locks in the first one.
 for (const folder of ["devices/owners", "container-devices"]) releaseLocksOfEndedContainers(join(homedir(), ".ccc", folder, deviceLabOwnerId(cwd, profile)));
 const report = createDeviceAdminCleanup(deviceAdminCleanupNativePorts()).owner(cwd, timeoutMs, profile);
 for (const result of report.results) { const notice = cleanupNotice(result); if (notice) console.error(notice); }
 return report;
}
