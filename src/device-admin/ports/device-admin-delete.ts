import type { CleanupBackend, CleanupRecord } from "../domain/device-admin-cleanup.js";
import type { PhysicalDeleteLease } from "../domain/device-admin-delete.js";

/** Lazy observations and individual effects inside native hardware then aggregate locks. */
export interface DeviceAdminLeaseScope {
    readLease(): PhysicalDeleteLease | null;
    readAggregate(): PhysicalDeleteLease[];
    writeAggregate(leases: PhysicalDeleteLease[]): undefined;
    writeLease(lease: PhysicalDeleteLease | null): undefined;
    removeLease(): undefined;
}
export interface DeviceAdminPhysicalTransitionPorts<Backend extends CleanupBackend> {
    hardwareId(backend: Backend, device: CleanupRecord): string | null;
    withLeaseLock<T>(ownerId: string, backend: Backend, device: CleanupRecord, hardwareId: string, operation: (scope: DeviceAdminLeaseScope) => T): T;
    sameAggregate(left: PhysicalDeleteLease[], right: PhysicalDeleteLease[]): boolean;
    missingLease(error: unknown): boolean;
    transitionRecord(ownerId: string, backend: Backend, expected: CleanupRecord, replacement: CleanupRecord | null): { matched: boolean };
}
