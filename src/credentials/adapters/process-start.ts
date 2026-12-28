import { spawnSync } from "node:child_process";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";

/** Start times in milliseconds. A process is missing if it ended or if this computer cannot tell. */
export function processStarts(pids: readonly number[]): Map<number, number> {
    const starts = new Map<number, number>();
    if (!pids.length || process.platform === "win32") return starts;
    const {stdout} = spawnSync("ps",["-o","pid=,lstart=","-p",pids.join(",")],{encoding:"utf8",timeout:5000,env:{PATH:"/usr/bin:/bin",LC_ALL:"C",TZ:"UTC"}});
    for (const line of (stdout ?? "").split("\n")) {
        const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line), at = match ? Date.parse(match[2] + " UTC") : NaN;
        if (match && Number.isFinite(at)) starts.set(Number(match[1]),at);
    }
    return starts;
}

/** Whether `pid` is still the process that was running when a file about it was written. Another one with its number started later. */
export function sameProcess(pid: number, writtenAt: number, starts = processStarts([pid])): boolean {
    if (probeDeviceRuntimeProcessLiveness(pid) === "exited") return false;
    const start = starts.get(pid);
    // Start times are whole seconds and can move by one on Linux.
    return start === undefined || start <= writtenAt + 2000;
}
