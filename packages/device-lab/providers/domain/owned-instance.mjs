/** The project a machine of this computer belongs to stands in its name.
 * @param {string} ownerId @param {unknown} name @returns {boolean} */
export function instanceOwned(ownerId, name) {
    return typeof name === "string" && Boolean(ownerId) && name.startsWith(`ccc-${ownerId}-`);
}

/** Whether a name says that the machine belongs to another project.
 * @param {string} ownerId @param {unknown} name @returns {boolean} */
export function instanceOfAnotherProject(ownerId, name) {
    return typeof name === "string" && /^ccc-[0-9a-f]{16}-/.test(name) && !instanceOwned(ownerId, name);
}

/** Whether every machine that a record of a macOS VM names belongs to this project. One that is not named is no fault.
 * @param {string} ownerId @param {unknown} device @returns {boolean} */
export function macosRecordOwned(ownerId, device) {
    const { providerInstance, restoreRecovery, snapshots } = /** @type {{providerInstance?: unknown, restoreRecovery?: {candidateProviderInstance?: unknown} | null, snapshots?: unknown}} */ (device ?? {});
    const saved = Array.isArray(snapshots) ? snapshots.map(snapshot => /** @type {{providerInstance?: unknown} | null} */ (snapshot)?.providerInstance) : [];
    return [providerInstance, restoreRecovery?.candidateProviderInstance, ...saved]
        .every(name => name === undefined || name === null || name === "" || instanceOwned(ownerId, name));
}
