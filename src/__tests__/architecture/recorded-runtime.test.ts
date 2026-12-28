import { describe, expect, it } from "vitest";
import { inspectRecordedRuntime, processIsAlive, terminateRecordedRuntime } from "../../../packages/device-lab/providers/adapters/recorded-runtime.mjs";
import { readProcessIdentity } from "../../../packages/device-lab/providers/state/process-identity.mjs";

describe("a recorded device process", () => {
    const own = readProcessIdentity(process.pid);
    if (!own) throw new Error("this process could not be read");
    const digits = own.startToken.replace(/\d+$/, "");
    const earlier = { ...own, startToken: `${digits}1` };

    it("is recognized while it runs", () => {
        expect(inspectRecordedRuntime(own, own.pid).status).toBe("match");
        expect(processIsAlive(own.pid)).toBe(true);
    });
    it("has ended when another process has its number", async () => {
        expect(inspectRecordedRuntime(earlier, own.pid).status).toBe("exited");
        expect(await terminateRecordedRuntime({ pid: own.pid, processIdentity: earlier }, "device")).toMatchObject({ exited: true, signaled: false });
    });
    it("is not called ended when only its command reads differently", () => {
        expect(inspectRecordedRuntime({ ...own, commandHash: "0".repeat(64) }, own.pid).status).not.toBe("exited");
    });
    it.each([0, -1, 1.5, "12", null, undefined])("is not alive under the number %s", pid => {
        expect(processIsAlive(pid)).toBe(false);
    });
});
