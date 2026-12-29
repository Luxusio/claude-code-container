import { afterEach, expect, it, vi } from "vitest";
import { runCli } from "../index.js";

afterEach(() => { vi.restoreAllMocks(); });

it("says what to do when the folder of the terminal was deleted", () => {
    const said = vi.spyOn(console, "error").mockReturnValue(undefined);
    vi.spyOn(process, "exit").mockImplementation(code => { throw new Error("exit " + code); });
    vi.spyOn(process, "cwd").mockImplementation(() => { throw Object.assign(new Error("uv_cwd"), { code: "ENOENT" }); });
    expect(() => runCli()).toThrow("exit 1");
    expect(said).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/does not exist any more.*Go to a folder that exists.*run the same command again/));
});
