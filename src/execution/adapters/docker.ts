import { posix } from "node:path";
import type { Environment, Request } from "@ccc/extension-sdk";
import { observe } from "@ccc/environment-local";
import { bindNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";

export interface PreparedDocker {
    invocation: NativeRuntimeInvocation;
    containerId: string;
    cwd: string;
}

// Killing docker exec only detaches the client. The static supervisor inside CCC
// owns the command group and uses stdin exclusively for cancellation.
const supervisor = `
command -v setsid >/dev/null || exit 125
exec 3<&0
setsid -- "$@" </dev/null 3<&- &
job=$!
(
    read -r control || control=stop
    if [ "$control" = stop ]; then kill -TERM "-$job" 2>/dev/null || kill -TERM "$job" 2>/dev/null; fi
) <&3 3<&- &
watcher=$!
wait "$job"
code=$?
kill "$watcher" 2>/dev/null || :
wait "$watcher" 2>/dev/null || :
exit "$code"
`;
export function docker(resolve: (request: Request) => PreparedDocker): Environment {
    return {
        id:"docker", version:"1.0.0", sdk:1,
        execute(request,output) {
            const {invocation,containerId,cwd} = resolve(request);
            if (invocation.runtime !== "docker" || !/^[0-9a-f]{64}$/.test(containerId) ||
                !posix.isAbsolute(cwd) || posix.normalize(cwd) !== cwd)
                throw new Error("Check the prepared Docker container and working directory.");
            const child = bindNativeRuntimeInvocation(invocation).spawn(
                ["exec","-i","-w",cwd,containerId,"/bin/sh","-c",supervisor,"ccc",...request.argv],
                {stdio:["pipe","pipe","pipe"]});
            child.stdin?.on("error", () => { /* final status comes from close */ });
            return observe(request.requestId,child,output,()=>child.stdin?.end("stop\n"));
        }
    };
}
