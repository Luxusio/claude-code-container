import { AsyncLocalStorage } from "async_hooks";
import { join } from "path";
import { ownerStateDir, readOwnerDevices, withOwnerDeviceOperation } from "./device-store.mjs";
import { forgetCreationsOf, forgetRecordedCreations, noteCreation, settleCreations } from "../adapters/state/unfinished-creations.mjs";

const creating = new AsyncLocalStorage();

/** Runs a creation that holds the operation of its device. */
export async function withDeviceCreation(backend, deviceId, remove, operation) {
    const directory = join(ownerStateDir(backend), "operations");
    const records = () => readOwnerDevices(backend);
    await settleCreations({ directory, deviceId, records, remove,
        whenFree: (id, settle) => withOwnerDeviceOperation(backend, id, settle, { waitMs: 0 }) });
    const result = await creating.run({ directory, deviceId }, operation);
    forgetRecordedCreations(directory, deviceId, records);
    return result;
}

/** Called right before a deletion that holds the operation of its device. */
export function forgetDeviceCreation(backend, deviceId) {
    const record = readOwnerDevices(backend).find(device => device.id === deviceId);
    if (record) forgetCreationsOf(join(ownerStateDir(backend), "operations"), record);
}

/** Called right before the AVD, simulator or VM is made. Without an answer nothing is noted. */
export function noteDeviceCreation(made) {
    const creation = creating.getStore();
    const what = creation && made();
    if (what) noteCreation(creation.directory, creation.deviceId, what);
}
