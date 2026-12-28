// A command without a terminal, as an automation starts it. Windows has no groups of processes.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { askedVariable } from "../terminal/domain/asked.js";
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

/** A job of `ccc` in a container. `body`: what it does as soon as it runs. */
async function ccc(body: string) {
    home = temporaryHome(); system.ended.length = 0;
    const from = (path: string) => JSON.stringify(new URL(path,import.meta.url).href), file = join(home,"job.mts");
    writeFileSync(file,`import { endWhenAsked } from ${from("../terminal/adapters/asked.ts")};\nendWhenAsked();\n${body}\n`);
    let text = "", code: number | undefined, printed: () => void = () => undefined;
    const ready = new Promise<void>(done => { printed = done; });
    const command = nativeTerminalHost(() => undefined,home).open({mode:"pipe",file:process.execPath,args:["--import",import.meta.resolve("tsx"),file],cwd:home,
        env:{PATH:process.env.PATH ?? "",[askedVariable]:"1"}},{cols:80,rows:24},data => { text += data; printed(); },given => { code = given; });
    await ready;
    return {command,text:() => text,code:() => code};
}
it("asks `ccc` to end, so that it cleans up itself and its guardian stays",async () => {
    const job = await ccc(`process.once("SIGTERM",() => { console.log("cleaned up"); process.exit(0); }); console.log("variable: " + process.env.${askedVariable}); setInterval(() => {},1000);`);
    expect(await job.command.kill()).toBe(true);
    expect(job.text()).toBe("variable: undefined\ncleaned up\n");
    expect(system.ended).toEqual([]);
});
it("ends `ccc` that has nothing to clean up yet, and lets one end by itself",async () => {
    const early = await ccc('console.log("here"); setInterval(() => {},1000);');
    expect(await early.command.kill()).toBe(true); expect(early.code()).toBe(143);
    rmSync(home,{recursive:true,force:true});
    const done = await ccc('console.log("here");');
    await vi.waitFor(() => { expect(done.code()).toBe(0); },5000);
    expect(await done.command.kill()).toBe(true); expect(system.ended).toEqual([]);
});
it("ends a `ccc` that does not answer alone, so that its guardian can take over",async () => {
    const job = await ccc('console.log("here"); setImmediate(() => { for (;;); });');
    expect(await job.command.kill()).toBe(true);
    expect(system.ended).toEqual([]);
},20000);
