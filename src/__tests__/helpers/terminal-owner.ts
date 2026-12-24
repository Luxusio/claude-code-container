import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OwnerLauncher, ownerClient } from "../../terminal/adapters/owner-client.js";

/** The connection itself. It can open a terminal without the bookkeeping of a session, which `OwnerClient` keeps from the product. */
export type OwnerConnection = ReturnType<typeof ownerClient>;

/** Runs the real owner process from the TypeScript sources. */
export const launcher: OwnerLauncher = {command:process.execPath,
    args:["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../../terminal/composition/owner-process.ts",import.meta.url))]};

// A Unix socket path is limited to about 100 bytes, so avoid the long macOS TMPDIR. Windows has no /tmp, and named pipes without such a limit.
export const temporaryHome = () => realpathSync.native(mkdtempSync(process.platform === "win32" ? join(tmpdir(),"ccc-t-") : "/tmp/ccc-t-"));

export const alive = (pid: number) => { try { process.kill(pid,0); return true; } catch { return false; } };
export async function gone(pid: number, timeout = 60000) {
    for (const end = Date.now() + timeout; Date.now() < end;) {
        if (!alive(pid)) return true;
        await new Promise(next => setTimeout(next,30));
    }
    return false;
}
export function ownerPid(home: string): number | undefined {
    const file = join(home,".ccc/server/pty/owner.json");
    try { return JSON.parse(readFileSync(file,"utf8")).identity.pid; } catch { return undefined; }
}
export async function stopOwner(home: string) {
    const pid = ownerPid(home);
    if (!pid || !alive(pid)) return;
    process.kill(pid,"SIGTERM");
    if (!await gone(pid,9000)) process.kill(pid,"SIGKILL");
}
