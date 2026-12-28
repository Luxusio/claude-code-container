import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as processes from "@ccc/device-lab/device-lab-process-identity.js";
import { surviving } from "../git/adapters/lock.js";
import { featureDirectory } from "../server/adapters/json-store.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

vi.mock("@ccc/device-lab/device-lab-process-identity.js",async original => {
    const real = await original<typeof processes>();
    return {...real,readStableProcessStart:vi.fn(() => "utc:now"),readStableProcessStartAsync:vi.fn(async () => "utc:now")};
});
let box: GitSandbox;
beforeEach(() => { box = gitSandbox(); });
afterEach(() => { vi.restoreAllMocks(); box.close(); });
const common = "/somewhere/.git";
/** As another server of this user wrote it. This process stands for the Git of that one. */
const left = (started?: string) => {
    writeFileSync(join(featureDirectory("repositories"),"git-" + createHash("sha256").update(common).digest("hex") + ".run.json"),JSON.stringify({cwd:"/somewhere",pid:process.pid,started}));
};

it("asks the system once who a process is, and then only whether it still runs", async () => {
    const {readStableProcessStart,readStableProcessStartAsync} = vi.mocked(processes);
    let now = 1000;
    vi.spyOn(performance,"now").mockImplementation(() => now);
    left("utc:now");
    for (let i = 0; i < 20; i++) expect(surviving(common)).toBeDefined();
    expect(readStableProcessStart).toHaveBeenCalledTimes(1);
    // The number could go to another process one day. That question holds nobody up.
    now += 60000;
    readStableProcessStartAsync.mockResolvedValueOnce("utc:later");
    expect(surviving(common)).toBeDefined();
    await vi.waitFor(() => expect(surviving(common)).toBeUndefined());
    expect(readStableProcessStart).toHaveBeenCalledTimes(1);
    left("utc:earlier");
    for (let i = 0; i < 20; i++) expect(surviving(common)).toBeUndefined();
    expect(readStableProcessStart).toHaveBeenCalledTimes(2);
    left();
    expect(surviving(common)).toBeDefined();
    expect(readStableProcessStart).toHaveBeenCalledTimes(2);
});
