// The number of terminals is limited for the whole computer, and one owner opens them for weeks.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { launcher, ownerPid, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

// Really using up all terminals would stop every other program of this computer.
const device = vi.hoisted(() => ({free:Infinity,open:new Set<number>()}));
vi.mock("node:fs",async original => {
    const fs = await original<typeof import("node:fs")>();
    return {...fs,
        openSync:(...args: Parameters<typeof fs.openSync>) => {
            if (args[0] !== "/dev/ptmx") return fs.openSync(...args);
            if (device.open.size >= device.free) throw Object.assign(new Error("ENXIO"),{code:"ENXIO"});
            const fd = fs.openSync(...args);
            device.open.add(fd);
            return fd;
        },
        closeSync:(fd: number) => { device.open.delete(fd); fs.closeSync(fd); }};
});

let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
});
afterEach(async () => {
    device.free = Infinity;
    device.open.clear();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

it.runIf(process.platform === "darwin")("keeps no terminal of an ended session open", async () => {
    const client = ownerClient({launcher}), me = randomUUID();
    const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
    const start = () => client.call("start",{project:"a",client:me,size:{cols:80,rows:24},label:"Shell",refs,command:localShell(home)},true);
    /** Both sides of every terminal. macOS calls the near side of an ended one revoked. */
    const open = () => execFileSync("/usr/sbin/lsof",["-nP","-w","-p",String(ownerPid(home))],{encoding:"utf8"})
        .split("\n").filter(line => /\/dev\/(ptmx|ttys\d+)|revoked/.test(line)).length;
    try {
        await start();
        const before = open();
        expect(before).toBeGreaterThan(0);
        for (let n = 0; n < 10; n++) {
            const {id} = await start();
            if (n % 2) await client.call("stop",{project:"a",id,client:me});
            else {
                await client.call("input",{project:"a",id,client:me,data:"exit\r"});
                await vi.waitFor(async () => expect(await client.call("settled",{project:"a",id,wait:1000})).toMatchObject({state:"exited"}),{timeout:20000});
            }
        }
        await vi.waitFor(() => expect(open()).toBe(before),{timeout:10000,interval:500});
    } finally { client.close(); }
},90000);

it.skipIf(process.platform === "win32")("says that the computer has no free terminal, and hides no other failure behind that", () => {
    const directory = join(home,"pty"), load = createRequire(createRequire(import.meta.url).resolve("node-pty"));
    mkdirSync(directory,{mode:0o700});
    const {module} = (load("./utils.js") as {loadNativeModule(name: string): {module: {fork: unknown}}}).loadNativeModule("pty"), {fork} = module;
    module.fork = () => { throw new Error("posix_spawnp failed."); };
    try {
        const host = nativeTerminalHost(() => undefined,directory);
        const open = () => host.open(localShell(home),{cols:80,rows:24},() => undefined,() => undefined);
        expect(open).toThrow("posix_spawnp failed.");
        // On macOS the library opens two for one start, so a single free one is not enough.
        const needed = process.platform === "darwin" ? 2 : 1;
        for (device.free = 0; device.free < needed; device.free++) expect(open).toThrow(expect.objectContaining({code:"terminals-exhausted"}));
        expect(open).toThrow("posix_spawnp failed.");
        expect(device.open.size).toBe(0);
    } finally { module.fork = fork; }
});
