import {reached, simulatorMachineState} from "../../../../providers/domain/lifecycle/machine-state.mjs";
import {brokerIosBootTimeoutMs, brokerIosRecord, brokerIosCommandSucceeded, brokerIosCreateCommand, brokerIosField} from "../../domain/lifecycle/ios-simulator-lifecycle.js";
import type {BrokerIosLifecycleRequest, BrokerIosLifecycleInput, BrokerIosLifecycleResponse, BrokerIosProviderResult, BrokerIosPlannedCommand, BrokerIosRollback, BrokerIosShutdownSettlement, BrokerIosShutdownState } from "../../domain/lifecycle/ios-simulator-lifecycle.js";
import type {BrokerIosSimulatorLifecyclePorts} from "../../ports/lifecycle/ios-simulator-lifecycle.js";

export async function rollbackBrokerIosCreate<Effect>(ports: BrokerIosSimulatorLifecyclePorts<Effect>, device: Record<string,unknown>, existing: Record<string,unknown> | null, command: BrokerIosPlannedCommand<Effect> | null | undefined): Promise<BrokerIosRollback> {
    if (!command || command.kind !== "ready") return {attempted: false, ok: true, reason: "no-provider-resource-created"};
    if (existing?.udid === device.udid) return {attempted: false, ok: true, reason: "provider-resource-owned-by-existing-device"};
    const target = typeof device.udid === "string" ? device.udid : "";
    if (!target) return {attempted: false, ok: false, reason: "created-simulator-udid-missing"};
    if (!command.canCompensate) return {attempted: false, ok: false, reason: "created-simulator-provider-command-missing"};
    const result = await ports.execute(ports.prepareDelete(command.effect,target),{timeoutMs: ports.machineTimeoutMs, outputLimit: ports.outputLimit});
    return {attempted: true, ok: brokerIosCommandSucceeded(result), result};
}
export function createBrokerIosRecord(ownerId: string, parsed: BrokerIosLifecycleRequest, ports: {timestamp: () => string}): Record<string,unknown> {
    return brokerIosRecord(ownerId,parsed,parsed.create || {},ports.timestamp());
}
export function planBrokerIosCreateCommand<Effect>(ownerId: string, parsed: BrokerIosLifecycleRequest, ports: Pick<BrokerIosSimulatorLifecyclePorts<Effect>, "prepareCreate">, create = parsed.create || {}): BrokerIosPlannedCommand<Effect> {
    if (create.createSimulator === true) return ports.prepareCreate(brokerIosCreateCommand(ownerId,parsed,create));
    return {kind: "metadata-only"};
}
export async function planBrokerIosExistingCommand<Effect>(ownerId: string, parsed: BrokerIosLifecycleRequest, device: unknown, ports: Pick<BrokerIosSimulatorLifecyclePorts<Effect>, "verifyOwnedTarget" | "prepareExisting">): Promise<BrokerIosPlannedCommand<Effect>> {
    if (parsed.command === "device_delete" && parsed.deleteSimulator !== true) return {kind: "metadata-only"};
    const owned = await ports.verifyOwnedTarget(ownerId,device);
    // Removed outside CCC: there is nothing to turn off or delete but the record.
    if (!owned.ok && owned.absent && (parsed.command === "device_stop" || parsed.command === "device_delete")) return {kind: "metadata-only"};
    if (!owned.ok) return {kind: "unavailable", error: owned.error, missing: owned.missing};
    return ports.prepareExisting({parsed, target: owned.target});
}

