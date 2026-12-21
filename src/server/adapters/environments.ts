import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join, posix, relative, sep } from "node:path";
import { getRuntimeInvocation } from "../../container-runtime.js";
import { getContainerName, getManagedProjectContainerIdentity } from "../../docker.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { locksDir } from "../../home-layout.js";
import { withContainerLifecycleLockAsync } from "../../session.js";
import { encodeSessionClaim, sessionClaimName, sessionClaimPrefix } from "../../session/domain/session-claims.js";
import { getProjectId } from "../../utils.js";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { ServerError } from "./errors.js";

/** The project's own container, only if it already runs. Creates and starts nothing. */
export function preparedContainer(root: string, cwd: string, profile?: string): PreparedDocker {
    const identity = getManagedProjectContainerIdentity(getContainerName(root,profile),root);
    if (!identity?.running) throw new ServerError("environment-not-ready","This project's container is not running. Prepare it under execution environments first.");
    const invocation = getRuntimeInvocation();
    if (invocation.runtime !== "docker") throw new ServerError("environment-not-ready","Web terminals support Docker containers only.");
    const path = relative(root,cwd).split(sep).join("/");
    return {invocation,containerId:identity.containerId,cwd:posix.join("/project",getProjectId(root),path)};
}

/** Another ccc command stops the container once no session claims it. The claim
 *  names the docker client, so it goes stale by itself when that process ends. */
export async function claimContainer(root: string, profile: string | undefined, pid: number, session: string) {
    const prefix = sessionClaimPrefix(getProjectId(root),profile);
    await withContainerLifecycleLockAsync(prefix,() => {
        mkdirSync(locksDir(),{recursive:true,mode:0o700});
        const claim = join(locksDir(),sessionClaimName(prefix,session));
        if (existsSync(claim)) return;
        // Read back by src/session-lock-liveness.ts in any locale and time zone.
        writeFileSync(claim,encodeSessionClaim(pid,readStableProcessStart(pid)),{mode:0o600,flag:"wx"});
    },5000);
}

/** Finds a program the way a shell would, so a missing CLI is reported before a session exists. */
export function executable(name: string, env: Record<string,string>) {
    for (const directory of (env.PATH ?? "").split(delimiter)) {
        if (!isAbsolute(directory)) continue;
        const path = join(directory,name);
        try {
            accessSync(path,constants.X_OK);
            if (statSync(path).isFile()) return path;
        } catch { /* next */ }
    }
    throw new ServerError("runtime-missing",name + " is not installed on this computer.");
}
