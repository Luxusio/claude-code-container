/** How long each kind of device operation may take. Whoever waits for one adds to these numbers; nobody repeats them. */
export const ANDROID_STOP_CONFIRMATION_MS = 30_000;
/** A command of up to 120 seconds, and looking whether the machine is off. */
export const HYPER_V_STOP_LIMIT_MS = 150_000;

/** Turning a device off, from ending what runs on it to seeing that it is off. */
export function deviceStopLimitMs(stateKey: string, commandTimeoutMs: number): number {
    if (stateKey === "windows-vm" || stateKey === "linux-vm") return HYPER_V_STOP_LIMIT_MS;
    return stateKey === "android" ? 2 * commandTimeoutMs + ANDROID_STOP_CONFIRMATION_MS : commandTimeoutMs;
}
