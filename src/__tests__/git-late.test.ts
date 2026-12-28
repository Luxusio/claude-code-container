import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ask, change } from "../git/adapters/process.js";

/** Blocks this process, like a long task of its own. */
const block = () => spawnSync(process.execPath,["-e","setTimeout(() => {},1500)"]);
it("does not take Git for late because this process was busy", async () => {
    const reading = ask(["rev-parse","--git-path","x"],{cwd:tmpdir(),timeout:300});
    block();
    expect((await reading).stopped).toBeUndefined();
    const changing = change(tmpdir(),["clone","--quiet","/nowhere-at-all","ccc-never"],{timeout:300});
    block();
    expect(await changing).toMatchObject({timedOut:false});
});
