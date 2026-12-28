import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDeviceBrokerServer } from "@ccc/device-lab/device-lab-broker.js";
import { deviceLabOwnerId } from "@ccc/device-lab/device-lab-owner.js";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";
import { close, listen, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";

type Command = { provider: string; args?: string[]; [key: string]: unknown };
/** One computer with a broker for each project; a held command answers only once it is let go. */
async function withBrokers(hold: (command: Command) => boolean, check: (computer: {
    broker(cwd: string): Promise<{ ownerId: string; invoke(params: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> }>;
    calls: string[]; held: Promise<void>; release(): void;
}) => Promise<void>) {
    const home = mkdtempSync(join(tmpdir(), "ccc-broker-concurrency-"));
    const restore = isolateDeviceLabTestEnvironment(home);
    const servers: ReturnType<typeof createDeviceBrokerServer>[] = [], calls: string[] = [], emulators: string[] = [];
    let release!: () => void, reached!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; }), held = new Promise<void>(resolve => { reached = resolve; });
    try {
        await check({ calls, held, release, broker: async cwd => {
            const ownerId = deviceLabOwnerId(cwd);
            const server = createDeviceBrokerServer({ cwd, host: "127.0.0.1", port: 0, providerPaths: { adb: "/fake/adb", emulator: "/fake/emulator", xcrun: "/fake/xcrun" },
                commandRunner: ((command: Command) => {
                    if (command.provider === "emulator") emulators.push(`emulator ${(command.args || []).join(" ")}\n`);
                    const answer = { ...command, status: 0, stderr: "", stdout: command.args?.[0] === "devices" ? "List of devices attached\n" : command.provider === "process-inventory" ? emulators.join("") : "" };
                    calls.push(`${cwd} ${(command.args || []).join(" ")}`);
                    if (!hold(command)) return answer;
                    reached();
                    return released.then(() => ({ ...answer, stdout: "1" }));
                }) as never });
            servers.push(server);
            const base = await listen(server);
            return { ownerId, invoke: async (params, signal) => {
                const response = await fetch(ownerRpcEndpoint(base, ownerId), { method: "POST", headers: ownerRpcHeaders(ownerId), signal, body: JSON.stringify({ method: "broker.command.invoke", params }) });
                return { status: response.status, body: await response.json() as Record<string, unknown> };
            } };
        } });
    } finally {
        release();
        for (const server of servers) await close(server);
        restore(); rmSync(home, { recursive: true, force: true });
    }
}
const booting = (command: Command) => Boolean(command.args?.includes("sys.boot_completed"));
const emulator = (ownerId: string, id: string, port: number) => ({ id, backend: "android-emulator", status: "stopped", port, serial: `emulator-${port}`, avdName: `ccc-${ownerId}-${id}` });

describe("devices that are used at the same time", () => {
    it("makes an emulator for one project while the emulator of another is starting", async () => {
        await withBrokers(booting, async computer => {
            const first = await computer.broker("/project/first"), second = await computer.broker("/project/second");
            writeBrokerDevices(first.ownerId, "android", [emulator(first.ownerId, "slow", 5580)]);
            const start = first.invoke({ backend: "android-emulator", command: "device_start", deviceId: "slow", waitForBoot: true });
            await computer.held;
            const created = await second.invoke({ backend: "android-emulator", command: "device_create", deviceId: "quick", name: "quick" });
            expect(created).toMatchObject({ status: 200, body: { ok: true, result: { device: { id: "quick" } } } });
            computer.release();
            expect(await start).toMatchObject({ status: 200, body: { result: { boot: { ready: true } } } });
        });
    });
    it("uses another device of the same project meanwhile, and drops what was given up", async () => {
        await withBrokers(booting, async computer => {
            const project = await computer.broker("/project/one");
            writeBrokerDevices(project.ownerId, "android", [emulator(project.ownerId, "slow", 5580), emulator(project.ownerId, "other", 5582)]);
            const start = project.invoke({ backend: "android-emulator", command: "device_start", deviceId: "slow", waitForBoot: true });
            await computer.held;
            expect(await project.invoke({ backend: "android-emulator", command: "device_start", deviceId: "other" })).toMatchObject({ status: 200 });
            const giveUp = new AbortController();
            const stop = project.invoke({ backend: "android-emulator", command: "device_stop", deviceId: "slow" }, giveUp.signal);
            setTimeout(() => giveUp.abort(), 100);
            await expect(stop).rejects.toThrow();
            // The broker hears of the closed connection a moment later.
            await new Promise(resolve => setTimeout(resolve, 100));
            computer.release();
            expect(await start).toMatchObject({ status: 200 });
            // The next request of the device comes after the one that was given up.
            expect(await project.invoke({ backend: "android-emulator", command: "device_start", deviceId: "slow", dryRun: true })).toMatchObject({ status: 200 });
            expect(computer.calls.filter(call => call.endsWith("emu kill"))).toEqual([]);
        });
    });
    it("gives two emulators that are made at once two ports", async () => {
        await withBrokers(() => false, async computer => {
            const project = await computer.broker("/project/ports");
            const created = await Promise.all(["a", "b", "c", "d"].map(id => project.invoke({ backend: "android-emulator", command: "device_create", deviceId: id, name: id })));
            const ports = created.map(answer => ((answer.body.result as { device: { port: number } }).device.port));
            expect(new Set(ports).size).toBe(4);
        });
    });
});
