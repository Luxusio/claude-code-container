import childProcess, { ChildProcess } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileSymlinkOrSkip } from "./helpers/file-symlink-fixture.js";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "fs";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ownerId } from "@ccc/device-lab/providers/context.mjs";
import { cleanupFakeMacosMcpContext, createFakeMacosMcpContext, type FakeMacosMcpContext } from "./helpers/fake-macos-mcp-fixture.js";
import { handleMacosTool, listMacosDevices } from "@ccc/device-lab/providers/backends/macos-vm.mjs";
import { noteCreation } from "@ccc/device-lab/providers/adapters/state/unfinished-creations.mjs";
import { withOwnerDeviceOperation } from "@ccc/device-lab/providers/state/device-store.mjs";
import { updateMacosDevice, writeMacosDevices } from "@ccc/device-lab/providers/state/macos-state.mjs";
import { readProcessIdentity, readProcessIdentityAsync } from "@ccc/device-lab/providers/state/process-identity.mjs";
import { cleanupDeviceLabMcpTestContext, createDeviceLabMcpTestContext, expectedDeviceLabMcpOwnerBasis, type DeviceLabMcpTestContext } from "./helpers/device-lab-mcp-fixture.js";
import { nodeProviderFixturePreloadSource } from "./helpers/node-provider-fixture.js";
import { createHash } from "node:crypto";

const snapshotContention = vi.hoisted(() => ({ paused: undefined as (() => void) | undefined }));

vi.mock("node:timers/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:timers/promises")>();
    return {
        ...actual,
        setTimeout: (...args: Parameters<typeof actual.setTimeout>) => {
            if (args[0] === 10) snapshotContention.paused?.();
            return actual.setTimeout(...args);
        },
    };
});

function createdMacosDeviceId(result: Awaited<ReturnType<typeof handleMacosTool>>): string {
    expect(result?.isError, result?.content?.[0]?.text).not.toBe(true);
    const value = JSON.parse((result?.content as Array<{ text?: string }>)[0].text || "{}");
    expect(typeof value.device?.id).toBe("string");
    return value.device.id;
}

