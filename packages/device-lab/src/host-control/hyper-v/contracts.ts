export type HyperVProviderCommand = {
    mode: "exec";
    provider: "hyper-v" | "hyper-v-ssh" | "hyper-v-scp";
    executable: string;
    args: string[];
    input?: string;
};

// Authenticode status names as the readiness probe reports them for qemu-img, plus
// two probe verdicts: a Valid signature from someone other than Google LLC, and a
// check that could not complete. Exception text is never reported.
export const HYPER_V_QEMU_IMG_SIGNATURE_STATUSES = [
    "Valid",
    "NotSigned",
    "HashMismatch",
    "NotTrusted",
    "UnknownError",
    "NotSupportedFileFormat",
    "Incompatible",
    "signer-mismatch",
    "check-failed",
] as const;

export type HyperVQemuImgSignatureStatus = typeof HYPER_V_QEMU_IMG_SIGNATURE_STATUSES[number];

export type HyperVReadiness = {
    ok: boolean;
    available: boolean;
    platform: string;
    moduleAvailable: boolean;
    hypervisorPresent: boolean;
    vmmsRunning: boolean;
    rebootPending: boolean;
    totalMemoryMb: number;
    freeMemoryMb: number;
    logicalProcessors: number;
    missing: string[];
    hyperVAdministratorsMember?: boolean;
    managementAccess?: boolean;
    sessionRefreshRequired?: boolean;
    qemuImgAvailable?: boolean;
    qemuImgTrusted?: boolean;
    qemuImgSignatureStatus?: HyperVQemuImgSignatureStatus;
    linuxImageMissing?: string[];
    detail?: string;
};

export type HyperVSetupObservation = {
    ok: boolean;
    featureName: "Microsoft-Hyper-V-All";
    beforeState: string;
    afterState: string;
    changed: boolean;
    elevated: boolean;
    rebootRequired: boolean;
    hyperVAdministratorsMember?: boolean;
    membershipChanged?: boolean;
    managementAccess?: boolean;
    sessionRefreshRequired?: boolean;
    network?: HyperVNetworkObservation;
};

export const HYPER_V_NETWORK_SWITCH = "CCC Device Lab";
export const HYPER_V_NETWORK_NAT = "CCCDeviceLab";
export const HYPER_V_NETWORK_MARKER = "ccc-device-lab:hyper-v-network:v1";
export type HyperVNetworkSubnet = { readonly prefix: string; readonly gateway: string };
// CCC takes the first of these that no other network of the computer uses, and records it in
// the network state. A dedicated nested development host starts with another one than its host.
const HYPER_V_NETWORK_SUBNET_CHOICES: readonly HyperVNetworkSubnet[] = [
    { prefix: "172.29.0.0/24", gateway: "172.29.0.1" },
    { prefix: "172.30.0.0/24", gateway: "172.30.0.1" },
    { prefix: "10.213.47.0/24", gateway: "10.213.47.1" },
    { prefix: "192.168.213.0/24", gateway: "192.168.213.1" },
];
const HYPER_V_NETWORK_DEFAULT_SUBNET = HYPER_V_NETWORK_SUBNET_CHOICES[process.env.CCC_HYPER_V_NESTED_HOST === "1" ? 1 : 0];
export const HYPER_V_NETWORK_SUBNETS: readonly HyperVNetworkSubnet[] = [
    HYPER_V_NETWORK_DEFAULT_SUBNET,
    ...HYPER_V_NETWORK_SUBNET_CHOICES.filter((subnet) => subnet !== HYPER_V_NETWORK_DEFAULT_SUBNET),
];
export const HYPER_V_NETWORK_PREFIX = HYPER_V_NETWORK_DEFAULT_SUBNET.prefix;
export const HYPER_V_NETWORK_GATEWAY = HYPER_V_NETWORK_DEFAULT_SUBNET.gateway;
export const HYPER_V_NETWORK_PREFIX_LENGTH = 24;

