import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { ensureHostDeviceBroker } from "@ccc/device-lab/device-lab-broker.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

it.skipIf(process.platform !== "linux")("a broker keeps no folder of the project in use that it was started for", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "ccc-broker-folder-"))), project = join(home, "project");
    mkdirSync(project);
    const free = createServer();
    await new Promise<void>(resolve => free.listen(0, "127.0.0.1", resolve));
    const { port } = free.address() as { port: number };
    await new Promise(resolve => free.close(resolve));
    vi.stubEnv("HOME", home);
    vi.stubEnv("CCC_DEVICE_BROKER_PORT", String(port));
    const options = { cwd: project, host: "127.0.0.1", port, env: trialHome(home), cliPath: fileURLToPath(new URL("../../packages/device-lab/dist/broker-entry.js", import.meta.url)) };
    let pid: number | undefined;
    try {
        const started = await ensureHostDeviceBroker(options) as { ok: boolean; runtime?: { pid: number; cwd: string } };
        pid = started.runtime?.pid;
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true, launched: true, runtime: { cwd: project } });
        expect(readlinkSync(`/proc/${pid}/cwd`)).toBe(join(home, ".ccc", "devices"));
        // It still answers for the project.
        expect(await ensureHostDeviceBroker(options)).toMatchObject({ ok: true, launched: false, reused: true });
    } finally {
        if (pid) process.kill(pid);
        vi.unstubAllEnvs();
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}, 60_000);
