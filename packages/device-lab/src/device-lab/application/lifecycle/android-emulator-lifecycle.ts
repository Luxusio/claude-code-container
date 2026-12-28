import { brokerAndroidAddress, brokerAndroidAvdName, brokerAndroidCommandSucceeded, brokerAndroidField, brokerAndroidNumber, brokerAndroidRecord, brokerAndroidReplacement, brokerAndroidSerial } from "../../domain/lifecycle/android-emulator-lifecycle.js";
import { ANDROID_STOP_CONFIRMATION_MS, bootLimitMs } from "../../../../providers/domain/operation-limits.mjs";
import type { MachineState } from "../../../../providers/domain/lifecycle/machine-state.mjs";
import type { BrokerAndroidBoot, BrokerAndroidLifecycleInput, BrokerAndroidLifecycleRequest, BrokerAndroidLifecycleOutcome, BrokerAndroidOutcomeFacts, BrokerAndroidPreparation, BrokerAndroidRollback, BrokerAndroidFailureReason, BrokerAndroidProviderResult, BrokerAndroidPublication } from "../../domain/lifecycle/android-emulator-lifecycle.js";
import type { BrokerAndroidCreatePortAllocation, BrokerAndroidCreatePortAllocationPorts, BrokerAndroidEmulatorLifecyclePorts, BrokerAndroidPreparationPorts } from "../../ports/lifecycle/android-emulator-lifecycle.js";

/** Live augmentation reuses the broker's already inward preview allocator. */
export async function allocateBrokerAndroidCreatePort(ownerId: string, parsed: BrokerAndroidLifecycleRequest, ports: BrokerAndroidCreatePortAllocationPorts): Promise<BrokerAndroidCreatePortAllocation> {
    const allocation = ports.previewAllocation(ownerId, parsed);
    if (!allocation.ok) return allocation;
    const live = await ports.livePorts();
    if (!live.ok) return live;
    return live.ports.has(allocation.port) ? ports.previewAllocation(ownerId, parsed, live.ports) : allocation;
}

export function createBrokerAndroidRecord(ownerId: string, parsed: BrokerAndroidLifecycleRequest, ports: Pick<BrokerAndroidEmulatorLifecyclePorts<unknown, unknown>, "timestamp" | "avdHome">): Record<string, unknown> {
    const create = parsed.create || {};
    const now = ports.timestamp();
    const name = String(create.name || parsed.deviceId);
    const avdName = brokerAndroidAvdName(ownerId, create, name);
    const root = ports.avdHome();
    return brokerAndroidRecord(ownerId, parsed, create, name, avdName, root, now);
}

export function planBrokerAndroidCreate<Effect>(ownerId: string, parsed: BrokerAndroidLifecycleRequest,
    ports: Pick<BrokerAndroidPreparationPorts<unknown, Effect>, "ownedAvdName" | "prepareCreate">, create = parsed.create || {}): BrokerAndroidPreparation<Effect> {
    const systemImage = typeof create.systemImage === "string" ? create.systemImage : null;
    if (!systemImage) return {kind: "unavailable", error: "missing-provider-metadata", missing: ["systemImage"]};
    const avdName = brokerAndroidAvdName(ownerId, create, String(create.name || parsed.deviceId));
    if (!ports.ownedAvdName(avdName, ownerId)) return {kind: "unavailable", error: "android-avd-name-not-owner-scoped", missing: ["owner-prefixed avdName"]};
    return ports.prepareCreate({avdName, systemImage, ...(typeof create.deviceProfile === "string" && create.deviceProfile ? {deviceProfile: create.deviceProfile} : {})});
}

export function planBrokerAndroidExisting<Runtime, Effect>(ownerId: string, parsed: BrokerAndroidLifecycleRequest, device: unknown,
    ports: Omit<BrokerAndroidPreparationPorts<Runtime, Effect>, "prepareCreate">): BrokerAndroidPreparation<Effect> {
    const runtime = ports.captureRuntime();
    const serial = brokerAndroidSerial(device);
    const name = brokerAndroidField(device, "avdName");
    if (parsed.command === "device_status" || parsed.command === "device_stop") {
        if (!serial) return {kind: "unavailable", error: "missing-provider-metadata", missing: ["serial or port"]};
        return parsed.command === "device_status" ? ports.prepareStatus(runtime, serial) : ports.prepareStop(runtime, serial);
    }
    if (parsed.command === "device_delete") {
        if (parsed.deleteAvd !== true) return {kind: "metadata-only"};
        if (!name) return {kind: "unavailable", error: "missing-provider-metadata", missing: ["avdName"]};
        if (!ports.ownedAvdName(name, ownerId)) return {kind: "unavailable", error: "android-avd-name-not-owner-scoped", missing: ["owner-prefixed avdName"]};
        return {kind: "metadata-only"};
    }
    if (!name) return {kind: "unavailable", error: "missing-provider-metadata", missing: ["avdName"]};
    const deviceHeadless = device && typeof device === "object" ? (device as Record<string, unknown>).headless : undefined;
    return ports.prepareStart(runtime, {avdName: name, port: brokerAndroidNumber(device, "port"), headless: typeof parsed.headless === "boolean" ? parsed.headless : deviceHeadless !== false});
}

