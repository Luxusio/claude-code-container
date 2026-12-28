import type { ProcessStartObservation, SessionLockLiveness } from "../domain/session-lock.js";
import type { SessionClaimObservationSnapshot, SessionClaimObservationStore } from "./session-claim-observation.js";
import type { SessionOwnershipReceipt } from "./session-ownership.js";
import type { NativeRuntimeInvocation } from "../../runtime/ports/index.js";

/** What a session was to do at its end and left to others: clean the devices of its project and stop its container. */
export interface LeftDuty {
    readonly containerId: string;
    readonly runtimeInvocation: NativeRuntimeInvocation;
    readonly projectPath: string;
    readonly profile?: string;
    /** When it first failed. */
    readonly failedSince?: number;
}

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
    /** One for each container, because the sessions of a project can use several engines. Whoever ends last does them. */
    leftDuties: {
        read(prefix: string): readonly LeftDuty[];
        write(prefix: string, duties: readonly LeftDuty[]): undefined;
        /** Fails if the container could not be stopped. */
        settle(duty: LeftDuty): undefined;
        /** Tells the user. `givenUp`: nobody tries it again. */
        reportFailure(duty: LeftDuty, error: unknown, givenUp: boolean): undefined;
        now(): number;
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
