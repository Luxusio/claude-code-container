import { readFileSync } from "node:fs";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";

/** When it started, in milliseconds. Undefined if it ended or if this computer cannot tell. */
export function startedAt(pid: number): number | undefined {
    const [,kind,said] = /^(\w+):(.+)$/s.exec(readStableProcessStart(pid) ?? "") ?? [];
    let at = NaN;
    if (kind === "utc") at = Date.parse(said + " UTC");
    else if (kind === "windows") at = Date.parse(said);
    // Linux counts from the start of the computer, in hundredths of a second for every program.
    else if (kind === "linux") try { at = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat","utf8"))?.[1]) * 1000 + Number(said) * 10; } catch { /* nobody can tell */ }
    return Number.isFinite(at) ? at : undefined;
}

/** Whether `pid` is still the process that was running when a file about it was written. Another one with its number started later. */
export function sameProcess(pid: number, writtenAt: number): boolean {
    try { process.kill(pid,0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
    const start = startedAt(pid);
    // Start times are whole seconds and can move by one on Linux.
    return start === undefined || start <= writtenAt + 2000;
}
