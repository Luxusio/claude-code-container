import { readdirSync } from "node:fs";
import { internal, readClaim } from "../../environment/adapters/container.js";
import { locksDir } from "../../home-layout.js";
import { sessionLockLiveness } from "../../session-lock-liveness.js";
import { sessionClaimPrefix, sessionLockClaimsForProjectFamily } from "../../session/domain/session-claims.js";
import { sessionLockOwner } from "../../session/domain/session-lock.js";
import { createSessionClaimsStore } from "../../session/adapters/session-claims-store.js";
import { getProjectId } from "../../utils.js";

/** A `ccc` command that runs in a folder. `tool` is missing if its claim does not name one. */
export interface RunningCommand { session: string; pid: number; profile: string; tool?: string }

const exists = (pid: number) => {
    try { process.kill(pid,0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};
/** Every `ccc` command claims the container that it uses. This only reads those claims, wherever the command was started. */
export function runningCommands() {
    const claims = createSessionClaimsStore({directory:locksDir,platform:() => process.platform});
    /** Claims whose process was compared with its start. Asking the system for that takes some milliseconds. */
    const checked = new Map<string,{pid: number; active: boolean}>();
    function isActive(name: string) {
        const content = claims.readClaim(name), pid = sessionLockOwner(content)?.pid;
        if (pid === undefined || !exists(pid)) return false;
        const known = checked.get(name);
        if (known?.pid === pid) return known.active;
        const liveness = sessionLockLiveness(content);
        if (liveness !== "unknown") checked.set(name,{pid,active:liveness === "active"});
        return liveness === "active";
    }
    return (root: string): RunningCommand[] => {
        let entries: string[];
        try { entries = readdirSync(locksDir()); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
        for (const name of checked.keys()) if (!entries.includes(name)) checked.delete(name);
        const id = getProjectId(root);
        return sessionLockClaimsForProjectFamily(entries,id).flatMap(name => {
            const profile = /^p--(.+)--[^-].*$/.exec(name.slice(id.length + 2))?.[1];
            try {
                if (!isActive(name)) return [];
                const {session,pid,tool} = readClaim(sessionClaimPrefix(id,profile),name);
                return session === undefined || pid === undefined || internal(tool) ? [] : [{session,pid,profile:profile ?? "default",...(tool ? {tool} : {})}];
            } catch { return []; } // it has just ended
        });
    };
}
