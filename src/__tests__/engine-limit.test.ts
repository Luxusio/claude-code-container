import type { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { callEngine } from "../runtime/adapters/held-call.js";

const native = vi.hoisted(() => vi.fn<typeof spawnSync>());
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawnSync: native }));

it("gives every silent call a limit, and takes no late answer for one", () => {
    const late = { error: Object.assign(new Error("late"), { code: "ETIMEDOUT" }), status: null, signal: "SIGKILL", stdout: "", stderr: "", pid: 1, output: [] } as unknown as ReturnType<typeof spawnSync>;
    native.mockReturnValue(late);
    expect(() => callEngine("docker", "/docker", ["inspect", "x"], { encoding: "utf8" })).toThrow(/Docker does not answer.*docker ps.*restart Docker.*run the same command again/);
    expect(native.mock.lastCall?.[2]).toMatchObject({ timeout: 30_000, killSignal: "SIGKILL" });
    // Who sets a limit knows what a late answer means.
    expect(callEngine("docker", "/docker", ["ps"], { timeout: 5000 })).toBe(late);
    // A download takes as long as it takes, and the user sees it.
    callEngine("docker", "/docker", ["pull", "x"], { stdio: ["ignore", 2, 2] });
    expect(native.mock.lastCall?.[2]).not.toHaveProperty("timeout");
});
