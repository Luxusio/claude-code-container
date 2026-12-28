import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectMobileEffects } from "../../device-lab-mcp/src/domain/device-request.mjs";
import { appiumInstallation } from "../../packages/device-lab/providers/adapters/appium-installation.mjs";
import { performIosAppiumEffect } from "../../packages/device-lab/providers/backends/ios-simulator.mjs";
import { iosControlRequest } from "../../packages/device-lab/providers/domain/ios-control-transfer.mjs";
import { iosKeyText } from "../../packages/device-lab/providers/domain/ios-key.mjs";
import { validateAppiumRequestBody } from "../../packages/device-lab/src/device-lab/domain/broker-appium.js";
import { iosSessionPreparationMs, opensIosSession } from "../../packages/device-lab/src/device-lab/domain/ios-session-time.js";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";

describe("a key on an iPhone", () => {
    it.each([["enter", "\n"], ["Return", "\n"], ["Tab", "\t"], ["Backspace", "\b"], ["Escape", "\x1b"], ["\ue007", "\n"], ["a", "a"], ["5", "5"], ["가", "가"]])("%s is pressed and not spelled", (key, text) => {
        expect(iosKeyText(key)).toEqual({ text });
        expect(selectMobileEffects("mobile_key", { key }, "ios-device")).toEqual({ effects: [{ kind: "send-key", key: text }] });
        expect(iosControlRequest("mobile_key", { key })).toMatchObject({ args: { text }, payload: { key } });
        expect(validateAppiumRequestBody("ios-device", "POST", "/keys", { text, value: [text] })).toEqual({ ok: true });
    });
    it("that it does not have is not typed as a word", () => {
        const refusal = { error: expect.stringContaining("cannot press this key: F5") };
        expect(selectMobileEffects("mobile_key", { key: "F5" }, "ios-device")).toEqual(refusal);
        expect(iosControlRequest("mobile_key", { key: "F5" })).toEqual(refusal);
    });
});

describe("the name of an Android key", () => {
    it("is given to the program that knows the names", () => {
        expect(selectMobileEffects("mobile_key", { key: "KEYCODE_ENTER" }, "android-emulator")).toEqual({ effects: [{ kind: "send-key-name", key: "KEYCODE_ENTER" }] });
        expect(selectMobileEffects("mobile_key", { key: "a" }, "android-emulator")).toEqual({ effects: [{ kind: "send-key", key: "a" }] });
        const shell = (args: string[]) => validateAppiumRequestBody("android-emulator", "POST", "/execute/sync", { script: "mobile: shell", args: [{ command: "input", args }] });
        expect(shell(["keyevent", "KEYCODE_ENTER"])).toEqual({ ok: true });
        for (const args of [["keyevent", "ENTER; reboot"], ["keyevent", "$(reboot)"], ["text", "ENTER"], ["keyevent", "ENTER", "HOME"]]) expect(shell(args).ok).toBe(false);
    });
});

describe("Appium for an iPhone", () => {
    let home: string, restore: () => void;
    const put = (...parts: string[]) => { const path = join(home, ...parts); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "{}"); return path; };
    beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ccc-ios-appium-")); restore = isolateDeviceLabTestEnvironment(home); vi.stubEnv("APPIUM_HOME", undefined); });
    afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); restore(); rmSync(home, { recursive: true, force: true }); });

    it("is the one that the broker installed, started where its driver is", () => {
        const root = join(home, ".ccc/devices/broker/appium-runtime");
        const entry = put(".ccc/devices/broker/appium-runtime/node_modules/appium/index.js");
        put(".ccc/devices/broker/appium-runtime/node_modules/appium-xcuitest-driver/package.json");
        expect(appiumInstallation("appium-xcuitest-driver").appium).not.toBe(entry);
        put(".ccc/devices/broker/appium-runtime/.ccc-runtime.json");
        expect(appiumInstallation("appium-xcuitest-driver")).toEqual({ appium: entry, driver: join(root, "node_modules/appium-xcuitest-driver"),
            program: process.execPath, args: [entry], cwd: root });
    });
    it("may be the user's own, whose drivers are in the folder of Appium", () => {
        expect(appiumInstallation("appium-xcuitest-driver").driver).toBeNull();
        put(".appium/node_modules/appium-xcuitest-driver/package.json");
        expect(appiumInstallation("appium-xcuitest-driver").driver).toBe(join(home, ".appium/node_modules/appium-xcuitest-driver"));
    });
    it("keeps a session unless it says that the session has ended", async () => {
        const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async (url: string) => {
            expect(url).toBe("http://127.0.0.1:1/session/one/timeouts");
            return Response.json(body, { status });
        }));
        const look = () => performIosAppiumEffect({ kind: "session-status", serverUrl: "http://127.0.0.1:1", sessionId: "one" });
        for (const [status, error] of [[200, ""], [405, "unknown method"], [404, "unknown command"]] as const) { answer(status, { value: { error } }); await expect(look()).resolves.toBeUndefined(); }
        answer(404, { value: { error: "invalid session id" } });
        await expect(look()).rejects.toThrow("HTTP 404");
        vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
        await expect(look()).rejects.toThrow("fetch failed");
    });
});

describe("a tool that opens an Appium session", () => {
    const either = ["mobile_dump_ui", "mobile_wait_for_text", "mobile_tap", "mobile_key", "mobile_type_text", "mobile_home", "mobile_set_orientation"];
    const phone = ["device_screenshot", "mobile_screenshot", "mobile_wait_for_app", "mobile_stop_app"];
    const neither = ["mobile_session_status", "mobile_open_url", "mobile_install_app", "mobile_launch_app", "mobile_grant_permission", "mobile_get_clipboard", "mobile_set_location", "device_status"];
    it("is told from one that simctl or devicectl does", () => {
        for (const tool of either) for (const backend of ["ios-simulator", "ios-device"]) expect(opensIosSession(tool, backend), tool).toBe(true);
        for (const tool of phone) expect([opensIosSession(tool, "ios-device"), opensIosSession(tool, "ios-simulator")], tool).toEqual([true, false]);
        for (const tool of neither) for (const backend of ["ios-simulator", "ios-device"]) expect(opensIosSession(tool, backend), tool).toBe(false);
        for (const tool of either) expect(opensIosSession(tool, "android-device"), tool).toBe(false);
        for (const tool of [...either, ...phone]) expect(iosSessionPreparationMs(tool, "ios-device"), tool).toBeGreaterThan(0);
    });
});
