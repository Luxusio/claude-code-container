import type {LeaseFailure} from './broker-physical-leases.js';
import { cleanupRecord, type PhysicalRecord, type AuxiliaryCleanup, type CleanupLeaseResult, type CleanupRollback } from './broker-owner-cleanup.js';
export type PhysicalParamError = {
    ok: false;
    kind: 'invalid';
    error: string;
    allowed?: string[];
};
export interface AttachParams {
    ok: true;
    backend: string;
    stateKey: string;
    deviceId: string;
    name: string | null;
    serial: string | null;
    udid: string | null;
    connection: string;
    connectionProvided: boolean;
    host: string | null;
    port: number | null;
}
export interface AppleTrustParams {
    ok: true;
    action: string;
    backend: 'ios-device';
    udid: string | null;
}
export interface AppleHostDevice {
    name: string;
    udid: string;
    version: string | null;
    connection: string;
    availability: string;
    raw: string;
}
export interface AndroidHostDevice {
    serial:string;state:string;details:PhysicalRecord;connection:string;attachable:boolean;[key:string]:unknown;
}
export interface AndroidInventory {ok:boolean;devices:AndroidHostDevice[];[key:string]:unknown}
export type AndroidSelectionReason = 'no-attachable-usb' | 'multiple-attachable-usb';
export type AppleInventoryObservation<Receipt> = {kind:'observed';devices:AppleHostDevice[];receipt:Receipt} | {kind:'failed';reason:'missing-executable'|'command-failed';receipt:Receipt};
export interface AppleTrustFacts {
    action:string;udid:string|null;selected:AppleHostDevice|null;visible:boolean;networkVisible:boolean;readyToAttach:boolean;manualRequired:boolean;
    trustState:'visible-unavailable'|'visible-to-xctrace'|'not-visible';
    ownerId?:string;inventory?:{devices:AppleHostDevice[];count:number};alreadyNetworkVisible?:boolean;
}
export interface PhysicalExecution<Receipt> {ok:boolean;receipt:Receipt}
export interface PhysicalContext<Receipt> {
    error:string; allowed?:string[]; ownerId?:string; backend?:string; deviceId?:string; hardwareId?:string;
    connection?:string; state?:string; detail?:string; selectionReason?:AndroidSelectionReason; existing?:PhysicalRecord|null;
    inventory?:AndroidInventory; inventoryObservation?:AppleInventoryObservation<Receipt>; hostDevices?:unknown[]; candidates?:unknown[]; command?:PhysicalExecution<Receipt>|AppleInventoryObservation<Receipt>;
    diagnostic?:AppleTrustFacts; device?:unknown; auxiliaryCleanup?:AuxiliaryCleanup; detached?:false;
    release?:CleanupLeaseResult|null; leaseRollback?:CleanupRollback; physicalLeaseCleanup?:CleanupLeaseResult;
    execution?:PhysicalExecution<Receipt>; invoked?:boolean; dryRun?:boolean; mutatesHost?:boolean; found?:boolean;
}
export type AttachOutcome<Receipt> = ({kind:'attached';device:PhysicalRecord;lease:PhysicalRecord;heartbeat:unknown} & ({provider:'adb';inventory:AndroidInventory}|{provider:'xcrun';inventory:AppleInventoryObservation<Receipt>;command:AppleInventoryObservation<Receipt>})) |
    {kind:'attach-refused';category:'invalid'|'missing'|'conflict'|'provider-failed'|'state-write-failed'} & PhysicalContext<Receipt> |
    {kind:'lease-refused';failure:LeaseFailure};
export type DetachOutcome<Receipt> = {kind:'detached';deviceId:string;device:unknown;release:CleanupLeaseResult|null;auxiliaryCleanup:AuxiliaryCleanup} |
    {kind:'detach-refused';category:'invalid'|'missing'|'conflict'|'provider-failed'|'state-write-failed'} & PhysicalContext<Receipt> |
    {kind:'scope-refused';failure:LeaseFailure};
export type TrustOutcome<Receipt> = {kind:'trust-observed';diagnostic:AppleTrustFacts;inventoryObservation:AppleInventoryObservation<Receipt>} |
    {kind:'trust-refused';category:'invalid'|'conflict'|'provider-failed'} & PhysicalContext<Receipt>;
export type PhysicalStopOutcome<Receipt> = {kind:'stop-preview'} |
    {kind:'stop-observed';success:boolean;device:unknown;auxiliaryCleanup:AuxiliaryCleanup;release:CleanupLeaseResult|null;execution:PhysicalExecution<Receipt>;invoked:true;dryRun:false;mutatesHost:boolean;publicationMatched:boolean;found?:boolean} |
    {kind:'stop-refused';category:'missing'|'conflict'|'provider-failed'|'state-write-failed'} & PhysicalContext<Receipt>;