describe("macOS VM backend with fake Tart provider", () => {
    let context: FakeMacosMcpContext;
    let logPath: string;
    let homeDir: string;

    beforeAll(() => {
        context = createFakeMacosMcpContext();
        logPath = context.logPath;
        homeDir = context.homeDir;
    });

    afterAll(() => {
        cleanupFakeMacosMcpContext(context);
    });

    it("keeps synchronous and asynchronous process identities native under the fake Darwin provider", async () => {
        expect(process.platform).toBe("darwin");
        const synchronous = readProcessIdentity(process.pid);
        const asynchronous = await readProcessIdentityAsync(process.pid);
        expect(synchronous).not.toBeNull();
        expect(asynchronous).not.toBeNull();
        expect(synchronous).toMatchObject({ pid: process.pid });
        expect(asynchronous).toEqual(synchronous);
    });

    it("lists empty and identity-only owner records without probing native providers", () => {
        const record = { id: "identity-only", name: "Metadata Only", status: "stopped", provider: "tart" };
        const originalSpawn = childProcess.spawnSync;
        let probeAttempted = false;
        const refuseProbe: typeof childProcess.spawnSync = () => {
            probeAttempted = true;
            throw new Error("unexpected provider probe");
        };
        try {
            childProcess.spawnSync = refuseProbe;
            syncBuiltinESMExports();
            expect(listMacosDevices()).toEqual([]);
            childProcess.spawnSync = originalSpawn;
            syncBuiltinESMExports();
            writeMacosDevices([record]);
            childProcess.spawnSync = refuseProbe;
            syncBuiltinESMExports();
            expect(listMacosDevices({ identityOnly: true })).toEqual([record]);
            expect(probeAttempted).toBe(false);
        } finally {
            childProcess.spawnSync = originalSpawn;
            syncBuiltinESMExports();
            writeMacosDevices([]);
        }
    });

    function macosStatePath() {
        const ownersRoot = join(homeDir, ".ccc", "devices", "owners");
        return join(ownersRoot, readdirSync(ownersRoot)[0], "macos", "devices.json");
    }

    it("refuses a public forced snapshot when recorder identity is missing and retains the completed provider stop", async () => {
        const deviceId = createdMacosDeviceId(await handleMacosTool("device_create", {
            backend: "macos-vm", name: "Unsettled Snapshot Recorder", provider: "tart",
        }));
        const recording = { runtimeId: "unsettled-recorder", pid: 999999, active: true, remotePath: "/tmp/private-recorder.mov" };
        const restoreRecovery = { candidateProviderInstance: `ccc-${ownerId()}-retained-restore-candidate`, phase: "prepared" };
        updateMacosDevice(deviceId, device => ({ ...device, status: "running", runtime: { providerPid: 999998 },
            bootReady: true, recording, restoreRecovery }));
        const before = readFileSync(logPath, { encoding: "utf8", flag: "a+" });
        try {
            const result = await handleMacosTool("device_snapshot_create", { deviceId, snapshotName: "After Recording", force: true });
            expect(result?.isError).toBe(true);
            expect(JSON.parse((result?.content as Array<{ text: string }>)[0].text)).toMatchObject({
                error: "macos-recording-cleanup-incomplete", reason: "runtime-process-identity-missing",
            });
            const state = JSON.parse(readFileSync(macosStatePath(), "utf8")) as { devices: Array<Record<string, unknown>> };
            const saved = state.devices.find(device => device.id === deviceId);
            expect(saved).toMatchObject({ status: "stopped", runtime: null, bootReady: false, recording, restoreRecovery });
            expect(saved).not.toHaveProperty("lifecycle");
            const effects = readFileSync(logPath, "utf8").slice(before.length);
            expect(effects).toContain("tart stop ");
            expect(effects).not.toContain("tart clone ");
            expect(effects).not.toContain("tart delete ");
        } finally {
            updateMacosDevice(deviceId, device => ({ ...device, recording: null, restoreRecovery: null }));
            await handleMacosTool("device_delete", { deviceId, force: true });
        }
    });

    it("checks recorder settlement before cloning an already-stopped owned source", async () => {
        const deviceId = createdMacosDeviceId(await handleMacosTool("device_create", {
            backend: "macos-vm", name: "Stopped Clone Recorder", provider: "tart",
        }));
        const recording = { runtimeId: "stopped-recorder", pid: 999999, active: false };
        updateMacosDevice(deviceId, device => ({ ...device, recording }));
        const before = readFileSync(logPath, { encoding: "utf8", flag: "a+" });
        let unexpectedCopy: string | undefined;
        try {
            const result = await handleMacosTool("device_base_image_clone", { sourceDeviceId: deviceId, name: "Refused Recorder Copy" });
            if (!result?.isError) unexpectedCopy = JSON.parse((result?.content as Array<{ text: string }>)[0].text).device.id;
            expect(result?.isError).toBe(true);
            expect(JSON.parse((result?.content as Array<{ text: string }>)[0].text)).toMatchObject({
                error: "macos-recording-cleanup-incomplete", reason: "runtime-process-identity-missing",
            });
            const state = JSON.parse(readFileSync(macosStatePath(), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(state.devices.find(device => device.id === deviceId)).toMatchObject({ status: "stopped", recording });
            expect(state.devices.some(device => device.name === "Refused Recorder Copy")).toBe(false);
            expect(readFileSync(logPath, "utf8").slice(before.length)).not.toMatch(/tart (?:clone|delete|stop) /);
        } finally {
            if (unexpectedCopy) await handleMacosTool("device_delete", { deviceId: unexpectedCopy });
            updateMacosDevice(deviceId, device => ({ ...device, recording: null }));
            await handleMacosTool("device_delete", { deviceId });
        }
    });

    it("runs the public image and snapshot journey through the real stdio server", { timeout: process.platform === "win32" ? 120000 : 30000 }, async () => {
        let wire: DeviceLabMcpTestContext | undefined;
        let wireLog = "";
        const env: Record<string, string> = {};
        try {
            wire = await createDeviceLabMcpTestContext({ env, setupHome: privateHome => {
                const binDir = join(privateHome, "bin");
                const tart = join(binDir, "tart");
                writeFileSync(tart, readFileSync(join(context.binDir, "tart"), "utf8"));
                chmodSync(tart, 0o755);
                wireLog = join(privateHome, "fake-tart.log");
                writeFileSync(wireLog, "");
                const preload = join(privateHome, "macos-native-fixture.cjs");
                // Model Tart's supported host observation, while retaining actual Node subprocesses.
                writeFileSync(preload, nodeProviderFixturePreloadSource(binDir)
                    + "Object.defineProperty(process, 'platform', {value:'darwin'});\n");
                env.NODE_OPTIONS = `--require=${JSON.stringify(join(privateHome, "isolate-broker-auth.cjs"))} --require=${JSON.stringify(preload)}`;
                env.FAKE_TART_LOG = wireLog;
            } });
            const ownerId = createHash("sha256").update(expectedDeviceLabMcpOwnerBasis(process.cwd())).digest("hex").slice(0, 16);
            const statePath = join(wire.homeDir, ".ccc/devices/owners", ownerId, "macos", "devices.json");
            type Device = { deviceId: string; ownerId: string; providerInstance: string };
            const imageResult = await wire.client.callTool({ name: "create_macos_vm", arguments: {
                name: "Wire Image", image: "ghcr.io/example/macos-base:latest", provider: "tart",
            } });
            expect(imageResult.isError).not.toBe(true);
            const image = JSON.parse((imageResult.content as Array<{ text: string }>)[0].text) as { device: Device };
            expect(image).toMatchObject({ operation: "base-image-create", device: {
                deviceId: image.device.deviceId, ownerId, provider: "tart", providerResourceManaged: true, status: "stopped",
            } });
            const cloneResult = await wire.client.callTool({ name: "create_macos_vm", arguments: {
                name: "Wire Copy", sourceDeviceId: image.device.deviceId,
            } });
            expect(cloneResult.isError).not.toBe(true);
            const clone = JSON.parse((cloneResult.content as Array<{ text: string }>)[0].text) as { device: Device };
            expect(clone).toMatchObject({ operation: "base-image-clone", device: {
                deviceId: clone.device.deviceId, ownerId, provider: "tart", providerResourceManaged: true, status: "stopped",
                clonedFrom: { deviceId: image.device.deviceId, providerInstance: image.device.providerInstance },
            } });
            const snapshotResult = await wire.client.callTool({ name: "snapshot", arguments: {
                action: "create", deviceId: clone.device.deviceId, snapshotName: "Wire Snapshot",
            } });
            expect(snapshotResult.isError).not.toBe(true);
            const snapshot = JSON.parse((snapshotResult.content as Array<{ text: string }>)[0].text) as {
                snapshot: { id: string; name: string; providerInstance: string };
            };
            expect(snapshot).toMatchObject({ device: { deviceId: clone.device.deviceId, ownerId, status: "stopped" },
                snapshot: { id: "snapshot-wire-snapshot", name: "Wire Snapshot", provider: "tart" } });
            type StoredDevice = { id: string; ownerId: string; providerInstance: string; lifecycle?: unknown; snapshots?: unknown[] };
            const createdState = JSON.parse(readFileSync(statePath, "utf8")) as { devices: StoredDevice[] };
            expect(createdState.devices.find(device => device.id === clone.device.deviceId)).toMatchObject({
                ownerId, providerInstance: clone.device.providerInstance, snapshots: [snapshot.snapshot],
            });
            expect(createdState.devices.find(device => device.id === image.device.deviceId)).not.toHaveProperty("lifecycle");

            const beforeList = readFileSync(statePath, "utf8"), beforeListLog = readFileSync(wireLog, "utf8");
            const listResult = await wire.client.callTool({ name: "snapshot", arguments: { action: "list", deviceId: clone.device.deviceId } });
            expect(listResult.isError).toBe(true);
            expect(JSON.parse((listResult.content as Array<{ text: string }>)[0].text)).toMatchObject({
                ok: false, error: "device-tool-unsupported", deviceId: clone.device.deviceId, backend: "macos-vm",
            });
            expect(readFileSync(statePath, "utf8")).toBe(beforeList);
            expect(readFileSync(wireLog, "utf8")).toBe(beforeListLog);

            const restoreResult = await wire.client.callTool({ name: "snapshot", arguments: {
                action: "restore", deviceId: clone.device.deviceId, snapshotId: snapshot.snapshot.id, confirmDestructive: true,
            } });
            expect(restoreResult.isError).not.toBe(true);
            expect(JSON.parse((restoreResult.content as Array<{ text: string }>)[0].text)).toMatchObject({
                device: { deviceId: clone.device.deviceId, ownerId, status: "stopped", restoreRecovery: null,
                    restoredFrom: { id: snapshot.snapshot.id, name: "Wire Snapshot", providerInstance: snapshot.snapshot.providerInstance } },
            });
            const deleteResult = await wire.client.callTool({ name: "snapshot", arguments: {
                action: "delete", deviceId: clone.device.deviceId, snapshotName: "Wire Snapshot", confirmDestructive: true,
            } });
            expect(deleteResult.isError).not.toBe(true);
            expect(JSON.parse((deleteResult.content as Array<{ text: string }>)[0].text)).toMatchObject({
                deleted: snapshot.snapshot.id, device: { deviceId: clone.device.deviceId, ownerId, snapshots: [] },
            });
            const finalState = JSON.parse(readFileSync(statePath, "utf8")) as { devices: StoredDevice[] };
            expect(finalState.devices.map(device => device.id).sort()).toEqual([clone.device.deviceId, image.device.deviceId].sort());
            expect(finalState.devices.find(device => device.id === clone.device.deviceId)).toMatchObject({
                ownerId, providerInstance: clone.device.providerInstance, status: "stopped", snapshots: [], restoreRecovery: null,
            });
            expect(finalState.devices.every(device => !device.lifecycle)).toBe(true);
            const log = readFileSync(wireLog, "utf8");
            expect(log).toContain(`tart clone ghcr.io/example/macos-base:latest ${image.device.providerInstance}\n`);
            expect(log).toContain(`tart clone ${image.device.providerInstance} ${clone.device.providerInstance}\n`);
            expect(log).toContain(`tart clone ${clone.device.providerInstance} ${snapshot.snapshot.providerInstance}\n`);
            const candidatePrefix = `tart clone ${snapshot.snapshot.providerInstance} `;
            const candidate = log.split("\n").find(line => line.startsWith(candidatePrefix))?.slice(candidatePrefix.length);
            expect(candidate).toContain(`${clone.device.providerInstance}-restore-${snapshot.snapshot.id}-`);
            expect(log).toContain(`tart delete ${clone.device.providerInstance}\n`);
            expect(log).toContain(`tart clone ${candidate} ${clone.device.providerInstance}\n`);
            expect(log).toContain(`tart delete ${candidate}\n`);
            expect(log).toContain(`tart delete ${snapshot.snapshot.providerInstance}\n`);
            expect(log).not.toContain(`tart delete ${image.device.providerInstance}\n`);
        } finally {
            await cleanupDeviceLabMcpTestContext(wire);
        }
    });

    function armMacosReplacement(command: string, deviceId: string) {
        const statePath = macosStatePath();
        const state = JSON.parse(readFileSync(statePath, "utf-8")) as { devices: Array<Record<string, unknown>> };
        const original = state.devices.find((device) => device.id === deviceId);
        if (!original) throw new Error(`Missing macOS test device: ${deviceId}`);
        const successor = {
            ...original,
            status: "running",
            provider: "tart",
            providerInstance: `${String(original.providerInstance)}-successor`,
            runtime: { runtimeId: "successor-runtime", providerPid: 999999 },
            lifecycle: { runtimeId: "successor-lifecycle", operation: "start", claimedAt: new Date().toISOString() },
            successorMarker: command,
        };
        const replacementPath = join(homeDir, `macos-${command}-replacement.json`);
        writeFileSync(replacementPath, JSON.stringify({
            devices: state.devices.map((device) => device.id === deviceId ? successor : device),
        }));
        process.env.FAKE_TART_REPLACE_ON = command;
        process.env.FAKE_TART_REPLACEMENT_STATE = replacementPath;
        process.env.FAKE_TART_TARGET_STATE = statePath;
        return { statePath, successor };
    }

    function disarmMacosReplacement() {
        delete process.env.FAKE_TART_REPLACE_ON;
        delete process.env.FAKE_TART_REPLACEMENT_STATE;
        delete process.env.FAKE_TART_TARGET_STATE;
    }

    it("reports missing macOS snapshot targets as device errors instead of unknown tools", async () => {
        for (const tool of ["device_snapshot_create", "device_snapshot_restore", "device_snapshot_delete"]) {
            const result = await handleMacosTool(tool, {
                deviceId: "missing-macos-device",
                snapshotName: "missing-snapshot",
            });
            expect(result?.isError).toBe(true);
            expect((result?.content as Array<{ text?: string }>)[0].text).toContain("Unknown macOS device: missing-macos-device");
        }
    });

    it("recovers stale lifecycle claims before accepting a new mutation", async () => {

        const created = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Stale Lifecycle",
            provider: "tart",
        });
        const deviceId = createdMacosDeviceId(created);
        expect(created?.isError).not.toBe(true);
        updateMacosDevice(deviceId, (device) => ({
            ...device,
            status: "starting",
            lifecycle: {
                runtimeId: "interrupted-start",
                operation: "start",
                claimedAt: "2020-01-01T00:00:00.000Z",
                previousStatus: "stopped",
            },
        }));

        const logBefore = readFileSync(logPath, { encoding: "utf-8", flag: "a+" });
        process.env.FAKE_TART_LIST = JSON.stringify([{ Name: `ccc-${ownerId()}-${deviceId}`, State: "stopped", Running: false }]);
        let started: Awaited<ReturnType<typeof handleMacosTool>>;
        try { started = await handleMacosTool("device_start", { deviceId }); } finally { delete process.env.FAKE_TART_LIST; }
        expect(started?.isError, (started?.content as Array<{ text?: string }>)[0]?.text).not.toBe(true);
        const persisted = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as {
            devices: Array<{ id: string; lifecycle?: unknown; status: string; lastLifecycleRecovery?: { runtimeId: string } }>;
        };
        expect(persisted.devices.find((device) => device.id === deviceId)).toEqual(expect.objectContaining({
            status: "running",
            lastLifecycleRecovery: expect.objectContaining({ runtimeId: "interrupted-start" }),
        }));
        expect(persisted.devices.find((device) => device.id === deviceId)?.lifecycle).toBeUndefined();
        const newLog = readFileSync(logPath, "utf-8").slice(logBefore.length);
        expect(newLog).not.toContain("tart stop ccc-");
        expect(newLog).toMatch(/tart run (?:--with-softnet )?ccc-/);

        expect((await handleMacosTool("device_stop", { deviceId }))?.isError).not.toBe(true);
        const operations = join(macosStatePath(), "..", "operations");
        noteCreation(operations, deviceId, { name: "ccc-kept", nameWasFree: true });
        expect((await handleMacosTool("device_delete", { deviceId }))?.isError).not.toBe(true);
        expect(readdirSync(operations).filter(name => name.endsWith(".creating.json"))).toEqual([]);
        writeFileSync(logPath, "");
    });

    it("deletes a Tart clone target after the clone command times out", async () => {
        const tartPath = join(context.binDir, "tart");
        const originalTart = readFileSync(tartPath, "utf-8");
        const resources = join(homeDir, "timeout-clone-resources");
        mkdirSync(resources);
        writeFileSync(tartPath, `#!${process.execPath}\n`
            + `const fs = require("fs");\n`
            + `const path = require("path");\n`
            + `const args = process.argv.slice(2);\n`
            + `fs.appendFileSync(process.env.FAKE_TART_LOG, "tart " + args.join(" ") + "\\n");\n`
            + `const resource = (name) => path.join(process.env.FAKE_TART_TIMEOUT_RESOURCE_DIR, encodeURIComponent(name));\n`
            + `if (args[0] === "run" && args[1] === "--help") process.exit(0);\n`
            + `if (args[0] === "clone") { fs.writeFileSync(resource(args[2]), "partial"); const deadline = Date.now() + 10000; while (Date.now() < deadline) {} }\n`
            + `if (args[0] === "delete") { fs.rmSync(resource(args[1]), {force:true}); process.exit(0); }\n`
            + `process.exit(0);\n`);
        chmodSync(tartPath, 0o755);
        process.env.FAKE_TART_TIMEOUT_RESOURCE_DIR = resources;
        process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS = "50";
        process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS = "1000";
        try {
            const result = await handleMacosTool("device_base_image_create", {
                backend: "macos-vm",
                name: "Timeout Clone",
                sourceImage: "ghcr.io/example/macos:latest",
                provider: "tart",
            });
            expect(result?.isError).toBe(true);
            expect((result?.content as Array<{ text?: string }>)[0].text).toContain("macos-tart-clone-failed");
            expect(readdirSync(resources)).toEqual([]);
            expect(readFileSync(logPath, "utf-8")).toContain("tart delete ccc-");
        } finally {
            writeFileSync(tartPath, originalTart);
            chmodSync(tartPath, 0o755);
            delete process.env.FAKE_TART_TIMEOUT_RESOURCE_DIR;
            delete process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS;
            delete process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS;
            writeFileSync(logPath, "");
        }
    });

    it.each([false, true])("preserves the restore candidate after activation timeout, cleanup failure=%s", async (cleanupFails) => {
        const tartPath = join(context.binDir, "tart");
        const originalTart = readFileSync(tartPath, "utf-8");
        const oldCloneTimeout = process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS;
        const oldDeleteTimeout = process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS;
        let deviceId: string | undefined;
        const resourceDir = join(homeDir, `restore-timeout-${cleanupFails}-resources`);
        mkdirSync(resourceDir);
        try {
            const created = await handleMacosTool("device_create", {
                backend: "macos-vm", name: "Restore Timeout", provider: "tart",
            });
            deviceId = createdMacosDeviceId(created);
            expect(created?.isError).not.toBe(true);
            const primary = (JSON.parse((created?.content as Array<{ text: string }>)[0].text) as {
                device: { providerInstance: string };
            }).device.providerInstance;
            const resource = (name: string) => join(resourceDir, encodeURIComponent(name));
            writeFileSync(resource(primary), "snapshot bytes");
            writeFileSync(tartPath, `#!${process.execPath}\n`
                + `const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2);\n`
                + `const primary = ${JSON.stringify(primary)}, cleanupFails = ${cleanupFails};\n`
                + `const resource = name => path.join(${JSON.stringify(resourceDir)}, encodeURIComponent(name));\n`
                + `fs.appendFileSync(process.env.FAKE_TART_LOG, "tart " + args.join(" ") + "\\n");\n`
                + `if (args[0] === "run" && args[1] === "--help") process.exit(0);\n`
                + `if (args[0] === "clone") {\n`
                + `  if (!fs.existsSync(resource(args[1])) || fs.existsSync(resource(args[2]))) process.exit(7);\n`
                + `  if (args[1].startsWith(primary + "-restore-") && args[2] === primary) {\n`
                + `    fs.writeFileSync(resource(primary), "partial activation");\n`
                + `    console.error("activation timeout witness"); setTimeout(() => {}, 10000);\n`
                + `  } else { fs.copyFileSync(resource(args[1]), resource(args[2])); process.exit(0); }\n`
                + `} else if (args[0] === "delete") {\n`
                + `  if (args[1] === primary && fs.existsSync(resource(primary)) && fs.readFileSync(resource(primary), "utf8") === "partial activation") {\n`
                + `    if (cleanupFails) { console.error("timeout cleanup denied"); process.exit(9); }\n`
                + `    fs.rmSync(resource(primary)); console.log("primary cleanup complete"); process.exit(0);\n`
                + `  }\n`
                + `  fs.rmSync(resource(args[1]), {force:true}); process.exit(0);\n`
                + `} else process.exit(0);\n`);
            chmodSync(tartPath, 0o755);
            process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS = "1000";
            process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS = "1000";
            const snapshotResult = await handleMacosTool("device_snapshot_create", {
                deviceId, snapshotName: "Before Timeout",
            });
            expect(snapshotResult?.isError).not.toBe(true);
            const snapshot = (JSON.parse((snapshotResult?.content as Array<{ text: string }>)[0].text) as {
                snapshot: { id: string; providerInstance: string };
            }).snapshot;
            writeFileSync(resource(primary), "changed primary");

            const restored = await handleMacosTool("device_snapshot_restore", {
                deviceId, snapshotId: snapshot.id,
            });
            expect(restored?.isError).toBe(true);
            const state = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as {
                devices: Array<{ id: string; status: string; lifecycle?: unknown; restoreRecovery: {
                    candidateProviderInstance: string; snapshotId: string; snapshotName: string; phase: string; error: string;
                } }>;
            };
            const saved = state.devices.find(device => device.id === deviceId);
            expect(saved?.status).toBe("stopped");
            expect(saved?.lifecycle).toBeUndefined();
            expect(saved?.restoreRecovery).toEqual(expect.objectContaining({
                snapshotId: snapshot.id, snapshotName: "Before Timeout", phase: "prepared",
                error: "activation timeout witness\n",
            }));
            const candidate = saved!.restoreRecovery.candidateProviderInstance;
            expect(candidate.startsWith(`${primary}-restore-${snapshot.id}-`)).toBe(true);
            expect(readFileSync(resource(candidate), "utf-8")).toBe("snapshot bytes");
            expect(readFileSync(resource(snapshot.providerInstance), "utf-8")).toBe("snapshot bytes");
            expect(existsSync(resource(primary))).toBe(cleanupFails);
            if (cleanupFails) expect(readFileSync(resource(primary), "utf-8")).toBe("partial activation");
            const text = (restored?.content as Array<{ text: string }>)[0].text;
            const suffix = `. Restore candidate preserved: ${candidate}`;
            expect(text.endsWith(suffix)).toBe(true);
            expect(JSON.parse(text.slice(0, -suffix.length))).toEqual({
                ok: false, error: "macos-tart-clone-failed", target: primary, timedOut: true,
                command: { status: null, signal: "SIGTERM", detail: "activation timeout witness\n" },
                cleanup: { ok: !cleanupFails, status: cleanupFails ? 9 : 0, signal: null,
                    detail: cleanupFails ? "timeout cleanup denied\n" : "primary cleanup complete\n" },
            });
        } finally {
            // The synchronous provider calls have joined their allocated children.
            writeFileSync(tartPath, originalTart);
            chmodSync(tartPath, 0o755);
            if (oldCloneTimeout === undefined) delete process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS;
            else process.env.CCC_MACOS_VM_CLONE_TIMEOUT_MS = oldCloneTimeout;
            if (oldDeleteTimeout === undefined) delete process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS;
            else process.env.CCC_MACOS_VM_DELETE_TIMEOUT_MS = oldDeleteTimeout;
            if (deviceId) await handleMacosTool("device_delete", { deviceId });
            rmSync(resourceDir, { recursive: true, force: true });
            writeFileSync(logPath, "");
        }
    });

    it("does not persist a Tart process that exits successfully during startup as running", async () => {

        const created = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Immediate Exit",
            provider: "tart",
        });
        const deviceId = createdMacosDeviceId(created);
        expect(created?.isError).not.toBe(true);
        // Deliver the provider's exit during startup deterministically. A real Node
        // fixture may itself take longer than the readiness grace period to boot.
        const originalSpawn = childProcess.spawn;
        let observedRun = false;
        childProcess.spawn = ((command: string, args: string[] = [], options: any) => {
            if (command !== join(context.binDir, "tart") || args[0] !== "run") {
                return originalSpawn(command, args, options);
            }
            observedRun = true;
            writeSync((options.stdio as number[])[2], "the disk is in use");
            const child = new ChildProcess();
            queueMicrotask(() => { child.exitCode = 0; child.emit("exit", 0, null); });
            return child;
        }) as typeof childProcess.spawn;
        syncBuiltinESMExports();
        try {
            const started = await handleMacosTool("device_start", { deviceId });
            expect(observedRun).toBe(true);
            expect(started?.isError).toBe(true);
            expect((started?.content as Array<{ text?: string }>)[0].text).toContain("exited before it was ready: exit 0\nthe disk is in use");
            const state = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as {
                devices: Array<{ id: string; status: string; lifecycle?: unknown; runtime?: unknown }>;
            };
            const persisted = state.devices.find((device) => device.id === deviceId);
            expect(persisted).toEqual(expect.objectContaining({ status: "stopped" }));
            expect(persisted?.lifecycle).toBeUndefined();
            expect(persisted?.runtime).toBeUndefined();
        } finally {
            childProcess.spawn = originalSpawn;
            syncBuiltinESMExports();
        }
        expect((await handleMacosTool("device_delete", { deviceId }))?.isError).not.toBe(true);
        writeFileSync(logPath, "");
    });

    it("serializes snapshot mutations with other device runtime operations", async () => {
        const created = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Snapshot Lock",
            provider: "tart",
            image: "ghcr.io/example/macos:latest",
        });
        expect(created?.isError).not.toBe(true);
        const deviceId = createdMacosDeviceId(created);
        let release!: () => void;
        let entered!: () => void;
        const enteredLock = new Promise<void>((resolve) => { entered = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const holder = withOwnerDeviceOperation("macos", deviceId, async () => {
            entered();
            await gate;
        });
        let settled = false;
        let snapshot: ReturnType<typeof handleMacosTool> | undefined;
        try {
            await Promise.race([enteredLock, holder]);
            const contended = new Promise<void>((resolve) => { snapshotContention.paused = resolve; });
            snapshot = handleMacosTool("device_snapshot_create", {
                deviceId,
                snapshotName: "serialized-snapshot",
            }).then((result) => {
                settled = true;
                return result;
            });
            expect(await Promise.race([
                contended.then(() => "contended"),
                snapshot.then(() => "settled"),
            ])).toBe("contended");
            expect(settled).toBe(false);

            release();
            await holder;
            const result = await snapshot;
            expect(result?.isError).not.toBe(true);
        } finally {
            release();
            snapshotContention.paused = undefined;
            await Promise.allSettled([holder, ...(snapshot ? [snapshot] : [])]);
            const deleted = await handleMacosTool("device_delete", { deviceId });
            expect(deleted?.isError).not.toBe(true);
        }
    });

    it("fences direct lifecycle generations and preserves exact same-id successors", async () => {
        const create = async (name: string, managed = false) => {
            const result = await handleMacosTool(managed ? "device_base_image_create" : "device_create", managed ? {
                backend: "macos-vm",
                name,
                sourceImage: "ghcr.io/example/macos:latest",
                provider: "tart",
            } : {
                backend: "macos-vm",
                name,
                provider: "tart",
            });
            return createdMacosDeviceId(result);
        };
        const persisted = (deviceId: string) => {
            const state = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as { devices: Array<Record<string, unknown>> };
            return state.devices.find((device) => device.id === deviceId);
        };
        const cleanupSuccessor = async (deviceId: string) => {
            updateMacosDevice(deviceId, (device) => {
                const cleaned = {
                    ...device,
                    status: "stopped",
                    runtime: null,
                    providerResourceManaged: false,
                    imageSource: null,
                    provisioning: null,
                    clonedFrom: null,
                    imageCreatedAt: null,
                    clonedAt: null,
                    restoreRecovery: null,
                    snapshots: [],
                };
                delete cleaned.lifecycle;
                return cleaned;
            });
            const deleted = await handleMacosTool("device_delete", { deviceId });
            expect(deleted?.isError).not.toBe(true);
        };

        const duplicateStartId = await create("macos-generation-duplicate-start");
        const firstStart = await handleMacosTool("device_start", { deviceId: duplicateStartId });
        expect(firstStart?.isError).not.toBe(true);
        const beforeDuplicate = readFileSync(logPath, "utf-8");
        const duplicate = await handleMacosTool("device_start", { deviceId: duplicateStartId });
        expect(duplicate?.isError).toBe(true);
        expect((duplicate?.content as Array<{ text?: string }>)[0].text).toContain("Refusing to start");
        expect(readFileSync(logPath, "utf-8").slice(beforeDuplicate.length)).toBe("tart list --source local --format json\n");
        const instance = (persisted(duplicateStartId) as { providerInstance: string }).providerInstance;
        process.env.FAKE_TART_FAIL_STOP = "1";
        expect((await handleMacosTool("device_stop", { deviceId: duplicateStartId }))?.isError).toBe(true);
        process.env.FAKE_TART_LIST = JSON.stringify([{ Name: instance, Running: true, State: "running" }]);
        expect((await handleMacosTool("device_stop", { deviceId: duplicateStartId }))?.isError).toBe(true);
        process.env.FAKE_TART_LIST = JSON.stringify([{ Name: instance, Running: false, State: "stopped" }]);
        expect((await handleMacosTool("device_stop", { deviceId: duplicateStartId }))?.isError).not.toBe(true);
        delete process.env.FAKE_TART_LIST;
        delete process.env.FAKE_TART_FAIL_STOP;
        await handleMacosTool("device_delete", { deviceId: duplicateStartId });

        const forceDeleteId = await create("macos-fail-delete-force", true);
        process.env.FAKE_TART_FAIL_DELETE_INSTANCE = (persisted(forceDeleteId) as { providerInstance: string }).providerInstance;
        const forceDeleteStart = await handleMacosTool("device_start", { deviceId: forceDeleteId });
        expect(forceDeleteStart?.isError).not.toBe(true);
        const forceDeleteFailure = await handleMacosTool("device_delete", { deviceId: forceDeleteId, force: true });
        expect(forceDeleteFailure?.isError).toBe(true);
        expect(persisted(forceDeleteId)).toEqual(expect.objectContaining({
            status: "stopped",
            runtime: null,
            recording: null,
            bootReady: false,
            lastBootCheck: null,
        }));
        await cleanupSuccessor(forceDeleteId);
        delete process.env.FAKE_TART_FAIL_DELETE_INSTANCE;

        for (const scenario of [
            { command: "run", operation: "device_start", name: "macos-generation-start", managed: false },
            { command: "stop", operation: "device_stop", name: "macos-generation-stop", managed: false },
            { command: "delete", operation: "device_delete", name: "macos-generation-delete", managed: true },
        ]) {
            const deviceId = await create(scenario.name, scenario.managed);
            if (scenario.operation === "device_stop") {
                const started = await handleMacosTool("device_start", { deviceId });
                expect(started?.isError).not.toBe(true);
            }
            const armed = armMacosReplacement(scenario.command, deviceId);
            let result;
            try {
                result = await handleMacosTool(scenario.operation, { deviceId });
            } finally {
                disarmMacosReplacement();
            }
            expect(result?.isError, `${scenario.operation}: ${(result?.content as Array<{ text?: string }>)[0]?.text}`).toBe(true);
            expect((result?.content as Array<{ text?: string }>)[0].text).toContain("owner-device-state-conflict");
            expect(persisted(deviceId)).toEqual(armed.successor);
            await cleanupSuccessor(deviceId);
        }

        for (const scenario of [
            { operation: "device_snapshot_create", command: "clone", name: "macos-generation-snapshot-create", snapshotName: "Race Create", seed: false },
            { operation: "device_snapshot_delete", command: "delete", name: "macos-generation-snapshot-delete", snapshotName: "Race Delete", seed: true },
            { operation: "device_snapshot_restore", command: "clone", name: "macos-generation-snapshot-restore", snapshotName: "Race Restore", seed: true },
        ]) {
            const deviceId = await create(scenario.name, true);
            if (scenario.seed) {
                const seeded = await handleMacosTool("device_snapshot_create", { deviceId, snapshotName: scenario.snapshotName });
                expect(seeded?.isError).not.toBe(true);
            }
            const original = persisted(deviceId) as { providerInstance: string };
            const armed = armMacosReplacement(scenario.command, deviceId);
            const logBefore = readFileSync(logPath, "utf-8");
            let result;
            try {
                result = await handleMacosTool(scenario.operation, { deviceId, snapshotName: scenario.snapshotName });
            } finally {
                disarmMacosReplacement();
            }
            expect(result?.isError, `${scenario.operation}: ${(result?.content as Array<{ text?: string }>)[0]?.text}`).toBe(true);
            expect((result?.content as Array<{ text?: string }>)[0].text).toContain("owner-device-state-conflict");
            expect(persisted(deviceId)).toEqual(armed.successor);
            if (scenario.operation === "device_snapshot_restore") {
                expect(readFileSync(logPath, "utf-8").slice(logBefore.length)).not.toContain(`tart delete ${original.providerInstance}\n`);
            }
            await cleanupSuccessor(deviceId);
        }

        const cloneSourceId = await create("macos-generation-clone-source", true);
        const cloneSource = armMacosReplacement("clone", cloneSourceId);
        let cloned;
        try {
            cloned = await handleMacosTool("device_base_image_clone", {
                backend: "macos-vm",
                name: "Generation Clone Target",
                sourceDeviceId: cloneSourceId,
            });
        } finally {
            disarmMacosReplacement();
        }
        expect(cloned?.isError).toBe(true);
        expect((cloned?.content as Array<{ text?: string }>)[0].text).toContain("owner-device-state-conflict");
        expect(persisted(cloneSourceId)).toEqual(cloneSource.successor);
        expect(JSON.parse(readFileSync(macosStatePath(), "utf-8")).devices.some((device: { name?: string }) => device.name === "Generation Clone Target")).toBe(false);
        await cleanupSuccessor(cloneSourceId);
        writeFileSync(logPath, "");
    });

    it("registers a restore candidate before primary deletion and settles the recorder when resuming after interruption", async () => {
        const tartPath = join(context.binDir, "tart");
        const originalTart = readFileSync(tartPath, "utf-8");
        const resourceDir = join(homeDir, "stateful-tart-resources");
        const interruptionPath = join(homeDir, "stateful-tart-interrupted");
        const cleanupInterruptionPath = join(homeDir, "stateful-tart-cleanup-interrupted");
        mkdirSync(resourceDir);
        writeFileSync(tartPath, `#!${process.execPath}\n`
            + `const fs = require("fs");\n`
            + `const path = require("path");\n`
            + `const args = process.argv.slice(2);\n`
            + `fs.appendFileSync(process.env.FAKE_TART_LOG, "tart " + args.join(" ") + "\\n");\n`
            + `const resource = (name) => path.join(process.env.FAKE_TART_RESOURCE_DIR, encodeURIComponent(name));\n`
            + `if (args[0] === "run" && args[1] === "--help") { console.log("Usage: tart run [--with-softnet]"); process.exit(0); }\n`
            + `if (args[0] === "clone") {\n`
            + `  if (!fs.existsSync(resource(args[1])) || fs.existsSync(resource(args[2]))) process.exit(7);\n`
            + `  fs.copyFileSync(resource(args[1]), resource(args[2]));\n`
            + `  process.exit(0);\n`
            + `}\n`
            + `if (args[0] === "delete") {\n`
            + `  if (!fs.existsSync(resource(args[1]))) process.exit(6);\n`
            + `  if (args[1].includes("-restore-") && fs.existsSync(process.env.FAKE_TART_INTERRUPTED + "-keep") && fs.readFileSync(resource(args[1]), "utf8") === "primary") process.exit(9);\n`
            + `  if (args[1] === process.env.FAKE_TART_PRIMARY) {\n`
            + `    const state = JSON.parse(fs.readFileSync(process.env.FAKE_TART_STATE, "utf8"));\n`
            + `    const device = state.devices.find((item) => item.id === process.env.FAKE_TART_DEVICE_ID);\n`
            + `    if (!device.restoreRecovery?.candidateProviderInstance) process.exit(20);\n`
            + `  }\n`
            + `  if (args[1] !== process.env.FAKE_TART_PRIMARY && fs.existsSync(resource(process.env.FAKE_TART_PRIMARY)) && !fs.existsSync(process.env.FAKE_TART_CLEANUP_INTERRUPTED)) {\n`
            + `    const state = JSON.parse(fs.readFileSync(process.env.FAKE_TART_STATE, "utf8"));\n`
            + `    const device = state.devices.find((item) => item.id === process.env.FAKE_TART_DEVICE_ID);\n`
            + `    if (device.restoreRecovery?.phase === "activated") {\n`
            + `      delete device.lifecycle;\n`
            + `      fs.writeFileSync(process.env.FAKE_TART_STATE, JSON.stringify(state));\n`
            + `      fs.writeFileSync(process.env.FAKE_TART_CLEANUP_INTERRUPTED, "1");\n`
            + `      process.exit(0);\n`
            + `    }\n`
            + `  }\n`
            + `  fs.rmSync(resource(args[1]));\n`
            + `  if (args[1] === process.env.FAKE_TART_PRIMARY && !fs.existsSync(process.env.FAKE_TART_INTERRUPTED)) {\n`
            + `    const state = JSON.parse(fs.readFileSync(process.env.FAKE_TART_STATE, "utf8"));\n`
            + `    const device = state.devices.find((item) => item.id === process.env.FAKE_TART_DEVICE_ID);\n`
            + `    delete device.lifecycle;\n`
            + `    fs.writeFileSync(process.env.FAKE_TART_STATE, JSON.stringify(state));\n`
            + `    fs.writeFileSync(process.env.FAKE_TART_INTERRUPTED, "1");\n`
            + `  }\n`
            + `  process.exit(0);\n`
            + `}\n`
            + `process.exit(0);\n`);
        chmodSync(tartPath, 0o755);


        process.env.FAKE_TART_RESOURCE_DIR = resourceDir;
        process.env.FAKE_TART_INTERRUPTED = interruptionPath;
        process.env.FAKE_TART_CLEANUP_INTERRUPTED = cleanupInterruptionPath;
        try {
            const created = await handleMacosTool("device_create", {
                backend: "macos-vm",
                name: "Stateful Restore",
                provider: "tart",
            });
            const deviceId = createdMacosDeviceId(created);
            process.env.FAKE_TART_DEVICE_ID = deviceId;
            expect(created?.isError).not.toBe(true);
            const createdPayload = JSON.parse(((created?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                device: { providerInstance: string };
            };
            const primary = createdPayload.device.providerInstance;
            process.env.FAKE_TART_PRIMARY = primary;
            process.env.FAKE_TART_STATE = macosStatePath();
            writeFileSync(join(resourceDir, encodeURIComponent(primary)), "primary");

            const snapshot = await handleMacosTool("device_snapshot_create", {
                deviceId,
                snapshotName: "Crash Point",
            });
            expect(snapshot?.isError).not.toBe(true);
            writeFileSync(join(resourceDir, encodeURIComponent(primary)), "changed after snapshot");

            const interrupted = await handleMacosTool("device_snapshot_restore", {
                deviceId,
                snapshotName: "Crash Point",
            });
            expect(interrupted?.isError).toBe(true);
            const interruptedState = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as {
                devices: Array<{ id: string; lifecycle?: unknown; restoreRecovery?: { candidateProviderInstance: string } }>;
            };
            const interruptedDevice = interruptedState.devices.find((item) => item.id === deviceId);
            const candidate = interruptedDevice?.restoreRecovery?.candidateProviderInstance;
            expect(candidate).toContain("-restore-");
            expect(interruptedDevice?.lifecycle).toBeUndefined();
            expect(existsSync(join(resourceDir, encodeURIComponent(primary)))).toBe(false);
            expect(existsSync(join(resourceDir, encodeURIComponent(candidate!)))).toBe(true);
            expect(readFileSync(join(resourceDir, encodeURIComponent(candidate!)), "utf-8")).toBe("primary");

            const interruptedCleanup = await handleMacosTool("device_snapshot_restore", {
                deviceId,
                snapshotName: "Crash Point",
            });
            expect(interruptedCleanup?.isError).toBe(true);
            expect(existsSync(join(resourceDir, encodeURIComponent(primary)))).toBe(true);
            expect(existsSync(join(resourceDir, encodeURIComponent(candidate!)))).toBe(true);
            expect(readFileSync(join(resourceDir, encodeURIComponent(primary)), "utf-8")).toBe("primary");
            const activatedState = JSON.parse(readFileSync(macosStatePath(), "utf-8")) as {
                devices: Array<{ id: string; restoreRecovery?: { phase: string } }>;
            };
            expect(activatedState.devices.find((item) => item.id === deviceId)?.restoreRecovery?.phase).toBe("activated");

            const recording = { runtimeId: "recorder-before-resumed-cleanup", pid: 999999, active: false };
            updateMacosDevice(deviceId, device => ({ ...device, recording }));
            const beforeUnsettledResume = readFileSync(logPath, "utf8");
            const unsettledResume = await handleMacosTool("device_snapshot_restore", {
                deviceId, snapshotName: "Crash Point",
            });
            expect(unsettledResume?.isError).toBe(true);
            expect(JSON.parse((unsettledResume?.content as Array<{ text: string }>)[0].text)).toMatchObject({
                error: "macos-recording-cleanup-incomplete", reason: "runtime-process-identity-missing",
            });
            const unsettledState = JSON.parse(readFileSync(macosStatePath(), "utf8")) as {
                devices: Array<{ id: string; lifecycle?: unknown; recording?: unknown; restoreRecovery?: unknown }>;
            };
            const unsettledDevice = unsettledState.devices.find(device => device.id === deviceId);
            expect(unsettledDevice).toMatchObject({ recording,
                restoreRecovery: { phase: "activated", candidateProviderInstance: candidate } });
            expect(unsettledDevice).not.toHaveProperty("lifecycle");
            expect(readFileSync(logPath, "utf8").slice(beforeUnsettledResume.length)).not.toMatch(/tart (?:clone|delete|stop) /);
            expect(existsSync(join(resourceDir, encodeURIComponent(candidate!)))).toBe(true);
            updateMacosDevice(deviceId, device => ({ ...device, recording: null }));

            const resumed = await handleMacosTool("device_snapshot_restore", {
                deviceId,
                snapshotName: "Crash Point",
            });
            expect(resumed?.isError).not.toBe(true);
            expect(existsSync(join(resourceDir, encodeURIComponent(primary)))).toBe(true);
            expect(existsSync(join(resourceDir, encodeURIComponent(candidate!)))).toBe(false);
            expect(readFileSync(join(resourceDir, encodeURIComponent(primary)), "utf-8")).toBe("primary");
            const resumedPayload = JSON.parse(((resumed?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                device: { restoreRecovery: unknown; restoredFrom: { name: string } };
            };
            expect(resumedPayload.device.restoreRecovery).toBeNull();
            expect(resumedPayload.device.restoredFrom.name).toBe("Crash Point");

            // A copy that only could not be deleted must not come back as the content of another snapshot.
            const disk = join(resourceDir, encodeURIComponent(primary));
            writeFileSync(disk, "second");
            expect((await handleMacosTool("device_snapshot_create", { deviceId, snapshotName: "Second" }))?.isError).not.toBe(true);
            writeFileSync(`${interruptionPath}-keep`, "");
            for (const [snapshotName, content] of [["Crash Point", "primary"], ["Second", "second"], ["Second", "second"]]) {
                writeFileSync(disk, "changed again");
                expect((await handleMacosTool("device_snapshot_restore", { deviceId, snapshotName }))?.isError).not.toBe(true);
                expect(readFileSync(disk, "utf-8")).toBe(content);
            }
        } finally {
            writeFileSync(tartPath, originalTart);
            chmodSync(tartPath, 0o755);
            delete process.env.FAKE_TART_RESOURCE_DIR;
            delete process.env.FAKE_TART_INTERRUPTED;
            delete process.env.FAKE_TART_CLEANUP_INTERRUPTED;
            delete process.env.FAKE_TART_DEVICE_ID;
            delete process.env.FAKE_TART_PRIMARY;
            delete process.env.FAKE_TART_STATE;
        }
    });

    it("rejects linked SSH keys at creation and after replacement", async (testContext) => {
        const sshKey = join(homeDir, "id_ed25519");
        const sshKeyLink = join(homeDir, "linked-key");
        writeFileSync(sshKey, "private-key");
        fileSymlinkOrSkip(testContext, sshKey, sshKeyLink);
        const symlinkKeyCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Symlink Key",
            provider: "auto",
            sshHost: "127.0.0.1",
            sshPort: 2222,
            sshUser: "ccc",
            sshKeyPath: sshKeyLink,
        });
        expect(symlinkKeyCreate?.isError).toBe(true);
        expect((symlinkKeyCreate?.content as Array<{ text?: string }>)[0].text).toContain("ssh-key-path-symlink-rejected");

        const mutableSshKey = join(homeDir, "mutable-id-ed25519");
        const mutableSshKeyTarget = join(homeDir, "mutable-id-ed25519-target");
        writeFileSync(mutableSshKey, "private-key");
        writeFileSync(mutableSshKeyTarget, "private-key-target");
        const mutableKeyCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Mutable Key",
            provider: "auto",
            sshHost: "127.0.0.1",
            sshPort: 2222,
            sshUser: "ccc",
            sshKeyPath: mutableSshKey,
        });
        const mutableKeyCreateDeviceId = createdMacosDeviceId(mutableKeyCreate);
        expect(mutableKeyCreate?.isError).not.toBe(true);
        rmSync(mutableSshKey, { force: true });
        fileSymlinkOrSkip(testContext, mutableSshKeyTarget, mutableSshKey);
        const mutableKeyExec = await handleMacosTool("device_exec", {
            deviceId: mutableKeyCreateDeviceId,
            command: "whoami",
        });
        expect(mutableKeyExec?.isError).toBe(true);
        expect((mutableKeyExec?.content as Array<{ text?: string }>)[0].text).toContain("ssh-key-path-symlink-rejected");
        const logBeforeMutableKeyStart = readFileSync(logPath, "utf-8");
        const mutableKeyStart = await handleMacosTool("device_start", { deviceId: mutableKeyCreateDeviceId });
        expect(mutableKeyStart?.isError).toBe(true);
        expect((mutableKeyStart?.content as Array<{ text?: string }>)[0].text).toContain("ssh-key-path-symlink-rejected");
        expect(readFileSync(logPath, "utf-8").slice(logBeforeMutableKeyStart.length)).not.toContain("tart run");

    });

    it("plans, starts, stops, and diagnoses helper-required operations without provider calls on create", async () => {
        const create = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Fake Tart",
            provider: "auto",
            image: "ghcr.io/example/macos:latest",
            memoryMb: 4096,
            cpus: 2,
            sshHost: "127.0.0.1",
            sshPort: 2222,
            sshUser: "ccc",
        });
        const createDeviceId = createdMacosDeviceId(create);
        expect(create?.isError).not.toBe(true);
        const created = JSON.parse(((create?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { id: string; providerPlan: { selectedProvider: string; providerInstance: string; startCommand: { args: string[] }; helper: { workspaceDir: string; hostHelperScript: string; remoteScriptPath: string }; implemented: string[]; deferred: string[] } };
        };
        expect(created.device.id).toMatch(/^macos-[0-9a-f-]{36}$/);
        expect(created.device.providerPlan.selectedProvider).toBe("tart");
        expect(created.device.providerPlan.providerInstance).toContain(createDeviceId);
        expect(created.device.providerPlan.startCommand.args).toEqual(["run", created.device.providerPlan.providerInstance]);
        expect(created.device.providerPlan.helper.workspaceDir).toContain(createDeviceId);
        expect(created.device.providerPlan.helper.remoteScriptPath).toBe(`/tmp/ccc-${createDeviceId}-guest-helper.sh`);
        expect(created.device.providerPlan.implemented).toEqual(expect.arrayContaining(["base-image-clone", "snapshot-clone", "provider-delete"]));
        expect(created.device.providerPlan.deferred).toEqual([]);
        expect(existsSync(created.device.providerPlan.helper.hostHelperScript)).toBe(false);
        expect(readFileSync(logPath, { encoding: "utf-8", flag: "a+" })).not.toContain("tart run");

        const inventory = await handleMacosTool("device_inventory", { backend: "macos-vm" });
        expect(inventory?.isError).not.toBe(true);
        const inventoryPayload = JSON.parse(((inventory?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            devices: Array<{ id: string; providerPlan: { selectedProvider: string; startCommand: { args: string[] } } }>;
            discovery: { available: boolean; providers: Array<{ name: string }> };
            hostVms: { lazy: boolean; providers: Array<{ name: string }> };
        };
        expect(inventoryPayload.discovery.available).toBe(true);
        expect(inventoryPayload.discovery.providers.map((provider) => provider.name)).toEqual(expect.arrayContaining(["tart", "vz"]));
        expect(inventoryPayload.hostVms).toEqual(expect.objectContaining({ lazy: true }));
        expect(inventoryPayload.devices).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: createDeviceId,
                providerPlan: expect.objectContaining({
                    selectedProvider: "tart",
                    startCommand: expect.objectContaining({ args: ["run", created.device.providerPlan.providerInstance] }),
                }),
            }),
        ]));
        expect(readFileSync(logPath, { encoding: "utf-8", flag: "a+" })).not.toContain("tart run");

        const passwordCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Password Tart",
            provider: "auto",
            image: "ccc-macos-base",
        });
        const passwordCreateDeviceId = createdMacosDeviceId(passwordCreate);
        expect(passwordCreate?.isError).not.toBe(true);
        const passwordCreated = JSON.parse(((passwordCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { ssh: { user?: string; password?: string; passwordConfigured?: boolean }; providerPlan: { helper: { ssh: { user?: string; password?: string; passwordConfigured?: boolean } } } };
        };
        expect(passwordCreated.device.ssh.user).toBe("admin");
        expect(passwordCreated.device.ssh.password).toBeUndefined();
        expect(passwordCreated.device.ssh.passwordConfigured).toBe(true);
        expect(passwordCreated.device.providerPlan.helper.ssh.user).toBe("admin");
        expect(passwordCreated.device.providerPlan.helper.ssh.password).toBeUndefined();
        expect(passwordCreated.device.providerPlan.helper.ssh.passwordConfigured).toBe(true);
        updateMacosDevice(passwordCreateDeviceId, (device) => ({
            ...device,
            ssh: {
                ...device.ssh,
                host: "127.0.0.1",
                port: 2222,
            },
        }));

        const passwordStart = await handleMacosTool("device_start", { deviceId: passwordCreateDeviceId });
        expect(passwordStart?.isError).not.toBe(true);
        const passwordExec = await handleMacosTool("device_exec", {
            deviceId: passwordCreateDeviceId,
            command: "whoami",
        });
        expect(passwordExec?.isError).not.toBe(true);
        const passwordLog = readFileSync(logPath, "utf-8");
        expect(passwordLog).toContain("scp -F none -o IdentityAgent=none -o IdentitiesOnly=yes -P 2222 -o BatchMode=no -o PubkeyAuthentication=no -o StrictHostKeyChecking=no");
        expect(passwordLog).toContain("ssh -F none -o IdentityAgent=none -o IdentitiesOnly=yes -p 2222 -o BatchMode=no -o PubkeyAuthentication=no -o StrictHostKeyChecking=no -o UserKnownHostsFile=");
        expect(passwordLog).toContain(" -- admin@192.0.2.44 whoami\n");

        const imageCreate = await handleMacosTool("device_base_image_create", {
            backend: "macos-vm",
            name: "Base Image",
            sourceImage: "ghcr.io/example/macos-base:latest",
            provider: "auto",
            memoryMb: 4096,
            cpus: 2,
        });
        const imageCreateDeviceId = createdMacosDeviceId(imageCreate);
        expect(imageCreate?.isError).not.toBe(true);
        const imageCreated = JSON.parse(((imageCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            operation: string;
            device: { id: string; provider: string; providerInstance: string; imageSource: string; provisioning: string };
        };
        expect(imageCreated.operation).toBe("base-image-create");
        expect(imageCreated.device).toEqual(expect.objectContaining({
            id: imageCreateDeviceId,
            provider: "tart",
            imageSource: "ghcr.io/example/macos-base:latest",
            provisioning: "image-created",
        }));
        expect(imageCreated.device.providerInstance).toContain(imageCreateDeviceId);

        const imageClone = await handleMacosTool("device_base_image_clone", {
            backend: "macos-vm",
            name: "Base Clone",
            sourceDeviceId: imageCreateDeviceId,
        });
        const imageCloneDeviceId = createdMacosDeviceId(imageClone);
        expect(imageClone?.isError).not.toBe(true);
        const imageCloned = JSON.parse(((imageClone?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            operation: string;
            device: { id: string; provider: string; providerInstance: string; clonedFrom: { deviceId: string; providerInstance: string }; provisioning: string };
        };
        expect(imageCloned.operation).toBe("base-image-clone");
        expect(imageCloned.device).toEqual(expect.objectContaining({
            id: imageCloneDeviceId,
            provider: "tart",
            provisioning: "image-cloned",
        }));
        expect(imageCloned.device.clonedFrom.deviceId).toBe(imageCreateDeviceId);
        expect(imageCloned.device.clonedFrom.providerInstance).toBe(imageCreated.device.providerInstance);

        const imageSnapshotForCascadeDelete = await handleMacosTool("device_snapshot_create", {
            deviceId: imageCreateDeviceId,
            snapshotName: "Delete Cascade",
        });
        expect(imageSnapshotForCascadeDelete?.isError).not.toBe(true);
        const imageSnapshotPayload = JSON.parse(((imageSnapshotForCascadeDelete?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            snapshot: { providerInstance: string };
        };

        const startBaseImage = await handleMacosTool("device_start", { deviceId: imageCreateDeviceId });
        expect(startBaseImage?.isError).not.toBe(true);
        const startedBaseImage = JSON.parse(((startBaseImage?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            helper: { status: string };
            device: { helper: { provisioning: { status: string } } };
        };
        expect(startedBaseImage.helper.status).toBe("skipped-missing-ssh");
        expect(startedBaseImage.device.helper.provisioning.status).toBe("skipped-missing-ssh");
        const baseStatusAfterSkippedHelper = await handleMacosTool("device_status", { deviceId: imageCreateDeviceId });
        const baseStatusAfterSkippedHelperPayload = JSON.parse(((baseStatusAfterSkippedHelper?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { helper: { status: string; provisioning: { status: string } } };
        };
        expect(baseStatusAfterSkippedHelperPayload.device.helper.status).toBe("skipped-missing-ssh");
        expect(baseStatusAfterSkippedHelperPayload.device.helper.provisioning.status).toBe("skipped-missing-ssh");
        const forceClone = await handleMacosTool("device_base_image_clone", {
            backend: "macos-vm",
            name: "Forced Clone",
            sourceDeviceId: imageCreateDeviceId,
            force: true,
        });
        const forceCloneDeviceId = createdMacosDeviceId(forceClone);
        expect(forceClone?.isError).not.toBe(true);
        const baseStatusAfterForceClone = await handleMacosTool("device_status", { deviceId: imageCreateDeviceId });
        const baseAfterForceClone = JSON.parse(((baseStatusAfterForceClone?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string };
        };
        expect(baseAfterForceClone.device.status).toBe("stopped");

        const unsupportedProvider = await handleMacosTool("device_base_image_create", {
            backend: "macos-vm",
            name: "Unsupported VZ Image",
            sourceImage: "ghcr.io/example/macos-base:latest",
            provider: "vz",
        });
        expect(unsupportedProvider?.isError).toBe(true);
        expect((unsupportedProvider?.content as Array<{ text?: string }>)[0].text).toContain("Tart is currently required");

        const headlessCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Headless Tart",
            provider: "auto",
        });
        const headlessCreateDeviceId = createdMacosDeviceId(headlessCreate);
        expect(headlessCreate?.isError).not.toBe(true);
        const headlessStart = await handleMacosTool("device_start", { deviceId: headlessCreateDeviceId, headless: true, waitForBoot: true, bootTimeoutMs: 15000 });
        expect(headlessStart?.isError).not.toBe(true);
        const headlessStarted = JSON.parse(((headlessStart?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { headless: boolean; bootReady: boolean; lastBootCheck: { ready: boolean; ip: string }; runtime: { detached: boolean; providerPid: number; startCommand: { args: string[] } } };
            providerStart: { detached: boolean; providerPid: number; startCommand: { args: string[] } };
            boot: { ready: boolean; ip: string; provider: string };
        };
        expect(headlessStarted.device.headless).toBe(true);
        expect(headlessStarted.boot).toEqual(expect.objectContaining({ ready: true, ip: "192.0.2.44", provider: "tart" }));
        expect(headlessStarted.device.bootReady).toBe(true);
        expect(headlessStarted.device.lastBootCheck).toEqual(expect.objectContaining({ ready: true, ip: "192.0.2.44" }));
        expect(headlessStarted.providerStart).toEqual(expect.objectContaining({
            detached: true,
            providerPid: expect.any(Number),
        }));
        expect(headlessStarted.providerStart.startCommand.args).toEqual(["run", "--with-softnet", "--no-graphics", headlessStarted.providerStart.startCommand.args.at(-1)]);
        expect(headlessStarted.device.runtime.startCommand.args).toEqual(headlessStarted.providerStart.startCommand.args);
        const headlessStop = await handleMacosTool("device_stop", { deviceId: headlessCreateDeviceId });
        const headlessStopped = JSON.parse(((headlessStop?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; bootReady: boolean; lastBootCheck: null; runtime: null };
        };
        expect(headlessStopped.device).toEqual(expect.objectContaining({
            status: "stopped",
            bootReady: false,
            lastBootCheck: null,
            runtime: null,
        }));
        await handleMacosTool("device_delete", { deviceId: headlessCreateDeviceId });

        const arpFallbackCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "ARP Fallback",
            provider: "tart",
        });
        const arpFallbackCreateDeviceId = createdMacosDeviceId(arpFallbackCreate);
        expect(arpFallbackCreate?.isError).not.toBe(true);
        process.env.FAKE_TART_ARP_INSTANCE = JSON.parse((arpFallbackCreate?.content as Array<{ text: string }>)[0].text).device.providerInstance;
        const arpFallbackStart = await handleMacosTool("device_start", { deviceId: arpFallbackCreateDeviceId, waitForBoot: true, bootTimeoutMs: 15000 });
        expect(arpFallbackStart?.isError).not.toBe(true);
        const arpFallbackStarted = JSON.parse(((arpFallbackStart?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            boot: { ready: boolean; ip: string; resolver: string; attempts: Array<{ resolver: string; status: number }> };
            device: { lastBootCheck: { resolver: string } };
        };
        expect(arpFallbackStarted.boot).toEqual(expect.objectContaining({
            ready: true,
            ip: "192.0.2.45",
            resolver: "arp",
        }));
        expect(arpFallbackStarted.boot.attempts).toEqual(expect.arrayContaining([
            expect.objectContaining({ resolver: "dhcp-leases", status: 1 }),
            expect.objectContaining({ resolver: "arp", status: 0 }),
        ]));
        expect(arpFallbackStarted.device.lastBootCheck).toEqual(expect.objectContaining({ resolver: "arp" }));
        await handleMacosTool("device_stop", { deviceId: arpFallbackCreateDeviceId });
        await handleMacosTool("device_delete", { deviceId: arpFallbackCreateDeviceId });

        const inferredSshCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Inferred SSH Host",
            provider: "tart",
            sshUser: "ccc",
        });
        const inferredSshCreateDeviceId = createdMacosDeviceId(inferredSshCreate);
        expect(inferredSshCreate?.isError).not.toBe(true);
        const inferredSshStart = await handleMacosTool("device_start", {
            deviceId: inferredSshCreateDeviceId,
            waitForBoot: true,
            bootTimeoutMs: 15000,
        });
        expect(inferredSshStart?.isError, JSON.stringify(inferredSshStart?.content)).not.toBe(true);
        const inferredSshStarted = JSON.parse(((inferredSshStart?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { helper: { ssh: { host: string; user: string }; provisioning: { status: string; provider: string } } };
            helper: { status: string; provider: string };
            boot: { ip: string };
        };
        expect(inferredSshStarted.boot.ip).toBe("192.0.2.44");
        expect(inferredSshStarted.helper).toEqual(expect.objectContaining({ status: "provisioned", provider: "ssh-scp" }));
        expect(inferredSshStarted.device.helper.ssh).toEqual(expect.objectContaining({
            host: "192.0.2.44",
            user: "ccc",
        }));
        expect(inferredSshStarted.device.helper.provisioning).toEqual(expect.objectContaining({
            status: "provisioned",
            provider: "ssh-scp",
        }));
        await handleMacosTool("device_stop", { deviceId: inferredSshCreateDeviceId });
        await handleMacosTool("device_delete", { deviceId: inferredSshCreateDeviceId });

        const helperFailureCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Fail Helper",
            provider: "auto",
            sshHost: "127.0.0.1",
            sshPort: 2222,
            sshUser: "ccc",
        });
        const helperFailureCreateDeviceId = createdMacosDeviceId(helperFailureCreate);
        expect(helperFailureCreate?.isError).not.toBe(true);
        process.env.FAKE_MACOS_FAIL_HELPER_ID = helperFailureCreateDeviceId;
        const helperFailureStart = await handleMacosTool("device_start", { deviceId: helperFailureCreateDeviceId });
        delete process.env.FAKE_MACOS_FAIL_HELPER_ID;
        expect(helperFailureStart?.isError).toBe(true);
        const helperFailurePayload = JSON.parse((helperFailureStart?.content as Array<{ text?: string }>)[0].text ?? "{}") as {
            ok: boolean;
            error: string;
            command: { provider: string; status: number; stderr: string };
            device: { status: string; helper: { provisioning: { status: string; remoteScriptPath: string } } };
        };
        expect(helperFailurePayload).toEqual(expect.objectContaining({
            ok: false,
            error: "macos-helper-scp-failed",
        }));
        expect(helperFailurePayload.command).toEqual(expect.objectContaining({ status: 5, stderr: expect.stringContaining("scp helper failure") }));
        expect(helperFailurePayload.device.status).toBe("running");
        expect(helperFailurePayload.device.helper.provisioning).toEqual(expect.objectContaining({
            status: "failed",
            remoteScriptPath: `/tmp/ccc-${helperFailureCreateDeviceId}-guest-helper.sh`,
        }));

        const localHelperFailureCreate = await handleMacosTool("device_create", {
            backend: "macos-vm",
            name: "Local Helper Failure",
            provider: "auto",
            sshHost: "127.0.0.1",
            sshPort: 2222,
            sshUser: "ccc",
        });
        const localHelperFailureCreateDeviceId = createdMacosDeviceId(localHelperFailureCreate);
        expect(localHelperFailureCreate?.isError).not.toBe(true);
        const localHelperFailureCreated = JSON.parse(((localHelperFailureCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { providerPlan: { helper: { hostHelperScript: string } } };
        };
        mkdirSync(localHelperFailureCreated.device.providerPlan.helper.hostHelperScript, { recursive: true });
        const localHelperFailureStart = await handleMacosTool("device_start", { deviceId: localHelperFailureCreateDeviceId });
        expect(localHelperFailureStart?.isError).toBe(true);
        const localHelperFailurePayload = JSON.parse((localHelperFailureStart?.content as Array<{ text?: string }>)[0].text ?? "{}") as {
            ok: boolean;
            error: string;
            device: { status: string; helper: { provisioning: { status: string; provider: string } } };
        };
        expect(localHelperFailurePayload).toEqual(expect.objectContaining({
            ok: false,
            error: "macos-helper-write-failed",
        }));
        expect(localHelperFailurePayload.device.status).toBe("running");
        expect(localHelperFailurePayload.device.helper.provisioning).toEqual(expect.objectContaining({
            status: "failed",
            provider: "local",
        }));

        const deleteFailureCreate = await handleMacosTool("device_base_image_create", {
            backend: "macos-vm",
            name: "Fail Delete",
            sourceImage: "ghcr.io/example/macos-base:latest",
            provider: "auto",
        });
        const deleteFailureCreateDeviceId = createdMacosDeviceId(deleteFailureCreate);
        expect(deleteFailureCreate?.isError).not.toBe(true);
        const deleteFailureCreated = JSON.parse(((deleteFailureCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { id: string; providerInstance: string };
        };
        process.env.FAKE_TART_FAIL_DELETE_INSTANCE = deleteFailureCreated.device.providerInstance;
        const deleteFailure = await handleMacosTool("device_delete", { deviceId: deleteFailureCreateDeviceId });
        expect(deleteFailure?.isError).toBe(true);
        expect((deleteFailure?.content as Array<{ text?: string }>)[0].text).toContain("delete failed");
        const deleteFailureStillPresent = await handleMacosTool("device_status", { deviceId: deleteFailureCreateDeviceId });
        expect(deleteFailureStillPresent?.isError).not.toBe(true);

        const partialDeleteCreate = await handleMacosTool("device_base_image_create", {
            backend: "macos-vm",
            name: "Partial Delete",
            sourceImage: "ghcr.io/example/macos-base:latest",
            provider: "auto",
        });
        const partialDeleteCreateDeviceId = createdMacosDeviceId(partialDeleteCreate);
        expect(partialDeleteCreate?.isError).not.toBe(true);
        const partialDeleteCreated = JSON.parse(((partialDeleteCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { id: string; providerInstance: string };
        };
        process.env.FAKE_TART_PARTIAL_DELETE_INSTANCE = partialDeleteCreated.device.providerInstance;
        const partialDeleteSnapshot = await handleMacosTool("device_snapshot_create", {
            deviceId: partialDeleteCreateDeviceId,
            snapshotName: "Retry Safe",
        });
        expect(partialDeleteSnapshot?.isError).not.toBe(true);
        const partialDeleteSnapshotPayload = JSON.parse(((partialDeleteSnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            snapshot: { providerInstance: string };
        };
        const partialDelete = await handleMacosTool("device_delete", { deviceId: partialDeleteCreateDeviceId });
        expect(partialDelete?.isError).toBe(true);
        expect((partialDelete?.content as Array<{ text?: string }>)[0].text).toContain("primary delete failed");
        const partialDeleteStatus = await handleMacosTool("device_status", { deviceId: partialDeleteCreateDeviceId });
        const partialDeleteStillPresent = JSON.parse(((partialDeleteStatus?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { snapshots: unknown[] };
        };
        expect(partialDeleteStillPresent.device.snapshots).toEqual([]);
        const logBeforePartialRetry = readFileSync(logPath, "utf-8");
        const partialDeleteRetry = await handleMacosTool("device_delete", { deviceId: partialDeleteCreateDeviceId });
        expect(partialDeleteRetry?.isError).toBe(true);
        const partialRetryDelta = readFileSync(logPath, "utf-8").slice(logBeforePartialRetry.length);
        expect(partialRetryDelta).toContain(`tart delete ${partialDeleteCreated.device.providerInstance}`);
        expect(partialRetryDelta).not.toContain(partialDeleteSnapshotPayload.snapshot.providerInstance);

        const start = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(start?.isError).not.toBe(true);
        const started = JSON.parse(((start?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; provider: string; providerInstance: string; runtime: { detached: boolean; providerPid: number }; helper: { hostHelperScript: string; remoteScriptPath: string; provisioning: { status: string; provider: string; localScriptPath: string; remoteScriptPath: string } } };
            helper: { status: string; provider: string };
            providerStart: { detached: boolean; providerPid: number };
        };
        expect(started.device.status).toBe("running");
        expect(started.device.provider).toBe("tart");
        expect(started.providerStart).toEqual(expect.objectContaining({
            detached: true,
            providerPid: expect.any(Number),
        }));
        expect(started.device.runtime).toEqual(expect.objectContaining({
            detached: true,
            providerPid: started.providerStart.providerPid,
        }));
        expect(started.helper).toEqual(expect.objectContaining({ status: "provisioned", provider: "ssh-scp" }));
        expect(started.device.helper.provisioning).toEqual(expect.objectContaining({
            status: "provisioned",
            provider: "ssh-scp",
            localScriptPath: started.device.helper.hostHelperScript,
            remoteScriptPath: `/tmp/ccc-${createDeviceId}-guest-helper.sh`,
        }));
        const hostHelperScript = readFileSync(started.device.helper.hostHelperScript, "utf-8");
        expect(hostHelperScript).toContain(`ccc macOS guest helper for ${createDeviceId}`);
        expect(hostHelperScript).toContain("window_list|focus_window)");
        expect(hostHelperScript).toContain("accessibility_snapshot)");
        expect(hostHelperScript).toContain("macos-system-events");
        const startedStatus = await handleMacosTool("device_status", { deviceId: createDeviceId });
        const startedStatusPayload = JSON.parse(((startedStatus?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            backend: { capabilities: string[] };
        };
        expect(startedStatusPayload.backend.capabilities).toEqual(expect.arrayContaining([
            "device_click",
            "device_double_click",
            "device_key",
            "device_type",
            "device_scroll",
            "device_cursor_position",
            "device_window_list",
            "device_accessibility_snapshot",
        ]));

        const snapshotWhileRunning = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Before Install",
        });
        expect(snapshotWhileRunning?.isError).toBe(true);
        expect((snapshotWhileRunning?.content as Array<{ text?: string }>)[0].text).toContain("Refusing to snapshot");

        const failingSnapshot = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Fail Snapshot",
            force: true,
        });
        expect(failingSnapshot?.isError).toBe(true);
        const statusAfterFailingSnapshot = await handleMacosTool("device_status", { deviceId: createDeviceId });
        const failingSnapshotStatus = JSON.parse(((statusAfterFailingSnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; snapshots: unknown[] };
        };
        expect(failingSnapshotStatus.device.status).toBe("stopped");
        expect(failingSnapshotStatus.device.snapshots || []).toEqual([]);

        const restartAfterFailedSnapshot = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartAfterFailedSnapshot?.isError).not.toBe(true);

        const snapshotCreate = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Before Install",
            force: true,
        });
        expect(snapshotCreate?.isError).not.toBe(true);
        const snapshotCreated = JSON.parse(((snapshotCreate?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; snapshots: Array<{ id: string; name: string; providerInstance: string }> };
            snapshot: { id: string; name: string; providerInstance: string };
        };
        expect(snapshotCreated.device.status).toBe("stopped");
        expect(snapshotCreated.snapshot).toEqual(expect.objectContaining({
            id: "snapshot-before-install",
            name: "Before Install",
        }));
        expect(snapshotCreated.device.snapshots).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "snapshot-before-install", name: "Before Install" }),
        ]));

        const restartAfterSnapshot = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartAfterSnapshot?.isError).not.toBe(true);

        const restoreWhileRunning = await handleMacosTool("device_snapshot_restore", {
            deviceId: createDeviceId,
            snapshotName: "Before Install",
        });
        expect(restoreWhileRunning?.isError).toBe(true);
        expect((restoreWhileRunning?.content as Array<{ text?: string }>)[0].text).toContain("Refusing to restore");

        const failingRestore = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Fail Restore",
            force: true,
        });
        expect(failingRestore?.isError).not.toBe(true);
        const restartBeforeFailRestore = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartBeforeFailRestore?.isError).not.toBe(true);
        const logBeforeFailedRestore = readFileSync(logPath, "utf-8");
        const restoreCloneFailure = await handleMacosTool("device_snapshot_restore", {
            deviceId: createDeviceId,
            snapshotName: "Fail Restore",
            force: true,
        });
        expect(restoreCloneFailure?.isError).toBe(true);
        const failedRestoreLogDelta = readFileSync(logPath, "utf-8").slice(logBeforeFailedRestore.length);
        expect(failedRestoreLogDelta).toContain("fail-restore");
        expect(failedRestoreLogDelta).not.toContain(`tart delete ${started.device.providerInstance}`);
        const statusAfterFailedRestore = await handleMacosTool("device_status", { deviceId: createDeviceId });
        const failedRestoreStatus = JSON.parse(((statusAfterFailedRestore?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; snapshots: Array<{ name: string }> };
        };
        expect(failedRestoreStatus.device.status).toBe("stopped");
        expect(failedRestoreStatus.device.snapshots).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: "Fail Restore" }),
        ]));

        const activationFailureSnapshot = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Fail Activate",
            force: true,
        });
        expect(activationFailureSnapshot?.isError).not.toBe(true);
        const activationSnapshotPayload = JSON.parse(((activationFailureSnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            snapshot: { providerInstance: string };
        };
        const restartBeforeActivationFailure = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartBeforeActivationFailure?.isError).not.toBe(true);
        const logBeforeActivationFailure = readFileSync(logPath, "utf-8");
        const activationFailure = await handleMacosTool("device_snapshot_restore", {
            deviceId: createDeviceId,
            snapshotName: "Fail Activate",
            force: true,
        });
        expect(activationFailure?.isError).toBe(true);
        expect((activationFailure?.content as Array<{ text?: string }>)[0].text).toContain("Restore candidate preserved");
        const activationFailureDelta = readFileSync(logPath, "utf-8").slice(logBeforeActivationFailure.length);
        expect(activationFailureDelta).toContain(activationSnapshotPayload.snapshot.providerInstance);
        expect(activationFailureDelta).toContain("fail-activate");
        const preservedCandidate = activationFailureDelta
            .split("\n")
            .find((line) => line.includes("fail-activate"))?.split(" ").pop() || "";
        expect(preservedCandidate).toContain("restore-");
        expect(activationFailureDelta).not.toContain(`tart delete ${preservedCandidate}`);
        const statusAfterActivationFailure = await handleMacosTool("device_status", { deviceId: createDeviceId });
        const activationFailureStatus = JSON.parse(((statusAfterActivationFailure?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { restoreRecovery: { candidateProviderInstance: string; snapshotName: string } };
        };
        expect(activationFailureStatus.device.restoreRecovery).toEqual(expect.objectContaining({
            candidateProviderInstance: preservedCandidate,
            snapshotName: "Fail Activate",
        }));

        const snapshotRestore = await handleMacosTool("device_snapshot_restore", {
            deviceId: createDeviceId,
            snapshotName: "Before Install",
            force: true,
        });
        expect(snapshotRestore?.isError).not.toBe(true);
        const restored = JSON.parse(((snapshotRestore?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; restoredFrom: { id: string; name: string } };
        };
        expect(restored.device.status).toBe("stopped");
        expect(restored.device.restoredFrom).toEqual(expect.objectContaining({
            id: "snapshot-before-install",
            name: "Before Install",
        }));

        const snapshotDelete = await handleMacosTool("device_snapshot_delete", {
            deviceId: createDeviceId,
            snapshotName: "Before Install",
        });
        expect(snapshotDelete?.isError).not.toBe(true);
        const snapshotDeleted = JSON.parse(((snapshotDelete?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deleted: string;
            device: { snapshots: unknown[] };
        };
        expect(snapshotDeleted.deleted).toBe("snapshot-before-install");
        expect(snapshotDeleted.device.snapshots).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "snapshot-fail-restore" }),
        ]));
        expect(snapshotDeleted.device.snapshots).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "snapshot-before-install" }),
        ]));

        const failRestoreSnapshotDeleted = await handleMacosTool("device_snapshot_delete", {
            deviceId: createDeviceId,
            snapshotName: "Fail Restore",
        });
        expect(failRestoreSnapshotDeleted?.isError).not.toBe(true);
        const failRestoreDeleted = JSON.parse(((failRestoreSnapshotDeleted?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deleted: string;
            device: { snapshots: unknown[] };
        };
        expect(failRestoreDeleted.deleted).toBe("snapshot-fail-restore");
        expect(failRestoreDeleted.device.snapshots).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "snapshot-fail-activate" }),
        ]));

        const failActivateSnapshotDeleted = await handleMacosTool("device_snapshot_delete", {
            deviceId: createDeviceId,
            snapshotName: "Fail Activate",
        });
        expect(failActivateSnapshotDeleted?.isError).not.toBe(true);
        const failActivateDeleted = JSON.parse(((failActivateSnapshotDeleted?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deleted: string;
            device: { snapshots: unknown[] };
        };
        expect(failActivateDeleted.deleted).toBe("snapshot-fail-activate");
        expect(failActivateDeleted.device.snapshots).toEqual([]);

        const restartAfterRestore = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartAfterRestore?.isError).not.toBe(true);

        const cloneWhileRunning = await handleMacosTool("device_base_image_clone", {
            backend: "macos-vm",
            name: "Running Clone",
            sourceDeviceId: createDeviceId,
        });
        expect(cloneWhileRunning?.isError).toBe(true);
        expect((cloneWhileRunning?.content as Array<{ text?: string }>)[0].text).toContain("Refusing to clone");

        const stop = await handleMacosTool("device_stop", { deviceId: createDeviceId });
        expect(stop?.isError).not.toBe(true);
        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain(`tart run --with-softnet ${started.device.providerInstance}`);
        expect(log).toContain(`tart stop ${started.device.providerInstance}`);
        expect(log).toContain(`tart clone ghcr.io/example/macos-base:latest ${imageCreated.device.providerInstance}`);
        expect(log).toContain(`tart clone ${imageCreated.device.providerInstance} ${imageCloned.device.providerInstance}`);
        expect(log).toContain(`tart clone ${imageCreated.device.providerInstance} `);
        expect(log).toContain(`tart clone ${started.device.providerInstance} ${snapshotCreated.snapshot.providerInstance}`);
        expect(log).toContain("tart clone ");
        expect(log).toContain("fail-snapshot");
        expect(log).toContain("fail-restore");
        expect(log).toContain(`tart delete ${started.device.providerInstance}`);
        expect(log).toContain(`tart clone ${snapshotCreated.snapshot.providerInstance} `);
        expect(log).toContain(`tart clone ${started.device.providerInstance}-restore-`);
        expect(log).toContain(`tart delete ${snapshotCreated.snapshot.providerInstance}`);
        expect(log).not.toContain("vz clone");
        expect(log).toContain("scp -F none -o IdentityAgent=none -o IdentitiesOnly=yes -P 2222 -o BatchMode=yes -o StrictHostKeyChecking=no");
        expect(log).toContain(`ccc-guest-helper.sh ccc@192.0.2.44:/tmp/ccc-${createDeviceId}-guest-helper.sh`);
        expect(log).toContain(`chmod 700 '/tmp/ccc-${createDeviceId}-guest-helper.sh'`);

        const startCloneBeforeDelete = await handleMacosTool("device_start", { deviceId: imageCloneDeviceId });
        expect(startCloneBeforeDelete?.isError).not.toBe(true);
        const runningCloneDelete = await handleMacosTool("device_delete", { deviceId: imageCloneDeviceId });
        expect(runningCloneDelete?.isError).toBe(true);
        expect((runningCloneDelete?.content as Array<{ text?: string }>)[0].text).toContain(`Refusing to delete ${imageCloneDeviceId} while status is running`);
        const clonedDeleted = await handleMacosTool("device_delete", { deviceId: imageCloneDeviceId, force: true });
        expect(clonedDeleted?.isError).not.toBe(true);
        const clonedDeletedPayload = JSON.parse(((clonedDeleted?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            providerDeleted: string[];
        };
        expect(clonedDeletedPayload.providerDeleted).toContain(imageCloned.device.providerInstance);
        const forcedClonedDeleted = await handleMacosTool("device_delete", { deviceId: forceCloneDeviceId });
        expect(forcedClonedDeleted?.isError).not.toBe(true);
        const imageDeleted = await handleMacosTool("device_delete", { deviceId: imageCreateDeviceId });
        expect(imageDeleted?.isError).not.toBe(true);
        const imageDeletedPayload = JSON.parse(((imageDeleted?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            providerDeleted: string[];
        };
        expect(imageDeletedPayload.providerDeleted).toContain(imageSnapshotPayload.snapshot.providerInstance);
        expect(imageDeletedPayload.providerDeleted).toContain(imageCreated.device.providerInstance);

        const recoverySnapshot = await handleMacosTool("device_snapshot_create", {
            deviceId: createDeviceId,
            snapshotName: "Fail Activate Delete",
        });
        expect(recoverySnapshot?.isError).not.toBe(true);
        const recoverySnapshotPayload = JSON.parse(((recoverySnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            snapshot: { providerInstance: string };
        };
        const restartBeforeRecoveryDelete = await handleMacosTool("device_start", { deviceId: createDeviceId });
        expect(restartBeforeRecoveryDelete?.isError).not.toBe(true);
        const recoveryRestoreFailure = await handleMacosTool("device_snapshot_restore", {
            deviceId: createDeviceId,
            snapshotName: "Fail Activate Delete",
            force: true,
        });
        expect(recoveryRestoreFailure?.isError).toBe(true);
        const statusBeforeRecoveryDelete = await handleMacosTool("device_status", { deviceId: createDeviceId });
        const recoveryDeleteStatus = JSON.parse(((statusBeforeRecoveryDelete?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { restoreRecovery: { candidateProviderInstance: string } };
        };
        expect(recoveryDeleteStatus.device.restoreRecovery.candidateProviderInstance).toContain("restore-");
        const deleted = await handleMacosTool("device_delete", { deviceId: createDeviceId });
        expect(deleted?.isError).not.toBe(true);
        const deletedPayload = JSON.parse(((deleted?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            providerDeleted: string[];
        };
        expect(deletedPayload.providerDeleted).toEqual(expect.arrayContaining([
            recoverySnapshotPayload.snapshot.providerInstance,
            recoveryDeleteStatus.device.restoreRecovery.candidateProviderInstance,
        ]));

        const deleteLog = readFileSync(logPath, "utf-8");
        expect(deleteLog).toContain(`tart stop ${imageCloned.device.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${imageCloned.device.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${imageSnapshotPayload.snapshot.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${imageCreated.device.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${deleteFailureCreated.device.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${partialDeleteSnapshotPayload.snapshot.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${recoverySnapshotPayload.snapshot.providerInstance}`);
        expect(deleteLog).toContain(`tart delete ${recoveryDeleteStatus.device.restoreRecovery.candidateProviderInstance}`);
    });
});
