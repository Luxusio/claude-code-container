import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";

const windows = process.platform === "win32";
/** Where the Node.js and the installation of CCC are in a folder made by build/build.mjs. */
const programs = (folder: string) => ({
    node:join(folder,windows ? "node.exe" : "bin/node"),
    server:join(folder,"ccc","dist","system","composition","server-process.js"),
});
export type Programs = ReturnType<typeof programs>;

/** Copies with several files at a time. A virus scanner looks at each of these thousands, one after the other that takes long. */
async function copy(from: string, to: string) {
    const files: string[] = [], folders = [""];
    for (const folder of folders) {
        await mkdir(join(to,folder),{recursive:true});
        for (const entry of await readdir(join(from,folder),{withFileTypes:true})) (entry.isDirectory() ? folders : files).push(join(folder,entry.name));
    }
    await Promise.all(Array.from({length:16},async () => { for (let file; (file = files.pop()) !== undefined;) await copyFile(join(from,file),join(to,file)); }));
}

/** Ends every process of a program in the folder that its environment names. The object found is the one that ends, so no other process with
 *  the same number can take its place. */
const endPrograms = "$folder = $env:CCC_PROGRAMS.TrimEnd('\\') + '\\'; Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($folder,[StringComparison]::OrdinalIgnoreCase) }"
    + " | ForEach-Object { try { $_.Kill() } catch { } }";

/** Names a process that ends what belongs to a session, see src/session/adapters/session-ownership.ts. */
const findCleanup = "$ErrorActionPreference = 'Stop'; $folder = $env:CCC_PROGRAMS.TrimEnd('\\') + '\\'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and"
    + " $_.ExecutablePath.StartsWith($folder,[StringComparison]::OrdinalIgnoreCase) -and $_.CommandLine -like '*session-ownership-guardian*' } | Select-Object -First 1 -ExpandProperty ProcessId";
/** What it writes. Undefined if it failed. */
function powershell(script: string, folder: string, timeout: number) {
    const shell = join(process.env.SystemRoot || "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
    return new Promise<string | undefined>(done => { execFile(shell,["-NoLogo","-NoProfile","-NonInteractive","-Command",script],
        {env:{...process.env,CCC_PROGRAMS:folder},timeout,windowsHide:true},(error,out) => done(error ? undefined : out)); });
}

/** The programs that run server and terminals. They go on after the app has ended.
 *  On macOS they are ordinary files in the app. On Windows the user moves, replaces or deletes the folder of the app while they
 *  run, so they get a copy in a place that belongs to CCC, one for every build. `build` is a file with the name of the build. */
export function runtime(resources: string, copies: string) {
    const own = join(resources,"runtime");
    let name: string | undefined;
    try { name = readFileSync(join(own,"build"),"utf8").trim(); } catch { /* not built by build.mjs */ }
    const place = windows && name ? join(copies,name) : own;
    return {
        /** Tells two copies of one version apart. */
        build:name,
        async ready(): Promise<Programs> {
            if (place !== own && !existsSync(place)) {
                const part = place + ".part";
                await rm(part,{recursive:true,force:true,maxRetries:5});
                await copy(own,part);
                // Complete or not there at all. A virus scanner may still hold one of the files.
                for (let tries = 0;; tries++) try { await rename(part,place); break; }
                catch (error) { if (tries === 20) throw error; await new Promise(next => setTimeout(next,250)); }
            }
            return programs(place);
        },
        /** Whether a program of one of the copies runs. Windows refuses to open such a file for writing. */
        inUse() {
            if (!windows || !existsSync(copies)) return false;
            return readdirSync(copies).some(name => {
                try { closeSync(openSync(programs(join(copies,name)).node,"r+")); return false; }
                catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
            });
        },
        /** Whether an ended session still stops its container and its devices. True if that cannot be told. */
        async cleaning() {
            return windows && existsSync(copies) && (await powershell(findCleanup,copies,15000))?.trim() !== "";
        },
        /** Ends all programs that run from the copies, whatever started them. Nothing else than CCC runs from there. */
        async endAll() {
            if (!windows || !existsSync(copies)) return;
            await powershell(endPrograms,copies,60000);
        },
        /** Removes the copies of other builds. Call it only while no session runs: its hooks may be in one of them. */
        async tidy() {
            if (place === own) return;
            for (const other of readdirSync(copies)) if (join(copies,other) !== place) try {
                const folder = join(copies,other);
                // Windows does not delete a program that runs. Then all of it stays.
                await unlink(programs(folder).node).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
                await rm(folder,{recursive:true,force:true,maxRetries:3});
            } catch { /* the next start tries again */ }
        },
    };
}
