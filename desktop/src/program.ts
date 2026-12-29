import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { lives } from "./server.js";

/** Where the Node.js and the installation of CCC are in a folder made by build/build.mjs. */
const programs = (folder: string, windows: boolean) => ({
    node:join(folder,windows ? "node.exe" : "bin/node"),
    server:join(folder,"ccc","dist","system","composition","server-process.js"),
});
export type Programs = ReturnType<typeof programs>;

/** Several files at a time. A virus scanner looks at each of these thousands, one after the other that takes long. */
async function each(files: string[], work: (file: string) => Promise<unknown>) {
    const left = [...files];
    await Promise.all(Array.from({length:16},async () => { for (let file; (file = left.pop()) !== undefined;) await work(file); }));
}
async function copy(from: string, to: string) {
    const files: string[] = [], folders = [""];
    for (const folder of folders) {
        await mkdir(join(to,folder),{recursive:true});
        for (const entry of await readdir(join(from,folder),{withFileTypes:true})) (entry.isDirectory() ? folders : files).push(join(folder,entry.name));
    }
    await each(files,file => copyFile(join(from,file),join(to,file)));
}
/** Brings back what is missing in a copy or has another size than in `files`, a list made by build/build.mjs. A virus scanner takes
 *  single files away. `thorough` also compares what is in them. All others stay, because programs of the copy may run. */
async function mend(from: string, to: string, thorough: boolean) {
    let sizes: Record<string,number>;
    try { sizes = JSON.parse(readFileSync(join(from,"files"),"utf8")) as typeof sizes; }
    catch { return; /* a build of before */ }
    await each(Object.keys(sizes),async file => {
        const place = join(to,file), size = await stat(place).then(s => s.isFile() ? s.size : -1,() => -1);
        if (size === sizes[file] && !(thorough && !(await readFile(place)).equals(await readFile(join(from,file))))) return;
        const part = place + "." + process.pid + ".part";
        await mkdir(dirname(place),{recursive:true});
        try { await copyFile(join(from,file),part); await rename(part,place); }
        catch (error) {
            await rm(part,{force:true});
            throw existsSync(join(from,file)) ? error : new Error("CCC의 파일이 없어졌습니다. 설치 프로그램으로 CCC를 다시 설치하세요.\n\n" + join(from,file));
        }
    });
}
/** The process that makes such a folder still lives. */
function inWork(name: string) {
    const pid = Number(/\.(\d+)\.part$/.exec(name)?.[1]);
    return pid > 0 && lives(pid);
}

/** Ends every process of a program in the folder that its environment names. The object found is the one that ends, so no other process with
 *  the same number can take its place. */
const endPrograms = "$folder = $env:CCC_PROGRAMS.TrimEnd('\\') + '\\'; Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($folder,[StringComparison]::OrdinalIgnoreCase) }"
    + " | ForEach-Object { try { $_.Kill() } catch { } }";

/** Names a process that ends what belongs to a session, see src/session/adapters/session-ownership.ts. */
const findCleanup = "$ErrorActionPreference = 'Stop'; $folder = $env:CCC_PROGRAMS.TrimEnd('\\') + '\\'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and"
    + " $_.ExecutablePath.StartsWith($folder,[StringComparison]::OrdinalIgnoreCase) -and $_.CommandLine -like '*session-ownership-guardian*' } | Select-Object -First 1 -ExpandProperty ProcessId";
/** What starts a server of one of the copies at login, see src/system/adapters/login-windows.ts. One of another installation of CCC stays. */
const forgetLogin = "$ErrorActionPreference = 'Stop'; $folder = $env:CCC_PROGRAMS.TrimEnd('\\') + '\\'; $run = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; $name = 'claude-code-container.server';"
    + " $command = (Get-ItemProperty -LiteralPath $run).$name; if ($command -and $command.IndexOf($folder,[StringComparison]::OrdinalIgnoreCase) -ge 0) { Remove-ItemProperty -LiteralPath $run -Name $name;"
    + " if ($command -match '\"([^\"]+)\"$') { Remove-Item -LiteralPath $Matches[1] -Force } }";
/** What it writes. Undefined if it failed. */
function powershell(script: string, folder: string, timeout: number) {
    const shell = join(process.env.SystemRoot || "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
    return new Promise<string | undefined>(done => { execFile(shell,["-NoLogo","-NoProfile","-NonInteractive","-Command",script],
        {env:{...process.env,CCC_PROGRAMS:folder},timeout,windowsHide:true},(error,out) => done(error ? undefined : out)); });
}

/** The programs that run server and terminals. They go on after the app has ended.
 *  On macOS they are ordinary files in the app. On Windows the user moves, replaces or deletes the folder of the app while they
 *  run, so they get a copy in a place that belongs to CCC, one for every build. `build` is a file with the name of the build. */
export function runtime(resources: string, copies: string, windows = process.platform === "win32") {
    const own = join(resources,"runtime");
    let name: string | undefined;
    try { name = readFileSync(join(own,"build"),"utf8").trim(); } catch { /* not built by build.mjs */ }
    const place = windows && name ? join(copies,name) : own;
    return {
        /** Tells two copies of one version apart. */
        build:name,
        /** `thorough`: they are there, but do not run. */
        async ready(thorough = false): Promise<Programs> {
            if (place !== own && !existsSync(place)) {
                // The installer and the app may do this at the same time.
                const part = place + "." + process.pid + ".part";
                await rm(part,{recursive:true,force:true,maxRetries:5});
                await copy(own,part);
                // Complete or not there at all. A virus scanner may still hold one of the files.
                for (let tries = 0;; tries++) try { await rename(part,place); break; }
                catch (error) {
                    if (existsSync(place)) { await rm(part,{recursive:true,force:true,maxRetries:5}); break; }
                    if (tries === 20) throw error;
                    await new Promise(next => setTimeout(next,250));
                }
            }
            if (place !== own) await mend(own,place,thorough);
            return programs(place,windows);
        },
        /** Whether a program of one of the copies runs. Windows refuses to open such a file for writing. */
        inUse() {
            if (!windows || !existsSync(copies)) return false;
            return readdirSync(copies).some(name => {
                try { closeSync(openSync(programs(join(copies,name),windows).node,"r+")); return false; }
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
        /** Before the copies are deleted. */
        async forgetLogin() { if (windows) await powershell(forgetLogin,copies,15000); },
        /** Removes the copies of other builds. Call it only while no session runs: its hooks may be in one of them. */
        async tidy() {
            if (place === own) return;
            for (const other of readdirSync(copies)) if (join(copies,other) !== place && !inWork(other)) try {
                const folder = join(copies,other);
                // Windows does not delete a program that runs. Then all of it stays.
                await unlink(programs(folder,windows).node).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
                await rm(folder,{recursive:true,force:true,maxRetries:3});
            } catch { /* the next start tries again */ }
        },
    };
}
