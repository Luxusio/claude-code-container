import { spawnSync } from "child_process";
import { mkdirSync } from "fs";
import { join } from "path";
import { afterEach, expect, it, vi } from "vitest";
import { programFile } from "@ccc/device-lab/program-search.js";
import { createDeviceLabAdminTestFixture } from "./helpers/device-lab-admin-fixture.js";

vi.mock("child_process", async (importOriginal) => ({
    ...await importOriginal<typeof import("child_process")>(),
}));

const fixture = createDeviceLabAdminTestFixture();
afterEach(() => { fixture.cleanup(); vi.restoreAllMocks(); });

it("finds only registered Node providers and preserves argument boundaries", () => {
    fixture.setupFixture("/project/admin-node-fixture");
    const bin = join(fixture.homeDir, "bin with spaces");
    mkdirSync(bin);
    const executable = fixture.writeNodeTool(bin, "adb", "process.stdout.write(JSON.stringify(args)); process.stderr.write('provider failed'); process.exit(7);");
    expect(programFile("adb")).toBe(executable);
    expect(programFile("node")).toBeNull();
    const args = ["a b", "한글", '"quoted"', "C:\\path\\file"];
    const result = spawnSync(executable, args, { encoding: "utf8" });
    expect(result.status).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual(args);
    expect(result.stderr).toBe("provider failed");
});
