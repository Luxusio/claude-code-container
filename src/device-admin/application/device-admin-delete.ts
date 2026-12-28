import type { CleanupBackend, CleanupRecord } from "../domain/device-admin-cleanup.js";
import { physicalLeaseMatchesOwnerDevice } from "../domain/device-admin-delete.js";
import type { DeviceAdminPhysicalTransitionPorts, DeviceAdminLeaseScope } from "../ports/device-admin-delete.js";

function ownedAggregate(owner: string, device: CleanupRecord, hardwareId: string, scope: DeviceAdminLeaseScope) {
    const previous = scope.readAggregate();
    return { previous, next: previous.filter(candidate => candidate.hardwareId !== hardwareId || !physicalLeaseMatchesOwnerDevice(owner, device, candidate)) };
}

export function createDeviceAdminPhysicalTransition<Backend extends CleanupBackend>(ports: DeviceAdminPhysicalTransitionPorts<Backend>) {
    function transitionPhysicalRecord(owner: string, backend: Backend, expected: CleanupRecord, replacement: CleanupRecord | null): boolean {
        const hardwareId = ports.hardwareId(backend, expected);
        if (!hardwareId) return ports.transitionRecord(owner, backend, expected, replacement).matched;
        return ports.withLeaseLock(owner, backend, expected, hardwareId, scope => {
            const lease = scope.readLease();
            const { previous, next } = ownedAggregate(owner, expected, hardwareId, scope);
            const aggregateChanged = !ports.sameAggregate(previous, next);
            const leaseChanged = physicalLeaseMatchesOwnerDevice(owner, expected, lease);
            if (!aggregateChanged && !leaseChanged) return ports.transitionRecord(owner, backend, expected, replacement).matched;
            if (aggregateChanged) scope.writeAggregate(next);
            if (leaseChanged) {
                try { scope.removeLease(); }
                catch (error) {
                    if (!ports.missingLease(error)) {
                        if (aggregateChanged) {
                            try { scope.writeAggregate(previous); }
                            catch (rollback) { throw new AggregateError([error, rollback], "physical-lease-aggregate-rollback-failed"); }
                        }
                        throw error;
                    }
                }
            }
            let transitionError: unknown;
            let matched = false;
            try { matched = ports.transitionRecord(owner, backend, expected, replacement).matched; }
            catch (error) { transitionError = error; }
            if (matched) return true;
            const errors: unknown[] = [];
            if (leaseChanged) { try { scope.writeLease(lease); } catch (error) { errors.push(error); } }
            if (aggregateChanged) { try { scope.writeAggregate(previous); } catch (error) { errors.push(error); } }
            if (errors.length) throw new AggregateError(transitionError === undefined ? errors : [transitionError, ...errors], "physical-lease-owner-state-rollback-failed");
            if (transitionError !== undefined) throw transitionError;
            return false;
        });
    }
    return { transitionPhysicalRecord };
}
