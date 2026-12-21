import type { ProcessStartObservation, SessionLockLiveness } from "../domain/session-lock.js";

export interface SessionLockLivenessPorts {
    getPlatform(): string;
    /** `fixed`: worded in a fixed locale and time zone, for tokens that start with `utc:`. */
    observeProcessStart(pid: number, fixed?: true): ProcessStartObservation;
    observeLegacyProcess(pid: number): SessionLockLiveness;
}
