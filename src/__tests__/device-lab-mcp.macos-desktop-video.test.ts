import { existsSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupFakeMacosMcpContext, createFakeMacosMcpContext, type FakeMacosMcpContext } from "./helpers/fake-macos-mcp-fixture.js";
import { handleMacosTool } from "@ccc/device-lab/providers/backends/macos-vm.mjs";

/** Where the VM is is asked before each use of ssh. */
const loggedCommands = (path: string) => readFileSync(path, "utf-8").replace(/^tart ip .*\n/gm, "");

describe("macOS VM desktop helper and video tools with fake Tart provider", () => {
    let context: FakeMacosMcpContext;
    let homeDir: string;
    let logPath: string;

    async function withNativeReply(command: "ssh" | "scp", body: string, check: () => Promise<void>) {
        const executable = join(context.binDir, command);
        const original = readFileSync(executable, "utf-8");
        const newline = original.indexOf("\n");
        writeFileSync(executable, original.slice(0, newline + 1) + `{\n${body}\n}\n` + original.slice(newline + 1));
        try { await check(); } finally { writeFileSync(executable, original); }
    }

    beforeAll(() => {
        context = createFakeMacosMcpContext();
        homeDir = context.homeDir;
        logPath = context.logPath;
    });

    afterAll(() => {
        cleanupFakeMacosMcpContext(context);
    });

    it("executes desktop helper, file transfer, screenshot, accessibility, and recording actions", async () => {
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
        expect(create?.isError).not.toBe(true);

        const deviceId = JSON.parse((create?.content as Array<{ text: string }>)[0].text).device.id as string;
        expect(deviceId).toMatch(/^macos-[0-9a-f-]{36}$/);
        const start = await handleMacosTool("device_start", { deviceId });
        expect(start?.isError).not.toBe(true);
        const started = JSON.parse(((start?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            device: { helper: { hostHelperScript: string; provisioning: { status: string; provider: string; remoteScriptPath: string } } };
            helper: { status: string; provider: string };
        };
        expect(started.helper).toEqual(expect.objectContaining({ status: "provisioned", provider: "ssh-scp" }));
        expect(started.device.helper.provisioning).toEqual(expect.objectContaining({
            status: "provisioned",
            provider: "ssh-scp",
            remoteScriptPath: `/tmp/ccc-${deviceId}-guest-helper.sh`,
        }));
        const hostHelperScript = readFileSync(started.device.helper.hostHelperScript, "utf-8");
        expect(hostHelperScript).toContain("window_list|focus_window)");
        expect(hostHelperScript).toContain("accessibility_snapshot)");

        const exec = await handleMacosTool("device_exec", { deviceId, command: "whoami" });
        expect(exec?.isError).not.toBe(true);
        expect(JSON.parse(((exec?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual({
            stdout: "ssh output\n",
            stderr: "",
            status: 0,
            provider: "ssh",
        });

        const failedExec = await handleMacosTool("device_exec", { deviceId, command: "fail-command" });
        expect(failedExec?.isError).not.toBe(true);
        const failedExecPayload = JSON.parse(((failedExec?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            stdout: string;
            stderr: string;
            status: number;
        };
        expect(failedExecPayload.stdout).toContain("ssh failure stdout");
        expect(failedExecPayload.stderr).toContain("ssh failure stderr");
        expect(failedExecPayload.status).toBe(7);

        const uploadSource = join(homeDir, "mac-upload.txt");
        writeFileSync(uploadSource, "upload");
        const upload = await handleMacosTool("device_upload", { deviceId, localPath: uploadSource, remotePath: "/tmp/mac-upload.txt" });
        expect(upload?.isError).not.toBe(true);
        expect(JSON.parse(((upload?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual({
            uploaded: { localPath: uploadSource, remotePath: "/tmp/mac-upload.txt" },
            stdout: "",
            stderr: "",
            provider: "scp",
        });

        const downloadTarget = join(homeDir, "mac-download.txt");
        const download = await handleMacosTool("device_download", { deviceId, remotePath: "/tmp/mac-download.txt", localPath: downloadTarget });
        expect(download?.isError).not.toBe(true);
        expect(JSON.parse(((download?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual({
            downloaded: { remotePath: "/tmp/mac-download.txt", localPath: downloadTarget },
            stdout: "",
            stderr: "",
            provider: "scp",
        });
        expect(readFileSync(downloadTarget, "utf-8")).toBe("fakepng");
        const transferLog = loggedCommands(logPath);
        const escapedTempRoot = tmpdir().replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
        const uploadStagePath = transferLog.match(new RegExp("(" + escapedTempRoot + "[\\\\/]ccc-device-upload-[^\r\n]*[\\\\/]payload) ccc@192\\.0\\.2\\.44:/tmp/mac-upload\\.txt"))?.[1];
        const downloadStagePath = transferLog.match(new RegExp("ccc@192\\.0\\.2\\.44:/tmp/mac-download\\.txt (" + escapedTempRoot + "[\\\\/]ccc-device-download-[^\r\n]*[\\\\/]payload)"))?.[1];
        expect(uploadStagePath).toBeTruthy();
        expect(downloadStagePath).toBeTruthy();
        expect(existsSync(uploadStagePath || "")).toBe(false);
        expect(existsSync(downloadStagePath || "")).toBe(false);

        const logBeforeRejectedTransfer = loggedCommands(logPath);
        const rejectedUpload = await handleMacosTool("device_upload", { deviceId, localPath: uploadSource, remotePath: "/tmp/bad file.txt" });
        expect(rejectedUpload?.isError).toBe(true);
        expect((rejectedUpload?.content as Array<{ text?: string }>)[0].text).toContain("upload-remote-path-scp-unsafe-path");
        const rejectedDownload = await handleMacosTool("device_download", { deviceId, remotePath: "/tmp/../escape.txt", localPath: join(homeDir, "bad-mac-download.txt") });
        expect(rejectedDownload?.isError).toBe(true);
        expect((rejectedDownload?.content as Array<{ text?: string }>)[0].text).toContain("download-remote-path-traversal-rejected");
        expect(loggedCommands(logPath)).toBe(logBeforeRejectedTransfer);

        const screenshot = await handleMacosTool("device_screenshot", { deviceId });
        expect(screenshot?.isError).not.toBe(true);
        expect((screenshot?.content as Array<{ type: string; data: string; mimeType: string }>)[0]).toEqual({
            type: "image",
            data: Buffer.from("fakepng").toString("base64"),
            mimeType: "image/png",
        });
        const screenshotLog = loggedCommands(logPath);
        const localScreenshotPath = screenshotLog.match(/ccc@192\.0\.2\.44:\/tmp\/ccc-macos-[0-9a-f-]+-[0-9a-f-]+-screenshot\.png (.+)/)?.[1];
        expect(localScreenshotPath).toMatch(/ccc-macos-screenshot-/);
        expect(existsSync(localScreenshotPath || "")).toBe(false);

        const click = await handleMacosTool("device_click", {
            deviceId,
            x: 22,
            y: 33,
            button: "right",
        });
        expect(click?.isError).not.toBe(true);
        expect(JSON.parse(((click?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            provider: "ssh-macos-helper",
            remoteScriptPath: `/tmp/ccc-${deviceId}-guest-helper.sh`,
            clicked: { x: 22, y: 33, button: "right" },
        }));

        const doubleClick = await handleMacosTool("device_double_click", {
            deviceId,
            x: 44,
            y: 55,
        });
        expect(doubleClick?.isError).not.toBe(true);
        expect(JSON.parse(((doubleClick?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            provider: "ssh-macos-helper",
            doubleClicked: { x: 44, y: 55, button: "left" },
        }));

        const key = await handleMacosTool("device_key", {
            deviceId,
            key: "Command+Shift+A",
        });
        expect(key?.isError).not.toBe(true);
        expect(JSON.parse(((key?.content as Array<{ text?: string }>)[0].text ?? "{}")).key).toEqual({
            key: "Command+Shift+A",
            keyCode: 0,
            modifiers: ["command", "shift"],
        });

        const logBeforeUnsupportedKey = loggedCommands(logPath);
        const unsupportedKey = await handleMacosTool("device_key", {
            deviceId,
            key: "Hyper+Nope",
        });
        expect(unsupportedKey?.isError).toBe(true);
        expect((unsupportedKey?.content as Array<{ text?: string }>)[0].text).toContain("Unsupported macOS key expression");
        const unsupportedModifier = await handleMacosTool("device_key", {
            deviceId,
            key: "Hyper+A",
        });
        expect(unsupportedModifier?.isError).toBe(true);
        expect((unsupportedModifier?.content as Array<{ text?: string }>)[0].text).toContain("Unsupported macOS key expression");
        expect(loggedCommands(logPath)).toBe(logBeforeUnsupportedKey);

        const type = await handleMacosTool("device_type", {
            deviceId,
            text: "hello 'mac' {literal}",
        });
        expect(type?.isError).not.toBe(true);
        expect(JSON.parse(((type?.content as Array<{ text?: string }>)[0].text ?? "{}")).typed).toEqual({
            text: "hello 'mac' {literal}",
        });

        const scroll = await handleMacosTool("device_scroll", {
            deviceId,
            direction: "left",
            amount: 4,
        });
        expect(scroll?.isError).not.toBe(true);
        expect(JSON.parse(((scroll?.content as Array<{ text?: string }>)[0].text ?? "{}")).scrolled).toEqual({
            direction: "left",
            amount: 4,
        });

        const cursor = await handleMacosTool("device_cursor_position", { deviceId });
        expect(cursor?.isError).not.toBe(true);
        expect(JSON.parse(((cursor?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            provider: "ssh-macos-helper",
            cursor: { x: 101, y: 202 },
        }));

        const windowList = await handleMacosTool("device_window_list", { deviceId });
        expect(windowList?.isError).not.toBe(true);
        expect(JSON.parse(((windowList?.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            provider: "macos-system-events",
            remoteScriptPath: `/tmp/ccc-${deviceId}-guest-helper.sh`,
            windows: [
                expect.objectContaining({
                    processName: "TextEdit",
                    processId: 501,
                    title: "Notes",
                    role: "AXWindow",
                    position: [10, 20],
                    size: [300, 200],
                }),
            ],
        }));

        const accessibilitySnapshot = await handleMacosTool("device_accessibility_snapshot", {
            deviceId,
            maxDepth: 99,
            maxNodes: 5000,
        });
        expect(accessibilitySnapshot?.isError).not.toBe(true);
        const accessibilitySnapshotPayload = JSON.parse(((accessibilitySnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            provider: string;
            remoteScriptPath: string;
            accessibility: {
                provider: string;
                maxDepth: number;
                maxNodes: number;
                nodeCount: number;
                root: { name: string; role: string; children: Array<{ name: string; role: string; children: Array<{ name: string; role: string }> }> };
            };
        };
        expect(accessibilitySnapshotPayload.provider).toBe("macos-system-events");
        expect(accessibilitySnapshotPayload.remoteScriptPath).toBe(`/tmp/ccc-${deviceId}-guest-helper.sh`);
        expect(accessibilitySnapshotPayload.accessibility).toEqual(expect.objectContaining({
            provider: "macos-system-events",
            maxDepth: 8,
            maxNodes: 1000,
            nodeCount: 3,
        }));
        expect(accessibilitySnapshotPayload.accessibility.root.children[0]).toEqual(expect.objectContaining({
            name: "TextEdit",
            role: "AXApplication",
            children: [expect.objectContaining({ name: "Notes", role: "AXWindow" })],
        }));

        const minimumAccessibilitySnapshot = await handleMacosTool("device_accessibility_snapshot", {
            deviceId,
            maxDepth: -9,
            maxNodes: 0,
        });
        expect(minimumAccessibilitySnapshot?.isError).not.toBe(true);
        expect(JSON.parse(((minimumAccessibilitySnapshot?.content as Array<{ text?: string }>)[0].text ?? "{}")).accessibility).toEqual(expect.objectContaining({
            maxDepth: 0,
            maxNodes: 1,
            nodeCount: 1,
            root: expect.objectContaining({ children: [] }),
        }));

        const initialRecordStatus = await handleMacosTool("device_record_video_status", { deviceId });
        expect(initialRecordStatus?.isError).not.toBe(true);
        expect(JSON.parse(((initialRecordStatus?.content as Array<{ text?: string }>)[0].text ?? "{}")).recording).toBeNull();

        const stopWithoutRecording = await handleMacosTool("device_record_video_stop", { deviceId });
        expect(stopWithoutRecording?.isError).toBe(true);
        expect((stopWithoutRecording?.content as Array<{ text?: string }>)[0].text).toContain("No macOS VM recording active");

        const recordStart = await handleMacosTool("device_record_video_start", {
            deviceId,
            remotePath: "/tmp/custom-macos-recording.mov",
            localPath: join(homeDir, "custom-macos-recording.mov"),
            timeLimitSec: 30,
        });
        expect(recordStart?.isError).not.toBe(true);
        const recordStartPayload = JSON.parse(((recordStart?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            deviceId: string;
            recording: { active: boolean; provider: string; runtimeId: string; processIdentity: { pid: number; startToken: string; commandHash: string }; remotePath: string; localPath: string; timeLimitSec: number };
        };
        expect(recordStartPayload.deviceId).toBe(deviceId);
        expect(recordStartPayload.recording).toEqual(expect.objectContaining({
            active: true,
            provider: "ssh-screencapture-video",
            runtimeId: expect.any(String),
            processIdentity: expect.objectContaining({
                pid: expect.any(Number),
                startToken: expect.any(String),
                commandHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
            remotePath: "/tmp/custom-macos-recording.mov",
            localPath: join(homeDir, "custom-macos-recording.mov"),
            timeLimitSec: 30,
        }));

        const duplicateRecordStart = await handleMacosTool("device_record_video_start", { deviceId });
        expect(duplicateRecordStart?.isError).toBe(true);
        expect((duplicateRecordStart?.content as Array<{ text?: string }>)[0].text).toContain("macOS VM recording already active");

        const logBeforeInvalidRecordStop = loggedCommands(logPath);
        const invalidRecordStop = await handleMacosTool("device_record_video_stop", {
            deviceId,
            localPath: join(homeDir, ".env"),
        });
        expect(invalidRecordStop?.isError).toBe(true);
        expect((invalidRecordStop?.content as Array<{ text?: string }>)[0].text).toContain("recording-local-path-secret-looking-file");
        expect(loggedCommands(logPath).slice(logBeforeInvalidRecordStop.length)).toBe("");

        const activeRecordStatus = await handleMacosTool("device_record_video_status", { deviceId });
        expect(activeRecordStatus?.isError).not.toBe(true);
        expect(JSON.parse(((activeRecordStatus?.content as Array<{ text?: string }>)[0].text ?? "{}")).recording).toEqual(expect.objectContaining({
            active: true,
            provider: "ssh-screencapture-video",
        }));

        const recordStop = await handleMacosTool("device_record_video_stop", { deviceId });
        expect(recordStop?.isError).not.toBe(true);
        const recordStopPayload = JSON.parse(((recordStop?.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            recording: { active: boolean; localPath: string };
            device: { recording: unknown };
        };
        expect(recordStopPayload.recording).toEqual(expect.objectContaining({
            active: false,
            provider: "ssh-screencapture-video",
            remotePath: "/tmp/custom-macos-recording.mov",
            localPath: join(homeDir, "custom-macos-recording.mov"),
            timeLimitSec: 30,
        }));
        expect(recordStopPayload.device.recording).toBeNull();
        expect(readFileSync(join(homeDir, "custom-macos-recording.mov"), "utf-8")).toBe("fakepng");

        const retryRecordingPath = join(homeDir, "retry-macos-recording.mov");
        writeFileSync(retryRecordingPath, "original");
        const retryRecordStart = await handleMacosTool("device_record_video_start", {
            deviceId,
            remotePath: "/tmp/fail-once-recording-copy.mov",
            localPath: retryRecordingPath,
        });
        expect(retryRecordStart?.isError).not.toBe(true);
        const rejectedRecordCopy = await handleMacosTool("device_record_video_stop", { deviceId });
        expect(rejectedRecordCopy?.isError).toBe(true);
        expect((rejectedRecordCopy?.content as Array<{ text?: string }>)[0].text).toContain("remains pending finalization");
        expect(readFileSync(retryRecordingPath, "utf-8")).toBe("original");
        const pendingMacosRecording = await handleMacosTool("device_record_video_status", { deviceId });
        expect(JSON.parse(((pendingMacosRecording?.content as Array<{ text?: string }>)[0].text ?? "{}")).recording).toEqual(expect.objectContaining({
            active: false,
            remotePath: "/tmp/fail-once-recording-copy.mov",
        }));
        const retriedRecordCopy = await handleMacosTool("device_record_video_stop", { deviceId });
        expect(retriedRecordCopy?.isError).not.toBe(true);
        expect(readFileSync(retryRecordingPath, "utf-8")).toBe("fakepng");

        // AC-005: successful transport with absent or invalid helper JSON keeps
        // ordinary action defaults, while focus requires explicit verification.
        for (const reply of ["", "not-json", '{"ok":false,"cursor":false,"windows":{},"provider":""}']) {
            await withNativeReply("ssh", `
                const wire = process.argv.slice(2).join(" ");
                if (wire.includes("guest-helper.sh'")) {
                    require("node:fs").appendFileSync(process.env.FAKE_TART_LOG, "ssh " + wire + "\\n");
                    process.stdout.write(${JSON.stringify(reply)}); process.exit(0);
                }`, async () => {
                const cases = [
                    ["device_click", { x: 8, y: 9 }, "clicked", { x: 8, y: 9, button: "left" }],
                    ["device_double_click", { x: 8, y: 9 }, "doubleClicked", { x: 8, y: 9, button: "left" }],
                    ["device_scroll", { amount: 0 }, "scrolled", { direction: "down", amount: 1 }],
                    ["device_cursor_position", {}, "cursor", null],
                    ["device_window_list", {}, "windows", []],
                ] as const;
                for (const [name, args, field, expected] of cases) {
                    const result = await handleMacosTool(name, { deviceId, ...args });
                    expect(result?.isError, `${name}: ${reply}`).not.toBe(true);
                    const payload = JSON.parse((result?.content as Array<{ text: string }>)[0].text);
                    expect(payload[field]).toEqual(expected);
                    expect(payload.provider).toBe(name === "device_window_list" ? "macos-system-events" : "ssh-macos-helper");
                    expect(payload.remoteScriptPath).toBe(`/tmp/ccc-${deviceId}-guest-helper.sh`);
                }
                const focus = await handleMacosTool("device_focus_window", { deviceId, handle: "macos:501:1:Notes" });
                expect(focus?.isError).toBe(true);
                expect((focus?.content as Array<{ text: string }>)[0].text).toContain("window-focus-unverified");
            });
        }
        await withNativeReply("ssh", `
            if (process.argv.slice(2).join(" ").includes("guest-helper.sh'")) {
                console.log(JSON.stringify({clicked:{x:1}, doubleClicked:{x:2}})); process.exit(0);
            }`, async () => {
            for (const name of ["device_click", "device_double_click"]) {
                const result = await handleMacosTool(name, { deviceId, x: 8, y: 9 });
                expect(result?.isError).not.toBe(true);
                expect(JSON.parse((result?.content as Array<{ text: string }>)[0].text)[name === "device_click" ? "clicked" : "doubleClicked"]).toEqual({ x: 2 });
            }
        });
        await withNativeReply("ssh", `
            if (process.argv.slice(2).join(" ").includes("guest-helper.sh'")) {
                console.error("controlled native helper failure"); process.exit(7);
            }`, async () => {
            const result = await handleMacosTool("device_click", { deviceId, x: 8, y: 9 });
            expect(result?.isError).toBe(true);
            expect((result?.content as Array<{ text: string }>)[0].text).toContain("controlled native helper failure");
        });

        // AC-005: native failure and commit refusal must never publish staged
        // bytes over an existing destination, and must dispose the entire stage.
        for (const failTransfer of [true, false]) {
            const destination = join(homeDir, `refused-download-${failTransfer}.txt`);
            writeFileSync(destination, "original destination");
            const stageRecord = join(homeDir, "observed-transfer-stage.json");
            await withNativeReply("scp", `
                const fs = require("node:fs"), argv = process.argv.slice(2), staged = argv.at(-1);
                if (argv.join(" ").includes("/tmp/refused-download.txt")) {
                    fs.appendFileSync(process.env.FAKE_TART_LOG, "scp " + argv.join(" ") + "\\n");
                    fs.writeFileSync(${JSON.stringify(stageRecord)}, JSON.stringify(staged));
                    ${failTransfer ? 'fs.writeFileSync(staged, "partial"); console.error("controlled transfer failure"); process.exit(7);' : 'fs.mkdirSync(staged); process.exit(0);'}
                }`, async () => {
                const result = await handleMacosTool("device_download", { deviceId, remotePath: "/tmp/refused-download.txt", localPath: destination });
                expect(result?.isError).toBe(true);
                expect(readFileSync(destination, "utf-8")).toBe("original destination");
                const staged = JSON.parse(readFileSync(stageRecord, "utf-8")) as string;
                expect(staged).toMatch(/[\\/]ccc-device-download-[^\\/]+[\\/]payload$/);
                expect(existsSync(staged)).toBe(false);
                expect(existsSync(dirname(staged))).toBe(false);
            });
        }
        const logBeforePathRefusal = loggedCommands(logPath);
        const refusedPath = await handleMacosTool("device_download", { deviceId, remotePath: "/tmp/../escape.txt", localPath: join(homeDir, "never-allocated.txt") });
        expect(refusedPath?.isError).toBe(true);
        expect(loggedCommands(logPath)).toBe(logBeforePathRefusal);
        expect(existsSync(join(homeDir, "never-allocated.txt"))).toBe(false);
        const scpExecutable = join(context.binDir, "scp");
        const hiddenScp = join(context.binDir, "scp.unavailable");
        renameSync(scpExecutable, hiddenScp);
        try {
            const refusedBridge = await handleMacosTool("device_download", { deviceId, remotePath: "/tmp/mac-download.txt", localPath: join(homeDir, "missing-bridge.txt") });
            expect(refusedBridge?.isError).toBe(true);
            expect((refusedBridge?.content as Array<{ text: string }>)[0].text).toContain("SSH bridge missing prerequisites");
            expect(loggedCommands(logPath)).toBe(logBeforePathRefusal);
            expect(existsSync(join(homeDir, "missing-bridge.txt"))).toBe(false);
        } finally { renameSync(hiddenScp, scpExecutable); }

        const stop = await handleMacosTool("device_stop", { deviceId });
        expect(stop?.isError).not.toBe(true);
        const log = loggedCommands(logPath);
        expect(log).toContain("ssh -F none -o IdentityAgent=none -o IdentitiesOnly=yes -p 2222 -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=");
        expect(log).toContain(" -- ccc@192.0.2.44 whoami\n");
        expect(log).toContain("scp -F none -o IdentityAgent=none -o IdentitiesOnly=yes -P 2222 -o BatchMode=yes -o StrictHostKeyChecking=no");
        expect(log).toContain(`ccc-guest-helper.sh ccc@192.0.2.44:/tmp/ccc-${deviceId}-guest-helper.sh`);
        expect(log).toContain(`chmod 700 '/tmp/ccc-${deviceId}-guest-helper.sh'`);
        expect(log).toMatch(/capture_path='\/tmp\/ccc-macos-[0-9a-f-]+-[0-9a-f-]+-screenshot\.png'/);
        expect(log).toContain('screencapture -x -m -t png "$capture_path"');
        expect(log).toContain('sips --resampleHeightWidth "$height" "$width" "$capture_path"');
        expect(log).toContain('sips -g pixelWidth -g pixelHeight "$capture_path"');
        expect(log).toMatch(/rm -f -- '\/tmp\/ccc-macos-[0-9a-f-]+-[0-9a-f-]+-screenshot\.png'/);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' click '22' '33' 'right'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' double_click '44' '55' 'left'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' key '0' 'command,shift'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' type 'hello '\\''mac'\\'' {literal}'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' scroll 'left' '4'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' cursor_position`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' window_list`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' accessibility_snapshot '8' '1000'`);
        expect(log).toContain(`'/tmp/ccc-${deviceId}-guest-helper.sh' accessibility_snapshot '0' '1'`);
        expect(log).toContain("screencapture -v '/tmp/custom-macos-recording.mov'");
        expect(log).toContain("pkill -INT -f");
        expect(log).toMatch(new RegExp("ccc@192\\.0\\.2\\.44:/tmp/custom-macos-recording\\.mov " + escapedTempRoot + "[\\\\/]ccc-device-download-[^\r\n]*[\\\\/]payload"));
        expect(log.match(new RegExp("ccc@192\\.0\\.2\\.44:/tmp/fail-once-recording-copy\\.mov " + escapedTempRoot + "[\\\\/]ccc-device-download-[^\r\n]*[\\\\/]payload", "g"))).toHaveLength(2);
    });
});
