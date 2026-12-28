import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hostProgram } from "@ccc/device-lab/program-search.js";

/** The name without spaces that Windows keeps for older programs, where it has one. */
const short = (file: string) => spawnSync(`for %I in ("${file}") do @echo %~sI`,{shell:true,encoding:"utf8",windowsHide:true}).stdout.trim() || file;
/** The real program of this computer. Ask before a test puts a stand-in of that name into PATH. */
export const realProgram = (name: string) => process.platform === "win32" ? short(hostProgram(name)) : execFileSync("/usr/bin/which",[name],{encoding:"utf8"}).trim();
/** The end of a PATH that has only the programs of the system besides the stand-ins. */
export const systemFolders = process.platform === "win32" ? ";" + (process.env.SystemRoot ?? "C:\\Windows") + "\\System32" : ":/usr/bin:/bin";

/** Windows starts no script under the plain name of a program. This one hands its arguments, as they were written, to the script beside it. */
const launcher = `using System; using System.Diagnostics; using System.IO; using System.Reflection;
class Launcher { static int Main() {
    string me = Assembly.GetExecutingAssembly().Location, line = Environment.CommandLine; int at = 0; bool quoted = false;
    for (; at < line.Length && (quoted || line[at] != ' '); at++) if (line[at] == '"') quoted = !quoted;
    Environment.SetEnvironmentVariable("MSYS_NO_PATHCONV", "1");
    ProcessStartInfo start = new ProcessStartInfo(File.ReadAllText(me + ".shell"), "\\"" + me.Replace('\\\\', '/') + ".sh\\"" + line.Substring(at));
    start.UseShellExecute = false;
    using (Process child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }
} }`;
/** The shell that comes with Git, from the folder above the one with the program. */
function shell() {
    for (let folder = dirname(hostProgram("git")); folder !== dirname(folder); folder = dirname(folder)) {
        const file = join(folder,"bin","sh.exe");
        if (existsSync(file)) return file;
    }
    throw new Error("Git for Windows has no shell here.");
}
function compiled() {
    const file = join(tmpdir(),"ccc-launcher-" + createHash("sha256").update(launcher).digest("hex").slice(0,12) + ".exe");
    if (!existsSync(file)) {
        // Several test files can be at it at once.
        const own = join(tmpdir(),"ccc-launcher-" + randomUUID());
        writeFileSync(own + ".cs",launcher);
        execFileSync(join(process.env.SystemRoot ?? "C:\\Windows","Microsoft.NET","Framework64","v4.0.30319","csc.exe"),["/nologo","/out:" + own + ".exe",own + ".cs"],{windowsHide:true});
        try { renameSync(own + ".exe",file); } catch (error) { if (!existsSync(file)) throw error; }
    }
    return file;
}
/** The file with the script of such a program. */
export const scriptOf = (folder: string, name: string) => join(folder,process.platform === "win32" ? name + ".exe.sh" : name);
/** Puts a program into a folder that runs a shell script, under the plain name on every system. */
export function standIn(folder: string, name: string, script: string) {
    const file = join(folder,name);
    if (process.platform !== "win32") { writeFileSync(file,"#!/bin/sh\n" + script + "\n",{mode:0o755}); return; }
    copyFileSync(compiled(),file + ".exe");
    writeFileSync(file + ".exe.shell",shell());
    writeFileSync(scriptOf(folder,name),script + "\n");
}
