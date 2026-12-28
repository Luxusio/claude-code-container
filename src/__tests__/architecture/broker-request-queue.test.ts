import { describe, expect, it } from "vitest";
import { createBrokerRequestQueue } from "@ccc/device-lab/device-lab/application/broker-request-queue.js";
import { brokerRequestLanes, type BrokerRequestLanes } from "@ccc/device-lab/device-lab/domain/broker-request-lanes.js";
import { deviceStopLimitMs } from "@ccc/device-lab/providers/domain/operation-limits.mjs";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture() {
    const enqueue = createBrokerRequestQueue(), started: string[] = [], finish = new Map<string, () => void>();
    const request = (name: string, lanes: BrokerRequestLanes, options: { owner?: string; wanted?: () => boolean } = {}) =>
        enqueue(options.owner ?? "owner", lanes, options.wanted ?? (() => true), () => { started.push(name); return new Promise<string>(resolve => finish.set(name, () => resolve(name))); });
    return { request, started, finish: (name: string) => finish.get(name)!() };
}

describe("requests that change devices", () => {
    it("lets another device go on while one device is busy", async () => {
        const f = fixture();
        const boot = f.request("boot", ["device:a"]), tap = f.request("tap", ["device:b"]), stop = f.request("stop", ["device:a"]);
        await settle(); expect(f.started).toEqual(["boot", "tap"]);
        f.finish("tap"); expect(await tap).toBe("tap");
        expect(f.started).not.toContain("stop");
        f.finish("boot"); await boot; await settle(); expect(f.started).toContain("stop");
        f.finish("stop"); expect(await stop).toBe("stop");
    });
    it("never carries out a request that nobody waits for any more, and still serves the one after it", async () => {
        const f = fixture(); let wanted = true;
        const boot = f.request("boot", ["device:a"]);
        const remove = f.request("remove", ["device:a"], { wanted: () => wanted }), status = f.request("start", ["device:a"]);
        await settle(); wanted = false; f.finish("boot"); await boot;
        expect(await remove).toBeNull(); await settle(); expect(f.started).toEqual(["boot", "start"]);
        f.finish("start"); await status;
    });
    it("keeps a clean-up of everything apart from every other request of the owner", async () => {
        const f = fixture();
        const tap = f.request("tap", ["device:a"]), all = f.request("all", "everything"), later = f.request("later", ["device:b"]);
        void f.request("other", ["device:a"], { owner: "other" });
        await settle(); expect(f.started).toEqual(["tap", "other"]);
        f.finish("tap"); await tap; await settle(); expect(f.started).toEqual(["tap", "other", "all"]);
        f.finish("all"); await all; await settle(); expect(f.started).toEqual(["tap", "other", "all", "later"]);
        f.finish("later"); await later; f.finish("other");
    });
    it("goes on after a request that failed", async () => {
        const enqueue = createBrokerRequestQueue();
        const failed = enqueue("owner", ["device:a"], () => true, async () => { throw new Error("failed"); });
        const next = enqueue("owner", ["device:a"], () => true, async () => "next");
        await expect(failed).rejects.toThrow("failed"); expect(await next).toBe("next");
    });
    it.each<[string, Record<string, unknown>, BrokerRequestLanes]>([
        ["broker.command.invoke", { backend: "android-emulator", deviceId: "a" }, ["device:a"]],
        ["broker.command.invoke", { backend: "windows-vm", deviceId: "a" }, ["device:a", "host:hyper-v"]],
        ["broker.command.invoke", { backend: "linux-vm" }, ["create:linux-vm", "host:hyper-v"]],
        ["broker.device.tool.invoke", { backend: "linux-vm", deviceId: "a", tool: "device_exec" }, ["device:a"]],
        ["broker.device.tool.invoke", { backend: "linux-vm", deviceId: "a", tool: "device_snapshot_create" }, ["device:a", "host:hyper-v"]],
        ["broker.device.tool.invoke", { tool: "device_exec" }, "everything"],
        ["broker.appium.session.ensure", { deviceId: "a" }, ["device:a", "appium-port"]],
        ["broker.appium.request", { deviceId: "a" }, ["device:a"]],
        ["broker.lease.heartbeat", { hardwareId: "serial", deviceId: "a" }, ["lease:serial"]],
        ["broker.lease.prune", {}, "everything"],
        ["broker.cleanup.owner", { deviceId: "a" }, "everything"],
    ])("%s %j", (method, params, lanes) => expect(brokerRequestLanes(method, params)).toEqual(lanes));
});

it("gives a clean-up as long to turn a device off as an ordinary stop has", () => {
    expect(deviceStopLimitMs("android", 5000)).toBeGreaterThan(30000);
    expect(deviceStopLimitMs("windows-vm", 5000)).toBeGreaterThan(120000);
    expect(deviceStopLimitMs("linux-vm", 5000)).toBe(deviceStopLimitMs("windows-vm", 5000));
    expect(deviceStopLimitMs("ios", 5000)).toBe(60000);
    expect(deviceStopLimitMs("macos", 5000)).toBe(65000);
    expect(deviceStopLimitMs("windows", 5000)).toBe(65000);
});
