import { spawnSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceLabSmoke } from "../device-lab-admin.js";

vi.mock("child_process", () => ({
    spawnSync: vi.fn(),
}));

const spawnSyncMock = vi.mocked(spawnSync);
const originalPlatform = process.platform;
const originalLocalAppData = process.env.LOCALAPPDATA;
let tempRoot: string | null = null;

function setPlatform(platform: NodeJS.Platform) {
    Object.defineProperty(process, "platform", {
        configurable: true,
        value: platform,
    });
}

describe("deviceLabSmoke command discovery", () => {
    beforeEach(() => {
        vi.stubEnv("ANDROID_HOME", "");
        vi.stubEnv("ANDROID_SDK_ROOT", "");
        setPlatform("win32");
        spawnSyncMock.mockReset();
        vi.stubEnv("PATH", "");
        spawnSyncMock.mockReturnValue({ status: 0, stdout: "ok\n", stderr: "" } as ReturnType<typeof spawnSync>);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        setPlatform(originalPlatform);
        if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = originalLocalAppData;
        if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
        tempRoot = null;
    });

    it("finds the programs of the Microsoft Store when they are not on PATH", () => {
        tempRoot = join(tmpdir(), `ccc-windows-apps-${Date.now()}`);
        const apps = join(tempRoot, "Microsoft", "WindowsApps"), wsb = join(apps, "wsb.exe");
        mkdirSync(apps, { recursive: true });
        writeFileSync(wsb, "");
        process.env.LOCALAPPDATA = tempRoot;
        const smoke = deviceLabSmoke("/project/windows-smoke", 100, undefined, { mode: "real-provider" });
        const windows = smoke.results.find((result) => result.backend === "windows-sandbox");

        expect(windows).toEqual(expect.objectContaining({ status: "PASS" }));
        expect(windows?.commands?.[0].command).toBe(`${wsb} --help`);
        expect(spawnSyncMock).toHaveBeenCalledWith(
            wsb,
            ["--help"],
            expect.objectContaining({ timeout: 100, windowsHide: true }),
        );
        for (const call of spawnSyncMock.mock.calls) {
            expect(call[2]).toEqual(expect.objectContaining({ windowsHide: true }));
        }
    });

    it("discovers Android Studio SDK tools from LOCALAPPDATA when they are not on PATH", () => {
        tempRoot = join(tmpdir(), `ccc-android-sdk-${Date.now()}`);
        const sdk = join(tempRoot, "Android", "Sdk");
        mkdirSync(join(sdk, "platform-tools"), { recursive: true });
        mkdirSync(join(sdk, "emulator"), { recursive: true });
        mkdirSync(join(sdk, "cmdline-tools", "13.0", "bin"), { recursive: true });
        writeFileSync(join(sdk, "platform-tools", "adb.exe"), "");
        writeFileSync(join(sdk, "emulator", "emulator.exe"), "");
        writeFileSync(join(sdk, "cmdline-tools", "13.0", "bin", "avdmanager.bat"), "");
        process.env.LOCALAPPDATA = tempRoot;
        const smoke = deviceLabSmoke("/project/android-sdk-smoke", 100, undefined, { mode: "real-provider" });
        const android = smoke.results.find((result) => result.backend === "android-emulator");
        const physical = smoke.results.find((result) => result.backend === "android-device");

        expect(android).toEqual(expect.objectContaining({ status: "PASS" }));
        expect(physical).toEqual(expect.objectContaining({ status: "PASS" }));
        expect(android?.commands?.map((command) => command.command)).toEqual(expect.arrayContaining([
            `${join(sdk, "platform-tools", "adb.exe")} version`,
            `${join(sdk, "emulator", "emulator.exe")} -list-avds`,
        ]));
    });
});
