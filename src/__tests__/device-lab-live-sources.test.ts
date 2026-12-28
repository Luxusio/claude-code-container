import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("child_process", async original => ({ ...await original<typeof import("child_process")>(), execFile: native.execFile }));
import { createX11LiveSource } from "../../packages/device-lab/providers/display/x11-live.mjs";
import { createWebLiveSource, listWebScreens } from "../../packages/device-lab/providers/display/web-live.mjs";

describe("typing on a Linux screen", () => {
    it.each([1, 4000, 8000])("has time for all of %i characters", async length => {
        native.execFile.mockReset().mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: null, output: unknown) => void) => { done(null, { stdout: "", stderr: "" }); });
        const text = "a".repeat(length);
        await createX11LiveSource(":77").input({ type: "text", text });
        const [file, args, options] = native.execFile.mock.calls[0];
        expect([file, args.at(-1)]).toEqual(["xdotool", text]);
        expect(options.timeout).toBeGreaterThanOrEqual(10_000 + length * 12);
    });
});

describe("a browser that accepts a connection and never answers", () => {
    let server: Server | undefined, browser: ChildProcess | undefined, folder = "";
    const sockets = new Set<Socket>();
    afterEach(() => {
        browser?.kill("SIGKILL");
        for (const socket of sockets) socket.destroy();
        server?.close();
        if (folder) rmSync(folder, { recursive: true, force: true });
    });
    async function silentPort() {
        server = createServer(socket => { sockets.add(socket); socket.on("error", () => undefined); });
        await new Promise<void>(done => server!.listen(0, "127.0.0.1", done));
        return (server.address() as { port: number }).port;
    }

    it("ends the start of a screen", { timeout: 10_000 }, async () => {
        const source = createWebLiveSource(await silentPort(), "PAGE");
        await expect(source.start({ changed() {}, resized() {}, ended() {}, asks() {} } as Parameters<typeof source.start>[0])).rejects.toThrow("web-browser-silent");
    });

    it.skipIf(process.platform !== "linux")("is left out of the list", { timeout: 15_000 }, async () => {
        const port = await silentPort();
        folder = mkdtempSync(join(tmpdir(), "ccc-silent-browser-"));
        const program = join(folder, "chromium");
        copyFileSync(process.execPath, program);
        const { mode } = await import("node:fs/promises").then(fs => fs.stat(process.execPath));
        await import("node:fs/promises").then(fs => fs.chmod(program, mode));
        writeFileSync(join(folder, "DevToolsActivePort"), `${port}\n/devtools/browser/one`);
        browser = spawn(program, ["-e", "setInterval(() => {}, 1000)", "--", "--remote-debugging-port=0", `--user-data-dir=${folder}`], { stdio: "ignore" });
        await vi.waitFor(async () => {
            expect((await listWebScreens()).filter(screen => screen.id.startsWith(`web:${port}:`))).toEqual([]);
            expect(sockets.size).toBeGreaterThan(0);
        }, { timeout: 12_000 });
    });
});
