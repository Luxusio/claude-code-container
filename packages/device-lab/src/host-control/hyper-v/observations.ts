import type {HyperVLinuxSeedObservation} from "../../device-lab/domain/lifecycle/hyper-v-create-start.js";
import {
    HYPER_V_QEMU_IMG_SIGNATURE_STATUSES,
    type HyperVQemuImgSignatureStatus,
    type HyperVReadiness,
    type HyperVSetupObservation,
    type HyperVVmObservation,
    type HyperVDeleteObservation,
    type HyperVGuestProvisionObservation,
    type HyperVBaseImageObservation,
} from "./contracts.js";

const VM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseLastJsonObject(stdout: string): Record<string, unknown> | null {
    for (const line of String(stdout || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean).reverse()) {
        try {
            const parsed: unknown = JSON.parse(line);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
        } catch {
            // PowerShell may emit progress or module text before the JSON record.
        }
    }
    return null;
}

export function decodeHyperVLinuxSeedObservation(stdout: unknown): HyperVLinuxSeedObservation | null {
    try {
        const line = String(stdout || "").trim().split(/\r?\n/).at(-1) || "";
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        const value = parsed as Record<string, unknown>;
        return {
            ok: value.ok === true,
            vmId: String(value.vmId),
            vmName: String(value.vmName || ""),
            seedDiskPath: String(value.seedDiskPath || ""),
            sshPrivateKeyPath: String(value.sshPrivateKeyPath || ""),
            sshPublicKeyPath: String(value.sshPublicKeyPath || ""),
            sshHostPublicKeyPath: String(value.sshHostPublicKeyPath || ""),
            sshHostKeyFingerprint: String(value.sshHostKeyFingerprint || ""),
            knownHostsPath: String(value.knownHostsPath || ""),
            guestUsername: String(value.guestUsername || ""),
            networkAddress: String(value.networkAddress || ""),
        };
    } catch {
        return null;
    }
}

function parseMarkedJsonObject(stdout: string): Record<string, unknown> | null {
    const matches = Array.from(String(stdout || "").matchAll(/CCC_HYPER_V_RESULT_B64:([A-Za-z0-9+/=]+)/g));
    const encoded = matches.at(-1)?.[1];
    if (!encoded || encoded.length > 131072) return null;
    try {
        const decoded = Buffer.from(encoded, "base64");
        if (decoded.length === 0 || decoded.length > 65536 || decoded.toString("base64") !== encoded) return null;
        const parsed: unknown = JSON.parse(decoded.toString("utf8"));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

function isHyperVQemuImgSignatureStatus(value: unknown): value is HyperVQemuImgSignatureStatus {
    return typeof value === "string" && (HYPER_V_QEMU_IMG_SIGNATURE_STATUSES as readonly string[]).includes(value);
}

export function parseHyperVReadiness(stdout: string): HyperVReadiness | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || typeof parsed.available !== "boolean"
        || typeof parsed.totalMemoryMb !== "number" || !Number.isSafeInteger(parsed.totalMemoryMb) || parsed.totalMemoryMb < 0
        || typeof parsed.freeMemoryMb !== "number" || !Number.isSafeInteger(parsed.freeMemoryMb) || parsed.freeMemoryMb < 0
        || typeof parsed.logicalProcessors !== "number" || !Number.isSafeInteger(parsed.logicalProcessors) || parsed.logicalProcessors < 0) return null;
    return {
        ok: parsed.ok === true,
        available: parsed.available,
        platform: typeof parsed.platform === "string" ? parsed.platform : "win32",
        moduleAvailable: parsed.moduleAvailable === true,
        hypervisorPresent: parsed.hypervisorPresent === true,
        vmmsRunning: parsed.vmmsRunning === true,
        rebootPending: parsed.rebootPending === true,
        totalMemoryMb: parsed.totalMemoryMb,
        freeMemoryMb: parsed.freeMemoryMb,
        logicalProcessors: parsed.logicalProcessors,
        missing: Array.isArray(parsed.missing) ? parsed.missing.filter((item): item is string => typeof item === "string") : [],
        ...(typeof parsed.hyperVAdministratorsMember === "boolean" ? { hyperVAdministratorsMember: parsed.hyperVAdministratorsMember } : {}),
        ...(typeof parsed.managementAccess === "boolean" ? { managementAccess: parsed.managementAccess } : {}),
        ...(typeof parsed.sessionRefreshRequired === "boolean" ? { sessionRefreshRequired: parsed.sessionRefreshRequired } : {}),
        ...(typeof parsed.qemuImgAvailable === "boolean" ? { qemuImgAvailable: parsed.qemuImgAvailable } : {}),
        ...(typeof parsed.qemuImgTrusted === "boolean" ? { qemuImgTrusted: parsed.qemuImgTrusted } : {}),
        // Older probes did not report a status; anything outside the closed set is dropped, not echoed.
        ...(isHyperVQemuImgSignatureStatus(parsed.qemuImgSignatureStatus) ? { qemuImgSignatureStatus: parsed.qemuImgSignatureStatus } : {}),
        ...(Array.isArray(parsed.linuxImageMissing) ? {
            linuxImageMissing: parsed.linuxImageMissing.filter((item): item is string => typeof item === "string"),
        } : {}),
        ...(typeof parsed.detail === "string" ? { detail: parsed.detail } : {}),
    };
}