export function isHyperVCccNetworkIdentity(marker: unknown, natName: unknown): marker is string {
    if (marker === HYPER_V_NETWORK_MARKER) return natName === HYPER_V_NETWORK_NAT;
    if (typeof marker !== "string" || typeof natName !== "string") return false;
    const token = /^ccc-device-lab:hyper-v-network:([a-f0-9]{24})$/.exec(marker)?.[1];
    return Boolean(token) && natName === `${HYPER_V_NETWORK_NAT}-${token}`;
}

export type HyperVVmObservation = {
    ok: boolean;
    vmId: string;
    vmName: string;
    state: string;
    status: string;
    uptimeMs?: number;
    diskPath?: string;
    switchName?: string;
    generation?: 1 | 2;
    checkpointPolicy?: "Disabled" | "Production" | "ProductionOnly" | "Standard";
    snapshots?: HyperVSnapshotObservation[];
};

export type HyperVDeleteObservation = HyperVVmObservation & {
    deleted: true;
};

export type HyperVSnapshotObservation = {
    ok: boolean;
    snapshotId: string;
    snapshotName: string;
    state?: string;
    snapshotType?: string;
};

export type HyperVSnapshotDeleteObservation = HyperVSnapshotObservation & {
    deleted: true;
};

export type HyperVSnapshotRepairObservation = {
    ok: true;
    checkpointPolicy: "Production" | "ProductionOnly";
    candidateCount: 0 | 1;
};

export type HyperVGuestExecObservation = {
    ok: boolean;
    status: number;
    stdout: string;
    stderr: string;
};

export type HyperVGuestTransferObservation = {
    ok: boolean;
    localPath: string;
    remotePath: string;
    bytes: number;
};

export type HyperVGuestProvisionObservation = {
    ok: boolean;
    vmId: string;
    vmName: string;
    guestUsername: string;
    credentialPath: string;
    unattendPath: string;
};

export type HyperVGuestReadyObservation = {
    ok: boolean;
    vmId: string;
    vmName: string;
    computerName: string;
    attempts: number;
    networkAddress?: string;
};

// `hyper-v-guest-ready-timeout` is the readiness loop exhausting its deadline, which always made at
// least one attempt. `hyper-v-guest-ready-failed` is a precondition failing before or during the
// loop — ownership, credentials, a host error — and can carry zero attempts.
export type HyperVGuestReadyFailureObservation = {
    ok: false;
    error: "hyper-v-guest-ready-timeout" | "hyper-v-guest-ready-failed";
    reason: string;
    attempts: number;
    // True once the guest's marker and secrets checks have both passed, regardless of what failed
    // afterwards. Containment uses this instead of inferring scrub state from whether the
    // provisioning ISO is still on disk, because a failure in the media removal itself leaves that
    // ISO behind on a guest that is demonstrably clean.
    scrubConfirmed: boolean;
    // True only once the provisioning DVD is actually gone from the VM. scrubConfirmed says the
    // guest's registry and Panther are clean; it says nothing about the still-mounted ISO, which
    // carries the local Administrator password in plaintext and is readable by anything inside
    // the guest. Containment needs both before it stands down.
    mediaDetached: boolean;
};

export type HyperVGuestBootDiagnosticObservation = {
    ok: true;
    vmId: string;
    vmName: string;
    state: string;
    uptimeMs: number;
    generation: 1 | 2 | null;
    secureBootEnabled: boolean | null;
    heartbeatEnabled: boolean | null;
    heartbeatPrimaryStatus: number | null;
    heartbeatSecondaryStatus: number | null;
    integrationServices: Array<{
        name: string;
        enabled: boolean;
        primaryStatus: number | null;
        secondaryStatus: number | null;
    }>;
    hardDiskCount: number;
    dvdCount: number;
    hardDiskControllers: string[];
    bootDeviceTypes: string[];
    bootEntries: Array<{
        bootType: string;
        deviceType: string;
        controllerType: string;
        controllerNumber: number | null;
        controllerLocation: number | null;
    }>;
    hardDisks: Array<{
        controllerType: string;
        controllerNumber: number | null;
        controllerLocation: number | null;
        vhdFormat: string;
        vhdType: string;
        sizeBytes: number | null;
        fileSizeBytes: number | null;
        minimumSizeBytes: number | null;
        logicalSectorSize: number | null;
        physicalSectorSize: number | null;
    }>;
    dvdDrives: Array<{
        controllerType: string;
        controllerNumber: number | null;
        controllerLocation: number | null;
        mediaAttached: boolean;
    }>;
    diagnosticComplete: boolean;
    diagnosticErrors: string[];
};

