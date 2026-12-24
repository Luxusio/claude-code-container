// How agents start on Windows, as far as another system can check it: what CCC looks for and what it would start.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { windowsHooks } from "../agent/adapters/hook-command.js";
import { nativeArguments } from "../agent/adapters/native.js";
import { program } from "../server/adapters/program.js";
import { terminalEnvironment } from "../terminal/adapters/shell.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let root: string;
beforeEach(() => { root = temporaryHome(); });
afterEach(() => { rmSync(root,{recursive:true,force:true}); });
function file(path: string, text = "") {
    mkdirSync(join(root,path,".."),{recursive:true});
    writeFileSync(join(root,path),text,{mode:0o755});
    return join(root,path);
}
/** What npm writes there. */
const shim = (target: string, before = '"%_prog%"  ') => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n`
    + `IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n`
    + `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ${before}"%dp0%\\${target}" %*\r\n`;
const find = (name: string, ...folders: string[]) =>
    program(name,terminalEnvironment(root,{Path:folders.map(f => join(root,f)).join(";")},true),true);

it("finds a program by its ending in the order of the folders", () => {
    file("npm/claude","#!/bin/sh");
    const own = file("local/claude.exe");
    file("other/claude.exe");
    expect(find("claude","npm","local","other")).toEqual({file:own,args:[]});
    expect(find("claude.exe","npm","local")).toEqual({file:own,args:[]});
    expect(() => find("codex","npm","local")).toThrow("codex is not installed");
});

it("starts the program behind a command file of npm or pnpm itself, and refuses one that it does not know", () => {
    file("npm/codex","#!/bin/sh");
    file("npm/codex.cmd",shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(find("codex","npm")).toEqual({file:process.execPath,args:[join(root,"npm/node_modules/@openai/codex/bin/codex.js")]});
    file("npm/claude.cmd",shim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",""));
    expect(find("claude","npm")).toEqual({file:join(root,"npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"),args:[]});
    file("pnpm/codex.cmd",'@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\codex.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\global\\5\\codex.js" %*\r\n)\r\n');
    expect(find("codex","pnpm")).toEqual({file:process.execPath,args:[join(root,"pnpm/global/5/codex.js")]});
    file("own/codex.cmd","@wsl codex %*");
    expect(() => find("codex","own")).toThrow("cannot start");
});

it("gives Claude its hooks without a shell, and Codex a line for cmd.exe", () => {
    const home = join(root,"First Last"), hooks = windowsHooks(join(home,".ccc/hooks/1"),"C:\\CCC app\\node.exe",home), script = join(home,".ccc/hooks/1/hook.mjs");
    const claude = nativeArguments("claude","http://x",undefined,undefined,[],{hooks}), settings = JSON.parse(claude[claude.indexOf("--settings") + 1]);
    expect(settings.hooks.Interrupt).toEqual([{hooks:[{type:"command",command:"C:\\CCC app\\node.exe",args:[script,"activity"],timeout:2}]}]);
    expect(settings.statusLine).toEqual({type:"command",command:"~/.ccc/hooks/1/status.cmd"});
    const line = `"C:\\CCC app\\node.exe" "${script}" activity`;
    expect(nativeArguments("codex","http://x",undefined,undefined,[],{hooks})).toContain(`hooks.Interrupt=[{hooks=[{type="command",command=${JSON.stringify(line)},timeout=2}]}]`);
});

it("names a folder in the rules of Claude as Claude does on Windows", () => {
    const args = nativeArguments("claude","http://x",undefined,undefined,[],{readable:"C:\\Users\\a"});
    // The other separators follow the system that this runs on.
    expect(args[args.indexOf("--settings") + 1]).toContain(process.platform === "win32" ? "Read(//c/Users/a/**)" : "Read(//c\\\\Users");
});
