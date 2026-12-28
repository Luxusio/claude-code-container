import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { readClaim } from "../../environment/adapters/container.js";
import { internal } from "../../session/domain/session-claims.js";
import { locksDir } from "../../home-layout.js";
import { sessionLockLiveness } from "../../session-lock-liveness.js";
import { createSessionLockLiveness } from "../../session/application/session-lock-liveness.js";
import { claimToken, sessionClaimPrefix, sessionLockClaimsForProjectFamily } from "../../session/domain/session-claims.js";
import { sessionLockOwner, type ProcessStartObservation, type SessionLockLiveness } from "../../session/domain/session-lock.js";
import { createSessionClaimsStore } from "../../session/adapters/session-claims-store.js";
import { getProjectId } from "../../utils.js";

/** A `ccc` command that runs in a folder. `tool` is missing if its claim does not name one. */
export interface RunningCommand { session: string; pid: number; profile: string; tool?: string }

const exists = (pid: number) => probeDeviceRuntimeProcessLiveness(pid) !== "exited";
/** `ps` in the zone and language of this server, which older claims on macOS were written in. */
const psStart = (pid: number) => new Promise<string | null>(done => {
    execFile("/bin/ps",["-p",String(pid),"-o","lstart="],{timeout:5000,killSignal:"SIGKILL"},(error,out) => done(error || !out.trim() ? null : "ps:" + out.trim()));
});
/** The same answer as `sessionLockLiveness`. That one waits for a further program on Windows and macOS, and every terminal and request would wait with it. */
export async function claimLiveness(content: string, platform = process.platform, startOf = readStableProcessStartAsync, wordedStart = psStart): Promise<SessionLockLiveness> {
    const owner = sessionLockOwner(content);
    if (platform !== "win32" && platform !== "darwin" || !owner) return sessionLockLiveness(content);
    const {pid,startToken} = owner, legacy = () => exists(pid) ? "active" as const : "stale" as const;
    let observation: ProcessStartObservation = {status:"unknown"};
    if (!exists(pid)) observation = {status:"missing"};
    else if (startToken || platform === "win32") {
        const token = await (platform === "darwin" && !startToken?.startsWith("utc:") ? wordedStart : startOf)(pid).catch(() => null);
        // A claim names the start in its own way.
        observation = token ? {status:"found",token:token === startToken ? token : claimToken(token)!} : exists(pid) ? {status:"present"} : {status:"missing"};
    }
    return createSessionLockLiveness({getPlatform:() => platform,observeProcessStart:() => observation,observeLegacyProcess:legacy})(content);
}
/** So long nobody asks again about a process that the system did not tell apart. */
const patience = 30000;
/** How many processes are looked at at the same time. Each look is a program of its own on Windows. */
const together = 4;
/** Every `ccc` command claims the container that it uses. This only reads those claims, wherever the command was started. */
export function runningCommands(livenessOf = claimLiveness, now = Date.now) {
    const claims = createSessionClaimsStore({directory:locksDir,platform:() => process.platform});
    /** Claims whose process was compared with its start. Asking the system for that takes some milliseconds. */
    const checked = new Map<string,{pid: number; active: boolean; until?: number}>(), asking = new Map<string,Promise<boolean>>();
    async function look(name: string, content: string, pid: number) {
        const liveness = await livenessOf(content), active = liveness === "active";
        checked.set(name,{pid,active,...(liveness === "unknown" ? {until:now() + patience} : {})});
        return active;
    }
    async function isActive(name: string) {
        const content = claims.readClaim(name), pid = sessionLockOwner(content)?.pid;
        if (pid === undefined || !exists(pid)) return false;
        const known = checked.get(name);
        if (known?.pid === pid && (known.until === undefined || now() < known.until)) return known.active;
        const task = asking.get(name) ?? look(name,content,pid).finally(() => asking.delete(name));
        asking.set(name,task);
        return task;
    }
    return async (root: string): Promise<RunningCommand[]> => {
        let entries: string[];
        try { entries = readdirSync(locksDir()); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
        for (const name of checked.keys()) if (!entries.includes(name)) checked.delete(name);
        const id = getProjectId(root);
        const read = async (name: string): Promise<RunningCommand[]> => {
            const profile = /^p--(.+)--[^-].*$/.exec(name.slice(id.length + 2))?.[1];
            try {
                if (!await isActive(name)) return [];
                const {session,pid,tool} = readClaim(sessionClaimPrefix(id,profile),name);
                return session === undefined || pid === undefined || internal(tool) ? [] : [{session,pid,profile:profile ?? "default",...(tool ? {tool} : {})}];
            } catch { return []; } // it has just ended
        };
        const names = sessionLockClaimsForProjectFamily(entries,id), found: RunningCommand[] = [];
        for (let i = 0; i < names.length; i += together) found.push(...(await Promise.all(names.slice(i,i + together).map(read))).flat());
        return found;
    };
}
