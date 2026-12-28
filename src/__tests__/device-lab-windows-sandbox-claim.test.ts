import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claimBrokerWindowsSandboxLock } from "@ccc/device-lab/device-lab-broker.js";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";

const first = "12345678-1234-4234-9234-1234567890aa", second = "12345678-1234-4234-9234-1234567890bb";
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ccc-sandbox-claim-")); restore = isolateDeviceLabTestEnvironment(home); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
const file = () => join(home, ".ccc/devices/host-locks/windows-sandbox.json");
const claim = (device: string, id: string, running?: string[]) => claimBrokerWindowsSandboxLock("owner", { id: device }, id, running).ok;
function claimedBefore(minutes: number) {
    writeFileSync(file(), JSON.stringify({ ...JSON.parse(readFileSync(file(), "utf8")), updatedAt: new Date(Date.now() - minutes * 60_000).toISOString() }));
}

it("gives up the claim for a sandbox whose window somebody closed", () => {
    expect(claim("one", first)).toBe(true);
    claimedBefore(10);
    expect(claim("two", second)).toBe(false);
    expect(claim("two", second, [first.toUpperCase()])).toBe(false);
    expect(claim("two", second, [])).toBe(true);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toMatchObject({ deviceId: "two", sandboxId: second });
});

it("keeps the claim of a sandbox that only just starts", () => {
    expect(claim("one", first)).toBe(true);
    claimedBefore(1);
    expect(claim("two", second, [])).toBe(false);
});