/** Authenticated broker policy; it does not share the direct provider workflow. */
export function createBrokerAndroidEmulatorLifecycle<Effect, Receipt>(ports: BrokerAndroidEmulatorLifecyclePorts<Effect, Receipt>) {
    function refusal(input: BrokerAndroidLifecycleInput<Effect>, reason: BrokerAndroidFailureReason, error: string, extra: BrokerAndroidOutcomeFacts<Effect, Receipt> = {}): BrokerAndroidLifecycleOutcome<Effect, Receipt> {
        return {kind: "refused", reason, error, ...extra, ownerId: input.ownerId, backend: input.parsed.backend, deviceId: input.parsed.deviceId};
    }

    async function inactive(name: string): Promise<boolean> {
        const live = await ports.liveAvds();
        if (!live.ok || live.names.has(name)) return false;
        const processes = await ports.avdProcesses(name);
        return processes.ok && !processes.active;
    }

    /** The AVD itself, whatever the record says about it. The serial is known only when the emulator there
     *  gave this name: another program's emulator may use the port of the record. */
    async function look(name: string | null): Promise<{state: MachineState; serial: string | null; detail?: string}> {
        if (!name) return {state: "unknown", serial: null};
        const live = await ports.liveAvds();
        const serial = live.names?.get(name);
        if (serial) return {state: "running", serial};
        const processes = await ports.avdProcesses(name, undefined, true);
        if (processes.ok && processes.active) return {state: "running", serial: null};
        // An AVD without a process runs nowhere, also when some other emulator does not answer.
        if (live.names && processes.ok) return {state: "stopped", serial: null};
        return {state: "unknown", serial: null, detail: live.ok ? undefined : live.detail};
    }

    async function rollbackClaim(device: Record<string, unknown>, existing: Record<string, unknown> | null, preparation: BrokerAndroidPreparation<Effect> | undefined): Promise<BrokerAndroidRollback> {
        if (!preparation || preparation.kind !== "ready") return { attempted: false, ok: true, reason: "no-provider-resource-created" };
        if (existing?.avdName === device.avdName) return { attempted: false, ok: true, reason: "provider-resource-owned-by-existing-device" };
        const ownerId = brokerAndroidField(device, "ownerId");
        if (!ownerId) return { attempted: false, ok: false, reason: "created-avd-owner-id-missing" };
        const name = brokerAndroidField(device, "avdName");
        if (!name || !ports.ownedAvdName(name, ownerId)) return { attempted: false, ok: false, reason: "created-avd-identity-unverified" };
        const live = await ports.liveAvds();
        if (!live.ok || live.names.has(name)) return { attempted: false, ok: false, reason: live.ok && live.names.has(name) ? "created-avd-active" : "created-avd-liveness-unverified" };
        const processes = await ports.avdProcesses(name);
        if (!processes.ok || processes.active) return { attempted: false, ok: false, reason: processes.ok && processes.active ? "created-avd-active" : "created-avd-liveness-unverified" };
        const root = ports.approvedAvdRoot(brokerAndroidField(device, "avdRoot"));
        if (!root) return { attempted: false, ok: false, reason: "created-avd-root-unavailable" };
        try {
            const cleanup = await ports.removeAvdArtifacts(name, ownerId, root, () => inactive(name));
            return { attempted: true, ok: true, artifactsRemoved: cleanup.removed };
        } catch { return { attempted: true, ok: false, reason: "android-avd-artifact-cleanup-failed" }; }
    }

    async function create(input: BrokerAndroidLifecycleInput<Effect>): Promise<BrokerAndroidLifecycleOutcome<Effect, Receipt>> {
        const {ownerId, parsed, plan, createAvdRoot} = input;
        const preparation = plan?.preparation;
        if (preparation?.kind === "unavailable") return {kind: "refused", reason: "invalid", error: preparation.error, missing: preparation.missing, plan: plan || null};
        if (parsed.create?.createAvd === true) {
            const name = brokerAndroidField(plan?.device, "avdName");
            if (!name || !createAvdRoot || !ports.ownedAvdName(name, ownerId)) return refusal(input, "conflict", "android-avd-create-identity-unavailable");
            try {
                if ((await ports.avdArtifacts(ownerId, createAvdRoot)).some(artifact => artifact.name === name)) return refusal(input, "conflict", "android-avd-artifacts-already-exist");
            } catch { return refusal(input, "conflict", "android-avd-storage-preflight-failed"); }
        }
        let execution = await ports.metadataObservation("create", {timeoutMs: ports.commandTimeoutMs, outputLimit: ports.outputLimit});
        if (preparation?.kind === "ready") {
            execution = await ports.executePrepared(preparation.effect, {timeoutMs: parsed.create?.createAvd === true ? 300000 : ports.commandTimeoutMs, outputLimit: ports.outputLimit});
            if (!brokerAndroidCommandSucceeded(execution)) {
                let rollback: BrokerAndroidRollback | null = null;
                if (parsed.create?.createAvd === true) {
                    const name = brokerAndroidField(plan?.device, "avdName");
                    if (name && createAvdRoot && ports.ownedAvdName(name, ownerId)) {
                        try { rollback = {ok: true, artifactsRemoved: (await ports.removeAvdArtifacts(name, ownerId, createAvdRoot, () => inactive(name))).removed}; }
                        catch { rollback = {ok: false, error: "android-avd-artifact-cleanup-failed"}; }
                    } else { rollback = {ok: false, error: "android-avd-create-identity-unavailable"}; }
                }
                return {kind: "provider-failed", error: execution.typedCreateInvalidResult === true ? "hyper-v-create-invalid-result" : "provider-command-failed",
                    ...(rollback ? {rollback} : {}), plan: plan || null, invoked: true, mutatesHost: false, execution};
            }
        }
        const persistedParsed = plan?.create && typeof plan.create === "object" ? {...parsed, create: plan.create as Record<string, unknown>} : parsed;
        const device = createBrokerAndroidRecord(ownerId, persistedParsed, ports);
        if (parsed.create?.createAvd === true) {
            if (!createAvdRoot) return refusal(input, "provider-failed", "android-avd-root-unavailable");
            device.avdRoot = createAvdRoot;
        }
        let claim;
        try { claim = await ports.claimDefinition(ownerId, persistedParsed, device); }
        catch (error) {
            const rollback = await rollbackClaim(device, null, preparation);
            if (!rollback.ok) return refusal(input, "provider-failed", "owner-device-state-rollback-failed", {stateError: ports.stateErrorCode(error) || "owner-state-write-failed", rollback});
            return {kind: "state-exception", cause: error, rollback, backend: parsed.backend, stateKey: parsed.stateKey};
        }
        if (!claim.ok) {
            const rollback = await rollbackClaim(device, claim.existing, preparation);
            return refusal(input, rollback.ok ? "conflict" : "provider-failed", rollback.ok ? claim.error : "owner-device-conflict-rollback-failed", {field: claim.field, value: claim.value, existing: claim.existing, rollback});
        }
        return {kind: "created", plan: plan || null, device, invoked: true, mutatesHost: true, execution};
    }

    async function confirmStop(device: unknown, serial: string): Promise<string | null> {
        const name = brokerAndroidField(device, "avdName");
        const preparation = ports.prepareStopInventory();
        if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || preparation.kind === "unavailable") return "identity-unavailable";
        const deadline = ports.now() + ANDROID_STOP_CONFIRMATION_MS;
        while (ports.now() < deadline) {
            let serialPresent: boolean;
            try {
                const remaining = deadline - ports.now();
                if (remaining <= 0) break;
                const inventory = await ports.observeStopInventory(preparation.effect, serial, { timeoutMs: Math.min(10000, remaining), outputLimit: ports.outputLimit });
                if (!inventory.ok || !inventory.available) return "inventory-unavailable";
                serialPresent = inventory.serialPresent;
            } catch { return "inventory-unavailable"; }
            const remaining = deadline - ports.now();
            if (remaining <= 0) break;
            try {
                const processes = await ports.avdProcesses(name, Math.min(10000, remaining), true);
                if (!processes.ok) return "process-inventory-unavailable";
                if (ports.now() >= deadline) break;
                if (!serialPresent && !processes.active) return null;
            } catch { return "process-inventory-unavailable"; }
            await ports.sleep(Math.min(250, Math.max(0, deadline - ports.now())));
        }
        return "deadline-exceeded";
    }

    async function confirmBoot(parsed: BrokerAndroidLifecycleRequest, device: unknown): Promise<BrokerAndroidBoot<Receipt>> {
        if (parsed.waitForBoot !== true) return {ok: true, ready: false, skipped: true};
        const serial = brokerAndroidSerial(device);
        const timeout = bootLimitMs(parsed.backend, parsed.bootTimeoutMs);
        const deadline = ports.now() + timeout;
        const preparation = ports.prepareBootProbe(serial);
        if (preparation.kind === "unavailable") return {ok: false, ready: false, reason: "probe-unavailable", error: preparation.observation};
        const attempts: BrokerAndroidProviderResult<Receipt>[] = [];
        while (true) {
            const remaining = deadline - ports.now();
            if (remaining <= 0) break;
            const result = await ports.observeBootProbe(preparation.effect, {timeoutMs: Math.min(ports.commandTimeoutMs, remaining), outputLimit: ports.outputLimit});
            if (!result || typeof result.ok !== "boolean" || typeof result.ready !== "boolean" || typeof result.mode !== "string" || typeof result.provider !== "string") throw new Error("android-emulator-boot-probe-invalid-result");
            attempts.push(result);
            if (ports.now() >= deadline) break;
            if (result.ok && result.ready) return {ok: true, ready: true, result, attempts: attempts.slice(-4)};
            const pacingRemaining = deadline - ports.now();
            if (pacingRemaining <= 0) break;
            await ports.sleep(Math.min(1000, pacingRemaining));
        }
        return {ok: false, ready: false, reason: "deadline-exceeded", serial, last: attempts.at(-1), attempts: attempts.slice(-8)};
    }

    async function start(input: BrokerAndroidLifecycleInput<Effect>): Promise<BrokerAndroidLifecycleOutcome<Effect, Receipt>> {
        const {ownerId, parsed, plan, expectedDevice} = input;
        const preparation = plan?.preparation;
        if (!preparation || preparation.kind !== "ready") return refusal(input, "invalid", preparation?.kind === "unavailable" ? preparation.error : "missing-provider-command", {
            missing: preparation?.kind === "unavailable" ? preparation.missing : [], plan: plan || null, invoked: false, mutatesHost: false,
        });
        const lifecycle = expectedDevice && typeof expectedDevice === "object" ? (expectedDevice as Record<string, unknown>).lifecycle : null;
        const recorded = brokerAndroidField(expectedDevice, "status");
        const pending = recorded === "starting" || brokerAndroidField(lifecycle, "operation") === "start";
        let found: Awaited<ReturnType<typeof look>> | null = null;
        try {
            if (pending || recorded === "running") found = await look(brokerAndroidField(expectedDevice, "avdName"));
            if (pending && found?.state === "unknown") return refusal(input, "conflict", "android-emulator-start-recovery-required", {
                device: expectedDevice, invoked: false, mutatesHost: false,
            });
            const port = brokerAndroidNumber(plan?.device, "port");
            if (ports.validPort(port)) {
                const live = await ports.livePorts();
                if (!live.ok) return refusal(input, live.reason, live.error, {detail: live.detail, invoked: false, mutatesHost: false});
                if (live.ports.size > 0) found ??= await look(brokerAndroidField(expectedDevice, "avdName"));
                if (!found?.serial && port !== null && live.ports.has(port)) return refusal(input, "conflict", "android-emulator-port-conflict", {detail: `port-${port}-already-in-use`, invoked: false, mutatesHost: false});
            }
        } catch { return refusal(input, "provider-failed", "android-emulator-start-preflight-failed", {invoked: false, mutatesHost: false}); }
        let reservation: BrokerAndroidPublication;
        try {
            const marker = {runtimeId: ports.runtimeId(), operation: "start", claimedAt: ports.timestamp()};
            reservation = ports.transition(ownerId, parsed, expectedDevice, candidate => ({...candidate, ...(found?.serial ? brokerAndroidAddress(candidate, found.serial) : {}), status: "starting", bootReady: false, lastBootCheck: null, lifecycle: marker, updatedAt: ports.timestamp()}));
        } catch (error) {
            let stateError: string | null = null;
            try { stateError = ports.stateErrorCode(error); } catch { /* Unknown failures retain only fixed semantic evidence. */ }
            return refusal(input, "state-write-failed", "owner-device-state-reservation-failed", {
                stateError: stateError || "owner-state-write-failed", ...(stateError ? {stateCause: error} : {}), invoked: false, mutatesHost: false,
            });
        }
        if (!reservation.matched) return refusal(input, "conflict", "owner-device-state-conflict", {found: reservation.found, device: reservation.device, invoked: false, mutatesHost: false});

        let execution: BrokerAndroidProviderResult<Receipt> = {ok: false, mode: preparation.mode, provider: preparation.provider};
        let boot: BrokerAndroidBoot<Receipt> | null = null;
        let phase: "execution" | "boot-confirmation" | "publication" = "execution";
        const observed = () => ({plan: plan || null, device: reservation.device, ...(boot ? {boot} : {}), invoked: true as const, mutatesHost: true, execution});
        try {
            const result: BrokerAndroidProviderResult<Receipt> = found?.state === "running" ? {ok: true, mode: "noop", provider: preparation.provider}
                : await ports.executePrepared(preparation.effect, {timeoutMs: ports.commandTimeoutMs, outputLimit: ports.outputLimit});
            if (!result || typeof result.ok !== "boolean" || typeof result.mode !== "string" || typeof result.provider !== "string") return {
                kind: "provider-failed", error: "provider-command-failed", detail: "android-emulator-execution-invalid-result", ...observed(),
            };
            execution = result;
            if (!brokerAndroidCommandSucceeded(execution)) return {kind: "provider-failed", error: "provider-command-failed", ...observed()};
            phase = "boot-confirmation";
            boot = await confirmBoot(parsed, reservation.device);
            if (!boot.ok) return {kind: "provider-failed", error: "provider-command-failed", detail: "android-emulator-boot-confirmation-failed", ...observed()};
            phase = "publication";
            const publication = ports.transition(ownerId, parsed, reservation.device, candidate => ({...brokerAndroidReplacement(candidate, parsed, boot), updatedAt: ports.timestamp()}));
            if (!publication.matched) return {
                kind: "publication-conflict", error: "owner-device-state-conflict", ownerId, backend: parsed.backend, deviceId: parsed.deviceId,
                found: publication.found, ...observed(), device: publication.device,
            };
            return {kind: "completed", ...observed(), device: publication.device};
        } catch (error) {
            let stateError: string | null = null;
            if (phase === "publication") {
                try { stateError = ports.stateErrorCode(error); } catch { /* Unknown failures retain only fixed semantic evidence. */ }
            }
            return {
                kind: "provider-failed", error: phase === "publication" ? "owner-device-state-publication-failed" : "provider-command-failed",
                detail: `android-emulator-${phase}-failed`, ...(phase === "publication" ? {stateError: stateError || "owner-state-write-failed", ...(stateError ? {stateCause: error} : {})} : {}), ...observed(),
            };
        }
    }

    async function invoke(input: BrokerAndroidLifecycleInput<Effect>): Promise<BrokerAndroidLifecycleOutcome<Effect, Receipt>> {
        const {ownerId, parsed, plan} = input;
        let expectedDevice = input.expectedDevice;
        const preparation = plan?.preparation;
        if (!preparation || preparation.kind === "unavailable") return {
            kind: "refused", reason: "invalid", error: preparation?.error || "missing-provider-command",
            missing: preparation?.missing || [], plan: plan || null,
        };
        const deletingArtifacts = parsed.command === "device_delete" && parsed.deleteAvd === true;
        // Dropping the record of a running emulator would leave nobody to turn it off.
        if (parsed.command === "device_delete" && !deletingArtifacts && !parsed.force && brokerAndroidField(plan?.device, "status") !== "stopped"
            && (await look(brokerAndroidField(plan?.device, "avdName"))).state !== "stopped") return refusal(input, "conflict", "android-avd-active");
        if (deletingArtifacts) {
            const name = brokerAndroidField(plan?.device, "avdName");
            const root = ports.approvedAvdRoot(brokerAndroidField(plan?.device, "avdRoot"));
            if (!root || !name || !ports.ownedAvdName(name, ownerId)) return refusal(input, "conflict", !root ? "android-avd-root-unavailable" : "android-avd-identity-unavailable");
            const live = await ports.liveAvds();
            if (!live.ok) return refusal(input, live.reason, "android-avd-liveness-unverified", {detail: live.detail});
            if (live.names.has(name)) return refusal(input, "conflict", "android-avd-active");
            const processes = await ports.avdProcesses(name);
            if (!processes.ok) return refusal(input, processes.reason, "android-avd-liveness-unverified", {detail: processes.detail});
            if (processes.active) return refusal(input, "conflict", "android-avd-active");
        }
        let running: Awaited<ReturnType<typeof look>> | null = null;
        if (parsed.command === "device_stop") {
            running = await look(brokerAndroidField(plan?.device, "avdName"));
            if (!running.serial && running.state !== "stopped") return refusal(input, "provider-unavailable", "android-emulator-identity-unavailable", {detail: running.detail || "no-emulator-answers-with-this-avd-name"});
        }
        const auxiliary = parsed.command === "device_stop" || parsed.command === "device_delete" ? await ports.cleanupAuxiliary(ownerId, parsed, expectedDevice) : null;
        if (auxiliary?.committed) expectedDevice = structuredClone(auxiliary.device);
        if (auxiliary?.result.ok === false) return {
            kind: "auxiliary-failed", error: "auxiliary-runtime-cleanup-failed", plan: plan || null,
            device: auxiliary.device, auxiliaryCleanup: auxiliary.result, invoked: false,
            mutatesHost: auxiliary.result.changed === true || auxiliary.result.appium.cleared === true || auxiliary.result.recording.cleared === true || auxiliary.result.minimizeWatchdog.cleared === true,
        };
        const execution = deletingArtifacts || preparation.kind === "metadata-only"
            ? await ports.metadataObservation(deletingArtifacts ? "delete-artifacts" : "delete-metadata", {timeoutMs: deletingArtifacts ? 120000 : ports.commandTimeoutMs, outputLimit: ports.outputLimit})
            : running && !running.serial ? {ok: true, mode: "noop", provider: preparation.provider}
                : await ports.executePrepared(running?.serial ? ports.prepareStopAt(running.serial) : preparation.effect, {timeoutMs: ports.commandTimeoutMs, outputLimit: ports.outputLimit});
        let success = brokerAndroidCommandSucceeded(execution);
        if (!success && parsed.command === "device_stop") {
            // Nobody answers when it ended by itself. After a start that failed, this makes the next one possible.
            const name = brokerAndroidField(plan?.device, "avdName");
            success = Boolean(name) && await inactive(name!);
        }
        if (success && running?.serial) {
            const stopFailure = await confirmStop(plan?.device, running.serial);
            if (stopFailure) return {
                kind: "stop-unconfirmed", error: "android-emulator-stop-unconfirmed", ownerId, backend: parsed.backend, deviceId: parsed.deviceId,
                detail: stopFailure, plan: plan || null, device: plan?.device, invoked: true, mutatesHost: true, execution,
            };
        }
        if (deletingArtifacts) {
            const name = brokerAndroidField(plan?.device, "avdName");
            const root = ports.approvedAvdRoot(brokerAndroidField(plan?.device, "avdRoot"));
            try {
                if (!name || !root) throw new Error("missing-provider-metadata");
                await ports.removeAvdArtifacts(name, ownerId, root, () => inactive(name));
                success = true;
            } catch { return refusal(input, "provider-failed", "android-avd-artifact-cleanup-failed"); }
        }
        const publication = success ? ports.transition(ownerId, parsed, expectedDevice, candidate => parsed.command === "device_delete" ? null : {...brokerAndroidReplacement(candidate, parsed, null), updatedAt: ports.timestamp()}) : null;
        const observed = {
            plan: plan || null, device: success ? publication?.device : plan?.device,
            ...(auxiliary ? {auxiliaryCleanup: auxiliary.result} : {}),
            invoked: true as const, mutatesHost: success, execution,
        };
        if (publication && !publication.matched) return {
            kind: "publication-conflict", error: "owner-device-state-conflict", ownerId, backend: parsed.backend, deviceId: parsed.deviceId, found: publication.found, ...observed,
        };
        if (!success) return {kind: "provider-failed", error: "provider-command-failed", ...observed, mutatesHost: false};
        return {kind: "completed", ...observed};
    }

    function stop(input: BrokerAndroidLifecycleInput<Effect>) {return invoke(input);}
    function deleteDevice(input: BrokerAndroidLifecycleInput<Effect>) {return invoke(input);}
    return {create, start, stop, delete: deleteDevice};
}
