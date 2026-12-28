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

/** Expected refusal: every container of a version before this was a choice has the access, and one made while it was allowed. */
export class ContainerSocketAccessError extends Error {
    constructor(
        readonly workspacePath: string,
        readonly runtime: RuntimeName,
        readonly profile?: string,
    ) {
        super("Existing container has host Docker access. Preserve files and recreate it without the socket, or run ccc docker-access on for trusted work.");
        this.name = "ContainerSocketAccessError";
    }
}

/** Names the shell of a command and sets it apart, so that it can be copied. */
function copyable(shell: string, command: string) {
    let fence = "```";
    while (command.includes(fence)) fence += "`";
    return `${shell}:\n${fence}\n${command}\n${fence}`;
}

/** Why a container that can control Docker is refused, what is lost with it, and how to go on. */
function socketAccessGuidance(command: string) {
    return "The existing container of this workspace can control Docker on this computer. CCC no longer gives this access by default, "
        + "and left the container unchanged.\n"
        + `Copy what you need from it first: files outside the project and the mounted settings are deleted with it. Then run in ${command}\n`
        + "Then retry your original command. To keep the access for trusted work, run ccc docker-access on in this folder instead."
        + " Copy the files first in that case too: CCC recreates a container made with another image or other settings "
        + "without asking, at the latest after it stopped.";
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
const expected = ["AgentError", "ContainerEngineUnavailableError", "FolderAttachError", "FolderInUseError", "ProjectError", "ServerError", "TerminalError"];

/** The error that CCC raised on purpose, also when a step around it added its own. */
function cause(error: unknown): unknown {
    for (let one = error, depth = 0; one instanceof Error && depth < 5; one = one.cause, depth++) if (expected.includes(one.name)) return one;
    return error;
}

/** Keep unexpected failures and explicitly requested debug stacks intact. */
export function formatContainerStartupError(failed: unknown, debug = false, platform = process.platform): unknown {
    const error = debug ? failed : cause(failed);
    if (!debug && error instanceof Error && expected.includes(error.name)) {
        const damaged = "code" in error && error.code === "state-unreadable";
        return `[ccc] ${error.message}${damaged ? "\nRepair this file, or move it to another place. Without it, CCC starts with none of the settings it holds." : ""}`;
    }
    if (!debug && error instanceof ContainerSocketAccessError) {
        return "[ccc] " + socketAccessGuidance(formatContainerLifecycleCommandHint({
            workspacePath: error.workspacePath, runtime: error.runtime, profile: error.profile, operation: "rm",
        }, platform));
    }
    if (debug || !(error instanceof ContainerRestartRequiredError)) return error;
    return `[ccc] Container restart required: ${error.reason}.\n`
        + `Close the other CCC sessions for this workspace, then run in ${formatContainerLifecycleCommandHint({
            workspacePath: error.workspacePath, runtime: error.runtime, profile: error.profile, operation: "stop",
        }, platform)}\n`
        + "Then retry your original command.";
}
