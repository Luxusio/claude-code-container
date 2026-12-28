import { brokerIosField as field } from "./lifecycle/ios-simulator-lifecycle.js";

/** `simctl list devices -j` names every simulator of the computer, about 600 bytes for each. */
export const IOS_SIMULATOR_INVENTORY_LIMIT_BYTES = 2 * 1024 * 1024;

export function brokerIosSimulatorPrefix(ownerId: string): string {
    return `ccc-${ownerId}-`;
}

/** Why this record cannot be looked up at all; asked before a command is run. */
export function iosSimulatorOwnerRefusal(ownerId: string, device: unknown) {
    return field(device, "simulatorName")?.startsWith(brokerIosSimulatorPrefix(ownerId)) ? null
        : { ok: false as const, error: "ios-simulator-not-owner-scoped", missing: ["owner-prefixed simulatorName"] };
}

/** Every simulator that `simctl list devices -j` names, or null when it is no JSON. */
export function simulatorsOfInventory(stdout: string | undefined) {
    let parsed: unknown;
    try { parsed = JSON.parse(stdout || "{}"); } catch { return null; }
    const devices = parsed && typeof parsed === "object" ? (parsed as { devices?: unknown }).devices : null;
    const groups: unknown[] = devices && typeof devices === "object" && !Array.isArray(devices) ? Object.values(devices) : [];
    const simulators = groups.flatMap(group => Array.isArray(group) ? group as unknown[] : [])
        .filter((candidate): candidate is Record<string, unknown> => Boolean(candidate && typeof candidate === "object" && !Array.isArray(candidate)));
    return { groups, simulators };
}

/** Finds the one simulator of the computer that a record of this owner stands for. */
export function resolveOwnedIosSimulator<Inventory extends { stdout?: string }>(ownerId: string, device: unknown, inventory: Inventory, readable: boolean) {
    const refusal = iosSimulatorOwnerRefusal(ownerId, device);
    if (refusal) return refusal;
    if (!readable) {
        return { ok: false as const, error: "ios-simulator-owner-inventory-unavailable", missing: ["readable simctl device inventory"], inventory };
    }
    const listed = simulatorsOfInventory(inventory.stdout);
    if (!listed) return { ok: false as const, error: "ios-simulator-owner-inventory-invalid", missing: ["valid simctl JSON device inventory"], inventory };
    const { groups, simulators } = listed;
    const simulatorName = field(device, "simulatorName");
    const recordedUdid = field(device, "udid");
    const matches = simulators.filter(candidate => recordedUdid ? field(candidate, "udid") === recordedUdid : field(candidate, "name") === simulatorName);
    if (matches.length !== 1) {
        return { ok: false as const, absent: matches.length === 0 && groups.length > 0, error: "ios-simulator-owner-identity-unverified", missing: ["exactly one matching host simulator"], matchCount: matches.length, inventory };
    }
    const hostName = field(matches[0], "name");
    const hostUdid = field(matches[0], "udid");
    if (hostName !== simulatorName || !hostName || !hostUdid) {
        return { ok: false as const, error: "ios-simulator-owner-identity-mismatch", missing: ["matching owner-prefixed host simulator name and UDID"], hostName, hostUdid, inventory };
    }
    return { ok: true as const, target: hostUdid, simulatorName: hostName, state: field(matches[0], "state"), inventory };
}
