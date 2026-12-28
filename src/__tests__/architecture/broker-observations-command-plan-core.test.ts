import { describe, expect, it } from "vitest";
import { createAndroidPreviewPortAllocation, createLifecyclePreview } from "@ccc/device-lab/device-lab/application/broker-observation-command-plan.js";
import { hyperVPreviewConflicts, type LifecyclePreviewRequest } from "@ccc/device-lab/device-lab/domain/broker-observation-command-plan.js";
import type { LifecyclePreviewPorts } from "@ccc/device-lab/device-lab/ports/broker-observation.js";

type Allocation = { ok: true; port: number } | { ok: false; error: string };
function fixture(devices: unknown[] = []) {
    const trace: string[] = [];
    type Capability = { readonly token: string } | { error: string; missing: string[] };
    type Ports = LifecyclePreviewPorts<LifecyclePreviewRequest, object, Capability, Allocation>;
    const ports: { -readonly [Key in keyof Ports]: Ports[Key] } = {
        read: () => { trace.push("read"); return devices; },
        hyperV: parsed => parsed.backend === "windows-vm" || parsed.backend === "linux-vm",
        validIncarnation: () => true, incarnation: () => "current", conflicts: () => [],
        androidPort: () => { trace.push("allocate"); return { ok: true, port: 5554 }; },
        createDefinition: (_owner, parsed) => { trace.push("define:" + parsed.create?.port); return { id: parsed.deviceId }; },
        assertWritable: produce => { trace.push("capacity"); produce(); },
        createPlan: () => { trace.push("create-plan"); return { token: "create" }; },
        existingPlan: () => { trace.push("existing-plan"); return { token: "existing" }; },
        attachmentMatches: () => { trace.push("attachment"); return true; },
    };
    const run = (extra: Partial<LifecyclePreviewRequest> = {}, context: object | undefined = {}) => createLifecyclePreview(ports)("owner", {
        backend: "android-emulator", stateKey: "android", command: "device_create", deviceId: "device", force: false, dryRun: true, create: { name: "device" }, ...extra,
    }, context);
    return { trace, ports, run };
}

