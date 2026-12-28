import { spawn } from "child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDeviceBrokerServer, registerDeviceBrokerOwner } from "@ccc/device-lab/device-lab-broker.js";
import { waitForProcessIdentity } from "@ccc/device-lab/providers/state/process-identity.mjs";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";
import { cleanupOwner, close, listen, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices, type DeviceBrokerTestServer } from "./helpers/host-broker-test-fixture.js";

const udid = "11111111-2222-4333-8444-555555555555";
let folder: string, owner: string, state: string, server: DeviceBrokerTestServer, rpc: string, restore: () => void;

beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), "ccc-tool-appium-"));
    mkdirSync(join(folder, "home"));
    restore = isolateDeviceLabTestEnvironment(join(folder, "home"));
    owner = registerDeviceBrokerOwner(folder).ownerId;
    state = join(folder, "state");
    // Stands in for xcrun, so that processes are really ended here.
    const xcrun = join(folder, "xcrun");
    writeFileSync(xcrun, `#!${process.execPath}
const fs = require("fs"), [, verb] = process.argv.slice(2), file = ${JSON.stringify(state)};
if (verb === "shutdown") fs.writeFileSync(file, "Shutdown");
console.log(JSON.stringify({ devices: { runtime: [{ udid: "${udid}", name: "ccc-${owner}-phone", state: fs.readFileSync(file, "utf8") }] } }));
`);
    chmodSync(xcrun, 0o755);
    server = createDeviceBrokerServer({ cwd: folder, host: "127.0.0.1", port: 0, providerPaths: { xcrun } });
    rpc = ownerRpcEndpoint(await listen(server), owner);
});
afterEach(async () => { await close(server); cleanupOwner(owner); restore(); rmSync(folder, { recursive: true, force: true }); });

/** Stops the simulator whose record holds this Appium. */
async function stopWith(appium: unknown) {
    writeFileSync(state, "Booted");
    writeBrokerDevices(owner, "ios", [{ id: "phone", backend: "ios-simulator", status: "booted", udid, simulatorName: `ccc-${owner}-phone`, appium }]);
    const answer = await fetch(rpc, { method: "POST", headers: ownerRpcHeaders(owner), body: JSON.stringify({
        method: "broker.command.invoke", params: { backend: "ios-simulator", deviceId: "phone", command: "device_stop" } }) });
    return { status: answer.status, body: await answer.json(), state: readFileSync(state, "utf8") };
}

it.skipIf(process.platform === "win32")("ends the Appium that a tool started together with its simulator", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    try {
        const ended = new Promise(done => child.once("exit", done)), processIdentity = await waitForProcessIdentity(child.pid!, 5000);
        const appium = { runtimeId: "r1", authority: "direct-provider", processOwner: "device-lab-mcp", startedBy: "direct-provider",
            serverUrl: "http://127.0.0.1:32001", serverPid: child.pid, processIdentity, sessionId: "S", automationName: "XCUITest" };
        // Nobody knows what runs under this number now.
        expect(await stopWith({ ...appium, processIdentity: null })).toMatchObject({ status: 502, state: "Booted" });
        expect(child.exitCode ?? child.signalCode).toBeNull();
        expect(await stopWith(appium)).toMatchObject({ status: 200, body: { ok: true }, state: "Shutdown" });
        await ended;
    } finally { child.kill("SIGKILL"); }
}, 30000);

it.skipIf(process.platform === "win32")("stops a simulator that uses the Appium of somebody else, and leaves that one alone", async () => {
    expect(await stopWith({ runtimeId: "r1", authority: "direct-provider", processOwner: "external", startedBy: "existing-server",
        serverUrl: "http://127.0.0.1:32001", serverPid: null, processIdentity: null, sessionId: "S" })).toMatchObject({ status: 200, state: "Shutdown" });
});