export function parseHyperVSetupObservation(stdout: string): HyperVSetupObservation | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || typeof parsed.ok !== "boolean" || parsed.featureName !== "Microsoft-Hyper-V-All"
        || typeof parsed.beforeState !== "string" || !parsed.beforeState
        || typeof parsed.afterState !== "string" || !parsed.afterState
        || typeof parsed.changed !== "boolean" || typeof parsed.elevated !== "boolean"
        || typeof parsed.rebootRequired !== "boolean"
        || (parsed.hyperVAdministratorsMember !== undefined && typeof parsed.hyperVAdministratorsMember !== "boolean")
        || (parsed.membershipChanged !== undefined && typeof parsed.membershipChanged !== "boolean")
        || (parsed.managementAccess !== undefined && typeof parsed.managementAccess !== "boolean")
        || (parsed.sessionRefreshRequired !== undefined && typeof parsed.sessionRefreshRequired !== "boolean")) return null;
    return {
        ok: parsed.ok,
        featureName: parsed.featureName,
        beforeState: parsed.beforeState,
        afterState: parsed.afterState,
        changed: parsed.changed,
        elevated: parsed.elevated,
        rebootRequired: parsed.rebootRequired,
        ...(typeof parsed.hyperVAdministratorsMember === "boolean" ? { hyperVAdministratorsMember: parsed.hyperVAdministratorsMember } : {}),
        ...(typeof parsed.membershipChanged === "boolean" ? { membershipChanged: parsed.membershipChanged } : {}),
        ...(typeof parsed.managementAccess === "boolean" ? { managementAccess: parsed.managementAccess } : {}),
        ...(typeof parsed.sessionRefreshRequired === "boolean" ? { sessionRefreshRequired: parsed.sessionRefreshRequired } : {}),
    };
}

export function parseHyperVBaseImageObservation(stdout: string): HyperVBaseImageObservation | null {
    const parsed = parseMarkedJsonObject(stdout) || parseLastJsonObject(stdout);
    if (!parsed || parsed.ok !== true || (parsed.profile !== "windows-11" && parsed.profile !== "windows-server" && parsed.profile !== "ubuntu-lts") || typeof parsed.imagePath !== "string" || typeof parsed.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(parsed.sha256) || typeof parsed.sizeBytes !== "number" || !Number.isSafeInteger(parsed.sizeBytes) || parsed.sizeBytes <= 0 || typeof parsed.virtualSizeBytes !== "number" || !Number.isSafeInteger(parsed.virtualSizeBytes) || parsed.virtualSizeBytes <= 0 || (parsed.vhdType !== "Dynamic" && parsed.vhdType !== "Fixed") || (parsed.generation !== 1 && parsed.generation !== 2) || typeof parsed.reused !== "boolean") return null;
    return {
        ok: true,
        profile: parsed.profile,
        imagePath: parsed.imagePath,
        sha256: parsed.sha256.toLowerCase(),
        sizeBytes: parsed.sizeBytes,
        virtualSizeBytes: parsed.virtualSizeBytes,
        vhdType: parsed.vhdType,
        generation: parsed.generation as 1 | 2,
        reused: parsed.reused,
    };
}

