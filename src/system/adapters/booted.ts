import { execFile } from "node:child_process";
import { uptime } from "node:os";
import { join } from "node:path";

/** Starts of Windows, the latest first, as `wevtutil` prints them. Undefined if it names none. */
export function lastWindowsStart(events: string): number | undefined {
    for (const [event] of events.matchAll(/<Event[ >][^]*?<\/Event>/g)) {
        const type = /<Data Name=['"]BootType['"]>(\w+)<\/Data>/.exec(event)?.[1], at = Date.parse(/<TimeCreated SystemTime=['"]([^'"]+)['"]/.exec(event)?.[1] ?? "");
        // 2: it came back from hibernation, with every program that ran before.
        if (type !== undefined && Number(type) !== 2 && Number.isFinite(at)) return at;
    }
    return undefined;
}
const query = ["qe","System","/q:*[System[Provider[@Name='Microsoft-Windows-Kernel-Boot'] and (EventID=27)]]","/c:20","/rd:true","/f:xml"];
const askWindows = () => new Promise<string>(done => {
    execFile(join(process.env.SystemRoot ?? "C:\\Windows","System32","wevtutil.exe"),query,{timeout:10000,killSignal:"SIGKILL",windowsHide:true,maxBuffer:1 << 20},
        (error,stdout) => done(error ? "" : stdout));
});
/** When this computer started, as far as its programs are concerned. With its fast start Windows goes on counting from an earlier start,
 *  although it has ended every program, so its log is asked. */
export async function bootedAt(windows = process.platform === "win32", ask = askWindows): Promise<number> {
    const counted = Date.now() - uptime() * 1000;
    return windows ? Math.max(counted,lastWindowsStart(await ask()) ?? 0) : counted;
}
