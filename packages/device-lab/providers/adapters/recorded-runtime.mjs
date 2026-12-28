import { inspectProcessIdentity, probeProcessLiveness, recordedRuntimeProcessEnded, terminateOwnedRuntimeProcess, terminateOwnedRuntimeProcessTree } from "../state/process-identity.mjs";

/** @param {unknown} pid */
export function processIsAlive(pid) {
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && probeProcessLiveness(pid) !== "exited";
}

/** @param {unknown} pid */
export async function waitForProcessExit(pid, timeoutMs = 3000) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() <= deadline) {
        if (!processIsAlive(pid)) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return !processIsAlive(pid);
}

/** Like inspectProcessIdentity, but a number that another process has by now is an end of the recorded one.
 * @param {Parameters<typeof inspectProcessIdentity>[0]} identity
 * @param {Parameters<typeof inspectProcessIdentity>[1]} pid
 * @param {Parameters<typeof inspectProcessIdentity>[2]} [options] */
export function inspectRecordedRuntime(identity, pid, options) {
    const observation = inspectProcessIdentity(identity, pid, options);
    return observation.status === "mismatch" && recordedRuntimeProcessEnded(identity, observation)
        ? { ...observation, status: /** @type {const} */ ("exited") } : observation;
}

/** @param {any} runtime */
function alreadyEnded(runtime) {
    return inspectRecordedRuntime(runtime?.processIdentity, runtime?.pid).status === "exited"
        ? { exited: /** @type {const} */ (true), signaled: /** @type {const} */ (false), reason: /** @type {const} */ ("runtime-process-exited") } : null;
}

/** @type {typeof terminateOwnedRuntimeProcess} */
export async function terminateRecordedRuntime(runtime, label, options) {
    return alreadyEnded(runtime) ?? terminateOwnedRuntimeProcess(runtime, label, options);
}

/** @type {typeof terminateOwnedRuntimeProcessTree} */
export async function terminateRecordedRuntimeTree(runtime, label, options) {
    return alreadyEnded(runtime) ?? terminateOwnedRuntimeProcessTree(runtime, label, options);
}
