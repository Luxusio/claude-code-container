import { readdir } from "node:fs/promises";
import { join } from "node:path";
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

async function filesIn(folder: string, ending: string) {
    try { return (await readdir(folder)).filter(name => name.endsWith(ending)); }
    catch { return []; } // that CLI keeps none
}

/** Which conversations their own CLI has open right now, outside of CCC too. Only what the CLI itself records counts, and only where that can be
 *  checked: on Windows. Elsewhere nothing is said, which does not mean that nobody has it open. */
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
            // Another process can have the number of one that has ended. Of some processes Windows tells the start without the last digit.
            return windowsTicks(start)?.slice(0,-1) === procStart.slice(0,-1) ? sessionId : undefined;
        } catch { return undefined; } // it has just ended, or another version writes something else
    }
    /** Codex keeps the file of a conversation locked while it can write to it. Windows refuses to read a locked file. */
    async function codexRuns(folder: string, name: string) {
        try { await readFile(join(folder,name),longest); return undefined; }
        catch (error) { return (error as NodeJS.ErrnoException).code === "EBUSY" ? name.slice(0,-".lock".length) : undefined; }
    }
    const checked = async (all: Promise<string | undefined>[]) => new Set((await Promise.all(all)).filter(id => id !== undefined));
    return {
        async claude(folder: string) {
            if (platform !== "win32") return new Set<string>();
            const at = join(folder,"sessions");
            return checked((await filesIn(at,".json")).map(name => claudeRuns(join(at,name))));
        },
        async codex(folder: string) {
            if (platform !== "win32") return new Set<string>();
            const at = join(folder,"thread-writer-locks");
            return checked((await filesIn(at,".lock")).map(name => codexRuns(at,name)));
        },
    };
}
