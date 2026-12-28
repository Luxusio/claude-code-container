import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hyperVPrivateDeviceRoot, readHyperVIncarnationRecord, settleHyperVCreation, unsettledHyperVCreations, writeHyperVIncarnationRecord } from "@ccc/device-lab/device-lab/broker/hyper-v/state.js";

const owner = "0123456789abcdef", incarnation = "a".repeat(32);
let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ccc-hyper-v-creation-")); vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it("names the creations that have not been settled", () => {
    expect(unsettledHyperVCreations(owner)).toEqual([]);
    for (const id of ["cut-off", "settled", "older", "damaged"]) writeHyperVIncarnationRecord(owner, "windows-vm", id, incarnation);
    settleHyperVCreation(owner, "windows-vm", "settled");
    const { creating: _creating, ...older } = readHyperVIncarnationRecord(owner, "windows-vm", "older")!;
    writeFileSync(join(hyperVPrivateDeviceRoot(owner, "windows-vm", "older"), "incarnation.json"), JSON.stringify(older));
    writeFileSync(join(hyperVPrivateDeviceRoot(owner, "windows-vm", "damaged"), "incarnation.json"), "{");
    expect(unsettledHyperVCreations(owner).map(({ backend, deviceId }) => [backend, deviceId])).toEqual([["windows-vm", "cut-off"]]);
    expect(readHyperVIncarnationRecord(owner, "windows-vm", "settled")).toMatchObject({ incarnationId: incarnation });
});
