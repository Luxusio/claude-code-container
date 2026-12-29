// Real cmd.exe in a real console of Windows.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { endLikeOtherTerminals } from "../terminal/adapters/windows-console.js";
import type { Command, Shell } from "../terminal/ports/host.js";
import { alive, gone, temporaryHome } from "./helpers/terminal-owner.js";

const load = createRequire(import.meta.url);
let home: string;
beforeEach(() => { home = temporaryHome(); });
afterEach(() => { vi.restoreAllMocks(); rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:200}); });

const environment = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string,string] => e[1] !== undefined));
function open(args: string[], ended: (code?: number) => void = () => undefined): Shell {
    const state = join(home,"state");
    mkdirSync(state,{recursive:true});
    const command: Command = {file:process.env.ComSpec ?? "cmd.exe",args,cwd:home,env:environment(),mode:"pty"};
    return nativeTerminalHost(() => undefined,state).open(command,{cols:80,rows:24},() => undefined,ended);
}

it.runIf(process.platform === "win32")("ends a session with its programs, without a further program that would show a window", async () => {
    const fork = vi.spyOn(load("node:child_process") as typeof import("node:child_process"),"fork"), kill = vi.spyOn(process,"kill");
    const script = join(home,"child.cjs"), note = join(home,"pid");
    writeFileSync(script,`require("fs").writeFileSync(${JSON.stringify(note)},String(process.pid)); setInterval(() => {},1000);`);
    const shell = open(["/d","/k",process.execPath,script]);
    const child = await vi.waitFor(() => { const pid = Number(readFileSync(note,"utf8")); expect(pid).toBeGreaterThan(0); return pid; },{timeout:20000});
    expect(await shell.kill()).toBe(true);
    expect(await gone(child,10000)).toBe(true);
    expect(alive(shell.pid)).toBe(false);
    kill.mockClear();
    // node-pty would end whatever has the number of the shell now.
    await new Promise(done => setTimeout(done,5500));
    expect(kill.mock.calls.filter(([,signal]) => signal !== 0)).toEqual([]);
    expect(fork).not.toHaveBeenCalled();
},60000);

it.runIf(process.platform === "win32")("tells an end by Ctrl+C like other systems", async () => {
    const ended = vi.fn();
    open(["/d","/c","exit","-1073741510"],ended);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(130),{timeout:20000});
},30000);

it.runIf(process.platform === "win32")("gives a program the time to end what it started", async () => {
    const script = join(home,"child.cjs"), note = join(home,"note");
    writeFileSync(script,`const say = text => require("fs").writeFileSync(${JSON.stringify(note)},text);
        process.on("SIGHUP",() => setTimeout(() => { say("ended"); process.exit(); },1000)); say("runs"); setInterval(() => {},1000);`);
    const shell = open(["/d","/c",process.execPath,script]);
    await vi.waitFor(() => expect(readFileSync(note,"utf8")).toBe("runs"),{timeout:20000});
    expect(await shell.kill()).toBe(true);
    await vi.waitFor(() => expect(readFileSync(note,"utf8")).toBe("ended"),{timeout:5000});
},60000);

it("closes the newer console without killing its program in the same moment", () => {
    endLikeOtherTerminals();
    const {WindowsPtyAgent:{prototype}} = load("node-pty/lib/windowsPtyAgent.js") as {WindowsPtyAgent: {prototype: {kill(this: unknown): void}}};
    const agent = {_useConpty:true,_useConptyDll:true,_inSocket:{destroy:vi.fn()},_outSocket:{on:vi.fn()},_ptyNative:{kill:vi.fn()}};
    prototype.kill.call(agent);
    expect(agent._inSocket.destroy).toHaveBeenCalledOnce();
    expect(agent._ptyNative.kill).not.toHaveBeenCalled();
});

it.runIf(process.platform === "win32")("tells the end of a shell although a program that it left behind goes on printing, and takes another size meanwhile", async () => {
    const ended = vi.fn(), script = join(home,"noise.cjs"), note = join(home,"pid"), batch = join(home,"noise.cmd");
    writeFileSync(script,`require("fs").writeFileSync(${JSON.stringify(note)},String(process.pid)); setInterval(() => { console.log("noise"); },100);`);
    // The shell reads other letters in a file than a path can have here, so it finds the folder by itself. It ends once the program runs.
    writeFileSync(batch,`@start "" /b "${process.execPath}" "%~dp0noise.cjs"\r\n:wait\r\n@ping -n 2 127.0.0.1 >nul\r\n@if not exist "%~dp0pid" goto wait\r\n@exit 0\r\n`);
    const shell = open(["/d","/c",batch],ended);
    await vi.waitFor(() => { expect(alive(shell.pid)).toBe(false); },{timeout:20000});
    expect(ended).not.toHaveBeenCalled();
    shell.resize(100,30);
    await vi.waitFor(() => { expect(ended).toHaveBeenCalledWith(0); },{timeout:8000});
    const left = Number(readFileSync(note,"utf8"));
    if (alive(left)) process.kill(left);
    expect(await gone(left,10000)).toBe(true);
},60000);
