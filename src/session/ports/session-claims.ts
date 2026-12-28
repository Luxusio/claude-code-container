import type { ProcessStartObservation, SessionLockLiveness } from "../domain/session-lock.js";
import type { SessionClaimObservationSnapshot, SessionClaimObservationStore } from "./session-claim-observation.js";
import type { SessionOwnershipReceipt } from "./session-ownership.js";
import type { NativeRuntimeInvocation } from "../../runtime/ports/index.js";

export interface LeftContainer { readonly containerId: string; readonly runtimeInvocation: NativeRuntimeInvocation }

/** Qualified file effects used only while the caller holds the exact lifecycle guard. */
export interface SessionClaimResponsibilityPorts {
    captureClaim(name: string): { receipt: SessionOwnershipReceipt; content: string };
    matchesClaim(receipt: SessionOwnershipReceipt): boolean;
    retireClaim(receipt: SessionOwnershipReceipt): undefined;
    observationStore: SessionClaimObservationStore;
    projectId(path: string): string;
    /** Revoke an exact current claim after the caller positively verifies its owner is dead. */
    retireStaleClaim?(receipt: SessionOwnershipReceipt): undefined;
    /** Removes a record that was never finished and that nobody can be writing any more. */
    retireUnfinishedClaim(name: string): undefined;
    cleanup(snapshot: SessionClaimObservationSnapshot): void;
    /** The container that a session left running because the only other one was still preparing. Whoever ends last stops it. */
    leftContainer: {
        read(prefix: string): LeftContainer | undefined;
        write(prefix: string, left: LeftContainer): undefined;
        clear(prefix: string): undefined;
        stop(left: LeftContainer): undefined;
    };
}

export interface SessionClaimsPorts {
    responsibility?: SessionClaimResponsibilityPorts;
    ensureDirectory(): undefined;
    listEntries(): string[];
    claimPath(name: string): string;
    claimName(path: string): string;
    readClaim(name: string): string;
    writeClaim(path: string, content: string): undefined;
    removeClaim(path: string): undefined;
    createId(): string;
    currentPid(): number;
    startToken(pid: number): string | null;
    observeOwners(pids: readonly number[]): ReadonlyMap<number, ProcessStartObservation>;
    classify(content: string, observations: ReadonlyMap<number, ProcessStartObservation>): SessionLockLiveness;
    withLifecycleLock<T>(prefix: string, operation: () => T): T;
}
