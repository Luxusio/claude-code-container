import { randomUUID } from "crypto";
import { readdirSync, rmSync } from "fs";
import { join } from "path";
import { creationIsRecorded, creationNote } from "../../domain/lifecycle/unfinished-creation.mjs";
import { writeJsonFileAtomically } from "../../state/shared-mutation-lock.mjs";
import { readDeviceLabStateFile } from "../../state/state-file.mjs";

const SUFFIX = ".creating.json";

/** @param {string} directory @param {string} deviceId @param {import("../../domain/lifecycle/unfinished-creation.mjs").CreationNote["made"]} made */
export function noteCreation(directory, deviceId, made) {
    writeJsonFileAtomically(join(directory, `${randomUUID()}${SUFFIX}`), { deviceId, made });
}

/** @param {string} directory */
function notes(directory) {
    /** @type {string[]} */
    let names;
    try { names = readdirSync(directory).filter(name => name.endsWith(SUFFIX)); } catch { return []; }
    return names.flatMap(name => {
        const file = join(directory, name);
        try {
            const note = creationNote(readDeviceLabStateFile(file, value => value, "device-creation-note"));
            return note ? [{ file, note }] : [];
        } catch { return []; }
    });
}

/**
 * Called by a creation that holds the operation of its device. A note of another device is looked at only when
 * nobody holds that device: a creation holds it until its record is written, and a free one has ended.
 * @param {{directory: string, deviceId: string, records: () => readonly unknown[],
 *   whenFree: (deviceId: string, operation: () => Promise<void>) => Promise<void>,
 *   remove: (note: import("../../domain/lifecycle/unfinished-creation.mjs").CreationNote, records: readonly unknown[]) => boolean | Promise<boolean>}} options
 */
export async function settleCreations({ directory, deviceId, records, whenFree, remove }) {
    for (const { file, note } of notes(directory)) {
        const settle = async () => {
            const recorded = records();
            if (creationIsRecorded(note, recorded) || await remove(note, recorded)) rmSync(file, { force: true });
        };
        // What stays keeps its note and is tried again by the next creation. It does not hinder this one.
        try { await (note.deviceId === deviceId ? settle() : whenFree(note.deviceId, settle)); } catch { /* looked at again */ }
    }
}

/** After a creation: what has its record needs no note.
 * @param {string} directory @param {string} deviceId @param {() => readonly unknown[]} records */
export function forgetRecordedCreations(directory, deviceId, records) {
    const own = notes(directory).filter(({ note }) => note.deviceId === deviceId);
    if (own.length === 0) return;
    // The creation has its answer already. Records that cannot be read leave the note to the next one.
    try {
        const recorded = records();
        for (const { file, note } of own) if (creationIsRecorded(note, recorded)) rmSync(file, { force: true });
    } catch { /* kept */ }
}

/**
 * Before a record is removed, by whoever holds the operation of its device: the machine may stay by the user's choice,
 * and without the record a left-over note would have the next creation remove it.
 * @param {string} directory @param {Record<string, unknown>} record
 */
export function forgetCreationsOf(directory, record) {
    for (const { file, note } of notes(directory)) {
        if (creationIsRecorded(note, [record]) || record.simulatorName === note.made.name) rmSync(file, { force: true });
    }
}
