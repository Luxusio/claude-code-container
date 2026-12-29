import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import nativeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";
import { ownerId } from "@ccc/device-lab/providers/context.mjs";
import { ownerStateFile } from "@ccc/device-lab/providers/state/device-store.mjs";
import { readIosDevices } from "@ccc/device-lab/providers/state/ios-state.mjs";
import { createDeviceObservation } from "@ccc/device-lab/providers/application/device-observation.mjs";
import type { IosObservationPorts } from "@ccc/device-lab/providers/ports/device-observation.mjs";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/providers/state/shared-mutation-lock.mjs";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { dirname, join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchIosAppiumJson, IOS_APPIUM_RESPONSE_LIMIT_BYTES, listIosDevices, performIosAppiumEffect } from "@ccc/device-lab/providers/backends/ios-simulator.mjs";
import { exerciseStaleExternalIosSession, cleanupFakeIosMcpContext, createFakeIosMcpContext, TIMEOUT, type FakeIosMcpContext } from "./helpers/fake-ios-mcp-fixture.js";
import { fakeIosScreenInfo } from "./helpers/fake-png.js";

function simulatorObservationContracts(ports: IosObservationPorts): void {
    createDeviceObservation(ports).owned({ identityOnly: true });
    const { publishObserved: _publication, ...withoutPublication } = ports;
    // @ts-expect-error Simulator reconciliation requires conditional native publication.
    createDeviceObservation(withoutPublication);
    // @ts-expect-error Synchronous observations cannot defer their state publication result.
    createDeviceObservation({ ...ports, publishObserved: async () => undefined });
    void _publication;
}
void simulatorObservationContracts;

function parseToolJson(result: { content?: unknown }) {
    return JSON.parse((((result.content as Array<{ text?: string }> | undefined) ?? [])[0]?.text ?? "{}")) as Record<string, unknown>;
}

/** The product reports a start as soon as the recorder has run for a moment. Its file can come later. */
async function recorderWrote(path: string) {
    await vi.waitFor(() => expect(readFileSync(path, "utf8")).toBe("fakevideo"));
}

