import { fileSymlinkOrSkip } from "./helpers/file-symlink-fixture.js";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { execFileSync } from "child_process";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    OWNER_DEVICE_STATE_FILE_LIMIT_BYTES,
    readOwnerDeviceStateFile,
} from "@ccc/device-lab/device-lab-owner-state.js";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { readOwnerDeviceStateFile as readMcpOwnerDeviceStateFile } from "@ccc/device-lab/providers/state/owner-device-state.mjs";
import { readDeviceLabBinaryFile as readMcpBinaryFile } from "@ccc/device-lab/providers/adapters/state/state-file.mjs";
import { readDeviceLabBinaryFile } from "../../packages/device-lab/src/device-lab/adapters/state/state-file.js";
import { TOOLS } from "../../device-lab-mcp/src/tools.mjs";
import {
    mutateOwnerDevices,
    ownerStateFile,
    readOwnerDevices,
    transitionOwnerDeviceRecord,
    writeOwnerDevices,
} from "@ccc/device-lab/providers/state/device-store.mjs";

describe("owner device state validation", () => {
    let homeDir: string;
    let originalHomeRestore: (() => void) | undefined;

    beforeEach(() => {

        homeDir = join(tmpdir(), `ccc-owner-state-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        originalHomeRestore = isolateDeviceLabTestEnvironment(homeDir);
    });

    afterEach(() => {
        rmSync(homeDir, { recursive: true, force: true });
        originalHomeRestore?.();
    });

    function expectStateError(operation: () => unknown, code: string) {
        try {
            operation();
            throw new Error("expected owner device state operation to fail");
        } catch (error) {
            expect(error).toEqual(expect.objectContaining({ name: "OwnerDeviceStateError", code }));
        }
    }

    it.runIf(process.platform !== "win32")("refuses a pipe at once instead of waiting for its other end", () => {
        mkdirSync(homeDir, { recursive: true });
        const file = join(homeDir, "devices.json");
        execFileSync("mkfifo", [file]);
        for (const read of [readOwnerDeviceStateFile, readMcpOwnerDeviceStateFile]) expectStateError(() => read(file), "owner-devices-state-invalid");
        for (const read of [readDeviceLabBinaryFile, readMcpBinaryFile]) expect(() => read(file, "sample")).toThrow("sample-state-invalid");
    });

    it("treats only a missing state file as an empty owner state", () => {
        const file = join(homeDir, "missing", "devices.json");
        expect(readOwnerDeviceStateFile(file)).toEqual([]);
    });

    it.each([
        ["malformed JSON", "{not-json"],
        ["missing devices array", JSON.stringify({})],
        ["non-object entry", JSON.stringify({ devices: [null] })],
        ["missing id", JSON.stringify({ devices: [{ name: "missing" }] })],
        ["empty id", JSON.stringify({ devices: [{ id: "" }] })],
        ["dot id", JSON.stringify({ devices: [{ id: ".." }] })],
        ["path traversal id", JSON.stringify({ devices: [{ id: "../../outside" }] })],
        ["Windows path id", JSON.stringify({ devices: [{ id: "..\\outside" }] })],
        ["absolute path id", JSON.stringify({ devices: [{ id: "/tmp/outside" }] })],
        ["non-ASCII id", JSON.stringify({ devices: [{ id: "device-테스트" }] })],
        ["oversized id", JSON.stringify({ devices: [{ id: "a".repeat(129) }] })],
        ["duplicate id", JSON.stringify({ devices: [{ id: "same" }, { id: "same" }] })],
        ["duplicate Android AVD identity", JSON.stringify({
            devices: [
                { id: "first", avdName: "ccc-0123456789abcdef-shared" },
                { id: "forged", avdName: "ccc-0123456789abcdef-shared" },
            ],
        })],
    ])("rejects %s without replacing the original bytes", (_label, contents) => {
        const file = ownerStateFile("android");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, contents);

        expectStateError(() => readOwnerDeviceStateFile(file), "owner-devices-state-invalid");
        expectStateError(() => readMcpOwnerDeviceStateFile(file), "owner-devices-state-invalid");
        expectStateError(() => readOwnerDevices("android"), "owner-devices-state-invalid");
        expectStateError(() => mutateOwnerDevices("android", () => [{ id: "replacement" }]), "owner-devices-state-invalid");
        expectStateError(() => writeOwnerDevices("android", [{ id: "replacement" }]), "owner-devices-state-invalid");
        expect(readFileSync(file, "utf8")).toBe(contents);
    });

    it("advertises the persisted device-id contract on every public deviceId input", () => {
        const properties = TOOLS.flatMap((tool) => {
            const inputProperties = tool.inputSchema?.properties;
            const deviceId = inputProperties && "deviceId" in inputProperties ? inputProperties.deviceId : undefined;
            return deviceId ? [{ tool: tool.name, deviceId }] : [];
        });
        expect(properties.length).toBeGreaterThan(0);
        for (const { tool, deviceId } of properties) {
            expect(deviceId, tool).toEqual(expect.objectContaining({
                type: "string",
                minLength: 1,
                maxLength: 128,
                pattern: "^(?!\\.\\.?$)[A-Za-z0-9._-]+$",
            }));
        }
    });

    it("rejects oversized state before parsing and preserves it", () => {
        const file = ownerStateFile("android");
        const contents = "x".repeat(OWNER_DEVICE_STATE_FILE_LIMIT_BYTES + 1);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, contents);

        expectStateError(() => mutateOwnerDevices("android", () => []), "owner-devices-file-too-large");
        expect(readFileSync(file, "utf8")).toBe(contents);
    });

    it.runIf(process.platform === "linux")("bounds reads even when the filesystem reports a stale zero size", () => {
        const procFile = "/proc/self/status";
        expectStateError(() => readOwnerDeviceStateFile(procFile, 8), "owner-devices-file-too-large");
        expectStateError(() => readMcpOwnerDeviceStateFile(procFile, 8), "owner-devices-file-too-large");
    });

    it("rejects a mutation that would create an unreadable oversized state", () => {
        const file = ownerStateFile("android");
        const contents = JSON.stringify({ devices: [{ id: "existing" }] });
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, contents);
        const replacement = [{ id: "replacement", payload: "x".repeat(OWNER_DEVICE_STATE_FILE_LIMIT_BYTES) }];

        expectStateError(() => mutateOwnerDevices("android", () => replacement), "owner-devices-file-too-large");
        expectStateError(() => writeOwnerDevices("android", replacement), "owner-devices-file-too-large");
        expect(readFileSync(file, "utf8")).toBe(contents);
    });

    it("atomically preserves a changed same-id successor", () => {
        const original = { id: "device-1", status: "starting", runtime: { runtimeId: "old" } };
        const successor = { id: "device-1", status: "running", runtime: { runtimeId: "successor" } };
        writeOwnerDevices("android", [successor]);

        const stale = transitionOwnerDeviceRecord("android", original.id, original, null);
        expect(stale).toEqual(expect.objectContaining({ found: true, matched: false, currentDevice: successor }));
        expect(readOwnerDevices("android")).toEqual([successor]);

        const current = transitionOwnerDeviceRecord("android", successor.id, successor, { ...successor, status: "stopped" });
        expect(current).toEqual(expect.objectContaining({ found: true, matched: true }));
        expect(readOwnerDevices("android")).toEqual([{ ...successor, status: "stopped" }]);
    });

    it.for(["symbolic", "hard"] as const)("rejects %s state files without touching their targets", (kind, context) => {
        const target = join(homeDir, "external.json");
        const contents = JSON.stringify({ devices: [{ id: "external" }] });
        mkdirSync(homeDir, { recursive: true });
        writeFileSync(target, contents);
        {
            const file = join(homeDir, kind, "devices.json");
            mkdirSync(dirname(file), { recursive: true });
            if (kind === "symbolic") fileSymlinkOrSkip(context, target, file);
            else linkSync(target, file);
            expectStateError(() => readOwnerDeviceStateFile(file), "owner-devices-state-invalid");
            expect(readFileSync(target, "utf8")).toBe(contents);
        }
    });

    it("rejects symlinked managed parent, owner, and backend directories", () => {
        const stateRoot = join(homeDir, ".ccc", "devices");
        const cases = [
            { linked: join(stateRoot, "owners"), suffix: ["owner-a", "android"] },
            { linked: join(stateRoot, "owners", "owner-a"), suffix: ["android"] },
            { linked: join(stateRoot, "owners", "owner-a", "android"), suffix: [] },
        ];

        for (const [index, testCase] of cases.entries()) {
            rmSync(stateRoot, { recursive: true, force: true });
            const external = join(homeDir, `external-${index}`);
            mkdirSync(external, { recursive: true });
            mkdirSync(dirname(testCase.linked), { recursive: true });
            symlinkSync(external, testCase.linked, process.platform === "win32" ? "junction" : "dir");
            const file = join(testCase.linked, ...testCase.suffix, "devices.json");

            expectStateError(() => readOwnerDeviceStateFile(file), "owner-devices-state-read-failed");
            try {
                writeJsonFileAtomically(file, { devices: [{ id: "escaped" }] });
                throw new Error("expected atomic state write to reject a linked parent");
            } catch (error) {
                expect(error).toEqual(expect.objectContaining({ code: "device-lab-state-directory-invalid" }));
            }
            expect(existsSync(join(external, ...testCase.suffix, "devices.json"))).toBe(false);
        }
    });

    it("rechecks backend identity before committing an atomic owner-state write", async () => {
        const backend = join(homeDir, ".ccc", "devices", "owners", "owner-a", "android");
        const displaced = `${backend}.displaced`;
        const external = join(homeDir, "external-race-target");
        const file = join(backend, "devices.json");
        mkdirSync(backend, { recursive: true });
        mkdirSync(external, { recursive: true });

        vi.resetModules();
        let swapOnTemporaryWrite = true;
        vi.doMock("fs", async (importOriginal) => {
            const actual = await importOriginal<typeof import("fs")>();
            return {
                ...actual,
                writeFileSync(path: Parameters<typeof actual.writeFileSync>[0], ...args: unknown[]) {
                    const result = (actual.writeFileSync as (...values: unknown[]) => void)(path, ...args);
                    if (swapOnTemporaryWrite && String(path).startsWith(`${file}.`) && String(path).endsWith(".tmp")) {
                        swapOnTemporaryWrite = false;
                        actual.renameSync(backend, displaced);
                        actual.symlinkSync(external, backend, process.platform === "win32" ? "junction" : "dir");
                    }
                    return result;
                },
            };
        });

        try {
            const raced = await import("@ccc/device-lab/device-lab-shared-state.js?owner-parent-race");
            expect(() => raced.writeJsonFileAtomically(file, { devices: [{ id: "escaped" }] })).toThrow(
                /Unsafe device-lab state directory/,
            );
            expect(existsSync(join(external, "devices.json"))).toBe(false);
        } finally {
            vi.doUnmock("fs");
            vi.resetModules();
            rmSync(backend, { recursive: true, force: true });
            if (existsSync(displaced)) renameSync(displaced, backend);
        }
    });
});
