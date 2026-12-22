import { expect, it, vi } from "vitest";

it("waits longer than a second for something, also if a test names a shorter limit", async () => {
    const at = performance.now(), late = () => performance.now() - at > 1300, check = () => expect(late()).toBe(true);
    await Promise.all([vi.waitFor(check),vi.waitFor(check,60),vi.waitFor(check,{timeout:60,interval:20}),expect.poll(late).toBe(true)]);
});