export type HyperVBaseImageObservation = {
    ok: boolean;
    profile: "windows-11" | "windows-server" | "ubuntu-lts";
    imagePath: string;
    sha256: string;
    sizeBytes: number;
    virtualSizeBytes: number;
    vhdType: string;
    generation: 1 | 2;
    reused: boolean;
};

export type HyperVNetworkObservation = {
    ok: boolean;
    switchName: string;
    switchId: string;
    marker?: string;
    natName: string;
    natInstanceId: string;
    prefix: string;
    gateway: string;
    interfaceIndex: number;
    createdSwitch: boolean;
    createdGateway?: boolean;
    createdNat: boolean;
};

export type HyperVNetworkCleanupObservation = {
    ok: boolean;
    removedSwitch: boolean;
    removedNat: boolean;
    removedGateway: boolean;
    alreadyMissing: boolean;
    deferred?: boolean;
    reason?: "hyper-v-network-switch-in-use";
};

export type HyperVNetworkAllocationIdentity = {
    ownerId: string;
    deviceId: string;
    incarnationId: string;
};

export type HyperVNetworkAllocationObservation = HyperVNetworkAllocationIdentity & {
    vmName: string;
    present: boolean;
    vmId?: string;
};

export type HyperVNetworkAllocationsObservation = {
    ok: true;
    allocations: HyperVNetworkAllocationObservation[];
};

export type HyperVNetworkAllocationsOptions = {
    executable: string;
    allocations: HyperVNetworkAllocationIdentity[];
};

export type HyperVRecoveryObservation = {
    ok: boolean;
    recoveredVm: boolean;
    removedDisk: boolean;
};

export type HyperVBootstrapNetworkCleanupObservation = {
    ok: boolean;
    removed: boolean;
    alreadyMissing: boolean;
};

export type HyperVBootstrapNetworkObservation = {
    ok: boolean;
    addresses: string[];
    diagnosticCode?:
        | "hyper-v-bootstrap-address-selection-failed"
        | "hyper-v-bootstrap-host-prefix-inspection-failed"
        | "hyper-v-bootstrap-management-adapter-inspection-failed"
        | "hyper-v-bootstrap-neighbor-inspection-failed"
        | "hyper-v-bootstrap-network-adapter-ambiguous"
        | "hyper-v-bootstrap-network-adapter-identity-mismatch"
        | "hyper-v-bootstrap-vm-adapter-inspection-failed";
};

export type HyperVCommandOptions = {
    executable: string;
    ownerId: string;
    deviceId: string;
    incarnationId: string;
    vmName: string;
    vmId?: string | null;
    diskPath?: string | null;
    auxiliaryDiskPaths?: string[];
    auxiliaryMediaPaths?: string[];
};

export type HyperVCreateOptions = HyperVCommandOptions & {
    nestedVirtualization?: boolean;
    baseImagePath: string;
    baseImageSha256: string;
    baseImageGeneration: 1 | 2;
    baseImageRoot: string;
    deviceRoot: string;
    memoryMb: number;
    cpus: number;
    diskMaxBytes: number;
    switchName?: string | null;
    macAddress?: string | null;
    networking?: boolean;
    bootstrapDhcp?: boolean;
    checkpointType?: "Production" | "ProductionOnly";
    secureBootEnabled?: boolean;
    secureBootTemplate?: "MicrosoftWindows" | "MicrosoftUEFICertificateAuthority";
};

