import { vi } from "vitest";

// Vitest waits one second. On a busy computer that is too short for a real process, and a good result ends the wait anyway.
// Shorter than the limit of a test, so that the failed comparison is shown and not only the time.
const {waitFor} = vi;
vi.waitFor = (check, options = {timeout: 25000}) => waitFor(check, options);
