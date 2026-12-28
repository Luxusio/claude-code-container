/**
 * Making a device takes two steps: the AVD, simulator or VM, and then its record. A note names what the first
 * step makes. When both steps were interrupted in between, the next creation removes what the note names.
 * @typedef {import("./unfinished-creation.mjs").CreationNote} CreationNote
 */

/** @param {unknown} value @returns {CreationNote | null} */
export function creationNote(value) {
    if (!value || typeof value !== "object") return null;
    const { deviceId, made } = /** @type {{deviceId?: unknown, made?: Record<string, unknown> | null}} */ (value);
    if (typeof deviceId !== "string" || !deviceId || !made || typeof made !== "object") return null;
    if (typeof made.name !== "string" || !made.name || typeof made.nameWasFree !== "boolean") return null;
    if (made.root !== undefined && typeof made.root !== "string") return null;
    const { before } = made;
    if (before !== undefined && (!Array.isArray(before) || !before.every(id => typeof id === "string"))) return null;
    return /** @type {CreationNote} */ (value);
}

/** A record that uses the machine keeps it, whichever creation made it.
 * @param {CreationNote} note @param {readonly unknown[]} records */
export function creationIsRecorded(note, records) {
    return records.some(record => {
        const { id, avdName, providerInstance } = /** @type {Record<string, unknown>} */ (record ?? {});
        return id === note.deviceId || avdName === note.made.name || providerInstance === note.made.name;
    });
}

/**
 * Simulators may share a name, so the one that was made is the one that was not there before.
 * @param {CreationNote} note
 * @param {readonly {name?: unknown, udid?: unknown, state?: unknown}[]} simulators
 * @param {readonly unknown[]} records
 * @returns {{kind: "absent"} | {kind: "made", udid: string} | {kind: "unknown"}}
 */
export function simulatorOfCreation(note, simulators, records) {
    const { name, before } = note.made;
    const found = simulators.filter(simulator => simulator.name === name && !(before ?? []).includes(String(simulator.udid)));
    if (found.length === 0) return { kind: "absent" };
    const { udid, state } = found[0];
    if (!note.made.nameWasFree && !before || found.length > 1 || typeof udid !== "string" || !udid) return { kind: "unknown" };
    const used = records.some(record => {
        const kept = /** @type {Record<string, unknown>} */ (record ?? {});
        return kept.udid === udid || kept.simulatorName === name && !kept.udid;
    });
    // One that runs is in use, whatever its creation came to.
    return used || state !== "Shutdown" ? { kind: "unknown" } : { kind: "made", udid };
}
