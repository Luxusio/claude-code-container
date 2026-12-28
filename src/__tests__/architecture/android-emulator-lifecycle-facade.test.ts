import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { ANDROID_SYSTEM_IMAGE, androidRawState, androidStatePath, assertCurrentAndroidLifecycleEmission, toolJson, toolText, withAndroidLifecycleFixture } from "../helpers/android-emulator-lifecycle-fixture.js";
import { deviceLabTestHomeEnvironment } from "../helpers/device-lab-test-environment.js";

const project = fileURLToPath(new URL("../../../", import.meta.url));

describe("Android emulator lifecycle current public MCP lifecycle", () => {
    it("raw direct zero-budget boot retains a ready observation within one native clock millisecond", async () => {
        await withAndroidLifecycleFixture("fractional-boot-clock", async c => {
            const deviceId = "android-fractional-boot-clock";
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: {
                name: "Fractional Boot Clock", deviceId, port: 5676, systemImage: ANDROID_SYSTEM_IMAGE,
            } });
            expect(created.isError, toolText(created)).not.toBe(true);
            const script = `
                import { performance } from "node:perf_hooks";
                import { handleAndroidTool } from ${JSON.stringify(new URL("../../../packages/device-lab/providers/backends/android.mjs", import.meta.url).href)};
                let ticks = 0;
                Object.defineProperty(performance, "now", { value: () => 100.25 + (ticks++ / 1e6) });
                const result = await handleAndroidTool("device_start", ${JSON.stringify({ deviceId, bootTimeoutMs: 0 })});
                process.stdout.write(JSON.stringify(result));
            `;
            const started = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
                cwd: project, encoding: "utf8", timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true,
                env: { ...deviceLabTestHomeEnvironment(c.homeDir), PATH: c.binDir, NODE_ENV: "test",
                    FAKE_ANDROID_LOG: c.logPath,
                    NODE_OPTIONS: "--require=" + JSON.stringify(join(c.homeDir, "node-provider-routing.cjs")) },
            });
            expect(started.error).toBeUndefined();
            expect(started.signal, started.stderr).toBeNull();
            expect(started.status, started.stderr).toBe(0);
            const result: unknown = JSON.parse(started.stdout);
            expect(result).not.toMatchObject({ isError: true });
            expect(toolJson(result)).toMatchObject({ device: { status: "running", bootReady: true }, boot: { ready: true } });
        });
    });

    it("genuine current emitted MCP executes all four policies through existing native SDK authority", async () => {
        assertCurrentAndroidLifecycleEmission();
        await withAndroidLifecycleFixture("emitted-direct-four", async (c, ownerId) => {
            const emitted = new Client({ name: "android-lifecycle-emitted", version: "1" }, { capabilities: {} });
            const failures: unknown[] = [], deviceId = "android-emitted-four";
            try {
                await emitted.connect(new StdioClientTransport({ command: process.execPath,
                    args: [join(project, "dist/device-lab-mcp/server.mjs")], cwd: project,
                    env: { ...deviceLabTestHomeEnvironment(c.homeDir), PATH: c.binDir, NODE_ENV: "test", FAKE_ANDROID_LOG: c.logPath,
                        NODE_OPTIONS: "--require=" + JSON.stringify(join(c.homeDir, "node-provider-routing.cjs")) },
                }));
                const call = (name: string, args: Record<string, unknown>) => emitted.callTool({ name, arguments: { ...args, implicitBroker: false, detail: true } });
                const created = await call("create_android_emulator", { name: "Emitted Four", deviceId, port: 5676, systemImage: ANDROID_SYSTEM_IMAGE });
                expect(created.isError, toolText(created)).not.toBe(true);
                expect(toolJson(created).device).toMatchObject({ deviceId, status: "stopped", provisioned: true });
                const started = await call("start", { deviceId, bootTimeoutMs: 5000 });
                expect(started.isError, toolText(started)).not.toBe(true);
                expect(toolJson(started)).toMatchObject({ device: { status: "running" }, boot: { ready: true } });
                const runtime = androidRawState(c.homeDir, ownerId).devices[0].runtime as { pid: number };
                const stopped = await call("stop", { deviceId });
                expect(stopped.isError, toolText(stopped)).not.toBe(true);
                expect(toolJson(stopped).device).toMatchObject({ status: "stopped" });
                await expect.poll(() => { try { process.kill(runtime.pid, 0); return true; } catch { return false; } }).toBe(false);
                const deleted = await call("delete", { deviceId, deleteAvd: true, confirmDestructive: true });
                expect(deleted.isError, toolText(deleted)).not.toBe(true);
                expect(toolJson(deleted)).toMatchObject({ deleted: deviceId, avdDeleted: true });
                expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
            } catch (error) { failures.push(error); }
            finally { try { await emitted.close(); } catch (error) { failures.push(error); } }
            if (failures.length) throw new AggregateError(failures, "emitted lifecycle assertion precedes cleanup failures");
        });
    });

    it("makes a device again after CCC was killed between its AVD and its record, and keeps an AVD of nobody knows whom", async () => {
        assertCurrentAndroidLifecycleEmission();
        await withAndroidLifecycleFixture("killed-create", async (c, ownerId) => {
            const doomed = new Client({ name: "android-lifecycle-killed", version: "1" }, { capabilities: {} });
            await doomed.connect(new StdioClientTransport({ command: process.execPath,
                args: [join(project, "dist/device-lab-mcp/server.mjs")], cwd: project,
                env: { ...deviceLabTestHomeEnvironment(c.homeDir), PATH: c.binDir, NODE_ENV: "test", FAKE_ANDROID_LOG: c.logPath,
                    NODE_OPTIONS: "--require=" + JSON.stringify(join(c.homeDir, "node-provider-routing.cjs")) },
            }));
            const args = { name: "Killed", deviceId: "android-killed", port: 5676, systemImage: ANDROID_SYSTEM_IMAGE, implicitBroker: false, detail: true };
            const avd = join(c.homeDir, ".android", "avd", `ccc-${ownerId}-killed.avd`), half = join(avd, "half-made");
            writeFileSync(join(c.homeDir, "fake-android-create-killed"), "");
            await expect(doomed.callTool({ name: "create_android_emulator", arguments: args })).rejects.toThrow();
            await doomed.close();
            expect(existsSync(avd)).toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
            writeFileSync(half, "");

            const created = await c.client.callTool({ name: "create_android_emulator", arguments: args });
            expect(created.isError, toolText(created)).not.toBe(true);
            expect(existsSync(avd)).toBe(true);
            expect(existsSync(half)).toBe(false);

            const foreign = join(c.homeDir, ".android", "avd", `ccc-${ownerId}-kept`);
            mkdirSync(`${foreign}.avd`); writeFileSync(`${foreign}.ini`, `path=${foreign}.avd\n`);
            const refused = await c.client.callTool({ name: "create_android_emulator", arguments: { ...args, name: "Kept", deviceId: "android-kept", port: 5678 } });
            expect(toolText(refused)).toContain("artifacts already exist");
            expect(existsSync(`${foreign}.avd`)).toBe(true);
        });
    });

    it("create/start/stop/delete retain raw carriers, command order and owned runtime joins", async () => {
        await withAndroidLifecycleFixture("direct-four", async (c, ownerId) => {
            const deviceId = "android-original-four", avdName = `ccc-${ownerId}-original-four`;
            const outcomes: unknown[] = [];
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: {
                name: "Original Four", deviceId, avdName, port: 5668, systemImage: ANDROID_SYSTEM_IMAGE, deviceProfile: "pixel_6",
            } });
            outcomes.push(created); expect(created.isError, toolText(created)).not.toBe(true);
            expect(toolJson(created).device).toMatchObject({ deviceId, avdName, port: 5668, status: "stopped", provisioned: true, headless: true });
            expect(toolJson(created).device).not.toHaveProperty("avdRoot");
            const rawCreated = androidRawState(c.homeDir, ownerId).devices[0];
            expect(rawCreated).toMatchObject({ id: deviceId, ownerId, serial: "emulator-5668", status: "stopped", appium: null, systemImage: ANDROID_SYSTEM_IMAGE });
            const started = await c.client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 5000 } });
            outcomes.push(started); expect(started.isError, toolText(started)).not.toBe(true);
            expect(toolJson(started)).toMatchObject({ device: { status: "running", bootReady: true }, boot: { ready: true } });
            const rawStarted = androidRawState(c.homeDir, ownerId).devices[0];
            expect(rawStarted.runtime).toMatchObject({ pid: expect.any(Number), processIdentity: { startToken: expect.any(String) } });
            const stopped = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            outcomes.push(stopped); expect(stopped.isError, toolText(stopped)).not.toBe(true);
            expect(toolJson(stopped).device).toMatchObject({ status: "stopped" });
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ pid: null, runtime: null, lifecycle: null, appium: null, recording: null, status: "stopped" });
            const ownedPid = (rawStarted.runtime as { pid: number }).pid;
            await expect.poll(() => {
                try { process.kill(ownedPid, 0); return true; } catch { return false; }
            }, { timeout: 5000 }).toBe(false);
            const deleted = await c.client.callTool({ name: "delete", arguments: { deviceId, deleteAvd: true, confirmDestructive: true } });
            outcomes.push(deleted); expect(deleted.isError, toolText(deleted)).not.toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
            expect(existsSync(join(c.homeDir, ".android", "avd", avdName + ".avd"))).toBe(false);
            const log = readFileSync(c.logPath, "utf8");
            const createIndex = log.indexOf(`avdmanager create avd --name ${avdName}`), launchIndex = log.indexOf(`emulator -avd ${avdName} -port 5668`);
            expect(createIndex).toBeGreaterThanOrEqual(0); expect(launchIndex).toBeGreaterThan(createIndex);
            expect(log.indexOf("adb -s emulator-5668 emu kill")).toBeGreaterThan(launchIndex);

        });
    });

    it("invalid-port and allocated-port admission precede duplicate and a second provisioning", async () => {
        await withAndroidLifecycleFixture("direct-order", async (c, ownerId) => {
            const before = readFileSync(c.logPath, "utf8");
            const invalid = await c.client.callTool({ name: "create_android_emulator", arguments: { name: "Invalid", deviceId: "android-invalid", port: 5555, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(invalid.isError).toBe(true); expect(toolJson(invalid)).toEqual({ ok: false, error: "create Android port must be even and from 5554 to 5682" });
            expect(readFileSync(c.logPath, "utf8")).toBe(before);
            const args = { name: "Duplicate", deviceId: "android-duplicate", port: 5670, systemImage: ANDROID_SYSTEM_IMAGE };
            const first = await c.client.callTool({ name: "create_android_emulator", arguments: args });
            expect(first.isError, toolText(first)).not.toBe(true);
            const second = await c.client.callTool({ name: "create_android_emulator", arguments: args });
            expect(second.isError).toBe(true); expect(toolText(second)).toBe("android-emulator-port-conflict: port-5670-already-allocated");
            const duplicate = await c.client.callTool({ name: "create_android_emulator", arguments: { name: args.name, deviceId: args.deviceId, systemImage: args.systemImage } });
            expect(duplicate.isError).toBe(true); expect(toolText(duplicate)).toBe("Device already exists for this owner: android-duplicate");
            expect(readFileSync(c.logPath, "utf8").match(/avdmanager create avd /g)).toHaveLength(1);
            expect(androidRawState(c.homeDir, ownerId).devices).toHaveLength(1);

        });
    });

    it("failed provider create compensates partial owned artifacts and preserves raw stderr", async () => {
        await withAndroidLifecycleFixture("direct-compensation", async (c, ownerId) => {
            writeFileSync(join(c.homeDir, "fake-android-avdmanager-create-fail"), "1");
            const avdName = `ccc-${ownerId}-partial-original`;
            const failed = await c.client.callTool({ name: "create_android_emulator", arguments: { name: "Partial Original", deviceId: "android-partial-original", avdName, port: 5672, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(failed.isError).toBe(true); expect(toolText(failed)).toContain("injected partial AVD creation failure");
            expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
            for (const suffix of [".ini", ".avd"]) expect(existsSync(join(c.homeDir, ".android", "avd", avdName + suffix))).toBe(false);

        });
    });

    it("an external create winner survives losing claim and owned artifact compensation", async () => {
        await withAndroidLifecycleFixture("direct-successor", async (c, ownerId) => {
            const deviceId = "android-original-successor", avdName = `ccc-${ownerId}-loser-original`;
            const winner = { id: deviceId, name: "External original winner", backend: "android-emulator", avdName: `ccc-${ownerId}-winner-original`, status: "stopped", extra: { raw: "retained" } };
            writeFileSync(join(c.homeDir, "fake-android-create-conflict-state.json"), JSON.stringify({ devices: [winner] }));
            writeFileSync(join(c.homeDir, "fake-android-create-conflict-state-path"), androidStatePath(c.homeDir, ownerId));
            const failed = await c.client.callTool({ name: "create_android_emulator", arguments: { name: "Loser Original", deviceId, avdName, port: 5674, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(failed.isError).toBe(true); expect(toolText(failed)).toContain(`Device identity already exists for this owner (id: ${deviceId})`);
            expect(androidRawState(c.homeDir, ownerId).devices).toEqual([winner]);
            expect(existsSync(join(c.homeDir, ".android", "avd", avdName + ".avd"))).toBe(false);

        });
    });
});

describe.each(["source", "emitted"] as const)("direct Android stop completion through %s MCP", route => {
    const options = route === "emitted" ? { entrypoint: join(project, "dist/device-lab-mcp/server.mjs") } : {};

    it("native stop evidence rejects failed, malformed and offline inventory, preserves recovery data, then permits a trustworthy retry", async () => {
        await withAndroidLifecycleFixture("stop-inventory-" + route, async (c, ownerId) => {
            const deviceId = "android-stop-facts", serial = "emulator-5678", avdName = `ccc-${ownerId}-stop-facts`;
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Stop Facts", avdName, port: 5678, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(created.isError, toolText(created)).not.toBe(true);
            const state = androidRawState(c.homeDir, ownerId);
            const original = { ...state.devices[0], status: "running", appium: { sessionId: "recoverable-appium" }, recording: { active: false, remotePath: "/sdcard/recoverable.mp4" }, extra: { raw: "recoverable" } };
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...state, devices: [original] }));
            writeFileSync(join(c.homeDir, "fake-adb-active-" + serial), avdName);
            for (const [marker, content] of [
                ["fake-adb-devices-fail", "1"], ["fake-adb-devices-headerless", "1"],
                ["fake-adb-devices-truncated", "1"], ["fake-adb-target-offline", serial], ["fake-android-avd-query-fail", "1"],
            ]) {
                writeFileSync(join(c.homeDir, marker), content);
                const before = readFileSync(c.logPath, "utf8");
                try {
                    const refused = await c.client.callTool({ name: "stop", arguments: { deviceId } });
                    expect(refused.isError, toolText(refused)).toBe(true);
                    expect(toolText(refused)).toContain("android-emulator-stop-unconfirmed");
                    expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "running", appium: original.appium, recording: original.recording, extra: original.extra });
                    expect(androidRawState(c.homeDir, ownerId).devices[0]).not.toHaveProperty("lifecycle");
                    expect(existsSync(join(c.homeDir, ".android", "avd", avdName + ".avd"))).toBe(true);
                    expect(readFileSync(c.logPath, "utf8").slice(before.length)).not.toContain(`adb -s ${serial} emu kill`);
                } finally { rmSync(join(c.homeDir, marker), { force: true }); }
            }
            const stopped = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(stopped.isError, toolText(stopped)).not.toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "stopped", runtime: null, appium: null, recording: original.recording });
            const deleted = await c.client.callTool({ name: "delete", arguments: { deviceId, deleteAvd: true, confirmDestructive: true } });
            expect(deleted.isError, toolText(deleted)).not.toBe(true); expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
        }, options);
    });

    it("native forced delete preserves registered state and AVD artifacts after failed inventory, then removes only the confirmed target", async () => {
        await withAndroidLifecycleFixture("delete-inventory-" + route, async (c, ownerId) => {
            const deviceId = "android-delete-facts", serial = "emulator-5678", avdName = `ccc-${ownerId}-delete-facts`;
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Delete Facts", avdName, port: 5678, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(created.isError, toolText(created)).not.toBe(true);
            const state = androidRawState(c.homeDir, ownerId), original = { ...state.devices[0], status: "running", recording: { active: false, remotePath: "/sdcard/preserve.mp4" }, appium: { sessionId: "preserve" } };
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...state, devices: [original] }));
            writeFileSync(join(c.homeDir, "fake-adb-active-" + serial), avdName);
            writeFileSync(join(c.homeDir, "fake-adb-devices-fail"), "1");
            try {
                const refused = await c.client.callTool({ name: "delete", arguments: { deviceId, force: true, deleteAvd: true, confirmDestructive: true } });
                expect(refused.isError, toolText(refused)).toBe(true);
                expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "running", recording: original.recording, appium: original.appium });
                expect(existsSync(join(c.homeDir, ".android", "avd", avdName + ".avd"))).toBe(true);
                expect(readFileSync(c.logPath, "utf8")).not.toContain(`adb -s ${serial} emu kill`);
            } finally { rmSync(join(c.homeDir, "fake-adb-devices-fail"), { force: true }); }
            const deleted = await c.client.callTool({ name: "delete", arguments: { deviceId, force: true, deleteAvd: true, confirmDestructive: true } });
            expect(deleted.isError, toolText(deleted)).not.toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices).toEqual([]);
            expect(existsSync(join(c.homeDir, ".android", "avd", avdName + ".avd"))).toBe(false);
        }, options);
    });

    it("native foreign serial identity prevents both recorder pkill and emulator kill before an exact-target retry", async () => {
        await withAndroidLifecycleFixture("foreign-serial-" + route, async (c, ownerId) => {
            const deviceId = "android-serial-reused", serial = "emulator-5678", avdName = `ccc-${ownerId}-serial-reused`;
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Serial Reused", avdName, port: 5678, systemImage: ANDROID_SYSTEM_IMAGE } });
            expect(created.isError, toolText(created)).not.toBe(true);
            const state = androidRawState(c.homeDir, ownerId), original = { ...state.devices[0], status: "running", recording: { active: true, remotePath: "/sdcard/preserve.mp4" }, appium: { sessionId: "preserve" } };
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...state, devices: [original] }));
            const activePath = join(c.homeDir, "fake-adb-active-" + serial);
            writeFileSync(activePath, "foreign_avd");
            const before = readFileSync(c.logPath, "utf8");
            // Its own emulator is off: the record says so afterwards, and the other one goes on.
            const off = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(off.isError, toolText(off)).not.toBe(true);
            expect(readFileSync(c.logPath, "utf8").slice(before.length)).not.toContain(`adb -s ${serial} shell pkill`);
            expect(readFileSync(c.logPath, "utf8").slice(before.length)).not.toContain(`adb -s ${serial} emu kill`);
            expect(readFileSync(activePath, "utf8")).toBe("foreign_avd");
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "stopped" });
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...state, devices: [original] }));
            // The AVD may change after admission. Exercise each serial effect's
            // own identity check with and without the recorder cleanup phase.
            for (const recordingActive of [true, false]) {
                const current = androidRawState(c.homeDir, ownerId);
                writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...current, devices: [{ ...current.devices[0], recording: { ...original.recording, active: recordingActive } }] }));
                writeFileSync(activePath, avdName);
                writeFileSync(join(c.homeDir, "fake-stop-reuse-after-identity"), "1");
                const changed = await c.client.callTool({ name: "stop", arguments: { deviceId } });
                expect(changed.isError, toolText(changed)).toBe(true);
                expect(readFileSync(activePath, "utf8")).toBe("foreign_avd");
                expect(readFileSync(c.logPath, "utf8").slice(before.length)).not.toContain(`adb -s ${serial} shell pkill`);
                expect(readFileSync(c.logPath, "utf8").slice(before.length)).not.toContain(`adb -s ${serial} emu kill`);
            }
            const current = androidRawState(c.homeDir, ownerId);
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...current, devices: [{ ...current.devices[0], recording: original.recording }] }));
            writeFileSync(activePath, avdName);
            const stopped = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(stopped.isError, toolText(stopped)).not.toBe(true);
            const effects = readFileSync(c.logPath, "utf8").slice(before.length);
            expect(effects.match(new RegExp(`adb -s ${serial} shell pkill`, "g"))).toHaveLength(1);
            expect(effects.match(new RegExp(`adb -s ${serial} emu kill`, "g"))).toHaveLength(1);
            expect(existsSync(activePath)).toBe(false);
        }, options);
    });

    it("native stale recorder no-match permits emulator stop while nonzero emulator kill still fails", async () => {
        await withAndroidLifecycleFixture("stale-recorder-" + route, async (c, ownerId) => {
            const deviceId = "android-stale-recorder", serial = "emulator-5678", avdName = `ccc-${ownerId}-stale-recorder`;
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Stale Recorder", avdName, port: 5678 } });
            expect(created.isError, toolText(created)).not.toBe(true);
            const state = androidRawState(c.homeDir, ownerId);
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...state, devices: [{ ...state.devices[0], status: "running", recording: { active: true, remotePath: "/sdcard/stale.mp4" }, appium: { sessionId: "old-session" } }] }));
            const activePath = join(c.homeDir, "fake-adb-active-" + serial);
            writeFileSync(activePath, avdName);
            writeFileSync(join(c.homeDir, "fake-adb-pkill-no-match"), "1");
            const before = readFileSync(c.logPath, "utf8");
            const stopped = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(stopped.isError, toolText(stopped)).not.toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "stopped", pid: null, runtime: null, recording: { active: false, remotePath: "/sdcard/stale.mp4", endedAt: expect.any(String) }, appium: null, lifecycle: null });
            const effects = readFileSync(c.logPath, "utf8").slice(before.length);
            const serialEffects = effects.split("\n").filter(line => / shell pkill | emu kill$/.test(line));
            expect(serialEffects).toEqual([`adb -s ${serial} shell pkill -2 screenrecord`, `adb -s ${serial} emu kill`]);
            expect(existsSync(activePath)).toBe(false);

            // An identical nonzero/empty result from emu kill is a real failure,
            // not the recorder command's documented absence result.
            const current = androidRawState(c.homeDir, ownerId);
            writeFileSync(androidStatePath(c.homeDir, ownerId), JSON.stringify({ ...current, devices: [{ ...current.devices[0], status: "running" }] }));
            writeFileSync(activePath, avdName);
            writeFileSync(join(c.homeDir, "fake-adb-emu-kill-fail"), "1");
            try {
                const failed = await c.client.callTool({ name: "stop", arguments: { deviceId } });
                expect(failed.isError, toolText(failed)).toBe(true);
                expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "running", avdName });
                expect(readFileSync(activePath, "utf8")).toBe(avdName);
            } finally { rmSync(join(c.homeDir, "fake-adb-emu-kill-fail"), { force: true }); }
        }, options);
    });

    it("native registered non-prefixed AVD stops but never grants owner artifact deletion", async () => {
        await withAndroidLifecycleFixture("registered-stop-" + route, async (c, ownerId) => {
            const deviceId = "android-registered-host";
            const activePath = join(c.homeDir, "fake-adb-active-emulator-5554");
            rmSync(activePath);
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Registered Host", avdName: "host_pixel", port: 5554 } });
            expect(created.isError, toolText(created)).not.toBe(true);
            writeFileSync(activePath, "host_pixel");
            const stopped = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(stopped.isError, toolText(stopped)).not.toBe(true);
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "stopped", avdName: "host_pixel" });
            expect(readFileSync(c.logPath, "utf8")).toContain("adb -s emulator-5554 emu kill");
            const refused = await c.client.callTool({ name: "delete", arguments: { deviceId, deleteAvd: true, confirmDestructive: true } });
            expect(refused.isError, toolText(refused)).toBe(true); expect(toolText(refused)).toContain("non-owned Android AVD name");
            expect(androidRawState(c.homeDir, ownerId).devices).toHaveLength(1);
            expect(readFileSync(c.logPath, "utf8")).not.toContain("avdmanager delete");
            const deleted = await c.client.callTool({ name: "delete", arguments: { deviceId, confirmDestructive: true } });
            expect(deleted.isError, toolText(deleted)).not.toBe(true);
        }, options);
    });

    it.each(["inventory", "empty-identity"] as const)("native observation expiry after %s refuses the next callback without a zero-timeout dispatch", async phase => {
        await withAndroidLifecycleFixture("stop-native-deadline-" + route, async (c, ownerId) => {
            const deviceId = "android-native-deadline", serial = "emulator-5678", avdName = `ccc-${ownerId}-native-deadline`;
            const created = await c.client.callTool({ name: "create_android_emulator", arguments: { deviceId, name: "Native Deadline", avdName, port: 5678 } });
            expect(created.isError, toolText(created)).not.toBe(true);
            writeFileSync(join(c.homeDir, "fake-adb-active-" + serial), avdName);
            writeFileSync(join(c.homeDir, phase === "inventory" ? "fake-stop-expire-after-inventory" : "fake-stop-expire-after-empty-identity"), "1");
            const before = readFileSync(c.logPath, "utf8");
            const refused = await c.client.callTool({ name: "stop", arguments: { deviceId } });
            expect(refused.isError, toolText(refused)).toBe(true); expect(toolText(refused)).toContain("deadline-exhausted");
            const calls = readFileSync(c.logPath, "utf8").slice(before.length);
            expect(calls).not.toContain("android-avd-liveness process-query");
            expect(calls).not.toContain(`adb -s ${serial} emu kill`);
            if (phase === "inventory") expect(calls).not.toContain(`adb -s ${serial} emu avd`);
            else expect(calls.match(new RegExp(`adb -s ${serial} emu avd`, "g"))).toHaveLength(1);
            expect(androidRawState(c.homeDir, ownerId).devices[0]).toMatchObject({ status: "stopped", avdName });
        }, options);
    });
});
