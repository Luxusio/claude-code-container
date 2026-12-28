import { createHash } from "crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    createHyperVWindowsNetworkClient,
    HyperVWindowsError,
    parseHyperVInterfaceIndex,
    parseHyperVNatInstanceId,
    parseHyperVNatName,
    parseHyperVNetworkAdapterName,
    parseHyperVVirtualMachineId,
    parseHyperVVirtualSwitchId,
    parseHyperVVirtualSwitchName,
    parseIPv4Address,
    parseIPv4Cidr,
    parseIPv4PrefixLength,
    type HyperVNetIPAddress,
    type HyperVHostNat,
    type HyperVVirtualSwitch,
    type HyperVWindowsNetworkClient,
} from "@ccc/hyper-v/index.js";
import {
    hyperVCleanupNetworkCommand,
    hyperVEnsureNetworkCommand,
    hyperVInspectNetworkAllocationsCommand,
} from "@ccc/device-lab/host-control/hyper-v/index.js";
import {
    adoptHyperVLinuxSshHostIdentity,
    cachedHyperVOwnerDevicesReader,
    ensureHyperVHostNetworkFabric,
    ensureHyperVNetworkAllocation,
    hyperVDeterministicMacAddress,
    hyperVDeterministicNetworkAddresses,
    hyperVNetworkAllocationReferenced,
    reconcileHyperVLinuxSshHostIdentity,
    releaseHyperVNetworkAllocationAndCleanup,
    validateHyperVLinuxSshHostIdentity,
    type HyperVNetworkCommandResult,
    type HyperVNetworkRuntime,
} from "@ccc/device-lab/device-lab/broker/hyper-v/network.js";
import { HYPER_V_ELEVATION_SUPPRESSED_EXECUTOR } from "@ccc/device-lab/device-lab/broker/hyper-v/elevation-gate.js";

const OWNER_ID = "0123456789abcdef";
const DEVICE_ID = "network-test";
const INCARNATION_ID = "a".repeat(32);
const SWITCH_ID = "11111111-2222-3333-4444-555555555555";
const NAT_INSTANCE_ID = "ccc-network-instance-1";

type Equal<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends
    (<Value>() => Value extends Right ? 1 : 2) ? true : false;
const NATIVE_CLOCK_REMAINS_OPTIONAL: [
    Equal<HyperVNetworkRuntime["now"], (() => number) | undefined>,
    {} extends Pick<HyperVNetworkRuntime, "now"> ? true : false,
] = [true, true];

const roots: string[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function privateRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ccc-hyper-v-network-"));
    roots.push(root);
    return root;
}

function ed25519PublicKeyBlob(seed: number): Buffer {
    const algorithm = Buffer.from("ssh-ed25519", "ascii");
    const key = Buffer.alloc(32, seed);
    const algorithmLength = Buffer.alloc(4);
    const keyLength = Buffer.alloc(4);
    algorithmLength.writeUInt32BE(algorithm.length);
    keyLength.writeUInt32BE(key.length);
    return Buffer.concat([algorithmLength, algorithm, keyLength, key]);
}

function networkIdentity(root: string) {
    const statePath = join(root, "network", "hyper-v.json");
    const intentPath = join(root, "network", "hyper-v-intent.json");
    const source = existsSync(statePath) ? statePath : intentPath;
    return JSON.parse(readFileSync(source, "utf8")) as { switchName: string; natName: string; marker: string };
}

function setupObservation(root: string): HyperVNetworkCommandResult {
    const identity = networkIdentity(root);
    return {
        mode: "exec",
        provider: "hyper-v",
        status: 0,
        stdout: JSON.stringify({
            ok: true,
            ...identity,
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            prefix: "172.29.0.0/24",
            gateway: "172.29.0.1",
            interfaceIndex: 42,
            createdSwitch: true,
            createdGateway: true,
            createdNat: true,
        }),
    };
}

function runtime(root: string, run?: HyperVNetworkRuntime["run"]): HyperVNetworkRuntime {
    return {
        privateRoot: root,
        assertSafePath: () => undefined,
        resolveExecutable: (name) => name === "powershell.exe" ? "powershell.exe" : null,
        resolveElevationExecutable: () => "elevated-powershell.exe",
        run: run || (async () => setupObservation(root)),
        commandOutputBytes: 64 * 1024,
        hostFabric: {
            kind: "legacy-compatibility",
            ensureCommand: hyperVEnsureNetworkCommand,
            cleanupCommand: hyperVCleanupNetworkCommand,
            inspectAllocationsCommand: hyperVInspectNetworkAllocationsCommand,
        },
    };
}

