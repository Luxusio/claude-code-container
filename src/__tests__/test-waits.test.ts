import { expect, it, vi } from "vitest";

it("waits longer than a second for something, unless a test says how long", async () => {
    const at = performance.now(), late = () => performance.now() - at > 1300;
    await Promise.all([vi.waitFor(() => expect(late()).toBe(true)),expect.poll(late).toBe(true)]);
    const calls = vi.fn(() => { throw new Error("never"); });
    await expect(vi.waitFor(calls,{timeout:60,interval:20})).rejects.toThrow("never");
    await expect(vi.waitFor(calls,60)).rejects.toThrow("never");
    expect(performance.now() - at).toBeLessThan(15000);
});
