import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { programFile } from "@ccc/device-lab/program-search.js";
import { afterEach, describe, expect, it } from "vitest";
import { wdaLocalPort } from "../../packages/device-lab/src/device-lab/domain/broker-appium.js";
import { deviceShellWord } from "../../packages/device-lab/src/device-lab/domain/device-shell.js";
import { sourceShowsText } from "../../packages/device-lab/providers/domain/ui-source.mjs";
import { parseXctraceDevices } from "../../packages/device-lab/src/device-lab/domain/xctrace-devices.js";
import { androidEnvironmentObservation, performAndroidAppEffect } from "../../packages/device-lab/providers/backends/android.mjs";
import { macosGuestHelperScript } from "../../packages/device-lab/providers/backends/macos-vm.mjs";
import { androidDoubleTap, androidTypeText } from "../../packages/device-lab/providers/commands.mjs";

const pwsh = ["pwsh", "powershell"].map(name => programFile(name)).find(Boolean);
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function folder() { const path = mkdtempSync(join(tmpdir(), "ccc-phone-")); folders.push(path); return path; }

describe("the iPhones of a Mac", () => {
    const listed = parseXctraceDevices([
        "== Devices ==",
        "Kim's MacBook Pro (12345678-1234-1234-1234-123456789ABC)",
        "Old Mac (15.5) (12345678-1234-1234-1234-123456789ABD)",
        "업무용 (2) (18.5) (00008110-001234567890801E)",
        "Bob (18.5) (00008110-001234567890802E)",
        "Simulator tester (17.0.1) (00008120-001234567890801E) (Network)",
        "Kim's Apple Watch (11.0) (00008301-001234567890801E)",
        "",
        "== Devices Offline ==",
        "Drawer (16.7) (0123456789abcdef0123456789abcdef01234567)",
        "",
        "== Simulators ==",
        "iPhone 16 (18.5) (AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE)",
    ].join("\r\n"));
    it("are found whatever people call them", () => {
        expect(listed.map(({ name, version, connection, availability }) => ({ name, version, connection, availability }))).toEqual([
            { name: "업무용 (2)", version: "18.5", connection: "usb", availability: "available" },
            { name: "Bob", version: "18.5", connection: "usb", availability: "available" },
            { name: "Simulator tester", version: "17.0.1", connection: "wifi", availability: "available" },
            { name: "Drawer", version: "16.7", connection: "usb", availability: "unavailable" },
        ]);
    });
});

describe("Appium", () => {
    it("gives every iOS device its own port for WebDriverAgent, never one of a server", () => {
        const servers = Array.from({ length: 20_000 }, (_, index) => 20_000 + index), ports = servers.map(port => wdaLocalPort(`http://127.0.0.1:${port}`)!);
        expect(new Set(ports).size).toBe(servers.length);
        expect(ports.some(port => port >= 20_000 && port < 40_000)).toBe(false);
        expect(wdaLocalPort("http://127.0.0.1:4723/")).toBe(14_723);
        expect(wdaLocalPort("http://127.0.0.1")).toBeNull();
    });
    it("finds a text as people read it on the screen", () => {
        const source = '<node text="Terms &amp; &quot;Privacy&quot; &#50504;&#xb155; &amp;lt;" />';
        for (const text of ['Terms & "Privacy"', "안녕", "&lt;", "&amp;"]) expect(sourceShowsText(source, text)).toBe(true);
        expect(sourceShowsText(source, "Terms and")).toBe(false);
    });
});

describe.skipIf(process.platform === "win32")("the shell of an Android device", () => {
    /** A real shell, with an `input` that writes down when it runs and what it gets. */
    function shell([, line]: string[], status = 0) {
        const bin = folder(), log = join(bin, "log");
        writeFileSync(join(bin, "input"), `#!/bin/sh\nprintf '%s\\n' "$(date +%s%N) $*" >> '${log}'\nsleep 0.3\nexit ${status}\n`);
        chmodSync(join(bin, "input"), 0o755);
        const result = spawnSync("/bin/sh", ["-c", line], { env: { PATH: [bin, process.env.PATH].join(delimiter) }, encoding: "utf8" });
        const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(call => ({ at: Number(call.split(" ")[0]) / 1e6, text: call.slice(call.indexOf(" ") + 1) })) : [];
        return { status: result.status, calls };
    }
    it("gets both taps soon after each other, although each command takes longer", () => {
        const { status, calls } = shell(androidDoubleTap({ x: 10, y: 20 }));
        expect(status).toBe(0);
        expect(calls.map(call => call.text)).toEqual(["tap 10 20", "tap 10 20"]);
        // Android counts two taps within 300 ms.
        expect(calls[1].at - calls[0].at).toBeLessThan(290);
        expect(shell(androidDoubleTap({ x: 1, y: 2 }), 1).status).toBe(1);
    });
    it("gets every argument as one word", () => {
        const words = ["/sdcard/my video.mp4", "a;b", "it's", "한글", "$HOME"];
        expect(spawnSync("/bin/sh", ["-c", ["printf", "%s\\n", ...words].map(deviceShellWord).join(" ")], { encoding: "utf8" }).stdout).toBe(words.join("\n") + "\n");
    });
    it("gets a %s of the text as such", () => {
        expect(shell(androidTypeText("a b%sc 'd'")).calls.map(call => call.text)).toEqual(["text a%sb%", "text sc%s'd'"]);
    });
});

