import { expect, it, vi } from "vitest";
import { inputIsHandedOver } from "../container/composition/container-exec.js";

const input = (kind?: "isFIFO" | "isFile" | "isSocket") => ({ isFIFO: () => kind === "isFIFO", isFile: () => kind === "isFile", isSocket: () => kind === "isSocket" });

it("hands a pipe or a file over, and nothing where the command would wait for the end of its input", () => {
    for (const kind of ["isFIFO", "isFile", "isSocket"] as const) expect(inputIsHandedOver("linux", false, () => input(kind))).toBe(true);
    expect(inputIsHandedOver("linux", false, () => input())).toBe(false);
    expect(inputIsHandedOver("darwin", false, () => { throw new Error("closed"); })).toBe(false);
});

it("hands over on Windows whatever is no terminal, because a pipe has no kind there", () => {
    const look = vi.fn(() => input());
    expect(inputIsHandedOver("win32", false, look)).toBe(true);
    expect(inputIsHandedOver("win32", true, look)).toBe(false);
    expect(look).not.toHaveBeenCalled();
});
