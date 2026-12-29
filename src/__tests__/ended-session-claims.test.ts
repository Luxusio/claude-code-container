// After a power cut the records of the sessions are left behind. They must not keep anybody from cleaning up.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withWorkspaceRemovalLifecycleLock } from "../index.js";
import { processStartToken } from "../session-lock-liveness.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, locks: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    locks = join(home,".ccc","run","locks");
    mkdirSync(locks,{recursive:true});
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const claim = (name: string, pid: number, startToken: string | null) => {
    writeFileSync(join(locks,`demo-aabbccddeeff--${name}.lock`),JSON.stringify({version:3,pid,startToken,ownershipKind:"monitored"}));
};
const remove = () => withWorkspaceRemovalLifecycleLock("demo-aabbccddeeff",false,() => "removed");

it("removes a workspace whose sessions all ended for certain, without -f",() => {
    const {pid} = spawnSync(process.execPath,["-e",""]);
    claim("ended",pid,"linux:1");
    claim("p--work--reused",process.pid,"linux:1");
    expect(remove()).toBe("removed");
    claim("live",process.pid,processStartToken(process.pid));
    expect(remove).toThrow("A session of this workspace is still open in another terminal or on the CCC page");
});
it("still counts a record that it cannot read",() => {
    writeFileSync(join(locks,"demo-aabbccddeeff--damaged.lock"),"?");
    expect(remove).toThrow("A session of this workspace is still open in another terminal or on the CCC page");
});
