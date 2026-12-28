import { createHash } from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import { existsSync, mkdirSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { ownerId } from "../context.mjs";
import { createOwnerDeviceRepository } from "../application/owner-device-repository.mjs";
import { createFileOwnerDeviceRepositoryPorts } from "../adapters/state/owner-device-repository.mjs";
import { readOwnerDeviceStateFile } from "./owner-device-state.mjs";
import { withSharedMutationLockAsync } from "./shared-mutation-lock.mjs";

const ownerDeviceOperationContext = new AsyncLocalStorage();

/** Only a container has this folder. What the host keeps is there to be read, and what the container keeps itself is here. */
function containerStateRoot() {
    const root = join(homedir(), ".ccc/own-devices");
    return existsSync(root) ? root : null;
}

function hostStateDir(backend) {
    return join(homedir(), ".ccc/devices/owners", ownerId(), backend);
}

export function ownerStateDir(backend) {
    const container = containerStateRoot();
    if (!container) return hostStateDir(backend);
    const own = join(container, backend);
    // The host may have records of a backend that this container has not used yet.
    mkdirSync(own, { recursive: true, mode: 0o700 });
    return own;
}

export function ownerStateFile(backend) {
    return join(ownerStateDir(backend), "devices.json");
}

/** Until a container writes its own records it goes on from those the host keeps. */
function recordedStateFile(backend) {
    const own = ownerStateFile(backend);
    return existsSync(own) ? own : join(hostStateDir(backend), "devices.json");
}

export function ownerStateMutationLockFile(backend) {
    return join(ownerStateDir(backend), "devices.mutation.lock");
}

export function ownerDeviceOperationLockFile(backend, deviceId) {
    if (typeof deviceId !== "string" || !deviceId) throw new TypeError("Owner device operation requires a device id");
    const key = createHash("sha256").update(deviceId).digest("hex").slice(0, 32);
    return join(ownerStateDir(backend), "operations", `${key}.lock`);
}

export function withOwnerDeviceOperation(backend, deviceId, operation, options = {}) {
    if (typeof operation !== "function") throw new TypeError("Owner device operation requires a callback");
    const lockFile = ownerDeviceOperationLockFile(backend, deviceId);
    const inherited = ownerDeviceOperationContext.getStore();
    if (inherited?.get(lockFile)?.active) return Promise.resolve().then(operation);
    return withSharedMutationLockAsync(lockFile, () => {
        const token = { active: true };
        const context = new Map(inherited || []);
        context.set(lockFile, token);
        return ownerDeviceOperationContext.run(context, async () => {
            try {
                return await operation();
            } finally {
                token.active = false;
            }
        });
    }, {
        waitMs: options.waitMs ?? 30000,
        staleMs: options.staleMs ?? 15 * 60 * 1000,
    });
}

export function withOwnerDeviceOperations(backend, deviceIds, operation, options = {}) {
    if (!Array.isArray(deviceIds) || deviceIds.some((deviceId) => typeof deviceId !== "string" || !deviceId)) {
        throw new TypeError("Owner device operations require device ids");
    }
    if (typeof operation !== "function") throw new TypeError("Owner device operations require a callback");
    const ordered = [...new Set(deviceIds)].sort();
    const acquire = (index) => index >= ordered.length
        ? Promise.resolve().then(operation)
        : withOwnerDeviceOperation(backend, ordered[index], () => acquire(index + 1), options);
    return acquire(0);
}

// Bind trusted paths on the first storage operation of each public call.
// Claim input validation retains precedence over path resolution/acquisition.
// The binding is call-local, never a module-global home/owner cache.
function ownerRepository(backend) {
    let ports;
    const storage = () => ports ??= createFileOwnerDeviceRepositoryPorts({
        stateFile: ownerStateFile(backend), mutationLockFile: ownerStateMutationLockFile(backend),
    });
    return createOwnerDeviceRepository({
        read: () => storage() && readOwnerDeviceStateFile(recordedStateFile(backend)),
        exists: () => storage().exists(),
        validate: (devices) => storage().validate(devices),
        publish: (devices) => storage().publish(devices),
        withMutationLock: (operation) => storage().withMutationLock(operation),
        equals: (left, right) => storage().equals(left, right),
    });
}

export function readOwnerDevices(backend) {
    return ownerRepository(backend).read();
}

/** The records of the container and those of the host. */
export function knownOwnerDevices(backend) {
    const own = readOwnerDevices(backend);
    const host = containerStateRoot() ? readOwnerDeviceStateFile(join(hostStateDir(backend), "devices.json")) : [];
    return [...own, ...host.filter(device => !own.some(known => known.id === device.id))];
}

export function writeOwnerDevices(backend, devices) {
    return ownerRepository(backend).write(devices);
}

export function mutateOwnerDevices(backend, updater) {
    return ownerRepository(backend).mutate(updater);
}

export function claimOwnerDevice(backend, device, uniqueFields = ["id"]) {
    return ownerRepository(backend).claim(device, uniqueFields);
}

export function findOwnerDevice(backend, id) {
    return ownerRepository(backend).find(id);
}

export function updateOwnerDevice(backend, id, updater) {
    return ownerRepository(backend).update(id, updater);
}

export function transitionOwnerDeviceRecord(backend, id, expected, replacement) {
    return ownerRepository(backend).transition(id, expected, replacement);
}
