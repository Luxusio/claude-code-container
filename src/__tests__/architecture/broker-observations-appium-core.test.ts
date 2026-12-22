import { describe, expect, it } from "vitest";
import { createAppiumObservations } from "@ccc/device-lab/device-lab/application/broker-observation-appium.js";

const request = { backend: "android-emulator", stateKey: "android", deviceId: "owned" };
const unchanged = { currentProgram: () => null, publish: () => { throw new Error("nothing to store"); } };
describe("broker Appium metadata observation", () => {
    it("returns the exact matching record and metadata without live queries", () => {
        const appium = { serverUrl: "synthetic", sessionId: "id" }; const device = { id: "owned", appium };
        const observe = createAppiumObservations({ ...unchanged, read: (owner, key) => { expect([owner, key]).toEqual(["owner", "android"]); return [{ id: "other" }, device]; } });
        const result = observe.status("owner", request); expect(result.kind).toBe("observed");
        if (result.kind === "observed") { expect(result.value.device).toBe(device); expect(result.value.appium).toBe(appium); }
    });
    it.each([false, 0, "", null, undefined])("preserves non-nullish appium value %j", appium => {
        const observe = createAppiumObservations({ ...unchanged, read: () => [{ id: "owned", appium }] });
        const result = observe.status("owner", request);
        if (result.kind !== "observed") throw new Error("missing record"); expect(result.value.appium).toBe(appium ?? null);
    });
    it.each([true, false])("stores the program a launcher has run, if the runtime is still the same: %s", matched => {
        const appium = { runtimeId: "runtime", processIdentity: "launcher" };
        const device = { id: "owned", appium };
        const observe = createAppiumObservations({
            read: () => [device],
            currentProgram: () => "program",
            publish: (_owner, _state, _id, expected, replacement) => {
                expect(expected).toBe(appium);
                return matched ? { matched, device: { ...device, appium: replacement } } : { matched, device: null };
            },
        });
        const stored = { runtimeId: "runtime", processIdentity: matched ? "program" : "launcher" };
        expect(observe.status("owner", request)).toMatchObject({ kind: "observed", value: { appium: stored, device: { appium: stored } } });
    });
    it("lists idle records and filters invalid ids", () => {
        const invalid = { id: 1, status: 0, appium: false };
        const array = Object.assign([], { id: "array", status: "", appium: false });
        const observe = createAppiumObservations({ ...unchanged, read: () => [invalid, { id: "idle" }, array, null, 2] });
        expect(observe.list("owner", request)).toEqual({ kind: "observed", value: { ownerId: "owner", backend: "android-emulator", stateKey: "android", sessions: [
            { deviceId: "idle", status: null, appium: null }, { deviceId: "array", status: "", appium: false },
        ] } });
    });
    it("reports owner read failures", () => {
        const sentinel = {}; const failed = createAppiumObservations({ ...unchanged, read: () => { throw sentinel; } });
        expect(failed.status("owner", request)).toEqual({ kind: "read-failed", error: sentinel });
    });
    it("distinguishes missing device from present idle metadata", () => {
        const observe = createAppiumObservations({ ...unchanged, read: () => [] }); expect(observe.status("owner", request)).toEqual({ kind: "not-found" });
        expect(observe.list("owner", request)).toMatchObject({ kind: "observed", value: { sessions: [] } });
    });
});
