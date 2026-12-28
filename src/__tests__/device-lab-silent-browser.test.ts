import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWebLiveSource, listWebScreens } from "../../packages/device-lab/providers/display/web-live.mjs";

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