describe("complete inward lifecycle preview", () => {
    it("allocates without reservation and checks capacity before preparing an opaque effect", async () => {
        const f = fixture(); expect((await f.run()).kind).toBe("create");
        expect(f.trace).toEqual(["read", "allocate", "define:5554", "capacity", "create-plan"]);
    });
    it("withholds later observations after allocation or capacity failure", async () => {
        const f = fixture(); f.ports.androidPort = () => ({ ok: false, error: "conflict" }); expect((await f.run()).kind).toBe("allocation-failed"); expect(f.trace).toEqual(["read"]);
        const g = fixture(); const sentinel = {}; g.ports.assertWritable = () => { throw sentinel; };
        expect(await g.run()).toEqual({ kind: "state-failed", error: sentinel }); expect(g.trace).not.toContain("create-plan");
    });
    it("passes the observed record to native preparation without applying a public projection", async () => {
        const device = { id: "device", status: "before" }; const f = fixture([device]);
        f.ports.existingPlan = (_owner, _parsed, value) => { expect(value).toBe(device); expect(device.status).toBe("before"); return { token: "existing" }; };
        expect((await f.run({ command: "device_status" })).kind).toBe("existing");
    });
    it("preserves opaque Hyper-V preparation and defers it without a native context", async () => {
        const f = fixture(); const result = await f.run({ backend: "linux-vm", stateKey: "linux-vm" }); expect(result.kind).toBe("create");
        if (result.kind !== "create") throw new Error("unexpected refusal");
        expect(result.value.providerPlan).toEqual({ token: "create" });
        const g = fixture(); const deferred = await createLifecyclePreview(g.ports)("owner", { backend: "android-emulator", stateKey: "android", command: "device_create", deviceId: "device", force: false, dryRun: true, create: { name: "device" } }, undefined); if (deferred.kind !== "create") throw new Error("unexpected refusal");
        expect(deferred.value.providerPlan).toBeNull(); expect(deferred.value.providerAvailable).toBe(false); expect(g.trace).not.toContain("create-plan");
    });
    it("preserves native missing-provider evidence inside a successful plan", async () => {
        const f = fixture([{ id: "device" }]); const evidence = { error: "missing-provider-metadata", missing: ["udid"] };
        f.ports.existingPlan = () => evidence; const result = await f.run({ backend: "ios-simulator", stateKey: "ios", command: "device_stop" });
        if (result.kind !== "existing") throw new Error("unexpected refusal"); expect(result.value.providerPlan).toBe(evidence);
    });
    it.each(["windows-vm", "linux-vm"])("selects an existing %s mutation with deviceId alone", async backend => {
        const device = { id: "device", incarnationId: "private-generation" };
        const f = fixture([device]);
        f.ports.existingPlan = (_owner, parsed, observed) => {
            f.trace.push("existing-plan");
            expect(parsed.deviceId).toBe("device");
            expect(observed).toBe(device);
            return { token: "existing" };
        };
        expect((await f.run({ backend, command: "device_stop" })).kind).toBe("existing");
        expect(f.trace).toEqual(["read", "existing-plan"]);
    });
    it("refuses creation identity collisions and keeps effect-free missing-delete behavior", async () => {
        const f = fixture([{ id: "device" }]); expect((await f.run()).kind).toBe("already-exists");
        for (const backend of ["windows-vm", "linux-vm"]) {
            expect((await f.run({ backend })).kind).toBe("already-exists");
            expect((await f.run({ backend, force: true })).kind).toBe("already-exists");
        }
        expect(f.trace).not.toContain("create-plan");
        const g = fixture(); expect((await g.run({ backend: "linux-vm", command: "device_delete" })).kind).toBe("missing-delete"); expect((await g.run({ command: "device_status" })).kind).toBe("not-found");
    });
    it("checks physical attachment before the record-status refusal", async () => {
        const f = fixture([{ id: "device", status: "detached" }]); expect((await f.run({ backend: "android-device", stateKey: "android-device", command: "device_start" })).kind).toBe("not-attached"); expect(f.trace).toEqual(["read", "attachment"]);
    });
});

describe("shared deterministic Android preview allocation", () => {
    it("rejects invalid requests before reading state and picks the deterministic next free slot", async () => {
        const trace: string[] = []; const used = new Set([5554]);
        const allocate = createAndroidPreviewPortAllocation({ valid: (port: unknown): port is number => typeof port === "number" && port % 2 === 0,
            allocated: () => { trace.push("read"); return used; }, inventoryError: () => "unavailable", seed: () => 0 }, 5554, 5558);
        const parsed = { backend: "android-emulator", stateKey: "android", command: "device_create", deviceId: "device", force: false, dryRun: true, create: { port: 1 } };
        expect(allocate("owner", parsed, [])).toEqual({ kind: "invalid" }); expect(trace).toEqual([]);
        expect(allocate("owner", { ...parsed, create: {} }, [5556])).toEqual({ kind: "allocated", port: 5558 }); expect(used.has(5556)).toBe(true);
        expect(allocate("owner", { ...parsed, create: { port: 5554 } }, [])).toEqual({ kind: "conflict", port: 5554 });
    });
    it("keeps exact ordered Hyper-V configuration comparisons", async () => {
        const parsed = { backend: "linux-vm", stateKey: "linux-vm", command: "device_create", deviceId: "device", force: false, dryRun: true, create: { baseImageSha256: "ABC", sourceImage: "source" } };
        expect(hyperVPreviewConflicts({}, parsed, () => ({ generation: 2 }))).toEqual(["name", "profile", "memoryMb", "cpus", "networking", "generation", "baseImageSha256", "sourceImage"]);
    });
});
