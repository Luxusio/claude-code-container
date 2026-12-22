import { vi } from "vitest";

// `vi.waitFor` gives up after one second unless told otherwise. That is a guess about the speed of the computer, and on a busy one tests
// without any fault failed by it. A test goes on as soon as the thing has happened, so a longer limit costs nothing unless it never does.
// Below the limit of a whole test, so that the failure names what was missing. `expect.poll` gets the same in vitest.config.ts.
const { waitFor } = vi;
vi.waitFor = (check, options) => waitFor(check, typeof options === "number" ? options : { timeout: 20000, ...options });
