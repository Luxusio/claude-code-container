// A command without a terminal, as an automation starts it. Windows has no groups of processes.
import { rmSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { temporaryHome } from "./helpers/terminal-owner.js";

const system = vi.hoisted(() => {
    const real = process.platform;
    Object.defineProperty(process,"platform",{value:"win32"});
    return {real,ended:[] as (number | undefined)[]};
});
vi.mock("../process-tree.js",() => ({endTree:(pid: number | undefined) => {
    system.ended.push(pid);
    if (pid) process.kill(pid,"SIGKILL");
    return Promise.resolve();
}}));
const {nativeTerminalHost} = await import("../terminal/adapters/node-pty.js");
Object.defineProperty(process,"platform",{value:system.real});

let home: string;
afterEach(() => { rmSync(home,{recursive:true,force:true}); });

it("ends a command with everything that it started",async () => {
    home = temporaryHome();
    const kill = vi.spyOn((await import("node:child_process")).ChildProcess.prototype,"kill");
    const command = nativeTerminalHost(() => undefined,home).open({mode:"pipe",file:process.execPath,args:["-e","setInterval(() => {},1000)"],cwd:home,env:{}},
        {cols:80,rows:24},() => undefined,() => undefined);
    expect(await command.kill()).toBe(true);
    expect(system.ended).toEqual([command.pid]);
    // On its own first, it would leave the others to nobody.
    expect(kill).not.toHaveBeenCalled();
});
