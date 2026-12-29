import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { readFile } from "@ccc/safe-files";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";

/** What Claude writes about each of its processes while it runs. */
const running = z.object({pid:z.int().positive(),sessionId:z.uuid(),procStart:z.string().min(1)});

/** Of a note about one process. */
const longest = 1024 * 1024;
/** Claude counts as Windows does: in steps of 100 nanoseconds since 1601. CCC has the same moment as a date with seven decimals. */
export function windowsTicks(start: string | null) {
    const [,seconds,rest] = /^windows:(.+)\.(\d{7})Z$/.exec(start ?? "") ?? [];
    return seconds && rest ? String((BigInt(Date.parse(seconds + "Z")) + 11644473600000n) * 10000n + BigInt(rest)) : undefined;
}

/** Whether Claude's note about the start of a process and what the system says are the same moment. Linux counts both in its own steps since it began.
 *  Of some processes Windows tells the start without the last digit. */
export function isStartOf(noted: string, start: string | null) {
    const linux = /^linux:(\d+)$/.exec(start ?? "")?.[1];
    return linux !== undefined ? linux === noted : windowsTicks(start)?.slice(0,-1) === noted.slice(0,-1);
}

async function filesIn(folder: string, ending: string) {
    try { return (await readdir(folder)).filter(name => name.endsWith(ending)); }
    catch { return []; } // that CLI keeps none
}

/** The locked files among these. Linux lists its locks by the number of the file, and macOS tells which files a program has open, which Codex does only for the lock. */
async function lockedFiles(paths: string[], platform: NodeJS.Platform) {
    if (!paths.length) return [];
    try {
        if (platform === "linux") {
            const held = new Set((await readFile("/proc/locks",16 * longest)).toString("utf8").split("\n").flatMap(l => /FLOCK\s+\S+\s+WRITE\s+\S+\s+\w+:\w+:(\d+)\s/.exec(l)?.[1] ?? []));
            return (await Promise.all(paths.map(async path => held.has(String((await stat(path).catch(() => undefined))?.ino)) ? [path] : []))).flat();
        }
        // It ends with a failure if only one of them is not open.
        const told = await new Promise<string>(done => { execFile("/usr/sbin/lsof",["-Fn","--",...paths],{timeout:3000,maxBuffer:longest},(_error,out) => { done(out); }); });
        const open = new Set(told.split("\n").filter(l => l.startsWith("n")).map(l => basename(l)));
        return paths.filter(path => open.has(basename(path)));
    } catch { return []; } // nobody can tell
}
/** Which conversations their own CLI has open right now, outside of CCC too. Only what the CLI itself records counts, and only where that can be
 *  checked: for Claude on Windows and Linux. Elsewhere nothing is said, which does not mean that nobody has it open. */
export function openConversations(platform: NodeJS.Platform = process.platform) {
    /** Asking the system when a process began takes a moment, and the answer never changes. */
    const starts = new Map<string,Promise<string | null>>();
    async function claudeRuns(path: string) {
        try {
            const {pid,sessionId,procStart} = running.parse(JSON.parse((await readFile(path,longest)).toString("utf8")));
            if (probeDeviceRuntimeProcessLiveness(pid) === "exited") return undefined;
            const key = pid + " " + procStart, asked = starts.get(key) ?? readStableProcessStartAsync(pid);
            starts.set(key,asked);
            const start = await asked;
            if (start === null) starts.delete(key);
            // Another process can have the number of one that has ended, and one in a container has the number that it has there.
            return isStartOf(procStart,start) ? sessionId : undefined;
        } catch { return undefined; } // it has just ended, or another version writes something else
    }
    /** Codex keeps the file of a conversation locked while it can write to it. Its server in the background goes on with that for a while after
     *  the user has closed the conversation. Windows refuses to read a locked file. */
    async function codexRuns(folder: string, name: string) {
        try { await readFile(join(folder,name),longest); return undefined; }
        catch (error) { return (error as NodeJS.ErrnoException).code === "EBUSY" ? name.slice(0,-".lock".length) : undefined; }
    }
    const checked = async (all: Promise<string | undefined>[]) => new Set((await Promise.all(all)).filter(id => id !== undefined));
    return {
        async claude(folder: string) {
            if (platform !== "win32" && platform !== "linux") return new Set<string>();
            const at = join(folder,"sessions");
            return checked((await filesIn(at,".json")).map(name => claudeRuns(join(at,name))));
        },
        async codex(folder: string) {
            const at = join(folder,"thread-writer-locks"), names = await filesIn(at,".lock");
            if (platform !== "win32") return new Set((await lockedFiles(names.map(name => join(at,name)),platform)).map(path => basename(path,".lock")));
            return checked(names.map(name => codexRuns(at,name)));
        },
    };
}
