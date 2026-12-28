/** @typedef {import('./machine-state.mjs').MachineState} MachineState */
/** @typedef {import('./machine-state.mjs').MachineOperation} MachineOperation */

/** @type {Record<MachineOperation, readonly MachineState[]>} */
const WANTED = { start: ["running"], stop: ["stopped", "absent"], delete: ["absent"] };

/**
 * Whether a start, stop or delete got the machine where it should be. Tools also fail when it
 * is there already, so a failed command is no answer: the machine is looked at.
 * @param {MachineOperation} operation
 * @param {boolean} commandSucceeded
 * @param {() => MachineState} look
 */
export function reached(operation, commandSucceeded, look) {
    return commandSucceeded || WANTED[operation].includes(look());
}

/**
 * @param {MachineOperation} operation
 * @param {boolean} commandSucceeded
 * @param {() => MachineState | Promise<MachineState>} look
 */
export async function reachedAsync(operation, commandSucceeded, look) {
    return commandSucceeded || WANTED[operation].includes(await look());
}

/** Machines only, without the images they were made from. */
export function tartListArguments() {
    return ["list", "--source", "local", "--format", "json"];
}

/**
 * @param {string | null} listed Output of `tart list`, or null when it failed.
 * @param {string} instance
 * @returns {MachineState}
 */
export function tartMachineState(listed, instance) {
    /** @type {unknown} */
    let machines;
    try { machines = JSON.parse(listed ?? ""); } catch { return "unknown"; }
    if (!Array.isArray(machines)) return "unknown";
    const machine = machines.find(item => item?.Name === instance);
    if (!machine) return "absent";
    // Versions before `State` have `Running` only.
    if (machine.Running === true || machine.State === "running") return "running";
    // A suspended machine runs no program and `tart run` continues it.
    return machine.Running === false || machine.State === "stopped" || machine.State === "suspended" ? "stopped" : "unknown";
}

/** @param {unknown} state As `simctl list` names it. @returns {MachineState} */
export function simulatorMachineState(state) {
    // `simctl boot` returns while it is booting.
    return state === "Booted" || state === "Booting" ? "running" : state === "Shutdown" ? "stopped" : "unknown";
}

/**
 * @param {readonly string[] | null} ids Output of `wsb list`, or null when it failed. A closed sandbox is gone.
 * @param {string} sandboxId
 * @returns {MachineState}
 */
export function sandboxMachineState(ids, sandboxId) {
    if (!ids) return "unknown";
    return ids.some(id => id.toLowerCase() === sandboxId.toLowerCase()) ? "running" : "absent";
}

/**
 * A start finds the address again each time: a restored machine or a new lease has another one. One of the user stays.
 * `lastBootCheck`: how a start left it before `hostFound` was recorded.
 * @param {unknown} device
 */
export function addressWasFound(device) {
    const { ssh, lastBootCheck } = /** @type {{ssh?: {host?: unknown, hostFound?: unknown} | null, lastBootCheck?: {ip?: unknown} | null}} */ (device ?? {});
    return !ssh?.host || ssh.hostFound === true || ssh.host === lastBootCheck?.ip;
}

/**
 * Another machine can have the address by now, and it would be sent the password.
 * @template Device
 * @param {Device} device
 * @returns {Device}
 */
export function withoutFoundAddress(device) {
    const { ssh } = /** @type {{ssh?: Record<string, unknown> | null}} */ (device ?? {});
    if (!ssh?.host || !addressWasFound(device)) return device;
    const { hostFound: _found, ...kept } = ssh;
    return { ...device, ssh: { ...kept, host: null } };
}

/** A stop ends a recording but does not fetch it: the record stays until the file was fetched.
 * @template {{active?: unknown}} Recording
 * @param {Recording | null | undefined} recording @param {string} endedAt
 * @returns {Recording | null} */
export function endedRecording(recording, endedAt) {
    if (!recording) return null;
    return recording.active ? { ...recording, active: false, endedAt } : recording;
}
