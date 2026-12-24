import { execFile } from "node:child_process";
import { join } from "node:path";

/** Ends a program of this server with everything that it started. Resolves once that is done.
 *  On macOS and Linux the program has to lead its own group (`detached`). Windows knows no groups, and the children can be
 *  found only while the program itself still lives, so it must not have ended before. */
export function endTree(pid: number | undefined, signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    if (!pid) return Promise.resolve();
    if (process.platform !== "win32") {
        try { process.kill(-pid,signal); } catch { /* already gone */ }
        return Promise.resolve();
    }
    return new Promise(done => {
        execFile(join(process.env.SystemRoot ?? "C:\\Windows","System32","taskkill.exe"),["/PID",String(pid),"/T","/F"],{windowsHide:true,timeout:10000},() => done());
    });
}