export function parseHyperVDeleteObservation(stdout: string): HyperVDeleteObservation | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || parsed.deleted !== true) return null;
    const observation = parseHyperVVmObservation(JSON.stringify(parsed));
    return observation ? { ...observation, deleted: true } : null;
}

export type HyperVCreatePrologueObservation = {
    readonly ok: true;
    readonly deviceRootExisted: boolean;
    readonly diskDirectoryExisted: boolean;
    readonly deviceRoot: string;
    readonly diskDirectory: string;
};

/**
 * Reads which directories the prologue created, which is the one thing compensation cannot
 * derive for itself.
 *
 * Deliberately strict about the two booleans rather than defaulting them. A default would have
 * to be one of two wrong answers: `true` makes creation unable to remove a device root it did
 * make, and `false` makes it remove one it found. Refusing to decode is the only honest
 * outcome when the host did not say.
 */
export function parseHyperVCreatePrologueObservation(stdout: string): HyperVCreatePrologueObservation | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || parsed.ok !== true) return null;
    if (typeof parsed.deviceRootExisted !== "boolean" || typeof parsed.diskDirectoryExisted !== "boolean") return null;
    if (typeof parsed.deviceRoot !== "string" || !parsed.deviceRoot) return null;
    if (typeof parsed.diskDirectory !== "string" || !parsed.diskDirectory) return null;
    return {
        ok: true,
        deviceRootExisted: parsed.deviceRootExisted,
        diskDirectoryExisted: parsed.diskDirectoryExisted,
        deviceRoot: parsed.deviceRoot,
        diskDirectory: parsed.diskDirectory,
    };
}

export function parseHyperVVmObservation(stdout: string): HyperVVmObservation | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || parsed.ok !== true || typeof parsed.vmId !== "string" || !VM_ID_PATTERN.test(parsed.vmId) || typeof parsed.vmName !== "string") return null;
    return {
        ok: true,
        vmId: parsed.vmId.toLowerCase(),
        vmName: parsed.vmName,
        state: typeof parsed.state === "string" ? parsed.state : "Unknown",
        status: typeof parsed.status === "string" ? parsed.status : "",
        ...(typeof parsed.uptimeMs === "number" && Number.isFinite(parsed.uptimeMs) ? { uptimeMs: parsed.uptimeMs } : {}),
        ...(typeof parsed.diskPath === "string" ? { diskPath: parsed.diskPath } : {}),
        ...(typeof parsed.switchName === "string" ? { switchName: parsed.switchName } : {}),
        ...((parsed.generation === 1 || parsed.generation === 2) ? { generation: parsed.generation } : {}),
        ...((parsed.checkpointPolicy === "Disabled"
            || parsed.checkpointPolicy === "Production"
            || parsed.checkpointPolicy === "ProductionOnly"
            || parsed.checkpointPolicy === "Standard")
            ? { checkpointPolicy: parsed.checkpointPolicy }
            : {}),
        ...(Array.isArray(parsed.snapshots) ? {
            snapshots: parsed.snapshots.flatMap((snapshot) => {
                if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return [];
                const record = snapshot as Record<string, unknown>;
                if (typeof record.snapshotId !== "string" || typeof record.snapshotName !== "string") return [];
                return [{
                    ok: true,
                    snapshotId: record.snapshotId,
                    snapshotName: record.snapshotName,
                    ...(typeof record.snapshotType === "string" ? { snapshotType: record.snapshotType } : {}),
                }];
            }),
        } : {}),
    };
}

export function parseHyperVGuestProvisionObservation(stdout: string): HyperVGuestProvisionObservation | null {
    const parsed = parseLastJsonObject(stdout);
    if (!parsed || parsed.ok !== true || typeof parsed.vmId !== "string" || !VM_ID_PATTERN.test(parsed.vmId) || typeof parsed.vmName !== "string" || typeof parsed.guestUsername !== "string" || typeof parsed.credentialPath !== "string" || typeof parsed.unattendPath !== "string") return null;
    return {
        ok: true,
        vmId: parsed.vmId.toLowerCase(),
        vmName: parsed.vmName,
        guestUsername: parsed.guestUsername,
        credentialPath: parsed.credentialPath,
        unattendPath: parsed.unattendPath,
    };
}
