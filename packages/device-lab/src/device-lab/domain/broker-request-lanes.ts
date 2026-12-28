/** What a request changes. Requests that share a lane follow each other. */
export type BrokerRequestLanes = "everything" | readonly string[];

/** These share one resource of the computer: the Hyper-V host lock, and the only Sandbox window. */
const HOST_WIDE_BACKENDS = new Map([["windows-vm", "hyper-v"], ["linux-vm", "hyper-v"], ["windows-sandbox", "windows-sandbox"]]);
const HOST_WIDE_TOOLS = /^device_snapshot_/;
const text = (value: unknown) => typeof value === "string" && value ? value : null;

export function brokerRequestLanes(method: string, params: Record<string, unknown>): BrokerRequestLanes {
    const deviceId = text(params.deviceId);
    const device = deviceId ? [`device:${deviceId}`] : [];
    const backend = text(params.backend);
    const hostWide = HOST_WIDE_BACKENDS.get(backend ?? "");
    if (method.startsWith("broker.lease.")) {
        const hardwareId = text(params.hardwareId);
        return hardwareId ? [`lease:${hardwareId}`] : "everything";
    }
    if (method.startsWith("broker.physical.")) return ["physical", ...device];
    if (method === "broker.apple.trust") return ["physical"];
    if (method === "broker.command.invoke") {
        // Without a name CCC chooses one, which must not meet another choice.
        const target = device.length ? device : [`create:${backend}`];
        return hostWide ? [...target, `host:${hostWide}`] : target;
    }
    if (!device.length) return "everything";
    if (method === "broker.device.tool.invoke") {
        return hostWide && HOST_WIDE_TOOLS.test(text(params.tool) ?? "") ? [...device, `host:${hostWide}`] : device;
    }
    // Starting a server looks for a free port first.
    if (method === "broker.appium.start" || method === "broker.appium.session.ensure") return [...device, "appium-port"];
    return method.startsWith("broker.appium.") ? device : "everything";
}