describe("the helper of a macOS machine", () => {
    /** Runs one of its scripts with stand-ins for the functions of macOS, and returns the events in their order. */
    function helper(action: string, ...args: string[]) {
        const script = macosGuestHelperScript({ id: "mac" }), source = script.slice(script.indexOf(`  ${action})`)).match(/<<'JXA'\n([\s\S]*?)\nJXA/)![1];
        const events: unknown[] = [];
        const system = Object.assign((text: string) => ({ dataUsingEncoding: () => ({ bytes: text }) }), {
            kCGEventLeftMouseDown: "down", kCGEventLeftMouseUp: "up", CGPointMake: (x: number, y: number) => [x, y], kCGMouseEventClickState: "clicks",
            CGEventCreateMouseEvent: (_source: null, kind: string) => ({ kind }), CGEventCreateKeyboardEvent: (_source: null, _key: number, down: boolean) => ({ down }),
            CGEventSetIntegerValueField: (event: Record<string, unknown>, field: string, value: number) => { event[field] = value; },
            CGEventKeyboardSetUnicodeString: (event: Record<string, unknown>, length: number, text: string) => { Object.assign(event, { length, text }); },
            CGEventPost: (_tap: unknown, event: unknown) => { events.push(event); },
        });
        new Function("$", "ObjC", "Application", "delay", `${source}\nreturn run;`)(system, { import() {}, bindFunction() {} }, () => ({ keystroke: (text: string) => { events.push(text); } }), () => undefined)(args);
        return events;
    }
    it("marks the second click of a double click", () => {
        expect(helper("double_click", "1", "2")).toEqual([{ kind: "down", clicks: 1 }, { kind: "up", clicks: 1 }, { kind: "down", clicks: 2 }, { kind: "up", clicks: 2 }]);
    });
    it("sends letters that no key has as text", () => {
        expect(helper("type", "a b안😀\n")).toEqual(["a b", { down: true, length: 1, text: "안" }, { down: false, length: 1, text: "안" },
            { down: true, length: 2, text: "😀" }, { down: false, length: 2, text: "😀" }, "\n"]);
    });
});

describe("answers of adb that look like a success", () => {
    it.skipIf(process.platform === "win32")("are a failure when no app opens the address", () => {
        const adb = join(folder(), "adb");
        writeFileSync(adb, "#!/bin/sh\necho 'Starting: Intent { act=android.intent.action.VIEW dat=foo://x }'\necho 'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=foo://x flg=0x10000000 }' >&2\n");
        chmodSync(adb, 0o755);
        expect(performAndroidAppEffect(adb, ["-s", "x"], { kind: "open-url", url: "foo://x" })).toMatchObject({ kind: "failed", command: { status: 0 } });
    });
    it("are a failure when the device has no command for the clipboard", () => {
        expect(androidEnvironmentObservation({ status: 0, stdout: "No shell command implementation.\n", stderr: "" }).kind).toBe("failed");
        expect(androidEnvironmentObservation({ status: 0, stdout: "copied: No shell command implementation.\n", stderr: "" }).kind).toBe("succeeded");
    });
});

describe.skipIf(!pwsh)("commands in Windows Sandbox", () => {
    /** Runs the part of the helper that carries out a command, in a real PowerShell. */
    function run(command: string) {
        const helper = readFileSync(fileURLToPath(new URL("../../packages/device-lab/providers/backends/windows-helper.ps1", import.meta.url)), "utf8");
        const start = helper.indexOf("{", helper.indexOf("Start-Job -ArgumentList $CommandText -ScriptBlock")), end = helper.indexOf("$Completed = Wait-Job");
        const file = join(folder(), "run.ps1");
        writeFileSync(file, `$Block = ${helper.slice(start, end)}\n& $Block '${command.replaceAll("'", "''")}' | ConvertTo-Json -Compress\n`);
        const result = spawnSync(pwsh!, ["-NoProfile", "-NonInteractive", "-File", file], { encoding: "utf8" });
        return JSON.parse(result.stdout) as { stdout: string; stderr: string; status: number };
    }
    it("tell a failure as one", () => {
        expect(run("Write-Output hello")).toEqual({ stdout: "hello", stderr: "", status: 0 });
        expect(run("Get-Item ./missing-file")).toMatchObject({ stdout: "", status: 1, stderr: expect.stringContaining("missing-file") });
        // Like every shell, it answers for the last command.
        expect(run("Get-Item ./missing-file; Write-Output done")).toMatchObject({ stdout: "done", status: 0, stderr: expect.stringContaining("missing-file") });
        expect(run("throw 'broken'")).toMatchObject({ status: 1, stderr: "broken" });
        expect(run("node -e 'process.exit(3)'")).toMatchObject({ status: 3 });
        expect(run("node -e 'console.error(1)'")).toMatchObject({ status: 0, stderr: "1" });
    }, 60_000);
});
