import { operationLimitMs, TRANSFER_USUAL_MS } from "../../../providers/domain/operation-limits.mjs";
import { recordingProvider, recordingUnsupported, recordingSerial, recordingLaunchPlan, recordingObject, recordingCopyPending, recordingEndedUnseen } from "../domain/broker-recording.js";
import type { BrokerRecordingRequest, BrokerRecordingRefusal, BrokerRecordingStatusOutcome, BrokerRecordingStartOutcome, BrokerRecordingStopOutcome, BrokerRecordingTarget } from "../domain/broker-recording.js";
import type { BrokerRecordingPorts, BrokerRecordingExecution, BrokerRecordingSignal } from "../ports/broker-recording.js";
const DEVICE_BROKER_RECORDING_STOP_TIMEOUT_MS = 3000;
const RECORDING_COPY_REMEDY = "Stop the recording again to fetch its video. With force:true, a video that still cannot be fetched stays on the device and a new recording can be started.";

export function createBrokerRecordingApplication(ports: BrokerRecordingPorts) {
    const findOwnerDeviceForTool = ports.findTarget;
    const transitionOwnerRecordingRuntime = ports.publish;
    const refreshPhysicalDeviceLeaseForOperation = ports.heartbeat;
    function invokeDeviceRecordingStatus(ownerId: string, parsed: BrokerRecordingRequest): BrokerRecordingStatusOutcome {
        const match = findOwnerDeviceForTool(ownerId, parsed);
        if ("kind" in match) return match;
        const provider = recordingProvider(match.stateKey) || null;
        const observedRecording = recordingObject(match.device.recording) && !Array.isArray(match.device.recording)
            ? match.device.recording
            : null;
        const pending = recordingCopyPending(observedRecording);
        const observation = !pending && !recordingEndedUnseen(observedRecording) && observedRecording?.processIdentity && typeof observedRecording.pid === "number"
            ? ports.observeProcess(observedRecording.processIdentity, observedRecording.pid)
            : null;
        const recorderEnded = observation?.status === "mismatch" || observation?.status === "exited";
        const stopped = observedRecording && recorderEnded
            ? {...observedRecording, active: false, stoppedAt: ports.timestamp()} : null;
        const recovery = !stopped ? null : recordingCopyPending(stopped) ? {...stopped, artifactCopyPending: true}
            : recordingEndedUnseen(stopped) ? stopped : null;
        const continued = observedRecording && observation?.processIdentity
            ? {...observedRecording, processIdentity: observation.processIdentity} : null;
        const transition = !pending && !recordingEndedUnseen(observedRecording) && observedRecording && (recorderEnded || continued)
            ? transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), observedRecording, continued || recovery, match)
            : null;
        const recording = transition?.matched ? transition.device?.recording || null
            : transition ? transition.currentRecording : match.device.recording || null;
        return {kind: "observed", ownerId, tool: parsed.tool, deviceId: parsed.deviceId, backend: match.backend, stateKey: match.stateKey, recording, provider, supported: Boolean(provider),
            ...(observation?.status === "unavailable" ? {recorder: "unknown" as const} : {})};
    }

    function recordingStartPlan(ownerId: string, parsed: BrokerRecordingRequest, match: BrokerRecordingTarget): {recording: ReturnType<typeof recordingLaunchPlan>; providerTarget: string; localPath: string} | { error: BrokerRecordingRefusal } {
        const deviceId = String(parsed.deviceId);
        const now = ports.timestamp();
        if (match.stateKey === "android" || match.stateKey === "android-device") {
            const serial = recordingSerial(match.device);
            if (!serial) {
                return { error: {kind: "refused", reason: "invalid", error: "missing-provider-metadata", missing: ["serial or port"], backend: match.backend, deviceId} };
            }
            const localPath = parsed.localPath || ports.localPath(ownerId, match.stateKey, deviceId, "mp4");
            ports.prepareOutput(localPath);
            return {recording: recordingLaunchPlan(parsed, match, {localPath, timestamp: now}), providerTarget: serial, localPath};
        }
        if (match.stateKey === "ios") {
            const ownedTarget = ports.resolveIosTarget(ownerId, match.device);
            if (!ownedTarget.ok) {
                return { error: {kind: "refused", reason: "conflict", error: ownedTarget.error, missing: ownedTarget.missing, backend: match.backend, deviceId} };
            }
            const localPath = parsed.localPath || ports.localPath(ownerId, match.stateKey, deviceId, "mp4");
            ports.prepareOutput(localPath);
            return {recording: recordingLaunchPlan(parsed, match, {localPath, timestamp: now}), providerTarget: ownedTarget.target, localPath};
        }
        if (match.stateKey === "ios-device") return { error: recordingUnsupported(ownerId, parsed, match, "physical iOS recording is not mutated through broker.device.tool.invoke; use a dedicated Appium/Xcode/device-farm path when available") };
        if (match.stateKey === "windows") return { error: recordingUnsupported(ownerId, parsed, match, "Windows Sandbox recording is not broker-managed because it uses the guest-helper file channel") };
        if (match.stateKey === "macos") return { error: recordingUnsupported(ownerId, parsed, match, "macOS VM recording is not broker-managed because it uses the SSH guest-helper bridge") };
        return { error: recordingUnsupported(ownerId, parsed, match, "recording is not supported for this backend through broker.device.tool.invoke") };
    }

    async function invokeDeviceRecordingStart(ownerId: string, parsed: BrokerRecordingRequest): Promise<BrokerRecordingStartOutcome> {
        const match = findOwnerDeviceForTool(ownerId, parsed);
        if ("kind" in match) return match;
        if (["android", "android-device"].includes(match.stateKey) && parsed.timeLimitSec !== null && parsed.timeLimitSec > 180) {
            return {kind: "refused", reason: "invalid", error: "android-recording-time-limit-invalid", detail: "timeLimitSec must be an integer from 1 to 180"};
        }
        const leaseFailure = refreshPhysicalDeviceLeaseForOperation(ownerId, match, String(parsed.deviceId));
        if (leaseFailure) return leaseFailure;
        const currentRecording = recordingObject(match.device.recording) ? match.device.recording : null;
        if (recordingCopyPending(currentRecording)) {
            return {kind: "refused", reason: "conflict", error: "recording-artifact-copy-pending", remedy: RECORDING_COPY_REMEDY, ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording: currentRecording};
        }
        if (currentRecording?.active) {
            return {kind: "refused", reason: "conflict", error: "recording-already-active", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording: currentRecording};
        }
        const plan = recordingStartPlan(ownerId, parsed, match);
        if ("error" in plan) return plan.error;
        const label = String(plan.recording.provider || parsed.tool);
        const execution = match.stateKey === "android" || match.stateKey === "android-device"
            ? await ports.launchAndroidRecording(plan.providerTarget, plan.recording.remotePath || "", plan.recording.timeLimitSec || 180, plan.localPath, label)
            : await ports.launchIosRecording(plan.providerTarget, plan.localPath, label);
        if (!execution.ok) {
            return {kind: "refused", reason: "provider-failed", error: "recording-start-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, execution};
        }
        const recording: Record<string, unknown> = {
            ...plan.recording,
            runtimeId: ports.runtimeId(),
            pid: execution.pid ?? null,
            ...(execution.processIdentity ? { processIdentity: execution.processIdentity } : {}),
        };
        const transition = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), currentRecording, recording, match);
        if (!transition.matched) {
            const rollback = ports.signal(recording, "SIGINT");
            return {kind: "refused", reason: "conflict", error: "recording-runtime-state-conflict", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, found: transition.found, currentRecording: transition.currentRecording, rollback};
        }
        const updated = transition.device;
        return {kind: "started", ownerId, tool: parsed.tool, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, provider: recording.provider, recording, device: updated, execution};
    }

    async function invokeDeviceRecordingStop(ownerId: string, parsed: BrokerRecordingRequest): Promise<BrokerRecordingStopOutcome> {
        const match = findOwnerDeviceForTool(ownerId, parsed);
        if ("kind" in match) return match;
        const leaseFailure = refreshPhysicalDeviceLeaseForOperation(ownerId, match, String(parsed.deviceId));
        if (leaseFailure) return leaseFailure;
        const recording = recordingObject(match.device.recording) && !Array.isArray(match.device.recording) ? match.device.recording : null;
        const endedUnseen = recordingEndedUnseen(recording);
        const pending = recordingCopyPending(recording) || endedUnseen;
        if (!recording || (!recording.active && !pending)) {
            return {kind: "refused", reason: "conflict", error: "recording-not-active", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording: recording || null};
        }
        if (match.stateKey === "windows") return recordingUnsupported(ownerId, parsed, match, "Windows Sandbox recording stop is not broker-managed because it uses the guest-helper file channel");
        if (match.stateKey === "macos") return recordingUnsupported(ownerId, parsed, match, "macOS VM recording stop is not broker-managed because it uses the SSH guest-helper bridge");
        if (match.stateKey === "ios-device") return recordingUnsupported(ownerId, parsed, match, "physical iOS recording stop is not managed through broker.device.tool.invoke");

        const android = match.stateKey === "android" || match.stateKey === "android-device";
        const serial = android ? recordingSerial(match.device) : null;
        if (android && !serial) return {kind: "refused", reason: "invalid", error: "missing-provider-metadata", missing: ["serial or port"], backend: match.backend, deviceId: parsed.deviceId};
        const recoverableAndroid = android && recordingCopyPending({...recording, active: false, stoppedAt: ports.timestamp()});
        const observation = !pending && recoverableAndroid
            ? ports.observeProcess(recording.processIdentity, typeof recording.pid === "number" ? recording.pid : NaN) : null;
        if (observation?.status === "unavailable") {
            return {kind: "refused", reason: "provider-failed", error: "recording-stop-signal-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording};
        }
        const recorderEnded = observation?.status === "exited" || observation?.status === "mismatch";
        const context = {ownerId, target: match, recording};
        const signal: BrokerRecordingSignal = pending || recorderEnded
            ? {attempted: false, ok: true, receipt: null} : ports.signal(recording, "SIGINT", context);
        if (!signal.ok) {
            return {kind: "refused", reason: "provider-failed", error: "recording-stop-signal-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, recording};
        }
        const alreadyStopped = pending || recorderEnded || signal.stale === true;
        const executions: BrokerRecordingExecution[] = [];
        let stopCommandFailed: BrokerRecordingExecution | null = null;
        const provider = recordingProvider(match.stateKey) || String(recording.provider || "unknown");
        // A copy-complete receipt identifies the destination already copied, even if a retry supplies another path.
        // simctl writes the file itself, where the start put it.
        const localPath = (!android || recording.artifactCopied === true) && typeof recording.localPath === "string" ? recording.localPath
            : parsed.localPath || (typeof recording.localPath === "string" ? recording.localPath : ports.localPath(ownerId, match.stateKey, String(parsed.deviceId), "mp4"));
        if (android && serial && !alreadyStopped) {
            const stop = await ports.stopAndroidRecording(context, serial);
            executions.push(stop);
            if (!stop.ok) {
                // Guard refusals cannot be excused by a successful host signal.
                if (stop.refusal === "guard-refused") {
                    return {kind: "refused", reason: "provider-failed", error: "recording-stop-command-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording};
                }
                stopCommandFailed = stop;
            }
        }
        const processExited = alreadyStopped || await ports.waitForExit(recording.pid, DEVICE_BROKER_RECORDING_STOP_TIMEOUT_MS);
        if (!processExited) {
            return {kind: "uncertain", reason: "provider-failed", error: "recording-process-still-running", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording};
        }
        const hostRecorderWasSignaled = signal.attempted === true && signal.ok === true;
        if (stopCommandFailed && !hostRecorderWasSignaled && !alreadyStopped) {
            return {kind: "refused", reason: "provider-failed", error: "recording-stop-command-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording};
        }
        let stoppedRecording: Record<string, unknown> = {...recording, active: false, localPath, stoppedAt: pending ? recording.stoppedAt : ports.timestamp()};
        let expectedRecording = recording;
        let warning: { warning: "recording-file-missing" | "recording-file-incomplete"; detail: string } | null = null;
        if (android && serial && recordingCopyPending(stoppedRecording)) {
            stoppedRecording = {...stoppedRecording, artifactCopyPending: true};
            const retained = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), recording, stoppedRecording, match);
            if (!retained.matched) {
                return {kind: "refused", reason: "conflict", error: "recording-runtime-state-conflict", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, found: retained.found, currentRecording: retained.currentRecording, signal, executions};
            }
            if (stoppedRecording.artifactCopied !== true) {
                ports.prepareOutput(localPath);
                const remotePath = String(stoppedRecording.remotePath);
                const pull = () => ports.pullAndroidRecording({ownerId, target: match, recording: stoppedRecording}, serial, remotePath, localPath, operationLimitMs(parsed.helperTimeoutMs, TRANSFER_USUAL_MS));
                const look = () => ports.recordedFile({ownerId, target: match, recording: stoppedRecording}, serial, remotePath);
                let artifactCopy = await pull(), copiedBytes = -1;
                // A later copy that fails must not hide what an earlier one brought.
                const copiedOnce = artifactCopy.ok;
                for (let left = 10; artifactCopy.ok && !ports.artifactWhole(localPath) && left > 0; left--) {
                    await ports.pause(500);
                    // A file that did not grow is not copied again.
                    const file = await look();
                    if (file.state === "present" && file.bytes === copiedBytes) continue;
                    copiedBytes = file.state === "present" ? file.bytes : -1;
                    artifactCopy = await pull();
                }
                const part = artifactCopy.ok ? null : copiedOnce ? localPath
                    : typeof stoppedRecording.artifactPartPath === "string" ? stoppedRecording.artifactPartPath : null;
                executions.push(artifactCopy);
                const missing = !artifactCopy.ok && (await look()).state === "missing";
                // A guard refusal is about whose recording it is, so force does not pass it.
                const left = !missing && !artifactCopy.ok && artifactCopy.refusal === null && parsed.force === true;
                if (missing || left) {
                    // Nothing is left to wait for: without this the device could never record or be stopped again.
                    const transition = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), stoppedRecording, null, match);
                    if (!transition.matched) {
                        return {kind: "refused", reason: "conflict", error: "recording-runtime-state-conflict", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, found: transition.found, currentRecording: transition.currentRecording, signal, executions};
                    }
                    if (missing && part) return {kind: "stopped", ownerId, tool: parsed.tool, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, provider, signal, executions,
                        warning: "recording-file-incomplete", detail: `The recording broke off and may not play. What was copied is ${part}; the device does not have the rest any more.`,
                        recording: {...stoppedRecording, artifactCopyPending: false, localPath: part}, device: transition.device};
                    return {kind: "stopped", ownerId, tool: parsed.tool, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, provider, signal, executions,
                        ...(missing
                            ? {warning: "recording-file-missing" as const, detail: `There is no video: ${remotePath} is not on the device. A new recording can be started.`}
                            : {warning: "recording-file-left-on-device" as const, detail: `The video could not be fetched and stays on the device as ${remotePath}.${part ? ` A part of it was copied to ${part}.` : ""} A new recording can be started.`}),
                        recording: {...stoppedRecording, artifactCopyPending: false, ...(missing ? {artifactLost: true} : {}), localPath: part}, device: transition.device};
                }
                if (!artifactCopy.ok) {
                    let device = retained.device;
                    if (part && part !== stoppedRecording.artifactPartPath) {
                        // The next stop may find the device gone or empty, and then this is all there is.
                        const partRecording = {...stoppedRecording, artifactPartPath: part};
                        const noted = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), stoppedRecording, partRecording, match);
                        if (noted.matched) {
                            stoppedRecording = partRecording;
                            device = noted.device;
                        }
                    }
                    return {kind: "stopped-with-copy-failure", error: "recording-artifact-copy-failed", remedy: RECORDING_COPY_REMEDY, ownerId, tool: parsed.tool, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, provider, signal, executions, recording: stoppedRecording, device,
                        ...(part ? {detail: `Only a part of the video was copied to ${part}. The whole one was left on the device as ${remotePath}: stop the recording again to copy it.`} : {})};
                }
                const copiedRecording = {...stoppedRecording, artifactCopied: true};
                const copied = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), stoppedRecording, copiedRecording, match);
                if (!copied.matched) {
                    return {kind: "refused", reason: "conflict", error: "recording-runtime-state-conflict", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, found: copied.found, currentRecording: copied.currentRecording, signal, executions};
                }
                stoppedRecording = copiedRecording;
            }
            // One that never got its end stays on the device, so that nothing is lost.
            const whole = ports.artifactWhole(localPath);
            if (!whole) warning = {warning: "recording-file-incomplete", detail: `The recording broke off and may not play. What the device has stays there as ${String(stoppedRecording.remotePath)}.`};
            const removal = whole ? await ports.removeAndroidRecording({ownerId, target: match, recording: stoppedRecording}, serial, String(stoppedRecording.remotePath)) : null;
            if (removal) executions.push(removal);
            if (removal && !removal.ok) {
                return {kind: "refused", reason: "provider-failed", error: "recording-artifact-remove-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording: stoppedRecording};
            }
            expectedRecording = stoppedRecording;
        }
        const transition = transitionOwnerRecordingRuntime(ownerId, match.stateKey, String(parsed.deviceId), expectedRecording, null, match);
        if (!transition.matched) {
            return {kind: "refused", reason: "conflict", error: "recording-runtime-state-conflict", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, found: transition.found, currentRecording: transition.currentRecording, signal, executions};
        }
        return {kind: "stopped", ownerId, tool: parsed.tool, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, provider, signal, executions, ...(warning ?? {}),
            recording: {...stoppedRecording, ...(recordingCopyPending(stoppedRecording) ? {artifactCopyPending: false} : {})}, device: transition.device};
    }

    return { status: invokeDeviceRecordingStatus, start: invokeDeviceRecordingStart, stop: invokeDeviceRecordingStop };
}
