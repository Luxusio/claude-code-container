import type { RuntimeName } from "./container-runtime.js";
import { DEFAULT_PROFILE_NAME } from "./home/domain/profile-request.js";

/** Expected refusal: the running container cannot be joined or safely replaced. */
export class ContainerRestartRequiredError extends Error {
    constructor(
        readonly reason: string,
        readonly workspacePath: string,
        readonly runtime: RuntimeName,
        readonly profile?: string,
    ) {
        super(`Running container contract failed safety validation (${reason}); preserving the existing running container without joining it.`);
        this.name = "ContainerRestartRequiredError";
    }
}

/** Containers get the host's Docker socket only if the user asks for it. It gives full control over the host.
 *  Without this setting no new work starts in a container that has it. */
export const hostSocketAllowed = () => process.env.CCC_DOCKER_SOCKET === "1";

/** Expected refusal: every container of a version before CCC_DOCKER_SOCKET has this access. */
export class ContainerSocketAccessError extends Error {
    constructor(
        readonly workspacePath: string,
        readonly runtime: RuntimeName,
        readonly profile?: string,
    ) {
        super("Existing container has host Docker access. Preserve files and recreate it without the socket, or explicitly set CCC_DOCKER_SOCKET=1 for trusted work.");
        this.name = "ContainerSocketAccessError";
    }
}

/** Names the shell of a command and sets it apart, so that it can be copied. */
function copyable(shell: string, command: string) {
    let fence = "```";
    while (command.includes(fence)) fence += "`";
    return `${shell}:\n${fence}\n${command}\n${fence}`;
}

/** Why a container that can control Docker is refused, what is lost with it, and how to go on.
 *  `computer`: where the container is, seen from the user. `deleted`: what else is lost. `first`: what to do before the command.
 *  `recreated`: CCC replaces this container by itself when its image or settings changed, also with the access. */
function socketAccessGuidance({computer, deleted, first = "", command, recreated}: {
    computer: string; deleted: string; first?: string; command: string; recreated: boolean;
}) {
    return `The existing container of this workspace can control Docker on ${computer}. CCC no longer gives this access by default, `
        + "and left the container unchanged.\n"
        + `Copy what you need from it first: ${deleted} are deleted with it. ${first}Then run in ${command}\n`
        + "Then retry your original command. To keep the access for trusted work, set CCC_DOCKER_SOCKET=1 instead."
        + (recreated ? " Copy the files first in that case too: CCC recreates a container made with another image or other settings "
            + "without asking, at the latest after it stopped." : "");
}

/** The same for `ccc remote`. That container is named after the folder on this computer, so `ccc rm` would not find it over there.
 *  `target`: user and address, both checked. */
export function remoteSocketAccessGuidance(target: string, containerName: string): string {
    return socketAccessGuidance({
        computer: target,
        deleted: "files outside the mounted settings, and changes to the project that are not synchronized yet,",
        first: "Close the other CCC sessions of this workspace. ",
        command: copyable("a terminal on this computer", `ssh ${target} "docker stop ${containerName} && docker rm ${containerName}"`),
        // remoteContainerStartScript() only starts a container that exists.
        recreated: false,
    });
}

/** A copyable command scoped to the selected workspace, profile and runtime. */
export function formatContainerLifecycleCommandHint(request: {
    workspacePath: string;
    runtime: RuntimeName;
    profile?: string;
    operation: "stop" | "rm";
    force?: true;
}, platform = process.platform): string {
    const quote = (value: string) => `'${value.replace(
        platform === "win32" ? /['\u2018-\u201B]/g : /'/g,
        platform === "win32" ? "$&$&" : "'\\''",
    )}'`;
    const profile = quote(request.profile || DEFAULT_PROFILE_NAME);
    const workspace = quote(request.workspacePath);
    const invocation = `ccc --runtime ${request.runtime} ${request.operation}${request.force === true ? " --force" : ""}`;
    const command = platform === "win32"
        ? "& { $cccHadProfile = Test-Path Env:CCC_PROFILE; $cccPreviousProfile = $env:CCC_PROFILE; "
            + `Push-Location -LiteralPath ${workspace} -ErrorAction Stop; `
            + `try { $env:CCC_PROFILE = ${profile}; ${invocation} } `
            + "finally { if ($cccHadProfile) { $env:CCC_PROFILE = $cccPreviousProfile } "
            + "else { Remove-Item Env:CCC_PROFILE -ErrorAction SilentlyContinue }; Pop-Location } }"
        : `(cd ${workspace} && CCC_PROFILE=${profile} ${invocation})`;
    return copyable(platform === "win32" ? "PowerShell" : "a POSIX shell", command);
}

/** Errors that CCC raises on purpose. Their message is for the user, and a stack would hide it. They are known by name,
 *  because this command does not load the server that defines them. */
const expected = ["AgentError", "ProjectError", "ServerError", "TerminalError"];

/** Keep unexpected failures and explicitly requested debug stacks intact. */
export function formatContainerStartupError(error: unknown, debug = false, platform = process.platform): unknown {
    if (!debug && error instanceof Error && expected.includes(error.name)) {
        const damaged = "code" in error && error.code === "state-unreadable";
        return `[ccc] ${error.message}${damaged ? "\nRepair this file, or move it to another place. Without it, CCC starts with none of the settings it holds." : ""}`;
    }
    if (!debug && error instanceof ContainerSocketAccessError) {
        return "[ccc] " + socketAccessGuidance({
            computer: "this computer",
            deleted: "files outside the project and the mounted settings",
            command: formatContainerLifecycleCommandHint({
                workspacePath: error.workspacePath, runtime: error.runtime, profile: error.profile, operation: "rm",
            }, platform),
            recreated: true,
        });
    }
    if (debug || !(error instanceof ContainerRestartRequiredError)) return error;
    return `[ccc] Container restart required: ${error.reason}.\n`
        + `Close the other CCC sessions for this workspace, then run in ${formatContainerLifecycleCommandHint({
            workspacePath: error.workspacePath, runtime: error.runtime, profile: error.profile, operation: "stop",
        }, platform)}\n`
        + "Then retry your original command.";
}
