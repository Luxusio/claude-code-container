import { posix } from "node:path";
import { compileNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "./docker.js";

const marker = "CCC_TERMINAL_SESSION";
// Closing the docker client leaves its process in the container. Every process of
// the session inherited the marker, so this ends exactly those.
const finish = `
for name in HUP KILL; do
  for dir in /proc/[0-9]*; do
    tr '\\0' '\\n' < "$dir/environ" 2>/dev/null | grep -qx "${marker}=$1" && kill -$name "\${dir#/proc/}" 2>/dev/null
  done
  [ $name = KILL ] || sleep 1
done
exit 0`;

/** An interactive shell in a container that already runs. Mounts and sockets stay as they are. */
export function dockerTerminal(prepared: PreparedDocker, session: string, env: NodeJS.ProcessEnv) {
    const {invocation,containerId,cwd} = prepared;
    if (invocation.runtime !== "docker" || !/^[0-9a-f]{64}$/.test(containerId) || !posix.isAbsolute(cwd) || posix.normalize(cwd) !== cwd)
        throw new Error("Check the prepared Docker container and working directory.");
    const docker = (args: string[]) => compileNativeRuntimeInvocation(invocation,args,env);
    const shell = docker(["exec","-it","-e",marker + "=" + session,"-e","TERM=xterm-256color",
        // Containers of earlier CCC versions trust the project's mise files through this variable. Here the user decides.
        "-e","MISE_TRUSTED_CONFIG_PATHS=","-w",cwd,containerId,
        "/bin/sh","-c","command -v bash >/dev/null && exec bash -l; exec sh -i"]);
    const cleanup = docker(["exec",containerId,"/bin/sh","-c",finish,"ccc",session]);
    // An answer without the ID means that the container does not run, so neither does anything in it.
    const remains = docker(["ps","-q","--no-trunc","--filter","id=" + containerId]);
    return {file:shell.executable,args:shell.args,env:shell.env,cleanup:{file:cleanup.executable,args:cleanup.args,remains:remains.args}};
}
