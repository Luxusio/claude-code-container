/** How long each kind of device operation may take: the one table of these numbers.
 * A caller asks for its limit here; whoever waits for a caller adds a margin with the functions below. */
const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const OPERATION_USUAL_MS = 30 * SECOND;
/** The largest timeoutMs a tool accepts. No layer below may cut a request shorter. */
export const OPERATION_MAXIMUM_MS = 10 * MINUTE;
/** A file or an app on its way over a slow connection. */
export const TRANSFER_USUAL_MS = 5 * MINUTE;
/** The broker's child process, over the operation it carries. */
export const OPERATION_PROCESS_MARGIN_MS = 15 * SECOND;
/** Whoever asks the broker, over the operation it asks for. */
export const OPERATION_REQUEST_MARGIN_MS = 30 * SECOND;

export const BOOT_MAXIMUM_MS = 20 * MINUTE;
const BOOT_MINIMUM_MS = SECOND;

/** One command that makes, starts, turns off, resizes or deletes a virtual machine, sandbox or simulator. */
export const MACHINE_COMMAND_MS = MINUTE;
export const ANDROID_STOP_CONFIRMATION_MS = 30 * SECOND;
/** A command of up to 120 seconds, and looking whether the machine is off. */
export const HYPER_V_STOP_LIMIT_MS = 150 * SECOND;

const usualByTool = new Map([
    ["device_upload", TRANSFER_USUAL_MS],
    ["device_download", TRANSFER_USUAL_MS],
    ["device_install_app", TRANSFER_USUAL_MS],
    ["mobile_install_app", TRANSFER_USUAL_MS],
    // Stopping also brings the finished file over.
    ["device_record_video_stop", TRANSFER_USUAL_MS],
]);

const usualBootByBackend = new Map([
    ["windows-vm", 5 * MINUTE],
    ["linux-vm", 5 * MINUTE],
    ["macos-vm", 5 * MINUTE],
]);

/** @param {string} tool */
export function operationUsualMs(tool) {
    return usualByTool.get(tool) ?? OPERATION_USUAL_MS;
}

/** The time asked for, up to the maximum; anything that is no time gives the usual one.
 * @param {unknown} requestedMs @param {number} [usualMs] */
export function operationLimitMs(requestedMs, usualMs = OPERATION_USUAL_MS) {
    const requested = Number(requestedMs);
    if (!Number.isFinite(requested) || requested <= 0) return usualMs;
    return Math.min(OPERATION_MAXIMUM_MS, Math.max(1, Math.trunc(requested)));
}

/** @param {string} tool @param {unknown} requestedMs */
export function operationProcessLimitMs(tool, requestedMs) {
    return operationLimitMs(requestedMs, operationUsualMs(tool)) + OPERATION_PROCESS_MARGIN_MS;
}

/** @param {string} tool @param {unknown} requestedMs */
export function operationRequestLimitMs(tool, requestedMs) {
    return operationLimitMs(requestedMs, operationUsualMs(tool)) + OPERATION_REQUEST_MARGIN_MS;
}

/** Waiting until a started device can be used.
 * @param {string | null | undefined} backend @param {unknown} requestedMs */
export function bootLimitMs(backend, requestedMs) {
    return typeof requestedMs === "number" && Number.isFinite(requestedMs)
        ? Math.min(BOOT_MAXIMUM_MS, Math.max(BOOT_MINIMUM_MS, requestedMs))
        : usualBootByBackend.get(backend ?? "") ?? MINUTE;
}

/** Turning a device off, from ending what runs on it to seeing that it is off.
 * @param {string} stateKey @param {number} commandTimeoutMs @param {number} [machineCommandMs] */
export function deviceStopLimitMs(stateKey, commandTimeoutMs, machineCommandMs = MACHINE_COMMAND_MS) {
    if (stateKey === "ios") return machineCommandMs;
    // Afterwards the machine is looked at.
    if (stateKey === "macos" || stateKey === "windows") return machineCommandMs + commandTimeoutMs;
    if (stateKey === "windows-vm" || stateKey === "linux-vm") return HYPER_V_STOP_LIMIT_MS;
    return stateKey === "android" ? 2 * commandTimeoutMs + ANDROID_STOP_CONFIRMATION_MS : commandTimeoutMs;
}
