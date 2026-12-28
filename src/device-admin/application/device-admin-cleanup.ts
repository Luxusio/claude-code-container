import { MACHINE_STOP_LIMIT_MS, VIRTUAL_MACHINE_LEFT_RUNNING, ownedCleanupRuntimes, lifecycleActive, lifecycleStopRequired, cleanedDevice, recordingOpen, runsOnHyperV, shouldCleanupDevice } from "../domain/device-admin-cleanup.js";
import type { CleanupBackend, CleanupRecord as DeviceRecord, CleanupCommandResult as CommandResult, CleanupDeviceResult, CleanupStopEffect, CleanupAllProjectsResult } from "../domain/device-admin-cleanup.js";
import type { DeviceAdminCleanupPorts, DeviceAdminAllProjectCleanupPorts } from "../ports/device-admin-cleanup.js";
export function createDeviceAdminCleanup<Backend extends CleanupBackend>(ports: DeviceAdminCleanupPorts<Backend>) {
    function stopOwnedDevice(ownerId: string, match: { backend: Backend; device: DeviceRecord }, timeoutMs = 5000): { commands: CommandResult[]; ok: boolean; reason?: string; stopReason?: string } {
        const results: CommandResult[] = [];
        const runtimes = ownedCleanupRuntimes(match.device);
        for (const runtime of runtimes) {
            if (!runtime.signalDirectly || ports.runtimeExited(runtime)) continue;
            const signal = ports.signalRuntime(runtime.runtime, runtime.signal);
            if (!signal.ok) return { commands: results, ok: false, reason: `${runtime.label}-process-signal-failed` };
        }

        const effects: CleanupStopEffect[] = [];
        const active = lifecycleActive(match.device);
        if (match.backend.stateKey === "android" || match.backend.stateKey === "android-device") {
            if (recordingOpen(match.device)) effects.push(match.backend.stateKey === "android"
                ? { kind: "android-recording-stop", emulator: true, ownerId, device: match.device }
                : { kind: "android-recording-stop", emulator: false, ownerId, device: match.device });
            if (match.backend.stateKey === "android" && active) effects.push({ kind: "android-emulator-stop", emulator: true, ownerId, device: match.device });
        } else if (match.backend.stateKey === "ios" && active) {
            effects.push({ kind: "ios-simulator-stop", ownerId, device: match.device });
        } else if (match.backend.stateKey === "windows" && active) {
            effects.push({ kind: "windows-sandbox-stop", ownerId, device: match.device });
        } else if (match.backend.stateKey === "macos" && active) {
            effects.push({ kind: "macos-instance-stop", ownerId, device: match.device });
        }
        const stopped = ports.executeStopEffects(effects, timeoutMs);
        results.push(...stopped.commands);
        for (const runtime of runtimes) {
            // The machine itself saves its state before it ends.
            if (!ports.waitForRuntimeExit(runtime, runtime.label === "runtime" ? Math.max(timeoutMs, MACHINE_STOP_LIMIT_MS) : timeoutMs)) {
                return { commands: results, ok: stopped.ok, reason: `${runtime.label}-process-still-active` };
            }
        }
        return { commands: results, ok: stopped.ok, stopReason: stopped.reason };
    }

    function commitCleanedDevice(
        ownerId: string,
        backend: Backend,
        current: DeviceRecord,
    ): boolean {
        const cleaned = cleanedDevice(backend, current, ports.timestamp());
        if (!ports.hardwareId(backend, current)) {
            const matched = ports.transitionRecord(ownerId, backend, current, cleaned).matched;
            // The next Sandbox of any project waits for this claim.
            if (matched) ports.releaseWindowsClaim(ownerId, backend, current);
            return matched;
        }
        return ports.transitionPhysicalRecord(ownerId, backend, current, cleaned);
    }

    function stopRecord(
        ownerId: string,
        backend: Backend,
        expected: DeviceRecord,
        timeoutMs?: number,
    ): CleanupDeviceResult {
        const id = expected.id || "(unknown)";
        if (!expected.id) {
            return { id, backend: backend.name, previousStatus: expected.status || "unknown", status: "failed", commands: [], reason: "owner-device-id-missing" };
        }
        return ports.withRecordLock(ownerId, backend.stateKey, expected.id, () => {
            const current = ports.readDevices(ownerId, backend.stateKey).find((candidate) => candidate.id === expected.id);
            if (!current || !ports.sameRecord(current, expected)) {
                return { id, backend: backend.name, previousStatus: expected.status || "unknown", status: "failed", commands: [], reason: "owner-device-state-conflict" };
            }
            const appiumBlock = ports.appiumCleanupBlock(current);
            if (appiumBlock) {
                return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "failed", commands: [], reason: appiumBlock };
            }
            const ownedRuntimeBlock = ports.runtimeCleanupBlock(current);
            if (ownedRuntimeBlock) {
                return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "failed", commands: [], reason: ownedRuntimeBlock };
            }
            const stopped = stopOwnedDevice(ownerId, { backend, device: current }, timeoutMs);
            const commands = stopped.commands;
            if (stopped.reason) {
                return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "failed", commands, reason: stopped.reason };
            }
            if (lifecycleStopRequired(backend, current) && !stopped.ok) {
                return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "failed", commands, reason: stopped.stopReason ?? "provider-stop-failed" };
            }
            if (!commitCleanedDevice(ownerId, backend, current)) {
                return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "failed", commands, reason: "owner-device-state-conflict" };
            }
            return { id, backend: backend.name, previousStatus: current.status || "unknown", status: "stopped", commands };
        });
    }

    function failure(backend: Backend, error: unknown, device?: DeviceRecord): CleanupDeviceResult {
        return { id: device?.id || "(unknown)", backend: backend.name, previousStatus: device?.status || "unknown", status: "failed", commands: [],
            reason: error instanceof Error ? error.message : String(error) };
    }

    function cleanUp(ownerId: string, backend: Backend, device: DeviceRecord, timeoutMs: number): CleanupDeviceResult {
        const left = runsOnHyperV(backend) && lifecycleActive(device);
        if (!device.id || left || !shouldCleanupDevice(backend, device)) return {
            id: device.id || "(unknown)", backend: backend.name, previousStatus: device.status || "unknown", status: "skipped", commands: [],
            ...(left ? { reason: VIRTUAL_MACHINE_LEFT_RUNNING } : {}),
        };
        try { return stopRecord(ownerId, backend, device, timeoutMs); }
        catch (error) { return failure(backend, error, device); }
    }

    /** Every device gets its stop. One that fails, or a record that cannot be read, is named and holds up no other. */
    function project(ownerId: string, timeoutMs = 5000): CleanupDeviceResult[] {
        return ports.backends.flatMap(backend => {
            let devices: DeviceRecord[];
            try { devices = ports.readDevices(ownerId, backend.stateKey); }
            catch (error) { return [failure(backend, error)]; }
            return devices.map(device => cleanUp(ownerId, backend, device, timeoutMs));
        });
    }

    function owner(cwd: string, timeoutMs = 5000, profile?: string): { ownerId: string; results: CleanupDeviceResult[] } {
        const ownerId = ports.resolveOwnerId(cwd, profile);
        return { ownerId, results: project(ownerId, timeoutMs) };
    }
    return { owner, project };
}
export function createDeviceAdminAllProjectCleanup<Backend extends CleanupBackend>(ports: DeviceAdminAllProjectCleanupPorts<Backend>) {
    const cleanup = createDeviceAdminCleanup(ports);
    function allProjects(timeoutMs = 5000): CleanupAllProjectsResult {
        const projects = ports.enumerateOwnerIds().map(ownerId => ({ ownerId, results: cleanup.project(ownerId, timeoutMs) }));
        const stopped = (result: CleanupDeviceResult) => result.status !== "failed" && result.reason !== VIRTUAL_MACHINE_LEFT_RUNNING;
        return { ok: projects.every(({ results }) => results.every(stopped)), projects };
    }

    return { allProjects };
}
