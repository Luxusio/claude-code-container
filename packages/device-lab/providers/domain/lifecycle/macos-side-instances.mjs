/** @typedef {import('./macos-vm-lifecycle.mjs').MacosVmDevice} MacosVmDevice */

/** @param {MacosVmDevice} device
 * @returns {Array<{kind: string, id?: string, instance: string}>} */
export function snapshotProviderInstances(device) {
    return (Array.isArray(device.snapshots) ? device.snapshots : [])
        .filter((snapshot) => snapshot.provider === "tart" && snapshot.providerInstance)
        .map((snapshot) => ({ kind: "snapshot", id: snapshot.id, instance: /** @type {string} */ (snapshot.providerInstance) }));
}

/** @param {MacosVmDevice} device
 * @returns {Array<{kind: string, id?: string, instance: string}>} */
export function restoreRecoveryProviderInstances(device) {
    const recovery = device.restoreRecovery;
    if (!recovery?.candidateProviderInstance) return [];
    return [recovery.candidateProviderInstance, ...(recovery.supersededCandidateProviderInstances || [])]
        .map((instance) => ({ kind: "restore-recovery", instance }));
}

/** The parts of the record that change when a snapshot or restore candidate is gone.
 * @param {MacosVmDevice} device @param {string} instance
 * @returns {Pick<MacosVmDevice, "snapshots" | "restoreRecovery">} */
export function withoutProviderInstance(device, instance) {
    const candidates = restoreRecoveryProviderInstances(device).map((item) => item.instance);
    const [candidateProviderInstance, ...supersededCandidateProviderInstances] = candidates.filter((item) => item && item !== instance);
    return {
        ...(device.snapshots ? { snapshots: device.snapshots.filter((snapshot) => snapshot.providerInstance !== instance) } : {}),
        ...(candidates.includes(instance) ? {
            restoreRecovery: candidateProviderInstance ? { ...device.restoreRecovery, candidateProviderInstance, supersededCandidateProviderInstances } : null,
        } : {}),
    };
}
