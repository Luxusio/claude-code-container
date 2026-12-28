// Folders of Windows that other programs name or hold differently from what CCC expects.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renamePatiently } from "../server/adapters/patient-rename.js";
import { readShown } from "../talk/adapters/shown.js";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { localShell } from "../terminal/adapters/shell.js";

const windows = process.platform === "win32";
let home: string;
beforeEach(() => { home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-a-long-name-"))); });
afterEach(() => { rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:100}); });

it("chooses a shell that can work in the folder", () => {
    const system = "C:\\Windows\\System32\\", cmd = system + "cmd.exe", powershell = system + "WindowsPowerShell\\v1.0\\powershell.exe";
    const file = (cwd: string, ComSpec?: string) => localShell(cwd,{SystemRoot:"C:\\Windows",ComSpec},true).file;
    expect(file("C:\\work")).toBe(cmd);
    expect(file("C:\\work",cmd)).toBe(cmd);
    for (const folder of ["\\\\server\\share\\work","\\\\wsl.localhost\\Ubuntu\\home\\me"]) {
        expect(file(folder,cmd)).toBe(powershell);
        expect(file(folder)).toBe(powershell);
        expect(file(folder,"D:\\tools\\other.exe")).toBe("D:\\tools\\other.exe");
    }
});

it.runIf(windows)("opens a terminal in a network folder",{timeout:60_000}, async () => {
    const folder = "\\\\localhost\\" + home[0] + "$" + home.slice(2), state = join(home,"state");
    mkdirSync(state);
    expect(existsSync(folder)).toBe(true);
    let output = "";
    const shell = nativeTerminalHost(() => {},state).open(localShell(folder),{cols:100,rows:30},data => { output += data; },() => {});
    try {
        await vi.waitFor(() => { expect(output).toContain("PS "); },{timeout:30_000});
        shell.write("echo here > made.txt\r");
        await vi.waitFor(() => { expect(existsSync(join(home,"made.txt")),output).toBe(true); },{timeout:20_000});
    } finally { await shell.kill(); }
});

it.runIf(windows)("shows a temporary file by its short name too", async context => {
    writeFileSync(join(home,"a.png"),"A");
    // With /u it answers in Unicode. Otherwise a letter like é would arrive as another one.
    const short = spawnSync("cmd.exe",["/d","/u","/s","/c",`"for %I in ("${home}") do @echo %~sI"`],{encoding:"utf16le",windowsVerbatimArguments:true}).stdout.trim();
    expect(existsSync(short),short).toBe(true);
    if (short.toLowerCase() === home.toLowerCase()) context.skip();
    const read = async (file: string, temporary: string) => String((await readShown({folders:[]},file,temporary)).bytes);
    expect(await read(join(home,"a.png"),short)).toBe("A");
    expect(await read(join(short,"a.png"),home)).toBe("A");
});

it("waits until another program lets go of a new folder", async () => {
    const [from,to] = ["from","to"].map(name => join(home,name));
    mkdirSync(from);
    writeFileSync(join(from,"file"),"x");
    const held = openSync(join(from,"file"),"r"), later = setTimeout(() => { closeSync(held); },700);
    await renamePatiently(from,to);
    expect(readFileSync(join(to,"file"),"utf8")).toBe("x");
    clearTimeout(later);
    try { closeSync(held); } catch { /* closed by the clock */ }
    await expect(renamePatiently(from,to)).rejects.toMatchObject({code:"ENOENT"});
});
