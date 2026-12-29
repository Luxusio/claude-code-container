import { afterEach, expect, it, vi } from "vitest";
import { writeProgress } from "../progress-output.js";

const terminal = process.stderr.isTTY, depth = process.stderr.getColorDepth;
afterEach(() => { process.stderr.isTTY = terminal; process.stderr.getColorDepth = depth; vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it.each([
    ["a terminal with colors", true, 8, "\x1b[2m▸ Checking container...\x1b[22m\n"],
    ["a terminal without colors", true, 1, "▸ Checking container...\n"],
    ["a file or a pipe", false, 8, "▸ Checking container...\n"],
])("a step in %s", (_place, isTTY, colors, expected) => {
    for (const name of ["FORCE_COLOR", "NO_COLOR", "NODE_DISABLE_COLORS"]) vi.stubEnv(name, undefined);
    process.stderr.isTTY = isTTY;
    process.stderr.getColorDepth = () => colors;
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    writeProgress("Checking container...");
    expect(write).toHaveBeenCalledExactlyOnceWith(expected);
});
