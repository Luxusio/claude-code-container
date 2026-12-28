import { posix } from "node:path";
import { compileNativeRuntimeInvocation } from "../../container-runtime.js";
import { finishScript, sessionMarker } from "../../container-command.js";
import type { PreparedDocker } from "./docker.js";

/** An interactive shell in a container that already runs. Mounts and sockets stay as they are. */
export function dockerTerminal(prepared: PreparedDocker, session: string, env: NodeJS.ProcessEnv) {
    const {invocation,containerId,cwd} = prepared;
    if (invocation.runtime !== "docker" || !/^[0-9a-f]{64}$/.test(containerId) || !posix.isAbsolute(cwd) || posix.normalize(cwd) !== cwd)
        throw new Error("Check the prepared Docker container and working directory.");
    const docker = (args: string[]) => compileNativeRuntimeInvocation(invocation,args,env);
    const shell = docker(["exec","-it","-e",sessionMarker + "=" + session,"-e","TERM=xterm-256color",
        // Containers of earlier CCC versions trust the project's mise files through this variable. Here the user decides.
        "-e","MISE_TRUSTED_CONFIG_PATHS=","-w",cwd,containerId,
        "/bin/sh","-c","command -v bash >/dev/null && exec bash -l; exec sh -i"]);
    const cleanup = docker(["exec",containerId,"/bin/sh","-c",finishScript,"ccc",session]);
    // An answer without the ID means that the container does not run, so neither does anything in it.
    const remains = docker(["ps","-q","--no-trunc","--filter","id=" + containerId]);
    return {file:shell.executable,args:shell.args,env:shell.env,cleanup:{file:cleanup.executable,args:cleanup.args,remains:remains.args}};
}