export interface PhysicalStopRequest {
    backend: string;
    stateKey: string;
    deviceId: string;
    force: boolean;
    dryRun: boolean;
}
export function physicalStopReplacement(device: PhysicalRecord, timestamp: string) { return {
    ...device, status: 'detached', leaseClaimId: null, leaseClaimNonce: null, updatedAt: timestamp
}; }
export function validateAttachParams(params: unknown, deriveDeviceId: (backend: string, identity: string) => string): PhysicalParamError | AttachParams {
    if (!cleanupRecord(params)) {
        return {
            ok: false, kind: "invalid", error: "invalid-attach-params"
        };
    }
    const input = params;
    const backend = typeof input.backend === "string" ? input.backend : "";
    if (!["android-device", "ios-device"].includes(backend)) {
        return {
            ok: false, kind: "invalid", error: "invalid-attach-backend", allowed: ["android-device", "ios-device"]
        };
    }
    const stateKey = backend;
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : null;
    const serial = typeof input.serial === "string" && input.serial.trim() ? input.serial.trim() : null;
    const udid = typeof input.udid === "string" && input.udid.trim() ? input.udid.trim() : null;
    const identity = backend === "android-device" ? serial || (typeof input.host === "string" ? input.host : null) : udid;
    const deviceId = typeof input.deviceId === "string" && input.deviceId.trim()
        ? input.deviceId.trim()
        : deriveDeviceId(backend, String(identity || name || "real-device"));
    if (!deviceId || deviceId.length > 128 || /[^a-zA-Z0-9._:-]/.test(deviceId)) {
        return {
            ok: false, kind: "invalid", error: "invalid-device-id"
        };
    }
    const connectionProvided = typeof input.connection === "string";
    const connection = connectionProvided ? String(input.connection) : "usb";
    if (!["usb", "wifi"].includes(connection))
        return {
            ok: false, kind: "invalid", error: "invalid-connection"
        };
    const host = typeof input.host === "string" && input.host.trim() ? input.host.trim() : null;
    const port = Number.isFinite(input.port) ? Number(input.port) : null;
    return {
        ok: true, backend, stateKey, deviceId, name, serial, udid, connection, connectionProvided, host, port
    };
}
export function validateAppleTrustParams(params: unknown): PhysicalParamError | AppleTrustParams {
    if (!cleanupRecord(params)) {
        return {
            ok: false, kind: "invalid", error: "invalid-apple-trust-params"
        };
    }
    const input = params;
    const backend = typeof input.backend === "string" ? input.backend : "ios-device";
    if (backend !== "ios-device") {
        return {
            ok: false, kind: "invalid", error: "invalid-apple-trust-backend", allowed: ["ios-device"]
        };
    }
    const action = typeof input.action === "string" && input.action.trim() ? input.action.trim() : "status";
    if (!["status", "pair", "connect"].includes(action)) {
        return {
            ok: false, kind: "invalid", error: "invalid-apple-trust-action", allowed: ["status", "pair", "connect"]
        };
    }
    const udid = typeof input.udid === "string" && input.udid.trim() ? input.udid.trim() : null;
    return {
        ok: true, action, backend, udid
    };
}
export function appleTrustFacts(action: string, udid: string | null, hostDevice: AppleHostDevice | null): AppleTrustFacts {
    const visible = Boolean(hostDevice);
    const networkVisible = hostDevice?.connection === "wifi";
    const unavailable = hostDevice?.availability === "unavailable";
    const readyToAttach = visible && !unavailable;
    return {
        action, udid, selected: hostDevice, visible, networkVisible, readyToAttach,
        manualRequired: action !== "status" || !readyToAttach,
        trustState: visible ? unavailable ? "visible-unavailable" : "visible-to-xctrace" : "not-visible",
    };
}
/** The same device on the same phone. That an attached one is no longer held is shown by the lease, which the
 *  caller takes before it writes: a lease that is held is not given out again. */
export function physicalDeviceCanReattach(existing: Record<string, unknown>, deviceId: string, hardwareId: string, hardwareField: "serial" | "udid") {
    return existing.id === deviceId
        && existing[hardwareField] === hardwareId
        && (existing.status === "detached" || existing.status === "attached");
}
/** What still runs for, or waits on, a phone that is attached again. */
export function reattachedRuntime(existing: Record<string, unknown> | undefined) {
    if (existing?.status !== "attached") return {};
    return { ...(existing.appium ? { appium: existing.appium } : {}), ...(existing.recording ? { recording: existing.recording } : {}) };
}
export function physicalOwnerConflict(devices: unknown[], device: PhysicalRecord, hardwareField: 'serial' | 'udid') {
    const conflicts = devices.filter((candidate): candidate is PhysicalRecord => cleanupRecord(candidate) && (candidate.id === device.id || candidate[hardwareField] === device[hardwareField]));
    return {
        conflicts, allowed: conflicts.length === 0 || conflicts.length === 1 && physicalDeviceCanReattach(conflicts[0], String(device.id), String(device[hardwareField]), hardwareField)
    };
}
