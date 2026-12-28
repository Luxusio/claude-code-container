import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { isDeepStrictEqual } from "util";
import { createOwnerDeviceRepository } from "../../application/owner-device-repository.mjs";
import { assertOwnerDeviceStateWritable, readOwnerDeviceStateFile } from "../../state/owner-device-state.mjs";
import { withSharedMutationLock, writeJsonFileAtomically } from "../../state/shared-mutation-lock.mjs";

/**
 * Bind existing native storage primitives to explicit trusted filenames.
 * This adapter never derives a home/project/owner and is not a wire entrypoint.
 * @param {{stateFile: string, mutationLockFile: string}} binding
 */
export function createFileOwnerDeviceRepositoryPorts(binding) {
    if (!binding || typeof binding.stateFile !== "string" || !binding.stateFile
        || typeof binding.mutationLockFile !== "string" || !binding.mutationLockFile) {
        throw new TypeError("Owner device repository requires explicit state and mutation lock files");
    }
    const { stateFile, mutationLockFile } = binding;
    return {
        read: () => readOwnerDeviceStateFile(stateFile),
        exists: () => existsSync(stateFile),
        validate: (devices) => assertOwnerDeviceStateWritable(devices),
        publish: (devices) => writeJsonFileAtomically(stateFile, { devices }),
        withMutationLock: (operation) => withSharedMutationLock(mutationLockFile, operation),
        equals: isDeepStrictEqual,
    };
}

/** @param {{stateFile: string, mutationLockFile: string}} binding */
export function createFileOwnerDeviceRepository(binding) {
    return createOwnerDeviceRepository(createFileOwnerDeviceRepositoryPorts(binding));
}

/** The folder of a backend below `root`, or null where there is no `root`.
 * @param {string} root @param {string} backend @returns {string | null} */
export function ownDeviceFolder(root, backend) {
    if (!existsSync(root)) return null;
    const folder = join(root, backend);
    // The host may have records of a backend that this container has not used yet.
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
}

/** @param {string} own @param {string} other @returns {string} */
export function recordedDevicesFile(own, other) {
    return existsSync(own) ? own : other;
}
