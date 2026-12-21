import { platform, type Request } from "@ccc/extension-sdk";
import { local } from "@ccc/environment-local";
import { shell } from "@ccc/runtime-shell";
import { docker, type PreparedDocker } from "../adapters/docker.js";

// Paths and container identity come from trusted checkout mappings, never browser argv.
export function builtins(resolve: {
    hostFolder(request:Request): string;
    container(request:Request): PreparedDocker;
}) {
    return platform([local(resolve.hostFolder),docker(resolve.container)],[shell]);
}