export function createBrokerIosSimulatorLifecycle<Effect>(ports: BrokerIosSimulatorLifecyclePorts<Effect>) {
    const createRecord = (ownerId: string, parsed: BrokerIosLifecycleRequest) => createBrokerIosRecord(ownerId,parsed,ports);
    const planCreate = (ownerId: string, parsed: BrokerIosLifecycleRequest, create = parsed.create || {}) => planBrokerIosCreateCommand(ownerId,parsed,ports,create);
    const planExisting = (ownerId: string, parsed: BrokerIosLifecycleRequest, device: unknown) => planBrokerIosExistingCommand(ownerId,parsed,device,ports);
    async function create(input: BrokerIosLifecycleInput<Effect>): Promise<BrokerIosLifecycleResponse<Effect>> {
        const {ownerId,parsed,plan} = input;
        const command = plan?.providerCommand;
        if (command?.kind === "unavailable") return {kind: "refused", error: command.error, missing: command.missing || [], plan: plan || null};
        let execution: BrokerIosProviderResult = {ok: true, mode: "noop", provider: "host-broker-state", receipt: null};
        let createdUdid: string | null = null;
        if (command?.kind === "ready") {
            const result = await ports.executeCreate(command.effect,{timeoutMs: ports.machineTimeoutMs, outputLimit: ports.outputLimit});
            execution = result;
            if (!brokerIosCommandSucceeded(execution)) return {kind: "provider-failed", error: execution.typedCreateInvalidResult === true ? "hyper-v-create-invalid-result" : "provider-command-failed", plan, execution};
            createdUdid = result.createdUdid;
        }
        let persistedParsed = parsed;
        if (parsed.create?.createSimulator === true && execution.mode !== "noop") {
            const udid = createdUdid;
            if (!udid) return {kind: "provider-failed", error: "ios-simulator-create-invalid-udid", plan, execution};
            persistedParsed = {...parsed, create: {...(parsed.create || {}),udid}};
        }
        const device = createRecord(ownerId,persistedParsed);
        let claim;
        try {claim = ports.claimDefinition(ownerId,persistedParsed,device);}
        catch (cause) {
            const rollback = await rollbackBrokerIosCreate(ports,device,null,command);
            if (!rollback.ok) return {kind: "rollback-failed", error: "owner-device-state-rollback-failed", stateError: ports.stateErrorCode(cause) || "owner-state-write-failed", rollback};
            return {kind: "state-failed", cause, rollback};
        }
        if (!claim.ok) {
            const rollback = await rollbackBrokerIosCreate(ports,device,claim.existing,command);
            return {kind: "claim-conflict", error: rollback.ok ? claim.error : "owner-device-conflict-rollback-failed", field: claim.field, value: claim.value, existing: claim.existing, rollback};
        }
        return {kind: "completed", plan, device, execution, success: true};
    }
    async function existing(input: BrokerIosLifecycleInput<Effect>): Promise<BrokerIosLifecycleResponse<Effect>> {
        const {ownerId,parsed,plan} = input;
        let expected = input.expectedDevice;
        const command = plan?.providerCommand;
        if (!command || command.kind === "unavailable") return {kind: "refused", error: command?.error || "missing-provider-command", missing: command?.missing || [], plan: plan || null};
        const auxiliary = parsed.command === "device_stop" || parsed.command === "device_delete" ? ports.cleanupAuxiliary(ownerId,parsed,expected) : null;
        if (auxiliary?.committed) expected = structuredClone(auxiliary.device);
        if (auxiliary?.result.ok === false) return {kind: "auxiliary-failed", plan, device: auxiliary.device, auxiliary: auxiliary.result};
        const stopping = parsed.command === "device_stop" && command.kind === "ready";
        const deadline = stopping ? ports.now() + ports.machineTimeoutMs : Infinity;
        const remainingMs = () => Math.max(0, deadline - ports.now());
        const commandAllowance = stopping ? Math.floor(remainingMs())
            // Who waits for the boot waits no longer than that.
            : parsed.command === "device_start" && parsed.waitForBoot === true ? Math.min(ports.machineTimeoutMs, Math.max(ports.commandTimeoutMs, brokerIosBootTimeoutMs(parsed)))
            : ports.machineTimeoutMs;
        const startedAt = ports.now();
        if (stopping && !(commandAllowance >= 1)) return {kind: "operation-failed", plan, device: expected,
            execution: {ok: false, mode: "exec", provider: command.provider, receipt: null}, success: false,
            shutdown: {ok: false, reason: "timed-out", attempts: 0, lastState: null}, invoked: false,
            mutatesHost: Boolean(auxiliary && (auxiliary.result.changed || auxiliary.result.appium.cleared === true || auxiliary.result.recording.cleared === true || auxiliary.result.minimizeWatchdog.cleared === true)), recoveryRequired: false,
            ...(auxiliary ? {auxiliary: auxiliary.result} : {})};
        const execution: BrokerIosProviderResult = command.kind === "metadata-only"
            ? {ok: true, mode: "noop", provider: "host-broker-state", receipt: null}
            : await ports.execute(command.effect,{timeoutMs: commandAllowance, outputLimit: ports.outputLimit});
        let success = brokerIosCommandSucceeded(execution);
        if (!success && command.kind === "ready" && parsed.command !== "device_delete") {
            const timeoutMs = Math.floor(Math.min(ports.commandTimeoutMs, remainingMs()));
            const state = timeoutMs >= 1 ? await ports.observeState(command.effect,ownerId,expected,{timeoutMs, outputLimit: ports.outputLimit}) : null;
            success = reached(stopping ? "stop" : "start",false,() => simulatorMachineState(state)) || stopping && state === "Shutting Down";
        }
        let shutdown: BrokerIosShutdownSettlement | undefined;
        let retryExecution: BrokerIosProviderResult | undefined;
        if (success && stopping) {
            let attempts = 0;
            let commandAttempts: 1 | 2 = 1;
            let lastState: BrokerIosShutdownState = null;
            shutdown = {ok: false, reason: "timed-out", attempts, lastState};
            while (true) {
                const timeoutMs = Math.floor(remainingMs());
                if (!(timeoutMs >= 1)) break;
                let observation;
                try { observation = await ports.observeShutdown(command.effect, ownerId, expected, {timeoutMs, outputLimit: ports.outputLimit}); }
                catch { shutdown = {ok: false, reason: "observation-failed", attempts: attempts + 1, lastState}; break; }
                attempts++;
                const recognized = observation.ok && ["Shutdown", "Booted", "Shutting Down"].includes(observation.state || "");
                if (recognized) lastState = observation.state;
                if (!(Math.floor(remainingMs()) >= 1)) { shutdown = {ok: false, reason: "timed-out", attempts, lastState}; break; }
                if (!recognized) {
                    shutdown = {ok: false, reason: "observation-failed", attempts, lastState}; break;
                }
                if (observation.state === "Shutdown") { shutdown = {ok: true, attempts, lastState: "Shutdown"}; break; }
                if (observation.state === "Booted" && commandAttempts === 1) {
                    const retry = await ports.executeShutdownIfCurrent(ownerId, parsed, expected, command.effect, {remainingMs, outputLimit: ports.outputLimit});
                    if (retry.kind === "state-conflict") return {kind: "state-conflict", plan, device: retry.device, execution, success: false,
                        publication: {found: retry.found, matched: false, device: retry.device},
                        shutdown: {ok: false, reason: "observation-failed", attempts, lastState, commandAttempts}, mutatesHost: true, recoveryRequired: true,
                        ...(auxiliary ? {auxiliary: auxiliary.result} : {})};
                    if (retry.kind === "timed-out") { shutdown = {ok: false, reason: "timed-out", attempts, lastState}; break; }
                    retryExecution = retry.execution;
                    commandAttempts = 2;
                }
                const pauseMs = Math.min(100, Math.floor(remainingMs()));
                shutdown = {ok: false, reason: "timed-out", attempts, lastState};
                if (!(pauseMs >= 1)) break;
                await ports.sleep(pauseMs);
            }
            shutdown = {...shutdown, commandAttempts};
            success = shutdown.ok;
        }

        if (shutdown?.ok && !(Math.floor(remainingMs()) >= 1)) { shutdown = {...shutdown, ok: false, reason: "timed-out"}; success = false; }
        const simulatorBoot = success && command.kind === "ready" && parsed.command === "device_start" && parsed.waitForBoot === true
            ? await ports.confirmBoot(command.effect,{timeoutMs: Math.max(1, Math.floor(brokerIosBootTimeoutMs(parsed) - (ports.now() - startedAt))), outputLimit: ports.outputLimit}) : undefined;
        const publication = success ? ports.publish(ownerId,parsed.stateKey,parsed.deviceId,expected,parsed.command === "device_start" ? {kind: "start", ...(simulatorBoot ? {ready: simulatorBoot.ready} : {})} : {kind: parsed.command === "device_stop" ? "stop" : "delete"}, stopping ? {remainingMs} : undefined) : undefined;
        if (shutdown?.ok && publication?.deadlineExpired) { shutdown = {...shutdown, ok: false, reason: "timed-out"}; success = false; }
        const device = success ? publication?.device : shutdown ? expected : plan?.device;
        return {kind: publication && !publication.matched ? "state-conflict" : success ? "completed" : "operation-failed", plan, device, execution, success, publication, ...(simulatorBoot ? {simulatorBoot} : {}), ...(retryExecution ? {retryExecution} : {}), ...(auxiliary ? {auxiliary: auxiliary.result} : {}), ...(shutdown ? {shutdown, mutatesHost: true, recoveryRequired: !shutdown.ok} : {}) };
    }
    /** Dropping the record of a running simulator would leave nobody to turn it off. */
    async function remove(input: BrokerIosLifecycleInput<Effect>): Promise<BrokerIosLifecycleResponse<Effect>> {
        const {ownerId,parsed,plan,expectedDevice} = input;
        const found = brokerIosField(expectedDevice,"status") === "stopped" ? null : await ports.verifyOwnedTarget(ownerId,expectedDevice);
        if (!found?.ok || !found.state || found.state === "Shutdown") return existing(input);
        if (!parsed.force) return parsed.deleteSimulator === true ? existing(input) : {kind: "refused", error: "ios-simulator-active", missing: ["stopped simulator, or force"], plan: plan || null};
        const stopping = {...parsed, command: "device_stop"};
        const stopped = await existing({...input, parsed: stopping, plan: {...plan, providerCommand: ports.prepareExisting({parsed: stopping, target: found.target})}});
        return stopped.kind === "completed" ? existing({...input, expectedDevice: structuredClone(stopped.device)}) : stopped;
    }
    return {create, start: existing, stop: existing, delete: remove, createRecord, planCreate, planExisting};
}
