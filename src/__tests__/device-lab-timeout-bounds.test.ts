import { describe, expect, it } from "vitest";
import { bootLimitMs, BOOT_MAXIMUM_MS, operationLimitMs, OPERATION_MAXIMUM_MS, TRANSFER_USUAL_MS } from "@ccc/device-lab/providers/domain/operation-limits.mjs";
import { startBootTimeoutMs } from "../../device-lab-mcp/src/start-readiness.mjs";
import {
    HYPER_V_CREATE_RPC_TIMEOUT_MS,
    HYPER_V_HOST_LOCK_WAIT_MS,
    HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
    HYPER_V_CLEANUP_RESERVE_MS,
    HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS,
    HYPER_V_LINUX_GUI_TIMEOUT_MS,
    brokerDeviceToolExecutionTimeout,
    brokerLifecycleExecutionTimeout,
} from "../../device-lab-mcp/src/server.mjs";
import { TOOLS, toolOperation } from "../../device-lab-mcp/src/tools.mjs";
import { normalizePublicToolArgs, toolInputError } from "../../device-lab-mcp/src/tool-arguments.mjs";
import {
    DEVICE_BROKER_HYPER_V_CREATE_POST_ACQUIRE_BUDGET_MS,
    DEVICE_BROKER_HYPER_V_CLEANUP_RESERVE_MS,
    DEVICE_BROKER_HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS,
    DEVICE_BROKER_HYPER_V_LINUX_GUI_TIMEOUT_MS,
    hyperVLifecycleCleanupTimeoutMs,
    DEVICE_BROKER_HYPER_V_CREATE_RPC_TIMEOUT_MS,
    DEVICE_BROKER_HYPER_V_HOST_LOCK_WAIT_MS,
    DEVICE_BROKER_HYPER_V_IMAGE_ACQUIRE_TIMEOUT_MS,
    DEVICE_BROKER_HYPER_V_IMAGE_LOCK_WAIT_MS,
    deviceBrokerBackendToolTimeoutMs,
} from "@ccc/device-lab/device-lab-broker.js";
import { IOS_APPIUM_SESSION_TIMEOUT_MS } from "@ccc/device-lab/device-lab/domain/ios-session-time.js";

function toolProperty(toolName: string, property: string): Record<string, unknown> {
    const tool = TOOLS.find((candidate) => candidate.name === toolName);
    const properties: Readonly<Record<string, Record<string, unknown>>> = tool?.inputSchema?.properties || {};
    return properties[property] || {};
}

function snapshotRequestTimeout(action: string, args: Record<string, unknown> = {}) {
    const request = { deviceId: "owned-snapshot-vm", action, ...args };
    const operation = toolOperation("snapshot", request);
    expect(operation).toBe(`device_snapshot_${action}`);
    return brokerDeviceToolExecutionTimeout(operation!, request);
}

