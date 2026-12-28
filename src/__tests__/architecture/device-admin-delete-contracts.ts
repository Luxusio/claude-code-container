import { createDeviceAdminPhysicalTransition } from "../../device-admin/application/device-admin-delete.js";
import type { CleanupBackend, CleanupRecord } from "../../device-admin/domain/device-admin-cleanup.js";
import type { DeviceAdminPhysicalTransitionPorts, DeviceAdminLeaseScope } from "../../device-admin/ports/device-admin-delete.js";

function consumedPhysicalTransitionCapabilities<Backend extends CleanupBackend>(
    transitionPorts: DeviceAdminPhysicalTransitionPorts<Backend>,
    scope: DeviceAdminLeaseScope,
    backend: Backend,
    record: CleanupRecord,
): void {
    const transitioned: boolean = createDeviceAdminPhysicalTransition(transitionPorts).transitionPhysicalRecord("owner", backend, record, null);
    const { withLeaseLock, ...withoutAuthority } = transitionPorts;
    // @ts-expect-error Coupled record publication requires guarded lease authority.
    createDeviceAdminPhysicalTransition(withoutAuthority);
    const { removeLease, ...withoutRemoval } = scope;
    // @ts-expect-error The locked lease scope must support authoritative lease removal.
    createDeviceAdminPhysicalTransition({ ...transitionPorts, withLeaseLock: (_owner, _backend, _record, _hardware, operation) => operation(withoutRemoval) });
    // @ts-expect-error Aggregate compensation must settle inside the native locked scope.
    createDeviceAdminPhysicalTransition({ ...transitionPorts, withLeaseLock: (_owner, _backend, _record, _hardware, operation) => operation({ ...scope, writeAggregate: async () => undefined }) });
    // @ts-expect-error Owner-record CAS must settle before lease compensation is selected.
    createDeviceAdminPhysicalTransition({ ...transitionPorts, transitionRecord: async () => ({ matched: true }) });
    void [transitioned, withLeaseLock, removeLease];
}
void consumedPhysicalTransitionCapabilities;
