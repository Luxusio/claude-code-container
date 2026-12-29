import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { pasteableArgument, shownPath, workspaceMark } from "../typed-command.js";

/** On Windows cmd and PowerShell both have to read it, and Git Bash where that can be had as well. `other`: how it arrives, if not letter by letter. */
const cases: [value: string, typed: string, other?: string][] = [
    ["feature/login", "feature/login"],
    ["@feature", '"@feature"'],
    ["a,b", '"a,b"'],
    ["C:\\dev\\proj", '"C:\\dev\\proj"'],
    ["C:\\Users\\Kyeong Jae\\가게 & 배송 (2026)", '"C:\\Users\\Kyeong Jae\\가게 & 배송 (2026)"'],
    ["C:\\it's\\proj", '"C:\\it\'s\\proj"'],
    ["C:\\", "C:/", "C:/"],
    ["C:\\My Project\\", '"C:/My Project/"', "C:/My Project/"],
    ["\\\\server\\share\\repo", "//server/share/repo", "//server/share/repo"],
    ["\\\\wsl$\\Ubuntu\\home", '"//wsl$/Ubuntu/home"', "//wsl$/Ubuntu/home"],
];
/** cmd has no quotes that would do for these. */
const powershellOnly: typeof cases = [["C:\\a$HOME\\it's", "'C:\\a$HOME\\it''s'"], ["C:\\a`b", "'C:\\a`b'"]];

it.each([...cases, ...powershellOnly])("writes %s for the shells of Windows", (value, typed) => { expect(pasteableArgument(value, "win32")).toBe(typed); });
it("names a workspace so that it arrives", () => {
    expect(workspaceMark("feature", "win32")).toBe('"@feature"');
    expect(workspaceMark("<branch>", "win32")).toBe('"@<branch>"');
    expect(workspaceMark("", "win32")).toBe('"@"');
    expect(workspaceMark("feature", "linux")).toBe("@feature");
    expect(workspaceMark("<branch>", "linux")).toBe("@<branch>");
    expect(workspaceMark("it's$HOME", "linux")).toBe("'@it'\\''s$HOME'");
});

const starts = [
    {shell:"powershell.exe",args:["-NoProfile","-ExecutionPolicy","Bypass","-File"],file:"typed.ps1",also:powershellOnly},
    {shell:"pwsh",args:["-NoProfile","-File"],file:"typed.ps1",also:powershellOnly},
    {shell:"cmd.exe",args:["/d","/c"],file:"typed.cmd",also:[]},
];
it.for(starts)("arrives through $shell", ({shell,args,file,also}, context) => {
    if (shell === "cmd.exe" ? process.platform !== "win32" : spawnSync(shell,["-NoProfile","-Command","exit 0"]).status !== 0) return context.skip(shell + " is not on this computer.");
    const folder = mkdtempSync(join(tmpdir(),"ccc-typed-"));
    try {
        const all = [...cases,...also], got = join(folder,"got"), say = join(folder,"say.cjs"), script = join(folder,file), quoted = (text: string) => `"${text}"`;
        writeFileSync(say,"require('fs').appendFileSync(process.argv[2],JSON.stringify(process.argv.slice(3))+'\\n')");
        const lines = all.map(([,typed]) => `${file.endsWith("ps1") ? "& " : ""}${quoted(process.execPath)} ${quoted(say)} ${quoted(got)} ${typed} end`);
        writeFileSync(script,file.endsWith("ps1") ? "\uFEFF" + lines.join("\r\n") : ["@echo off","chcp 65001 >nul",...lines].join("\r\n"));
        const ran = spawnSync(shell,[...args,script],{encoding:"utf8"});
        expect(ran.status,ran.stderr).toBe(0);
        expect(readFileSync(got,"utf8").trim().split("\n").map(line => JSON.parse(line) as string[])).toEqual(all.map(([value,,other]) => [other ?? value,"end"]));
    } finally { rmSync(folder,{recursive:true,force:true}); }
});

it("tells every command with a workspace in it through the one place", () => {
    const root = join(import.meta.dirname,".."), wrong = [];
    for (const name of readdirSync(root,{recursive:true,encoding:"utf8"})) {
        if (!name.endsWith(".ts") || name.startsWith("__tests__") || name === "typed-command.ts") continue;
        for (const [i,line] of readFileSync(join(root,name),"utf8").split("\n").entries())
            if (!/^\s*(\/\/|\/?\*)/.test(line) && /ccc (rm |stop )?@[\w<$]|pasteableArgument\("@"|\$USER:/.test(line)) wrong.push(`${name}:${i + 1}`);
    }
    expect(wrong).toEqual([]);
});

it("shows a path of Windows as it is, and still nothing that a terminal acts on", () => {
    expect(shownPath("C:\\Users\\day\\app", "win32")).toBe('"C:\\Users\\day\\app"');
    expect(shownPath("C:\\a\u001b[31m", "win32")).toBe('"C:\\a\\u001b[31m"');
    expect(shownPath("/home/day/a\\b", "linux")).toBe('"/home/day/a\\\\b"');
});