function typedHostFabricRuntime(
    root: string,
    options: {
        readonly attachVmAfterNatRemoval?: boolean;
        readonly initialIdentity?: { readonly marker: string; readonly natName: string };
        readonly initialResources?: {
            readonly switch?: boolean;
            readonly gateway?: boolean;
            readonly nat?: boolean;
        };
        readonly administratorFailureCode?: string;
        readonly removeNatFailureCode?: string;
        readonly inventoryFailure?: HyperVWindowsError;
        readonly beforeMutation?: (action: string) => void;
        readonly mutationAppliedThenLost?:
            | "create-switch"
            | "create-gateway"
            | "create-nat"
            | "remove-nat"
            | "remove-gateway"
            | "remove-switch";
    } = {},
) {
    const switches: HyperVVirtualSwitch[] = [];
    const addresses: HyperVNetIPAddress[] = [];
    const nats: HyperVHostNat[] = [];
    const mutations: string[] = [];
    const inventoryRequests: string[][] = [];
    const vmNetworkAdapters: Awaited<ReturnType<HyperVWindowsNetworkClient["getAllVMNetworkAdapters"]>>[number][] = [];
    const legacyRun = vi.fn(async () => {
        throw new Error("legacy-host-fabric-command-must-not-run");
    });
    const switchId = parseHyperVVirtualSwitchId(SWITCH_ID);
    const interfaceIndex = parseHyperVInterfaceIndex(42);
    let mutationResponseLost = false;
    const loseMutationResponse = (action: string): void => {
        if (!mutationResponseLost && options.mutationAppliedThenLost === action) {
            mutationResponseLost = true;
            throw new Error(`response-lost-after-${action}`);
        }
    };
    if (options.initialIdentity) {
        if (options.initialResources?.switch !== false) {
            switches.push({
                id: switchId,
                name: parseHyperVVirtualSwitchName("CCC Device Lab"),
                switchType: "Internal",
                notes: options.initialIdentity.marker,
            });
        }
        if (options.initialResources?.gateway !== false) {
            addresses.push({
                interfaceIndex,
                address: parseIPv4Address("172.29.0.1"),
                prefixLength: parseIPv4PrefixLength(24),
                prefixOrigin: "Manual",
                suffixOrigin: "Manual",
                addressState: "Preferred",
            });
        }
        if (options.initialResources?.nat !== false) {
            nats.push({
                instanceId: parseHyperVNatInstanceId(NAT_INSTANCE_ID),
                name: parseHyperVNatName(options.initialIdentity.natName),
                internalAddressPrefix: parseIPv4Cidr("172.29.0.0/24"),
            });
        }
    }
    const client: HyperVWindowsNetworkClient = {
        async getVMSwitches(selector) {
            switch (selector.kind) {
                case "all": return [...switches];
                case "id": return switches.filter((candidate) => candidate.id === selector.id);
                case "name": return switches.filter((candidate) => candidate.name === selector.name);
            }
        },
        async createVMSwitch(request) {
            options.beforeMutation?.("create-switch");
            const created = { id: switchId, name: request.name, switchType: "Internal", notes: request.notes };
            switches.push(created);
            mutations.push("create-switch");
            loseMutationResponse("create-switch");
            return created;
        },
        async setVMSwitchNotes(request) {
            options.beforeMutation?.("repair-switch-notes");
            const found = switches.find((candidate) => candidate.id === request.identity.id);
            if (found) switches.splice(switches.indexOf(found), 1, { ...found, notes: request.notes });
            mutations.push("repair-switch-notes");
        },
        async removeVMSwitch(request) {
            options.beforeMutation?.("remove-switch");
            const found = switches.findIndex((candidate) => candidate.id === request.identity.id);
            if (found >= 0) switches.splice(found, 1);
            mutations.push("remove-switch");
            loseMutationResponse("remove-switch");
        },
        async getAllVMNetworkAdapters() { return [...vmNetworkAdapters]; },
        async getVMsByExactNames(request) {
            inventoryRequests.push(request.names.map(String));
            if (options.inventoryFailure) throw options.inventoryFailure;
            return [];
        },
        async getHostNetworkAdapters(request) {
            return switches.length === 0 ? [] : [{
                interfaceIndex,
                name: parseHyperVNetworkAdapterName(String(request.name)),
                status: "Up",
                interfaceDescription: "Hyper-V Virtual Ethernet Adapter",
            }];
        },
        async getNetIPAddresses(selector) {
            return selector.kind === "all-ipv4"
                ? [...addresses]
                : addresses.filter((candidate) => candidate.interfaceIndex === selector.interfaceIndex);
        },
        async createNetIPAddress(request) {
            options.beforeMutation?.("create-gateway");
            const created = {
                ...request,
                prefixOrigin: "Manual",
                suffixOrigin: "Manual",
                addressState: "Preferred",
            };
            addresses.push(created);
            mutations.push("create-gateway");
            loseMutationResponse("create-gateway");
            return created;
        },
        async removeNetIPAddress(request) {
            options.beforeMutation?.("remove-gateway");
            const found = addresses.findIndex((candidate) => candidate.interfaceIndex === request.interfaceIndex
                && candidate.address === request.address
                && candidate.prefixLength === request.prefixLength);
            if (found >= 0) addresses.splice(found, 1);
            mutations.push("remove-gateway");
            loseMutationResponse("remove-gateway");
        },
        async getNetNats(selector) {
            switch (selector.kind) {
                case "all": return [...nats];
                case "instance-id": return nats.filter((candidate) => candidate.instanceId === selector.instanceId);
                case "name": return nats.filter((candidate) => candidate.name === selector.name);
            }
        },
        async createNetNat(request) {
            options.beforeMutation?.("create-nat");
            const created = {
                instanceId: parseHyperVNatInstanceId(NAT_INSTANCE_ID),
                name: request.name,
                internalAddressPrefix: request.internalAddressPrefix,
            };
            nats.push(created);
            mutations.push("create-nat");
            loseMutationResponse("create-nat");
            return created;
        },
        async removeNetNat(request) {
            options.beforeMutation?.("remove-nat");
            if (options.removeNatFailureCode) {
                throw new HyperVWindowsError({
                    category: "transport",
                    operation: "Remove-NetNat",
                    code: options.removeNatFailureCode,
                });
            }
            const found = nats.findIndex((candidate) => candidate.instanceId === request.identity.instanceId);
            if (found >= 0) nats.splice(found, 1);
            mutations.push("remove-nat");
            if (options.attachVmAfterNatRemoval) {
                vmNetworkAdapters.push({
                    vmId: parseHyperVVirtualMachineId("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
                    vmName: "late-attached-vm",
                    name: "Network Adapter",
                    switchId,
                    switchName: String(switches[0]?.name || "CCC Device Lab"),
                    status: "Ok",
                    managementOperatingSystem: false,
                });
            }
            loseMutationResponse("remove-nat");
        },
    };
    const network: HyperVNetworkRuntime = {
        ...runtime(root, legacyRun),
        hostFabric: {
            kind: "typed",
            client,
            withAdministratorClient: async (operation) => {
                if (options.administratorFailureCode) {
                    throw new HyperVWindowsError({
                        category: "transport",
                        operation: "New-VMSwitch",
                        code: options.administratorFailureCode,
                    });
                }
                return operation(client);
            },
        },
    };
    return {
        network,
        mutations,
        addresses,
        nats,
        inventoryRequests,
        legacyRun,
        replaceSwitch(succeedingSwitchId: string): void {
            const current = switches[0];
            if (!current) throw new Error("test-switch-missing");
            switches.splice(0, switches.length, {
                ...current,
                id: parseHyperVVirtualSwitchId(succeedingSwitchId),
            });
        },
    };
}

function allocationInspection(
    present: boolean,
    deviceId = "existing-device",
    incarnationId = "b".repeat(32),
): HyperVNetworkCommandResult {
    return {
        mode: "exec",
        provider: "hyper-v",
        status: 0,
        stdout: JSON.stringify({
            ok: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId,
                incarnationId,
                vmName: `ccc-${OWNER_ID}-${deviceId}-${incarnationId}`,
                present,
                ...(present ? { vmId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" } : {}),
            }],
        }),
    };
}

function writeTokenIntent(root: string, token: string): void {
    const networkRoot = join(root, "network");
    mkdirSync(networkRoot, { recursive: true });
    writeFileSync(join(networkRoot, "hyper-v-intent.json"), JSON.stringify({
        version: 1,
        token,
        switchName: "CCC Device Lab",
        natName: `CCCDeviceLab-${token}`,
        marker: `ccc-device-lab:hyper-v-network:${token}`,
        prefix: "172.29.0.0/24",
        gateway: "172.29.0.1",
        createdAt: new Date().toISOString(),
    }));
}

function writeStableIntent(root: string, token = "0".repeat(24)): void {
    const networkRoot = join(root, "network");
    mkdirSync(networkRoot, { recursive: true });
    writeFileSync(join(networkRoot, "hyper-v-intent.json"), JSON.stringify({
        version: 1,
        token,
        switchName: "CCC Device Lab",
        natName: "CCCDeviceLab",
        marker: "ccc-device-lab:hyper-v-network:v1",
        prefix: "172.29.0.0/24",
        gateway: "172.29.0.1",
        createdAt: new Date().toISOString(),
    }));
}

function writeNetworkState(
    root: string,
    overrides: Record<string, unknown> = {},
): void {
    const networkRoot = join(root, "network");
    mkdirSync(networkRoot, { recursive: true });
    writeFileSync(join(networkRoot, "hyper-v.json"), JSON.stringify({
        version: 1,
        switchName: "CCC Device Lab",
        switchId: SWITCH_ID,
        marker: "ccc-device-lab:hyper-v-network:v1",
        natName: "CCCDeviceLab",
        natInstanceId: NAT_INSTANCE_ID,
        prefix: "172.29.0.0/24",
        gateway: "172.29.0.1",
        outboundPolicy: "nat",
        managedSwitch: false,
        managedGateway: false,
        managedNat: false,
        allocations: [],
        ...overrides,
    }));
}

function scriptOf(command: { args: string[]; input?: string }): string {
    const encoded = command.args.at(-1);
    if (!encoded) throw new Error("missing encoded PowerShell script");
    const decoded = Buffer.from(encoded, "base64").toString("utf16le");
    if (!decoded.includes("$E=[Console]::In.ReadToEnd().Trim()")) return decoded;
    if (!command.input) throw new Error("missing streamed PowerShell program");
    return Buffer.from(command.input, "base64").toString("utf8");
}

describe("Hyper-V network module", () => {
    it("keeps the native clock additive for existing runtime callers", () => {
        expect(NATIVE_CLOCK_REMAINS_OPTIONAL).toEqual([true, true]);
    });

    it.each([1, -1])("deducts command preparation before standard dispatch across a %s wall jump", async (wallDirection) => {
        const root = privateRoot();
        let monotonic = 100.25;
        const wall = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const run = vi.fn<HyperVNetworkRuntime["run"]>(async () => setupObservation(root));
        const network = runtime(root, run);
        const legacy = network.hostFabric;
        if (legacy.kind !== "legacy-compatibility") throw new Error("legacy host fabric expected");
        network.now = () => monotonic;
        network.hostFabric = {
            ...legacy,
            ensureCommand: (options) => {
                monotonic = 350.25;
                wall.mockReturnValue(1_000_000 + wallDirection * 100_000);
                return legacy.ensureCommand(options);
            },
        };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 1_100.25))
            .toMatchObject({ ok: true });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0]?.[1]).toMatchObject({ timeoutMs: 750, outputLimit: network.commandOutputBytes });
    });

    it.each(["ensure", "cleanup"] as const)("refuses legacy %s dispatch when preparation consumes its allowance", async (operation) => {
        const root = privateRoot();
        if (operation === "cleanup") writeNetworkState(root, {
            managedSwitch: true, managedGateway: true, managedNat: true,
            allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID,
                address: "172.29.0.10", macAddress: "02:11:22:33:44:55", allocatedAt: new Date().toISOString() }],
        });
        let monotonic = 100.25;
        const wall = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const run = vi.fn<HyperVNetworkRuntime["run"]>(async () => setupObservation(root));
        const network = runtime(root, run);
        const legacy = network.hostFabric;
        if (legacy.kind !== "legacy-compatibility") throw new Error("legacy host fabric expected");
        network.now = () => monotonic;
        const prepare = vi.fn(() => { monotonic = 1_100.25; wall.mockReturnValue(900_000); });
        network.hostFabric = {
            ...legacy,
            ensureCommand: (options) => { prepare(); return legacy.ensureCommand(options); },
            cleanupCommand: (options) => { prepare(); return legacy.cleanupCommand(options); },
        };

        const result = operation === "ensure"
            ? ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 1_100.25)
            : releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 1_100.25);
        await expect(result).rejects.toThrow("hyper-v-operation-deadline-exceeded");
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(run).not.toHaveBeenCalled();
        if (operation === "cleanup") expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")))
            .toMatchObject({ managedSwitch: true, managedGateway: true, managedNat: true,
                allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID }] });
    });

    it.each([
        { operation: "ensure", deadlineAt: 40_100.25, timeoutMs: 39_100, durationMs: 29_100 },
        { operation: "cleanup", deadlineAt: 40_100.25, timeoutMs: 39_100, durationMs: 29_100 },
        { operation: "ensure", deadlineAt: Number.POSITIVE_INFINITY, timeoutMs: 179_500, durationMs: 169_500 },
    ] as const)("materializes elevated $operation duration after preparation with deadline $deadlineAt", async ({ operation, deadlineAt, timeoutMs, durationMs }) => {
        const root = privateRoot();
        if (operation === "cleanup") writeNetworkState(root, {
            managedSwitch: true, managedGateway: true, managedNat: true,
            allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID,
                address: "172.29.0.10", macAddress: "02:11:22:33:44:55", allocatedAt: new Date().toISOString() }],
        });
        let monotonic = 100.25;
        const wall = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const elevatedOptions: { deadlineUnixMs: number | undefined; maximumDurationMs: number | undefined }[] = [];
        const run = vi.fn<HyperVNetworkRuntime["run"]>()
            .mockImplementationOnce(async () => {
                monotonic = 500.25;
                wall.mockReturnValue(900_000);
                return { mode: "exec", provider: "hyper-v", status: 1,
                    stderr: "PermissionDenied: Windows System Error 5" };
            })
            .mockImplementationOnce(async () => operation === "ensure" ? setupObservation(root) : {
                mode: "exec", provider: "hyper-v", status: 0,
                stdout: JSON.stringify({ ok: true, removedSwitch: true, removedNat: true, removedGateway: true, alreadyMissing: false }),
            });
        const network = runtime(root, run);
        const legacy = network.hostFabric;
        if (legacy.kind !== "legacy-compatibility") throw new Error("legacy host fabric expected");
        network.now = () => monotonic;
        network.resolveElevationExecutable = () => { monotonic = 750.25; return "elevated-powershell.exe"; };
        network.hostFabric = {
            ...legacy,
            ensureCommand: (options) => {
                if (options.elevated) {
                    monotonic = 1_000.25;
                    wall.mockReturnValue(2_000_000);
                }
                const command = legacy.ensureCommand(options);
                if (options.elevated) {
                    elevatedOptions.push({ deadlineUnixMs: options.elevatedDeadlineUnixMs, maximumDurationMs: options.elevatedMaximumDurationMs });
                }
                return command;
            },
            cleanupCommand: (options) => {
                if (options.elevated) {
                    monotonic = 1_000.25;
                    wall.mockReturnValue(2_000_000);
                }
                const command = legacy.cleanupCommand(options);
                if (options.elevated) {
                    elevatedOptions.push({ deadlineUnixMs: options.elevatedDeadlineUnixMs, maximumDurationMs: options.elevatedMaximumDurationMs });
                }
                return command;
            },
        };

        const result = operation === "ensure"
            ? await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, deadlineAt)
            : await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, deadlineAt);

        expect(result).toMatchObject({ ok: true });
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1]?.[1]).toMatchObject({ timeoutMs });
        expect(elevatedOptions.at(-1)).toEqual({ deadlineUnixMs: 2_000_000 + durationMs, maximumDurationMs: durationMs });
        expect(run.mock.calls[1]?.[0].executable).toBe("elevated-powershell.exe");
    });

    it.each(["remove-nat", "remove-switch"] as const)("keeps the %s checkpoint after cleanup expiry without publishing success", async (delayedAction) => {
        const root = privateRoot();
        let monotonic = 100.25;
        const wall = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const { network, mutations, legacyRun } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (action !== delayedAction) return;
                monotonic = 1_100.25;
                wall.mockReturnValue(900_000);
            },
        });
        network.now = () => monotonic;
        expect((await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 1_100.25)).ok).toBe(true);

        expect(await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 1_100.25))
            .toMatchObject({ ok: false, error: "hyper-v-operation-deadline-exceeded" });
        const path = join(root, "network", "hyper-v.json");
        if (delayedAction === "remove-nat") {
            expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
                managedSwitch: true, managedGateway: true, managedNat: false,
                allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID }],
            });
            expect(mutations.filter((action) => action.startsWith("remove-"))).toEqual(["remove-nat"]);
        } else {
            expect(existsSync(path)).toBe(false);
            expect(mutations.filter((action) => action.startsWith("remove-")))
                .toEqual(["remove-nat", "remove-gateway", "remove-switch"]);
        }
        await expect(releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID, 2_100.25))
            .resolves.toMatchObject({ ok: true, remaining: 0 });
        expect(mutations.filter((action) => action === delayedAction)).toHaveLength(1);
        expect(legacyRun).not.toHaveBeenCalled();
    });

    it("checks exact owner-state incarnation across both Hyper-V backends", () => {
        const allocation = {
            ownerId: OWNER_ID,
            deviceId: DEVICE_ID,
            incarnationId: INCARNATION_ID,
            address: "172.29.0.10",
            macAddress: "02:11:22:33:44:55",
            allocatedAt: new Date().toISOString(),
        };

        expect(hyperVNetworkAllocationReferenced(allocation, (_ownerId, backend) => backend === "linux-vm"
            ? [{ id: DEVICE_ID, incarnationId: INCARNATION_ID }]
            : [])).toBe(true);
        expect(hyperVNetworkAllocationReferenced(allocation, () => [{ id: DEVICE_ID, incarnationId: "b".repeat(32) }]))
            .toBe(false);
        expect(() => hyperVNetworkAllocationReferenced(allocation, () => [{ id: DEVICE_ID }]))
            .toThrow("hyper-v-network-owner-state-incarnation-unverifiable");
        expect(() => hyperVNetworkAllocationReferenced(allocation, (_ownerId, backend) => [{
            id: DEVICE_ID,
            incarnationId: backend === "windows-vm" ? INCARNATION_ID : "b".repeat(32),
        }])).toThrow("hyper-v-network-owner-state-incarnation-conflict");
    });

    it("caches owner-state reads by owner and backend for one reconciliation runtime", () => {
        const readDevices = vi.fn(() => [{ id: DEVICE_ID, incarnationId: INCARNATION_ID }]);
        const cached = cachedHyperVOwnerDevicesReader(readDevices);

        expect(cached(OWNER_ID, "windows-vm")).toEqual(cached(OWNER_ID, "windows-vm"));
        expect(cached(OWNER_ID, "linux-vm")).toEqual(cached(OWNER_ID, "linux-vm"));
        expect(readDevices).toHaveBeenCalledTimes(2);
    });

    it("derives stable locally administered MAC and complete address candidates", () => {
        const addresses = hyperVDeterministicNetworkAddresses(OWNER_ID, DEVICE_ID);

        expect(hyperVDeterministicMacAddress(OWNER_ID, DEVICE_ID)).toMatch(/^02(?::[a-f0-9]{2}){5}$/);
        expect(hyperVDeterministicMacAddress(OWNER_ID, DEVICE_ID))
            .toBe(hyperVDeterministicMacAddress(OWNER_ID, DEVICE_ID));
        expect(addresses).toHaveLength(241);
        expect(new Set(addresses)).toHaveLength(241);
        expect(addresses.every((address) => /^172\.29\.0\.(?:1\d|[2-9]\d|1\d\d|2[0-4]\d|250)$/.test(address))).toBe(true);
    });

    it("commits an allocation and returns the same allocation on retry", async () => {
        const root = privateRoot();
        const run = vi.fn(async () => setupObservation(root));
        const network = runtime(root, run);

        const first = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const second = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));

        expect(first).toEqual(second);
        expect(first.ok).toBe(true);
        expect(state.allocations).toHaveLength(1);
        expect(state.allocations[0]).toMatchObject({
            ownerId: OWNER_ID,
            deviceId: DEVICE_ID,
            incarnationId: INCARNATION_ID,
        });
        expect(state).toMatchObject({
            managedNat: true,
        });
        expect(state.marker).toMatch(/^ccc-device-lab:hyper-v-network:[a-f0-9]{24}$/);
        expect(state.natName).toBe(`CCCDeviceLab-${state.marker.slice(-24)}`);
        expect(existsSync(join(root, "network", "hyper-v-intent.json"))).toBe(false);
        expect(run).toHaveBeenCalledTimes(2);
    });

    // `ccc devices setup hyper-v` no longer carries its own PowerShell ensure; it takes
    // this entry instead. These cover what a real host would otherwise be the only
    // witness to: that the fabric-only path really creates the fabric, that it leaves
    // the allocation list alone, and that a device create on top of it behaves exactly
    // as if setup had never run.
    it("creates the host fabric without reserving an allocation", async () => {
        const root = privateRoot();
        const { network, mutations, legacyRun } = typedHostFabricRuntime(root);

        const prepared = await ensureHyperVHostNetworkFabric(network);

        expect(prepared).toMatchObject({
            ok: true,
            switchName: "CCC Device Lab",
            gateway: "172.29.0.1",
            prefix: "172.29.0.0/24",
            outboundPolicy: "nat",
        });
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(legacyRun).not.toHaveBeenCalled();
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state.allocations).toEqual([]);
        expect(state.managedSwitch).toBe(true);
        expect(state.managedNat).toBe(true);
        expect(existsSync(join(root, "network", "hyper-v-intent.json"))).toBe(false);
    });

    describe("choosing a subnet", () => {
        const foreignAddress = (address: string, prefixLength: number): HyperVNetIPAddress => ({
            interfaceIndex: parseHyperVInterfaceIndex(7), address: parseIPv4Address(address),
            prefixLength: parseIPv4PrefixLength(prefixLength), prefixOrigin: "Dhcp", suffixOrigin: "Dhcp",
            addressState: "Preferred", interfaceAlias: "VPN",
        });

        it("takes the next free subnet when another network of the computer uses the first, and keeps it", async () => {
            const root = privateRoot();
            const { network, addresses, nats, mutations } = typedHostFabricRuntime(root);
            addresses.push(foreignAddress("172.29.44.5", 16));
            nats.push({ instanceId: parseHyperVNatInstanceId("foreign"), name: "내 NAT 1", internalAddressPrefix: "172.30.0.0/16" });
            nats.push({ instanceId: parseHyperVNatInstanceId("empty"), name: "No prefix", internalAddressPrefix: null });

            const allocated = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
            expect(allocated).toMatchObject({ ok: true, prefix: "10.213.47.0/24", gateway: "10.213.47.1" });
            expect(allocated.ok && allocated.address).toMatch(/^10\.213\.47\.\d+$/);

            addresses.splice(0, 1);
            expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, "second", INCARNATION_ID))
                .toMatchObject({ ok: true, prefix: "10.213.47.0/24" });
            expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
            expect((await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, "second", INCARNATION_ID)).ok).toBe(true);
            expect(await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID))
                .toMatchObject({ ok: true, networkCleanup: { removedNat: true, removedGateway: true, removedSwitch: true } });
            expect(nats.map((nat) => nat.name)).toEqual(["내 NAT 1", "No prefix"]);
        });

        it("moves an attempt that was refused before it built anything", async () => {
            const root = privateRoot();
            writeTokenIntent(root, "a".repeat(24));
            const { network, addresses } = typedHostFabricRuntime(root);
            addresses.push(foreignAddress("172.29.0.77", 24));
            expect(await ensureHyperVHostNetworkFabric(network)).toMatchObject({ ok: true, prefix: "172.30.0.0/24" });
        });

        it("keeps the subnet of a CCC network whose state file was lost", async () => {
            const root = privateRoot();
            const { network, addresses } = typedHostFabricRuntime(root, {
                initialIdentity: { marker: "ccc-device-lab:hyper-v-network:v1", natName: "CCCDeviceLab" },
            });
            expect(addresses).toHaveLength(1);
            expect(await ensureHyperVHostNetworkFabric(network)).toMatchObject({ ok: true, prefix: "172.29.0.0/24" });
        });

        it("reports the overlap when no subnet is free", async () => {
            const { network, addresses, mutations } = typedHostFabricRuntime(privateRoot());
            for (const address of ["172.29.0.9", "172.30.0.9", "10.213.47.9", "192.168.213.9"]) addresses.push(foreignAddress(address, 24));
            expect(await ensureHyperVHostNetworkFabric(network)).toMatchObject({ ok: false, detail: "hyper-v-network-conflict-foreign-interface-subnet-overlap" });
            expect(mutations).toEqual([]);
        });
    });

    it("hands a setup-prepared fabric to a later device create without rebuilding it", async () => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root);

        expect((await ensureHyperVHostNetworkFabric(network)).ok).toBe(true);
        const afterSetup = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);

        const allocated = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(allocated).toMatchObject({ ok: true, switchName: "CCC Device Lab", outboundPolicy: "nat" });
        // The create must adopt what setup built rather than mutate the host again.
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        const afterCreate = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(afterCreate.switchId).toBe(afterSetup.switchId);
        expect(afterCreate.natInstanceId).toBe(afterSetup.natInstanceId);
        expect(afterCreate.marker).toBe(afterSetup.marker);
        expect(afterCreate.allocations).toMatchObject([{ ownerId: OWNER_ID, deviceId: DEVICE_ID }]);
    });

    it("preserves existing allocations when setup reconciles an already-populated fabric", async () => {
        const root = privateRoot();
        const { network } = typedHostFabricRuntime(root);

        expect((await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).ok).toBe(true);
        const allocated = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations;
        expect(allocated).toHaveLength(1);

        expect((await ensureHyperVHostNetworkFabric(network)).ok).toBe(true);

        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state.allocations).toEqual(allocated);
    });

    it("routes production-style host-fabric ensure and cleanup through the typed client only", async () => {
        const root = privateRoot();
        const { network, mutations, inventoryRequests, legacyRun } = typedHostFabricRuntime(root);

        const allocated = await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(allocated).toMatchObject({ ok: true, switchName: "CCC Device Lab", outboundPolicy: "nat" });
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(legacyRun).not.toHaveBeenCalled();

        network.allocationReferenced = () => false;
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        expect(inventoryRequests).toEqual([[`ccc-${OWNER_ID}-${DEVICE_ID}-${INCARNATION_ID}`]]);
        expect(legacyRun).not.toHaveBeenCalled();

        const released = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(released).toMatchObject({
            ok: true,
            remaining: 0,
            networkCleanup: {
                removedNat: true,
                removedGateway: true,
                removedSwitch: true,
            },
        });
        expect(mutations).toEqual([
            "create-switch",
            "create-gateway",
            "create-nat",
            "remove-nat",
            "remove-gateway",
            "remove-switch",
        ]);
        expect(legacyRun).not.toHaveBeenCalled();
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
    });

    it.each([
        {
            name: "whole fabric",
            initialResources: { switch: false, gateway: false, nat: false },
            mutations: ["create-switch", "create-gateway", "create-nat"],
            evidenceKeys: ["switch", "gateway", "nat"],
            managed: { managedSwitch: true, managedGateway: true, managedNat: true },
        },
        {
            name: "gateway",
            initialResources: { switch: true, gateway: false, nat: true },
            mutations: ["create-gateway"],
            evidenceKeys: ["gateway"],
            managed: { managedSwitch: false, managedGateway: true, managedNat: false },
        },
    ])("restores exact typed $name ownership after the allocation state commit crashes", async ({
        initialResources,
        mutations: expectedMutations,
        evidenceKeys,
        managed,
    }) => {
        const root = privateRoot();
        writeStableIntent(root);
        const { network, mutations, legacyRun } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
            },
            initialResources,
        });
        let safePathChecks = 0;
        network.assertSafePath = () => {
            safePathChecks += 1;
            if (safePathChecks === expectedMutations.length + 1) {
                throw new Error("simulated-state-commit-failure");
            }
        };

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-failed",
            preserveEvidence: true,
        });
        expect(mutations).toEqual(expectedMutations);
        expect(legacyRun).not.toHaveBeenCalled();
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
        const checkpoint = JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8"));
        expect(Object.keys(checkpoint.ownershipEvidence)).toEqual(evidenceKeys);

        const recovered = await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(recovered.ok, JSON.stringify(recovered)).toBe(true);
        expect(mutations).toEqual(expectedMutations);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject(managed);
        expect(existsSync(join(root, "network", "hyper-v-intent.json"))).toBe(false);
    });

    it("checkpoints a newly created typed gateway into existing v1 state before allocation commit", async () => {
        const root = privateRoot();
        writeNetworkState(root);
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
            },
            initialResources: { switch: true, gateway: false, nat: true },
        });
        let safePathChecks = 0;
        network.assertSafePath = () => {
            safePathChecks += 1;
            if (safePathChecks === 2) throw new Error("simulated-state-commit-failure");
        };

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-failed",
            preserveEvidence: true,
        });
        expect(mutations).toEqual(["create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: false,
            managedGateway: true,
            managedNat: false,
            allocations: [],
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(mutations).toEqual(["create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: false,
            managedGateway: true,
            managedNat: false,
            allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID }],
        });
    });

    it.each([
        "create-switch",
        "create-gateway",
        "create-nat",
    ] as const)("recovers exact ownership after an applied %s response is lost", async (lostAction) => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root, {
            mutationAppliedThenLost: lostAction,
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false, preserveEvidence: true });
        expect(existsSync(join(root, "network", "hyper-v-intent.json"))).toBe(true);

        const recovered = await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(recovered.ok, JSON.stringify(recovered)).toBe(true);
        expect(mutations.filter((action) => action === lostAction)).toHaveLength(1);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID, incarnationId: INCARNATION_ID }],
        });
        expect(existsSync(join(root, "network", "hyper-v-intent.json"))).toBe(false);
    });

    it("writes each confirmed ensure receipt before the next native mutation", async () => {
        const root = privateRoot();
        const evidenceBeforeMutation: Record<string, string[]> = {};
        const { network } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                const intent = JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8"));
                evidenceBeforeMutation[action] = Object.keys(intent.ownershipEvidence || {});
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(evidenceBeforeMutation).toEqual({
            "create-switch": [],
            "create-gateway": ["switch"],
            "create-nat": ["switch", "gateway"],
        });
    });

    it("fences a same-name switch successor from a checkpointed pre-crash receipt", async () => {
        const root = privateRoot();
        let interruptBeforeGateway = true;
        const host = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (action === "create-gateway" && interruptBeforeGateway) {
                    interruptBeforeGateway = false;
                    throw new Error("simulated-crash-before-gateway");
                }
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false, preserveEvidence: true });
        const checkpoint = JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8"));
        expect(checkpoint.ownershipEvidence.switch.switchId).toBe(SWITCH_ID.toLowerCase());

        host.replaceSwitch("99999999-8888-7777-6666-555555555555");
        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 409,
            detail: "hyper-v-network-switch-identity-conflict",
            preserveEvidence: true,
        });
        expect(host.mutations).toEqual(["create-switch"]);
    });

    it("does not overwrite a concurrently revised intent while checkpointing an action", async () => {
        const root = privateRoot();
        let reviseBeforeGateway = true;
        const { network, mutations } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (action !== "create-gateway" || !reviseBeforeGateway) return;
                reviseBeforeGateway = false;
                const path = join(root, "network", "hyper-v-intent.json");
                const intent = JSON.parse(readFileSync(path, "utf8"));
                writeFileSync(path, JSON.stringify({ ...intent, createdAt: "concurrent-revision" }));
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-intent-revision-conflict",
            preserveEvidence: true,
        });
        expect(mutations).toEqual(["create-switch", "create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8")))
            .toMatchObject({ createdAt: "concurrent-revision" });
    });

    it("does not overwrite a concurrently revised receipt with unchanged intent identity", async () => {
        const root = privateRoot();
        let reviseBeforeNat = true;
        const { network, mutations } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (action !== "create-nat" || !reviseBeforeNat) return;
                reviseBeforeNat = false;
                const path = join(root, "network", "hyper-v-intent.json");
                const intent = JSON.parse(readFileSync(path, "utf8"));
                writeFileSync(path, JSON.stringify({
                    ...intent,
                    ownershipEvidence: {
                        ...intent.ownershipEvidence,
                        nat: {
                            natName: intent.natName,
                            natInstanceId: "concurrent-nat-revision",
                            marker: intent.marker,
                            prefix: intent.prefix,
                        },
                    },
                }));
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-intent-revision-conflict",
            preserveEvidence: true,
        });
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8")))
            .toMatchObject({ ownershipEvidence: { nat: { natInstanceId: "concurrent-nat-revision" } } });
    });

    it("does not overwrite concurrently revised allocation state while checkpointing an action", async () => {
        const root = privateRoot();
        writeNetworkState(root, { managedGateway: false, managedNat: true });
        let reviseBeforeGateway = true;
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
            },
            initialResources: { switch: true, gateway: false, nat: true },
            beforeMutation: (action) => {
                if (action !== "create-gateway" || !reviseBeforeGateway) return;
                reviseBeforeGateway = false;
                const path = join(root, "network", "hyper-v.json");
                const state = JSON.parse(readFileSync(path, "utf8"));
                writeFileSync(path, JSON.stringify({
                    ...state,
                    allocations: [{
                        ownerId: OWNER_ID,
                        deviceId: "concurrent-device",
                        incarnationId: "b".repeat(32),
                        address: "172.29.0.20",
                        macAddress: "02:11:22:33:44:66",
                        allocatedAt: "concurrent-revision",
                    }],
                }));
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-state-revision-conflict",
            preserveEvidence: true,
        });
        expect(mutations).toEqual(["create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")))
            .toMatchObject({ allocations: [{ deviceId: "concurrent-device", allocatedAt: "concurrent-revision" }] });
    });

    it("keeps a legacy stable intent conservative after an applied response is lost", async () => {
        const root = privateRoot();
        writeStableIntent(root);
        const { network, mutations } = typedHostFabricRuntime(root, {
            mutationAppliedThenLost: "create-switch",
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false, preserveEvidence: true });
        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });

        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: false,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("atomically aligns a cross-identity adoption before checkpointing partial fabric creation", async () => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
            },
            initialResources: { switch: true, gateway: false, nat: false },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(mutations).toEqual(["create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            managedSwitch: false,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("keeps adopted resources unmanaged after crashing immediately after a stable-to-token identity checkpoint", async () => {
        const root = privateRoot();
        const token = "e".repeat(24);
        writeStableIntent(root);
        const host = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: `CCCDeviceLab-${token}`,
            },
            initialResources: { switch: true, gateway: false, nat: false },
        });
        let crashAfterTransition = true;
        host.network.assertSafePath = (_path, label) => {
            if (label === "hyper-v-network-intent-identity-transition-checkpoint" && crashAfterTransition) {
                crashAfterTransition = false;
                throw new Error("crash-after-identity-transition-checkpoint");
            }
        };

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-setup-failed",
            preserveEvidence: true,
        });
        expect(host.mutations).toEqual([]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8"))).toMatchObject({
            token,
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            ownershipOrigin: "adopted",
        });

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(host.mutations).toEqual(["create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            managedSwitch: false,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("keeps adopted resources unmanaged after a partial creation receipt and restart", async () => {
        const root = privateRoot();
        const token = "f".repeat(24);
        writeStableIntent(root);
        let crashBeforeNat = true;
        const host = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: `CCCDeviceLab-${token}`,
            },
            initialResources: { switch: true, gateway: false, nat: false },
            beforeMutation: (action) => {
                if (action === "create-nat" && crashBeforeNat) {
                    crashBeforeNat = false;
                    throw new Error("crash-after-gateway-receipt");
                }
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-indeterminate-mutation-result-unconfirmed",
            preserveEvidence: true,
        });
        expect(host.mutations).toEqual(["create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v-intent.json"), "utf8"))).toMatchObject({
            ownershipOrigin: "adopted",
            ownershipEvidence: { gateway: { marker: `ccc-device-lab:hyper-v-network:${token}` } },
        });

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(host.mutations).toEqual(["create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: false,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("replaces a checkpointed switch receipt only after its exact predecessor is absent", async () => {
        const root = privateRoot();
        const token = "c".repeat(24);
        writeTokenIntent(root, token);
        const path = join(root, "network", "hyper-v-intent.json");
        const intent = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({
            ...intent,
            ownershipEvidence: {
                switch: {
                    switchName: "CCC Device Lab",
                    switchId: "99999999-8888-7777-6666-555555555555",
                    marker: intent.marker,
                },
            },
        }));
        const { network, mutations } = typedHostFabricRuntime(root);

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            switchId: SWITCH_ID.toLowerCase(),
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("replaces a checkpointed NAT receipt only after its exact predecessor is absent", async () => {
        const root = privateRoot();
        const token = "d".repeat(24);
        writeTokenIntent(root, token);
        const path = join(root, "network", "hyper-v-intent.json");
        const intent = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({
            ...intent,
            ownershipEvidence: {
                switch: {
                    switchName: "CCC Device Lab",
                    switchId: SWITCH_ID,
                    marker: intent.marker,
                },
                nat: {
                    natName: intent.natName,
                    natInstanceId: "absent-nat",
                    marker: intent.marker,
                    prefix: "172.29.0.0/24",
                },
            },
        }));
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: { marker: intent.marker, natName: intent.natName },
            initialResources: { switch: true, gateway: true, nat: false },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(mutations).toEqual(["create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
    });

    it.each([
        "remove-nat",
        "remove-gateway",
        "remove-switch",
    ] as const)("converges cleanup after an applied %s response is lost", async (lostAction) => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root, {
            mutationAppliedThenLost: lostAction,
        });
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false });
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(true);

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true, remaining: 0 });
        expect(mutations.filter((action) => action === lostAction)).toHaveLength(1);
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
    });

    it("checkpoints each confirmed cleanup removal before the next native mutation", async () => {
        const root = privateRoot();
        const stateBeforeRemoval: Record<string, object> = {};
        const { network } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (!action.startsWith("remove-")) return;
                stateBeforeRemoval[action] = JSON.parse(
                    readFileSync(join(root, "network", "hyper-v.json"), "utf8"),
                );
            },
        });
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true, remaining: 0 });
        expect(stateBeforeRemoval["remove-nat"]).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
        expect(stateBeforeRemoval["remove-gateway"]).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: false,
        });
        expect(stateBeforeRemoval["remove-switch"]).toMatchObject({
            managedSwitch: true,
            managedGateway: false,
            managedNat: false,
        });
    });

    it("resumes cleanup from a durable removal checkpoint without repeating the removal", async () => {
        const root = privateRoot();
        let interruptBeforeGatewayRemoval = true;
        const { network, mutations } = typedHostFabricRuntime(root, {
            beforeMutation: (action) => {
                if (action === "remove-gateway" && interruptBeforeGatewayRemoval) {
                    interruptBeforeGatewayRemoval = false;
                    throw new Error("simulated-crash-before-gateway-removal");
                }
            },
        });
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false });
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: false,
            allocations: [{ ownerId: OWNER_ID, deviceId: DEVICE_ID }],
        });

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true, remaining: 0 });
        expect(mutations.filter((action) => action === "remove-nat")).toHaveLength(1);
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
    });

    it.each([
        { name: "NAT", managed: { managedSwitch: false, managedGateway: false, managedNat: true }, action: "remove-nat" },
        { name: "gateway", managed: { managedSwitch: false, managedGateway: true, managedNat: false }, action: "remove-gateway" },
        { name: "switch", managed: { managedSwitch: true, managedGateway: false, managedNat: false }, action: "remove-switch" },
    ] as const)("finishes cleanup after crashing at the terminal $name removal checkpoint", async ({ managed, action }) => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root);
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        const path = join(root, "network", "hyper-v.json");
        const state = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({ ...state, ...managed }));
        network.assertSafePath = (_path, label) => {
            if (label === "hyper-v-network-cleanup-terminal-checkpoint") {
                throw new Error(`simulated-crash-after-${action}`);
            }
        };

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: false });
        expect(existsSync(path)).toBe(false);
        network.assertSafePath = () => undefined;
        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true, statePresent: false, remaining: 0 });
        expect(mutations.filter((mutation) => mutation === action)).toHaveLength(1);
    });

    it("preserves a typed UAC cancellation in the existing bounded public diagnostic shape", async () => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root, {
            administratorFailureCode: "hyper-v-network-elevation-cancelled",
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 502,
            error: "hyper-v-network-setup-failed",
            detail: "hyper-v-network-elevation-cancelled",
            preserveEvidence: true,
            execution: {
                mode: "exec",
                provider: "hyper-v",
                status: null,
                stdoutPresent: false,
                stderrPresent: false,
                outputRedacted: true,
                diagnosticCode: "hyper-v-network-elevation-cancelled",
            },
        });
        expect(mutations).toEqual([]);
    });

    it("keeps typed cleanup failures in the existing bounded networkCleanup diagnostic shape", async () => {
        const root = privateRoot();
        const { network } = typedHostFabricRuntime(root, {
            removeNatFailureCode: "hyper-v-network-elevation-relay-failed",
        });
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);

        await expect(releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            error: "hyper-v-network-elevation-relay-failed",
            networkCleanup: {
                mode: "exec",
                provider: "hyper-v",
                status: null,
                stdoutPresent: false,
                stderrPresent: false,
                outputRedacted: true,
                diagnosticCode: "hyper-v-network-elevation-relay-failed",
            },
        });
    });

    // The broker's elevation gate hands the transaction a client over an executor that fails every
    // call. That has to reach callers through the same bounded shapes as a declined prompt, and the
    // standard-rights work around it must still run.
    it("reports a suppressed elevation in the bounded setup and cleanup shapes without mutating", async () => {
        const root = privateRoot();
        const { network, mutations } = typedHostFabricRuntime(root);
        const suppressed = (): HyperVNetworkRuntime => {
            const hostFabric = network.hostFabric;
            if (hostFabric.kind !== "typed") throw new Error("typed host fabric expected");
            return {
                ...network,
                hostFabric: {
                    ...hostFabric,
                    withAdministratorClient: async (operation) => operation(
                        createHyperVWindowsNetworkClient(HYPER_V_ELEVATION_SUPPRESSED_EXECUTOR),
                    ),
                },
            };
        };
        const diagnostic = {
            mode: "exec",
            provider: "hyper-v",
            status: null,
            stdoutPresent: false,
            stderrPresent: false,
            outputRedacted: true,
            diagnosticCode: "hyper-v-network-elevation-suppressed",
        };

        await expect(ensureHyperVNetworkAllocation(
            suppressed(),
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 502,
            error: "hyper-v-network-setup-failed",
            detail: "hyper-v-network-elevation-suppressed",
            preserveEvidence: true,
            execution: diagnostic,
        });
        expect(mutations).toEqual([]);

        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        const created = [...mutations];
        await expect(releaseHyperVNetworkAllocationAndCleanup(
            suppressed(),
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            error: "hyper-v-network-elevation-suppressed",
            networkCleanup: diagnostic,
        });
        expect(mutations).toEqual(created);
    });

    it("adopts the same exact host IDs from token state to the observed stable CCC identity", async () => {
        const root = privateRoot();
        const token = "e".repeat(24);
        writeNetworkState(root, {
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: DEVICE_ID,
                incarnationId: INCARNATION_ID,
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
            },
        });

        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        expect(mutations).toEqual([]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("adopts the same exact host IDs from stable state to the observed token CCC identity", async () => {
        const root = privateRoot();
        const token = "f".repeat(24);
        writeNetworkState(root, {
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: DEVICE_ID,
                incarnationId: INCARNATION_ID,
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: `CCCDeviceLab-${token}`,
            },
        });

        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        expect(mutations).toEqual([]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("checkpoints a current-state identity adoption before creating and claiming a missing gateway", async () => {
        const root = privateRoot();
        const token = "d".repeat(24);
        writeNetworkState(root, {
            managedSwitch: false,
            managedGateway: false,
            managedNat: false,
        });
        const host = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: `CCCDeviceLab-${token}`,
            },
            initialResources: { switch: true, gateway: false, nat: true },
        });
        let crashAfterTransition = true;
        host.network.assertSafePath = (_path, label) => {
            if (label === "hyper-v-network-state-identity-transition-checkpoint" && crashAfterTransition) {
                crashAfterTransition = false;
                throw new Error("crash-after-state-identity-transition-checkpoint");
            }
        };

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            detail: "hyper-v-network-setup-failed",
            preserveEvidence: true,
        });
        expect(host.mutations).toEqual([]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedSwitch: false,
            managedGateway: false,
            managedNat: false,
        });

        await expect(ensureHyperVNetworkAllocation(
            host.network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({ ok: true });
        expect(host.mutations).toEqual(["create-gateway"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedSwitch: false,
            managedGateway: true,
            managedNat: false,
        });
    });

    it("rejects an exact-ID transition between two different token CCC identities", async () => {
        const root = privateRoot();
        const currentToken = "a".repeat(24);
        const observedToken = "b".repeat(24);
        writeNetworkState(root, {
            marker: `ccc-device-lab:hyper-v-network:${currentToken}`,
            natName: `CCCDeviceLab-${currentToken}`,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
        const { network, mutations } = typedHostFabricRuntime(root, {
            initialIdentity: {
                marker: `ccc-device-lab:hyper-v-network:${observedToken}`,
                natName: `CCCDeviceLab-${observedToken}`,
            },
        });

        await expect(ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).resolves.toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-failed",
            detail: "hyper-v-network-nat-identity-conflict",
            preserveEvidence: true,
        });
        expect(mutations).toEqual([]);
    });

    it("persists typed cleanup receipts when a late VM attachment defers the remaining cleanup", async () => {
        const root = privateRoot();
        const { network, mutations, legacyRun } = typedHostFabricRuntime(root, {
            attachVmAfterNatRemoval: true,
        });
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);

        const released = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(released).toMatchObject({
            ok: true,
            remaining: 0,
            networkCleanup: { deferred: true, reason: "hyper-v-network-switch-in-use" },
        });
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat", "remove-nat"]);
        expect(legacyRun).not.toHaveBeenCalled();
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: false,
            allocations: [],
        });
        expect(state).not.toHaveProperty("natInstanceId");
    });

    it("reuses a setup-managed stable CCC network without claiming cleanup ownership", async () => {
        const root = privateRoot();
        writeStableIntent(root);
        const run = vi.fn(async () => {
            const observation = setupObservation(root);
            const parsed = JSON.parse(observation.stdout || "{}");
            return {
                ...observation,
                stdout: JSON.stringify({ ...parsed, createdSwitch: false, createdGateway: false, createdNat: false }),
            };
        });
        const network = runtime(root, run);

        expect((await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).ok).toBe(true);
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state).toMatchObject({
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            switchId: SWITCH_ID.toLowerCase(),
            natInstanceId: NAT_INSTANCE_ID,
            managedNat: false,
        });

        const released = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );
        expect(released).toMatchObject({
            ok: true,
            remaining: 0,
            managedSwitch: false,
            managedGateway: false,
            managedNat: false,
            networkCleanup: { skipped: true, reason: "hyper-v-network-ownership-unproven" },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(true);
    });

    it("rejects a stable-name NAT when neither state nor an owned switch proves its identity", async () => {
        const root = privateRoot();
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowExistingNat = $false");
            expect(script).toContain("$ExistingSwitchOwned = $false");
            expect(script).toContain("-not ($AllowExistingNat -or $ExistingSwitchOwned)");
            return {
                mode: "exec" as const,
                provider: "hyper-v",
                status: 1,
                stderr: "hyper-v-network-nat-ownership-conflict",
            };
        });

        const result = await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(result).toMatchObject({
            ok: false,
            status: 502,
            error: "hyper-v-network-setup-failed",
            detail: "hyper-v-network-nat-ownership-conflict",
        });
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
    });

    it("adopts only a marker-derived orphaned CCC token network when broker state is missing", async () => {
        const root = privateRoot();
        const token = "b".repeat(24);
        const run = vi.fn(async () => ({
            mode: "exec",
            provider: "hyper-v",
            status: 0,
            stdout: JSON.stringify({
                ok: true,
                switchName: "CCC Device Lab",
                switchId: SWITCH_ID,
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: `CCCDeviceLab-${token}`,
                natInstanceId: NAT_INSTANCE_ID,
                prefix: "172.29.0.0/24",
                gateway: "172.29.0.1",
                interfaceIndex: 42,
                createdSwitch: false,
                createdGateway: false,
                createdNat: false,
            }),
        }));

        const result = await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));

        expect(result.ok).toBe(true);
        expect(state).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedNat: true,
        });
    });

    it("fails closed instead of replacing empty persisted state whose exact IDs are stale", async () => {
        const root = privateRoot();
        const token = "b".repeat(24);
        writeNetworkState(root, {
            switchId: "99999999-8888-7777-6666-555555555555",
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            natInstanceId: "stale-nat-instance",
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
        const originalState = readFileSync(join(root, "network", "hyper-v.json"), "utf8");
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            expect(script).toContain("$ExpectedSwitchId = '99999999-8888-7777-6666-555555555555'");
            expect(script).toContain("$ExpectedNatInstanceId = 'stale-nat-instance'");
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 1,
                stderr: "hyper-v-network-switch-identity-conflict",
            };
        });

        expect(await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            error: "hyper-v-network-setup-failed",
            detail: "hyper-v-network-switch-identity-conflict",
            preserveEvidence: true,
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).toBe(originalState);
    });

    it("repairs a damaged marker against exact persisted identity even with no allocations", async () => {
        const root = privateRoot();
        writeNetworkState(root);
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            expect(script).toContain(`$ExpectedSwitchId = '${SWITCH_ID}'`);
            expect(script).toContain(`$ExpectedNatInstanceId = '${NAT_INSTANCE_ID}'`);
            expect(script).toContain("$RepairPersistedSwitchMarker = $true");
            expect(script).toContain("Set-VMSwitch -VMSwitch $Switch -Notes $Marker -ErrorAction Stop");
            return setupObservation(root);
        });

        expect(await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID))
            .toMatchObject({ ok: true });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("persists exact-ID token-to-stable CCC identity repair on an idempotent allocation retry", async () => {
        const root = privateRoot();
        const token = "e".repeat(24);
        writeNetworkState(root, {
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: DEVICE_ID,
                incarnationId: INCARNATION_ID,
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 0,
                stdout: JSON.stringify({
                ok: true,
                switchName: "CCC Device Lab",
                switchId: SWITCH_ID,
                marker: "ccc-device-lab:hyper-v-network:v1",
                natName: "CCCDeviceLab",
                natInstanceId: NAT_INSTANCE_ID,
                prefix: "172.29.0.0/24",
                gateway: "172.29.0.1",
                interfaceIndex: 42,
                createdSwitch: false,
                createdGateway: false,
                createdNat: false,
                }),
            };
        });

        expect((await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).ok).toBe(true);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{ deviceId: DEVICE_ID, incarnationId: INCARNATION_ID }],
        });
    });

    it("repairs stable state to an exact-ID legacy token identity left by an older broker", async () => {
        const root = privateRoot();
        const token = "f".repeat(24);
        writeNetworkState(root, {
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: DEVICE_ID,
                incarnationId: INCARNATION_ID,
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            expect(script).toContain(`$ExpectedSwitchId = '${SWITCH_ID}'`);
            expect(script).toContain(`$ExpectedNatInstanceId = '${NAT_INSTANCE_ID}'`);
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    switchName: "CCC Device Lab",
                    switchId: SWITCH_ID,
                    marker: `ccc-device-lab:hyper-v-network:${token}`,
                    natName: `CCCDeviceLab-${token}`,
                    natInstanceId: NAT_INSTANCE_ID,
                    prefix: "172.29.0.0/24",
                    gateway: "172.29.0.1",
                    interfaceIndex: 42,
                    createdSwitch: false,
                    createdGateway: false,
                    createdNat: false,
                }),
            };
        });

        expect((await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).ok).toBe(true);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
        });
    });

    it("rejects cross-token marker migration with active allocations", async () => {
        const currentMarker = `ccc-device-lab:hyper-v-network:${"1".repeat(24)}`;
        const currentNatName = `CCCDeviceLab-${"1".repeat(24)}`;
        const observedMarker = `ccc-device-lab:hyper-v-network:${"2".repeat(24)}`;
        const observedNatName = `CCCDeviceLab-${"2".repeat(24)}`;
        const root = privateRoot();
        writeNetworkState(root, {
            marker: currentMarker,
            natName: currentNatName,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    switchName: "CCC Device Lab",
                    switchId: SWITCH_ID,
                    marker: observedMarker,
                    natName: observedNatName,
                    natInstanceId: NAT_INSTANCE_ID,
                    prefix: "172.29.0.0/24",
                    gateway: "172.29.0.1",
                    interfaceIndex: 42,
                    createdSwitch: false,
                    createdGateway: false,
                    createdNat: false,
                }),
            };
        });

        expect(await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            error: "hyper-v-network-setup-invalid-result",
            preserveEvidence: true,
        });
    });

    it("keeps committed network identity fenced while an allocation is active", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            expect(script).toContain(`$ExpectedSwitchId = '${SWITCH_ID.toLowerCase()}'`);
            expect(script).toContain(`$ExpectedNatInstanceId = '${NAT_INSTANCE_ID}'`);
            return {
                mode: "exec" as const,
                provider: "hyper-v",
                status: 1,
                stderr: "hyper-v-network-switch-ownership-conflict",
            };
        });

        expect(await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            status: 502,
            error: "hyper-v-network-setup-failed",
            detail: "hyper-v-network-switch-ownership-conflict",
        });
    });

    it("migrates an active CCC marker only when persisted switch and NAT identities match", async () => {
        const root = privateRoot();
        const token = "d".repeat(24);
        writeNetworkState(root, {
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            expect(script).toContain("$AllowCccOwnedNetworkAdoption = $false");
            expect(script).toContain("$AllowPersistedCccIdentityRepair = $true");
            expect(script).toContain(`$ExpectedSwitchId = '${SWITCH_ID.toLowerCase()}'`);
            expect(script).toContain(`$ExpectedNatInstanceId = '${NAT_INSTANCE_ID}'`);
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    switchName: "CCC Device Lab",
                    switchId: SWITCH_ID,
                    marker: "ccc-device-lab:hyper-v-network:v1",
                    natName: "CCCDeviceLab",
                    natInstanceId: NAT_INSTANCE_ID,
                    prefix: "172.29.0.0/24",
                    gateway: "172.29.0.1",
                    interfaceIndex: 42,
                    createdSwitch: false,
                    createdGateway: false,
                    createdNat: false,
                }),
            };
        });

        expect((await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).ok).toBe(true);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            switchId: SWITCH_ID.toLowerCase(),
            marker: "ccc-device-lab:hyper-v-network:v1",
            natName: "CCCDeviceLab",
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{ deviceId: "existing-device" }, { deviceId: DEVICE_ID }],
        });
    });

    it("prunes an unreferenced allocation only after the exact VM is absent, then adopts the stable network", async () => {
        const root = privateRoot();
        const token = "c".repeat(24);
        writeNetworkState(root, {
            marker: `ccc-device-lab:hyper-v-network:${token}`,
            natName: `CCCDeviceLab-${token}`,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn()
            .mockResolvedValueOnce(allocationInspection(false))
            .mockResolvedValueOnce({
                ...setupObservation(root),
                stdout: JSON.stringify({
                    ok: true,
                    switchName: "CCC Device Lab",
                    switchId: SWITCH_ID,
                    marker: "ccc-device-lab:hyper-v-network:v1",
                    natName: "CCCDeviceLab",
                    natInstanceId: NAT_INSTANCE_ID,
                    prefix: "172.29.0.0/24",
                    gateway: "172.29.0.1",
                    interfaceIndex: 42,
                    createdSwitch: false,
                    createdGateway: false,
                    createdNat: false,
                }),
            });
        const network = {
            ...runtime(root, run),
            allocationReferenced: vi.fn(() => false),
        };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({ ok: true });
        expect(run).toHaveBeenCalledTimes(2);
        expect(scriptOf(run.mock.calls[0][0])).toContain("hyper-v-network-allocation-vm-ownership-conflict");
        expect(scriptOf(run.mock.calls[0][0])).toContain("$AllVms = @(Get-VM -ErrorAction Stop)");
        expect(scriptOf(run.mock.calls[0][0])).not.toContain("Get-VM -Name");
        expect(scriptOf(run.mock.calls[1][0])).toContain("$AllowPersistedCccIdentityRepair = $true");
        expect(scriptOf(run.mock.calls[1][0])).toContain("$AllowCccOwnedNetworkAdoption = $false");
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state).toMatchObject({ marker: "ccc-device-lab:hyper-v-network:v1", natName: "CCCDeviceLab" });
        expect(state.allocations).toEqual([expect.objectContaining({ deviceId: DEVICE_ID, incarnationId: INCARNATION_ID })]);
    });

    it("keeps an unreferenced allocation when its exact owner-fenced VM is present", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn()
            .mockResolvedValueOnce(allocationInspection(true))
            .mockResolvedValueOnce({ mode: "exec", provider: "hyper-v", status: 1, stderr: "hyper-v-network-switch-ownership-conflict" });
        const network = { ...runtime(root, run), allocationReferenced: () => false };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            error: "hyper-v-network-setup-failed",
        });
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations).toHaveLength(1);
    });

    it("keeps an allocation referenced by owner state without inspecting or pruning it", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async () => ({ mode: "exec" as const, provider: "hyper-v" as const, status: 1, stderr: "hyper-v-network-switch-ownership-conflict" }));
        const network = { ...runtime(root, run), allocationReferenced: vi.fn(() => true) };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            error: "hyper-v-network-setup-failed",
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(scriptOf(run.mock.calls[0][0])).toContain("$AllowCccOwnedNetworkAdoption = $false");
        expect(scriptOf(run.mock.calls[0][0])).toContain(`$ExpectedSwitchId = '${SWITCH_ID.toLowerCase()}'`);
        expect(scriptOf(run.mock.calls[0][0])).toContain(`$ExpectedNatInstanceId = '${NAT_INSTANCE_ID}'`);
    });

    it("fails closed when VM ownership cannot be verified during orphan reconciliation", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async () => ({
            mode: "exec" as const,
            provider: "hyper-v" as const,
            status: 1,
            stderr: "hyper-v-network-allocation-vm-ownership-conflict",
        }));
        const network = { ...runtime(root, run), allocationReferenced: () => false };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail: "hyper-v-network-allocation-vm-ownership-conflict",
            preserveEvidence: true,
        });
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations).toHaveLength(1);
    });

    it("fails closed when Hyper-V inventory cannot be queried during orphan reconciliation", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const before = readFileSync(join(root, "network", "hyper-v.json"), "utf8");
        const run = vi.fn(async (command) => {
            expect(scriptOf(command)).toContain("$AllVms = @(Get-VM -ErrorAction Stop)");
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 1,
                stderr: "Get-VM : Access is denied",
            };
        });

        expect(await ensureHyperVNetworkAllocation(
            { ...runtime(root, run), allocationReferenced: () => false },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail: "hyper-v-network-allocation-inspection-failed",
            preserveEvidence: true,
        });
        expect(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).toBe(before);
    });

    // The typed batch read names a native failure by its FullyQualifiedErrorId. Cut at the first
    // colon of its message, every such failure read as hyper-v-windows-native, so a host that
    // could not confirm an absence looked like any other host failure.
    it.each([
        {
            name: "native InvalidParameter",
            failure: new HyperVWindowsError({
                category: "native",
                operation: "Get-VM",
                code: "InvalidParameter-Microsoft.HyperV.PowerShell.Commands.GetVM",
            }),
            detail: "hyper-v-ps-invalidparameter-microsoft-hyperv-powershell-commands-getvm",
        },
        {
            name: "transport",
            failure: new HyperVWindowsError({ category: "transport", operation: "Get-VM", code: "executor-failed" }),
            detail: "hyper-v-windows-transport-executor-failed",
        },
    ])("fails closed with the typed inventory failure's own code during orphan reconciliation ($name)", async ({
        failure,
        detail,
    }) => {
        const root = privateRoot();
        const existingIncarnationId = "b".repeat(32);
        const { network, mutations, inventoryRequests, legacyRun } = typedHostFabricRuntime(root, {
            inventoryFailure: failure,
        });
        expect((await ensureHyperVNetworkAllocation(network, OWNER_ID, "existing-device", existingIncarnationId)).ok)
            .toBe(true);
        const before = readFileSync(join(root, "network", "hyper-v.json"), "utf8");
        network.allocationReferenced = () => false;

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID)).toEqual({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail,
            preserveEvidence: true,
        });
        expect(inventoryRequests).toEqual([[`ccc-${OWNER_ID}-existing-device-${existingIncarnationId}`]]);
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(legacyRun).not.toHaveBeenCalled();
        expect(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).toBe(before);
    });

    it("fails closed on malformed VM inspection output without changing allocation state", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async () => ({ mode: "exec" as const, provider: "hyper-v" as const, status: 0, stdout: "{}" }));

        expect(await ensureHyperVNetworkAllocation(
            { ...runtime(root, run), allocationReferenced: () => false },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).toMatchObject({
            ok: false,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail: "hyper-v-network-allocation-inspection-invalid-result",
            preserveEvidence: true,
        });
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations).toHaveLength(1);
    });

    it("fails closed on a legacy allocation without incarnation evidence", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "legacy-device",
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const before = readFileSync(join(root, "network", "hyper-v.json"), "utf8");
        const run = vi.fn(async () => setupObservation(root));

        expect(await ensureHyperVNetworkAllocation(
            { ...runtime(root, run), allocationReferenced: () => false },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).toMatchObject({
            ok: false,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail: "hyper-v-network-allocation-incarnation-unverifiable",
            preserveEvidence: true,
        });
        expect(run).not.toHaveBeenCalled();
        expect(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).toBe(before);
    });

    it("does not commit orphan reconciliation when inspection completes after the deadline", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const before = readFileSync(join(root, "network", "hyper-v.json"), "utf8");
        const startedAt = 1_000_000;
        const now = vi.spyOn(Date, "now").mockReturnValue(startedAt);
        const run = vi.fn(async () => {
            now.mockReturnValue(startedAt + 1_001);
            return allocationInspection(false);
        });

        expect(await ensureHyperVNetworkAllocation(
            { ...runtime(root, run), allocationReferenced: () => false },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
            startedAt + 1_000,
        )).toMatchObject({
            ok: false,
            error: "hyper-v-network-allocation-reconciliation-failed",
            detail: "hyper-v-operation-deadline-exceeded",
            preserveEvidence: true,
        });
        expect(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).toBe(before);
    });

    it("inspects large orphan sets in bounded batches before committing reconciliation", async () => {
        const root = privateRoot();
        const allocations = Array.from({ length: 65 }, (_, index) => ({
            ownerId: OWNER_ID,
            deviceId: `existing-device-${index}`,
            incarnationId: createHash("sha256").update(`incarnation-${index}`).digest("hex").slice(0, 32),
            address: `172.29.0.${10 + index}`,
            macAddress: `02:11:22:33:${Math.floor(index / 256).toString(16).padStart(2, "0")}:${(index % 256).toString(16).padStart(2, "0")}`,
            allocatedAt: new Date().toISOString(),
        }));
        writeNetworkState(root, { allocations });
        const inspectedBatchSizes: number[] = [];
        const run = vi.fn(async (command) => {
            const script = scriptOf(command);
            if (!script.includes("hyper-v-network-allocation-vm-ownership-conflict")) return setupObservation(root);
            const input = JSON.parse(command.input || "[]") as Array<{
                ownerId: string;
                deviceId: string;
                incarnationId: string;
                vmName: string;
            }>;
            inspectedBatchSizes.push(input.length);
            return {
                mode: "exec" as const,
                provider: "hyper-v" as const,
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    allocations: input.map((item) => ({ ...item, present: false })),
                }),
            };
        });

        expect(await ensureHyperVNetworkAllocation(
            { ...runtime(root, run), allocationReferenced: () => false },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).toMatchObject({ ok: true });
        expect(inspectedBatchSizes).toEqual([32, 32, 1]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations)
            .toEqual([expect.objectContaining({ deviceId: DEVICE_ID, incarnationId: INCARNATION_ID })]);
    });

    it("fails closed when owner-state references cannot be read", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: "existing-device",
                incarnationId: "b".repeat(32),
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: new Date().toISOString(),
            }],
        });
        const run = vi.fn(async () => setupObservation(root));

        expect(await ensureHyperVNetworkAllocation(
            {
                ...runtime(root, run),
                allocationReferenced: () => { throw new Error("owner-devices-state-read-failed"); },
            },
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).toMatchObject({
            ok: false,
            error: "hyper-v-network-allocation-reconciliation-failed",
            preserveEvidence: true,
        });
        expect(run).not.toHaveBeenCalled();
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8")).allocations).toHaveLength(1);
    });

    it("rejects an observed marker and NAT pair that is not one CCC identity", async () => {
        const root = privateRoot();
        writeNetworkState(root);
        const token = "c".repeat(24);
        const run = vi.fn(async () => ({
            mode: "exec",
            provider: "hyper-v",
            status: 0,
            stdout: JSON.stringify({
                ok: true,
                switchName: "CCC Device Lab",
                switchId: SWITCH_ID,
                marker: `ccc-device-lab:hyper-v-network:${token}`,
                natName: "CCCDeviceLab",
                natInstanceId: NAT_INSTANCE_ID,
                prefix: "172.29.0.0/24",
                gateway: "172.29.0.1",
                interfaceIndex: 42,
                createdSwitch: false,
                createdGateway: false,
                createdNat: false,
            }),
        }));

        expect(await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID)).toMatchObject({
            ok: false,
            status: 502,
            error: "hyper-v-network-setup-invalid-result",
        });
    });

    it("rejects a committed marker and NAT pair from different ownership identities", async () => {
        const root = privateRoot();
        const networkRoot = join(root, "network");
        mkdirSync(networkRoot, { recursive: true });
        writeFileSync(join(networkRoot, "hyper-v.json"), JSON.stringify({
            version: 1,
            switchName: "CCC Device Lab",
            switchId: SWITCH_ID,
            marker: `ccc-device-lab:hyper-v-network:${"d".repeat(24)}`,
            natName: `CCCDeviceLab-${"e".repeat(24)}`,
            natInstanceId: NAT_INSTANCE_ID,
            prefix: "172.29.0.0/24",
            gateway: "172.29.0.1",
            outboundPolicy: "nat",
            managedNat: true,
            allocations: [],
        }));
        const run = vi.fn(async () => setupObservation(root));

        const result = await ensureHyperVNetworkAllocation(runtime(root, run), OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(result).toMatchObject({
            ok: false,
            status: 409,
            error: "hyper-v-network-allocation-failed",
            detail: "hyper-v-network-state-state-invalid",
        });
        expect(run).not.toHaveBeenCalled();
    });

    it("cleans a newly created NAT without deleting a setup-owned switch", async () => {
        const root = privateRoot();
        writeStableIntent(root);
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch: false, createdGateway: false, createdNat: true }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: false,
                    removedNat: true,
                    removedGateway: false,
                    alreadyMissing: false,
                }),
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state).toMatchObject({ managedSwitch: false, managedGateway: false, managedNat: true });

        const released = await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(released).toMatchObject({
            ok: true,
            networkCleanup: { removedSwitch: false, removedNat: true },
        });
        const cleanupScript = scriptOf(run.mock.calls[1][0]);
        expect(cleanupScript).toContain("$RemoveNat = $true");
        expect(cleanupScript).toContain("$RemoveSwitch = $false");
        expect(cleanupScript).toContain("$RemoveGateway = $false");
        expect(cleanupScript).toContain("if ($Switches.Count -eq 1 -and $RemoveSwitch)");
    });

    it("cleans a newly created switch and gateway without deleting a pre-existing NAT", async () => {
        const root = privateRoot();
        writeStableIntent(root);
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch: true, createdGateway: true, createdNat: false }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: true,
                    removedNat: false,
                    removedGateway: true,
                    alreadyMissing: false,
                }),
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const state = JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"));
        expect(state).toMatchObject({ managedSwitch: true, managedGateway: true, managedNat: false });

        const released = await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(released).toMatchObject({
            ok: true,
            networkCleanup: { removedSwitch: true, removedNat: false, removedGateway: true },
        });
        const cleanupScript = scriptOf(run.mock.calls[1][0]);
        expect(cleanupScript).toContain("$RemoveNat = $false");
        expect(cleanupScript).toContain("$RemoveSwitch = $true");
        expect(cleanupScript).toContain("$RemoveGateway = $true");
    });

    it("commits the device allocation release when a shared switch is still in use", async () => {
        const root = privateRoot();
        const run = vi.fn()
            .mockImplementationOnce(async () => setupObservation(root))
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({ ok: true, removedSwitch: false, removedNat: false, removedGateway: false, alreadyMissing: false, deferred: true, reason: "hyper-v-network-switch-in-use" }),
                stderr: "",
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        const released = await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(released).toMatchObject({
            ok: true,
            released: true,
            remaining: 0,
            networkCleanup: { deferred: true, reason: "hyper-v-network-switch-in-use" },
        });
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [],
        });
    });

    it("releases the final exact allocation without elevation when managed fabric preservation is requested", async () => {
        const root = privateRoot();
        writeNetworkState(root, {
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [{
                ownerId: OWNER_ID,
                deviceId: DEVICE_ID,
                incarnationId: INCARNATION_ID,
                address: "172.29.0.10",
                macAddress: "02:11:22:33:44:55",
                allocatedAt: "2026-09-23T00:00:00.000Z",
            }],
        });
        const run = vi.fn(async () => {
            throw new Error("host-network-cleanup-must-not-run");
        });

        const released = await releaseHyperVNetworkAllocationAndCleanup(
            runtime(root, run),
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
            Number.POSITIVE_INFINITY,
            { preserveManagedFabric: true },
        );

        expect(released).toMatchObject({
            ok: true,
            released: true,
            remaining: 0,
            preservedManagedFabric: true,
            networkCleanup: { skipped: true, reason: "hyper-v-network-retained-by-request" },
        });
        expect(run).not.toHaveBeenCalled();
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [],
        });
    });

    it("keeps a typed managed fabric without an administrator transaction when compensation preserves it", async () => {
        const root = privateRoot();
        const { network, mutations, legacyRun } = typedHostFabricRuntime(root);
        const typedFabric = network.hostFabric;
        if (typedFabric.kind !== "typed") throw new Error("typed-host-fabric-expected");
        let administratorTransactions = 0;
        network.hostFabric = {
            ...typedFabric,
            withAdministratorClient: (operation) => {
                administratorTransactions += 1;
                return typedFabric.withAdministratorClient(operation);
            },
        };
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        )).ok).toBe(true);
        expect(administratorTransactions).toBe(1);
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);

        const released = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
            Number.POSITIVE_INFINITY,
            { preserveManagedFabric: true },
        );

        expect(released).toMatchObject({
            ok: true,
            released: true,
            remaining: 0,
            preservedManagedFabric: true,
            networkCleanup: { skipped: true, reason: "hyper-v-network-retained-by-request" },
        });
        expect(administratorTransactions).toBe(1);
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            switchId: SWITCH_ID,
            natInstanceId: NAT_INSTANCE_ID,
            managedSwitch: true,
            managedGateway: true,
            managedNat: true,
            allocations: [],
        });

        // The next device reuses the retained fabric, so it needs no administrator transaction either.
        expect((await ensureHyperVNetworkAllocation(
            network,
            OWNER_ID,
            "network-test-next",
            "c".repeat(32),
        )).ok).toBe(true);
        expect(administratorTransactions).toBe(1);
        expect(mutations).toEqual(["create-switch", "create-gateway", "create-nat"]);
        expect(legacyRun).not.toHaveBeenCalled();
    });

    it("refuses a deferred release when the persisted allocation has no incarnation", async () => {
        const root = privateRoot();
        const run = vi.fn()
            .mockImplementationOnce(async () => setupObservation(root))
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({ ok: true, removedSwitch: false, removedNat: false, removedGateway: false, alreadyMissing: false, deferred: true, reason: "hyper-v-network-switch-in-use" }),
                stderr: "",
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const statePath = join(root, "network", "hyper-v.json");
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        delete state.allocations[0].incarnationId;
        writeFileSync(statePath, JSON.stringify(state));

        const released = await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(released).toMatchObject({ ok: false, error: "hyper-v-network-allocation-incarnation-conflict" });
        expect(JSON.parse(readFileSync(statePath, "utf8")).allocations).toHaveLength(1);
    });

    it("refuses a deferred release when network state changes during host cleanup", async () => {
        const root = privateRoot();
        const statePath = join(root, "network", "hyper-v.json");
        const run = vi.fn()
            .mockImplementationOnce(async () => setupObservation(root))
            .mockImplementationOnce(async () => {
                const state = JSON.parse(readFileSync(statePath, "utf8"));
                state.allocations[0].allocatedAt = "2099-01-01T00:00:00.000Z";
                writeFileSync(statePath, JSON.stringify(state));
                return {
                    mode: "exec",
                    provider: "hyper-v",
                    status: 0,
                    stdout: JSON.stringify({ ok: true, removedSwitch: false, removedNat: false, removedGateway: false, alreadyMissing: false, deferred: true, reason: "hyper-v-network-switch-in-use" }),
                    stderr: "",
                };
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        const released = await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(released).toMatchObject({ ok: false, error: "hyper-v-network-state-revision-conflict" });
        expect(JSON.parse(readFileSync(statePath, "utf8")).allocations).toHaveLength(1);
    });

    it("rolls back only the NAT when state commit fails after mixed ownership setup", async () => {
        const root = privateRoot();
        let safePathChecks = 0;
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch: false, createdGateway: false, createdNat: true }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: false,
                    removedNat: true,
                    removedGateway: false,
                    alreadyMissing: false,
                }),
            });
        const network = {
            ...runtime(root, run),
            assertSafePath: () => {
                safePathChecks += 1;
                if (safePathChecks === 2) throw new Error("simulated-state-commit-failure");
            },
        };

        const result = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(result).toMatchObject({ ok: false, status: 409, error: "hyper-v-network-allocation-failed" });
        expect(run).toHaveBeenCalledTimes(2);
        const rollbackScript = scriptOf(run.mock.calls[1][0]);
        expect(rollbackScript).toContain("$RemoveNat = $true");
        expect(rollbackScript).toContain("$RemoveSwitch = $false");
        expect(rollbackScript).toContain("$RemoveGateway = $false");
    });

    it("cleans a newly created gateway without deleting the existing switch or NAT", async () => {
        const root = privateRoot();
        writeStableIntent(root);
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch: false, createdGateway: true, createdNat: false }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: false,
                    removedNat: false,
                    removedGateway: true,
                    alreadyMissing: false,
                }),
            });
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(JSON.parse(readFileSync(join(root, "network", "hyper-v.json"), "utf8"))).toMatchObject({
            managedSwitch: false,
            managedGateway: true,
            managedNat: false,
        });

        await releaseHyperVNetworkAllocationAndCleanup(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        const cleanupScript = scriptOf(run.mock.calls[1][0]);
        expect(cleanupScript).toContain("$RemoveNat = $false");
        expect(cleanupScript).toContain("$RemoveSwitch = $false");
        expect(cleanupScript).toContain("$RemoveGateway = $true");
    });

    it("rolls back a newly created gateway and NAT when state commit fails", async () => {
        const root = privateRoot();
        let safePathChecks = 0;
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch: false, createdGateway: true, createdNat: true }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: false,
                    removedNat: true,
                    removedGateway: true,
                    alreadyMissing: false,
                }),
            });
        const network = {
            ...runtime(root, run),
            assertSafePath: () => {
                safePathChecks += 1;
                if (safePathChecks === 2) throw new Error("simulated-state-commit-failure");
            },
        };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID))
            .toMatchObject({ ok: false, status: 409, error: "hyper-v-network-allocation-failed" });
        expect(run).toHaveBeenCalledTimes(2);
        const rollbackScript = scriptOf(run.mock.calls[1][0]);
        expect(rollbackScript).toContain("$RemoveNat = $true");
        expect(rollbackScript).toContain("$RemoveSwitch = $false");
        expect(rollbackScript).toContain("$RemoveGateway = $true");
    });

    it.each([
        {
            name: "gateway only",
            createdSwitch: false,
            createdGateway: true,
            createdNat: false,
        },
        {
            name: "switch and gateway with existing NAT",
            createdSwitch: true,
            createdGateway: true,
            createdNat: false,
        },
        {
            name: "switch, gateway, and NAT",
            createdSwitch: true,
            createdGateway: true,
            createdNat: true,
        },
    ])("rolls back $name after state commit failure", async ({ createdSwitch, createdGateway, createdNat }) => {
        const root = privateRoot();
        let safePathChecks = 0;
        const run = vi.fn()
            .mockImplementationOnce(async () => {
                const observation = setupObservation(root);
                const parsed = JSON.parse(observation.stdout || "{}");
                return {
                    ...observation,
                    stdout: JSON.stringify({ ...parsed, createdSwitch, createdGateway, createdNat }),
                };
            })
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 0,
                stdout: JSON.stringify({
                    ok: true,
                    removedSwitch: createdSwitch,
                    removedNat: createdNat,
                    removedGateway: createdGateway,
                    alreadyMissing: false,
                }),
            });
        const network = {
            ...runtime(root, run),
            assertSafePath: () => {
                safePathChecks += 1;
                if (safePathChecks === 2) throw new Error("simulated-state-commit-failure");
            },
        };

        expect(await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID))
            .toMatchObject({ ok: false, status: 409, error: "hyper-v-network-allocation-failed" });
        expect(run).toHaveBeenCalledTimes(2);
        const rollbackScript = scriptOf(run.mock.calls[1][0]);
        expect(rollbackScript).toContain(`$RemoveNat = $${createdNat}`);
        expect(rollbackScript).toContain(`$RemoveSwitch = $${createdSwitch}`);
        expect(rollbackScript).toContain(`$RemoveGateway = $${createdGateway}`);
    });

    it("retries setup with the injected elevated executable after access denial", async () => {
        const root = privateRoot();
        const resolveElevationExecutable = vi.fn(() => "elevated-powershell.exe");
        const run = vi.fn()
            .mockResolvedValueOnce({
                mode: "exec",
                provider: "hyper-v",
                status: 1,
                stderr: "PermissionDenied: Windows System Error 5",
            })
            .mockImplementationOnce(async () => setupObservation(root));
        const network = { ...runtime(root, run), resolveElevationExecutable };

        const result = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        expect(result.ok).toBe(true);
        expect(run).toHaveBeenCalledTimes(2);
        expect(resolveElevationExecutable).toHaveBeenCalledWith("powershell.exe");
        expect(run.mock.calls[1][0].executable).toBe("elevated-powershell.exe");
    });

    it("fences stale incarnations and removes owned NAT state after the final release", async () => {
        const root = privateRoot();
        writeTokenIntent(root, "c".repeat(24));
        const run = vi.fn(async () => setupObservation(root));
        const network = runtime(root, run);
        await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);

        const stale = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            "b".repeat(32),
        );
        expect(stale).toMatchObject({
            ok: false,
            error: "hyper-v-network-allocation-incarnation-conflict",
        });
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(true);

        run.mockResolvedValueOnce({
            mode: "exec",
            provider: "hyper-v",
            status: 0,
            stdout: JSON.stringify({
                ok: true,
                removedSwitch: true,
                removedNat: true,
                removedGateway: true,
                alreadyMissing: false,
            }),
        });
        const released = await releaseHyperVNetworkAllocationAndCleanup(
            network,
            OWNER_ID,
            DEVICE_ID,
            INCARNATION_ID,
        );

        expect(released).toMatchObject({
            ok: true,
            released: true,
            remaining: 0,
            networkCleanup: { removedSwitch: true, removedNat: true },
        });
        expect(existsSync(join(root, "network", "hyper-v.json"))).toBe(false);
    });

    it("binds Linux SSH host identity to the committed allocation", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) return;

        const keyBytes = ed25519PublicKeyBlob(5);
        const publicKey = `ssh-ed25519 ${keyBytes.toString("base64")} ccc`;
        const fingerprint = `SHA256:${createHash("sha256").update(keyBytes).digest("base64").replace(/=+$/, "")}`;
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        writeFileSync(publicKeyPath, `${publicKey}\n`);
        writeFileSync(knownHostsPath, `${allocation.address} ${publicKey}\n`);

        expect(validateHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
            fingerprint,
        )).toBe(true);
        expect(validateHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            publicKeyPath,
            knownHostsPath,
            "172.29.0.250",
            fingerprint,
        )).toBe(false);
    });

    it("adopts one authenticated ed25519 host key for the committed allocation", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) return;

        const blob = ed25519PublicKeyBlob(7);
        const encoded = blob.toString("base64");
        const observedPath = join(root, "bootstrap_known_hosts");
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        writeFileSync(observedPath, `${allocation.address} ssh-ed25519 ${encoded}\n`);
        writeFileSync(publicKeyPath, "previous-public-key\n");
        writeFileSync(knownHostsPath, "previous-known-hosts\n");

        const adopted = adoptHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            observedPath,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
        );
        expect(adopted).toEqual({
            fingerprint: `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`,
        });
        expect(readFileSync(publicKeyPath, "utf8")).toBe(`ssh-ed25519 ${encoded} ccc-hyper-v-guest\n`);
        expect(readFileSync(knownHostsPath, "utf8")).toBe(
            `${allocation.address} ssh-ed25519 ${encoded} ccc-hyper-v-guest\n`,
        );
        expect(validateHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
            adopted!.fingerprint,
        )).toBe(true);
    });

    it("reconciles v13 host-key files whose comments differ", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) return;

        const blob = ed25519PublicKeyBlob(6);
        const encoded = blob.toString("base64");
        const fingerprint = `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        writeFileSync(publicKeyPath, `ssh-ed25519 ${encoded} ccc-host\n`);
        writeFileSync(knownHostsPath, `${allocation.address} ssh-ed25519 ${encoded} ccc-host\n`);

        let committedFingerprint = "";
        expect(reconcileHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
            (candidate) => {
                committedFingerprint = candidate;
                return validateHyperVLinuxSshHostIdentity(
                    network,
                    OWNER_ID,
                    DEVICE_ID,
                    publicKeyPath,
                    knownHostsPath,
                    allocation.address,
                    candidate,
                );
            },
        )).toEqual({ fingerprint });
        expect(committedFingerprint).toBe(fingerprint);
        expect(readFileSync(publicKeyPath, "utf8")).toBe(`ssh-ed25519 ${encoded} ccc-hyper-v-guest\n`);
        expect(readFileSync(knownHostsPath, "utf8")).toBe(`${allocation.address} ssh-ed25519 ${encoded} ccc-host\n`);
    });

    it("recovers derived host-key state after a durable fingerprint commit interruption", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) return;

        const encoded = ed25519PublicKeyBlob(8).toString("base64");
        const observedPath = join(root, "bootstrap_known_hosts");
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        writeFileSync(observedPath, `${allocation.address} ssh-ed25519 ${encoded}\n`);
        writeFileSync(publicKeyPath, "previous-public-key\n");
        writeFileSync(knownHostsPath, "previous-known-hosts\n");

        expect(adoptHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            observedPath,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
            () => false,
        )).toBeNull();
        expect(readFileSync(knownHostsPath, "utf8")).toContain(encoded);
        let committedFingerprint = "";
        const recovered = reconcileHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            DEVICE_ID,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
            (fingerprint) => {
                committedFingerprint = fingerprint;
                return true;
            },
        );
        expect(recovered).toEqual({ fingerprint: committedFingerprint });
        expect(readFileSync(publicKeyPath, "utf8")).toContain(encoded);
    });

    it("retains durable host trust when owner fingerprint publication is refused and recovers on retry", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) throw new Error("allocation-required");
        const blob = ed25519PublicKeyBlob(12);
        const encoded = blob.toString("base64");
        const fingerprint = `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        const durableTrust = `${allocation.address} ssh-ed25519 ${encoded} authenticated-guest\n`;
        writeFileSync(knownHostsPath, durableTrust);
        writeFileSync(publicKeyPath, "stale-derived-key\n");
        const refused = vi.fn((_candidate: string) => false);

        expect(reconcileHyperVLinuxSshHostIdentity(
            network, OWNER_ID, DEVICE_ID, publicKeyPath, knownHostsPath, allocation.address, refused,
        )).toBeNull();
        expect(refused).toHaveBeenCalledWith(fingerprint);
        expect(readFileSync(knownHostsPath, "utf8")).toBe(durableTrust);
        expect(readFileSync(publicKeyPath, "utf8")).toBe(`ssh-ed25519 ${encoded} ccc-hyper-v-guest\n`);

        let published = "";
        expect(reconcileHyperVLinuxSshHostIdentity(
            network, OWNER_ID, DEVICE_ID, publicKeyPath, knownHostsPath, allocation.address,
            (candidate) => { published = candidate; return true; },
        )).toEqual({ fingerprint });
        expect(published).toBe(fingerprint);
        expect(readFileSync(knownHostsPath, "utf8")).toBe(durableTrust);
        expect(validateHyperVLinuxSshHostIdentity(
            network, OWNER_ID, DEVICE_ID, publicKeyPath, knownHostsPath, allocation.address, published,
        )).toBe(true);
    });

    it("rejects ambiguous, malformed, and unallocated host-key adoption", async () => {
        const root = privateRoot();
        const network = runtime(root);
        const allocation = await ensureHyperVNetworkAllocation(network, OWNER_ID, DEVICE_ID, INCARNATION_ID);
        expect(allocation.ok).toBe(true);
        if (!allocation.ok) return;

        const encoded = ed25519PublicKeyBlob(9).toString("base64");
        const observedPath = join(root, "bootstrap_known_hosts");
        const publicKeyPath = join(root, "host.pub");
        const knownHostsPath = join(root, "known_hosts");
        writeFileSync(publicKeyPath, "unchanged\n");
        writeFileSync(knownHostsPath, "unchanged\n");
        for (const observed of [
            `172.29.0.250 ssh-ed25519 ${encoded}\n`,
            `${allocation.address} ssh-ed25519 ${encoded}\n${allocation.address} ssh-ed25519 ${encoded}\n`,
            `${allocation.address} ssh-ed25519 AAAATEST\n`,
        ]) {
            writeFileSync(observedPath, observed);
            expect(adoptHyperVLinuxSshHostIdentity(
                network,
                OWNER_ID,
                DEVICE_ID,
                observedPath,
                publicKeyPath,
                knownHostsPath,
                allocation.address,
            )).toBeNull();
            expect(readFileSync(publicKeyPath, "utf8")).toBe("unchanged\n");
            expect(readFileSync(knownHostsPath, "utf8")).toBe("unchanged\n");
        }
        writeFileSync(observedPath, `${allocation.address} ssh-ed25519 ${encoded}\n`);
        expect(adoptHyperVLinuxSshHostIdentity(
            network,
            OWNER_ID,
            "other-device",
            observedPath,
            publicKeyPath,
            knownHostsPath,
            allocation.address,
        )).toBeNull();
    });

    it("does not import the broker facade", () => {
        const source = readFileSync(
            new URL("../../packages/device-lab/src/device-lab/broker/hyper-v/network.ts", import.meta.url),
            "utf8",
        );

        expect(source).not.toContain("device-lab-broker");
    });
});