describe("direct iOS Appium HTTP transport", () => {
    it("hands over the description of a screen without a picture", async () => {
        const server = createServer((req, res) => {
            res.statusCode = req.url!.endsWith("/screenshot") ? 500 : 200;
            res.end(JSON.stringify({ value: req.url!.endsWith("/source") ? '<Text x="10" y="20"/>' : req.url!.endsWith("/execute/sync") ? fakeIosScreenInfo : { message: "unable to capture screen" } }));
        });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
            expect(await performIosAppiumEffect({ kind: "source", serverUrl, sessionId: "locked", pixels: true })).toEqual({ source: '<Text x="30" y="60"/>' });
        } finally { server.closeAllConnections(); server.close(); }
    });

    it("bounds an accepted request whose server never responds", async () => {
        const server = createServer(() => {});
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as AddressInfo).port;
        try {
            await expect(fetchIosAppiumJson(`http://127.0.0.1:${port}/status`, {
                method: "GET",
                timeoutMs: 25,
            })).rejects.toThrow("Appium request timed out after 25ms");
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it("does not follow Appium redirects", async () => {
        let redirectTargetRequests = 0;
        const redirectTarget = createServer((_req, res) => {
            redirectTargetRequests += 1;
            res.end(JSON.stringify({ value: { ready: true } }));
        });
        await new Promise<void>((resolve) => redirectTarget.listen(0, "127.0.0.1", resolve));
        const redirectTargetPort = (redirectTarget.address() as AddressInfo).port;
        const redirectSource = createServer((_req, res) => {
            res.writeHead(302, { location: `http://127.0.0.1:${redirectTargetPort}/status` });
            res.end();
        });
        await new Promise<void>((resolve) => redirectSource.listen(0, "127.0.0.1", resolve));
        const port = (redirectSource.address() as AddressInfo).port;
        try {
            await expect(fetchIosAppiumJson(`http://127.0.0.1:${port}/status`)).rejects.toThrow("Appium redirect disallowed (HTTP 302)");
            expect(redirectTargetRequests).toBe(0);
        } finally {
            await new Promise<void>((resolve) => redirectSource.close(() => resolve()));
            await new Promise<void>((resolve) => redirectTarget.close(() => resolve()));
        }
    });

    it("rejects an oversized declared Appium response before accumulation", async () => {
        const server = createServer((_req, res) => {
            res.writeHead(200, {
                "content-type": "application/json",
                "content-length": String(IOS_APPIUM_RESPONSE_LIMIT_BYTES + 1),
            });
            res.end("{}");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as AddressInfo).port;
        try {
            await expect(fetchIosAppiumJson(`http://127.0.0.1:${port}/status`)).rejects.toThrow(`Appium response exceeded ${IOS_APPIUM_RESPONSE_LIMIT_BYTES} bytes`);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it("bounds a chunked Appium response without Content-Length", async () => {
        const chunk = Buffer.alloc(1024 * 1024, 0x61);
        const server = createServer((_req, res) => {
            res.writeHead(200, { "content-type": "application/json", "transfer-encoding": "chunked" });
            for (let sent = 0; sent <= IOS_APPIUM_RESPONSE_LIMIT_BYTES; sent += chunk.length) res.write(chunk);
            res.end();
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as AddressInfo).port;
        try {
            await expect(fetchIosAppiumJson(`http://127.0.0.1:${port}/status`)).rejects.toThrow(`Appium response exceeded ${IOS_APPIUM_RESPONSE_LIMIT_BYTES} bytes`);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it("keeps malformed success and HTTP failure diagnostics within 32 KiB", async () => {
        const malformed = "가".repeat(20000);
        const server = createServer((req, res) => {
            res.writeHead(req.url === "/failure" ? 500 : 200, { "content-type": "application/json" });
            res.end(malformed);
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as AddressInfo).port;
        try {
            const result = await fetchIosAppiumJson(`http://127.0.0.1:${port}/success`);
            expect(Buffer.byteLength(String(result.raw || ""), "utf8")).toBeLessThanOrEqual(32 * 1024);
            let failure: unknown;
            try {
                await fetchIosAppiumJson(`http://127.0.0.1:${port}/failure`);
            } catch (error) {
                failure = error;
            }
            expect(failure).toBeInstanceOf(Error);
            expect(Buffer.byteLength((failure as Error).message, "utf8")).toBeLessThanOrEqual(32 * 1024);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

// This fixture executes POSIX shell scripts; portable transport/contract tests remain active on Windows.
describe.skipIf(process.platform === "win32")("device-lab MCP iOS simulator lifecycle with fake simctl (POSIX fixture)", () => {
    let context: FakeIosMcpContext;
    let client: FakeIosMcpContext["client"];
    let homeDir: string;
    let binDir: string;
    let logPath: string;

    function iosStatePath() {
        const ownersRoot = join(homeDir, ".ccc", "devices", "owners");
        return join(ownersRoot, readdirSync(ownersRoot)[0], "ios", "devices.json");
    }

    /** The server stores the end of a recorder at any moment, so this takes the lock of its state. */
    function storeAppium(deviceId: string, appium: unknown) {
        const file = iosStatePath();
        withSharedMutationLock(join(dirname(file), "devices.mutation.lock"), () => {
            const state = JSON.parse(readFileSync(file, "utf8")) as { devices: Array<Record<string, unknown>> };
            writeJsonFileAtomically(file, { ...state, devices: state.devices.map(device => device.id === deviceId ? { ...device, appium } : device) });
        });
    }

    function armStateReplacement(statePath: string, successor: Record<string, unknown>, command = "bootstatus") {
        writeFileSync(join(homeDir, "fake-ios-replace-state-target"), statePath);
        writeFileSync(join(homeDir, "fake-ios-replace-state-source"), `${JSON.stringify({ devices: [successor] }, null, 2)}\n`);
        writeFileSync(join(homeDir, "fake-ios-replace-state-command"), command);
    }

    function disarmStateReplacement() {
        for (const name of ["target", "source", "command", "done"]) {
            rmSync(join(homeDir, `fake-ios-replace-state-${name}`), { force: true });
        }
    }

    beforeEach(async () => {
        context = await createFakeIosMcpContext();
        client = context.client;
        homeDir = context.homeDir;
        binDir = context.binDir;
        logPath = context.logPath;
    }, TIMEOUT);

    afterEach(async () => {
        await cleanupFakeIosMcpContext(context);
    }, TIMEOUT);

    it("reports iOS simctl inventory without booting simulators", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({
            name: "devices",
            arguments: { view: "available", backend: "ios-simulator" },
        });
        expect(inventory.isError).not.toBe(true);
        const payload = JSON.parse(((inventory.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ownerId: string;
            hostSimulators: {
                available: boolean;
                devices: Record<string, Array<{ name: string; udid: string; state: string }>>;
                runtimes: Array<{ identifier: string }>;
                deviceTypes: Array<{ identifier: string }>;
            };
            devices: Array<{ id: string }>;
            discovery: { available: boolean; xcrun: string };
        };
        expect(payload.ownerId).toMatch(/^[a-f0-9]{16}$/);
        expect(payload.discovery).toEqual({ available: true, missing: [], xcrun: join(binDir, "xcrun") });
        expect(payload.hostSimulators.available).toBe(true);
        expect(payload.hostSimulators.runtimes[0].identifier).toBe("com.apple.CoreSimulator.SimRuntime.iOS-17-0");
        expect(payload.hostSimulators.deviceTypes[0].identifier).toBe("com.apple.CoreSimulator.SimDeviceType.iPhone-15");
        expect(payload.devices).toEqual([]);

        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain("xcrun simctl list -j");
        expect(log).not.toContain("xcrun simctl boot ");
        expect(log).not.toContain("xcrun simctl create ");
    });

    it("preserves a successor when simulator observation reaches conditional state publication", () => {
        const previousPath = process.env.PATH;
        const previousLog = process.env.FAKE_IOS_LOG;
        const restoreEnvironment = isolateDeviceLabTestEnvironment(homeDir);
        const originalOpen = nativeFs.openSync;
        let initialRead = false;
        let replaced = false;
        try {
            process.env.PATH = binDir;
            process.env.FAKE_IOS_LOG = logPath;
            const record = {
                id: "observation-target", status: "stopped", udid: "CREATED-IOS-UDID",
                simulatorName: `ccc-${ownerId()}-observation-target`, updatedAt: "2026-10-11T00:00:00.000Z",
            };
            const successor = { ...record, updatedAt: "2026-10-11T00:00:01.000Z", name: "Successor" };
            const statePath = ownerStateFile("ios");
            mkdirSync(dirname(statePath), { recursive: true });
            writeFileSync(statePath, JSON.stringify({ devices: [record] }));
            writeFileSync(join(homeDir, "fake-ios-created-name"), record.simulatorName);
            writeFileSync(join(homeDir, "fake-ios-created-booted"), "");
            // The first read supplies observation's expected record. Replace that exact
            // owned file before the native repository rereads it for publication.
            nativeFs.openSync = (path, flags, mode) => {
                if (path === statePath && !replaced) {
                    if (initialRead) {
                        replaced = true;
                        writeFileSync(statePath, JSON.stringify({ devices: [successor] }));
                    } else initialRead = true;
                }
                return originalOpen(path, flags, mode);
            };
            syncBuiltinESMExports();
            expect(listIosDevices()).toEqual(expect.arrayContaining([expect.objectContaining(successor)]));
            expect(replaced).toBe(true);
            expect(readIosDevices()).toEqual([successor]);
        } finally {
            nativeFs.openSync = originalOpen;
            syncBuiltinESMExports();
            restoreEnvironment();
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
            if (previousLog === undefined) delete process.env.FAKE_IOS_LOG;
            else process.env.FAKE_IOS_LOG = previousLog;
        }
    });


    // Hundreds of processes one after the other: at a load of 80 they need more than the usual 30 seconds.
    it("creates, boots, stops, and deletes owner-prefixed iOS simulators only when explicit", { timeout: 4 * TIMEOUT }, async () => {
        const inventory = await client.callTool({
            name: "devices",
            arguments: { view: "available", backend: "ios-simulator" },
        });
        const ownerId = (JSON.parse(((inventory.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string }).ownerId;
        const simulatorName = `ccc-${ownerId}-iphone-owned`;
        const ownedDeviceId = `ios-iphone-owned-${Date.now()}`;

        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                name: "iPhone Owned",
                deviceId: ownedDeviceId,
                simulatorName,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);
        const created = JSON.parse(((create.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { deviceId: string; simulatorName: string; udid: string; provisioning: string; status: string };
        };
        expect(created.device).toEqual(expect.objectContaining({
            deviceId: ownedDeviceId,
            simulatorName,
            udid: "CREATED-IOS-UDID",
            provisioning: "created",
            status: "stopped",
        }));

        const start = await client.callTool({
            name: "start",
            arguments: { deviceId: ownedDeviceId, bootTimeoutMs: 1000 },
        });
        expect(start.isError).not.toBe(true);
        const started = JSON.parse(((start.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { status: string; bootReady: boolean };
            boot: { ready: boolean };
        };
        expect(started.boot.ready).toBe(true);
        expect(started.device.status).toBe("booted");
        expect(started.device.bootReady).toBe(true);

        const openUrl = await client.callTool({
            name: "open_url",
            arguments: { deviceId: ownedDeviceId, url: "https://example.test/ios" },
        });
        expect(openUrl.isError).not.toBe(true);
        const openUrlPayload = JSON.parse(((openUrl.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            openedUrl: string;
            provider: string;
        };
        expect(openUrlPayload).toEqual(expect.objectContaining({
            openedUrl: "https://example.test/ios",
            provider: "simctl",
        }));

        const installApp = await client.callTool({
            name: "install_app",
            arguments: { deviceId: ownedDeviceId, path: "/tmp/Test.app" },
        });
        expect(installApp.isError).not.toBe(true);
        expect(parseToolJson(installApp)).toEqual(expect.objectContaining({
            installed: "/tmp/Test.app",
            stdout: "",
            stderr: "",
        }));

        const launchApp = await client.callTool({
            name: "launch_app",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Test" },
        });
        expect(launchApp.isError).not.toBe(true);
        expect(parseToolJson(launchApp)).toEqual(expect.objectContaining({
            launched: "com.example.Test",
            stdout: "com.example.Test: 123\n",
            stderr: "",
        }));

        const commonInstall = await client.callTool({
            name: "install_app",
            arguments: { deviceId: ownedDeviceId, path: "/tmp/Common.app" },
        });
        expect(commonInstall.isError).not.toBe(true);
        expect(parseToolJson(commonInstall)).toEqual(expect.objectContaining({
            installed: "/tmp/Common.app",
            stdout: "",
            stderr: "",
        }));

        const commonLaunch = await client.callTool({
            name: "launch_app",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Common" },
        });
        expect(commonLaunch.isError).not.toBe(true);
        expect(parseToolJson(commonLaunch)).toEqual(expect.objectContaining({
            launched: "com.example.Common",
            stdout: "com.example.Common: 123\n",
            stderr: "",
        }));

        const stopApp = await client.callTool({
            name: "stop_app",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Test" },
        });
        expect(stopApp.isError).not.toBe(true);
        expect(JSON.parse(((stopApp.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            stopped: "com.example.Test",
            provider: "simctl",
        }));

        const iosContainerRoot = join(homeDir, "ios-app-container");
        mkdirSync(iosContainerRoot, { recursive: true });
        const clearAppData = await client.callTool({
            name: "clear_app_data",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Test", confirmDestructive: true },
        });
        expect(clearAppData.isError, (clearAppData.content as Array<{ text?: string }>)[0]?.text ?? "").not.toBe(true);
        expect(JSON.parse(((clearAppData.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            reset: { appId: "com.example.Test", containerType: "data" },
            provider: "simctl-app-container",
        }));

        const uninstallApp = await client.callTool({
            name: "uninstall_app",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Test", confirmDestructive: true },
        });
        expect(uninstallApp.isError).not.toBe(true);
        expect(JSON.parse(((uninstallApp.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            uninstalled: "com.example.Test",
            provider: "simctl",
        }));

        const advancedIosCalls: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
            ["permission", { action: "grant", deviceId: ownedDeviceId, appId: "com.example.Test", permission: "camera" }, { provider: "simctl", permission: { appId: "com.example.Test", service: "camera", action: "grant" } }],
            ["permission", { action: "revoke", deviceId: ownedDeviceId, appId: "com.example.Test", permission: "camera" }, { provider: "simctl", permission: { appId: "com.example.Test", service: "camera", action: "revoke" } }],
            ["set_location", { deviceId: ownedDeviceId, latitude: 37.7749, longitude: -122.4194 }, { provider: "simctl", location: { latitude: 37.7749, longitude: -122.4194 } }],
            ["clipboard", { deviceId: ownedDeviceId, text: "ios clip" }, { provider: "simctl", clipboard: { set: true } }],
            ["clipboard", { deviceId: ownedDeviceId }, { provider: "simctl", text: "", status: 0 }],
            ["wait_for_app", { deviceId: ownedDeviceId, appId: "com.example.Test", timeoutMs: 1000, intervalMs: 50 }, { provider: "simctl", appId: "com.example.Test", running: true }],
        ] as const;
        for (const [name, callArgs, expectedPayload] of advancedIosCalls) {
            const action = await client.callTool({ name, arguments: callArgs });
            expect(action.isError).not.toBe(true);
            expect(parseToolJson(action)).toEqual(expect.objectContaining(expectedPayload));
        }

        const localUploadPath = join(homeDir, "ios-upload.txt");
        const localDownloadPath = join(homeDir, "ios-download.txt");
        writeFileSync(localUploadPath, "ios upload content");
        const upload = await client.callTool({
            name: "upload",
            arguments: { deviceId: ownedDeviceId, localPath: localUploadPath, remotePath: "/Documents/uploaded.txt", appId: "com.example.Test" },
        });
        expect(upload.isError, (upload.content as Array<{ text?: string }>)[0].text).not.toBe(true);
        const uploadPayload = JSON.parse(((upload.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            uploaded: { remotePath: string; appId: string; containerType: string };
            containerRoot: string;
        };
        expect(uploadPayload.uploaded).toEqual(expect.objectContaining({
            remotePath: "Documents/uploaded.txt",
            appId: "com.example.Test",
            containerType: "data",
        }));
        expect(uploadPayload.containerRoot).toBe(iosContainerRoot);
        expect(readFileSync(join(iosContainerRoot, "Documents/uploaded.txt"), "utf-8")).toBe("ios upload content");

        writeFileSync(join(iosContainerRoot, "Documents/.hidden"), "abc");
        const files = await client.callTool({ name: "list_files", arguments: {
            deviceId: ownedDeviceId, path: "Documents", appId: "com.example.Test",
        } });
        expect(files.isError, JSON.stringify(files)).not.toBe(true);
        expect(parseToolJson(files)).toEqual({ entries: expect.arrayContaining([
            expect.objectContaining({ name: "uploaded.txt", type: "file" }),
            expect.objectContaining({ name: ".hidden", type: "file" }),
        ]) });
        const limitedFiles = await client.callTool({ name: "list_files", arguments: {
            deviceId: ownedDeviceId, path: "Documents", appId: "com.example.Test", limit: 1,
        } });
        expect(parseToolJson(limitedFiles)).toMatchObject({ entries: [expect.any(Object)], truncated: true });
        const nonDirectoryListing = await client.callTool({ name: "list_files", arguments: {
            deviceId: ownedDeviceId, path: "Documents/uploaded.txt", appId: "com.example.Test",
        } });
        expect(nonDirectoryListing.isError).toBe(true);
        expect(parseToolJson(nonDirectoryListing)).toMatchObject({
            ok: false, error: "list-files-container-read-failed", detail: "list-files-container-changed",
        });
        expect(parseToolJson(nonDirectoryListing)).not.toHaveProperty("entries");
        expect(readFileSync(join(iosContainerRoot, "Documents/uploaded.txt"), "utf8")).toBe("ios upload content");
        for (const [invalid, expectedError] of [
            [{ path: "Documents" }, "list-files-bundle-id-required"],
            [{ path: "../", appId: "com.example.Test" }, "list-files-container-escape"],
            [{ path: "absent", appId: "com.example.Test" }, "Unable to resolve iOS app container path"],
        ] as const) {
            const refused = await client.callTool({ name: "list_files", arguments: { deviceId: ownedDeviceId, ...invalid } });
            expect(refused.isError, JSON.stringify(refused)).toBe(true);
            expect((refused.content as Array<{ text?: string }>)[0].text).toContain(expectedError);
        }

        const download = await client.callTool({
            name: "download",
            arguments: { deviceId: ownedDeviceId, remotePath: "Documents/uploaded.txt", localPath: localDownloadPath, appId: "com.example.Test" },
        });
        expect(download.isError).not.toBe(true);
        expect(parseToolJson(download)).toEqual(expect.objectContaining({
            downloaded: { remotePath: "Documents/uploaded.txt", localPath: localDownloadPath, appId: "com.example.Test", containerType: "data" },
            containerRoot: iosContainerRoot,
            provider: "simctl-app-container",
        }));
        expect(readFileSync(localDownloadPath, "utf-8")).toBe("ios upload content");

        const missingBundleUpload = await client.callTool({
            name: "upload",
            arguments: { deviceId: ownedDeviceId, localPath: localUploadPath, remotePath: "Documents/missing.txt" },
        });
        expect(missingBundleUpload.isError).toBe(true);
        expect((missingBundleUpload.content as Array<{ text?: string }>)[0].text).toContain("upload requires bundleId");

        const missingLocalUpload = await client.callTool({
            name: "upload",
            arguments: { deviceId: ownedDeviceId, localPath: join(homeDir, "missing-upload.txt"), remotePath: "Documents/missing.txt", appId: "com.example.Test" },
        });
        expect(missingLocalUpload.isError).toBe(true);
        expect((missingLocalUpload.content as Array<{ text?: string }>)[0].text).toContain("upload-local-path-does-not-exist");

        const escapingUpload = await client.callTool({
            name: "upload",
            arguments: { deviceId: ownedDeviceId, localPath: localUploadPath, remotePath: "../escape.txt", appId: "com.example.Test" },
        });
        expect(escapingUpload.isError).toBe(true);
        expect((escapingUpload.content as Array<{ text?: string }>)[0].text).toContain("Refusing path outside iOS app container");

        const outsideContainerDir = join(homeDir, "outside-ios-container");
        mkdirSync(outsideContainerDir, { recursive: true });
        writeFileSync(join(outsideContainerDir, "outside.txt"), "outside");
        symlinkSync(outsideContainerDir, join(iosContainerRoot, "Links"));
        const symlinkUpload = await client.callTool({
            name: "upload",
            arguments: { deviceId: ownedDeviceId, localPath: localUploadPath, remotePath: "Links/new-dir/escape.txt", appId: "com.example.Test" },
        });
        expect(symlinkUpload.isError).toBe(true);
        expect((symlinkUpload.content as Array<{ text?: string }>)[0].text).toContain("escapes the container");
        expect(existsSync(join(outsideContainerDir, "new-dir"))).toBe(false);

        const symlinkDownload = await client.callTool({
            name: "download",
            arguments: { deviceId: ownedDeviceId, remotePath: "Links/outside.txt", localPath: join(homeDir, "symlink-download.txt"), appId: "com.example.Test" },
        });
        expect(symlinkDownload.isError).toBe(true);
        expect((symlinkDownload.content as Array<{ text?: string }>)[0].text).toContain("escapes the container");

        const escapedFiles = await client.callTool({ name: "list_files", arguments: {
            deviceId: ownedDeviceId, path: "Links", appId: "com.example.Test",
        } });
        expect(escapedFiles.isError, JSON.stringify(escapedFiles)).toBe(true);
        expect(JSON.stringify(escapedFiles)).not.toContain('"entries"');

        const reset = await client.callTool({
            name: "clear_app_data",
            arguments: { deviceId: ownedDeviceId, appId: "com.example.Test", confirmDestructive: true },
        });
        expect(reset.isError).not.toBe(true);
        const resetPayload = JSON.parse(((reset.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            reset: { appId: string; containerType: string };
            containerRoot: string;
        };
        expect(resetPayload.reset).toEqual({ appId: "com.example.Test", containerType: "data" });
        expect(resetPayload.containerRoot).toBe(iosContainerRoot);
        expect(() => readFileSync(join(iosContainerRoot, "Documents/uploaded.txt"), "utf-8")).toThrow();

        const missingRemoteDownload = await client.callTool({
            name: "download",
            arguments: { deviceId: ownedDeviceId, remotePath: "Documents/uploaded.txt", localPath: join(homeDir, "missing-download.txt"), appId: "com.example.Test" },
        });
        expect(missingRemoteDownload.isError).toBe(true);
        expect((missingRemoteDownload.content as Array<{ text?: string }>)[0].text).toContain("remotePath does not exist");

        const screenshot = await client.callTool({
            name: "screenshot",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(screenshot.isError).not.toBe(true);
        expect((screenshot.content as Array<{ type: string; data: string; mimeType: string }>)[0]).toEqual({
            type: "image",
            data: Buffer.from("fakepng").toString("base64"),
            mimeType: "image/png",
        });
        const screenshotLog = readFileSync(logPath, "utf-8");
        const screenshotPath = screenshotLog.match(/simctl io \S+ screenshot (\S+)/)?.[1];
        expect(screenshotPath).toMatch(/ccc-ios-screenshot-/);
        expect(existsSync(screenshotPath || "")).toBe(false);

        const initialRecordStatus = await client.callTool({
            name: "record_video",
            arguments: { action: "status", deviceId: ownedDeviceId },
        });
        expect(initialRecordStatus.isError).not.toBe(true);
        const initialRecordPayload = JSON.parse(((initialRecordStatus.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            recording: unknown;
            provider: string;
        };
        expect(initialRecordPayload.recording).toBeNull();
        expect(initialRecordPayload.provider).toBe("simctl-recordVideo");

        const stopWithoutRecording = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId },
        });
        expect(stopWithoutRecording.isError).toBe(true);
        expect((stopWithoutRecording.content as Array<{ text?: string }>)[0].text).toContain("No iOS Simulator recording active");

        const customRecordingPath = join(homeDir, "custom-ios-recording.mp4");
        rmSync(customRecordingPath, { force: true });
        writeFileSync(customRecordingPath, "original");
        const recordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: customRecordingPath },
        });
        expect(recordStart.isError, JSON.stringify(recordStart)).not.toBe(true);
        const recordStartPayload = JSON.parse(((recordStart.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deviceId: string;
            recording: { active: boolean; provider: string; runtimeId: string; processIdentity: { pid: number; startToken: string; commandHash: string }; localPath: string; stagingPath: string };
        };
        expect(recordStartPayload.deviceId).toBe(ownedDeviceId);
        expect(recordStartPayload.recording).toEqual(expect.objectContaining({
            active: true,
            provider: "simctl-recordVideo",
            runtimeId: expect.any(String),
            processIdentity: expect.objectContaining({
                pid: expect.any(Number),
                startToken: expect.any(String),
                commandHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
            localPath: customRecordingPath,
            stagingPath: expect.stringMatching(/\/\.recording-stage-[^/]+\/payload$/),
        }));

        const duplicateRecordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId },
        });
        expect(duplicateRecordStart.isError).toBe(true);
        expect((duplicateRecordStart.content as Array<{ text?: string }>)[0].text).toContain("iOS Simulator recording already active");

        const activeRecordStatus = await client.callTool({
            name: "record_video",
            arguments: { action: "status", deviceId: ownedDeviceId },
        });
        const activeRecordPayload = JSON.parse(((activeRecordStatus.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            recording: { active: boolean; provider: string };
        };
        expect(activeRecordPayload.recording).toEqual(expect.objectContaining({ active: true, provider: "simctl-recordVideo" }));

        await recorderWrote(recordStartPayload.recording.stagingPath);
        writeFileSync(recordStartPayload.recording.stagingPath, "");
        const rejectedRecordStop = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId },
        });
        expect(rejectedRecordStop.isError).toBe(true);
        expect((rejectedRecordStop.content as Array<{ text?: string }>)[0].text).toContain("ended without a video");
        expect(readFileSync(customRecordingPath, "utf8")).toBe("original");
        const lostRecordStatus = await client.callTool({
            name: "record_video",
            arguments: { action: "status", deviceId: ownedDeviceId },
        });
        expect(parseToolJson(lostRecordStatus).recording).toBeNull();
        const secondRecordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: customRecordingPath },
        });
        expect(secondRecordStart.isError, JSON.stringify(secondRecordStart)).not.toBe(true);
        const secondStagingPath = parseToolJson(secondRecordStart).recording.stagingPath;
        await recorderWrote(secondStagingPath);
        writeFileSync(secondStagingPath, "fakevideo");
        const recordStop = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId },
        });
        expect(recordStop.isError, JSON.stringify(recordStop)).not.toBe(true);
        const recordStopPayload = JSON.parse(((recordStop.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            stopped: boolean;
            provider: string;
            recording: { active: boolean; provider: string; localPath: string };
            device: { recording: unknown };
        };
        expect(recordStopPayload.stopped).toBe(true);
        expect(recordStopPayload.provider).toBe("simctl-recordVideo");
        expect(recordStopPayload.recording).toEqual(expect.objectContaining({
            active: false,
            provider: "simctl-recordVideo",
            localPath: customRecordingPath,
        }));
        expect(recordStopPayload.device.recording).toBeNull();
        expect(readFileSync(customRecordingPath, "utf8")).toBe("fakevideo");

        writeFileSync(join(homeDir, "fake-ios-record-fail-once"), "1");
        const failedRecordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: join(homeDir, "fail-immediate-ios-recording.mp4") },
        });
        expect(failedRecordStart.isError, JSON.stringify(failedRecordStart)).toBe(true);
        expect((failedRecordStart.content as Array<{ text?: string }>)[0].text).toContain("recorder exited before it was ready");
        const statusAfterFailedStart = await client.callTool({
            name: "record_video",
            arguments: { action: "status", deviceId: ownedDeviceId },
        });
        expect(JSON.parse(((statusAfterFailedStart.content as Array<{ text?: string }>)[0].text ?? "{}")).recording).toBeNull();

        writeFileSync(join(homeDir, "fake-ios-record-natural-exit-once"), "1");
        writeFileSync(join(homeDir, "fake-ios-record-held"), "1");
        const naturalExitRecordingPath = join(homeDir, "natural-exit-ios-recording.mp4");
        const naturalExitStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: naturalExitRecordingPath },
        });
        expect(naturalExitStart.isError, (naturalExitStart.content as Array<{ text?: string }>)[0].text).not.toBe(true);
        rmSync(join(homeDir, "fake-ios-record-held"));
        await vi.waitFor(async () => {
            const status = await client.callTool({ name: "record_video", arguments: { action: "status", deviceId: ownedDeviceId } });
            expect(parseToolJson(status).recording).toEqual(expect.objectContaining({ active: false, localPath: naturalExitRecordingPath }));
        }, { interval: 100 });
        const naturalExitStop = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId },
        });
        expect(naturalExitStop.isError, JSON.stringify(naturalExitStop)).not.toBe(true);
        expect(readFileSync(naturalExitRecordingPath, "utf8")).toBe("fakevideo");

        const legacyRecordingSource = join(homeDir, "legacy-ios-recording.mp4");
        const legacyRecordingDestination = join(homeDir, "legacy-ios-recording-final.mp4");
        writeFileSync(legacyRecordingSource, "legacy-video");
        const legacyStatePath = join(homeDir, ".ccc", "devices", "owners", ownerId, "ios", "devices.json");
        const legacyState = JSON.parse(readFileSync(legacyStatePath, "utf8")) as { devices: Array<{ id: string; recording?: unknown }> };
        const legacyDevice = legacyState.devices.find((device) => device.id === ownedDeviceId);
        expect(legacyDevice).toBeDefined();
        legacyDevice!.recording = {
            active: false,
            provider: "simctl-recordVideo",
            runtimeId: "legacy-recording-runtime",
            localPath: legacyRecordingSource,
            startedAt: "2026-07-13T00:00:00.000Z",
        };
        writeFileSync(legacyStatePath, `${JSON.stringify(legacyState, null, 2)}\n`);
        const legacyRecordStop = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId, localPath: legacyRecordingDestination },
        });
        expect(legacyRecordStop.isError, (legacyRecordStop.content as Array<{ text?: string }>)[0].text).not.toBe(true);
        expect(readFileSync(legacyRecordingDestination, "utf8")).toBe("legacy-video");

        const stopCleanupRecordingPath = join(homeDir, "stop-cleanup-ios-recording.mp4");
        const stopCleanupRecordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: stopCleanupRecordingPath },
        });
        expect(stopCleanupRecordStart.isError, JSON.stringify(stopCleanupRecordStart)).not.toBe(true);
        const stopCleanupRecording = parseToolJson(stopCleanupRecordStart).recording as { runtimeId: string; stagingPath: string };
        await recorderWrote(stopCleanupRecording.stagingPath);

        const session = await client.callTool({
            name: "status",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(session.isError).not.toBe(true);
        const sessionPayload = JSON.parse(((session.content as Array<{ text?: string }>)[0].text ?? "{}")).automation as {
            deviceId: string;
            appium: { available: boolean; appium: string; xcuitestDriver: string; xcodebuild: string; xcrun: string; missing: string[] };
            session: unknown;
            automationName: string;
            lazy: boolean;
        };
        expect(sessionPayload.appium).toEqual({
            available: true,
            missing: [],
            appium: join(binDir, "appium"),
            xcuitestDriver: join(homeDir, ".appium/node_modules/appium-xcuitest-driver"),
            xcodebuild: join(binDir, "xcodebuild"),
            xcrun: join(binDir, "xcrun"),
        });
        expect(sessionPayload.session).toBeNull();
        expect(sessionPayload.deviceId).toBe(ownedDeviceId);
        expect(sessionPayload.automationName).toBe("XCUITest");
        expect(sessionPayload.lazy).toBe(true);

        const dumpUi = await client.callTool({
            name: "ui",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(dumpUi.isError).not.toBe(true);
        const dumpPayload = JSON.parse(((dumpUi.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            provider: string;
            source: string;
            sessionId: string;
            serverUrl: string;
        };
        expect(dumpPayload.provider).toBe("appium-xcuitest");
        expect(dumpPayload.source).toContain("XCUIElementTypeApplication");
        expect(dumpPayload.sessionId).toBe("IOS-SESSION-1");

        const statusAfterDump = await client.callTool({
            name: "status",
            arguments: { deviceId: ownedDeviceId },
        });
        const statusAfterDumpPayload = JSON.parse(((statusAfterDump.content as Array<{ text?: string }>)[0].text ?? "{}")).automation as {
            session: { runtimeId: string; processOwner: string; startedBy: string; sessionId: string; serverUrl: string; serverPid: number; processIdentity: { pid: number; startToken: string; commandHash: string } };
        };
        expect(statusAfterDumpPayload.session.runtimeId).toMatch(/^[0-9a-f-]{36}$/);
        expect(statusAfterDumpPayload.session.processOwner).toBe("device-lab-mcp");
        expect(statusAfterDumpPayload.session.startedBy).toBe("direct-provider");
        expect(statusAfterDumpPayload.session.sessionId).toBe("IOS-SESSION-1");
        expect(statusAfterDumpPayload.session.serverUrl).toBe(dumpPayload.serverUrl);
        expect(statusAfterDumpPayload.session.processIdentity).toEqual(expect.objectContaining({
            pid: statusAfterDumpPayload.session.serverPid,
            startToken: expect.any(String),
            commandHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }));

        // A healthy session needs one fresh server check plus its session check.
        const beforeReadyReuse = readFileSync(logPath, "utf-8").length;
        const healthyReuse = await client.callTool({ name: "ui", arguments: { deviceId: ownedDeviceId } });
        expect(healthyReuse.isError, JSON.stringify(healthyReuse)).not.toBe(true);
        const readyReuseLog = readFileSync(logPath, "utf-8").slice(beforeReadyReuse);
        expect((readyReuseLog.match(/appium-http GET \/status\n/g) || []).length).toBe(1);
        expect((readyReuseLog.match(/appium-http GET \/session\/IOS-SESSION-1\/timeouts\n/g) || []).length).toBe(1);
        expect(readyReuseLog).not.toContain("appium-http POST /session");

        const externalReuse = await exerciseStaleExternalIosSession(context, "ios", ownedDeviceId);
        expect(externalReuse.result.isError, JSON.stringify(externalReuse.result)).not.toBe(true);
        const externalRequests = externalReuse.log.split("\n").filter((line) => line.startsWith("appium-http "));
        expect(externalRequests).toEqual([
            "appium-http GET /status",
            `appium-http GET /session/${externalReuse.previousSessionId}/timeouts`,
            "appium-http POST /session",
            "appium-http GET /session/IOS-SESSION-2/source",
            "appium-http POST /session/IOS-SESSION-2/execute/sync",
            "appium-http GET /session/IOS-SESSION-2/screenshot",
        ]);
        expect(externalReuse.log).not.toContain("appium server --port");
        expect(externalReuse.log).not.toContain("appium-server-sigint");

        // Failed health must not authorize reuse of the old session. A new
        // owned server is started and must pass its own readiness check.
        writeFileSync(join(homeDir, "fail-ios-status-once"), "1");
        const beforeFailedStatus = readFileSync(logPath, "utf-8").length;
        const healthRecovered = await client.callTool({ name: "ui", arguments: { deviceId: ownedDeviceId } });
        expect(healthRecovered.isError, JSON.stringify(healthRecovered)).not.toBe(true);
        const failedStatusLog = readFileSync(logPath, "utf-8").slice(beforeFailedStatus);
        expect((failedStatusLog.match(/appium-http GET \/status\n/g) || []).length).toBe(2);
        expect(failedStatusLog).toContain("appium-http POST /session");
        expect(failedStatusLog.slice(0, failedStatusLog.indexOf("appium-http POST /session"))).not.toContain("appium-http GET /session/");

        const statePath = join(homeDir, ".ccc", "devices", "owners", ownerId, "ios", "devices.json");
        const originalState = readFileSync(statePath, "utf-8");
        const forgedState = JSON.parse(originalState) as { devices: Array<{
            id: string;
            appium?: { processIdentity?: { commandHash?: string } };
        }> };
        const forgedDevice = forgedState.devices.find((device) => device.id === ownedDeviceId);
        expect(forgedDevice?.appium?.processIdentity).toBeDefined();
        forgedDevice!.appium!.processIdentity!.commandHash = "0".repeat(64);
        writeFileSync(statePath, `${JSON.stringify(forgedState, null, 2)}\n`);
        writeFileSync(join(homeDir, "stale-ios-session"), "1");
        const deleteCountBeforeMismatch = (readFileSync(logPath, "utf-8").match(/appium-http DELETE /g) || []).length;
        const mismatchedRecovery = await client.callTool({
            name: "ui",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(mismatchedRecovery.isError).toBe(true);
        expect(((mismatchedRecovery.content as Array<{ text?: string }>)[0].text ?? "")).toContain("runtime-process-identity-mismatch");
        expect((readFileSync(logPath, "utf-8").match(/appium-http DELETE /g) || []).length).toBe(deleteCountBeforeMismatch);
        writeFileSync(statePath, originalState);

        const reusedDump = await client.callTool({
            name: "ui",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(reusedDump.isError).not.toBe(true);
        expect(((reusedDump.content as Array<{ text?: string }>)[0].text ?? "")).toContain("IOS-SESSION-1");

        writeFileSync(join(homeDir, "stale-ios-session"), "1");
        const staleRecoveredDump = await client.callTool({
            name: "ui",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(staleRecoveredDump.isError, JSON.stringify(staleRecoveredDump)).not.toBe(true);
        const staleRecoveredPayload = JSON.parse(((staleRecoveredDump.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            sessionId: string;
        };
        expect(staleRecoveredPayload.sessionId).toBe("IOS-SESSION-1");
        await new Promise((resolve) => setTimeout(resolve, 100));

        const iosAppiumActions = [
            ["click", { deviceId: ownedDeviceId, x: 10, y: 20 }],
            ["click", { count: 2, deviceId: ownedDeviceId, x: 11, y: 21 }],
            ["long_press", { deviceId: ownedDeviceId, x: 12, y: 22, durationMs: 900 }],
            ["swipe", { deviceId: ownedDeviceId, x1: 10, y1: 20, x2: 30, y2: 40, durationMs: 250 }],
            ["drag", { deviceId: ownedDeviceId, x1: 15, y1: 25, x2: 35, y2: 45, durationMs: 800 }],
            ["type", { deviceId: ownedDeviceId, text: "hello ios" }],
            ["key", { deviceId: ownedDeviceId, key: "Return" }],
            ["home", { deviceId: ownedDeviceId }],
            ["lock", { deviceId: ownedDeviceId }],
            ["unlock", { deviceId: ownedDeviceId }],
            ["set_orientation", { orientation: "landscape", deviceId: ownedDeviceId }],
            ["set_orientation", { deviceId: ownedDeviceId, orientation: "reverse-landscape" }],
            ["wait_for_text", { deviceId: ownedDeviceId, text: "Test", timeoutMs: 1000, intervalMs: 50 }],
        ] as const;
        for (const [name, callArgs] of iosAppiumActions) {
            const action = await client.callTool({ name, arguments: callArgs });
            expect(action.isError, `${name}: ${(action.content as Array<{ text?: string }>)[0]?.text ?? ""}`).not.toBe(true);
        }

        const sourceFailMarker = join(homeDir, "stale-ios-session-source-fail");
        writeFileSync(sourceFailMarker, "1");
        const failedWaitForText = await client.callTool({
            name: "wait_for_text",
            arguments: { deviceId: ownedDeviceId, text: "Never", timeoutMs: 200, intervalMs: 50 },
        });
        expect(failedWaitForText.isError).toBe(true);
        expect((failedWaitForText.content as Array<{ text?: string }>)[0].text).toContain("Appium source request failed");
        rmSync(sourceFailMarker, { force: true });

        const missingIosKey = await client.callTool({
            name: "key",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(missingIosKey.isError).toBe(true);
        expect((missingIosKey.content as Array<{ text?: string }>)[0].text).toContain("key requires exactly one of key or keyCode");

        const invalidOrientation = await client.callTool({
            name: "set_orientation",
            arguments: { deviceId: ownedDeviceId, orientation: "SIDEWAYS" },
        });
        expect(invalidOrientation.isError).toBe(true);
        expect((invalidOrientation.content as Array<{ text?: string }>)[0].text).toContain("requires portrait, landscape, reverse-portrait, or reverse-landscape");

        const unsupportedBattery = await client.callTool({
            name: "set_battery",
            arguments: { deviceId: ownedDeviceId, level: 50, confirmDestructive: true },
        });
        expect(unsupportedBattery.isError).toBe(true);
        expect((unsupportedBattery.content as Array<{ text?: string }>)[0].text).toContain("does not support mobile_set_battery through base simctl");

        const deleteWhileBooted = await client.callTool({
            name: "delete",
            arguments: { deviceId: ownedDeviceId, deleteSimulator: true, confirmDestructive: true },
        });
        expect(deleteWhileBooted.isError).toBe(true);

        const stop = await client.callTool({
            name: "stop",
            arguments: { deviceId: ownedDeviceId },
        });
        expect(stop.isError, JSON.stringify(stop)).not.toBe(true);
        const stoppedPayload = JSON.parse(((stop.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { recording: { active: boolean; runtimeId: string; stagingPath: string }; status: string };
        };
        expect(stoppedPayload.device.status).toBe("stopped");
        expect(stoppedPayload.device.recording).toEqual(expect.objectContaining({
            active: false,
            runtimeId: stopCleanupRecording.runtimeId,
            stagingPath: stopCleanupRecording.stagingPath,
        }));
        expect(existsSync(stopCleanupRecording.stagingPath)).toBe(true);

        const statusAfterDeviceStop = await client.callTool({
            name: "record_video",
            arguments: { action: "status", deviceId: ownedDeviceId },
        });
        expect(JSON.parse(((statusAfterDeviceStop.content as Array<{ text?: string }>)[0].text ?? "{}")).recording).toEqual(expect.objectContaining({ active: false }));

        const finalizeStoppedDeviceRecording = await client.callTool({
            name: "record_video",
            arguments: { action: "stop", deviceId: ownedDeviceId },
        });
        expect(finalizeStoppedDeviceRecording.isError, (finalizeStoppedDeviceRecording.content as Array<{ text?: string }>)[0]?.text ?? "").not.toBe(true);
        expect(readFileSync(stopCleanupRecordingPath, "utf8")).toBe("fakevideo");

        const eraseReset = await client.callTool({
            name: "reset",
            arguments: { deviceId: ownedDeviceId, confirmDestructive: true },
        });
        expect(eraseReset.isError, JSON.stringify(eraseReset)).not.toBe(true);
        const erasePayload = JSON.parse(((eraseReset.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            reset: { eraseSimulator: boolean };
            device: { status: string; bootReady: boolean };
        };
        expect(erasePayload.reset.eraseSimulator).toBe(true);
        expect(erasePayload.device.status).toBe("stopped");
        expect(erasePayload.device.bootReady).toBe(false);

        const deleteCleanupRecordingPath = join(homeDir, "delete-cleanup-ios-recording.mp4");
        const deleteCleanupRecordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId: ownedDeviceId, localPath: deleteCleanupRecordingPath },
        });
        expect(deleteCleanupRecordStart.isError, JSON.stringify(deleteCleanupRecordStart)).not.toBe(true);
        const deleteCleanupRecording = parseToolJson(deleteCleanupRecordStart).recording as { pid: number; stagingPath: string };
        await recorderWrote(deleteCleanupRecording.stagingPath);

        const deleteWithRecording = await client.callTool({
            name: "delete",
            arguments: { deviceId: ownedDeviceId, deleteSimulator: true, confirmDestructive: true },
        });
        expect(deleteWithRecording.isError).toBe(true);
        expect((deleteWithRecording.content as Array<{ text?: string }>)[0].text).toContain("recording is active or pending finalization");

        const eraseWithRecording = await client.callTool({
            name: "reset",
            arguments: { deviceId: ownedDeviceId, confirmDestructive: true },
        });
        expect(eraseWithRecording.isError).toBe(true);
        expect((eraseWithRecording.content as Array<{ text?: string }>)[0].text).toContain("recording is active or pending finalization");

        const deleted = await client.callTool({
            name: "delete",
            arguments: { deviceId: ownedDeviceId, force: true, deleteSimulator: true, confirmDestructive: true },
        });
        expect(deleted.isError, JSON.stringify(deleted)).not.toBe(true);
        const deletedPayload = JSON.parse(((deleted.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deleted: string;
            simulatorDeleted: boolean;
        };
        expect(deletedPayload).toEqual({ deleted: ownedDeviceId, simulatorDeleted: true });
        expect(existsSync(deleteCleanupRecording.stagingPath)).toBe(false);

        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain(`xcrun simctl create ${simulatorName} com.apple.CoreSimulator.SimDeviceType.iPhone-15 com.apple.CoreSimulator.SimRuntime.iOS-17-0`);
        expect(log).toContain("xcrun simctl boot CREATED-IOS-UDID");
        expect(log).toContain("xcrun simctl bootstatus CREATED-IOS-UDID -b");
        expect(log).toContain("xcrun simctl openurl CREATED-IOS-UDID https://example.test/ios");
        expect(log).toContain("xcrun simctl install CREATED-IOS-UDID /tmp/Test.app");
        expect(log).toContain("xcrun simctl launch CREATED-IOS-UDID com.example.Test");
        expect(log).toContain("xcrun simctl install CREATED-IOS-UDID /tmp/Common.app");
        expect(log).toContain("xcrun simctl launch CREATED-IOS-UDID com.example.Common");
        expect(log).toContain("xcrun simctl terminate CREATED-IOS-UDID com.example.Test");
        expect(log).toContain("xcrun simctl uninstall CREATED-IOS-UDID com.example.Test");
        expect(log).toContain("xcrun simctl privacy CREATED-IOS-UDID grant camera com.example.Test");
        expect(log).toContain("xcrun simctl privacy CREATED-IOS-UDID revoke camera com.example.Test");
        expect(log).toContain("xcrun simctl location CREATED-IOS-UDID set 37.7749,-122.4194");
        expect(log).toContain("xcrun simctl pbcopy CREATED-IOS-UDID");
        expect(log).toContain("xcrun simctl pbpaste CREATED-IOS-UDID");
        expect(log).toContain("xcrun simctl spawn CREATED-IOS-UDID pgrep -f com.example.Test");
        expect(log).toContain("xcrun simctl get_app_container CREATED-IOS-UDID com.example.Test data");
        expect(log).toContain("xcrun simctl erase CREATED-IOS-UDID");
        expect(log).toContain("xcrun simctl io CREATED-IOS-UDID screenshot ");
        const recordingStagePaths = [...log.matchAll(/xcrun simctl io CREATED-IOS-UDID recordVideo (\S+)/g)].map((match) => match[1]);
        expect(recordingStagePaths).toHaveLength(6);
        expect(recordingStagePaths.every((path) => path.includes("/.recording-stage-") && path.endsWith("/payload"))).toBe(true);
        expect(recordingStagePaths.every((path) => !existsSync(path))).toBe(true);
        expect(log).toContain("xcrun simctl delete CREATED-IOS-UDID");
        expect(log).toContain("appium server --address 127.0.0.1 --port ");
        expect(log).toContain("appium-http POST /session");
        expect(log).toContain("appium-server-sigint ");
        expect(log).toContain("appium-command-body /session/IOS-SESSION-1/actions");
        expect(log).toContain('"gesture":"tap"');
        expect(log).toContain('"gesture":"doubleTap"');
        expect(log).toContain('"gesture":"longPress"');
        expect(log).toContain('"gesture":"swipe"');
        expect(log).toContain('"gesture":"drag"');
        expect(log).toContain("appium-command-body /session/IOS-SESSION-1/keys");
        expect(log).toContain('"text":"hello ios"');
        expect(log).toContain("mobile: pressButton");
        expect(log).toContain("mobile: lock");
        expect(log).toContain("mobile: unlock");
        expect(log).toContain("appium-command-body /session/IOS-SESSION-1/orientation");
        expect(log).toContain('"appium:automationName":"XCUITest"');
        expect(log).not.toContain("Android backend missing prerequisites");
    });

    it("does not publish a stopped definition when native simulator erase fails", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const owner = String(parseToolJson(inventory).ownerId);
        const deviceId = "ios-erase-failure";
        const created = await client.callTool({ name: "create_ios_simulator", arguments: {
            deviceId, name: "Erase failure", simulatorName: `ccc-${owner}-erase-failure`,
            deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
            runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
        } });
        expect(created.isError, JSON.stringify(created)).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const statePath = iosStatePath();
        const before = readFileSync(statePath, "utf8");
        const executable = join(binDir, "xcrun");
        const original = readFileSync(executable, "utf8");
        const headerEnd = original.indexOf("\n") + 1;
        // Keep the fixture's actual inventory and target selection; only the
        // selected native erase command fails after ownership admission.
        writeFileSync(executable, original.slice(0, headerEnd)
            + "if (process.argv[2] === 'simctl' && process.argv[3] === 'erase') { process.stderr.write('erase refused\\n'); process.exit(7); }\n"
            + original.slice(headerEnd));
        try {
            const reset = await client.callTool({ name: "reset", arguments: { deviceId, confirmDestructive: true } });
            expect(reset.isError).toBe(true);
            expect((reset.content as Array<{ text?: string }>)[0]?.text).toContain("erase refused");
            expect(readFileSync(statePath, "utf8")).toBe(before);
            expect(existsSync(join(homeDir, "fake-ios-created-booted"))).toBe(true);
        } finally {
            writeFileSync(executable, original);
        }
    });

    it("rolls back a boot superseded by a same-id state generation", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-generation-race-${Date.now()}`;
        const simulatorName = `ccc-${ownerId}-generation-race`;
        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS generation race",
                simulatorName,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);

        const statePath = iosStatePath();
        const successor = {
            id: deviceId,
            name: "successor generation",
            backend: "ios-simulator",
            kind: "mobile",
            platform: "ios",
            ownerId,
            simulatorName,
            udid: "CREATED-IOS-UDID",
            status: "stopped",
            creatable: true,
            successorMarker: "preserve-exactly",
            createdAt: "successor-created",
            updatedAt: "successor-updated",
        };
        armStateReplacement(statePath, successor);

        const start = await client.callTool({
            name: "start",
            arguments: { deviceId, bootTimeoutMs: 1000 },
        });
        expect(start.isError).toBe(true);
        expect((start.content as Array<{ text?: string }>)[0].text).toContain("owner-device-state-conflict");
        expect(existsSync(join(homeDir, "fake-ios-replace-state-done"))).toBe(true);
        expect(JSON.parse(readFileSync(statePath, "utf-8"))).toEqual({ devices: [successor] });
        expect(readFileSync(logPath, "utf-8")).toContain("xcrun simctl shutdown CREATED-IOS-UDID");

        disarmStateReplacement();
        const cleanup = await client.callTool({
            name: "delete",
            arguments: { deviceId, deleteSimulator: true, confirmDestructive: true },
        });
        expect(cleanup.isError).not.toBe(true);
    });

    it.each(["stop", "delete"])("preserves a same-id successor that supersedes iOS Simulator %s", { timeout: TIMEOUT }, async (operation) => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-${operation}-race-${Date.now()}`;
        const simulatorName = `ccc-${ownerId}-${operation}-race`;
        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: `iOS ${operation} race`,
                simulatorName,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);
        if (operation === "stop") {
            const start = await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } });
            expect(start.isError).not.toBe(true);
        }

        const statePath = iosStatePath();
        const successor = {
            id: deviceId,
            name: `${operation} successor generation`,
            backend: "ios-simulator",
            kind: "mobile",
            platform: "ios",
            ownerId,
            simulatorName,
            udid: "CREATED-IOS-UDID",
            status: "stopped",
            creatable: true,
            successorMarker: `${operation}-preserve-exactly`,
            createdAt: `${operation}-successor-created`,
            updatedAt: `${operation}-successor-updated`,
        };
        armStateReplacement(statePath, successor, operation === "stop" ? "shutdown" : "delete");
        const result = await client.callTool({
            name: operation === "stop" ? "stop" : "delete",
            arguments: operation === "stop"
                ? { deviceId }
                : { deviceId, deleteSimulator: true, confirmDestructive: true },
        });
        expect(result.isError).toBe(true);
        expect((result.content as Array<{ text?: string }>)[0].text).toContain("owner-device-state-conflict");
        expect(JSON.parse(readFileSync(statePath, "utf-8"))).toEqual({ devices: [successor] });

        disarmStateReplacement();
        const cleanup = await client.callTool({
            name: "delete",
            arguments: operation === "stop"
                ? { deviceId, deleteSimulator: true, confirmDestructive: true }
                : { deviceId, confirmDestructive: true },
        });
        expect(cleanup.isError).not.toBe(true);
    });

    it("preserves booted state when simctl shutdown fails", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-shutdown-failure-${Date.now()}`;
        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS shutdown failure",
                simulatorName: `ccc-${ownerId}-shutdown-failure`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);
        const start = await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } });
        expect(start.isError).not.toBe(true);
        const startedLifecycle = (parseToolJson(start).device as Record<string, unknown>).lifecycle;

        writeFileSync(join(homeDir, "fake-ios-shutdown-fail-once"), "1");
        const failedStop = await client.callTool({ name: "stop", arguments: { deviceId } });
        expect(failedStop.isError).toBe(true);
        const status = await client.callTool({ name: "status", arguments: { deviceId } });
        expect(parseToolJson(status).device).toEqual(expect.objectContaining({
            deviceId: deviceId,
            status: "booted",
        }));
        expect((parseToolJson(status).device as Record<string, unknown>).lifecycle).toEqual(startedLifecycle);

        const stop = await client.callTool({ name: "stop", arguments: { deviceId } });
        expect(stop.isError).not.toBe(true);
        const cleanup = await client.callTool({
            name: "delete",
            arguments: { deviceId, deleteSimulator: true, confirmDestructive: true },
        });
        expect(cleanup.isError).not.toBe(true);
    });

    it("preserves active recording metadata when device stop cannot verify the recorder", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-stop-recorder-mismatch-${Date.now()}`;
        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS stop recorder mismatch",
                simulatorName: `ccc-${ownerId}-stop-recorder-mismatch`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const recordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId, localPath: join(homeDir, "stop-recorder-mismatch.mp4") },
        });
        expect(recordStart.isError).not.toBe(true);
        const recording = parseToolJson(recordStart).recording as { runtimeId: string; stagingPath: string };
        await recorderWrote(recording.stagingPath);

        const statePath = iosStatePath();
        const originalState = readFileSync(statePath, "utf8");
        const forgedState = JSON.parse(originalState) as { devices: Array<{ id: string; recording?: { processIdentity?: { commandHash?: string } } }> };
        forgedState.devices.find((device) => device.id === deviceId)!.recording!.processIdentity!.commandHash = "0".repeat(64);
        writeFileSync(statePath, `${JSON.stringify(forgedState, null, 2)}\n`);

        const failedStop = await client.callTool({ name: "stop", arguments: { deviceId } });
        expect(failedStop.isError).toBe(true);
        expect((failedStop.content as Array<{ text?: string }>)[0]?.text).toContain("runtime-process-identity-mismatch");
        const preserved = (JSON.parse(readFileSync(statePath, "utf8")) as { devices: Array<Record<string, any>> }).devices.find((device) => device.id === deviceId)!;
        expect(preserved.status).toBe("booted");
        expect(preserved.recording).toEqual(expect.objectContaining({ active: true, runtimeId: recording.runtimeId }));
        expect(existsSync(recording.stagingPath)).toBe(true);

        writeFileSync(statePath, originalState);
        expect((await client.callTool({ name: "record_video", arguments: { action: "stop", deviceId } })).isError).not.toBe(true);
        expect((await client.callTool({ name: "stop", arguments: { deviceId } })).isError).not.toBe(true);
        expect((await client.callTool({
            name: "delete",
            arguments: { deviceId, deleteSimulator: true, confirmDestructive: true },
        })).isError).not.toBe(true);
    });

    it("persists recorder and simulator shutdown when later Appium cleanup fails", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-stop-partial-cleanup-${Date.now()}`;
        expect((await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS stop partial cleanup",
                simulatorName: `ccc-${ownerId}-stop-partial-cleanup`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        })).isError).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const uiResult = await client.callTool({ name: "ui", arguments: { deviceId } });
        expect(uiResult.isError, JSON.stringify(uiResult)).not.toBe(true);
        expect((await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId, localPath: join(homeDir, "stop-partial-cleanup.mp4") },
        })).isError).not.toBe(true);

        const statePath = iosStatePath();
        const state = JSON.parse(readFileSync(statePath, "utf8")) as { devices: Array<Record<string, any>> };
        const before = state.devices.find((device) => device.id === deviceId)!;
        await recorderWrote(before.recording.stagingPath);
        const originalAppium = structuredClone(before.appium);
        const forgedAppium = structuredClone(originalAppium);
        forgedAppium.processIdentity.commandHash = "0".repeat(64);
        storeAppium(deviceId, forgedAppium);
        const logBefore = readFileSync(logPath, "utf8");
        const shutdownsBefore = (logBefore.match(/xcrun simctl shutdown CREATED-IOS-UDID/g) || []).length;
        const appiumStopsBefore = (logBefore.match(/appium-server-sigint /g) || []).length;

        const failedStop = await client.callTool({ name: "stop", arguments: { deviceId } });
        expect(failedStop.isError).toBe(true);
        expect((failedStop.content as Array<{ text?: string }>)[0]?.text).toContain("runtime-process-identity-mismatch");

        const partial = (JSON.parse(readFileSync(statePath, "utf8")) as { devices: Array<Record<string, any>> }).devices.find((device) => device.id === deviceId)!;
        expect(partial.status).toBe("stopped");
        expect(partial.recording).toEqual(expect.objectContaining({
            runtimeId: before.recording.runtimeId,
            active: false,
            endedAt: expect.any(String),
        }));
        expect(partial.appium).toEqual(forgedAppium);
        expect(partial.lifecycle).toBeNull();
        const logAfter = readFileSync(logPath, "utf8");
        expect((logAfter.match(/xcrun simctl shutdown CREATED-IOS-UDID/g) || []).length).toBe(shutdownsBefore + 1);
        expect((logAfter.match(/appium-server-sigint /g) || []).length).toBe(appiumStopsBefore);

        storeAppium(deviceId, originalAppium);
        expect((await client.callTool({ name: "record_video", arguments: { action: "stop", deviceId } })).isError).not.toBe(true);
        const stopped = await client.callTool({ name: "stop", arguments: { deviceId } });
        expect(stopped.isError, JSON.stringify(stopped)).not.toBe(true);
        expect((await client.callTool({
            name: "delete",
            arguments: { deviceId, deleteSimulator: true, confirmDestructive: true },
        })).isError).not.toBe(true);
    });

    it("preserves Appium metadata when forced delete cannot verify the owned process", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-delete-appium-mismatch-${Date.now()}`;
        const create = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS delete Appium mismatch",
                simulatorName: `ccc-${ownerId}-delete-appium-mismatch`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(create.isError).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const uiResult = await client.callTool({ name: "ui", arguments: { deviceId } });
        expect(uiResult.isError, JSON.stringify(uiResult)).not.toBe(true);

        const statePath = iosStatePath();
        const originalState = readFileSync(statePath, "utf8");
        const forgedState = JSON.parse(originalState) as { devices: Array<{ id: string; appium?: { runtimeId?: string; processIdentity?: { commandHash?: string } } }> };
        const originalAppium = forgedState.devices.find((device) => device.id === deviceId)!.appium!;
        originalAppium.processIdentity!.commandHash = "0".repeat(64);
        writeFileSync(statePath, `${JSON.stringify(forgedState, null, 2)}\n`);
        const logBefore = readFileSync(logPath, "utf8");
        const deletesBefore = (logBefore.match(/xcrun simctl delete CREATED-IOS-UDID/g) || []).length;
        const sessionDeletesBefore = (logBefore.match(/appium-http DELETE /g) || []).length;

        const failedDelete = await client.callTool({
            name: "delete",
            arguments: { deviceId, force: true, deleteSimulator: true, confirmDestructive: true },
        });
        expect(failedDelete.isError).toBe(true);
        expect((failedDelete.content as Array<{ text?: string }>)[0]?.text).toContain("runtime-process-identity-mismatch");
        const preserved = (JSON.parse(readFileSync(statePath, "utf8")) as { devices: Array<Record<string, any>> }).devices.find((device) => device.id === deviceId)!;
        expect(preserved.status).toBe("booted");
        expect(preserved.appium).toEqual(originalAppium);
        const logAfterFailure = readFileSync(logPath, "utf8");
        expect((logAfterFailure.match(/xcrun simctl delete CREATED-IOS-UDID/g) || []).length).toBe(deletesBefore);
        expect((logAfterFailure.match(/appium-http DELETE /g) || []).length).toBe(sessionDeletesBefore);

        writeFileSync(statePath, originalState);
        const deleted = await client.callTool({
            name: "delete",
            arguments: { deviceId, force: true, deleteSimulator: true, confirmDestructive: true },
        });
        expect(deleted.isError, (deleted.content as Array<{ text?: string }>)[0]?.text ?? "").not.toBe(true);
        const cleanupLog = readFileSync(logPath, "utf8");
        expect((cleanupLog.match(/appium-http DELETE /g) || []).length).toBe(sessionDeletesBefore + 1);
        expect((cleanupLog.match(/xcrun simctl delete CREATED-IOS-UDID/g) || []).length).toBe(deletesBefore + 1);
        expect(cleanupLog).toContain("appium-server-sigint");
    });

    it("commits stopped recording and Appium state when simctl delete fails", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-delete-partial-simctl-${Date.now()}`;
        expect((await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS delete partial simctl",
                simulatorName: `ccc-${ownerId}-delete-partial-simctl`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        })).isError).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const uiResult = await client.callTool({ name: "ui", arguments: { deviceId } });
        expect(uiResult.isError, JSON.stringify(uiResult)).not.toBe(true);
        const recordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId, localPath: join(homeDir, "delete-partial-simctl.mp4") },
        });
        expect(recordStart.isError).not.toBe(true);
        const recording = parseToolJson(recordStart).recording as { runtimeId: string; stagingPath: string };
        await recorderWrote(recording.stagingPath);

        writeFileSync(join(homeDir, "fake-ios-delete-fail-once"), "1");
        const failedDelete = await client.callTool({
            name: "delete",
            arguments: { deviceId, force: true, deleteSimulator: true, confirmDestructive: true },
        });
        expect(failedDelete.isError).toBe(true);
        expect((failedDelete.content as Array<{ text?: string }>)[0]?.text).toContain("simulated delete failure");

        const partial = (JSON.parse(readFileSync(iosStatePath(), "utf8")) as { devices: Array<Record<string, any>> }).devices.find((device) => device.id === deviceId)!;
        expect(partial).toEqual(expect.objectContaining({
            status: "stopped",
            bootReady: false,
            appium: null,
            recording: expect.objectContaining({ runtimeId: recording.runtimeId, active: false, endedAt: expect.any(String) }),
        }));
        expect(partial.lifecycle).toBeNull();

        expect((await client.callTool({ name: "record_video", arguments: { action: "stop", deviceId } })).isError).not.toBe(true);
        expect((await client.callTool({
            name: "delete",
            arguments: { deviceId, deleteSimulator: true, confirmDestructive: true },
        })).isError).not.toBe(true);
    });

    it("does not restore device metadata after simulator deletion when staging cleanup fails", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({ name: "devices", arguments: { view: "available", backend: "ios-simulator" } });
        const ownerId = (parseToolJson(inventory) as { ownerId: string }).ownerId;
        const deviceId = `ios-delete-partial-stage-${Date.now()}`;
        expect((await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                deviceId,
                name: "iOS delete partial stage",
                simulatorName: `ccc-${ownerId}-delete-partial-stage`,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        })).isError).not.toBe(true);
        expect((await client.callTool({ name: "start", arguments: { deviceId, bootTimeoutMs: 1000 } })).isError).not.toBe(true);
        const ui = await client.callTool({ name: "ui", arguments: { deviceId } });
        expect(ui.isError, JSON.stringify(ui)).not.toBe(true);
        const recordStart = await client.callTool({
            name: "record_video",
            arguments: { action: "start", deviceId, localPath: join(homeDir, "delete-partial-stage.mp4") },
        });
        expect(recordStart.isError).not.toBe(true);
        const recording = parseToolJson(recordStart).recording as { stagingPath: string };

        const state = JSON.parse(readFileSync(iosStatePath(), "utf8")) as { devices: Array<Record<string, any>> };
        state.devices.find((device) => device.id === deviceId)!.recording.stagingPath = join(homeDir, "invalid-recording-stage", "payload");
        writeFileSync(iosStatePath(), `${JSON.stringify(state, null, 2)}\n`);
        const logBefore = readFileSync(logPath, "utf8");
        const appiumStopsBefore = (logBefore.match(/appium-server-sigint /g) || []).length;

        const failedCleanup = await client.callTool({
            name: "delete",
            arguments: { deviceId, force: true, deleteSimulator: true, confirmDestructive: true },
        });
        expect(failedCleanup.isError).toBe(true);
        expect((failedCleanup.content as Array<{ text?: string }>)[0]?.text).toContain("simulator and device metadata were deleted");
        const remaining = (JSON.parse(readFileSync(iosStatePath(), "utf8")) as { devices: Array<Record<string, any>> }).devices;
        expect(remaining.some((device) => device.id === deviceId)).toBe(false);
        expect(existsSync(join(homeDir, "fake-ios-created-name"))).toBe(false);
        expect((readFileSync(logPath, "utf8").match(/appium-server-sigint /g) || []).length).toBe(appiumStopsBefore + 1);

        rmSync(dirname(recording.stagingPath), { recursive: true, force: true });
    });


    it("provisions iOS simulators by default and refuses non-owned simulator operations", { timeout: TIMEOUT }, async () => {
        const inventory = await client.callTool({
            name: "devices",
            arguments: { view: "available", backend: "ios-simulator" },
        });
        const ownerId = (JSON.parse(((inventory.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string }).ownerId;
        const metadataOnlyName = `ccc-${ownerId}-ios-metadata-only`;

        const metadataOnly = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                name: "iOS Metadata Only",
                simulatorName: metadataOnlyName,
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(metadataOnly.isError, JSON.stringify(metadataOnly)).not.toBe(true);
        const metadataPayload = JSON.parse(((metadataOnly.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { provisioning: string; udid: string | null };
        };
        expect(metadataPayload.device.provisioning).toBe("created");
        expect(metadataPayload.device.udid).toBeTruthy();

        const metadataDeleted = await client.callTool({
            name: "delete",
            arguments: { deviceId: "ios-ios-metadata-only", deleteSimulator: true, confirmDestructive: true },
        });
        expect(metadataDeleted.isError).not.toBe(true);

        const forgedAliasId = "ios-forged-owner-alias";
        const forgedAliasName = `ccc-${ownerId}-forged-owner-alias`;
        const forgedAlias = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                name: "Forged Owner Alias",
                deviceId: forgedAliasId,
                simulatorName: forgedAliasName,
                udid: "HOST-UDID",
            },
        });
        expect(forgedAlias.isError).not.toBe(true);
        for (const [name, args] of [
            ["start", { deviceId: forgedAliasId, bootTimeoutMs: 1000 }],
            ["exec", { deviceId: forgedAliasId, command: "echo unsafe" }],
            ["screenshot", { deviceId: forgedAliasId }],
            ["ui", { deviceId: forgedAliasId }],
            ["delete", { deviceId: forgedAliasId, deleteSimulator: true, confirmDestructive: true }],
        ] as const) {
            const result = await client.callTool({ name, arguments: args });
            expect(result.isError, name).toBe(true);
            expect((result.content as Array<{ text?: string }>)[0].text, name).toContain("ownership mismatch");
        }
        const forgedAliasDeleted = await client.callTool({
            name: "delete",
            arguments: { deviceId: forgedAliasId, confirmDestructive: true },
        });
        expect(forgedAliasDeleted.isError).not.toBe(true);

        const foreignCreate = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                name: "Foreign iOS Create",
                simulatorName: "foreign-ios",
                deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
            },
        });
        expect(foreignCreate.isError).toBe(true);
        expect((foreignCreate.content as Array<{ text?: string }>)[0].text).toContain("Refusing to create non-owned iOS Simulator name");

        const foreignMetadata = await client.callTool({
            name: "create_ios_simulator",
            arguments: {

                name: "Foreign iOS Metadata",
                simulatorName: "foreign-ios",
                udid: "FOREIGN-UDID",
            },
        });
        expect(foreignMetadata.isError).not.toBe(true);

        const start = await client.callTool({
            name: "start",
            arguments: { deviceId: "ios-foreign-ios-metadata", bootTimeoutMs: 1000 },
        });
        expect(start.isError).toBe(true);
        expect((start.content as Array<{ text?: string }>)[0].text).toContain("non-owned simulator name");

        writeFileSync(join(homeDir, "foreign-ios-upload.txt"), "foreign");
        const foreignUpload = await client.callTool({
            name: "upload",
            arguments: { deviceId: "ios-foreign-ios-metadata", localPath: join(homeDir, "foreign-ios-upload.txt"), remotePath: "Documents/foreign.txt", appId: "com.example.Test" },
        });
        expect(foreignUpload.isError).toBe(true);
        expect((foreignUpload.content as Array<{ text?: string }>)[0].text).toContain("Refusing iOS Simulator upload for non-owned simulator name");

        const foreignDownload = await client.callTool({
            name: "download",
            arguments: { deviceId: "ios-foreign-ios-metadata", remotePath: "Documents/foreign.txt", localPath: join(homeDir, "foreign-download.txt"), appId: "com.example.Test" },
        });
        expect(foreignDownload.isError).toBe(true);
        expect((foreignDownload.content as Array<{ text?: string }>)[0].text).toContain("Refusing iOS Simulator download for non-owned simulator name");

        const foreignAppReset = await client.callTool({
            name: "clear_app_data",
            arguments: { deviceId: "ios-foreign-ios-metadata", appId: "com.example.Test", confirmDestructive: true },
        });
        expect(foreignAppReset.isError).toBe(true);
        expect((foreignAppReset.content as Array<{ text?: string }>)[0].text).toContain("non-owned simulator name");

        const eraseSimulator = await client.callTool({
            name: "reset",
            arguments: { deviceId: "ios-foreign-ios-metadata", confirmDestructive: true },
        });
        expect(eraseSimulator.isError).toBe(true);
        expect((eraseSimulator.content as Array<{ text?: string }>)[0].text).toContain("non-owned simulator name");

        const deleteSimulator = await client.callTool({
            name: "delete",
            arguments: { deviceId: "ios-foreign-ios-metadata", deleteSimulator: true, confirmDestructive: true },
        });
        expect(deleteSimulator.isError).toBe(true);
        expect((deleteSimulator.content as Array<{ text?: string }>)[0].text).toContain("non-owned simulator name");

        const foreignDeleted = await client.callTool({
            name: "delete",
            arguments: { deviceId: "ios-foreign-ios-metadata", confirmDestructive: true },
        });
        expect(foreignDeleted.isError).not.toBe(true);

        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain(`xcrun simctl create ${metadataOnlyName}`);
        expect(log).not.toContain("xcrun simctl boot FOREIGN-UDID");
        expect(log).not.toContain("xcrun simctl boot HOST-UDID");
        expect(log).not.toContain("xcrun simctl spawn HOST-UDID /bin/sh -lc echo unsafe");
        expect(log).not.toContain("xcrun simctl io HOST-UDID screenshot");
        expect(log).not.toContain("xcrun simctl get_app_container FOREIGN-UDID");
        expect(log).not.toContain("xcrun simctl erase FOREIGN-UDID");
        expect(log).not.toContain("xcrun simctl delete FOREIGN-UDID");
        expect(log).not.toContain("xcrun simctl delete HOST-UDID");
    });});
