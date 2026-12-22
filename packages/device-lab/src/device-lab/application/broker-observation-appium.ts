import type { MetadataDeviceRequest } from "../domain/broker-observation.js";
import type { AppiumObservationPorts } from "../ports/broker-observation.js";

export function createAppiumObservations(ports: AppiumObservationPorts) {
    function status(ownerId: string, parsed: MetadataDeviceRequest) {
        let devices: unknown[];
        try { devices = ports.read(ownerId, parsed.stateKey); }
        catch (error) { return { kind: "read-failed" as const, error }; }
        const device = devices.find(candidate => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
        if (!device) return { kind: "not-found" as const };
        const appium = device && typeof device === "object" ? (device as { appium?: unknown }).appium ?? null : null;
        const facts = { ownerId, backend: parsed.backend, stateKey: parsed.stateKey, deviceId: parsed.deviceId };
        // Only the broker that started Appium can recognise it behind a launcher. Stored, a later broker can too.
        const processIdentity = ports.currentProgram(appium);
        if (!processIdentity) return { kind: "observed" as const, value: { ...facts, device, appium } };
        const updated = { ...(appium as Record<string, unknown>), processIdentity };
        let stored: ReturnType<typeof ports.publish>;
        try { stored = ports.publish(ownerId, parsed.stateKey, parsed.deviceId, appium, updated); }
        catch (error) { return { kind: "read-failed" as const, error }; }
        const observed = stored.matched ? { device: stored.device, appium: updated } : { device, appium };
        return { kind: "observed" as const, value: { ...facts, ...observed } };
    }
    function list(ownerId: string, parsed: Pick<MetadataDeviceRequest, "backend" | "stateKey">) {
        let devices: unknown[];
        try { devices = ports.read(ownerId, parsed.stateKey); }
        catch (error) { return { kind: "read-failed" as const, error }; }
        const sessions = devices.filter(device => device && typeof device === "object").map(device => {
            const record = device as Record<string, unknown>;
            return { deviceId: record.id, status: record.status ?? null, appium: record.appium ?? null };
        }).filter(session => typeof session.deviceId === "string");
        return { kind: "observed" as const, value: { ownerId, backend: parsed.backend, stateKey: parsed.stateKey, sessions } };
    }
    return { status, list };
}
