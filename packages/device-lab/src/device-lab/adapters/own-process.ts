import { readDeviceRuntimeProcessStartToken } from "../../device-lab-process-identity.js";

let startToken: string | null = null;

/** Windows and macOS start a program to find this out, and it never changes. A failed reading is tried again. */
export function ownProcessStartToken(): string | null {
    return startToken ??= readDeviceRuntimeProcessStartToken(process.pid);
}
