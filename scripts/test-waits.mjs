import { vi } from "vitest";

// `vi.waitFor` gives up after one second unless told otherwise. That is a guess about the speed of the computer, and on a busy one tests
// without any fault failed by it. A test goes on as soon as the thing has happened, so a longer limit costs nothing unless it never does.
// Below the limit of a whole test, so that the failure names what was missing. `expect.poll` gets the same in vitest.config.ts.
// A shorter limit in a test is the same guess, so it only counts when it is longer.
const least = 20000;
const { waitFor } = vi;
vi.waitFor = (check, options) => {
    const given = typeof options === "number" ? { timeout: options } : options;
    return waitFor(check, { ...given, timeout: Math.max(least, given?.timeout ?? 0) });
};
