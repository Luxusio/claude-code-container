// A program of Windows that has a file open, as Excel or a scanner does.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { until } from "./kit.mjs";

/** `share`: what others may do meanwhile. Gives the way to close it. */
export async function held(path, share) {
    const program = spawn("powershell.exe",["-NoProfile","-Command","$ErrorActionPreference = 'Stop'; $f = New-Object IO.FileStream($env:HELD_FILE,[IO.FileMode]::Open,[IO.FileAccess]::$env:HELD_ACCESS,[IO.FileShare]::$env:HELD_SHARE); 'it is held'; [void][Console]::In.ReadLine(); $f.Dispose()"],{env:{...process.env,HELD_FILE:path,HELD_SHARE:share,HELD_ACCESS:share === "None" ? "ReadWrite" : "Read"},windowsHide:true});
    let said = "", wrong = ""; program.stdout.on("data",d => { said += d; }); program.stderr.on("data",d => { wrong += d; });
    const ended = new Promise(done => program.on("exit",done));
    await until(() => said.includes("it is held") || program.exitCode !== null,"the other program has the file",20000); assert.equal(program.exitCode,null,wrong);
    return async () => { program.stdin.end("\n"); await ended; };
}
