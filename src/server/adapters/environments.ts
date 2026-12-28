import { existsSync } from "node:fs";
import { join } from "node:path";
import { worker } from "../../environment/adapters/worker.js";
import { locksDir } from "../../home-layout.js";
import { noted } from "../../failure/adapters/incidents.js";
import { withContainerLifecycleLockAsync } from "../../session.js";
import { createSessionClaimsStore } from "../../session/adapters/session-claims-store.js";
import { encodeSessionClaim, sessionClaimName, sessionClaimPrefix } from "../../session/domain/session-claims.js";
import { getProjectId } from "../../utils.js";
import { readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";

const claims = createSessionClaimsStore({directory:locksDir,platform:() => process.platform});

/** Another ccc command stops the container once no session claims it. The claim
 *  names the docker client, so it goes stale by itself when that process ends.
 *  Returns the start of that process with a new claim, and undefined if the session already has one. */
export async function claimContainer(root: string, profile: string | undefined, pid: number, session: string) {
    const prefix = sessionClaimPrefix(getProjectId(root),profile);
    return withContainerLifecycleLockAsync(prefix,async () => {
        claims.ensureDirectory();
        const claim = join(locksDir(),sessionClaimName(prefix,session));
        if (existsSync(claim)) return;
        // Read back by src/session-lock-liveness.ts in any locale and time zone.
        const started = await readStableProcessStartAsync(pid);
        claims.writeClaim(claim,encodeSessionClaim(pid,started));
        return {started};
    },5000);
}
/** Protects the container while a shell of the page runs, and stops it afterwards like any last CCC session. */
export async function protectShell(root: string, profile: string | undefined, pid: number, session: string) {
    const claim = await claimContainer(root,profile,pid,session);
    if (claim) worker().shell(root,profile ?? "default",pid,claim.started,error => noted("A container may keep running after its shell",error));
}

