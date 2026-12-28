import { setTimeout as delay } from "node:timers/promises";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { getRuntimeInvocation, runWithNativeRuntimeInvocation } from "../../container-runtime.js";
import { inspectSessionContainerOwnership } from "../../docker.js";
import { normalizeProfile } from "../../home-layout.js";
import { acquireHostSessionOwnership, cleanupSession, confirmSessionOwnership, observeActiveSessionsForContainer, setSessionCleanupEnabled } from "../../session.js";
import { getProjectId } from "../../utils.js";
import { containerPrefix, readClaim } from "../adapters/container.js";
import { keeper, pageShell } from "../../session/domain/session-claims.js";

/** A shell of the page is only a docker client. Every other session is a `ccc` process, and the last one stops the
 *  container. This process is that part of the shell: other `ccc` commands hand the duty over to it when they end
 *  first, and it stops the container after the shell unless somebody else still uses it. `started` names the client. */
export async function endWithShell(root: string, name: string, pid: number, started: string) {
    const profile = normalizeProfile(name), prefix = containerPrefix(root,name);
    // Prepared in the page: that container stays until the user stops it.
    if (observeActiveSessionsForContainer(prefix).some(claim => readClaim(prefix,claim).tool === keeper)) return;
    const invocation = getRuntimeInvocation();
    await runWithNativeRuntimeInvocation(invocation,async () => {
        const {existingId} = await acquireHostSessionOwnership({projectId:getProjectId(root),projectPath:root,profile,toolName:pageShell},
            request => ({...inspectSessionContainerOwnership(request.projectPath,request.profile),runtime:invocation.runtime}));
        try {
            if (existingId) { setSessionCleanupEnabled(true); await confirmSessionOwnership(); }
            // Asked once. A number is not given to another process within the second between two looks.
            if (!started || readStableProcessStart(pid) === started) while (probeDeviceRuntimeProcessLiveness(pid) !== "exited") await delay(1000);
        } finally { cleanupSession(); }
    });
}
