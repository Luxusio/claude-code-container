// The number of an owner that was killed belongs to another program after a while.
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ownProcessRecord } from "@ccc/device-lab/device-lab-process-identity.js";
import { ownerClient, ownerStatus } from "../terminal/adapters/owner-client.js";
import { publishDescriptor } from "../terminal/adapters/state.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const looks = vi.hoisted(() => ({waiting:0,blocking:0}));
vi.mock("@ccc/device-lab/device-lab-process-identity.js",async original => {
    const actual = await original<typeof import("@ccc/device-lab/device-lab-process-identity.js")>();
    return {...actual,
        inspectDeviceRuntimeProcessIdentity:(...args: Parameters<typeof actual.inspectDeviceRuntimeProcessIdentity>) => { looks.blocking++; return actual.inspectDeviceRuntimeProcessIdentity(...args); },
        inspectDeviceRuntimeProcessIdentityAsync:(...args: Parameters<typeof actual.inspectDeviceRuntimeProcessIdentityAsync>) => { looks.waiting++; return actual.inspectDeviceRuntimeProcessIdentityAsync(...args); }};
});

let home: string, directory: string;
beforeEach(() => {
    home = temporaryHome();
    directory = join(home,".ccc/server/pty");
    mkdirSync(directory,{recursive:true,mode:0o700});
    vi.stubEnv("HOME",home);
    Object.assign(looks,{waiting:0,blocking:0});
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
/** Nobody answers at its address. */
const leave = (startToken?: string) => {
    const own = ownProcessRecord()!;
    publishDescriptor(directory,{version:1,id:randomUUID(),socket:join(directory,"abcdef.s"),key:"a".repeat(64),identity:startToken ? {...own,startToken,stable:undefined} : own});
};

it("looks once at the program that has the number of an ended owner, however often it is asked, and never makes the server wait", async () => {
    leave(process.platform === "linux" ? "linux:1" : process.platform === "win32" ? "windows:2020-01-01T00:00:00.0000000Z" : "utc:Wed Jan  1 00:00:00 2020");
    const owner = ownerClient({directory});
    expect(await Promise.all([1,2,3].map(() => owner.current()))).toEqual([undefined,undefined,undefined]);
    for (let i = 0; i < 5; i++) await expect(owner.call("list",{project:"p"})).rejects.toMatchObject({code:"owner-absent"});
    expect(looks).toEqual({waiting:1,blocking:0});
    owner.close();
});
it.skipIf(process.platform === "win32")("looks again at an owner that lives and is silent", async () => {
    leave();
    for (let i = 0; i < 2; i++) expect((await ownerStatus(directory)).kind).toBe("hidden");
    expect(looks).toEqual({waiting:2,blocking:0});
});