describe("device-lab public timeout bounds", () => {
    describe("Tart image provisioning allowance", () => {
        const clone = { backend: "macos-vm", command: "device_create", image: "base-image" };
        it.each([{}, { provider: "auto" }, { provider: "tart" }])("regression: eligible Tart image creation keeps the full 630000ms outer default %j", provider => {
            expect(brokerLifecycleExecutionTimeout({ ...clone, ...provider })).toEqual({ rpcTimeoutMs: 630000 });
        });
        it.each([
            { image: undefined }, { provider: "vz" }, { provider: "utmctl" }, { dryRun: true },
            { command: "device_delete" }, { backend: "ios-simulator" },
        ])("regression: ineligible provisioning requests retain their ordinary outer default %j", ineligible => {
            expect(brokerLifecycleExecutionTimeout({ ...clone, ...ineligible })).toEqual({ rpcTimeoutMs: 120000 });
        });
        it.each([
            [{ timeoutMs: 4500.9 }, 4500], [{ rpcTimeoutMs: 5500.9 }, 5500],
            [{ timeoutMs: 9000, rpcTimeoutMs: 4500 }, 4500], [{ timeoutMs: 4500, rpcTimeoutMs: 9000 }, 4500],
            [{ timeoutMs: Number.MAX_SAFE_INTEGER }, 600000], [{ rpcTimeoutMs: Number.MAX_SAFE_INTEGER }, 630000],
        ] as const)("regression: eligible clone obeys the shortest explicit bounded parent allowance %j", (limits, expected) => {
            expect(brokerLifecycleExecutionTimeout({ ...clone, ...limits })).toEqual({ rpcTimeoutMs: expected });
        });
    });

    it("advertises finite helper and wait limits on every affected public tool", () => {
        const helperTools = [
            "screenshot",
            "click",
            "key",
            "type",
            "scroll",
            "cursor_position",
            "window_list",
            "ui",
            "record_video",
            "upload",
            "download",
            "install_app",
            "move",
        ];
        for (const tool of helperTools) {
            expect(toolProperty(tool, "timeoutMs"), tool).toEqual(expect.objectContaining({
                minimum: 1,
                maximum: OPERATION_MAXIMUM_MS,
                type: "number",
            }));
        }

        expect(toolProperty("start", "bootTimeoutMs")).toEqual(expect.objectContaining({
            minimum: 1,
            maximum: BOOT_MAXIMUM_MS,
        }));
        expect(toolProperty("reboot", "bootTimeoutMs")).toEqual(expect.objectContaining({
            minimum: 1,
            maximum: BOOT_MAXIMUM_MS,
        }));
        expect(toolProperty("exec", "timeoutMs")).toEqual(expect.objectContaining({
            type: "number",
            minimum: 1,
            maximum: OPERATION_MAXIMUM_MS,
        }));
        expect(TOOLS.every(tool => !("helperTimeoutMs" in tool.inputSchema.properties))).toBe(true);
        for (const tool of ["wait_for_text", "wait_for_app"]) {
            expect(toolProperty(tool, "timeoutMs"), tool).toEqual(expect.objectContaining({
                minimum: 1,
                maximum: OPERATION_MAXIMUM_MS,
            }));
            expect(toolProperty(tool, "intervalMs"), tool).toEqual(expect.objectContaining({
                minimum: 1,
                maximum: 60000,
            }));
        }
    });

    it("caps MCP broker HTTP deadlines even when schema validation is bypassed", () => {
        expect(brokerDeviceToolExecutionTimeout("device_exec", { helperTimeoutMs: Number.MAX_SAFE_INTEGER })).toEqual({
            rpcTimeoutMs: OPERATION_MAXIMUM_MS + 30000,
        });
        expect(brokerDeviceToolExecutionTimeout("mobile_wait_for_text", { backend: "android-emulator", timeoutMs: Number.MAX_SAFE_INTEGER })).toEqual({
            rpcTimeoutMs: OPERATION_MAXIMUM_MS + 30000,
        });
        expect(brokerDeviceToolExecutionTimeout("device_exec", { rpcTimeoutMs: Number.MAX_SAFE_INTEGER })).toEqual({
            rpcTimeoutMs: OPERATION_MAXIMUM_MS + 30000,
        });
        expect(brokerDeviceToolExecutionTimeout("device_record_video_status", { helperTimeoutMs: 5000 })).toEqual({
            rpcTimeoutMs: 35000,
        });
        expect(brokerDeviceToolExecutionTimeout("device_inventory", {})).toEqual({
            rpcTimeoutMs: 60000,
        });
    });

    it.each(["stop", "reboot"])("gives the guest the time of a %s without waiting less for the broker", name => {
        expect(toolInputError(name, { deviceId: "vm", timeoutMs: 5000 })).toBeNull();
        expect(toolInputError(name, { deviceId: "vm", timeoutMs: OPERATION_MAXIMUM_MS + 1 })).toContain("timeoutMs");
        const args = normalizePublicToolArgs(name, { deviceId: "vm", timeoutMs: 5000 });
        expect(args).toMatchObject({ timeoutMs: 5000 });
        for (const internal of ["helperTimeoutMs", "rpcTimeoutMs"]) expect(args).not.toHaveProperty(internal);
        for (const backend of ["android-emulator", "macos-vm", "linux-vm"]) {
            const request = { ...args, backend, command: `device_${name}` };
            expect(brokerLifecycleExecutionTimeout(request)).toEqual(brokerLifecycleExecutionTimeout({ ...request, timeoutMs: undefined }));
        }
    });

    describe("Hyper-V snapshot broker completion", () => {
        const routes = [
            { backend: "windows-vm" },
            { backend: "linux-vm", provider: "hyper-v" },
            { backend: "linux-vm" },
            {}, // Public snapshot calls omit backend; owner inventory resolves it at the broker.
        ];

        it.each(routes)("waits for create preflight, mutation and cleanup before returning: %j", (route) => {
            const timeout = snapshotRequestTimeout("create", route);
            // Preflight can consume 30s before a 45s native create; keep its 30s recovery
            // reserve and 15s return margin instead of dropping the reply at the old 60s.
            expect(timeout).toEqual({ rpcTimeoutMs: 120000 });
            expect(timeout.rpcTimeoutMs).toBeGreaterThanOrEqual(30000 + 45000 + 30000 + 15000);
        });

        it.each(routes)("keeps the full restore and Linux guest-readiness window: %j", (route) => {
            const timeout = snapshotRequestTimeout("restore", route);
            expect(timeout).toEqual({ rpcTimeoutMs: 285000 });
            expect(timeout.rpcTimeoutMs).toBeGreaterThanOrEqual(120000 + 120000 + 30000 + 15000);
        });

        it.each(routes)("waits for deletion and its cleanup outcome: %j", (route) => {
            const timeout = snapshotRequestTimeout("delete", route);
            expect(timeout).toEqual({ rpcTimeoutMs: 165000 });
            expect(timeout.rpcTimeoutMs).toBeGreaterThanOrEqual(120000 + 30000 + 15000);
        });

        it.each(routes)("keeps list bounded without adding a mutation cleanup reserve: %j", (route) => {
            expect(snapshotRequestTimeout("list", route)).toEqual({ rpcTimeoutMs: 60000 });
        });

        it("retains unrelated provider defaults and introduces no snapshot timeout argument", () => {
            for (const route of [
                { backend: "macos-vm" },
                { backend: "linux-vm", provider: "container-qemu" },
            ]) {
                for (const action of ["list", "create", "restore", "delete"]) {
                    expect(snapshotRequestTimeout(action, route), `${route.backend}/${route.provider || "default"}/${action}`)
                        .toEqual({ rpcTimeoutMs: 60000 });
                }
            }
            for (const property of ["timeoutMs", "rpcTimeoutMs", "helperTimeoutMs"]) {
                expect(toolProperty("snapshot", property)).toEqual({});
            }
        });

        it("preserves explicit caller timeout precedence and bounds on snapshot requests", () => {
            for (const action of ["list", "create", "restore", "delete"]) {
                const route = { backend: "windows-vm" };
                expect(snapshotRequestTimeout(action, { ...route, rpcTimeoutMs: 4500.9, timeoutMs: 9000 }))
                    .toEqual({ rpcTimeoutMs: 4500 });
                expect(snapshotRequestTimeout(action, { ...route, timeoutMs: 5500.9 }))
                    .toEqual({ rpcTimeoutMs: 5500 });
                expect(snapshotRequestTimeout(action, { ...route, helperTimeoutMs: 5000 }))
                    .toEqual({ rpcTimeoutMs: 35000 });
                expect(snapshotRequestTimeout(action, { ...route, rpcTimeoutMs: 0 }))
                    .toEqual({ rpcTimeoutMs: 30000 });
                expect(snapshotRequestTimeout(action, { ...route, rpcTimeoutMs: Number.MAX_SAFE_INTEGER }))
                    .toEqual({ rpcTimeoutMs: OPERATION_MAXIMUM_MS + 30000 });
            }
        });
    });

    it("keeps the MCP client's containment reserve equal to the broker's", () => {
        // Two constants, two packages, one meaning. The broker adds this to its cleanup deadline so
        // containment can run after the operation deadline; if the client waits less, it drops the
        // reply carrying scrubContainmentFailed — the one signal that a guest may still be up with
        // a live autologon. A silent divergence here loses that signal with nothing failing.
        expect(HYPER_V_CLEANUP_RESERVE_MS).toBe(DEVICE_BROKER_HYPER_V_CLEANUP_RESERVE_MS);
        expect(HYPER_V_LINUX_GUI_TIMEOUT_MS).toBe(DEVICE_BROKER_HYPER_V_LINUX_GUI_TIMEOUT_MS);

        // The equality above is not the invariant that matters — it only holds today because both
        // sides independently spell out the same four-term sum. What must be true is that the
        // client waits at least as long as the broker's outer window; otherwise the reply carrying
        // scrubContainmentFailed is dropped exactly in the case the reserve exists to cover. Change
        // the broker to add 2x the reserve and the equality above still passes while this fails.
        for (const backend of ["windows-vm", "linux-vm"] as const) {
            for (const command of ["device_start", "device_reboot"] as const) {
                // Default boot budget, matching what the broker assumes when bootTimeoutMs is absent.
                const operationTimeoutMs = DEVICE_BROKER_HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + (5 * 60 * 1000)
                    + (backend === "linux-vm" ? DEVICE_BROKER_HYPER_V_LINUX_GUI_TIMEOUT_MS : 0);
                const client = brokerLifecycleExecutionTimeout({ backend, command }).rpcTimeoutMs;
                const brokerOuterWindow = DEVICE_BROKER_HYPER_V_HOST_LOCK_WAIT_MS
                    + hyperVLifecycleCleanupTimeoutMs(backend, command, operationTimeoutMs);
                expect(client, `${backend}/${command}: client must outwait the broker`).toBeGreaterThanOrEqual(brokerOuterWindow);
            }
        }
    });

    it("allows ordinary provider lifecycle operations to exceed 30 seconds", () => {
        expect(brokerLifecycleExecutionTimeout({ backend: "macos-vm", command: "device_start", waitForBoot: true })).toEqual({ rpcTimeoutMs: 315000 });
        expect(brokerLifecycleExecutionTimeout({ backend: "android-emulator", command: "device_start", waitForBoot: true })).toEqual({ rpcTimeoutMs: 75000 });
        expect(brokerLifecycleExecutionTimeout({ backend: "windows-sandbox" })).toEqual({
            rpcTimeoutMs: 120000,
        });
        expect(brokerLifecycleExecutionTimeout({
            backend: "windows-sandbox",
            waitForBoot: true,
            bootTimeoutMs: 180000,
        })).toEqual({
            rpcTimeoutMs: 195000,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "windows-vm", command: "device_create", name: "automatic-image" })).toEqual({
            rpcTimeoutMs: HYPER_V_CREATE_RPC_TIMEOUT_MS,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "linux-vm", command: "device_create", name: "automatic-image", rpcTimeoutMs: Number.MAX_SAFE_INTEGER })).toEqual({
            rpcTimeoutMs: HYPER_V_CREATE_RPC_TIMEOUT_MS,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "windows-vm", command: "device_create", name: "automatic-image", rpcTimeoutMs: 30000 })).toEqual({
            rpcTimeoutMs: HYPER_V_CREATE_RPC_TIMEOUT_MS,
        });
        expect(brokerLifecycleExecutionTimeout({
            backend: "windows-vm",
            command: "device_start",
            name: "spoofed-create",
            sourceImage: "spoofed.vhdx",
            image: "spoofed-image",
        })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + (5 * 60 * 1000) + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "windows-vm", command: "device_start" })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + (5 * 60 * 1000) + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "linux-vm", command: "device_reboot", bootTimeoutMs: BOOT_MAXIMUM_MS })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + BOOT_MAXIMUM_MS + HYPER_V_LINUX_GUI_TIMEOUT_MS + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({
            backend: "linux-vm",
            command: "device_reboot",
            bootTimeoutMs: BOOT_MAXIMUM_MS,
            rpcTimeoutMs: 30000,
        })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + BOOT_MAXIMUM_MS + HYPER_V_LINUX_GUI_TIMEOUT_MS + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({
            backend: "windows-vm",
            command: "device_start",
            bootTimeoutMs: Number.MAX_SAFE_INTEGER,
        })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + BOOT_MAXIMUM_MS + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({
            backend: "linux-vm",
            command: "device_reboot",
            rpcTimeoutMs: Number.MAX_SAFE_INTEGER,
        })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + (5 * 60 * 1000) + HYPER_V_LINUX_GUI_TIMEOUT_MS + HYPER_V_CLEANUP_RESERVE_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        // The client still computes a no-boot timeout for this shape, but the broker refuses the
        // request at validation, so the path is unreachable end to end. Kept as a pin on the
        // client's arithmetic, labelled so it is not read as evidence the request is live —
        // src/__tests__/device-lab-broker.commands.test.ts is where the refusal is asserted.
        expect(brokerLifecycleExecutionTimeout({
            backend: "windows-vm",
            command: "device_start",
            waitForBoot: false,
            timeoutMs: 30000,
        })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
        expect(brokerLifecycleExecutionTimeout({ backend: "windows-vm", command: "device_stop" })).toEqual({
            rpcTimeoutMs: HYPER_V_HOST_LOCK_WAIT_MS + HYPER_V_PROVIDER_LIFECYCLE_TIMEOUT_MS + HYPER_V_LIFECYCLE_RPC_BUFFER_MS,
        });
    });

    it("caps host broker child deadlines independently of the MCP server", () => {
        expect(deviceBrokerBackendToolTimeoutMs("device_exec", { helperTimeoutMs: Number.MAX_SAFE_INTEGER })).toBe(OPERATION_MAXIMUM_MS + 15000);
        expect(deviceBrokerBackendToolTimeoutMs("mobile_wait_for_app", { timeoutMs: Number.MAX_SAFE_INTEGER })).toBe(OPERATION_MAXIMUM_MS + 15000);
        expect(deviceBrokerBackendToolTimeoutMs("device_exec", { timeoutMs: Number.MAX_SAFE_INTEGER })).toBe(45000);
        expect(deviceBrokerBackendToolTimeoutMs("device_exec", { helperTimeoutMs: -1 })).toBe(45000);
    });

    it("composes the Hyper-V create deadline from every bounded phase", () => {
        expect(DEVICE_BROKER_HYPER_V_CREATE_RPC_TIMEOUT_MS).toBe(
            DEVICE_BROKER_HYPER_V_HOST_LOCK_WAIT_MS
            + DEVICE_BROKER_HYPER_V_IMAGE_LOCK_WAIT_MS
            + DEVICE_BROKER_HYPER_V_IMAGE_ACQUIRE_TIMEOUT_MS
            + DEVICE_BROKER_HYPER_V_CREATE_POST_ACQUIRE_BUDGET_MS,
        );
        expect(DEVICE_BROKER_HYPER_V_CREATE_POST_ACQUIRE_BUDGET_MS).toBeGreaterThan(60 * 60 * 1000);
        expect(DEVICE_BROKER_HYPER_V_CLEANUP_RESERVE_MS).toBeGreaterThanOrEqual(5 * 60 * 1000);
    });

    describe("the first session on an iOS device", () => {
        const tools = ["mobile_tap", "mobile_dump_ui", "mobile_screenshot", "device_screenshot", "mobile_wait_for_text"];

        it.each(["ios-simulator", "ios-device"].flatMap(backend => tools.map(tool => ({ backend, tool }))))("is waited for by $tool on $backend, by the child and by its caller", ({ backend, tool }) => {
            // The caller's own limit for another tool stays the caller's.
            for (const params of tool === "mobile_wait_for_text" ? [{}, { timeoutMs: 90000 }] : [{}]) {
                const child = deviceBrokerBackendToolTimeoutMs(tool, params, undefined, backend);
                expect(child).toBeGreaterThanOrEqual(IOS_APPIUM_SESSION_TIMEOUT_MS + deviceBrokerBackendToolTimeoutMs(tool, params));
                for (const named of [{ backend }, {}]) {
                    expect(brokerDeviceToolExecutionTimeout(tool, { deviceId: "phone", ...named, ...params }).rpcTimeoutMs).toBeGreaterThan(child);
                }
            }
        });

        it("costs the other devices, and what opens no session, nothing", () => {
            for (const backend of ["android-emulator", "android-device", "windows-vm", "linux-vm"]) {
                expect(deviceBrokerBackendToolTimeoutMs("mobile_tap", {}, undefined, backend)).toBe(45000);
                expect(brokerDeviceToolExecutionTimeout("mobile_tap", { backend })).toEqual({ rpcTimeoutMs: 60000 });
            }
            expect(deviceBrokerBackendToolTimeoutMs("device_exec", {}, undefined, "ios-simulator")).toBe(45000);
        });
    });

    describe("one operation, from the tool to the provider", () => {
        const tools = ["device_exec", "device_screenshot", "device_upload", "device_download", "device_install_app", "mobile_install_app", "device_record_video_status", "device_record_video_stop"];

        it.each(tools)("%s ends in the provider first, then in the child, then at the caller", tool => {
            for (const helperTimeoutMs of [undefined, 5000, 300000, 600000]) {
                const params = helperTimeoutMs === undefined ? {} : { helperTimeoutMs };
                const child = deviceBrokerBackendToolTimeoutMs(tool, params);
                expect(child).toBeGreaterThan(helperTimeoutMs ?? 0);
                expect(brokerDeviceToolExecutionTimeout(tool, params).rpcTimeoutMs).toBeGreaterThan(child);
            }
        });

        it.each(["device_upload", "device_download", "device_install_app", "mobile_install_app"])("%s has five minutes without asking", tool => {
            expect(deviceBrokerBackendToolTimeoutMs(tool)).toBeGreaterThan(TRANSFER_USUAL_MS);
        });

        it("bounds what is asked for, and takes what is no time for nothing asked", () => {
            expect([Number.MAX_SAFE_INTEGER, 0.5, 0, -1, "no", undefined].map(value => operationLimitMs(value))).toEqual([OPERATION_MAXIMUM_MS, 1, 30000, 30000, 30000, 30000]);
        });

        it("waits for a boot as long as the tool says it may", () => {
            for (const backend of ["macos-vm", "windows-sandbox", "android-emulator", "ios-simulator", "linux-vm"]) {
                expect(startBootTimeoutMs({ bootTimeoutMs: BOOT_MAXIMUM_MS }, backend)).toBe(BOOT_MAXIMUM_MS);
                expect(bootLimitMs(backend, Number.MAX_SAFE_INTEGER)).toBe(BOOT_MAXIMUM_MS);
            }
        });
    });
});