export type HyperVStartOptions = HyperVCommandOptions & {
    memoryMb: number;
    cpus: number;
};

export type HyperVRebootOptions = HyperVCommandOptions & {
    force?: boolean;
    startIfStopped?: boolean;
};

export type HyperVSnapshotOptions = HyperVCommandOptions & {
    snapshotName: string;
    snapshotId?: string | null;
    force?: boolean;
    startAfterRestore?: boolean;
};

export type HyperVGuestOptions = HyperVCommandOptions & {
    deviceRoot: string;
    privateRoot?: string;
    credentialPath: string;
};

export type HyperVGuestExecOptions = HyperVGuestOptions & {
    guestCommand: string;
};

export type HyperVGuestTransferOptions = HyperVGuestOptions & {
    localPath: string;
    remotePath: string;
    maxBytes?: number;
};

export type HyperVGuestProvisionOptions = HyperVGuestOptions & {
    provisioningMediaPath: string;
    guestUsername: string;
    guestPassword: string;
    networkAddress?: string | null;
    networkGateway?: string | null;
    networkPrefixLength?: number | null;
};

export type HyperVGuestReadyOptions = HyperVGuestOptions & {
    timeoutMs: number;
    expectedNetworkAddress?: string | null;
    provisioningMediaPath?: string | null;
};

export type HyperVBaseImageOptions = {
    executable: string;
    profile: "windows-11" | "windows-server" | "ubuntu-lts";
    sourceImagePath: string;
    sourceRoot: string;
    imagePath: string;
    imageRoot: string;
};

export type HyperVAutomaticBaseImageProfile = "windows-server" | "ubuntu-lts";

export type HyperVAcquireBaseImageOptions = {
    executable: string;
    profile: HyperVAutomaticBaseImageProfile;
    imageRoot: string;
    expectedGeneration: 1 | 2;
};

export type HyperVLinuxSeedOptions = HyperVCommandOptions & {
    deviceRoot: string;
    privateRoot: string;
    seedDiskPath: string;
    sshPrivateKeyPath: string;
    sshPublicKeyPath: string;
    sshHostPrivateKeyPath: string;
    sshHostPublicKeyPath: string;
    knownHostsPath: string;
    guestUsername: string;
    networkAddress: string;
    networkGateway: string;
    networkPrefixLength: number;
    macAddress: string;
    dnsServers?: string[];
};

export type HyperVLinuxSshOptions = {
    executable: string;
    deviceRoot: string;
    privateRoot?: string;
    sshPrivateKeyPath: string;
    knownHostsPath: string;
    guestUsername: string;
    networkAddress: string;
    hostKeyAlias?: string;
    strictHostKeyChecking?: "yes" | "accept-new";
    verboseHostKeyDiagnostics?: boolean;
    timeoutMs?: number;
};

export type HyperVBootstrapNetworkCleanupOptions = HyperVCommandOptions & {
    managedMacAddress: string;
};
export type HyperVBootstrapNetworkOptions = HyperVCommandOptions;

export type HyperVLinuxNetworkFinalizeOptions = HyperVLinuxSshOptions & {
    managedMacAddress: string;
    managedNetworkAddress: string;
    networkGateway: string;
    networkPrefixLength: number;
    dnsServers?: string[];
};

export type HyperVNetworkOptions = {
    executable: string;
    switchName: string;
    natName: string;
    prefix: string;
    gateway: string;
    prefixLength: number;
    marker: string;
    allowExistingNat?: boolean;
    allowCccOwnedNetworkAdoption?: boolean;
    allowPersistedCccIdentityRepair?: boolean;
    expectedSwitchId?: string;
    expectedNatInstanceId?: string;
    elevated?: boolean;
    elevatedDeadlineUnixMs?: number;
    elevatedMaximumDurationMs?: number;
};

export type HyperVNetworkCleanupOptions = HyperVNetworkOptions & {
    removeNat?: boolean;
    removeSwitch?: boolean;
    removeGateway?: boolean;
};
